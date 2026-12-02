import React, { useState, useEffect, useMemo } from 'react';
import {
  RefreshCw,
  Search,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  Clock,
  ShieldCheck,
  Plus,
  Download,
  History,
  Check,
  X,
  AlertOctagon,
  Tag,
  ArrowUpDown,
  Sparkles,
  Pencil,
  Trash2,
  AlertCircle,
  Upload,
  RotateCcw,
  FileSpreadsheet,
  Lock,
  PauseCircle,
  SlidersHorizontal,
  CalendarClock
} from 'lucide-react';
import { formatAud } from '../utils/pricing.ts';
import { getAdminAuthHeaders } from '../utils/adminAuthHeaders.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import {
  isFirebaseAdminSignedIn,
  syncProductToFirestore,
  deleteProductFromFirestore,
  syncAllProductsToFirestore
} from '../utils/firestoreSync.ts';
import { computeCatalogueCoverageSummary } from '../utils/catalogueImportLogic.ts';

interface PendingReviewChange {
  newSupplierCost: number;
  newSellingPrice: number;
  percentageChange: number;
  detectedAt: string;
  reason: string;
}

interface ProductItem {
  productId: string;
  manufacturer: string;
  model: string;
  category: string;
  retailer: 'Centre Com';
  productUrl: string;
  priceAUD: number | null;
  supplierCostAUD?: number | null;
  sellingPriceAUD?: number | null;
  priceLocked?: boolean;
  productOverridePriceAUD?: number | null;
  monitoringPaused?: boolean;
  pendingReviewChange?: PendingReviewChange | null;
  currency: 'AUD';
  imageUrl: string | null;
  undersideImageUrl?: string | null;
  published?: boolean;
  imageReviewStatus?: 'verified' | 'awaiting_verified_photo' | 'rejected_box_photo' | 'flagged';
  imageSource?: 'centrecom_verified' | 'centrecom' | 'unverified';
  isBoxPhoto?: boolean;
  centreComUrlVerified?: boolean;
  status: 'active' | 'stale' | 'unavailable' | 'price_check_failed' | 'needs_review';
  lastCheckedAt: string | null;
  lastSuccessfulCheckAt: string | null;
  priceSource: 'Centre Com';
  lastKnownPriceAUD: number | null;
  refreshAttempts: number;
  nextRefreshAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastErrorCode: string | null;
  manualVerificationNote?: string;
  manuallyVerifiedBy?: string;
  stockStatus?: 'in_stock' | 'low_stock' | 'special_order' | 'unavailable';
  specifications?: Record<string, any>;
}

interface PriceHistoryEntry {
  id: string;
  productId: string;
  priceAUD: number;
  currency: 'AUD';
  productUrl: string;
  checkedAt: string;
  previousPriceAUD: number | null;
  previousSupplierCost?: number | null;
  newSupplierCost?: number;
  previousSellingPrice?: number | null;
  newSellingPrice?: number;
  approvalMode?: string;
  changeType: 'initial' | 'increase' | 'decrease' | 'unchanged';
  verificationMethod: string;
  adminNotes?: string;
}

interface PricingConfigState {
  schedule: {
    enabled: boolean;
    hourMelbourne: number;
    minuteMelbourne: number;
  };
  rules: {
    mode: 'centrecom_passthrough' | 'markup_margin';
    markupPercent: number;
    marginPercent: number;
    gstIncluded: boolean;
    roundingMode: 'none' | 'nearest_dollar' | '99_cents';
    minSellingPriceAUD: number;
    minProfitAUD: number;
    suspiciousChangePercentThreshold: number;
    autoApproveMinorChanges: boolean;
  };
  updatedAt?: string;
  updatedBy?: string;
}

interface DailyMonitorRunRecord {
  id: string;
  runDateMelbourne: string;
  startedAt: string;
  finishedAt: string;
  triggerSource: string;
  processedCount: number;
  updatedCount: number;
  pendingReviewCount: number;
  failedCount: number;
  skipped?: boolean;
  reason?: string;
}

interface StatsData {
  totalProducts: number;
  activeCount: number;
  staleCount: number;
  needsReviewCount: number;
  failedCount: number;
  unavailableCount: number;
  totalHistoryRecords: number;
  lastBatchRunAt: string | null;
  scheduledIntervalHours: number;
  isSchedulerActive: boolean;
  duplicateCount?: number;
  missingPhotoCount?: number;
  outdatedCount?: number;
  monitoredCount?: number;
  pausedMonitoringCount?: number;
  priceLockedCount?: number;
  pendingReviewChangesCount?: number;
  lastMelbourneRunDate?: string | null;
  nextScheduledMelbourneRunIso?: string | null;
  melbourneTimeNow?: string | null;
  scheduleConfig?: {
    enabled: boolean;
    hourMelbourne: number;
    minuteMelbourne: number;
  };
  publishedCount?: number;
  awaitingPhotoCount?: number;
  rejectedBoxCount?: number;
  flaggedCount?: number;
}

interface CentreComPriceManagerProps {
  onOpenGeminiAutomation?: () => void;
}

export const CentreComPriceManager: React.FC<CentreComPriceManagerProps> = ({
  onOpenGeminiAutomation
}) => {
  const [products, setProducts] = useState<ProductItem[]>([]);
  const [duplicateIds, setDuplicateIds] = useState<Set<string>>(new Set());
  const [stats, setStats] = useState<StatsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [reviewFilter, setReviewFilter] = useState<string>('all');
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [refreshingId, setRefreshingId] = useState<string | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);

  // Moderation Modal state
  const [moderateTarget, setModerateTarget] = useState<ProductItem | null>(null);
  const [modUrl, setModUrl] = useState('');
  const [modImageUrl, setModImageUrl] = useState('');
  const [modUndersideImageUrl, setModUndersideImageUrl] = useState('');
  const [modPrice, setModPrice] = useState('');
  const [modIsBoxPhoto, setModIsBoxPhoto] = useState(false);
  const [modUrlVerified, setModUrlVerified] = useState(false);
  const [modNote, setModNote] = useState('');
  const [savingModeration, setSavingModeration] = useState(false);

  // Edit Product Modal state
  const [editTarget, setEditTarget] = useState<ProductItem | null>(null);
  const [editManufacturer, setEditManufacturer] = useState('');
  const [editModel, setEditModel] = useState('');
  const [editCategory, setEditCategory] = useState('cpu');
  const [editUrl, setEditUrl] = useState('');
  const [editPrice, setEditPrice] = useState('');
  const [editImageUrl, setEditImageUrl] = useState('');
  const [editUndersideImageUrl, setEditUndersideImageUrl] = useState('');
  const [editStockStatus, setEditStockStatus] = useState<'in_stock' | 'low_stock' | 'special_order' | 'unavailable'>('in_stock');
  const [editSpecsJson, setEditSpecsJson] = useState('{}');
  const [savingEdit, setSavingEdit] = useState(false);

  // Melbourne 6 AM Scheduler & Pricing Rules state
  const [pricingConfig, setPricingConfig] = useState<PricingConfigState>({
    schedule: { enabled: true, hourMelbourne: 6, minuteMelbourne: 0 },
    rules: {
      mode: 'centrecom_passthrough',
      markupPercent: 0,
      marginPercent: 0,
      gstIncluded: true,
      roundingMode: 'none',
      minSellingPriceAUD: 0,
      minProfitAUD: 0,
      suspiciousChangePercentThreshold: 25,
      autoApproveMinorChanges: true
    }
  });
  const [savingPricingConfig, setSavingPricingConfig] = useState(false);
  const [runningDailyMonitor, setRunningDailyMonitor] = useState(false);
  const [dailyMonitorRuns, setDailyMonitorRuns] = useState<DailyMonitorRunRecord[]>([]);
  const [showSchedulerPanel, setShowSchedulerPanel] = useState(true);
  const [showMonitorRuns, setShowMonitorRuns] = useState(false);
  const [reviewingPriceId, setReviewingPriceId] = useState<string | null>(null);
  const [exportingAuditCsv, setExportingAuditCsv] = useState(false);

  // Product Pricing & Image Controls Modal state
  const [controlsTarget, setControlsTarget] = useState<ProductItem | null>(null);
  const [ctrlPriceLocked, setCtrlPriceLocked] = useState(false);
  const [ctrlMonitoringPaused, setCtrlMonitoringPaused] = useState(false);
  const [ctrlOverridePrice, setCtrlOverridePrice] = useState('');
  const [ctrlSupplierCost, setCtrlSupplierCost] = useState('');
  const [ctrlUndersideUrl, setCtrlUndersideUrl] = useState('');
  const [savingControls, setSavingControls] = useState(false);

  // Delete Product confirmation modal state
  const [deleteTarget, setDeleteTarget] = useState<ProductItem | null>(null);
  const [deletingProduct, setDeletingProduct] = useState(false);

  // AI Catalogue Audit & AI Price Checker state
  const [auditingAi, setAuditingAi] = useState(false);
  const [aiAuditSummary, setAiAuditSummary] = useState<string | null>(null);
  const [checkingAiPrice, setCheckingAiPrice] = useState(false);
  const [aiPriceReport, setAiPriceReport] = useState<{
    checkedAt: string;
    totalInspected: number;
    flaggedCount: number;
    findings: Array<{ productId: string; name: string; category: string; priceAUD: number | null; published?: boolean; flags: string[] }>;
    aiSummary: string;
  } | null>(null);

  // CSV / JSON Import & Rollback state
  const [showImportModal, setShowImportModal] = useState(false);
  const [importTab, setImportTab] = useState<'import' | 'history'>('import');
  const [importFormat, setImportFormat] = useState<'csv' | 'json'>('csv');
  const [importRawText, setImportRawText] = useState('');
  const [importPreviewing, setImportPreviewing] = useState(false);
  const [importCommitting, setImportCommitting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importPreviewResult, setImportPreviewResult] = useState<{
    totalRows: number;
    validRows: any[];
    invalidRows: any[];
    duplicates: any[];
    metrics?: any;
  } | null>(null);
  const [importHistory, setImportHistory] = useState<any[]>([]);
  const [coverageSummary, setCoverageSummary] = useState<{
    completedCategories: string[];
    remainingCategories: string[];
  } | null>(null);
  const [loadingImportHistory, setLoadingImportHistory] = useState(false);
  const [rollingBackId, setRollingBackId] = useState<string | null>(null);
  const [retryingBatchId, setRetryingBatchId] = useState<string | null>(null);
  const [syncingFirestore, setSyncingFirestore] = useState(false);

  // Centre Com Full Catalogue Expansion & Resumable Crawler state
  const [expansionProgress, setExpansionProgress] = useState<any | null>(null);
  const [categorySources, setCategorySources] = useState<
    Array<{ category: string; label: string; group: 'internal' | 'peripheral'; urls: string[] }>
  >([]);
  const [crawlRunning, setCrawlRunning] = useState(false);
  const [showExpansionPanel, setShowExpansionPanel] = useState(true);
  const [showHtmlFallback, setShowHtmlFallback] = useState(false);
  const [htmlFallbackCategory, setHtmlFallbackCategory] = useState('cpu');
  const [htmlFallbackUrl, setHtmlFallbackUrl] = useState('https://www.centrecom.com.au/amd-processors');
  const [htmlFallbackText, setHtmlFallbackText] = useState('');
  const [showCrawlErrors, setShowCrawlErrors] = useState(false);

  // Manual verify modal state
  const [verifyProduct, setVerifyProduct] = useState<ProductItem | null>(null);
  const [manualPrice, setManualPrice] = useState<string>('');
  const [manualNotes, setManualNotes] = useState<string>('');
  const [submittingManual, setSubmittingManual] = useState(false);

  // Price history modal state
  const [historyProduct, setHistoryProduct] = useState<ProductItem | null>(null);
  const [historyList, setHistoryList] = useState<PriceHistoryEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Add product modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newProdId, setNewProdId] = useState('');
  const [newManufacturer, setNewManufacturer] = useState('');
  const [newModel, setNewModel] = useState('');
  const [newCategory, setNewCategory] = useState('cpu');
  const [newUrl, setNewUrl] = useState('');
  const [newPrice, setNewPrice] = useState('');
  const [newImage, setNewImage] = useState('');
  const [newStockStatus, setNewStockStatus] = useState<'in_stock' | 'low_stock' | 'special_order' | 'unavailable'>('in_stock');
  const [addingProduct, setAddingProduct] = useState(false);

  const fetchProductsAndStats = async () => {
    try {
      setLoading(true);
      const headers = await getAdminAuthHeaders();
      const [prodRes, statsRes, cfgRes, runsRes, expRes] = await Promise.all([
        safeFetchJson<any>('/api/firebase/products', { headers }),
        safeFetchJson<any>('/api/firebase/stats', { headers }),
        safeFetchJson<any>('/api/admin/pricing-config', { headers }),
        safeFetchJson<any>('/api/admin/daily-monitor-runs', { headers }),
        safeFetchJson<any>('/api/admin/catalogue/expansion-progress', { headers })
      ]);

      if (prodRes.ok && prodRes.data?.success) {
        setProducts(prodRes.data.products || []);
        setDuplicateIds(new Set(prodRes.data.duplicateIds || []));
      } else {
        setActionError(prodRes.error || prodRes.data?.error || 'Failed to load Centre Com products');
      }
      if (statsRes.ok && statsRes.data?.success) {
        setStats(statsRes.data.stats);
      }
      if (cfgRes.ok && cfgRes.data?.success && cfgRes.data?.pricingConfig) {
        setPricingConfig(cfgRes.data.pricingConfig);
      }
      if (runsRes.ok && runsRes.data?.success) {
        setDailyMonitorRuns(runsRes.data.runs || []);
      }
      if (expRes.ok && expRes.data?.success) {
        setExpansionProgress(expRes.data.progress || null);
        setCategorySources(expRes.data.categorySources || []);
      }
    } catch (err: any) {
      console.error('Failed to load Centre Com pricing data:', err);
      setActionError(err.message || 'Failed to load Centre Com pricing data');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchProductsAndStats();
  }, []);

  const showToast = (msg: string) => {
    setActionNotice(msg);
    setTimeout(() => setActionNotice(null), 4500);
  };

  // Refresh single product
  const handleRefreshSingle = async (productId: string) => {
    setRefreshingId(productId);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/firebase/products/${encodeURIComponent(productId)}/refresh`,
        {
          method: 'POST',
          headers
        }
      );
      if (ok && data?.success) {
        showToast(data.message || `Price updated: $${data.product.priceAUD} AUD`);
        fetchProductsAndStats();
      } else {
        showToast(`Notice: ${data?.message || error || data?.error || 'Refresh notice'}`);
        fetchProductsAndStats();
      }
    } catch (err: any) {
      showToast(`Refresh error: ${err.message}`);
    } finally {
      setRefreshingId(null);
    }
  };

  // Run batch refresh
  const handleRunBatch = async () => {
    setBatchRunning(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/firebase/products/refresh-batch', {
        method: 'POST',
        headers,
        body: JSON.stringify({ maxBatchSize: 6 })
      });
      if (ok && data?.success) {
        showToast(`Batch completed: ${data.processed} products checked (${data.successCount} verified, ${data.changedCount} changed prices, ${data.failureCount} failed).`);
        fetchProductsAndStats();
      } else {
        setActionError(`Batch failed: ${error || data?.error}`);
      }
    } catch (err: any) {
      setActionError(`Batch error: ${err.message}`);
    } finally {
      setBatchRunning(false);
    }
  };

  // Save Melbourne 6:00 AM Schedule & Pricing Rules
  const handleSavePricingConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPricingConfig(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/pricing-config', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          schedule: pricingConfig.schedule,
          rules: pricingConfig.rules
        })
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to save pricing configuration');
      }
      setPricingConfig(data.pricingConfig);
      if (data.stats) setStats(data.stats);
      showToast('Melbourne daily scheduler and pricing engine rules saved.');
    } catch (err: any) {
      setActionError(err.message || 'Failed to save pricing configuration');
    } finally {
      setSavingPricingConfig(false);
    }
  };

  // Run Melbourne Daily 6 AM Check Now
  const handleRunDailyMonitorNow = async () => {
    setRunningDailyMonitor(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/daily-monitor/run', {
        method: 'POST',
        headers,
        body: JSON.stringify({ force: true, maxBatchSize: 15 })
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Daily monitor run failed');
      }
      showToast(data.centrecomRun?.reason || 'Daily Centre Com & prebuilt price monitor completed.');
      await fetchProductsAndStats();
    } catch (err: any) {
      setActionError(err.message || 'Daily monitor run failed');
    } finally {
      setRunningDailyMonitor(false);
    }
  };

  // Approve or Reject Pending Price Change
  const handleReviewPendingPrice = async (productId: string, approve: boolean) => {
    setReviewingPriceId(productId);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/firebase/products/${encodeURIComponent(productId)}/review-price`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({ approve })
        }
      );
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to review pending price change');
      }
      if (isFirebaseAdminSignedIn() && data.product) {
        await syncProductToFirestore(data.product);
      }
      showToast(approve ? 'Flagged supplier price change approved.' : 'Flagged price change rejected.');
      await fetchProductsAndStats();
    } catch (err: any) {
      setActionError(err.message || 'Price review failed');
    } finally {
      setReviewingPriceId(null);
    }
  };

  // Open Per-Product Pricing & Image Controls Modal
  const handleOpenControls = (prod: ProductItem) => {
    setModalError(null);
    setControlsTarget(prod);
    setCtrlPriceLocked(Boolean(prod.priceLocked));
    setCtrlMonitoringPaused(Boolean(prod.monitoringPaused));
    setCtrlOverridePrice(
      prod.productOverridePriceAUD !== null && prod.productOverridePriceAUD !== undefined
        ? String(prod.productOverridePriceAUD)
        : ''
    );
    setCtrlSupplierCost(
      prod.supplierCostAUD !== null && prod.supplierCostAUD !== undefined
        ? String(prod.supplierCostAUD)
        : prod.priceAUD !== null && prod.priceAUD !== undefined
        ? String(prod.priceAUD)
        : ''
    );
    setCtrlUndersideUrl(prod.undersideImageUrl || '');
  };

  const handleSavePricingControls = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!controlsTarget) return;
    setSavingControls(true);
    setModalError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/firebase/products/${encodeURIComponent(controlsTarget.productId)}/pricing-controls`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            priceLocked: ctrlPriceLocked,
            monitoringPaused: ctrlMonitoringPaused,
            productOverridePriceAUD: ctrlOverridePrice.trim() ? parseFloat(ctrlOverridePrice) : null,
            supplierCostAUD: ctrlSupplierCost.trim() ? parseFloat(ctrlSupplierCost) : undefined,
            undersideImageUrl: ctrlUndersideUrl.trim() ? ctrlUndersideUrl.trim() : null
          })
        }
      );
      if (!ok || !data?.success) {
        setModalError(error || data?.error || 'Failed to save pricing controls');
        return;
      }
      if (isFirebaseAdminSignedIn() && data.product) {
        await syncProductToFirestore(data.product);
      }
      showToast(`Saved pricing & image controls for ${controlsTarget.model}.`);
      setControlsTarget(null);
      await fetchProductsAndStats();
    } catch (err: any) {
      setModalError(err.message || 'Failed to save pricing controls');
    } finally {
      setSavingControls(false);
    }
  };

  // Export Server Price History Audit CSV (authenticated blob download)
  const handleExportAuditCsv = async () => {
    setExportingAuditCsv(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const res = await fetch('/api/admin/price-history/export.csv', { headers });
      if (!res.ok) {
        throw new Error(`Export failed with HTTP ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `qtr-centrecom-price-history-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
      showToast('Downloaded Centre Com audit price history CSV.');
    } catch (err: any) {
      setActionError(err.message || 'Failed to export audit CSV');
    } finally {
      setExportingAuditCsv(false);
    }
  };

  // Reseed / Sync master catalog
  const handleSyncMaster = async () => {
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<any>('/api/firebase/sync-catalog', {
        method: 'POST',
        headers
      });
      if (ok && data?.success) {
        showToast(data.message || `Synchronized master catalogue.`);
        fetchProductsAndStats();
      } else {
        setActionError(error || data?.error || 'Sync failed');
      }
    } catch (err: any) {
      setActionError(`Sync error: ${err.message}`);
    }
  };

  // Push full Centre Com catalogue snapshot directly to Cloud Firestore /products
  const handleSyncAllToFirestore = async () => {
    if (!isFirebaseAdminSignedIn()) {
      setActionError('Sign in with the authorised administrator Google account to sync products to Firestore.');
      return;
    }
    setSyncingFirestore(true);
    setActionError(null);
    try {
      const { syncedCount, skippedCount } = await syncAllProductsToFirestore(products);
      showToast(
        `Synced ${syncedCount} Centre Com product${syncedCount === 1 ? '' : 's'} to Cloud Firestore${
          skippedCount > 0 ? ` (${skippedCount} skipped)` : ''
        }.`
      );
    } catch (err: any) {
      setActionError(err?.message || 'Failed syncing catalogue to Cloud Firestore');
    } finally {
      setSyncingFirestore(false);
    }
  };

  // Open manual verify modal
  const handleOpenManualVerify = (product: ProductItem) => {
    setModalError(null);
    setVerifyProduct(product);
    setManualPrice(product.priceAUD ? product.priceAUD.toString() : '');
    setManualNotes(product.manualVerificationNote || 'Audited against current Centre Com store page');
  };

  // Submit manual verify
  const handleSubmitManualVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!verifyProduct) return;
    setSubmittingManual(true);
    setModalError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/firebase/products/${encodeURIComponent(verifyProduct.productId)}/manual-verify`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            priceAUD: parseFloat(manualPrice),
            adminNotes: manualNotes,
            adminUser: 'Administrator'
          })
        }
      );
      if (ok && data?.success) {
        if (isFirebaseAdminSignedIn() && data.product) {
          await syncProductToFirestore(data.product);
        }
        showToast(`Successfully verified: ${verifyProduct.model} set to ${formatAud(parseFloat(manualPrice))} (Manual Audit Record Created)`);
        setVerifyProduct(null);
        fetchProductsAndStats();
      } else {
        setModalError(error || data?.error || 'Failed to manually verify price');
      }
    } catch (err: any) {
      setModalError(`Error: ${err.message}`);
    } finally {
      setSubmittingManual(false);
    }
  };

  // Open Price History
  const handleViewHistory = async (product: ProductItem) => {
    setHistoryProduct(product);
    setLoadingHistory(true);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data } = await safeFetchJson<any>(
        `/api/firebase/products/${encodeURIComponent(product.productId)}/history`,
        { headers }
      );
      if (ok && data?.success) {
        setHistoryList(data.history || []);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingHistory(false);
    }
  };

  // Add new product
  const handleAddProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddingProduct(true);
    setModalError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/firebase/products', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          productId: newProdId.trim(),
          manufacturer: newManufacturer.trim(),
          model: newModel.trim(),
          category: newCategory,
          productUrl: newUrl.trim(),
          priceAUD: newPrice ? parseFloat(newPrice) : null,
          imageUrl: newImage.trim() || null,
          stockStatus: newStockStatus
        })
      });
      if (ok && data?.success) {
        if (isFirebaseAdminSignedIn() && data.product) {
          await syncProductToFirestore(data.product);
        }
        showToast(`Product added: ${data.product.model}`);
        setShowAddModal(false);
        setNewProdId('');
        setNewManufacturer('');
        setNewModel('');
        setNewUrl('');
        setNewPrice('');
        setNewImage('');
        setNewStockStatus('in_stock');
        fetchProductsAndStats();
      } else {
        setModalError(error || data?.error || 'Failed to add product');
      }
    } catch (err: any) {
      setModalError(`Error: ${err.message}`);
    } finally {
      setAddingProduct(false);
    }
  };

  // Open Edit Modal
  const handleOpenEdit = (prod: ProductItem) => {
    setModalError(null);
    setEditTarget(prod);
    setEditManufacturer(prod.manufacturer || '');
    setEditModel(prod.model || '');
    setEditCategory(prod.category || 'cpu');
    setEditUrl(prod.productUrl || '');
    setEditPrice(prod.priceAUD !== null && prod.priceAUD !== undefined ? String(prod.priceAUD) : '');
    setEditImageUrl(prod.imageUrl || '');
    setEditUndersideImageUrl(prod.undersideImageUrl || '');
    setEditStockStatus(prod.stockStatus || 'in_stock');
    setEditSpecsJson(JSON.stringify(prod.specifications || {}, null, 2));
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editTarget) return;
    setModalError(null);

    let parsedSpecs: Record<string, any> = {};
    try {
      parsedSpecs = JSON.parse(editSpecsJson || '{}');
    } catch {
      setModalError('Specifications must be valid JSON (e.g. {"socket": "AM5"}).');
      return;
    }

    setSavingEdit(true);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/firebase/products/${encodeURIComponent(editTarget.productId)}`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            manufacturer: editManufacturer.trim(),
            model: editModel.trim(),
            category: editCategory,
            productUrl: editUrl.trim(),
            priceAUD: editPrice ? parseFloat(editPrice) : undefined,
            imageUrl: editImageUrl.trim() || null,
            undersideImageUrl: editUndersideImageUrl.trim() || null,
            stockStatus: editStockStatus,
            specifications: parsedSpecs
          })
        }
      );
      if (!ok || !data?.success) {
        setModalError(error || data?.error || 'Failed to update product');
        return;
      }
      if (isFirebaseAdminSignedIn() && data.product) {
        await syncProductToFirestore(data.product);
      }
      showToast(`Updated ${data.product.model}.`);
      setEditTarget(null);
      await fetchProductsAndStats();
    } catch (err: any) {
      setModalError(err.message || 'Error updating product');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDeleteProduct = async () => {
    if (!deleteTarget) return;
    setDeletingProduct(true);
    setModalError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/firebase/products/${encodeURIComponent(deleteTarget.productId)}`,
        {
          method: 'DELETE',
          headers
        }
      );
      if (!ok || !data?.success) {
        setModalError(error || data?.error || 'Failed to delete product');
        return;
      }
      if (isFirebaseAdminSignedIn()) {
        await deleteProductFromFirestore(deleteTarget.productId);
      }
      showToast(`Deleted product "${deleteTarget.model}".`);
      setDeleteTarget(null);
      await fetchProductsAndStats();
    } catch (err: any) {
      setModalError(err.message || 'Error deleting product');
    } finally {
      setDeletingProduct(false);
    }
  };

  // Export CSV
  const handleExportCsv = () => {
    const headers = ['Product ID', 'Manufacturer', 'Model', 'Category', 'Supplier Cost AUD', 'Selling Price AUD', 'Price Locked', 'Monitoring Paused', 'Status', 'Centre Com URL', 'Last Checked', 'Last Successful Check'];
    const rows = products.map((p) => [
      `"${p.productId}"`,
      `"${p.manufacturer}"`,
      `"${p.model.replace(/"/g, '""')}"`,
      `"${p.category}"`,
      p.supplierCostAUD ?? p.priceAUD ?? '',
      p.sellingPriceAUD ?? p.priceAUD ?? '',
      p.priceLocked ? 'Yes' : 'No',
      p.monitoringPaused ? 'Yes' : 'No',
      `"${p.status}"`,
      `"${p.productUrl}"`,
      `"${p.lastCheckedAt || ''}"`,
      `"${p.lastSuccessfulCheckAt || ''}"`
    ]);
    const csvContent = 'data:text/csv;charset=utf-8,' + [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `centrecom_pricing_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const [repairingCatalogue, setRepairingCatalogue] = useState(false);

  const handleRepairCatalogue = async () => {
    setRepairingCatalogue(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/repair-centrecom-catalog', {
        method: 'POST',
        headers
      });
      if (ok && data?.success) {
        setActionNotice(`Catalogue Repair Complete: verified ${data.repairedCount} Centre Com product entries with Australian AUD pricing and direct links.`);
        await fetchProductsAndStats();
      } else {
        setActionError(error || data?.error || 'Failed to repair catalogue');
      }
    } catch (err: any) {
      console.error('Error repairing catalogue:', err);
      setActionError('Network error while running catalogue repair');
    } finally {
      setRepairingCatalogue(false);
    }
  };

  const handleOpenModeration = (prod: ProductItem) => {
    setModalError(null);
    setModerateTarget(prod);
    setModUrl(prod.productUrl || '');
    setModImageUrl(prod.imageUrl || '');
    setModUndersideImageUrl(prod.undersideImageUrl || '');
    setModPrice(prod.priceAUD !== null && prod.priceAUD !== undefined ? String(prod.priceAUD) : '');
    setModIsBoxPhoto(Boolean(prod.isBoxPhoto));
    setModUrlVerified(Boolean(prod.centreComUrlVerified));
    setModNote(prod.manualVerificationNote || '');
  };

  const handleSubmitModeration = async (
    action: 'approve_publish' | 'reject_box_photo' | 'flag_issue' | 'unpublish'
  ) => {
    if (!moderateTarget) return;
    setSavingModeration(true);
    setModalError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/admin/products/${encodeURIComponent(moderateTarget.productId)}/moderation`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            action,
            productUrl: modUrl.trim() || undefined,
            imageUrl: modImageUrl.trim() || undefined,
            undersideImageUrl: modUndersideImageUrl.trim() || null,
            priceAUD: modPrice ? parseFloat(modPrice) : undefined,
            isBoxPhoto: action === 'reject_box_photo' ? true : modIsBoxPhoto,
            centreComUrlVerified: action === 'approve_publish' ? true : modUrlVerified,
            note: modNote.trim() || undefined
          })
        }
      );
      if (!ok || !data?.success) {
        setModalError(error || data?.error || 'Moderation update failed');
        return;
      }
      if (isFirebaseAdminSignedIn() && data.product) {
        await syncProductToFirestore(data.product);
      }
      showToast(data.message || 'Moderation status updated.');
      setModerateTarget(null);
      await fetchProductsAndStats();
    } catch (err: any) {
      setModalError(err.message || 'Failed saving moderation action');
    } finally {
      setSavingModeration(false);
    }
  };

  const handleAiCatalogueAudit = async () => {
    setAuditingAi(true);
    setAiAuditSummary(null);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/ai-catalogue/audit', {
        method: 'POST',
        headers,
        body: JSON.stringify({ category: categoryFilter !== 'all' ? categoryFilter : undefined })
      });
      if (ok && data?.success) {
        setAiAuditSummary(data.aiSummary || 'Audit completed.');
      } else {
        setActionError(error || data?.error || 'AI Audit failed');
      }
    } catch (err: any) {
      setActionError(`AI Audit error: ${err.message}`);
    } finally {
      setAuditingAi(false);
    }
  };

  const handleRunAiPriceChecker = async () => {
    setCheckingAiPrice(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/ai-price-checker', {
        method: 'POST',
        headers,
        body: JSON.stringify(categoryFilter !== 'all' ? { category: categoryFilter } : {})
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'AI Price Checker failed');
      }
      setAiPriceReport({
        checkedAt: data.checkedAt,
        totalInspected: data.totalInspected,
        flaggedCount: data.flaggedCount,
        findings: data.findings || [],
        aiSummary: data.aiSummary || ''
      });
    } catch (err: any) {
      setActionError(`AI Price Checker error: ${err.message}`);
    } finally {
      setCheckingAiPrice(false);
    }
  };

  const loadImportHistory = async () => {
    setLoadingImportHistory(true);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data } = await safeFetchJson<any>('/api/admin/catalogue/import-history', { headers });
      if (ok && data?.success) {
        setImportHistory(data.history || []);
        if (data.coverage) setCoverageSummary(data.coverage);
      }
    } catch (err: any) {
      setImportError(err.message || 'Failed to load import history');
    } finally {
      setLoadingImportHistory(false);
    }
  };

  const handlePreviewImport = async () => {
    setImportError(null);
    setImportPreviewResult(null);
    if (!importRawText.trim()) {
      setImportError('Paste CSV/JSON rows or upload a file first.');
      return;
    }
    setImportPreviewing(true);
    try {
      const headers = await getAdminAuthHeaders(true);
      const payload =
        importFormat === 'json'
          ? { format: 'json', rows: JSON.parse(importRawText) }
          : { format: 'csv', csvText: importRawText };
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/catalogue/import-preview', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Import preview failed');
      }
      setImportPreviewResult({
        totalRows: data.totalRows || 0,
        validRows: data.validRows || [],
        invalidRows: data.invalidRows || [],
        duplicates: data.duplicates || [],
        metrics: data.metrics || null
      });
      if (data.coverage) setCoverageSummary(data.coverage);
    } catch (err: any) {
      setImportError(err.message || 'Could not parse import payload');
    } finally {
      setImportPreviewing(false);
    }
  };

  const handleCommitImport = async () => {
    setImportError(null);
    setImportCommitting(true);
    try {
      const headers = await getAdminAuthHeaders(true);
      const payload =
        importFormat === 'json'
          ? { format: 'json', rows: JSON.parse(importRawText) }
          : { format: 'csv', csvText: importRawText };
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/catalogue/import-commit', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to commit catalogue import');
      }
      showToast(data.batch?.summary || 'Catalogue import committed.');
      if (data.coverage) setCoverageSummary(data.coverage);
      setImportRawText('');
      setImportPreviewResult(null);
      await fetchProductsAndStats();
      await loadImportHistory();
      setImportTab('history');
    } catch (err: any) {
      setImportError(err.message || 'Import commit failed');
    } finally {
      setImportCommitting(false);
    }
  };

  const handleRetryImportBatch = async (batchId: string) => {
    setImportError(null);
    setRetryingBatchId(batchId);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/admin/catalogue/import-retry/${encodeURIComponent(batchId)}`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({})
        }
      );
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Retry failed batch failed');
      }
      showToast(
        data.message ||
          `Retried batch ${batchId}: ${data.retriedCount || 0} applied, ${data.remainingFailures || 0} remaining.`
      );
      await fetchProductsAndStats();
      await loadImportHistory();
    } catch (err: any) {
      setImportError(err.message || 'Retry failed');
    } finally {
      setRetryingBatchId(null);
    }
  };

  const handleRunExpansionCrawl = async (opts: { resume: boolean; retryFailed?: boolean }) => {
    setCrawlRunning(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/catalogue/crawl', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          resume: opts.resume,
          retryFailed: Boolean(opts.retryFailed),
          maxPagesPerCategory: 5
        })
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Centre Com expansion crawl failed');
      }
      setExpansionProgress(data.progress || null);
      if (data.progress?.status === 'paused_waf') {
        setShowHtmlFallback(true);
      }
      showToast(data.progress?.lastMessage || 'Centre Com expansion status updated.');
      await fetchProductsAndStats();
    } catch (err: any) {
      setActionError(err.message || 'Centre Com crawl failed');
    } finally {
      setCrawlRunning(false);
    }
  };

  const handleIngestCategoryHtml = async () => {
    if (!htmlFallbackText.trim()) {
      setActionError('Paste saved Centre Com category page HTML first.');
      return;
    }
    setCrawlRunning(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/catalogue/crawl', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          resume: true,
          htmlPayloads: [
            {
              category: htmlFallbackCategory,
              sourceUrl: htmlFallbackUrl.trim() || undefined,
              html: htmlFallbackText
            }
          ]
        })
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Centre Com HTML ingestion failed');
      }
      setExpansionProgress(data.progress || null);
      setHtmlFallbackText('');
      showToast(data.progress?.lastMessage || 'Ingested Centre Com category HTML.');
      await fetchProductsAndStats();
    } catch (err: any) {
      setActionError(err.message || 'Centre Com HTML ingestion failed');
    } finally {
      setCrawlRunning(false);
    }
  };

  const handleResetExpansionProgress = async () => {
    setCrawlRunning(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/catalogue/crawl/reset', {
        method: 'POST',
        headers
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to reset crawl checkpoint');
      }
      setExpansionProgress(data.progress || null);
      showToast('Centre Com expansion checkpoint reset cleanly.');
    } catch (err: any) {
      setActionError(err.message || 'Failed to reset checkpoint');
    } finally {
      setCrawlRunning(false);
    }
  };

  const handleRollbackImport = async (batchId: string) => {
    setImportError(null);
    setRollingBackId(batchId);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/admin/catalogue/import-rollback/${encodeURIComponent(batchId)}`,
        {
          method: 'POST',
          headers
        }
      );
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Rollback failed');
      }
      showToast(data.message || `Rolled back batch ${batchId}.`);
      await fetchProductsAndStats();
      await loadImportHistory();
    } catch (err: any) {
      setImportError(err.message || 'Rollback failed');
    } finally {
      setRollingBackId(null);
    }
  };

  const moderationStats = useMemo(() => {
    const now = Date.now();
    return {
      published: products.filter((p) => p.published === true).length,
      awaiting: products.filter((p) => (p.imageReviewStatus || 'awaiting_verified_photo') === 'awaiting_verified_photo').length,
      rejectedBox: products.filter((p) => p.imageReviewStatus === 'rejected_box_photo' || p.isBoxPhoto).length,
      missingPhoto: products.filter((p) => !p.imageUrl).length,
      outdated: products.filter(
        (p) => !p.lastSuccessfulCheckAt || now - new Date(p.lastSuccessfulCheckAt).getTime() > 48 * 3600 * 1000
      ).length,
      duplicates: duplicateIds.size
    };
  }, [products, duplicateIds]);

  // Filtered products list
  const filteredProducts = useMemo(() => {
    const now = Date.now();
    return products.filter((p) => {
      const matchesSearch =
        !search ||
        p.model.toLowerCase().includes(search.toLowerCase()) ||
        p.manufacturer.toLowerCase().includes(search.toLowerCase()) ||
        p.productId.toLowerCase().includes(search.toLowerCase());

      const isOutdated =
        !p.lastSuccessfulCheckAt || now - new Date(p.lastSuccessfulCheckAt).getTime() > 48 * 3600 * 1000;

      const matchesStatus =
        statusFilter === 'all' ||
        (statusFilter === 'active' && p.status === 'active') ||
        (statusFilter === 'stale' && p.status === 'stale') ||
        (statusFilter === 'needs_review' && p.status === 'needs_review') ||
        (statusFilter === 'price_check_failed' && p.status === 'price_check_failed') ||
        (statusFilter === 'unavailable' && p.status === 'unavailable') ||
        (statusFilter === 'outdated' && isOutdated);

      const matchesCategory = categoryFilter === 'all' || p.category === categoryFilter;

      const revStatus = p.imageReviewStatus || 'awaiting_verified_photo';
      const matchesReview =
        reviewFilter === 'all' ||
        (reviewFilter === 'published' && p.published === true) ||
        (reviewFilter === 'awaiting' && revStatus === 'awaiting_verified_photo') ||
        (reviewFilter === 'rejected_box' && (revStatus === 'rejected_box_photo' || p.isBoxPhoto)) ||
        (reviewFilter === 'flagged' && revStatus === 'flagged') ||
        (reviewFilter === 'missing_photo' && !p.imageUrl) ||
        (reviewFilter === 'duplicates' && duplicateIds.has(p.productId));

      return matchesSearch && matchesStatus && matchesCategory && matchesReview;
    });
  }, [products, duplicateIds, search, statusFilter, categoryFilter, reviewFilter]);

  return (
    <div className="space-y-6">
      {/* Error Banner */}
      {actionError && (
        <div className="p-4 rounded-2xl bg-rose-50 text-rose-800 border border-rose-200 text-xs font-bold flex items-center justify-between shadow-xs">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button type="button" onClick={() => setActionError(null)} className="text-rose-500 hover:text-rose-800">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Toast Notice */}
      {actionNotice && (
        <div className="p-4 rounded-2xl bg-slate-900 text-amber-400 border border-amber-500/40 text-xs font-bold flex items-center justify-between shadow-lg animate-fade-in">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{actionNotice}</span>
          </div>
          <button onClick={() => setActionNotice(null)} className="text-slate-400 hover:text-white">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header & Primary Actions */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-3xl border border-slate-200 shadow-xs">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 border border-amber-500/20">
              Exclusive Primary Source: Centre Com
            </span>
          </div>
          <h2 className="text-xl font-black text-slate-900">Centre Com Price Manager</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Cloud Firestore product catalog with automated price refresh, rate limiting, and auditable history.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleRunDailyMonitorNow}
            disabled={runningDailyMonitor}
            className="px-4 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs flex items-center gap-2 transition-all shadow-xs"
          >
            <CalendarClock className={`w-3.5 h-3.5 ${runningDailyMonitor ? 'animate-spin' : ''}`} />
            <span>{runningDailyMonitor ? 'Checking 6 AM Batch...' : 'Run Daily 6 AM Check Now'}</span>
          </button>

          <button
            type="button"
            onClick={handleRunBatch}
            disabled={batchRunning}
            className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-black disabled:bg-slate-300 text-amber-400 border border-amber-500/40 font-bold text-xs flex items-center gap-2 transition-all shadow-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${batchRunning ? 'animate-spin' : ''}`} />
            <span>{batchRunning ? 'Processing Batch...' : 'Run Scheduled Batch'}</span>
          </button>

          <button
            type="button"
            onClick={handleSyncMaster}
            className="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5 text-amber-500" />
            <span>Sync Catalogue</span>
          </button>

          <button
            type="button"
            onClick={handleSyncAllToFirestore}
            disabled={syncingFirestore}
            className="px-3.5 py-2.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-xs flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <Upload className={`w-3.5 h-3.5 ${syncingFirestore ? 'animate-bounce' : 'text-emerald-600'}`} />
            <span>{syncingFirestore ? 'Syncing Firestore...' : 'Bulk Sync to Firestore'}</span>
          </button>

          <button
            type="button"
            onClick={handleRepairCatalogue}
            disabled={repairingCatalogue}
            className="px-3.5 py-2.5 rounded-xl bg-amber-500/10 hover:bg-amber-500/20 text-amber-700 border border-amber-500/30 font-bold text-xs flex items-center gap-1.5 transition-colors disabled:opacity-50"
            title="Batch repair and audit Centre Com direct product links and Australian pricing"
          >
            <Sparkles className={`w-3.5 h-3.5 ${repairingCatalogue ? 'animate-spin text-amber-600' : 'text-amber-600'}`} />
            <span>{repairingCatalogue ? 'Repairing...' : 'Repair Centre Com Products'}</span>
          </button>

          <button
            type="button"
            onClick={handleAiCatalogueAudit}
            disabled={auditingAi}
            className="px-3.5 py-2.5 rounded-xl bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-xs flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <Sparkles className={`w-3.5 h-3.5 ${auditingAi ? 'animate-spin' : ''}`} />
            <span>{auditingAi ? 'Auditing...' : 'AI Audit (Gemini)'}</span>
          </button>

          <button
            type="button"
            onClick={handleRunAiPriceChecker}
            disabled={checkingAiPrice}
            className="px-3.5 py-2.5 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 font-bold text-xs flex items-center gap-1.5 transition-colors disabled:opacity-50"
          >
            <Tag className={`w-3.5 h-3.5 ${checkingAiPrice ? 'animate-spin' : ''}`} />
            <span>{checkingAiPrice ? 'Checking Prices...' : 'AI Price Checker'}</span>
          </button>

          {onOpenGeminiAutomation && (
            <button
              type="button"
              onClick={onOpenGeminiAutomation}
              className="px-3.5 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-300 font-bold text-xs flex items-center gap-1.5 transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5 text-amber-600" />
              <span>Gemini AI &amp; Key Settings</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setImportError(null);
              setShowImportModal(true);
              loadImportHistory();
            }}
            className="px-3.5 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 border border-slate-200 font-bold text-xs flex items-center gap-1.5 transition-colors"
          >
            <Upload className="w-3.5 h-3.5 text-amber-600" />
            <span>Import CSV/JSON</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setModalError(null);
              setShowAddModal(true);
            }}
            className="px-3.5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5 transition-all shadow-xs"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>Add Part</span>
          </button>

          <button
            type="button"
            onClick={handleExportAuditCsv}
            disabled={exportingAuditCsv}
            className="px-3 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs flex items-center gap-1.5 transition-colors disabled:opacity-50"
            title="Export Server Price Audit History CSV"
          >
            <History className="w-3.5 h-3.5 text-slate-600" />
            <span>{exportingAuditCsv ? 'Exporting...' : 'Audit CSV'}</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            className="p-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 hover:text-slate-900 transition-colors"
            title="Export Product Snapshot CSV"
          >
            <Download className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* AI Audit Summary */}
      {aiAuditSummary && (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50 p-4 text-xs text-indigo-950 space-y-1">
          <div className="flex items-center justify-between font-bold">
            <span>Gemini Catalogue Quality Audit Report</span>
            <button type="button" onClick={() => setAiAuditSummary(null)} className="text-indigo-500 hover:text-indigo-900">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="whitespace-pre-line leading-relaxed">{aiAuditSummary}</div>
        </div>
      )}

      {/* AI Price Checker Findings Panel */}
      {aiPriceReport && (
        <div className="rounded-2xl border border-sky-200 bg-sky-50 p-4 text-xs text-sky-950 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="font-black text-sm">AI Price Checker Results</div>
              <div className="text-[11px] text-sky-800">
                Inspected {aiPriceReport.totalInspected} items · {aiPriceReport.flaggedCount} flagged ·{' '}
                {new Date(aiPriceReport.checkedAt).toLocaleString('en-AU')}
              </div>
            </div>
            <button type="button" onClick={() => setAiPriceReport(null)} className="text-sky-600 hover:text-sky-900">
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="whitespace-pre-line rounded-xl bg-white/80 border border-sky-200 p-3 leading-relaxed">
            {aiPriceReport.aiSummary}
          </div>
          {aiPriceReport.findings.length > 0 && (
            <div className="max-h-56 overflow-y-auto divide-y divide-sky-200/70 rounded-xl border border-sky-200 bg-white">
              {aiPriceReport.findings.map((f) => (
                <div key={f.productId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                  <div>
                    <span className="font-bold text-slate-900">{f.name}</span>
                    <span className="ml-2 font-mono text-[10px] text-slate-500">{f.productId}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {f.flags.map((flag) => (
                      <span key={flag} className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">
                        {flag}
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Metrics Row */}
      {stats && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
            <div className="text-[10px] font-bold uppercase text-slate-400">Total Tracked</div>
            <div className="text-xl font-black text-slate-900 font-mono mt-1">{stats.totalProducts}</div>
            <div className="text-[10px] text-slate-500 mt-0.5">
              Monitored: {stats.monitoredCount ?? stats.totalProducts} · Paused: {stats.pausedMonitoringCount ?? 0}
            </div>
          </div>
          <div className="p-4 rounded-2xl bg-emerald-50/60 border border-emerald-200 shadow-xs">
            <div className="text-[10px] font-bold uppercase text-emerald-700">Published Live</div>
            <div className="text-xl font-black text-emerald-800 font-mono mt-1">{moderationStats.published}</div>
            <div className="text-[10px] text-emerald-600 mt-0.5">Locked prices: {stats.priceLockedCount ?? 0}</div>
          </div>
          <div className="p-4 rounded-2xl bg-amber-50/60 border border-amber-200 shadow-xs">
            <div className="text-[10px] font-bold uppercase text-amber-700">Awaiting / Missing Photo</div>
            <div className="text-xl font-black text-amber-800 font-mono mt-1">{moderationStats.missingPhoto}</div>
            <div className="text-[10px] text-amber-600 mt-0.5">Held from public store</div>
          </div>
          <div className="p-4 rounded-2xl bg-rose-50/60 border border-rose-200 shadow-xs">
            <div className="text-[10px] font-bold uppercase text-rose-700">Pending Price Review</div>
            <div className="text-xl font-black text-rose-800 font-mono mt-1">
              {stats.pendingReviewChangesCount ?? products.filter((p) => p.pendingReviewChange).length}
            </div>
            <div className="text-[10px] text-rose-600 mt-0.5">
              Duplicates: {moderationStats.duplicates} · Box: {moderationStats.rejectedBox}
            </div>
          </div>
          <div className="p-4 rounded-2xl bg-orange-50/60 border border-orange-200 shadow-xs">
            <div className="text-[10px] font-bold uppercase text-orange-700">Outdated (&gt;48h)</div>
            <div className="text-xl font-black text-orange-800 font-mono mt-1">{moderationStats.outdated}</div>
            <div className="text-[10px] text-orange-600 mt-0.5">Price check overdue</div>
          </div>
          <div className="p-4 rounded-2xl bg-slate-100 border border-slate-200 shadow-xs">
            <div className="text-[10px] font-bold uppercase text-slate-600">History Logs</div>
            <div className="text-xl font-black text-slate-900 font-mono mt-1">{stats.totalHistoryRecords}</div>
            <div className="text-[10px] text-slate-500 mt-0.5">Audit entries preserved</div>
          </div>
        </div>
      )}

      {/* Pending Price Review Queue */}
      {products.some((p) => p.pendingReviewChange) && (
        <div className="bg-amber-50 border border-amber-300 rounded-3xl p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <span className="text-[10px] font-black uppercase tracking-wider text-amber-800">
                Suspicious Supplier Price Shift Queue
              </span>
              <h3 className="text-sm font-black text-slate-900">
                Pending Price Review ({products.filter((p) => p.pendingReviewChange).length} item(s))
              </h3>
            </div>
            <span className="text-[11px] text-amber-900 font-semibold">
              Changes exceeding ±{pricingConfig.rules.suspiciousChangePercentThreshold}% require admin approval before applying to storefront prices.
            </span>
          </div>

          <div className="overflow-x-auto bg-white rounded-2xl border border-amber-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-amber-100/60 text-amber-950 font-bold uppercase text-[10px]">
                <tr>
                  <th className="p-3">Product</th>
                  <th className="p-3">Current Supplier / Selling</th>
                  <th className="p-3">Detected New Supplier / Selling</th>
                  <th className="p-3">Shift % &amp; Reason</th>
                  <th className="p-3 text-right">Decision</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-100">
                {products
                  .filter((p) => p.pendingReviewChange)
                  .map((p) => {
                    const pending = p.pendingReviewChange!;
                    const busy = reviewingPriceId === p.productId;
                    return (
                      <tr key={p.productId}>
                        <td className="p-3">
                          <div className="font-bold text-slate-900">{p.manufacturer} {p.model}</div>
                          <div className="text-[10px] font-mono text-slate-400">{p.productId}</div>
                        </td>
                        <td className="p-3 font-mono">
                          <div>Supplier: {formatAud(p.supplierCostAUD ?? p.priceAUD ?? 0)}</div>
                          <div className="text-slate-500">Selling: {formatAud(p.sellingPriceAUD ?? p.priceAUD ?? 0)}</div>
                        </td>
                        <td className="p-3 font-mono font-bold text-slate-900">
                          <div>Supplier: {formatAud(pending.newSupplierCost)}</div>
                          <div className="text-amber-700">Selling: {formatAud(pending.newSellingPrice)}</div>
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded bg-rose-100 text-rose-800 font-bold text-[10px]">
                            {pending.percentageChange > 0 ? '+' : ''}{pending.percentageChange}%
                          </span>
                          <div className="text-[11px] text-slate-600 mt-1">{pending.reason}</div>
                        </td>
                        <td className="p-3 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleReviewPendingPrice(p.productId, true)}
                            className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px]"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleReviewPendingPrice(p.productId, false)}
                            className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[11px]"
                          >
                            Reject
                          </button>
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Melbourne 6:00 AM Daily Scheduler & Pricing Engine Rules */}
      <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <CalendarClock className="w-4 h-4 text-amber-500" />
              <h3 className="text-sm font-black text-slate-900">
                Melbourne 6:00 AM Daily Scheduler &amp; Pricing Engine Rules
              </h3>
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Melbourne Time: <strong className="font-mono text-slate-800">{stats?.melbourneTimeNow || 'Australia/Melbourne'}</strong>
              {' · '}Last Daily Run: <strong className="font-mono text-slate-800">{stats?.lastMelbourneRunDate || 'Not yet run today'}</strong>
              {stats?.nextScheduledMelbourneRunIso && (
                <>
                  {' · '}Next 6:00 AM Run: <strong className="font-mono text-slate-800">{new Date(stats.nextScheduledMelbourneRunIso).toLocaleString('en-AU', { timeZone: 'Australia/Melbourne' })}</strong>
                </>
              )}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowMonitorRuns((v) => !v)}
              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs"
            >
              {showMonitorRuns ? 'Hide Run Logs' : `Monitor Run Logs (${dailyMonitorRuns.length})`}
            </button>
            <button
              type="button"
              onClick={() => setShowSchedulerPanel((v) => !v)}
              className="px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs"
            >
              {showSchedulerPanel ? 'Collapse Rules' : 'Configure Rules'}
            </button>
          </div>
        </div>

        {showMonitorRuns && (
          <div className="p-4 bg-slate-50 border-b border-slate-200 space-y-2 text-xs">
            <div className="font-bold text-slate-800">Recent Daily Melbourne Monitor Executions</div>
            {dailyMonitorRuns.length === 0 ? (
              <div className="text-slate-500 py-2">No daily monitor runs logged yet.</div>
            ) : (
              <div className="overflow-x-auto bg-white rounded-2xl border border-slate-200">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-50 text-slate-600 uppercase font-bold text-[10px]">
                    <tr>
                      <th className="p-2.5">Melbourne Date</th>
                      <th className="p-2.5">Trigger</th>
                      <th className="p-2.5">Checked / Updated</th>
                      <th className="p-2.5">Pending Review / Failed</th>
                      <th className="p-2.5">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {dailyMonitorRuns.slice(0, 10).map((run) => (
                      <tr key={run.id}>
                        <td className="p-2.5 font-mono font-bold text-slate-900">
                          {run.runDateMelbourne}
                          <div className="text-[10px] font-normal text-slate-400">
                            {new Date(run.startedAt).toLocaleTimeString('en-AU')}
                          </div>
                        </td>
                        <td className="p-2.5">{run.triggerSource}</td>
                        <td className="p-2.5 font-mono">
                          {run.processedCount} checked · {run.updatedCount} updated
                        </td>
                        <td className="p-2.5 font-mono">
                          {run.pendingReviewCount} review · {run.failedCount} failed
                        </td>
                        <td className="p-2.5 text-slate-600">{run.reason || (run.skipped ? 'Skipped' : 'Completed')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {showSchedulerPanel && (
          <form onSubmit={handleSavePricingConfig} className="p-5 space-y-4 text-xs">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                <label className="flex items-center gap-2 font-bold text-slate-800">
                  <input
                    type="checkbox"
                    checked={pricingConfig.schedule.enabled}
                    onChange={(e) =>
                      setPricingConfig((prev) => ({
                        ...prev,
                        schedule: { ...prev.schedule, enabled: e.target.checked }
                      }))
                    }
                    className="h-4 w-4 accent-amber-500"
                  />
                  <span>Enable 6 AM Melbourne Check</span>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[10px] text-slate-500 font-semibold">Hour (0-23)</span>
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={pricingConfig.schedule.hourMelbourne}
                      onChange={(e) =>
                        setPricingConfig((prev) => ({
                          ...prev,
                          schedule: { ...prev.schedule, hourMelbourne: Number(e.target.value) || 0 }
                        }))
                      }
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono bg-white"
                    />
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 font-semibold">Minute (0-59)</span>
                    <input
                      type="number"
                      min={0}
                      max={59}
                      value={pricingConfig.schedule.minuteMelbourne}
                      onChange={(e) =>
                        setPricingConfig((prev) => ({
                          ...prev,
                          schedule: { ...prev.schedule, minuteMelbourne: Number(e.target.value) || 0 }
                        }))
                      }
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono bg-white"
                    />
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                <label className="block font-bold text-slate-800">Pricing Engine Mode</label>
                <select
                  value={pricingConfig.rules.mode}
                  onChange={(e) =>
                    setPricingConfig((prev) => ({
                      ...prev,
                      rules: { ...prev.rules, mode: e.target.value as 'centrecom_passthrough' | 'markup_margin' }
                    }))
                  }
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-semibold"
                >
                  <option value="centrecom_passthrough">Centre Com Passthrough (AUD RRP)</option>
                  <option value="markup_margin">Supplier Cost + Markup / Margin</option>
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[10px] text-slate-500 font-semibold">Markup %</span>
                    <input
                      type="number"
                      min={0}
                      step="0.5"
                      value={pricingConfig.rules.markupPercent}
                      onChange={(e) =>
                        setPricingConfig((prev) => ({
                          ...prev,
                          rules: { ...prev.rules, markupPercent: Number(e.target.value) || 0 }
                        }))
                      }
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono bg-white"
                    />
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 font-semibold">Margin %</span>
                    <input
                      type="number"
                      min={0}
                      max={89}
                      step="0.5"
                      value={pricingConfig.rules.marginPercent}
                      onChange={(e) =>
                        setPricingConfig((prev) => ({
                          ...prev,
                          rules: { ...prev.rules, marginPercent: Number(e.target.value) || 0 }
                        }))
                      }
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono bg-white"
                    />
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                <label className="block font-bold text-slate-800">Rounding &amp; Floor Rules</label>
                <select
                  value={pricingConfig.rules.roundingMode}
                  onChange={(e) =>
                    setPricingConfig((prev) => ({
                      ...prev,
                      rules: { ...prev.rules, roundingMode: e.target.value as 'none' | 'nearest_dollar' | '99_cents' }
                    }))
                  }
                  className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white font-semibold"
                >
                  <option value="none">Exact Cents (No Rounding)</option>
                  <option value="nearest_dollar">Nearest Whole Dollar</option>
                  <option value="99_cents">.99 Cents Ending</option>
                </select>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <span className="text-[10px] text-slate-500 font-semibold">Min Sell AUD</span>
                    <input
                      type="number"
                      min={0}
                      step="1"
                      value={pricingConfig.rules.minSellingPriceAUD}
                      onChange={(e) =>
                        setPricingConfig((prev) => ({
                          ...prev,
                          rules: { ...prev.rules, minSellingPriceAUD: Number(e.target.value) || 0 }
                        }))
                      }
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono bg-white"
                    />
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 font-semibold">Min Profit AUD</span>
                    <input
                      type="number"
                      min={0}
                      step="1"
                      value={pricingConfig.rules.minProfitAUD}
                      onChange={(e) =>
                        setPricingConfig((prev) => ({
                          ...prev,
                          rules: { ...prev.rules, minProfitAUD: Number(e.target.value) || 0 }
                        }))
                      }
                      className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono bg-white"
                    />
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                <label className="block font-bold text-slate-800">Safety &amp; Tax Controls</label>
                <div>
                  <span className="text-[10px] text-slate-500 font-semibold">Suspicious Shift Alert (±%)</span>
                  <input
                    type="number"
                    min={1}
                    max={95}
                    value={pricingConfig.rules.suspiciousChangePercentThreshold}
                    onChange={(e) =>
                      setPricingConfig((prev) => ({
                        ...prev,
                        rules: { ...prev.rules, suspiciousChangePercentThreshold: Number(e.target.value) || 25 }
                      }))
                    }
                    className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg font-mono bg-white"
                  />
                </div>
                <label className="flex items-center gap-2 font-semibold text-slate-700 pt-0.5">
                  <input
                    type="checkbox"
                    checked={pricingConfig.rules.gstIncluded}
                    onChange={(e) =>
                      setPricingConfig((prev) => ({
                        ...prev,
                        rules: { ...prev.rules, gstIncluded: e.target.checked }
                      }))
                    }
                    className="h-3.5 w-3.5 accent-amber-500"
                  />
                  <span>AU GST Included (10%)</span>
                </label>
                <label className="flex items-center gap-2 font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={pricingConfig.rules.autoApproveMinorChanges}
                    onChange={(e) =>
                      setPricingConfig((prev) => ({
                        ...prev,
                        rules: { ...prev.rules, autoApproveMinorChanges: e.target.checked }
                      }))
                    }
                    className="h-3.5 w-3.5 accent-amber-500"
                  />
                  <span>Auto-apply minor shifts</span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <span className="text-[11px] text-slate-500">
                Existing customer orders remain price-immutable via order pricing snapshots regardless of future Centre Com supplier shifts.
              </span>
              <button
                type="submit"
                disabled={savingPricingConfig}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-black text-xs flex items-center gap-1.5"
              >
                {savingPricingConfig && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Pricing &amp; Schedule Rules</span>
              </button>
            </div>
          </form>
        )}
      </div>

      {/* Centre Com Catalogue Expansion & Resumable Progress Dashboard */}
      {expansionProgress && (
        <div className="bg-white rounded-3xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-black text-slate-900">
                  Centre Com Catalogue Expansion &amp; Resumable Crawler
                </h3>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                    expansionProgress.status === 'completed'
                      ? 'bg-emerald-100 text-emerald-800'
                      : expansionProgress.status === 'paused_waf'
                      ? 'bg-amber-100 text-amber-900 border border-amber-300'
                      : expansionProgress.status === 'running'
                      ? 'bg-sky-100 text-sky-800'
                      : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {expansionProgress.status === 'paused_waf'
                    ? 'Paused (Cloudflare WAF 403 Checkpoint)'
                    : expansionProgress.status}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {expansionProgress.lastMessage}
                {expansionProgress.lastCategory && (
                  <> · Checkpoint: <strong className="font-mono">{expansionProgress.lastCategory}</strong> (page {expansionProgress.lastPageCompleted})</>
                )}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={crawlRunning}
                onClick={() => handleRunExpansionCrawl({ resume: true })}
                className="px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-black disabled:opacity-50 text-amber-400 font-black text-xs flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${crawlRunning ? 'animate-spin' : ''}`} />
                <span>{crawlRunning ? 'Crawling...' : expansionProgress.lastPageCompleted > 0 ? 'Resume Crawl' : 'Run Live Crawl'}</span>
              </button>
              <button
                type="button"
                onClick={() => setShowHtmlFallback((v) => !v)}
                className="px-3 py-2 rounded-xl bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 font-bold text-xs flex items-center gap-1.5"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{showHtmlFallback ? 'Hide HTML Import' : 'Paste Centre Com HTML'}</span>
              </button>
              {Array.isArray(expansionProgress.errors) && expansionProgress.errors.length > 0 && (
                <button
                  type="button"
                  disabled={crawlRunning}
                  onClick={() => handleRunExpansionCrawl({ resume: true, retryFailed: true })}
                  className="px-3 py-2 rounded-xl bg-amber-100 hover:bg-amber-200 text-amber-900 font-bold text-xs"
                >
                  Retry Failed ({expansionProgress.errors.length})
                </button>
              )}
              <button
                type="button"
                disabled={crawlRunning}
                onClick={handleResetExpansionProgress}
                className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs"
              >
                Reset
              </button>
              <button
                type="button"
                onClick={() => setShowExpansionPanel((v) => !v)}
                className="px-3 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600 font-bold text-xs"
              >
                {showExpansionPanel ? 'Collapse' : 'Expand'}
              </button>
            </div>
          </div>

          {showExpansionPanel && (
            <div className="p-5 space-y-4 text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-2">
                {[
                  { label: 'Discovered', value: expansionProgress.discoveredCount ?? 0, tone: 'bg-slate-50 text-slate-900 border-slate-200' },
                  { label: 'Imported', value: expansionProgress.importedCount ?? 0, tone: 'bg-emerald-50 text-emerald-900 border-emerald-200' },
                  { label: 'Updated', value: expansionProgress.updatedCount ?? 0, tone: 'bg-sky-50 text-sky-900 border-sky-200' },
                  { label: 'Skipped / Same', value: expansionProgress.skippedExistingCount ?? 0, tone: 'bg-slate-50 text-slate-700 border-slate-200' },
                  { label: 'Duplicates', value: expansionProgress.duplicatesDetectedCount ?? 0, tone: 'bg-amber-50 text-amber-900 border-amber-200' },
                  { label: 'Missing Images', value: expansionProgress.missingImagesCount ?? 0, tone: 'bg-rose-50 text-rose-900 border-rose-200' },
                  { label: 'No Specs', value: expansionProgress.incompleteSpecsCount ?? 0, tone: 'bg-orange-50 text-orange-900 border-orange-200' },
                  { label: 'Bad Prices', value: expansionProgress.unverifiedPricesCount ?? 0, tone: 'bg-rose-50 text-rose-900 border-rose-200' },
                  { label: 'Unavailable', value: expansionProgress.unavailableCount ?? 0, tone: 'bg-slate-100 text-slate-700 border-slate-200' },
                  { label: 'In Builder', value: expansionProgress.connectedToBuilderCount ?? 0, tone: 'bg-indigo-50 text-indigo-900 border-indigo-200' }
                ].map((stat) => (
                  <div key={stat.label} className={`rounded-xl border p-2.5 ${stat.tone}`}>
                    <div className="text-[9.5px] font-bold uppercase tracking-wider opacity-75">{stat.label}</div>
                    <div className="text-base font-black font-mono mt-0.5">{stat.value}</div>
                  </div>
                ))}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-slate-800">
                    Category Coverage ({(expansionProgress.completedCategories || []).length} completed · {(expansionProgress.remainingCategories || []).length} remaining)
                  </span>
                  {Array.isArray(expansionProgress.errors) && expansionProgress.errors.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowCrawlErrors((v) => !v)}
                      className="text-[11px] font-bold text-rose-700 hover:underline"
                    >
                      {showCrawlErrors ? 'Hide Crawl Errors' : `Inspect Errors (${expansionProgress.errors.length})`}
                    </button>
                  )}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(expansionProgress.byCategory || {}).map(([cat, info]: [string, any]) => (
                    <span
                      key={cat}
                      className={`px-2 py-1 rounded-lg border text-[10.5px] font-mono ${
                        info.status === 'completed'
                          ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                          : info.status === 'paused_waf'
                          ? 'bg-amber-50 border-amber-300 text-amber-900'
                          : 'bg-white border-slate-200 text-slate-600'
                      }`}
                    >
                      {cat}: {info.imported || 0}+{info.updated || 0}u
                      {info.missingImages > 0 ? ` (${info.missingImages} no-img)` : ''}
                    </span>
                  ))}
                </div>
              </div>

              {showCrawlErrors && Array.isArray(expansionProgress.errors) && expansionProgress.errors.length > 0 && (
                <div className="rounded-2xl border border-rose-200 bg-rose-50/60 p-3 max-h-44 overflow-y-auto space-y-1.5">
                  {expansionProgress.errors.map((err: any, idx: number) => (
                    <div key={`${err.category}-${idx}`} className="flex flex-wrap items-center justify-between gap-2 text-[11px] border-b border-rose-200/60 last:border-b-0 pb-1">
                      <div>
                        <span className="font-mono font-bold text-rose-900">[{err.category}]</span>{' '}
                        <span className="text-rose-800">{err.message}</span>
                      </div>
                      <span className="font-mono text-[10px] text-rose-600">{err.statusCode ? `HTTP ${err.statusCode}` : 'Network'}</span>
                    </div>
                  ))}
                </div>
              )}

              {showHtmlFallback && (
                <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-4 space-y-3">
                  <div>
                    <h4 className="font-black text-slate-900">
                      Browser-Supplied Centre Com Category HTML Fallback
                    </h4>
                    <p className="text-[11px] text-slate-600 mt-0.5">
                      When Centre Com&apos;s Cloudflare WAF blocks automated cloud server HTTP fetches (HTTP 403), open any official{' '}
                      <code className="font-mono">centrecom.com.au</code> category page in your browser, save/copy the rendered page HTML, and ingest it here. Unverified prices or missing/box photos are held automatically.
                    </p>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">Category</label>
                      <select
                        value={htmlFallbackCategory}
                        onChange={(e) => {
                          const cat = e.target.value;
                          setHtmlFallbackCategory(cat);
                          const src = categorySources.find((s) => s.category === cat);
                          if (src?.urls?.[0]) setHtmlFallbackUrl(src.urls[0]);
                        }}
                        className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white font-semibold"
                      >
                        {(categorySources.length > 0
                          ? categorySources
                          : [
                              { category: 'cpu', label: 'Processors (CPUs)', urls: ['https://www.centrecom.com.au/amd-processors'] },
                              { category: 'gpu', label: 'Graphics Cards (GPUs)', urls: ['https://www.centrecom.com.au/nvidia-graphics-cards'] },
                              { category: 'motherboard', label: 'Motherboards', urls: ['https://www.centrecom.com.au/amd-motherboards'] },
                              { category: 'ram', label: 'Memory (RAM)', urls: ['https://www.centrecom.com.au/desktop-ram-memory'] },
                              { category: 'storage', label: 'Storage', urls: ['https://www.centrecom.com.au/nvme-ssd'] },
                              { category: 'psu', label: 'Power Supplies', urls: ['https://www.centrecom.com.au/power-supplies'] },
                              { category: 'case', label: 'PC Cases', urls: ['https://www.centrecom.com.au/pc-cases'] },
                              { category: 'cooler', label: 'CPU Coolers', urls: ['https://www.centrecom.com.au/cpu-coolers'] },
                              { category: 'fan', label: 'Case Fans', urls: ['https://www.centrecom.com.au/case-fans'] },
                              { category: 'thermal_paste', label: 'Thermal Paste', urls: ['https://www.centrecom.com.au/thermal-paste'] },
                              { category: 'monitor', label: 'Monitors', urls: ['https://www.centrecom.com.au/monitors'] },
                              { category: 'keyboard', label: 'Keyboards', urls: ['https://www.centrecom.com.au/keyboards'] },
                              { category: 'mouse', label: 'Mice', urls: ['https://www.centrecom.com.au/mice'] },
                              { category: 'headset', label: 'Headsets', urls: ['https://www.centrecom.com.au/gaming-headsets'] },
                              { category: 'networking', label: 'Networking', urls: ['https://www.centrecom.com.au/networking'] },
                              { category: 'cables_accessories', label: 'Accessories', urls: ['https://www.centrecom.com.au/cables-adapters'] }
                            ]
                        ).map((src) => (
                          <option key={src.category} value={src.category}>
                            {src.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block font-bold text-slate-700 mb-1">Centre Com Category Source URL</label>
                      <input
                        type="url"
                        value={htmlFallbackUrl}
                        onChange={(e) => setHtmlFallbackUrl(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white font-mono text-[11px]"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 cursor-pointer font-bold text-slate-700">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-sky-600" />
                      <span>Upload Saved .html File</span>
                      <input
                        type="file"
                        accept=".html,.htm,text/html"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) f.text().then((txt) => setHtmlFallbackText(txt));
                        }}
                      />
                    </label>
                    <button
                      type="button"
                      disabled={crawlRunning || !htmlFallbackText.trim()}
                      onClick={handleIngestCategoryHtml}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black text-xs"
                    >
                      {crawlRunning ? 'Ingesting...' : 'Parse & Import Category HTML'}
                    </button>
                  </div>
                  <textarea
                    rows={4}
                    value={htmlFallbackText}
                    onChange={(e) => setHtmlFallbackText(e.target.value)}
                    placeholder="Paste rendered HTML from https://www.centrecom.com.au/... category page..."
                    className="w-full p-2.5 rounded-xl border border-slate-300 bg-white font-mono text-[11px]"
                  />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Filters Bar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 bg-white p-3.5 rounded-2xl border border-slate-200">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by model, manufacturer, or part ID..."
            className="w-full pl-9 pr-3 py-2 text-xs border border-slate-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={reviewFilter}
            onChange={(e) => setReviewFilter(e.target.value)}
            className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white font-semibold text-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-500"
          >
            <option value="all">Quality Queue: All ({products.length})</option>
            <option value="missing_photo">Missing Photo ({moderationStats.missingPhoto})</option>
            <option value="duplicates">Duplicate Entries ({moderationStats.duplicates})</option>
            <option value="awaiting">Awaiting Verified Photo ({moderationStats.awaiting})</option>
            <option value="rejected_box">Rejected Box Photo ({moderationStats.rejectedBox})</option>
            <option value="published">Approved &amp; Published ({moderationStats.published})</option>
            <option value="flagged">Flagged Issue</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-500"
          >
            <option value="all">Status: All</option>
            <option value="active">Active (Verified)</option>
            <option value="outdated">Outdated (&gt;48h Check)</option>
            <option value="stale">Stale (Due)</option>
            <option value="needs_review">Needs Review</option>
            <option value="price_check_failed">Failed Check</option>
            <option value="unavailable">Unavailable</option>
          </select>

          <select
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="px-3 py-2 text-xs border border-slate-200 rounded-xl bg-white font-medium text-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-500 capitalize"
          >
            <option value="all">Category: All</option>
            <option value="cpu">CPU</option>
            <option value="motherboard">Motherboard</option>
            <option value="ram">RAM</option>
            <option value="gpu">GPU</option>
            <option value="storage">Storage</option>
            <option value="cooler">Cooler</option>
            <option value="case">Case</option>
            <option value="psu">PSU</option>
            <option value="fans">Fans</option>
            <option value="thermal_paste">Thermal Paste</option>
            <option value="rgb_accessory">RGB Accessory</option>
            <option value="accessories">Accessories</option>
            <option value="os">OS</option>
            <option value="peripherals">Peripherals</option>
            <option value="monitor">Monitors</option>
            <option value="keyboard">Keyboards</option>
            <option value="mouse">Mice</option>
            <option value="headset">Headsets</option>
            <option value="microphone">Microphones</option>
            <option value="mousepad">Mousepads</option>
            <option value="speakers">Speakers</option>
            <option value="controller">Controllers</option>
          </select>

          <button
            type="button"
            onClick={fetchProductsAndStats}
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-xl transition-colors"
            title="Refresh Table"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Products Table */}
      <div className="bg-white rounded-3xl border border-slate-200 overflow-hidden shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold uppercase tracking-wider text-[10px]">
              <tr>
                <th className="px-3 py-3">Component &amp; Model</th>
                <th className="px-2.5 py-3">Category</th>
                <th className="px-2.5 py-3">Centre Com Link</th>
                <th className="px-2.5 py-3">Supplier vs Selling (AUD)</th>
                <th className="px-2.5 py-3">Verification Status</th>
                <th className="px-2.5 py-3">Last Checked</th>
                <th className="px-3 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredProducts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-slate-400">
                    No products matched your search or filter.
                  </td>
                </tr>
              ) : (
                filteredProducts.map((p) => {
                  const isRefreshing = refreshingId === p.productId;
                  return (
                    <tr key={p.productId} className="hover:bg-slate-50/70 transition-colors">
                      {/* Component info */}
                      <td className="px-3 py-3 flex items-center gap-2.5">
                        {p.imageUrl ? (
                          <img
                            src={p.imageUrl}
                            alt={p.model}
                            className="w-9 h-9 object-contain p-1 rounded-xl border border-slate-200 bg-white shrink-0"
                            loading="lazy"
                          />
                        ) : (
                          <div className="w-9 h-9 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-400 shrink-0 font-bold text-[10px]">
                            {p.category.slice(0, 3).toUpperCase()}
                          </div>
                        )}
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-slate-900 truncate max-w-[180px]">{p.model}</span>
                            {duplicateIds.has(p.productId) && (
                              <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 text-[9px] font-black uppercase shrink-0">
                                Duplicate
                              </span>
                            )}
                            {p.undersideImageUrl && (
                              <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-800 text-[9px] font-bold shrink-0">
                                2 views
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono truncate max-w-[190px]">
                            {p.manufacturer} • {p.productId}
                          </div>
                        </div>
                      </td>

                      {/* Category */}
                      <td className="px-2.5 py-3">
                        <span className="uppercase text-[10px] font-black px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 whitespace-nowrap">
                          {p.category}
                        </span>
                        <div className="text-[9px] text-slate-500 mt-0.5 capitalize">
                          {(p.stockStatus || 'in_stock').replace(/_/g, ' ')}
                        </div>
                      </td>

                      {/* Centre Com URL */}
                      <td className="px-2.5 py-3">
                        {p.productUrl ? (
                          <a
                            href={p.productUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-600 hover:text-amber-800 hover:underline max-w-[130px] truncate"
                            title={p.productUrl}
                          >
                            <span className="truncate">centrecom.com.au</span>
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                        ) : (
                          <span className="text-[10px] text-rose-600 font-semibold">Missing URL</span>
                        )}
                      </td>

                      {/* Supplier vs Selling Price + Controls Badges */}
                      <td className="px-2.5 py-3 whitespace-nowrap">
                        <div className="font-mono font-black text-sm text-slate-900">
                          {(p.sellingPriceAUD ?? p.priceAUD) !== null && (p.sellingPriceAUD ?? p.priceAUD) !== undefined
                            ? formatAud((p.sellingPriceAUD ?? p.priceAUD) as number)
                            : '—'}
                        </div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          Supplier: {p.supplierCostAUD !== null && p.supplierCostAUD !== undefined ? formatAud(p.supplierCostAUD) : p.priceAUD ? formatAud(p.priceAUD) : '—'}
                        </div>
                        <div className="flex flex-wrap items-center gap-1 mt-0.5">
                          {p.priceLocked && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-900 text-amber-400 text-[9px] font-bold">
                              <Lock className="w-2.5 h-2.5" /> Locked
                            </span>
                          )}
                          {p.productOverridePriceAUD && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[9px] font-bold">
                              Override {formatAud(p.productOverridePriceAUD)}
                            </span>
                          )}
                          {p.monitoringPaused && (
                            <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[9px] font-bold">
                              <PauseCircle className="w-2.5 h-2.5" /> Paused
                            </span>
                          )}
                          {p.pendingReviewChange && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-amber-200 text-amber-950 text-[9px] font-bold">
                              Review Shift
                            </span>
                          )}
                        </div>
                        {p.manualVerificationNote && (
                          <div className="text-[10px] text-amber-700 font-medium">Manual Stamp</div>
                        )}
                      </td>

                      {/* Status */}
                      <td className="px-2.5 py-3 whitespace-nowrap">
                        {p.status === 'active' && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                            Verified Current
                          </span>
                        )}
                        {p.status === 'stale' && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
                            <Clock className="w-3 h-3" />
                            Stale (Due)
                          </span>
                        )}
                        {p.status === 'needs_review' && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-bold bg-orange-50 text-orange-700 border border-orange-200">
                            <AlertTriangle className="w-3 h-3" />
                            Needs Review
                          </span>
                        )}
                        {p.status === 'price_check_failed' && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                            <AlertOctagon className="w-3 h-3" />
                            Check Failed ({p.refreshAttempts}/3)
                          </span>
                        )}
                        {p.status === 'unavailable' && (
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-bold bg-slate-100 text-slate-600">
                            Unavailable
                          </span>
                        )}
                        {p.lastErrorCode && (
                          <div className="text-[9px] text-rose-600 font-mono mt-0.5 truncate max-w-[120px]" title={p.lastErrorCode}>
                            {p.lastErrorCode}
                          </div>
                        )}
                      </td>

                      {/* Timestamps */}
                      <td className="px-2.5 py-3 text-slate-500 text-[11px] whitespace-nowrap">
                        <div>{p.lastSuccessfulCheckAt ? new Date(p.lastSuccessfulCheckAt).toLocaleDateString('en-AU') : 'Pending'}</div>
                        <div className="text-[10px] text-slate-400">
                          {p.lastSuccessfulCheckAt ? new Date(p.lastSuccessfulCheckAt).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' }) : ''}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="px-3 py-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleRefreshSingle(p.productId)}
                            disabled={isRefreshing}
                            className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
                            title="Refresh price from Centre Com"
                          >
                            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-amber-600' : ''}`} />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenControls(p)}
                            className="p-1.5 text-slate-600 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                            title="Pricing lock, override, pause monitoring & underside view"
                          >
                            <SlidersHorizontal className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenModeration(p)}
                            className={`px-2 py-1 text-[11px] font-bold rounded-lg transition-colors whitespace-nowrap ${
                              p.published
                                ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200'
                                : 'bg-slate-900 text-amber-400 hover:bg-black'
                            }`}
                            title="Moderate Centre Com URL & non-box product photo"
                          >
                            {p.published ? 'Published ✓' : 'Photo/URL Review'}
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenEdit(p)}
                            className="p-1.5 text-slate-600 hover:text-navy hover:bg-slate-100 rounded-lg transition-colors"
                            title="Edit product details, stock & specs"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleOpenManualVerify(p)}
                            className="px-2 py-1 text-[11px] font-bold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors"
                            title="Manually verify & record price"
                          >
                            Price
                          </button>
                          <button
                            type="button"
                            onClick={() => handleViewHistory(p)}
                            className="p-1.5 text-slate-500 hover:text-amber-600 hover:bg-amber-50 rounded-lg transition-colors"
                            title="View price history logs"
                          >
                            <History className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setModalError(null);
                              setDeleteTarget(p);
                            }}
                            className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors"
                            title="Remove product"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Manual Price Verification Modal */}
      {verifyProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black uppercase text-amber-600 tracking-wider">
                  Manual Price Verification
                </span>
                <h3 className="text-base font-black text-slate-900 leading-tight">
                  Verify {verifyProduct.model}
                </h3>
              </div>
              <button onClick={() => setVerifyProduct(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSubmitManualVerify} className="space-y-3.5 text-xs">
              {modalError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                  {modalError}
                </div>
              )}
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
                <div className="text-[11px] text-slate-500">Current Saved Price:</div>
                <div className="font-mono font-black text-slate-900 text-base">
                  {verifyProduct.priceAUD ? formatAud(verifyProduct.priceAUD) : 'Unset'}
                </div>
                <a
                  href={verifyProduct.productUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-[11px] text-amber-600 font-semibold hover:underline pt-1"
                >
                  <span>Open Centre Com Listing</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Verified Centre Com Price in AUD (incl. GST) *
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 font-bold text-slate-400">$</span>
                  <input
                    type="number"
                    step="0.01"
                    min="1"
                    required
                    value={manualPrice}
                    onChange={(e) => setManualPrice(e.target.value)}
                    placeholder="e.g. 319.00"
                    className="w-full pl-7 pr-3 py-2 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono font-bold"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Verification Notes / Source Reference *
                </label>
                <textarea
                  rows={2}
                  required
                  value={manualNotes}
                  onChange={(e) => setManualNotes(e.target.value)}
                  placeholder="e.g. Confirmed in-stock Centre Com retail price matching SKU."
                  className="w-full p-2.5 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setVerifyProduct(null)}
                  className="px-4 py-2 font-bold text-slate-600 hover:text-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingManual}
                  className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black flex items-center gap-1.5 transition-all shadow-xs"
                >
                  {submittingManual ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                  <span>Save Verified Price</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Price History Modal */}
      {historyProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4 max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black uppercase text-amber-600 tracking-wider">
                  Audit History
                </span>
                <h3 className="text-base font-black text-slate-900 leading-tight">
                  Price History: {historyProduct.model}
                </h3>
              </div>
              <button onClick={() => setHistoryProduct(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto space-y-2 text-xs pr-1">
              {loadingHistory ? (
                <div className="p-8 text-center text-slate-400">Loading history logs...</div>
              ) : historyList.length === 0 ? (
                <div className="p-8 text-center text-slate-400">No previous price changes recorded yet.</div>
              ) : (
                historyList.map((entry) => (
                  <div
                    key={entry.id}
                    className="p-3 rounded-2xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-3"
                  >
                    <div>
                      <div className="font-mono font-black text-slate-900 text-sm">
                        {formatAud(entry.priceAUD)}
                      </div>
                      <div className="text-[10px] text-slate-500 mt-0.5">
                        {new Date(entry.checkedAt).toLocaleString('en-AU')} •{' '}
                        <span className="font-semibold text-slate-700">{entry.verificationMethod}</span>
                      </div>
                      {entry.adminNotes && (
                        <div className="text-[10px] text-amber-700 mt-0.5 italic">{entry.adminNotes}</div>
                      )}
                    </div>
                    <div className="text-right">
                      <span
                        className={`text-[10px] font-bold px-2 py-0.5 rounded-full capitalize ${
                          entry.changeType === 'increase'
                            ? 'bg-rose-100 text-rose-800'
                            : entry.changeType === 'decrease'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-700'
                        }`}
                      >
                        {entry.changeType}
                      </span>
                      {entry.previousPriceAUD !== null && (
                        <div className="text-[10px] text-slate-400 line-through mt-0.5">
                          {formatAud(entry.previousPriceAUD)}
                        </div>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setHistoryProduct(null)}
                className="px-4 py-2 font-bold text-xs bg-slate-100 hover:bg-slate-200 rounded-xl"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add Product Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm animate-fade-in">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black uppercase text-amber-600 tracking-wider">
                  New Component
                </span>
                <h3 className="text-base font-black text-slate-900 leading-tight">
                  Add Centre Com Component
                </h3>
              </div>
              <button onClick={() => setShowAddModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddProduct} className="space-y-3 text-xs">
              {modalError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700 mb-1">Unique Product ID *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. cpu-r7-9800x3d"
                  value={newProdId}
                  onChange={(e) => setNewProdId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-xs focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Manufacturer *</label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. AMD, ASUS, Corsair"
                    value={newManufacturer}
                    onChange={(e) => setNewManufacturer(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Category *</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none bg-white"
                  >
                    <option value="cpu">CPU</option>
                    <option value="motherboard">Motherboard</option>
                    <option value="ram">RAM</option>
                    <option value="gpu">GPU</option>
                    <option value="storage">Storage</option>
                    <option value="cooler">Cooler</option>
                    <option value="case">Case</option>
                    <option value="psu">PSU</option>
                    <option value="fans">Fans</option>
                    <option value="thermal_paste">Thermal Paste</option>
                    <option value="rgb_accessory">RGB Accessory</option>
                    <option value="accessories">Accessories</option>
                    <option value="os">OS</option>
                    <option value="peripherals">Peripherals</option>
                    <option value="monitor">Monitor</option>
                    <option value="keyboard">Keyboard</option>
                    <option value="mouse">Mouse</option>
                    <option value="headset">Headset</option>
                    <option value="microphone">Microphone</option>
                    <option value="mousepad">Mousepad</option>
                    <option value="speakers">Speakers</option>
                    <option value="controller">Controller</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Exact Model Name *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. AMD Ryzen 7 9800X3D Processor"
                  value={newModel}
                  onChange={(e) => setNewModel(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Centre Com Product URL * (Must be centrecom.com.au)
                </label>
                <input
                  type="url"
                  required
                  placeholder="https://www.centrecom.com.au/..."
                  value={newUrl}
                  onChange={(e) => setNewUrl(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono text-[11px]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Initial Price (AUD)</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder="e.g. 749.00"
                    value={newPrice}
                    onChange={(e) => setNewPrice(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Image URL (Optional)</label>
                  <input
                    type="url"
                    placeholder="https://..."
                    value={newImage}
                    onChange={(e) => setNewImage(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:outline-none font-mono text-[11px]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Stock Status</label>
                <select
                  value={newStockStatus}
                  onChange={(e) => setNewStockStatus(e.target.value as any)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white focus:ring-2 focus:ring-amber-500 focus:outline-none"
                >
                  <option value="in_stock">In Stock</option>
                  <option value="low_stock">Low Stock</option>
                  <option value="special_order">Special Order</option>
                  <option value="unavailable">Unavailable</option>
                </select>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 font-bold text-slate-600 hover:text-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addingProduct}
                  className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black flex items-center gap-1.5 transition-all shadow-xs"
                >
                  {addingProduct ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
                  <span>Save to Firebase</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* Photo & Centre Com URL Moderation Modal */}
      {moderateTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black uppercase text-amber-600 tracking-wider">
                  Photo &amp; Centre Com URL Moderation
                </span>
                <h3 className="text-base font-black text-slate-900 leading-tight">
                  {moderateTarget.manufacturer} {moderateTarget.model}
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Current status: {moderateTarget.imageReviewStatus || 'awaiting_verified_photo'} · Published: {moderateTarget.published ? 'Yes' : 'No (Held)'}
                </p>
              </div>
              <button onClick={() => setModerateTarget(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              {modalError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Direct Centre Com Product URL (https://www.centrecom.com.au/...)
                </label>
                <input
                  type="url"
                  value={modUrl}
                  onChange={(e) => setModUrl(e.target.value)}
                  placeholder="https://www.centrecom.com.au/..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-[11px]"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Verified Unpackaged Product Photo URL (No box/packaging photos)
                </label>
                <input
                  type="url"
                  value={modImageUrl}
                  onChange={(e) => setModImageUrl(e.target.value)}
                  placeholder="https://... or /images/verified/..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-[11px]"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Verified Underside / Alternate Photo URL (Optional — CPU pads/pin view)
                </label>
                <input
                  type="text"
                  value={modUndersideImageUrl}
                  onChange={(e) => setModUndersideImageUrl(e.target.value)}
                  placeholder="https://... or /images/verified/..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-[11px]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">AUD Retail Price</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={modPrice}
                    onChange={(e) => setModPrice(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono font-bold"
                  />
                </div>
                <div className="flex flex-col justify-end gap-1.5 pb-1">
                  <label className="flex items-center gap-2 font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={modIsBoxPhoto}
                      onChange={(e) => setModIsBoxPhoto(e.target.checked)}
                      className="h-4 w-4 accent-rose-600"
                    />
                    <span>Packaging / Box Photo</span>
                  </label>
                  <label className="flex items-center gap-2 font-semibold text-slate-700">
                    <input
                      type="checkbox"
                      checked={modUrlVerified}
                      onChange={(e) => setModUrlVerified(e.target.checked)}
                      className="h-4 w-4 accent-emerald-600"
                    />
                    <span>Centre Com URL Verified</span>
                  </label>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Moderation Note</label>
                <input
                  type="text"
                  value={modNote}
                  onChange={(e) => setModNote(e.target.value)}
                  placeholder="Optional verification / rejection reason"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-slate-100">
              <div className="flex gap-1.5">
                <button
                  type="button"
                  disabled={savingModeration}
                  onClick={() => handleSubmitModeration('reject_box_photo')}
                  className="px-3 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold"
                >
                  Reject Box Photo
                </button>
                <button
                  type="button"
                  disabled={savingModeration}
                  onClick={() => handleSubmitModeration('flag_issue')}
                  className="px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 font-bold"
                >
                  Flag Issue
                </button>
              </div>
              <button
                type="button"
                disabled={savingModeration}
                onClick={() => handleSubmitModeration('approve_publish')}
                className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black flex items-center gap-1.5"
              >
                <Check className="w-3.5 h-3.5" />
                <span>Approve &amp; Publish</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Edit Product Modal */}
      {editTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black uppercase text-amber-600 tracking-wider">
                  Edit Component
                </span>
                <h3 className="text-base font-black text-slate-900 leading-tight">
                  {editTarget.manufacturer} {editTarget.model}
                </h3>
                <p className="text-[10px] font-mono text-slate-400">{editTarget.productId}</p>
              </div>
              <button onClick={() => setEditTarget(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-3">
              {modalError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                  {modalError}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Manufacturer *</label>
                  <input
                    type="text"
                    required
                    value={editManufacturer}
                    onChange={(e) => setEditManufacturer(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Category *</label>
                  <select
                    value={editCategory}
                    onChange={(e) => setEditCategory(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                  >
                    <option value="cpu">CPU</option>
                    <option value="motherboard">Motherboard</option>
                    <option value="ram">RAM</option>
                    <option value="gpu">GPU</option>
                    <option value="storage">Storage</option>
                    <option value="cooler">Cooler</option>
                    <option value="case">Case</option>
                    <option value="psu">PSU</option>
                    <option value="fans">Fans</option>
                    <option value="thermal_paste">Thermal Paste</option>
                    <option value="rgb_accessory">RGB Accessory</option>
                    <option value="accessories">Accessories</option>
                    <option value="os">OS</option>
                    <option value="peripherals">Peripherals</option>
                    <option value="monitor">Monitor</option>
                    <option value="keyboard">Keyboard</option>
                    <option value="mouse">Mouse</option>
                    <option value="headset">Headset</option>
                    <option value="microphone">Microphone</option>
                    <option value="mousepad">Mousepad</option>
                    <option value="speakers">Speakers</option>
                    <option value="controller">Controller</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Exact Model Name *</label>
                <input
                  type="text"
                  required
                  value={editModel}
                  onChange={(e) => setEditModel(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Centre Com Product URL *</label>
                <input
                  type="url"
                  required
                  value={editUrl}
                  onChange={(e) => setEditUrl(e.target.value)}
                  placeholder="https://www.centrecom.com.au/..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-[11px]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">AUD Price</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={editPrice}
                    onChange={(e) => setEditPrice(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Stock Status</label>
                  <select
                    value={editStockStatus}
                    onChange={(e) => setEditStockStatus(e.target.value as any)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl bg-white"
                  >
                    <option value="in_stock">In Stock</option>
                    <option value="low_stock">Low Stock</option>
                    <option value="special_order">Special Order</option>
                    <option value="unavailable">Unavailable</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Verified Product Image URL</label>
                <input
                  type="text"
                  value={editImageUrl}
                  onChange={(e) => setEditImageUrl(e.target.value)}
                  placeholder="https://... or /images/verified/..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-[11px]"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Verified Underside Image URL (Optional)</label>
                <input
                  type="text"
                  value={editUndersideImageUrl}
                  onChange={(e) => setEditUndersideImageUrl(e.target.value)}
                  placeholder="https://... or /images/verified/..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-[11px]"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Technical Specifications (JSON)</label>
                <textarea
                  rows={4}
                  value={editSpecsJson}
                  onChange={(e) => setEditSpecsJson(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-[11px]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setEditTarget(null)}
                  className="px-4 py-2 font-bold text-slate-600 hover:text-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-black flex items-center gap-1.5"
                >
                  {savingEdit && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Changes</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Product Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black uppercase text-rose-600 tracking-wider">
                  Confirm Removal
                </span>
                <h3 className="text-base font-black text-slate-900 leading-tight">
                  Delete {deleteTarget.manufacturer} {deleteTarget.model}?
                </h3>
              </div>
              <button onClick={() => setDeleteTarget(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            {modalError && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                {modalError}
              </div>
            )}
            <p className="text-slate-600 leading-relaxed">
              This will permanently remove <strong className="font-mono">{deleteTarget.productId}</strong> from the Centre Com catalogue and unpublish it from the PC builder.
            </p>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={deletingProduct}
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 font-bold text-slate-600 hover:text-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingProduct}
                onClick={handleConfirmDeleteProduct}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black flex items-center gap-1.5"
              >
                {deletingProduct && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                <span>Delete Product</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {/* CSV / JSON Catalogue Import & Rollback Modal */}
      {showImportModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs max-h-[90vh] flex flex-col">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black uppercase text-amber-600 tracking-wider">
                  Catalogue Import &amp; Versioning
                </span>
                <h3 className="text-base font-black text-slate-900 leading-tight">
                  Import Centre Com CSV / JSON Catalogue
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  New parts require photo moderation before publishing. Existing SKUs safely update pricing and stock.
                </p>
              </div>
              <button type="button" onClick={() => setShowImportModal(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex gap-2 border-b border-slate-100 pb-2">
              <button
                type="button"
                onClick={() => setImportTab('import')}
                className={`px-3 py-1.5 rounded-lg font-bold ${
                  importTab === 'import' ? 'bg-slate-900 text-amber-400' : 'bg-slate-100 text-slate-600'
                }`}
              >
                Import &amp; Preview
              </button>
              <button
                type="button"
                onClick={() => {
                  setImportTab('history');
                  loadImportHistory();
                }}
                className={`px-3 py-1.5 rounded-lg font-bold flex items-center gap-1 ${
                  importTab === 'history' ? 'bg-slate-900 text-amber-400' : 'bg-slate-100 text-slate-600'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span>Import History &amp; Rollback ({importHistory.length})</span>
              </button>
            </div>

            {importError && (
              <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                {importError}
              </div>
            )}

            <div className="flex-1 overflow-y-auto space-y-3 pr-1">
              {importTab === 'import' ? (
                <>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <label className="font-bold text-slate-700">Format:</label>
                      <select
                        value={importFormat}
                        onChange={(e) => setImportFormat(e.target.value as 'csv' | 'json')}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white font-bold"
                      >
                        <option value="csv">CSV</option>
                        <option value="json">JSON Array</option>
                      </select>
                    </div>
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 cursor-pointer font-bold text-slate-700">
                      <FileSpreadsheet className="w-3.5 h-3.5 text-amber-600" />
                      <span>Upload .csv / .json</span>
                      <input
                        type="file"
                        accept=".csv,.json,text/csv,application/json"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          if (file.name.toLowerCase().endsWith('.json')) setImportFormat('json');
                          else setImportFormat('csv');
                          file.text().then((txt) => setImportRawText(txt));
                        }}
                      />
                    </label>
                  </div>

                  <div>
                    <label className="block font-bold text-slate-700 mb-1">
                      {importFormat === 'csv'
                        ? 'CSV Columns (productId,manufacturer,model,category,priceAUD,productUrl,stockStatus)'
                        : 'JSON Array ([{ "productId", "manufacturer", "model", "category", "priceAUD", "productUrl" }])'}
                    </label>
                    <textarea
                      rows={6}
                      value={importRawText}
                      onChange={(e) => setImportRawText(e.target.value)}
                      placeholder={
                        importFormat === 'csv'
                          ? 'productId,manufacturer,model,category,priceAUD,productUrl,stockStatus\ncpu-r7-9800x3d,AMD,Ryzen 7 9800X3D,cpu,829,https://www.centrecom.com.au/...,in_stock'
                          : '[{"productId":"cpu-r7-9800x3d","manufacturer":"AMD","model":"Ryzen 7 9800X3D","category":"cpu","priceAUD":829}]'
                      }
                      className="w-full p-2.5 border border-slate-300 rounded-xl font-mono text-[11px]"
                    />
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={importPreviewing}
                      onClick={handlePreviewImport}
                      className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-bold flex items-center gap-1.5"
                    >
                      {importPreviewing && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                      <span>Preview Import</span>
                    </button>

                    {importPreviewResult && importPreviewResult.validRows.length > 0 && (
                      <button
                        type="button"
                        disabled={importCommitting}
                        onClick={handleCommitImport}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black flex items-center gap-1.5"
                      >
                        {importCommitting ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                        <span>Commit {importPreviewResult.validRows.length} Valid Row(s)</span>
                      </button>
                    )}
                  </div>

                  {importPreviewResult && (
                    <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center font-bold">
                        <div className="rounded-xl bg-emerald-100 text-emerald-800 p-2">
                          Valid: {importPreviewResult.validRows.length}
                        </div>
                        <div className="rounded-xl bg-sky-100 text-sky-800 p-2">
                          Verified Images: {importPreviewResult.metrics?.verifiedCount ?? 0}
                        </div>
                        <div className="rounded-xl bg-amber-100 text-amber-800 p-2">
                          Duplicates: {importPreviewResult.duplicates.length}
                        </div>
                        <div className="rounded-xl bg-rose-100 text-rose-800 p-2">
                          Failed: {importPreviewResult.invalidRows.length}
                        </div>
                      </div>
                      {importPreviewResult.metrics && (
                        <div className="flex flex-wrap gap-3 text-[11px] text-slate-600 px-1">
                          <span>Found: <strong>{importPreviewResult.metrics.foundCount}</strong></span>
                          <span>Awaiting Image Review: <strong>{importPreviewResult.metrics.unverifiedImagesCount}</strong></span>
                          <span>Missing Specs: <strong>{importPreviewResult.metrics.missingSpecsCount}</strong></span>
                          <span>Unavailable: <strong>{importPreviewResult.metrics.unavailableCount}</strong></span>
                        </div>
                      )}
                      {importPreviewResult.validRows.slice(0, 6).map((r) => (
                        <div key={r.productId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 border border-slate-200">
                          <span className="font-mono font-bold text-slate-900">{r.productId}</span>
                          <span className="text-slate-600">{r.manufacturer} {r.model}</span>
                          <div className="flex items-center gap-2">
                            <a
                              href={r.productUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-amber-600 hover:underline font-semibold inline-flex items-center gap-0.5"
                            >
                              <span>Centre Com</span>
                              <ExternalLink className="w-3 h-3" />
                            </a>
                            <span className="font-bold text-emerald-700">{r.operation} · {formatAud(r.priceAUD)}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {(() => {
                    const cov = coverageSummary || computeCatalogueCoverageSummary(products);
                    return (
                      <div className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2">
                        <div className="font-bold text-slate-800">
                          Centre Com Category Coverage ({cov.completedCategories.length} active / {cov.remainingCategories.length} remaining)
                        </div>
                        <div className="text-[11px] text-slate-600">
                          <strong>Published categories:</strong>{' '}
                          {cov.completedCategories.length > 0 ? cov.completedCategories.join(', ') : 'None yet'}
                        </div>
                        {cov.remainingCategories.length > 0 && (
                          <div className="text-[11px] text-amber-800">
                            <strong>Remaining categories needing verified listings:</strong>{' '}
                            {cov.remainingCategories.join(', ')}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </>
              ) : (
                <div className="space-y-2">
                  {loadingImportHistory ? (
                    <div className="py-8 text-center text-slate-400">Loading import batches...</div>
                  ) : importHistory.length === 0 ? (
                    <div className="py-8 text-center text-slate-400">No CSV/JSON import batches recorded yet.</div>
                  ) : (
                    importHistory.map((batch) => (
                      <div key={batch.batchId} className="p-3 rounded-2xl border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="font-mono font-bold text-slate-900">{batch.batchId}</div>
                          <div className="text-slate-700 font-semibold">{batch.summary}</div>
                          <div className="flex flex-wrap gap-2 text-[10px] text-slate-600 font-mono">
                            {batch.foundCount !== undefined && <span>Found: {batch.foundCount}</span>}
                            {batch.verifiedCount !== undefined && <span>Verified: {batch.verifiedCount}</span>}
                            {batch.createdCount !== undefined && <span>Created: {batch.createdCount}</span>}
                            {batch.updatedCount !== undefined && <span>Updated: {batch.updatedCount}</span>}
                            {batch.duplicatesSkippedCount !== undefined && <span>Dup: {batch.duplicatesSkippedCount}</span>}
                            {batch.missingSpecsCount !== undefined && <span>NoSpecs: {batch.missingSpecsCount}</span>}
                            {batch.failureCount !== undefined && batch.failureCount > 0 && (
                              <span className="text-rose-700 font-bold">Failed: {batch.failureCount}</span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {new Date(batch.importedAt).toLocaleString('en-AU')} · {batch.importedBy}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {Number(batch.failureCount || 0) > 0 && !batch.rolledBackAt && (
                            <button
                              type="button"
                              disabled={retryingBatchId === batch.batchId}
                              onClick={() => handleRetryImportBatch(batch.batchId)}
                              className="px-3 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 font-bold flex items-center gap-1"
                            >
                              <RefreshCw className={`w-3.5 h-3.5 ${retryingBatchId === batch.batchId ? 'animate-spin' : ''}`} />
                              <span>{retryingBatchId === batch.batchId ? 'Retrying...' : 'Retry Failed Batch'}</span>
                            </button>
                          )}
                          {batch.rolledBackAt ? (
                            <span className="px-2.5 py-1 rounded-lg bg-slate-200 text-slate-600 font-bold text-[10px]">
                              Rolled Back
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={rollingBackId === batch.batchId}
                              onClick={() => handleRollbackImport(batch.batchId)}
                              className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold flex items-center gap-1"
                            >
                              <RotateCcw className="w-3.5 h-3.5" />
                              <span>{rollingBackId === batch.batchId ? 'Restoring...' : 'Rollback'}</span>
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Per-Product Pricing & Image Controls Modal */}
      {controlsTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-sm">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] font-black uppercase text-amber-600 tracking-wider">
                  Per-Product Pricing &amp; Image Controls
                </span>
                <h3 className="text-base font-black text-slate-900 leading-tight">
                  {controlsTarget.manufacturer} {controlsTarget.model}
                </h3>
                <p className="text-[10px] font-mono text-slate-400">{controlsTarget.productId}</p>
              </div>
              <button type="button" onClick={() => setControlsTarget(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSavePricingControls} className="space-y-3">
              {modalError && (
                <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 font-semibold">
                  {modalError}
                </div>
              )}

              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 space-y-2">
                <label className="flex items-center gap-2 font-bold text-slate-800">
                  <input
                    type="checkbox"
                    checked={ctrlPriceLocked}
                    onChange={(e) => setCtrlPriceLocked(e.target.checked)}
                    className="h-4 w-4 accent-amber-500"
                  />
                  <span>Lock Selling Price (prevent automated daily updates from changing customer price)</span>
                </label>
                <label className="flex items-center gap-2 font-bold text-slate-800">
                  <input
                    type="checkbox"
                    checked={ctrlMonitoringPaused}
                    onChange={(e) => setCtrlMonitoringPaused(e.target.checked)}
                    className="h-4 w-4 accent-rose-600"
                  />
                  <span>Pause Daily Monitoring for this SKU</span>
                </label>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Supplier Cost (AUD)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={ctrlSupplierCost}
                    onChange={(e) => setCtrlSupplierCost(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Manual Selling Override (AUD)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={ctrlOverridePrice}
                    onChange={(e) => setCtrlOverridePrice(e.target.value)}
                    placeholder="Blank = rule engine"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Verified Underside Image URL (Strict No-Placeholder Verified Photo Only)
                </label>
                <input
                  type="text"
                  value={ctrlUndersideUrl}
                  onChange={(e) => setCtrlUndersideUrl(e.target.value)}
                  placeholder="https://... or /images/verified/..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono text-[11px]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setControlsTarget(null)}
                  className="px-4 py-2 font-bold text-slate-600 hover:text-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingControls}
                  className="px-5 py-2.5 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-black flex items-center gap-1.5"
                >
                  {savingControls && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Pricing Controls</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
