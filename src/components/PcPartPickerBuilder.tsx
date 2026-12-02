import React, { useState, useMemo, useEffect } from 'react';
import {
  Cpu,
  Check,
  AlertCircle,
  AlertTriangle,
  Info,
  Search,
  ShoppingCart,
  Share2,
  Scale,
  Tag,
  Trash2,
  X,
  Eye,
  PackageCheck,
  Sparkles,
  ShieldCheck,
  CheckCircle2,
  RefreshCw,
  Bookmark,
  Download,
  FolderOpen,
  Wand2,
  Plus,
  Minus,
  Copy,
  Pencil,
  Zap
} from 'lucide-react';
import {
  BuilderPart,
  BUILDER_CATEGORIES,
  BUILDER_PARTS,
  isPublishedVerifiedPart,
  isVerifiedNonPlaceholderImage
} from '../data/builderCatalog.ts';
import {
  BUILD_TEMPLATES,
  BuildTemplateDefinition,
  resolveBuildTemplate
} from '../data/buildTemplates.ts';
import {
  evaluateBuildCompatibility,
  CompatibilityReport,
  SuggestedAlternative
} from '../utils/compatibility.ts';
import { Motherboard3DViewer } from './Motherboard3DViewer.tsx';
import { ProductImageWithPreview } from './ProductImageWithPreview.tsx';
import { ComponentComparisonModal } from './ComponentComparisonModal.tsx';
import {
  CustomerSuppliedPartModal,
  CustomerSuppliedPartData
} from './CustomerSuppliedPartModal.tsx';
import { CustomerSuppliedMotherboardModal } from './CustomerSuppliedMotherboardModal.tsx';
import { CustomerSuppliedDisclosureModal } from './CustomerSuppliedDisclosureModal.tsx';
import { CheaperPriceCheckerModal } from './CheaperPriceCheckerModal.tsx';
import { PriceChangeModal, PriceDifferenceItem } from './PriceChangeModal.tsx';
import {
  PeripheralsWarningModal,
  isPeripheralsAcknowledged
} from './PeripheralsWarningModal.tsx';
import {
  formatAud,
  CustomPcProduct,
  resolveAssemblyPackage
} from '../utils/pricing.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import { auth } from '../firebase.ts';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  fetchProductsFromFirestore,
  fetchCustomerSavedBuildsFromFirestore,
  saveSavedBuildToFirestore,
  deleteSavedBuildFromFirestore,
  saveCustomPcQuoteToFirestore,
  mergeRecordsByReference
} from '../utils/firestoreSync.ts';
import { useCart } from '../context/CartContext.tsx';
import {
  computeBuildCostBreakdown,
  evaluateSavedBuildDrift,
  filterStepPartsByCompatibility,
  type SavedBuildDriftReport
} from '../utils/savedBuildUtils.ts';

interface PcPartPickerBuilderProps {
  onNavigateToCheckout?: () => void;
  onRequestQuote?: (parts: Record<string, BuilderPart>, total: number) => void;
}

const BUILDER_STORAGE_KEY = 'qtr_builder_draft_v2';
const SAVED_BUILDS_STORAGE_KEY = 'qtr_saved_builds_v1';

interface FanSelectionItem {
  part: BuilderPart;
  quantity: number;
}

interface SavedBuildEntry {
  id: string;
  name: string;
  platform: 'AMD' | 'Intel' | null;
  partIds: Record<string, string>;
  partPrices?: Record<string, number>;
  extraStorageIds?: string[];
  fanItems?: Array<{ id: string; quantity: number }>;
  assemblyPackageId?: string;
  totalAud: number;
  savedAt: string;
}

const ACCESSORY_CATEGORY_GROUP: BuilderPart['category'][] = [
  'accessories',
  'thermal_paste',
  'rgb_accessory'
];

const PERIPHERAL_CATEGORY_GROUP: BuilderPart['category'][] = [
  'peripherals',
  'monitor',
  'keyboard',
  'mouse',
  'headset',
  'microphone',
  'mousepad',
  'speakers',
  'controller'
];

const STEP_LIST: Array<{
  category: BuilderPart['category'];
  label: string;
  optional?: boolean;
}> = [
  { category: 'cpu', label: 'CPU' },
  { category: 'cooler', label: 'CPU Cooler' },
  { category: 'motherboard', label: 'Motherboard' },
  { category: 'ram', label: 'Memory' },
  { category: 'gpu', label: 'Graphics Card' },
  { category: 'storage', label: 'Storage' },
  { category: 'psu', label: 'Power Supply' },
  { category: 'case', label: 'Case' },
  { category: 'fans', label: 'Additional Fans', optional: true },
  { category: 'accessories', label: 'Thermal Paste & Accessories', optional: true },
  { category: 'os', label: 'Operating System', optional: true },
  { category: 'peripherals', label: 'Monitors & Peripherals', optional: true }
];

export const PcPartPickerBuilder: React.FC<PcPartPickerBuilderProps> = ({
  onNavigateToCheckout
}) => {
  const { addToCart, assemblyPackages, buildServiceId } = useCart();

  // Active platform & step (starts unselected when no saved draft, matching Base44)
  const [platform, setPlatform] = useState<'AMD' | 'Intel' | null>(() => {
    try {
      const saved = localStorage.getItem(BUILDER_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.platform === 'AMD' || parsed.platform === 'Intel') return parsed.platform;
      }
    } catch {}
    return null;
  });

  const [activeCategory, setActiveCategory] = useState<BuilderPart['category']>('cpu');

  const [selectedParts, setSelectedParts] = useState<Partial<Record<BuilderPart['category'], BuilderPart>>>(() => {
    try {
      const saved = localStorage.getItem(BUILDER_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.selectedParts) return parsed.selectedParts;
      }
    } catch {}
    return {};
  });

  const [customerSuppliedParts, setCustomerSuppliedParts] = useState<
    Partial<Record<BuilderPart['category'], CustomerSuppliedPartData>>
  >(() => {
    try {
      const saved = localStorage.getItem(BUILDER_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (parsed.customerSuppliedParts) return parsed.customerSuppliedParts;
      }
    } catch {}
    return {};
  });

  const [extraStorage, setExtraStorage] = useState<BuilderPart[]>(() => {
    try {
      const saved = localStorage.getItem(BUILDER_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed.extraStorage)) return parsed.extraStorage;
      }
    } catch {}
    return [];
  });

  const [selectedFans, setSelectedFans] = useState<FanSelectionItem[]>(() => {
    try {
      const saved = localStorage.getItem(BUILDER_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed.selectedFans)) return parsed.selectedFans;
      }
    } catch {}
    return [];
  });

  const enabledPackages = useMemo(
    () => assemblyPackages.filter((pkg) => pkg.enabled !== false),
    [assemblyPackages]
  );
  const [selectedBuildService, setSelectedBuildService] = useState<string>(buildServiceId || 'medium');

  // Persist builder state on device as user goes
  useEffect(() => {
    try {
      localStorage.setItem(
        BUILDER_STORAGE_KEY,
        JSON.stringify({
          platform,
          selectedParts,
          customerSuppliedParts,
          extraStorage,
          selectedFans
        })
      );
    } catch {}
  }, [platform, selectedParts, customerSuppliedParts, extraStorage, selectedFans]);

  // Filters & search in center pane
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedBrand, setSelectedBrand] = useState('All');
  const [priceSort, setPriceSort] = useState<'asc' | 'desc'>('asc');
  const [priceRange, setPriceRange] = useState<'all' | 'under250' | '250to600' | 'over600'>('all');
  const [attributeFilter, setAttributeFilter] = useState<string>('All');
  const [subCategoryFilter, setSubCategoryFilter] = useState<string>('All');
  const [showIncompatibleParts, setShowIncompatibleParts] = useState<boolean>(false);

  // AI Build Assistant & Saved Builds state
  const [aiAssistOpen, setAiAssistOpen] = useState(false);
  const [aiPrompt, setAiPrompt] = useState('');
  const [aiBudgetAUD, setAiBudgetAUD] = useState<number>(2200);
  const [aiUseCase, setAiUseCase] = useState('Gaming');
  const [aiAssistLoading, setAiAssistLoading] = useState(false);
  const [aiAssistError, setAiAssistError] = useState<string | null>(null);
  const [aiAssistExplanation, setAiAssistExplanation] = useState<string | null>(null);

  const [savedBuilds, setSavedBuilds] = useState<SavedBuildEntry[]>(() => {
    try {
      const raw = localStorage.getItem(SAVED_BUILDS_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [firebaseUser, setFirebaseUser] = useState<User | null>(() => auth.currentUser);
  const [savingCloudBuild, setSavingCloudBuild] = useState(false);
  const [savedBuildCloudStatus, setSavedBuildCloudStatus] = useState<string | null>(null);
  const [savedBuildCloudError, setSavedBuildCloudError] = useState<string | null>(null);
  const [saveModalOpen, setSaveModalOpen] = useState(false);
  const [saveBuildName, setSaveBuildName] = useState('');
  const [savedBuildsOpen, setSavedBuildsOpen] = useState(false);
  const [savedBuildDriftNotice, setSavedBuildDriftNotice] = useState<string | null>(null);
  const [savedBuildDriftReport, setSavedBuildDriftReport] = useState<SavedBuildDriftReport | null>(null);
  const [editingSavedId, setEditingSavedId] = useState<string | null>(null);
  const [editingSavedName, setEditingSavedName] = useState('');
  const [quoteModalOpen, setQuoteModalOpen] = useState(false);
  const [quoteName, setQuoteName] = useState('');
  const [quoteEmail, setQuoteEmail] = useState('');
  const [quotePhone, setQuotePhone] = useState('');
  const [quoteNotes, setQuoteNotes] = useState('');
  const [submittingQuote, setSubmittingQuote] = useState(false);
  const [quoteSuccessRef, setQuoteSuccessRef] = useState<string | null>(null);
  const [quoteError, setQuoteError] = useState<string | null>(null);
  const [pendingSharedBuildParam, setPendingSharedBuildParam] = useState<string | null>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      return params.get('build');
    } catch {
      return null;
    }
  });

  // Modals & notifications
  const [modalCustomerSupplyingCategory, setModalCustomerSupplyingCategory] = useState<{
    category: BuilderPart['category'];
    label: string;
  } | null>(null);
  const [isMotherboardSuppliedModalOpen, setIsMotherboardSuppliedModalOpen] = useState(false);
  const [showSuppliedDisclosureModal, setShowSuppliedDisclosureModal] = useState(false);
  const [hasAgreedSuppliedDisclosure, setHasAgreedSuppliedDisclosure] = useState(false);
  const [pendingActionAfterDisclosure, setPendingActionAfterDisclosure] = useState<'cart' | 'checkout' | null>(null);
  const [showPeripheralsModal, setShowPeripheralsModal] = useState(() => !isPeripheralsAcknowledged());
  const [peripheralsTriggerMode, setPeripheralsTriggerMode] = useState<'entry' | 'checkout'>(() =>
    isPeripheralsAcknowledged() ? 'checkout' : 'entry'
  );
  const [compatBlockNotice, setCompatBlockNotice] = useState<string | null>(null);

  const [isPriceCheckerOpen, setIsPriceCheckerOpen] = useState(false);
  const [priceCheckerInitialPart, setPriceCheckerInitialPart] = useState<BuilderPart | null>(null);

  const [publishedServerProducts, setPublishedServerProducts] = useState<Record<string, any>>({});
  const [priceChangeModalOpen, setPriceChangeModalOpen] = useState(false);
  const [recheckPriceChanges, setRecheckPriceChanges] = useState<PriceDifferenceItem[]>([]);
  const [recheckOriginalTotal, setRecheckOriginalTotal] = useState(0);
  const [recheckRevisedTotal, setRecheckRevisedTotal] = useState(0);

  const [compareParts, setCompareParts] = useState<BuilderPart[]>([]);
  const [isCompareModalOpen, setIsCompareModalOpen] = useState(false);
  const [previewMobo, setPreviewMobo] = useState<BuilderPart | null>(null);
  const [pendingPlatformSwitch, setPendingPlatformSwitch] = useState<'AMD' | 'Intel' | null>(null);
  const [copiedShare, setCopiedShare] = useState(false);
  const [addedNotice, setAddedNotice] = useState(false);
  const [aiCompatibility, setAiCompatibility] = useState<{
    loading: boolean;
    aiGuidance: string | null;
    error: string | null;
    checkedAt: string | null;
  }>({ loading: false, aiGuidance: null, error: null, checkedAt: null });

  // Load strictly published, photo-verified Centre Com products from API + Firestore
  useEffect(() => {
    let isMounted = true;
    Promise.all([
      safeFetchJson<any>('/api/catalogue/published').catch(() => ({ ok: false, data: null })),
      fetchProductsFromFirestore(true).catch(() => [])
    ])
      .then(([res, fsProducts]) => {
        if (!isMounted) return;
        const map: Record<string, any> = {};
        for (const p of fsProducts || []) {
          const key = p.productId || p.id;
          if (!key) continue;
          if (!p.published || p.isBoxPhoto || p.imageReviewStatus !== 'verified') continue;
          if (!isVerifiedNonPlaceholderImage(p.imageUrl)) continue;
          const rawCat = String(p.category || 'accessories').toLowerCase();
          const normCat =
            rawCat === 'fan'
              ? 'fans'
              : rawCat === 'networking' || rawCat === 'cables_accessories'
              ? 'accessories'
              : rawCat;
          map[key] = {
            productId: key,
            id: key,
            name: p.model || p.name || key,
            brand: p.brand || p.manufacturer || 'Centre Com',
            category: normCat,
            price: Number(p.sellingPriceAUD ?? p.priceAUD ?? 0),
            image: p.imageUrl,
            undersideImageUrl: p.undersideImageUrl || null,
            published: true,
            imageReviewStatus: 'verified',
            imageSource: p.imageSource || 'centrecom',
            isBoxPhoto: false,
            stockStatus: p.stockStatus || 'in_stock',
            socket: p.socket,
            ramType: p.ramType,
            formFactor: p.formFactor,
            wattage: p.wattage,
            specs: p.specifications || {}
          };
        }
        if (res.ok && res.data?.success) {
          (res.data.products || []).forEach((p: any) => {
            const key = p.productId || p.id;
            if (!key) return;
            const rawCat = String(p.category || 'accessories').toLowerCase();
            const normCat =
              rawCat === 'fan'
                ? 'fans'
                : rawCat === 'networking' || rawCat === 'cables_accessories'
                ? 'accessories'
                : rawCat;
            map[key] = { ...map[key], ...p, category: normCat };
          });
        }
        setPublishedServerProducts(map);
      })
      .catch(() => {});
    return () => {
      isMounted = false;
    };
  }, []);

  // Sync saved builds from Firestore & QTR Customer Account whenever user auth changes
  useEffect(() => {
    let active = true;
    const unsub = onAuthStateChanged(auth, async (user) => {
      if (!active) return;
      setFirebaseUser(user);
      if (user?.email) {
        setQuoteName((prev) => prev || user.displayName || '');
        setQuoteEmail((prev) => prev || user.email || '');
      }
      if (!user) return;
      try {
        const token = await user.getIdToken();
        const [apiRes, fsBuilds] = await Promise.all([
          safeFetchJson<any>('/api/customer/me', {
            headers: { Authorization: `Bearer ${token}` }
          }),
          fetchCustomerSavedBuildsFromFirestore(user.uid, user.email)
        ]);
        if (!active) return;
        const apiBuilds =
          apiRes.ok && apiRes.data?.success && Array.isArray(apiRes.data.account?.savedBuilds)
            ? apiRes.data.account.savedBuilds
            : [];
        const localBuilds: SavedBuildEntry[] = (() => {
          try {
            const raw = localStorage.getItem(SAVED_BUILDS_STORAGE_KEY);
            const parsed = raw ? JSON.parse(raw) : [];
            return Array.isArray(parsed) ? parsed : [];
          } catch {
            return [];
          }
        })();
        const normalizedMerged = mergeRecordsByReference(
          mergeRecordsByReference(fsBuilds, apiBuilds),
          localBuilds
        )
          .map((b: any) => ({
            ...b,
            savedAt: b.savedAt || b.updatedAt || b.createdAt || new Date().toISOString()
          }))
          .slice(0, 25);
        setSavedBuilds(normalizedMerged);
        try {
          localStorage.setItem(SAVED_BUILDS_STORAGE_KEY, JSON.stringify(normalizedMerged));
        } catch {}
      } catch (err: any) {
        if (active) {
          setSavedBuildCloudError(err?.message || 'Unable to load cloud saved builds.');
        }
      }
    });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const mergedCatalogParts = useMemo(() => {
    const byId = new Map<string, BuilderPart>();
    for (const part of BUILDER_PARTS) {
      const serverItem = publishedServerProducts[part.id];
      const { centreComUrl: _stripped, ...cleanPart } = part as any;
      if (serverItem) {
        const srvSpecs = serverItem.specs || serverItem.specifications || {};
        byId.set(part.id, {
          ...cleanPart,
          price: typeof serverItem.price === 'number' ? serverItem.price : typeof serverItem.priceAUD === 'number' ? serverItem.priceAUD : part.price,
          image: serverItem.image || serverItem.imageUrl || part.image,
          undersideImageUrl: serverItem.undersideImageUrl ?? cleanPart.undersideImageUrl ?? null,
          published: Boolean(serverItem.published),
          imageReviewStatus: serverItem.imageReviewStatus,
          imageSource: serverItem.imageSource,
          isBoxPhoto: Boolean(serverItem.isBoxPhoto),
          socket: serverItem.socket || srvSpecs.socket || part.socket,
          ramType: serverItem.ramType || srvSpecs.ramType || part.ramType,
          formFactor: serverItem.formFactor || srvSpecs.formFactor || part.formFactor,
          wattage: Number(serverItem.wattage || srvSpecs.wattage || part.wattage || 0),
          specs: { ...(part.specs || {}), ...srvSpecs },
          priceStatus: 'current',
          stockStatus: serverItem.stockStatus || 'in_stock'
        });
      } else {
        byId.set(part.id, cleanPart as BuilderPart);
      }
    }
    for (const [id, srv] of Object.entries(publishedServerProducts)) {
      if (!byId.has(id)) {
        const srvSpecs = srv.specs || srv.specifications || {};
        byId.set(id, {
          id,
          name: srv.name || srv.model || id,
          brand: srv.brand || srv.manufacturer || 'Centre Com',
          category: srv.category,
          platform: 'Both',
          price: Number(srv.price ?? srv.priceAUD ?? 0),
          image: srv.image || srv.imageUrl || '',
          undersideImageUrl: srv.undersideImageUrl ?? null,
          wattage: Number(srv.wattage || srvSpecs.wattage || 0),
          socket: srv.socket || srvSpecs.socket,
          ramType: srv.ramType || srvSpecs.ramType,
          formFactor: srv.formFactor || srvSpecs.formFactor,
          published: Boolean(srv.published),
          imageReviewStatus: srv.imageReviewStatus,
          imageSource: srv.imageSource,
          isBoxPhoto: Boolean(srv.isBoxPhoto),
          priceStatus: 'current',
          stockStatus: srv.stockStatus || 'in_stock',
          specs: srvSpecs,
          description: `${srv.brand || srv.manufacturer || ''} ${srv.name || srv.model || id}`.trim()
        });
      }
    }
    return Array.from(byId.values());
  }, [publishedServerProducts]);

  // Restore ?build=... shared configuration once catalog is loaded
  useEffect(() => {
    if (!pendingSharedBuildParam || mergedCatalogParts.length === 0) return;
    try {
      const jsonStr = decodeURIComponent(escape(atob(pendingSharedBuildParam)));
      const payload = JSON.parse(jsonStr);
      if (payload && typeof payload === 'object') {
        const nextParts: Partial<Record<BuilderPart['category'], BuilderPart>> = {};
        const partMap = new Map(mergedCatalogParts.map((p) => [p.id, p]));
        Object.entries(payload.partIds || {}).forEach(([cat, partId]) => {
          const found = partMap.get(String(partId));
          if (found) nextParts[cat as BuilderPart['category']] = found;
        });
        if (Object.keys(nextParts).length > 0) {
          setSelectedParts(nextParts);
          if (payload.platform === 'AMD' || payload.platform === 'Intel') {
            setPlatform(payload.platform);
          } else if (nextParts.cpu?.platform === 'AMD' || nextParts.cpu?.platform === 'Intel') {
            setPlatform(nextParts.cpu.platform);
          }
        }
        if (Array.isArray(payload.extraStorageIds)) {
          const nextExtra = payload.extraStorageIds
            .map((id: string) => partMap.get(String(id)))
            .filter(Boolean) as BuilderPart[];
          setExtraStorage(nextExtra);
        }
        if (Array.isArray(payload.fanItems)) {
          const nextFans = payload.fanItems
            .map((f: any) => {
              const p = partMap.get(String(f.id));
              return p ? { part: p, quantity: Math.max(1, Math.min(8, Number(f.quantity || 1))) } : null;
            })
            .filter(Boolean) as FanSelectionItem[];
          setSelectedFans(nextFans);
        }
      }
    } catch {
      // Ignore malformed share tokens cleanly
    } finally {
      setPendingSharedBuildParam(null);
    }
  }, [pendingSharedBuildParam, mergedCatalogParts]);

  // Switch Category cleanly and reset category filters
  const handleSelectStepCategory = (cat: BuilderPart['category']) => {
    setActiveCategory(cat);
    setSearchQuery('');
    setSelectedBrand('All');
    setPriceRange('all');
    setAttributeFilter('All');
    setSubCategoryFilter('All');
    setShowIncompatibleParts(false);
  };

  // Platform switching with compatibility check
  const handlePlatformClick = (targetPlatform: 'AMD' | 'Intel') => {
    if (targetPlatform === platform) return;
    const currentCpu = selectedParts.cpu;
    const currentMobo = selectedParts.motherboard;
    const hasConflict =
      (currentCpu && currentCpu.platform !== 'Both' && currentCpu.platform !== targetPlatform) ||
      (currentMobo && currentMobo.platform !== 'Both' && currentMobo.platform !== targetPlatform);
    if (hasConflict) {
      setPendingPlatformSwitch(targetPlatform);
    } else {
      setPlatform(targetPlatform);
    }
  };

  const confirmPlatformSwitch = () => {
    if (!pendingPlatformSwitch) return;
    const nextPlatform = pendingPlatformSwitch;
    setSelectedParts((prev) => {
      const next = { ...prev };
      if (next.cpu && next.cpu.platform !== 'Both' && next.cpu.platform !== nextPlatform) {
        delete next.cpu;
      }
      if (next.motherboard && next.motherboard.platform !== 'Both' && next.motherboard.platform !== nextPlatform) {
        delete next.motherboard;
      }
      return next;
    });
    setPlatform(nextPlatform);
    setPendingPlatformSwitch(null);
  };

  // Deterministic hardware compatibility engine (socket, DDR, clearance, radiator, multi-storage, multi-fans, PSU headroom)
  const compatibilityReport = useMemo<CompatibilityReport>(() => {
    const suppliedCategories = Object.entries(customerSuppliedParts)
      .filter(([, data]) => Boolean(data))
      .map(([cat]) => cat);
    return evaluateBuildCompatibility(selectedParts, mergedCatalogParts, {
      suppliedCategories,
      extraStorage,
      fans: selectedFans
    });
  }, [selectedParts, mergedCatalogParts, customerSuppliedParts, extraStorage, selectedFans]);

  useEffect(() => {
    if (compatibilityReport.status !== 'RED' && compatBlockNotice) {
      setCompatBlockNotice(null);
    }
  }, [compatibilityReport.status, compatBlockNotice]);

  const runAiCompatibilityCheck = async (silent = false) => {
    if (!compatibilityReport.hasAnyComponent) return;
    if (!silent) {
      setAiCompatibility((prev) => ({ ...prev, loading: true, error: null }));
    } else {
      setAiCompatibility((prev) => ({ ...prev, loading: true }));
    }
    try {
      const suppliedCategories = Object.entries(customerSuppliedParts)
        .filter(([, data]) => Boolean(data))
        .map(([cat]) => cat);
      const { ok, data, error } = await safeFetchJson('/api/compatibility/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ selectedParts, suppliedCategories })
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'AI compatibility check unavailable');
      }
      setAiCompatibility({
        loading: false,
        aiGuidance: data.aiGuidance || null,
        error: null,
        checkedAt: new Date().toISOString()
      });
    } catch (err: any) {
      setAiCompatibility((prev) => ({
        loading: false,
        aiGuidance: prev.aiGuidance,
        error: silent ? null : err?.message || 'AI compatibility review unavailable',
        checkedAt: prev.checkedAt
      }));
    }
  };

  // Automatically refresh AI compatibility analysis cleanly when 2+ components are selected
  useEffect(() => {
    const pickedCount = Object.values(selectedParts).filter(Boolean).length;
    if (pickedCount < 2) {
      setAiCompatibility({ loading: false, aiGuidance: null, error: null, checkedAt: null });
      return;
    }
    const timer = setTimeout(() => {
      runAiCompatibilityCheck(true);
    }, 900);
    return () => clearTimeout(timer);
  }, [selectedParts]);

  const handleApplyAlternative = (alt: SuggestedAlternative) => {
    const catalogMatch = mergedCatalogParts.find((p) => p.id === alt.id);
    if (!catalogMatch) return;
    setSelectedParts((prev) => ({
      ...prev,
      [catalogMatch.category]: catalogMatch
    }));
  };

  const selectedAssemblyPackage = useMemo(
    () => resolveAssemblyPackage(selectedBuildService, enabledPackages.length > 0 ? enabledPackages : assemblyPackages),
    [selectedBuildService, enabledPackages, assemblyPackages]
  );

  const costBreakdown = useMemo(
    () =>
      computeBuildCostBreakdown(
        selectedParts,
        customerSuppliedParts,
        extraStorage,
        selectedFans,
        selectedAssemblyPackage.price
      ),
    [selectedParts, customerSuppliedParts, extraStorage, selectedFans, selectedAssemblyPackage.price]
  );

  const partsSubtotal = costBreakdown.partsSubtotal;
  const assemblyFee = costBreakdown.assemblyFee;
  const grandTotal = costBreakdown.grandTotal;

  const requiredCategories = STEP_LIST.filter((s) => !s.optional);
  const missingRequiredLabels = requiredCategories
    .filter((s) => !selectedParts[s.category] && !customerSuppliedParts[s.category])
    .map((s) => s.label);
  const isBuildComplete = missingRequiredLabels.length === 0;

  const suppliedPartsList = useMemo(() => {
    return Object.entries(customerSuppliedParts)
      .filter(([_, data]) => Boolean(data))
      .map(([cat, data]) => ({
        category: cat,
        name: `${data!.brand} ${data!.model}`
      }));
  }, [customerSuppliedParts]);

  const handleConfirmCustomerSupplied = (data: CustomerSuppliedPartData) => {
    setCustomerSuppliedParts((prev) => ({
      ...prev,
      [data.category]: data
    }));

    const pseudoPart: BuilderPart = {
      id: `supplied-${data.category}`,
      name: `${data.brand} ${data.model} (Customer Supplied)`,
      brand: data.brand,
      category: data.category,
      platform: 'Both',
      price: 0,
      image: '',
      wattage: data.wattage || 0,
      socket: data.socket,
      ramType: data.ramType,
      formFactor: data.formFactor,
      gpuLengthMm: data.gpuLengthMm,
      specs: {
        Source: 'Customer Supplied ($0.00)',
        Component: `${data.brand} ${data.model}`,
        ...(data.socket ? { Socket: data.socket } : {}),
        ...(data.ramType ? { Memory: data.ramType } : {}),
        ...(data.formFactor ? { 'Form Factor': data.formFactor } : {})
      },
      description: `Customer-supplied ${data.category}. Provided before assembly; inspected on bench.`
    };

    setSelectedParts((prev) => ({
      ...prev,
      [data.category]: pseudoPart
    }));
    setModalCustomerSupplyingCategory(null);
  };

  const handleConfirmCustomerSuppliedMotherboard = (data: {
    brand: string;
    model: string;
    socket?: 'AM4' | 'AM5' | 'LGA1700' | 'LGA1851' | string;
    ramType?: 'DDR4' | 'DDR5' | string;
    formFactor?: 'ATX' | 'Micro-ATX' | 'Mini-ITX' | string;
    conditionNotes?: string;
    sourceType: 'catalogue_conversion' | 'custom_entry';
    cataloguePartId?: string;
  }) => {
    setCustomerSuppliedParts((prev) => ({
      ...prev,
      motherboard: {
        category: 'motherboard',
        brand: data.brand,
        model: data.model,
        socket: (data.socket as any) || undefined,
        ramType: (data.ramType as any) || undefined,
        formFactor: (data.formFactor as any) || undefined,
        conditionNotes: data.conditionNotes
      }
    }));

    const moboPart: BuilderPart = {
      id: data.cataloguePartId || `csm-${Date.now()}`,
      name: `${data.brand} ${data.model}`,
      brand: data.brand,
      category: 'motherboard',
      platform: data.socket === 'AM4' || data.socket === 'AM5' ? 'AMD' : 'Intel',
      price: 0,
      image: '',
      wattage: 50,
      socket: (data.socket as any) || undefined,
      ramType: (data.ramType as any) || undefined,
      formFactor: (data.formFactor as any) || undefined,
      specs: {
        Brand: data.brand,
        Model: data.model,
        Socket: data.socket || 'Verified',
        Memory: data.ramType || 'Verified',
        'Form Factor': data.formFactor || 'Verified'
      },
      description: `Customer-supplied motherboard (${data.brand} ${data.model}). Charged at $0.00 AUD; bench inspection scheduled upon drop-off.`
    };

    setSelectedParts((prev) => ({
      ...prev,
      motherboard: moboPart
    }));
  };

  const handleRemoveSuppliedPart = (category: BuilderPart['category']) => {
    setCustomerSuppliedParts((prev) => {
      const next = { ...prev };
      delete next[category];
      return next;
    });
    setSelectedParts((prev) => {
      const next = { ...prev };
      if (next[category]?.id.startsWith('supplied-') || next[category]?.id.startsWith('csm-') || next[category]?.price === 0) {
        delete next[category];
      }
      return next;
    });
  };

  const matchesActiveStepCategory = (partCat: BuilderPart['category'], stepCat: BuilderPart['category']) => {
    if (stepCat === 'accessories') return ACCESSORY_CATEGORY_GROUP.includes(partCat);
    if (stepCat === 'peripherals') return PERIPHERAL_CATEGORY_GROUP.includes(partCat);
    return partCat === stepCat;
  };

  const subCategoryOptions = useMemo(() => {
    if (activeCategory === 'storage') {
      return ['All', 'NVMe M.2', '2.5" SATA'];
    }
    if (activeCategory === 'cooler') {
      return ['All', 'Single-Tower Air', 'Dual-Tower Air', 'Liquid / AIO'];
    }
    if (activeCategory === 'peripherals') {
      return ['All', 'Monitors', 'Keyboards & Combos', 'Mice', 'Headsets & Audio', 'Controllers & Mats'];
    }
    if (activeCategory === 'accessories') {
      return ['All', 'Thermal Paste', 'RGB & Cables', 'Other Accessories'];
    }
    return [];
  }, [activeCategory]);

  // Strict published-only parts list for active category + compatibility toggle metadata
  const activePartsFilter = useMemo(() => {
    if (activeCategory === 'cpu' && !platform) {
      return { visibleParts: [] as BuilderPart[], hiddenIncompatibleCount: 0, incompatibleReasons: {} as Record<string, string> };
    }

    const baseCategoryPool = mergedCatalogParts.filter(
      (p) => matchesActiveStepCategory(p.category, activeCategory) && isPublishedVerifiedPart(p)
    );

    const compatFiltered = filterStepPartsByCompatibility(
      baseCategoryPool,
      activeCategory,
      platform,
      selectedParts,
      showIncompatibleParts
    );

    let list = compatFiltered.visibleParts;

    if (subCategoryFilter !== 'All') {
      list = list.filter((p) => {
        const hay = `${p.category} ${p.storageType || ''} ${p.coolerType || ''} ${p.name} ${Object.values(p.specs || {}).join(' ')}`.toLowerCase();
        if (activeCategory === 'storage') {
          if (subCategoryFilter === 'NVMe M.2') return hay.includes('nvme') || hay.includes('m.2');
          if (subCategoryFilter === '2.5" SATA') return hay.includes('sata') || hay.includes('2.5');
        }
        if (activeCategory === 'cooler') {
          if (subCategoryFilter === 'Single-Tower Air') return hay.includes('single') || (p.coolerType === 'air' && !hay.includes('dual'));
          if (subCategoryFilter === 'Dual-Tower Air') return hay.includes('dual');
          if (subCategoryFilter === 'Liquid / AIO') return p.coolerType === 'aio_240' || p.coolerType === 'aio_360' || hay.includes('liquid') || hay.includes('aio');
        }
        if (activeCategory === 'peripherals') {
          if (subCategoryFilter === 'Monitors') return p.category === 'monitor' || hay.includes('monitor');
          if (subCategoryFilter === 'Keyboards & Combos') return p.category === 'keyboard' || hay.includes('keyboard');
          if (subCategoryFilter === 'Mice') return p.category === 'mouse' || (hay.includes('mouse') && !hay.includes('mousepad'));
          if (subCategoryFilter === 'Headsets & Audio')
            return p.category === 'headset' || p.category === 'microphone' || p.category === 'speakers' || hay.includes('headset') || hay.includes('speaker') || hay.includes('microphone');
          if (subCategoryFilter === 'Controllers & Mats')
            return p.category === 'controller' || p.category === 'mousepad' || hay.includes('controller') || hay.includes('mousepad');
        }
        if (activeCategory === 'accessories') {
          if (subCategoryFilter === 'Thermal Paste') return p.category === 'thermal_paste' || hay.includes('thermal') || hay.includes('paste');
          if (subCategoryFilter === 'RGB & Cables') return p.category === 'rgb_accessory' || hay.includes('rgb') || hay.includes('cable');
          if (subCategoryFilter === 'Other Accessories') return p.category === 'accessories';
        }
        return true;
      });
    }

    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      list = list.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.brand.toLowerCase().includes(q) ||
          p.description.toLowerCase().includes(q) ||
          Object.values(p.specs || {}).join(' ').toLowerCase().includes(q)
      );
    }

    if (selectedBrand !== 'All') {
      list = list.filter((p) => p.brand === selectedBrand);
    }

    if (priceRange === 'under250') {
      list = list.filter((p) => p.price < 250);
    } else if (priceRange === '250to600') {
      list = list.filter((p) => p.price >= 250 && p.price <= 600);
    } else if (priceRange === 'over600') {
      list = list.filter((p) => p.price > 600);
    }

    if (attributeFilter !== 'All') {
      list = list.filter((p) => {
        if (activeCategory === 'cpu' || activeCategory === 'motherboard') {
          if (['AM4', 'AM5', 'LGA1700', 'LGA1851'].includes(attributeFilter)) {
            return p.socket === attributeFilter || String(p.specs?.Socket || '').includes(attributeFilter);
          }
          if (['ATX', 'Micro-ATX', 'Mini-ITX'].includes(attributeFilter)) {
            return p.formFactor === attributeFilter;
          }
        }
        if (activeCategory === 'ram' && ['DDR4', 'DDR5'].includes(attributeFilter)) {
          return p.ramType === attributeFilter || String(p.specs?.Type || p.specs?.Memory || '').includes(attributeFilter);
        }
        if (activeCategory === 'case' && ['ATX', 'Micro-ATX', 'Mini-ITX'].includes(attributeFilter)) {
          return p.formFactor === attributeFilter || p.supportedFormFactors?.includes(attributeFilter as any);
        }
        if (activeCategory === 'psu') {
          const minW = parseInt(attributeFilter, 10) || 0;
          return (p.wattage || 0) >= minW;
        }
        return true;
      });
    }

    list = [...list].sort((a, b) => (priceSort === 'asc' ? a.price - b.price : b.price - a.price));
    return {
      visibleParts: list,
      hiddenIncompatibleCount: compatFiltered.hiddenIncompatibleCount,
      incompatibleReasons: compatFiltered.incompatibleReasons
    };
  }, [
    activeCategory,
    platform,
    selectedParts,
    showIncompatibleParts,
    subCategoryFilter,
    searchQuery,
    selectedBrand,
    priceRange,
    attributeFilter,
    priceSort,
    mergedCatalogParts
  ]);

  const activeParts = activePartsFilter.visibleParts;

  const availableAttributeOptions = useMemo(() => {
    if (activeCategory === 'cpu') return ['AM4', 'AM5', 'LGA1700', 'LGA1851'];
    if (activeCategory === 'motherboard') return ['AM4', 'AM5', 'LGA1700', 'LGA1851', 'ATX', 'Micro-ATX'];
    if (activeCategory === 'ram') return ['DDR4', 'DDR5'];
    if (activeCategory === 'case') return ['ATX', 'Micro-ATX', 'Mini-ITX'];
    if (activeCategory === 'psu') return ['650W+', '750W+', '850W+'];
    return [];
  }, [activeCategory]);

  const availableBrands = useMemo(() => {
    const all = mergedCatalogParts.filter(
      (p) => matchesActiveStepCategory(p.category, activeCategory) && isPublishedVerifiedPart(p)
    );
    return ['All', ...Array.from(new Set(all.map((p) => p.brand))).filter(Boolean)];
  }, [activeCategory, mergedCatalogParts]);

  const handleSelectPart = (part: BuilderPart) => {
    if (customerSuppliedParts[part.category]) {
      setCustomerSuppliedParts((prev) => {
        const next = { ...prev };
        delete next[part.category];
        return next;
      });
    }
    if (part.category === 'fans') {
      setSelectedFans((prev) => {
        const existing = prev.find((f) => f.part.id === part.id);
        if (existing) {
          return prev.map((f) => (f.part.id === part.id ? { ...f, quantity: Math.min(8, f.quantity + 1) } : f));
        }
        return [...prev, { part, quantity: 1 }];
      });
      return;
    }
    setSelectedParts((prev) => ({
      ...prev,
      [part.category]: part
    }));

    // Auto-advance to next unpicked required step if currently picking CPU -> Cooler/Motherboard
    const currentIndex = STEP_LIST.findIndex((s) => s.category === part.category);
    if (currentIndex !== -1 && currentIndex < 7) {
      const nextStep = STEP_LIST[currentIndex + 1];
      if (nextStep && !selectedParts[nextStep.category]) {
        setActiveCategory(nextStep.category);
      }
    }
  };

  const handleAddSecondaryStorage = (part: BuilderPart) => {
    setExtraStorage((prev) => [...prev, part]);
  };

  const handleRemoveSecondaryStorage = (index: number) => {
    setExtraStorage((prev) => prev.filter((_, i) => i !== index));
  };

  const handleUpdateFanQty = (partId: string, delta: number) => {
    setSelectedFans((prev) =>
      prev
        .map((f) => (f.part.id === partId ? { ...f, quantity: f.quantity + delta } : f))
        .filter((f) => f.quantity > 0)
    );
  };

  const handleRemovePart = (category: BuilderPart['category']) => {
    if (category === 'fans') {
      setSelectedFans([]);
    }
    if (customerSuppliedParts[category]) {
      handleRemoveSuppliedPart(category);
      return;
    }
    setSelectedParts((prev) => {
      const next = { ...prev };
      delete next[category];
      return next;
    });
  };

  const handleToggleCompare = (part: BuilderPart) => {
    setCompareParts((prev) => {
      if (prev.length > 0 && prev[0].category !== part.category) return [part];
      if (prev.some((p) => p.id === part.id)) return prev.filter((p) => p.id !== part.id);
      if (prev.length >= 4) return [...prev.slice(1), part];
      return [...prev, part];
    });
  };

  const executeAddToCart = () => {
    const verifiedCaseImg =
      selectedParts.case?.image && isVerifiedNonPlaceholderImage(selectedParts.case.image)
        ? selectedParts.case.image
        : '';

    const customPc: CustomPcProduct = {
      id: 'custom-pc-build',
      name: `Custom ${platform || 'AMD'} Gaming PC`,
      tagline: `Configured with ${selectedParts.cpu?.name || 'Custom CPU'} & ${
        selectedParts.gpu?.name || 'Custom Graphics'
      }`,
      tier: 'Custom Build',
      basePrice: partsSubtotal,
      image: verifiedCaseImg,
      accentColor: 'blue',
      badge: `${platform || 'AMD'} CUSTOM BUILD`,
      description: `Custom PC configured part by part on ${platform || 'AMD'} with verified compatibility checks.`,
      targetAudience: 'Configured in the QTR Custom PC Builder.',
      components: [
        ...Object.entries(selectedParts)
          .filter(([_, part]) => Boolean(part))
          .map(([cat, part]) => ({
            name: part!.name,
            category: cat.toUpperCase(),
            partId: part!.id,
            isCustomerSupplied: Boolean(customerSuppliedParts[cat as BuilderPart['category']]),
            price: customerSuppliedParts[cat as BuilderPart['category']] ? 0 : part!.price
          })),
        ...extraStorage.map((drive, idx) => ({
          name: `${drive.name} (Additional Drive ${idx + 2})`,
          category: 'STORAGE',
          partId: drive.id,
          isCustomerSupplied: false,
          price: drive.price
        })),
        ...selectedFans.map((fan) => ({
          name: fan.quantity > 1 ? `${fan.part.name} (x${fan.quantity})` : fan.part.name,
          category: 'FANS',
          partId: fan.part.id,
          isCustomerSupplied: false,
          price: fan.part.price * fan.quantity
        }))
      ],
      specsSummary: {
        cpu: selectedParts.cpu ? selectedParts.cpu.name : 'Not selected',
        gpu: selectedParts.gpu ? selectedParts.gpu.name : 'Not selected',
        ram: selectedParts.ram ? selectedParts.ram.name : 'Not selected',
        motherboard: selectedParts.motherboard ? selectedParts.motherboard.name : 'Not selected',
        storage:
          [selectedParts.storage?.name, ...extraStorage.map((d) => d.name)].filter(Boolean).join(' + ') ||
          'Not selected',
        cooler: selectedParts.cooler ? selectedParts.cooler.name : 'Not selected',
        case: selectedParts.case ? selectedParts.case.name : 'Not selected',
        psu: selectedParts.psu ? selectedParts.psu.name : 'Not selected',
        os: selectedParts.os ? selectedParts.os.name : 'Not selected'
      },
      features: [
        ...(suppliedPartsList.length > 0 ? [`Customer-supplied: ${suppliedPartsList.map((p) => p.name).join(', ')}`] : []),
        'Assembly tier and delivery calculated at checkout'
      ]
    };

    try {
      localStorage.setItem('qtr_custom_pc_build', JSON.stringify(customPc));
    } catch {}

    addToCart('custom-pc-build', selectedAssemblyPackage.id, false);
    setAddedNotice(true);
    setTimeout(() => setAddedNotice(false), 3000);
    if (onNavigateToCheckout) {
      onNavigateToCheckout();
    }
  };

  const checkPricesBeforeAction = async (action: 'cart' | 'checkout') => {
    const purchasedParts = [
      ...Object.entries(selectedParts)
        .filter(([cat, part]) => Boolean(part) && !customerSuppliedParts[cat as BuilderPart['category']])
        .map(([_, part]) => ({
          id: part!.id,
          price: part!.price
        })),
      ...extraStorage.map((d) => ({ id: d.id, price: d.price })),
      ...selectedFans.map((f) => ({ id: f.part.id, price: f.part.price }))
    ];

    if (purchasedParts.length > 0) {
      try {
        const { ok, data } = await safeFetchJson('/api/centrecom/recheck', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ parts: purchasedParts })
        });
        if (ok && data?.hasChanges && Array.isArray(data.priceChanges) && data.priceChanges.length > 0) {
          setRecheckPriceChanges(data.priceChanges);
          setRecheckOriginalTotal(data.originalTotal || partsSubtotal);
          setRecheckRevisedTotal(data.revisedTotal || partsSubtotal);
          setPendingActionAfterDisclosure(action);
          setPriceChangeModalOpen(true);
          return;
        }
      } catch {}
    }
    executeAddToCart();
  };

  const proceedAfterPeripheralsWarning = () => {
    setShowPeripheralsModal(false);
    if (peripheralsTriggerMode === 'entry') {
      return;
    }
    if (suppliedPartsList.length > 0 && !hasAgreedSuppliedDisclosure) {
      setPendingActionAfterDisclosure('checkout');
      setShowSuppliedDisclosureModal(true);
      return;
    }
    checkPricesBeforeAction('checkout');
  };

  const handleAddBuildToCart = () => {
    if (compatibilityReport.status === 'RED') {
      const conflictCount = compatibilityReport.checks.filter((c) => c.status === 'fail').length;
      setCompatBlockNotice(
        `Resolve ${conflictCount || 1} incompatible component conflict(s) above before adding this build to cart.`
      );
      const panel = document.querySelector('[data-testid="compatibility-status-panel"]');
      panel?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setCompatBlockNotice(null);
    if (isPeripheralsAcknowledged()) {
      setPeripheralsTriggerMode('checkout');
      if (suppliedPartsList.length > 0 && !hasAgreedSuppliedDisclosure) {
        setPendingActionAfterDisclosure('checkout');
        setShowSuppliedDisclosureModal(true);
        return;
      }
      checkPricesBeforeAction('checkout');
      return;
    }
    setPeripheralsTriggerMode('checkout');
    setShowPeripheralsModal(true);
  };

  const handleApplyBuildTemplate = (tpl: BuildTemplateDefinition) => {
    const resolved = resolveBuildTemplate(tpl, mergedCatalogParts);
    setCustomerSuppliedParts({});
    setExtraStorage([]);
    setSelectedFans([]);
    setSelectedParts(resolved.selectedParts);
    setPlatform(resolved.platform);
    setCompatBlockNotice(null);
    setSavedBuildDriftReport(null);
    if (resolved.unavailableCategories.length > 0 || resolved.lowStockCategories.length > 0) {
      const notes: string[] = [];
      if (resolved.unavailableCategories.length > 0) {
        notes.push(`unavailable slots: ${resolved.unavailableCategories.join(', ')}`);
      }
      if (resolved.lowStockCategories.length > 0) {
        notes.push(`low/special-order stock: ${resolved.lowStockCategories.join(', ')}`);
      }
      setSavedBuildDriftNotice(`Template "${tpl.name}" loaded (${notes.join('; ')}).`);
    } else {
      setSavedBuildDriftNotice(null);
    }
  };

  const handleConfirmPriceChange = () => {
    if (recheckPriceChanges.length > 0) {
      setSelectedParts((prev) => {
        const next = { ...prev };
        for (const change of recheckPriceChanges) {
          for (const [cat, part] of Object.entries(next)) {
            if (part && part.id === change.partId) {
              next[cat as BuilderPart['category']] = {
                ...part,
                price: change.currentPrice
              };
            }
          }
        }
        return next;
      });
    }
    setPriceChangeModalOpen(false);
    setPendingActionAfterDisclosure(null);
    executeAddToCart();
  };

  const handleConfirmDisclosure = () => {
    setHasAgreedSuppliedDisclosure(true);
    setShowSuppliedDisclosureModal(false);
    const action = pendingActionAfterDisclosure || 'checkout';
    setPendingActionAfterDisclosure(null);
    checkPricesBeforeAction(action);
  };

  const handleRunAiBuildAssist = async (e: React.FormEvent) => {
    e.preventDefault();
    setAiAssistLoading(true);
    setAiAssistError(null);
    try {
      const { ok, data, error } = await safeFetchJson('/api/builder/ai-assist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: aiPrompt.trim() || `${aiUseCase} build around A$${aiBudgetAUD}`,
          budgetAUD: aiBudgetAUD,
          useCase: aiUseCase
        })
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'AI Build Assistant could not generate a build right now.');
      }
      const nextParts: Partial<Record<BuilderPart['category'], BuilderPart>> = {};
      const partMap = new Map(mergedCatalogParts.map((p) => [p.id, p]));
      Object.entries(data.buildParts || {}).forEach(([cat, srvPart]: [string, any]) => {
        if (!srvPart) return;
        const local = partMap.get(srvPart.id);
        if (local) {
          nextParts[cat as BuilderPart['category']] = local;
        } else {
          const { centreComUrl: _stripped, ...cleanSrvPart } = srvPart;
          nextParts[cat as BuilderPart['category']] = cleanSrvPart;
        }
      });
      setCustomerSuppliedParts({});
      setSelectedParts(nextParts);
      if (nextParts.cpu?.platform === 'AMD' || nextParts.cpu?.platform === 'Intel') {
        setPlatform(nextParts.cpu.platform);
      } else if (nextParts.motherboard?.platform === 'AMD' || nextParts.motherboard?.platform === 'Intel') {
        setPlatform(nextParts.motherboard.platform);
      }
      setAiAssistExplanation(data.explanation || 'Loaded compatible verified components into your build.');
    } catch (err: any) {
      setAiAssistError(err?.message || 'AI Build Assistant request failed.');
    } finally {
      setAiAssistLoading(false);
    }
  };

  const handleSaveBuildSnapshot = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavedBuildCloudError(null);
    setSavedBuildCloudStatus(null);
    const label = saveBuildName.trim() || `Custom ${platform || 'PC'} Build`;
    const partIds: Record<string, string> = {};
    const partPrices: Record<string, number> = {};
    Object.entries(selectedParts).forEach(([cat, p]) => {
      if (p?.id) {
        partIds[cat] = p.id;
        partPrices[p.id] = p.price;
      }
    });
    const now = new Date().toISOString();
    let entry: SavedBuildEntry = {
      id: `bld-${Date.now()}`,
      name: label,
      platform,
      partIds,
      partPrices,
      extraStorageIds: extraStorage.map((d) => d.id),
      fanItems: selectedFans.map((f) => ({ id: f.part.id, quantity: f.quantity })),
      assemblyPackageId: selectedAssemblyPackage.id,
      totalAud: grandTotal,
      savedAt: now
    };

    const currentUser = firebaseUser || auth.currentUser;
    if (currentUser) {
      setSavingCloudBuild(true);
      try {
        const token = await currentUser.getIdToken();
        const apiRes = await safeFetchJson<any>('/api/customer/saved-builds', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify(entry)
        });
        if (!apiRes.ok || !apiRes.data?.success || !apiRes.data.savedBuild) {
          throw new Error(apiRes.error || apiRes.data?.error || 'Failed to save build to QTR account.');
        }
        entry = {
          ...entry,
          ...apiRes.data.savedBuild,
          id: apiRes.data.savedBuild.id,
          savedAt: apiRes.data.savedBuild.updatedAt || now
        };
        await saveSavedBuildToFirestore(entry, currentUser);
        setSavedBuildCloudStatus('Saved to your QTR cloud account and synced across devices.');
      } catch (err: any) {
        setSavedBuildCloudError(err?.message || 'Could not save build to your cloud account.');
        setSavingCloudBuild(false);
        return;
      } finally {
        setSavingCloudBuild(false);
      }
    } else {
      setSavedBuildCloudStatus('Saved on this device only — sign in on the Account page to sync across devices.');
    }

    const next = [entry, ...savedBuilds.filter((b) => b.id !== entry.id)].slice(0, 25);
    setSavedBuilds(next);
    try {
      localStorage.setItem(SAVED_BUILDS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
    setSaveBuildName('');
    setSaveModalOpen(false);
    setSavedBuildsOpen(true);
  };

  const handleLoadSavedBuild = (entry: SavedBuildEntry) => {
    const partMap = new Map(mergedCatalogParts.map((p) => [p.id, p]));
    const restored: Partial<Record<BuilderPart['category'], BuilderPart>> = {};
    Object.entries(entry.partIds || {}).forEach(([cat, id]) => {
      const found = partMap.get(id);
      if (found) restored[cat as BuilderPart['category']] = found;
    });
    const restoredExtra = (entry.extraStorageIds || [])
      .map((id) => partMap.get(id))
      .filter(Boolean) as BuilderPart[];
    const restoredFans = (entry.fanItems || [])
      .map((f) => {
        const p = partMap.get(f.id);
        return p ? { part: p, quantity: Math.max(1, Number(f.quantity || 1)) } : null;
      })
      .filter(Boolean) as FanSelectionItem[];

    if (entry.assemblyPackageId) {
      setSelectedBuildService(entry.assemblyPackageId);
    }

    const drift = evaluateSavedBuildDrift(entry, mergedCatalogParts, assemblyFee);
    setSavedBuildDriftReport(drift.hasDrift ? drift : null);
    setSavedBuildDriftNotice(drift.summaryText);

    setCustomerSuppliedParts({});
    setSelectedParts(restored);
    setExtraStorage(restoredExtra);
    setSelectedFans(restoredFans);
    if (entry.platform) setPlatform(entry.platform);
    setSavedBuildsOpen(false);
  };

  const handleDuplicateSavedBuild = async (entry: SavedBuildEntry) => {
    setSavedBuildCloudError(null);
    setSavedBuildCloudStatus(null);
    const now = new Date().toISOString();
    let copy: SavedBuildEntry = {
      ...entry,
      id: `bld-${Date.now()}-copy`,
      name: `${entry.name} (Copy)`,
      savedAt: now
    };
    const currentUser = firebaseUser || auth.currentUser;
    if (currentUser) {
      setSavingCloudBuild(true);
      try {
        const token = await currentUser.getIdToken();
        const apiRes = await safeFetchJson<any>('/api/customer/saved-builds', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify(copy)
        });
        if (!apiRes.ok || !apiRes.data?.success || !apiRes.data.savedBuild) {
          throw new Error(apiRes.error || apiRes.data?.error || 'Failed to duplicate build in QTR account.');
        }
        copy = {
          ...copy,
          ...apiRes.data.savedBuild,
          id: apiRes.data.savedBuild.id,
          savedAt: apiRes.data.savedBuild.updatedAt || now
        };
        await saveSavedBuildToFirestore(copy, currentUser);
        setSavedBuildCloudStatus('Duplicated build synced to your QTR cloud account.');
      } catch (err: any) {
        setSavedBuildCloudError(err?.message || 'Could not duplicate build in your cloud account.');
        setSavingCloudBuild(false);
        return;
      } finally {
        setSavingCloudBuild(false);
      }
    }
    const next = [copy, ...savedBuilds].slice(0, 25);
    setSavedBuilds(next);
    try {
      localStorage.setItem(SAVED_BUILDS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
  };

  const handleRenameSavedBuild = async (id: string) => {
    const trimmed = editingSavedName.trim();
    if (!trimmed) return;
    setSavedBuildCloudError(null);
    setSavedBuildCloudStatus(null);
    const now = new Date().toISOString();
    const existing = savedBuilds.find((b) => b.id === id);
    if (!existing) return;
    const updatedEntry: SavedBuildEntry = { ...existing, name: trimmed, savedAt: now };

    const currentUser = firebaseUser || auth.currentUser;
    if (currentUser) {
      setSavingCloudBuild(true);
      try {
        const token = await currentUser.getIdToken();
        const apiRes = await safeFetchJson<any>(`/api/customer/saved-builds/${encodeURIComponent(id)}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify({ name: trimmed })
        });
        if (!apiRes.ok && apiRes.status !== 404) {
          throw new Error(apiRes.error || apiRes.data?.error || 'Failed to rename saved build.');
        }
        await saveSavedBuildToFirestore({ ...updatedEntry, updatedAt: now }, currentUser);
        setSavedBuildCloudStatus('Renamed build synced to cloud account.');
      } catch (err: any) {
        setSavedBuildCloudError(err?.message || 'Could not rename saved build.');
        setSavingCloudBuild(false);
        return;
      } finally {
        setSavingCloudBuild(false);
      }
    }

    const next = savedBuilds.map((b) => (b.id === id ? updatedEntry : b));
    setSavedBuilds(next);
    try {
      localStorage.setItem(SAVED_BUILDS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
    setEditingSavedId(null);
    setEditingSavedName('');
  };

  const handleUpdateSavedBuildParts = async (id: string) => {
    setSavedBuildCloudError(null);
    setSavedBuildCloudStatus(null);
    const now = new Date().toISOString();
    const existing = savedBuilds.find((b) => b.id === id);
    if (!existing) return;
    const partIds: Record<string, string> = {};
    const partPrices: Record<string, number> = {};
    Object.entries(selectedParts).forEach(([cat, p]) => {
      if (p?.id) {
        partIds[cat] = p.id;
        partPrices[p.id] = p.price;
      }
    });
    const updatedEntry: SavedBuildEntry = {
      ...existing,
      platform,
      partIds,
      partPrices,
      extraStorageIds: extraStorage.map((d) => d.id),
      fanItems: selectedFans.map((f) => ({ id: f.part.id, quantity: f.quantity })),
      assemblyPackageId: selectedAssemblyPackage.id,
      totalAud: grandTotal,
      savedAt: now
    };

    const currentUser = firebaseUser || auth.currentUser;
    if (currentUser) {
      setSavingCloudBuild(true);
      try {
        const token = await currentUser.getIdToken();
        const apiRes = await safeFetchJson<any>(`/api/customer/saved-builds/${encodeURIComponent(id)}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
          body: JSON.stringify(updatedEntry)
        });
        if (!apiRes.ok && apiRes.status !== 404) {
          throw new Error(apiRes.error || apiRes.data?.error || 'Failed to update saved build.');
        }
        await saveSavedBuildToFirestore({ ...updatedEntry, updatedAt: now }, currentUser);
      } catch (err: any) {
        setSavedBuildCloudError(err?.message || 'Could not update saved build in cloud storage.');
        setSavingCloudBuild(false);
        return;
      } finally {
        setSavingCloudBuild(false);
      }
    }

    const next = savedBuilds.map((b) => (b.id === id ? updatedEntry : b));
    setSavedBuilds(next);
    try {
      localStorage.setItem(SAVED_BUILDS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
    setSavedBuildDriftReport(null);
    setSavedBuildDriftNotice('Updated saved build with your active component selections.');
  };

  const handleDeleteSavedBuild = async (id: string) => {
    setSavedBuildCloudError(null);
    setSavedBuildCloudStatus(null);
    const currentUser = firebaseUser || auth.currentUser;
    if (currentUser) {
      setSavingCloudBuild(true);
      try {
        const token = await currentUser.getIdToken();
        const apiRes = await safeFetchJson<any>(`/api/customer/saved-builds/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${token}` }
        });
        if (!apiRes.ok && apiRes.status !== 404) {
          throw new Error(apiRes.error || apiRes.data?.error || 'Failed to delete saved build.');
        }
        await deleteSavedBuildFromFirestore(id);
        setSavedBuildCloudStatus('Deleted build from your QTR cloud account.');
      } catch (err: any) {
        setSavedBuildCloudError(err?.message || 'Could not delete saved build from cloud storage.');
        setSavingCloudBuild(false);
        return;
      } finally {
        setSavingCloudBuild(false);
      }
    }
    const next = savedBuilds.filter((b) => b.id !== id);
    setSavedBuilds(next);
    try {
      localStorage.setItem(SAVED_BUILDS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
  };

  const handleSubmitBuildQuote = async (e: React.FormEvent) => {
    e.preventDefault();
    setQuoteError(null);
    setQuoteSuccessRef(null);
    if (!quoteName.trim()) {
      setQuoteError('Please enter your name.');
      return;
    }
    if (!quoteEmail.trim() || !quoteEmail.includes('@')) {
      setQuoteError('Please enter a valid email address.');
      return;
    }
    setSubmittingQuote(true);
    try {
      const componentsPayload: Record<string, string> = {};
      Object.entries(selectedParts).forEach(([cat, p]) => {
        if (p?.name) componentsPayload[cat] = p.name;
      });
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      const activeUser = firebaseUser || auth.currentUser;
      if (activeUser) {
        try {
          const token = await activeUser.getIdToken();
          headers.Authorization = `Bearer ${token}`;
        } catch {}
      }
      const { ok, data, error } = await safeFetchJson<any>('/api/custom-pc-quotes', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          customerName: quoteName.trim(),
          email: quoteEmail.trim().toLowerCase(),
          phone: quotePhone.trim() || undefined,
          buildType: 'custom_builder',
          components: componentsPayload,
          totalEstimatedPrice: grandTotal,
          useCase: aiUseCase,
          notes: quoteNotes.trim() || undefined
        })
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to submit PC build quote.');
      }
      const quoteDoc = data.quote || {
        id: `pc-${Date.now()}`,
        referenceNumber: data.referenceNumber,
        customerName: quoteName.trim(),
        email: quoteEmail.trim().toLowerCase(),
        phone: quotePhone.trim() || undefined,
        buildType: 'custom_builder',
        components: componentsPayload,
        totalEstimatedPrice: grandTotal,
        useCase: aiUseCase,
        notes: quoteNotes.trim() || ''
      };
      await saveCustomPcQuoteToFirestore(quoteDoc);
      setQuoteSuccessRef(data.referenceNumber);
      setQuoteNotes('');
    } catch (err: any) {
      setQuoteError(err?.message || 'Unable to save PC quote enquiry.');
    } finally {
      setSubmittingQuote(false);
    }
  };

  const handleExportBuildJson = () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      platform,
      attribution: 'PC components sourced from Centre Com.',
      assemblyPackage: {
        id: selectedAssemblyPackage.id,
        name: selectedAssemblyPackage.name,
        priceAUD: assemblyFee
      },
      partsSubtotalAUD: partsSubtotal,
      totalAUD: grandTotal,
      parts: [
        ...Object.entries(selectedParts)
          .filter(([, part]) => Boolean(part))
          .map(([category, part]) => ({
            category,
            id: part!.id,
            name: part!.name,
            brand: part!.brand,
            priceAUD: customerSuppliedParts[category as BuilderPart['category']] ? 0 : part!.price,
            customerSupplied: Boolean(customerSuppliedParts[category as BuilderPart['category']])
          })),
        ...extraStorage.map((d) => ({
          category: 'storage',
          id: d.id,
          name: d.name,
          brand: d.brand,
          priceAUD: d.price,
          customerSupplied: false
        })),
        ...selectedFans.map((f) => ({
          category: 'fans',
          id: f.part.id,
          name: `${f.part.name} (x${f.quantity})`,
          brand: f.part.brand,
          quantity: f.quantity,
          priceAUD: f.part.price * f.quantity,
          customerSupplied: false
        }))
      ]
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `qtr-pc-build-${Date.now()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleShareBuild = () => {
    const partIds: Record<string, string> = {};
    Object.entries(selectedParts).forEach(([cat, part]) => {
      if (part?.id) partIds[cat] = part.id;
    });
    const extraStorageIds = extraStorage.map((d) => d.id);
    const fanItems = selectedFans.map((f) => ({ id: f.part.id, quantity: f.quantity }));
    let shareUrl = window.location.origin + '/builder';
    try {
      const encoded = btoa(
        unescape(encodeURIComponent(JSON.stringify({ platform, partIds, extraStorageIds, fanItems })))
      );
      shareUrl = `${window.location.origin}/builder?build=${encodeURIComponent(encoded)}`;
    } catch {}

    const lines = [
      ...Object.entries(selectedParts)
        .filter(([_, part]) => Boolean(part))
        .map(([cat, part]) => `${cat.toUpperCase()}: ${part!.name} — ${formatAud(part!.price)}`),
      ...extraStorage.map((d, idx) => `STORAGE #${idx + 2}: ${d.name} — ${formatAud(d.price)}`),
      ...selectedFans.map((f) => `FANS (x${f.quantity}): ${f.part.name} — ${formatAud(f.part.price * f.quantity)}`)
    ];
    lines.push(`\nSubtotal: ${formatAud(partsSubtotal)}`);
    lines.push(`Assembly & testing: ${formatAud(assemblyFee)}`);
    lines.push(`Total: ${formatAud(grandTotal)} AUD`);
    lines.push(`Share link: ${shareUrl}`);
    navigator.clipboard.writeText(lines.join('\n'));
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 2500);
  };

  const activeCategoryHeading =
    BUILDER_CATEGORIES.find((c) => c.category === activeCategory)?.label || activeCategory;

  return (
    <div className="qtr-wrap py-10 sm:py-12">
      <div className="grid gap-8 lg:grid-cols-[1fr_360px]">
        {/* Left + Center Builder Workspace */}
        <div className="min-w-0 flex flex-col gap-6 lg:flex-row">
          {/* LEFT: 11-step Parts Sidebar */}
          <div className="min-w-0 lg:w-[236px] lg:shrink-0">
            <nav aria-label="Build categories" className="rounded-md border border-slate-200 bg-white">
              <div className="border-b border-slate-200 px-4 py-3 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <p className="qtr-label text-slate-500">Parts</p>
                  <span className="font-mono text-[11px] font-bold text-navy">
                    {costBreakdown.coreCountSelected}/{costBreakdown.coreTotalCount} core
                  </span>
                </div>
                <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-100" aria-label="Core components progress">
                  <div
                    className={`h-full transition-all duration-300 ${
                      costBreakdown.coreCountSelected === costBreakdown.coreTotalCount
                        ? 'bg-emerald-500'
                        : 'bg-brand-blue'
                    }`}
                    style={{
                      width: `${Math.round((costBreakdown.coreCountSelected / costBreakdown.coreTotalCount) * 100)}%`
                    }}
                  />
                </div>
              </div>
              <ul className="divide-y divide-slate-100">
                {STEP_LIST.map((step, idx) => {
                  const isActive = activeCategory === step.category;
                  const picked =
                    step.category === 'fans'
                      ? selectedFans[0]?.part
                      : selectedParts[step.category] ||
                        (step.category === 'accessories'
                          ? ACCESSORY_CATEGORY_GROUP.map((c) => selectedParts[c]).find(Boolean)
                          : step.category === 'peripherals'
                          ? PERIPHERAL_CATEGORY_GROUP.map((c) => selectedParts[c]).find(Boolean)
                          : undefined);
                  const isSupplied = Boolean(picked && customerSuppliedParts[picked.category]);
                  const extraBadge =
                    step.category === 'storage' && extraStorage.length > 0
                      ? `+${extraStorage.length} extra`
                      : step.category === 'fans' && selectedFans.length > 0
                      ? `${selectedFans.reduce((s, f) => s + f.quantity, 0)} fan(s)`
                      : null;
                  return (
                    <li key={step.category}>
                      <div
                        className={`flex items-start gap-2 px-3 py-2.5 transition ${
                          isActive ? 'bg-sky-50' : 'hover:bg-slate-50'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => handleSelectStepCategory(step.category)}
                          aria-current={isActive ? 'true' : undefined}
                          className="flex flex-1 items-start gap-2.5 text-left min-w-0"
                        >
                          <span
                            className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[10px] font-bold ${
                              isActive
                                ? 'border-brand-blue bg-white text-brand-blue'
                                : picked
                                ? 'border-emerald-500 bg-emerald-500 text-white'
                                : 'border-slate-200 bg-white text-slate-400'
                            }`}
                          >
                            {picked && !isActive ? <Check className="w-3 h-3" /> : idx + 1}
                          </span>
                          <span className="min-w-0 flex-1">
                            <span
                              className={`block text-[11px] font-semibold uppercase tracking-[0.08em] ${
                                isActive ? 'text-brand-blue' : 'text-slate-500'
                              }`}
                            >
                              {step.label}
                              {step.optional && (
                                <span className="ml-1 normal-case tracking-normal text-slate-400">optional</span>
                              )}
                            </span>
                            <span
                              className={`mt-0.5 block truncate text-[12.5px] ${
                                picked ? 'font-medium text-navy' : 'text-slate-400'
                              }`}
                            >
                              {picked
                                ? `${picked.name}${isSupplied ? ' (Yours)' : ''}${extraBadge ? ` (${extraBadge})` : ''}`
                                : 'Not selected'}
                            </span>
                          </span>
                        </button>
                        {picked && (
                          <button
                            type="button"
                            onClick={() => handleRemovePart(picked.category)}
                            title={`Remove ${step.label}`}
                            aria-label={`Remove ${step.label}`}
                            className="mt-0.5 p-1 text-slate-400 hover:text-rose-600"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
              <div className="flex items-start gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2.5 text-[11px] leading-relaxed text-slate-600">
                <AlertCircle className="mt-0.5 w-3 h-3 shrink-0 text-slate-400" />
                <span>Optional parts aren't required to complete a build.</span>
              </div>
            </nav>

            <div className="mt-4 flex items-start gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
              <Info className="mt-0.5 w-[13px] h-[13px] shrink-0 text-slate-400" />
              <span>Prices are indicative until supplier pricing is verified. Your build is saved on this device as you go.</span>
            </div>
          </div>

          {/* CENTER: Platform Card + Part Picker List */}
          <div className="min-w-0 flex-1">
            {/* Step 1 Platform Selector (exact Base44 card structure) */}
            <div className="mb-6">
              <div className="rounded-md border border-slate-200 bg-white p-5">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <div>
                    <h2 className="font-heading text-[15px] font-bold text-navy">Choose your platform</h2>
                    <p className="mt-0.5 text-[12px] text-slate-600">
                      Each platform uses different sockets. Pick one first — only processors and
                      motherboards that physically fit will be shown.
                    </p>
                  </div>
                </div>

                <div className="mt-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-slate-500">
                  Step 1
                </div>

                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  <button
                    type="button"
                    aria-pressed={platform === 'AMD'}
                    aria-label="Choose AMD platform (AM4 and AM5)"
                    onClick={() => handlePlatformClick('AMD')}
                    className={`relative flex h-[136px] flex-col items-center justify-center rounded-md bg-[#EE353A] px-4 py-4 text-center transition ${
                      platform === 'AMD'
                        ? 'ring-2 ring-navy ring-offset-2 shadow-md'
                        : 'hover:brightness-95'
                    }`}
                  >
                    <div className="flex h-12 items-center justify-center overflow-hidden">
                      <img
                        src="/images/brands/amd-white.png"
                        alt="AMD"
                        className="h-24 w-24 shrink-0 object-contain select-none"
                      />
                    </div>
                    <span className="mt-2.5 font-mono text-[12px] tracking-wide text-white/95">
                      AM4 and AM5
                    </span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={platform === 'Intel'}
                    aria-label="Choose Intel platform (LGA1700 and LGA1851)"
                    onClick={() => handlePlatformClick('Intel')}
                    className={`relative flex h-[136px] flex-col items-center justify-center rounded-md bg-[#1574C4] px-4 py-4 text-center transition ${
                      platform === 'Intel'
                        ? 'ring-2 ring-navy ring-offset-2 shadow-md'
                        : 'hover:brightness-95'
                    }`}
                  >
                    <div className="flex h-12 items-center justify-center">
                      <img
                        src="/images/brands/intel-white.png"
                        alt="Intel"
                        className="h-12 w-auto object-contain select-none"
                      />
                    </div>
                    <span className="mt-2.5 font-mono text-[12px] tracking-wide text-white/95">
                      LGA1700 and LGA1851
                    </span>
                  </button>
                </div>
              </div>
            </div>

            {/* Verified Preset Build Templates */}
            <div className="mb-6 rounded-md border border-slate-200 bg-white p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <div>
                  <h3 className="font-heading text-[14px] font-bold text-navy">Quick Build Templates</h3>
                  <p className="text-[11.5px] text-slate-500">
                    Load a verified compatible starting point, then customise any component.
                  </p>
                </div>
              </div>
              <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                {BUILD_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => handleApplyBuildTemplate(tpl)}
                    className="rounded-md border border-slate-200 bg-slate-50/70 p-3 text-left transition hover:border-brand-blue hover:bg-sky-50/40"
                  >
                    <div className="text-[10px] font-bold uppercase tracking-wider text-brand-blue">
                      {tpl.platform} · {tpl.targetUseCase}
                    </div>
                    <div className="mt-1 font-heading text-[12.5px] font-bold text-navy leading-tight">
                      {tpl.name}
                    </div>
                    <p className="mt-1 line-clamp-2 text-[11px] text-slate-600">{tpl.tagline}</p>
                  </button>
                ))}
              </div>
            </div>

            {savedBuildDriftNotice && (
              <div className="mb-4 flex items-start justify-between gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-[12px] text-amber-900">
                <div className="space-y-1.5">
                  <div className="font-semibold">{savedBuildDriftNotice}</div>
                  {savedBuildDriftReport && savedBuildDriftReport.priceDiffs.length > 0 && (
                    <ul className="list-disc pl-4 text-[11px] space-y-0.5">
                      {savedBuildDriftReport.priceDiffs.map((diff) => (
                        <li key={diff.partId}>
                          {diff.name}: {formatAud(diff.oldPrice)} → {formatAud(diff.newPrice)} (
                          {diff.delta >= 0 ? '+' : ''}
                          {formatAud(diff.delta)})
                        </li>
                      ))}
                    </ul>
                  )}
                  {savedBuildDriftReport && savedBuildDriftReport.stockAlerts.length > 0 && (
                    <ul className="list-disc pl-4 text-[11px] text-rose-800 space-y-0.5">
                      {savedBuildDriftReport.stockAlerts.map((alert) => (
                        <li key={alert.partId}>
                          {alert.name}: {alert.stockStatus.replace(/_/g, ' ')}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSavedBuildDriftNotice(null);
                    setSavedBuildDriftReport(null);
                  }}
                  className="text-amber-700 hover:text-amber-950"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}

            {/* AI Build Assistant Card */}
            <div className="mb-6 rounded-md border border-slate-200 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3.5">
                <div className="flex items-center gap-2.5">
                  <Wand2 className="w-4 h-4 text-brand-blue shrink-0" />
                  <div>
                    <h3 className="font-heading text-[14px] font-bold text-navy">
                      AI Build Assistant
                    </h3>
                    <p className="text-[11.5px] text-slate-500">
                      Describe your budget &amp; games or apps — picks verified compatible QTR parts automatically.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setAiAssistOpen((prev) => !prev)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-300 bg-slate-50 px-3 text-[11.5px] font-semibold text-navy hover:bg-slate-100"
                >
                  <Sparkles className="w-3.5 h-3.5 text-brand-blue" />
                  <span>{aiAssistOpen ? 'Hide Assistant' : 'Open AI Assistant'}</span>
                </button>
              </div>

              {aiAssistOpen && (
                <form onSubmit={handleRunAiBuildAssist} className="border-t border-slate-200 bg-slate-50/70 p-4 sm:p-5 space-y-3">
                  <div className="grid gap-3 sm:grid-cols-[1fr_140px_170px]">
                    <div>
                      <label htmlFor="ai-build-prompt" className="block text-[11.5px] font-semibold text-slate-700 mb-1">
                        What are you building for?
                      </label>
                      <input
                        id="ai-build-prompt"
                        type="text"
                        value={aiPrompt}
                        onChange={(e) => setAiPrompt(e.target.value)}
                        placeholder="e.g. Quiet 1440p gaming PC for RDR2 & Fortnite under $2,300"
                        className="h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-[12.5px] text-navy focus:border-brand-blue focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="ai-build-budget" className="block text-[11.5px] font-semibold text-slate-700 mb-1">
                        Parts Budget (AUD)
                      </label>
                      <input
                        id="ai-build-budget"
                        type="number"
                        min={800}
                        max={15000}
                        step={50}
                        value={aiBudgetAUD}
                        onChange={(e) => setAiBudgetAUD(Number(e.target.value) || 2000)}
                        className="h-9 w-full rounded-md border border-slate-300 bg-white px-3 font-mono text-[12.5px] text-navy focus:border-brand-blue focus:outline-none"
                      />
                    </div>
                    <div>
                      <label htmlFor="ai-build-use" className="block text-[11.5px] font-semibold text-slate-700 mb-1">
                        Primary Workload
                      </label>
                      <select
                        id="ai-build-use"
                        value={aiUseCase}
                        onChange={(e) => setAiUseCase(e.target.value)}
                        className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-[12.5px] text-navy focus:border-brand-blue focus:outline-none"
                      >
                        <option value="Gaming">Gaming</option>
                        <option value="Video Editing & Creation">Video Editing &amp; Creation</option>
                        <option value="Workstation & Development">Workstation &amp; Development</option>
                        <option value="Office & Everyday">Office &amp; Everyday</option>
                      </select>
                    </div>
                  </div>

                  {aiAssistError && (
                    <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
                      {aiAssistError}
                    </div>
                  )}

                  {aiAssistExplanation && (
                    <div className="rounded border border-sky-200 bg-white px-3.5 py-2.5 text-[12px] text-slate-700 leading-relaxed">
                      <span className="font-bold text-navy">Suggested build loaded: </span>
                      {aiAssistExplanation}
                      <span className="block mt-1 text-[11px] text-slate-500">PC components sourced from Centre Com.</span>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500">
                      Only selects published QTR inventory with verified compatibility rules.
                    </span>
                    <button
                      type="submit"
                      disabled={aiAssistLoading}
                      className="inline-flex h-9 items-center gap-1.5 rounded-md bg-navy px-4 text-[12px] font-semibold text-white hover:bg-navy-800 disabled:opacity-50"
                    >
                      {aiAssistLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5 text-sky-400" />}
                      <span>{aiAssistLoading ? 'Building...' : 'Suggest Compatible Build'}</span>
                    </button>
                  </div>
                </form>
              )}
            </div>

            {/* Automated & AI-Assisted Hardware Compatibility Status */}
            {compatibilityReport.hasAnyComponent && (
              <div
                data-testid="compatibility-status-panel"
                className={`mb-6 rounded-md border p-4 ${
                  compatibilityReport.status === 'RED'
                    ? 'border-rose-300 bg-rose-50/70'
                    : compatibilityReport.status === 'YELLOW'
                    ? 'border-amber-300 bg-amber-50/70'
                    : 'border-emerald-300 bg-emerald-50/70'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    {compatibilityReport.status === 'RED' ? (
                      <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
                    ) : compatibilityReport.status === 'YELLOW' ? (
                      <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                    )}
                    <div>
                      <span
                        className={`inline-block text-[12px] font-extrabold uppercase tracking-wide ${
                          compatibilityReport.status === 'RED'
                            ? 'text-rose-800'
                            : compatibilityReport.status === 'YELLOW'
                            ? 'text-amber-900'
                            : 'text-emerald-800'
                        }`}
                      >
                        {compatibilityReport.displayStatusLabel}
                      </span>
                      <p className="text-[12px] text-slate-700 mt-0.5">{compatibilityReport.summary}</p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
                    {compatibilityReport.estimatedWattage > 0 && (
                      <span className="rounded border border-slate-300 bg-white px-2.5 py-1 font-mono text-[11px] font-semibold text-navy">
                        ~{compatibilityReport.estimatedWattage}W draw · {compatibilityReport.recommendedPsuWattage}W+ PSU
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => runAiCompatibilityCheck(false)}
                      disabled={aiCompatibility.loading}
                      className="inline-flex h-8 items-center gap-1.5 rounded-md border border-navy/20 bg-white px-3 text-[11.5px] font-semibold text-navy shadow-2xs hover:bg-slate-50 disabled:opacity-50"
                    >
                      {aiCompatibility.loading ? (
                        <RefreshCw className="w-3.5 h-3.5 animate-spin text-brand-blue" />
                      ) : (
                        <Sparkles className="w-3.5 h-3.5 text-brand-blue" />
                      )}
                      <span>{aiCompatibility.loading ? 'Checking specs...' : 'AI Compatibility Check'}</span>
                    </button>
                  </div>
                </div>

                {compatibilityReport.checks.length > 0 && (
                  <div className="mt-3 grid gap-2 border-t border-slate-200/70 pt-3">
                    {compatibilityReport.checks.map((chk) => (
                      <div
                        key={chk.id}
                        className={`rounded border px-3 py-2 text-[12px] ${
                          chk.status === 'fail'
                            ? 'border-rose-200 bg-white text-rose-900'
                            : chk.status === 'warning'
                            ? 'border-amber-200 bg-white text-amber-900'
                            : 'border-emerald-200 bg-white/80 text-slate-800'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold">
                            [{chk.status === 'fail' ? 'CONFLICT' : chk.status === 'warning' ? 'VERIFY' : 'PASS'}] {chk.category}: {chk.title}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11.5px] leading-snug text-slate-700">{chk.detail}</p>
                        {chk.evidence.length > 0 && (
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {chk.evidence.map((ev, idx) => (
                              <span key={idx} className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                                {ev}
                              </span>
                            ))}
                          </div>
                        )}
                        {chk.suggestedAlternatives && chk.suggestedAlternatives.length > 0 && (
                          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2">
                            <span className="text-[10.5px] font-bold uppercase text-navy">Verified Centre Com alternatives:</span>
                            {chk.suggestedAlternatives.map((alt) => (
                              <button
                                key={alt.id}
                                type="button"
                                onClick={() => handleApplyAlternative(alt)}
                                className="inline-flex items-center gap-1 rounded border border-brand-blue/40 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-brand-blue hover:bg-brand-blue hover:text-white transition"
                              >
                                Use {alt.name} ({formatAud(alt.price)})
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}

                {aiCompatibility.aiGuidance && (
                  <div className="mt-3 rounded border border-slate-200 bg-white p-3 text-[12px] text-slate-700">
                    <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-brand-blue">
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>QTR AI Technician Compatibility Analysis</span>
                    </div>
                    <p className="mt-1.5 whitespace-pre-line leading-relaxed">{aiCompatibility.aiGuidance}</p>
                  </div>
                )}
              </div>
            )}

            {/* Category Header, Customer-Supplied Action, Search & Filter Controls */}
            {platform === null && activeCategory === 'cpu' ? (
              <div className="rounded-md border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
                <p className="text-[13px] text-slate-600">
                  Choose AMD or Intel above to see the processors that fit that socket.
                </p>
              </div>
            ) : (
            <div className="min-w-0 flex-1">
              <div className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h2 className="font-heading text-[17px] font-bold text-navy">
                    Choose your {activeCategoryHeading.toLowerCase()}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-slate-500">
                    {activeParts.length} verified option{activeParts.length === 1 ? '' : 's'} available
                  </p>
                </div>

                <div className="flex gap-2">
                  <div className="relative flex-1 sm:w-[220px]">
                    <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                    <input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search parts"
                      aria-label="Search components"
                      className="h-9 w-full rounded-md border border-slate-300 bg-white pl-8 pr-3 text-[12.5px] focus:border-brand-blue focus:outline-none"
                    />
                  </div>
                  <select
                    aria-label="Sort components"
                    value={priceSort}
                    onChange={(e) => setPriceSort(e.target.value as 'asc' | 'desc')}
                    className="h-9 w-[120px] rounded-md border border-slate-300 bg-white px-2.5 text-[12px] font-medium text-navy focus:border-brand-blue focus:outline-none"
                  >
                    <option value="asc">Price ↑</option>
                    <option value="desc">Price ↓</option>
                  </select>
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Filter by manufacturer"
                    value={selectedBrand}
                    onChange={(e) => setSelectedBrand(e.target.value)}
                    className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-[12px] text-slate-700 focus:border-brand-blue focus:outline-none"
                  >
                    <option value="All">All manufacturers</option>
                    {availableBrands
                      .filter((b) => b !== 'All')
                      .map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                  </select>

                  <select
                    aria-label="Filter by price"
                    value={priceRange}
                    onChange={(e) => setPriceRange(e.target.value as any)}
                    className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-[12px] text-slate-700 focus:border-brand-blue focus:outline-none"
                  >
                    <option value="all">Any price</option>
                    <option value="under250">Under A$250</option>
                    <option value="250to600">A$250 – A$600</option>
                    <option value="over600">Over A$600</option>
                  </select>

                  {availableAttributeOptions.length > 0 && (
                    <select
                      aria-label="Filter by specification"
                      value={attributeFilter}
                      onChange={(e) => setAttributeFilter(e.target.value)}
                      className="h-8 rounded-md border border-slate-300 bg-white px-2.5 text-[12px] text-slate-700 focus:border-brand-blue focus:outline-none"
                    >
                      <option value="All">All specs</option>
                      {availableAttributeOptions.map((opt) => (
                        <option key={opt} value={opt}>
                          {opt}
                        </option>
                      ))}
                    </select>
                  )}

                  {(searchQuery || selectedBrand !== 'All' || priceRange !== 'all' || attributeFilter !== 'All' || subCategoryFilter !== 'All') && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSelectedBrand('All');
                        setPriceRange('all');
                        setAttributeFilter('All');
                        setSubCategoryFilter('All');
                      }}
                      className="h-8 rounded-md px-2 text-[11.5px] font-semibold text-brand-blue hover:underline"
                    >
                      Clear filters
                    </button>
                  )}

                  {activePartsFilter.hiddenIncompatibleCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowIncompatibleParts((v) => !v)}
                      className={`h-8 rounded-md border px-2.5 text-[11.5px] font-semibold transition ${
                        showIncompatibleParts
                          ? 'border-rose-300 bg-rose-50 text-rose-800'
                          : 'border-slate-300 bg-white text-slate-600 hover:text-navy'
                      }`}
                    >
                      {showIncompatibleParts
                        ? `Hide ${activePartsFilter.hiddenIncompatibleCount} incompatible`
                        : `Show incompatible (${activePartsFilter.hiddenIncompatibleCount} hidden)`}
                    </button>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (activeCategory === 'motherboard') {
                      setIsMotherboardSuppliedModalOpen(true);
                    } else {
                      setModalCustomerSupplyingCategory({
                        category: activeCategory,
                        label: activeCategoryHeading
                      });
                    }
                  }}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-gold/60 bg-amber-50/70 px-3 text-[11.5px] font-semibold text-navy transition hover:bg-amber-100/70"
                >
                  <PackageCheck className="w-3.5 h-3.5 text-amber-700" />
                  {activeCategory === 'motherboard'
                    ? "I'm supplying my own motherboard ($0)"
                    : `Supply your own ${activeCategoryHeading.toLowerCase()} ($0)`}
                </button>
              </div>

              {subCategoryOptions.length > 0 && (
                <div className="mt-2.5 flex flex-wrap gap-1.5">
                  {subCategoryOptions.map((subOpt) => (
                    <button
                      key={subOpt}
                      type="button"
                      onClick={() => setSubCategoryFilter(subOpt)}
                      className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
                        subCategoryFilter === subOpt
                          ? 'border-navy bg-navy text-white'
                          : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      {subOpt}
                    </button>
                  ))}
                </div>
              )}

              {/* Part Option Cards */}
              <div className="mt-4 space-y-3">
                {activeParts.length === 0 ? (
                  <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 px-6 py-10 text-center">
                    <p className="font-heading text-[14.5px] font-bold text-navy">
                      No published verified parts in this category yet
                    </p>
                    <p className="mx-auto mt-1 max-w-md text-[12.5px] text-slate-600">
                      Only Centre Com components with verified direct product URLs and genuine unpackaged product
                      photographs are shown here. You can also supply your own part for this step at A$0.00.
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        if (activeCategory === 'motherboard') {
                          setIsMotherboardSuppliedModalOpen(true);
                        } else {
                          setModalCustomerSupplyingCategory({
                            category: activeCategory,
                            label: activeCategoryHeading
                          });
                        }
                      }}
                      className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-md bg-navy px-4 text-[12px] font-semibold text-white hover:bg-navy-800"
                    >
                      <PackageCheck className="w-3.5 h-3.5" />
                      {activeCategory === 'motherboard'
                        ? "Supply your own motherboard ($0)"
                        : `Supply your own ${activeCategoryHeading.toLowerCase()} ($0)`}
                    </button>
                  </div>
                ) : (
                  activeParts.map((part) => {
                    const fanSelection = part.category === 'fans' ? selectedFans.find((f) => f.part.id === part.id) : undefined;
                    const isPicked = part.category === 'fans' ? Boolean(fanSelection) : selectedParts[part.category]?.id === part.id;
                    const isSupplied = isPicked && Boolean(customerSuppliedParts[part.category]);
                    const isVerified = Boolean(part.published) && part.priceStatus === 'current';
                    const isComparing = compareParts.some((c) => c.id === part.id);
                    const canAddExtraDrive = part.category === 'storage' && Boolean(selectedParts.storage);
                    const incompatibleReason = activePartsFilter.incompatibleReasons[part.id];
                    const stockLabel =
                      part.stockStatus === 'unavailable' || (part.stockStatus as string) === 'out_of_stock'
                        ? { text: 'Out of stock', cls: 'border-rose-200 bg-rose-50 text-rose-700' }
                        : part.stockStatus === 'low_stock'
                        ? { text: 'Low stock', cls: 'border-amber-200 bg-amber-50 text-amber-800' }
                        : part.stockStatus === 'special_order'
                        ? { text: 'Special order', cls: 'border-sky-200 bg-sky-50 text-sky-800' }
                        : { text: 'In stock', cls: 'border-emerald-200 bg-emerald-50 text-emerald-700' };

                    return (
                      <div
                        key={part.id}
                        className={`rounded-md border p-4 transition ${
                          isPicked
                            ? 'border-brand-blue bg-sky-50/30 ring-1 ring-brand-blue'
                            : incompatibleReason
                            ? 'border-rose-200 bg-rose-50/30'
                            : 'border-slate-200 bg-white hover:border-slate-300'
                        }`}
                      >
                        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                          <div className="flex items-start gap-3.5 min-w-0 flex-1">
                            <ProductImageWithPreview
                              src={part.image}
                              undersideSrc={part.undersideImageUrl}
                              alt={part.name}
                              name={part.name}
                              category={part.category}
                              specs={part.specs}
                              thumbnailClassName="w-14 h-14 object-contain rounded-md"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="font-heading text-[14.5px] font-bold text-navy">{part.name}</h3>
                                <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${stockLabel.cls}`}>
                                  {stockLabel.text}
                                </span>
                                {isSupplied && (
                                  <span className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-800">
                                    Customer Supplied
                                  </span>
                                )}
                                {incompatibleReason && (
                                  <span className="rounded border border-rose-300 bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">
                                    Incompatible: {incompatibleReason}
                                  </span>
                                )}
                              </div>
                              <p className="mt-1 text-[12.5px] text-slate-600">{part.description}</p>

                              <div className="mt-2.5 flex flex-wrap gap-1.5">
                                {Object.entries(part.specs || {})
                                  .slice(0, 4)
                                  .map(([k, v]) => (
                                    <span
                                      key={k}
                                      className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600"
                                    >
                                      {v}
                                    </span>
                                  ))}
                              </div>

                              <div className="mt-2.5 flex flex-wrap items-center gap-3 text-[11px]">
                                <button
                                  type="button"
                                  onClick={() => handleToggleCompare(part)}
                                  className={`inline-flex items-center gap-1 font-semibold transition ${
                                    isComparing ? 'text-brand-blue' : 'text-slate-500 hover:text-navy'
                                  }`}
                                >
                                  <Scale className="w-3 h-3" />
                                  {isComparing ? 'Comparing' : '+ Compare'}
                                </button>

                                {part.category === 'motherboard' && (
                                  <button
                                    type="button"
                                    onClick={() => setPreviewMobo(part)}
                                    className="inline-flex items-center gap-1 font-semibold text-slate-500 hover:text-navy"
                                  >
                                    <Eye className="w-3 h-3" />
                                    3D Map
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => {
                                    setPriceCheckerInitialPart(part);
                                    setIsPriceCheckerOpen(true);
                                  }}
                                  className="inline-flex items-center gap-1 font-semibold text-slate-500 hover:text-navy"
                                >
                                  <Tag className="w-3 h-3" />
                                  Found Cheaper?
                                </button>

                                <span className="text-[10.5px] text-slate-400">
                                  PC components sourced from Centre Com.
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center justify-between gap-3 sm:flex-col sm:items-end sm:justify-start shrink-0">
                            <div className="sm:text-right">
                              <p className="font-heading text-[16px] font-extrabold text-navy">
                                {isSupplied ? 'A$0.00' : formatAud(part.price)}
                              </p>
                              <p
                                className={`mt-0.5 text-[10px] font-bold uppercase tracking-wider ${
                                  isVerified ? 'text-emerald-700' : 'text-slate-500'
                                }`}
                              >
                                {isVerified ? 'VERIFIED' : 'ESTIMATED'}
                              </p>
                            </div>

                            {part.category === 'fans' && fanSelection ? (
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleUpdateFanQty(part.id, -1)}
                                  className="h-8 w-8 rounded border border-slate-300 bg-white flex items-center justify-center text-navy hover:bg-slate-50"
                                  aria-label={`Decrease quantity for ${part.name}`}
                                >
                                  <Minus className="w-3.5 h-3.5" />
                                </button>
                                <span className="w-6 text-center text-[12.5px] font-bold text-navy">
                                  {fanSelection.quantity}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => handleUpdateFanQty(part.id, 1)}
                                  disabled={fanSelection.quantity >= 8}
                                  className="h-8 w-8 rounded border border-slate-300 bg-white flex items-center justify-center text-navy hover:bg-slate-50 disabled:opacity-40"
                                  aria-label={`Increase quantity for ${part.name}`}
                                >
                                  <Plus className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            ) : (
                              <div className="flex flex-col sm:items-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => (isPicked ? handleRemovePart(part.category) : handleSelectPart(part))}
                                  className={`inline-flex h-9 items-center justify-center rounded-md px-4 text-[12.5px] font-semibold transition ${
                                    isPicked
                                      ? 'border border-slate-300 bg-white text-navy hover:bg-slate-50'
                                      : 'bg-navy text-white hover:bg-navy-800'
                                  }`}
                                >
                                  {isPicked ? 'Selected ✓' : 'Select'}
                                </button>
                                {canAddExtraDrive && (
                                  <button
                                    type="button"
                                    onClick={() => handleAddSecondaryStorage(part)}
                                    className="inline-flex h-7 items-center gap-1 rounded border border-brand-blue/40 bg-sky-50 px-2.5 text-[11px] font-semibold text-brand-blue hover:bg-brand-blue hover:text-white transition"
                                  >
                                    <Plus className="w-3 h-3" />
                                    Add secondary drive
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
            )}
          </div>
        </div>

        {/* RIGHT: Build Summary Card */}
        <aside className="min-w-0 lg:sticky lg:top-[84px] lg:h-fit">
          <div className="rounded-md border border-slate-200 bg-white">
            <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
              <h2 className="font-heading text-[16px] font-bold text-navy">Build summary</h2>
              <span
                className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                  compatibilityReport.status === 'RED'
                    ? 'border-rose-200 bg-rose-50 text-rose-700'
                    : isBuildComplete && compatibilityReport.status === 'GREEN'
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : isBuildComplete
                    ? 'border-amber-200 bg-amber-50 text-amber-800'
                    : 'border-slate-200 bg-slate-50 text-slate-600'
                }`}
              >
                {compatibilityReport.status === 'RED'
                  ? 'Incompatible'
                  : isBuildComplete
                  ? compatibilityReport.displayStatusLabel
                  : 'Incomplete build'}
              </span>
            </div>

            <div className="divide-y divide-slate-100">
              {!compatibilityReport.hasAnyComponent ? (
                <div className="px-5 py-6 text-center text-[12.5px] text-slate-500">
                  No parts selected yet. Start with a processor or choose a quick build template.
                </div>
              ) : (
                <div className="max-h-[300px] divide-y divide-slate-100 overflow-y-auto px-5 py-2">
                  {Object.entries(selectedParts)
                    .filter(([, part]) => Boolean(part))
                    .map(([catKey, part]) => {
                      if (!part) return null;
                      const isSupplied = Boolean(customerSuppliedParts[catKey as BuilderPart['category']]);
                      const catLabel =
                        BUILDER_CATEGORIES.find((c) => c.category === catKey)?.label || catKey.toUpperCase();
                      const stockBadgeText =
                        part.stockStatus === 'unavailable' || (part.stockStatus as string) === 'out_of_stock'
                          ? 'Out of stock'
                          : part.stockStatus === 'low_stock'
                          ? 'Low stock'
                          : part.stockStatus === 'special_order'
                          ? 'Special order'
                          : 'In stock';
                      return (
                        <div key={catKey} className="flex items-start justify-between gap-2.5 py-2.5 text-[12px]">
                          <div className="flex items-start gap-2.5 min-w-0 flex-1">
                            {part.image && !isSupplied && (
                              <ProductImageWithPreview
                                src={part.image}
                                undersideSrc={part.undersideImageUrl}
                                alt={part.name}
                                name={part.name}
                                category={part.category}
                                specs={part.specs}
                                thumbnailClassName="w-9 h-9 object-contain rounded border border-slate-100 bg-white shrink-0"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="truncate text-[10px] font-semibold uppercase tracking-[0.08em] text-slate-400">
                                  {catLabel}
                                </span>
                                <span
                                  className={`whitespace-nowrap shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold uppercase leading-none ${
                                    isSupplied
                                      ? 'bg-amber-50 text-amber-800'
                                      : part.stockStatus === 'unavailable' || (part.stockStatus as string) === 'out_of_stock'
                                      ? 'bg-rose-50 text-rose-700'
                                      : part.stockStatus === 'low_stock'
                                      ? 'bg-amber-50 text-amber-800'
                                      : 'bg-emerald-50 text-emerald-700'
                                  }`}
                                >
                                  {isSupplied ? 'Supplied' : stockBadgeText}
                                </span>
                              </div>
                              <span className="block truncate font-medium text-navy">{part.name}</span>
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                            <span className="font-mono text-[10px] text-slate-400">×1</span>
                            <span className="font-semibold text-navy">
                              {isSupplied ? 'A$0.00' : formatAud(part.price)}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleRemovePart(part.category)}
                              aria-label={`Remove ${part.name}`}
                              className="text-slate-400 hover:text-rose-600"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  {extraStorage.map((drive, idx) => (
                    <div key={`${drive.id}-extra-${idx}`} className="flex items-start justify-between gap-2.5 py-2.5 text-[12px]">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        {drive.image && (
                          <ProductImageWithPreview
                            src={drive.image}
                            alt={drive.name}
                            name={drive.name}
                            category={drive.category}
                            specs={drive.specs}
                            thumbnailClassName="w-9 h-9 object-contain rounded border border-slate-100 bg-white shrink-0"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <span className="block text-[10px] font-semibold uppercase tracking-[0.08em] text-brand-blue">
                            Secondary Storage #{idx + 2}
                          </span>
                          <span className="block truncate font-medium text-navy">{drive.name}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                        <span className="font-mono text-[10px] text-slate-400">×1</span>
                        <span className="font-semibold text-navy">{formatAud(drive.price)}</span>
                        <button
                          type="button"
                          onClick={() => handleRemoveSecondaryStorage(idx)}
                          aria-label={`Remove ${drive.name}`}
                          className="text-slate-400 hover:text-rose-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                  {selectedFans.map((fan) => (
                    <div key={`${fan.part.id}-fan`} className="flex items-start justify-between gap-2.5 py-2.5 text-[12px]">
                      <div className="flex items-start gap-2.5 min-w-0 flex-1">
                        {fan.part.image && (
                          <ProductImageWithPreview
                            src={fan.part.image}
                            alt={fan.part.name}
                            name={fan.part.name}
                            category={fan.part.category}
                            specs={fan.part.specs}
                            thumbnailClassName="w-9 h-9 object-contain rounded border border-slate-100 bg-white shrink-0"
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <span className="block text-[10px] font-semibold uppercase tracking-[0.08em] text-brand-blue">
                            Additional Fans
                          </span>
                          <span className="block truncate font-medium text-navy">{fan.part.name}</span>
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                        <span className="font-mono text-[10px] text-slate-500 font-bold">×{fan.quantity}</span>
                        <span className="font-semibold text-navy">{formatAud(fan.part.price * fan.quantity)}</span>
                        <button
                          type="button"
                          onClick={() => handleUpdateFanQty(fan.part.id, -fan.quantity)}
                          aria-label={`Remove ${fan.part.name}`}
                          className="text-slate-400 hover:text-rose-600"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {compatibilityReport.estimatedWattage > 0 && (
                <div className="flex items-center justify-between gap-2 bg-slate-50/70 px-5 py-2.5 text-[11.5px]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                    <Zap className="w-3.5 h-3.5 text-brand-blue" />
                    Estimated load
                  </span>
                  <span className="font-mono font-bold text-navy">
                    ~{compatibilityReport.estimatedWattage}W · {compatibilityReport.recommendedPsuWattage}W+ PSU
                  </span>
                </div>
              )}

              <div className="px-5 py-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="builder-assembly-tier" className="text-[13px] font-semibold text-navy">
                    Assembly &amp; testing
                  </label>
                  <span className="text-[12px] font-bold text-navy">{formatAud(assemblyFee)}</span>
                </div>
                <select
                  id="builder-assembly-tier"
                  value={selectedAssemblyPackage.id}
                  onChange={(e) => setSelectedBuildService(e.target.value)}
                  className="h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-[12px] font-medium text-navy focus:border-brand-blue focus:outline-none"
                >
                  {(enabledPackages.length > 0 ? enabledPackages : assemblyPackages).map((pkg) => (
                    <option key={pkg.id} value={pkg.id}>
                      {pkg.name} ({formatAud(pkg.price)})
                    </option>
                  ))}
                </select>
                <p className="text-[11px] leading-snug text-slate-500">
                  {selectedAssemblyPackage.shortSummary}
                </p>
              </div>

              <div className="space-y-2 px-5 py-4">
                <div className="flex justify-between text-[12.5px] text-slate-600">
                  <span>Core components ({costBreakdown.coreCountSelected}/{costBreakdown.coreTotalCount})</span>
                  <span className="font-semibold text-navy">{formatAud(costBreakdown.coreComponentsSubtotal)}</span>
                </div>
                {costBreakdown.optionalExtrasSubtotal > 0 && (
                  <div className="flex justify-between text-[12.5px] text-slate-600">
                    <span>OS, extras &amp; peripherals</span>
                    <span className="font-semibold text-navy">{formatAud(costBreakdown.optionalExtrasSubtotal)}</span>
                  </div>
                )}
                <div className="flex justify-between text-[12.5px] text-slate-600">
                  <span>{selectedAssemblyPackage.shortLabel}</span>
                  <span className="font-semibold text-navy">{formatAud(assemblyFee)}</span>
                </div>
                <div className="flex items-baseline justify-between border-t border-slate-100 pt-2.5">
                  <span className="text-[14px] font-bold text-navy">Estimated Total</span>
                  <span className="font-heading text-[22px] font-extrabold text-navy">
                    {formatAud(grandTotal)}
                  </span>
                </div>
                <p className="text-[11px] text-slate-500">AUD inc. GST. Shipping or workshop pickup calculated at checkout.</p>
              </div>

              {missingRequiredLabels.length > 0 && (
                <div className="bg-slate-50 px-5 py-3 text-[11.5px] leading-relaxed text-slate-600">
                  <span className="font-semibold text-navy">Still needed: </span>
                  {missingRequiredLabels.join(', ')}.
                </div>
              )}

              <div className="space-y-2.5 p-5">
                {compatibilityReport.status === 'RED' && (
                  <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-[11.5px] font-semibold text-rose-800">
                    {compatBlockNotice || 'Resolve incompatible components above before adding to cart.'}
                  </div>
                )}
                <button
                  type="button"
                  disabled={!compatibilityReport.hasAnyComponent || compatibilityReport.status === 'RED'}
                  onClick={handleAddBuildToCart}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-navy px-4 text-[13px] font-semibold text-white transition hover:bg-navy-800 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <ShoppingCart className="w-4 h-4" />
                  {addedNotice
                    ? 'Added to cart ✓'
                    : compatibilityReport.status === 'RED'
                    ? 'Resolve conflicts to continue'
                    : 'Add build to cart'}
                </button>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!compatibilityReport.hasAnyComponent}
                    onClick={handleShareBuild}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-[12px] font-semibold text-navy transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    {copiedShare ? 'Copied link!' : 'Share URL'}
                  </button>
                  <button
                    type="button"
                    disabled={!compatibilityReport.hasAnyComponent}
                    onClick={() => setSaveModalOpen(true)}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-[12px] font-semibold text-navy transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Bookmark className="w-3.5 h-3.5" />
                    Save build
                  </button>
                  <button
                    type="button"
                    onClick={() => setSavedBuildsOpen((v) => !v)}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-[12px] font-semibold text-navy transition hover:bg-slate-50"
                  >
                    <FolderOpen className="w-3.5 h-3.5" />
                    Saved ({savedBuilds.length})
                  </button>
                  <button
                    type="button"
                    disabled={!compatibilityReport.hasAnyComponent}
                    onClick={handleExportBuildJson}
                    className="inline-flex h-9 items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-[12px] font-semibold text-navy transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export JSON
                  </button>
                </div>

                {savedBuildCloudError && (
                  <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] font-semibold text-rose-700">
                    {savedBuildCloudError}
                  </div>
                )}

                {savedBuildCloudStatus && (
                  <div className="rounded border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] font-medium text-sky-900">
                    {savedBuildCloudStatus}
                  </div>
                )}

                <button
                  type="button"
                  disabled={!compatibilityReport.hasAnyComponent}
                  onClick={() => {
                    setQuoteError(null);
                    setQuoteSuccessRef(null);
                    setQuoteModalOpen((v) => !v);
                  }}
                  className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md border border-slate-300 bg-slate-50 px-3 text-[12px] font-semibold text-navy transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  <Sparkles className="w-3.5 h-3.5 text-brand-blue" />
                  Request QTR build quote
                </button>

                {quoteModalOpen && (
                  <form onSubmit={handleSubmitBuildQuote} className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-bold text-navy">
                      <span>Request quote ({formatAud(grandTotal)})</span>
                      <button type="button" onClick={() => setQuoteModalOpen(false)} className="text-slate-400 hover:text-navy">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {quoteSuccessRef ? (
                      <div className="rounded border border-emerald-200 bg-emerald-50 p-2.5 text-[11px] text-emerald-900 space-y-1">
                        <div className="font-bold">Quote saved: {quoteSuccessRef}</div>
                        <div>We will verify Centre Com stock and email final confirmation.</div>
                      </div>
                    ) : (
                      <>
                        {quoteError && (
                          <div className="rounded border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-700">
                            {quoteError}
                          </div>
                        )}
                        <input
                          type="text"
                          value={quoteName}
                          onChange={(e) => setQuoteName(e.target.value)}
                          placeholder="Full name *"
                          className="h-8 w-full rounded border border-slate-300 bg-white px-2.5 text-[11.5px] text-navy"
                        />
                        <input
                          type="email"
                          value={quoteEmail}
                          onChange={(e) => setQuoteEmail(e.target.value)}
                          placeholder="Email address *"
                          className="h-8 w-full rounded border border-slate-300 bg-white px-2.5 text-[11.5px] text-navy"
                        />
                        <input
                          type="tel"
                          value={quotePhone}
                          onChange={(e) => setQuotePhone(e.target.value)}
                          placeholder="Phone (optional)"
                          className="h-8 w-full rounded border border-slate-300 bg-white px-2.5 text-[11.5px] text-navy"
                        />
                        <textarea
                          rows={2}
                          value={quoteNotes}
                          onChange={(e) => setQuoteNotes(e.target.value)}
                          placeholder="Any questions or delivery notes..."
                          className="w-full rounded border border-slate-300 bg-white p-2 text-[11.5px] text-navy"
                        />
                        <button
                          type="submit"
                          disabled={submittingQuote}
                          className="w-full rounded bg-navy px-3 py-1.5 text-[11.5px] font-semibold text-white hover:bg-navy-800 disabled:opacity-50"
                        >
                          {submittingQuote ? 'Submitting quote...' : 'Submit quote enquiry'}
                        </button>
                      </>
                    )}
                  </form>
                )}

                {saveModalOpen && (
                  <form onSubmit={handleSaveBuildSnapshot} className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2">
                    <label htmlFor="save-build-name" className="block text-[11px] font-semibold text-navy">
                      Build name
                    </label>
                    <input
                      id="save-build-name"
                      type="text"
                      value={saveBuildName}
                      onChange={(e) => setSaveBuildName(e.target.value)}
                      placeholder={`Custom ${platform || 'PC'} Build`}
                      className="h-8 w-full rounded border border-slate-300 bg-white px-2.5 text-[12px] text-navy"
                    />
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setSaveModalOpen(false)}
                        className="text-[11px] font-semibold text-slate-500 hover:text-navy"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        disabled={savingCloudBuild}
                        className="rounded bg-navy px-3 py-1 text-[11px] font-semibold text-white hover:bg-navy-800 disabled:opacity-50"
                      >
                        {savingCloudBuild ? 'Saving...' : 'Save'}
                      </button>
                    </div>
                  </form>
                )}

                {savedBuildsOpen && (
                  <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-2">
                    <div className="flex items-center justify-between text-[11px] font-bold text-navy">
                      <span>{firebaseUser ? 'Saved builds (Cloud + Device)' : 'Saved builds on this device'}</span>
                      <button type="button" onClick={() => setSavedBuildsOpen(false)} className="text-slate-400 hover:text-navy">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {savedBuilds.length === 0 ? (
                      <p className="text-[11px] text-slate-500">No saved builds yet.</p>
                    ) : (
                      <div className="max-h-48 space-y-1.5 overflow-y-auto">
                        {savedBuilds.map((b) => (
                          <div key={b.id} className="rounded border border-slate-200 bg-white px-2.5 py-2 text-[11px] space-y-1.5">
                            {editingSavedId === b.id ? (
                              <div className="flex items-center gap-1.5">
                                <input
                                  type="text"
                                  value={editingSavedName}
                                  onChange={(e) => setEditingSavedName(e.target.value)}
                                  aria-label="Rename saved build"
                                  className="h-7 flex-1 rounded border border-slate-300 px-2 text-[11px] text-navy"
                                />
                                <button
                                  type="button"
                                  onClick={() => handleRenameSavedBuild(b.id)}
                                  className="rounded bg-navy px-2 py-1 text-[10px] font-semibold text-white"
                                >
                                  Save
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingSavedId(null)}
                                  className="text-[10px] font-semibold text-slate-500"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <div className="flex items-center justify-between gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => handleLoadSavedBuild(b)}
                                  className="min-w-0 flex-1 text-left"
                                >
                                  <div className="truncate font-semibold text-navy hover:text-brand-blue">{b.name}</div>
                                  <div className="text-[10px] text-slate-500">
                                    {Object.keys(b.partIds || {}).length + (b.extraStorageIds?.length || 0)} parts · {formatAud(b.totalAud || 0)}
                                  </div>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingSavedId(b.id);
                                    setEditingSavedName(b.name);
                                  }}
                                  aria-label={`Rename ${b.name}`}
                                  title="Rename saved build"
                                  className="p-1 text-slate-400 hover:text-navy"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={!compatibilityReport.hasAnyComponent}
                                  onClick={() => handleUpdateSavedBuildParts(b.id)}
                                  aria-label={`Update ${b.name} with current parts`}
                                  title="Overwrite with current parts"
                                  className="p-1 text-slate-400 hover:text-emerald-600 disabled:opacity-40"
                                >
                                  <RefreshCw className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDuplicateSavedBuild(b)}
                                  aria-label={`Duplicate ${b.name}`}
                                  title="Duplicate saved build"
                                  className="p-1 text-slate-400 hover:text-brand-blue"
                                >
                                  <Copy className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleDeleteSavedBuild(b.id)}
                                  aria-label={`Delete ${b.name}`}
                                  className="p-1 text-slate-400 hover:text-rose-600"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          </div>

          <p className="mt-3 text-[11.5px] leading-relaxed text-slate-500">
            PC components sourced from Centre Com. Compatibility checks appear as you select parts when technical data for both parts is recorded.
          </p>
        </aside>
      </div>

      {/* Compare Dock */}
      {compareParts.length > 0 && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-11/12 max-w-3xl bg-navy text-white rounded-lg border border-navy-700 p-3.5 shadow-2xl flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-3 overflow-x-auto max-w-full w-full sm:w-auto">
            <div className="flex items-center gap-1.5 text-cyan-300 font-bold text-xs uppercase tracking-wider shrink-0">
              <Scale className="w-4 h-4" />
              <span>Compare ({compareParts.length}/4)</span>
            </div>
            <div className="flex items-center gap-2 overflow-x-auto py-0.5">
              {compareParts.map((part) => (
                <div
                  key={part.id}
                  className="flex items-center gap-2 bg-navy-800 border border-navy-700 px-2.5 py-1.5 rounded text-xs shrink-0"
                >
                  <span className="font-medium text-white max-w-[130px] truncate">{part.name}</span>
                  <button
                    type="button"
                    onClick={() => setCompareParts((prev) => prev.filter((p) => p.id !== part.id))}
                    className="text-slate-400 hover:text-rose-400"
                    aria-label={`Remove ${part.name} from comparison`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setCompareParts([])}
              className="px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-white"
            >
              Clear
            </button>
            <button
              type="button"
              onClick={() => setIsCompareModalOpen(true)}
              disabled={compareParts.length < 2}
              className="px-4 py-1.5 bg-brand-blue hover:bg-sky-500 disabled:opacity-40 text-white font-semibold rounded text-xs"
            >
              Compare Side-by-Side
            </button>
          </div>
        </div>
      )}

      {/* 3D Motherboard Modal */}
      {previewMobo && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-navy/85 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-navy-900 rounded-lg max-w-2xl w-full border border-navy-700 shadow-2xl overflow-hidden text-white">
            <div className="p-4 border-b border-navy-700 flex items-center justify-between">
              <h3 className="font-heading text-[16px] font-bold">{previewMobo.name} — 3D PCB Explorer</h3>
              <button type="button" onClick={() => setPreviewMobo(null)} className="p-1.5 text-slate-400 hover:text-white">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-4 flex justify-center">
              <Motherboard3DViewer
                name={previewMobo.name}
                socket={previewMobo.socket}
                chipset={previewMobo.chipset}
                ramType={previewMobo.ramType}
                formFactor={previewMobo.formFactor}
                moboMapUrl={previewMobo.moboMapUrl || 'https://mobomaps.com/boards'}
              />
            </div>
            <div className="p-4 border-t border-navy-700 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPreviewMobo(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-300 hover:text-white"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => {
                  handleSelectPart(previewMobo);
                  setPreviewMobo(null);
                }}
                className="px-4 py-2 bg-brand-blue hover:bg-sky-500 text-white text-xs font-semibold rounded"
              >
                Select Motherboard
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Platform Switch Dialog */}
      {pendingPlatformSwitch && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-navy/80 p-4">
          <div className="bg-white rounded-lg max-w-md w-full p-6 border border-slate-200 shadow-2xl space-y-4">
            <h3 className="font-heading text-[17px] font-bold text-navy">
              Switch platform to {pendingPlatformSwitch}?
            </h3>
            <p className="text-[13px] text-slate-600 leading-relaxed">
              Switching to {pendingPlatformSwitch} will remove your currently selected {platform} CPU and motherboard so
              incompatible parts aren't kept in the build.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingPlatformSwitch(null)}
                className="h-9 rounded-md border border-slate-300 px-4 text-[12.5px] font-semibold text-navy hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirmPlatformSwitch}
                className="h-9 rounded-md bg-navy px-4 text-[12.5px] font-semibold text-white hover:bg-navy-800"
              >
                Switch platform
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Preserved Custom Modals */}
      <ComponentComparisonModal
        isOpen={isCompareModalOpen}
        onClose={() => setIsCompareModalOpen(false)}
        parts={compareParts}
        category={compareParts[0]?.category || activeCategory}
        onRemovePart={(id) => setCompareParts((prev) => prev.filter((p) => p.id !== id))}
        onClearAll={() => setCompareParts([])}
        onSelectForBuild={(part) => {
          handleSelectPart(part);
          setIsCompareModalOpen(false);
        }}
        activeBuild={selectedParts}
        selectedPlatform={platform || 'AMD'}
      />

      <CustomerSuppliedMotherboardModal
        isOpen={isMotherboardSuppliedModalOpen}
        onClose={() => setIsMotherboardSuppliedModalOpen(false)}
        selectedMotherboard={selectedParts.motherboard || null}
        selectedParts={selectedParts}
        onConfirmSuppliedMotherboard={handleConfirmCustomerSuppliedMotherboard}
      />

      {modalCustomerSupplyingCategory && (
        <CustomerSuppliedPartModal
          isOpen={Boolean(modalCustomerSupplyingCategory)}
          category={modalCustomerSupplyingCategory.category}
          categoryLabel={modalCustomerSupplyingCategory.label}
          initialData={customerSuppliedParts[modalCustomerSupplyingCategory.category] || null}
          onConfirm={handleConfirmCustomerSupplied}
          onCancel={() => setModalCustomerSupplyingCategory(null)}
        />
      )}

      <CustomerSuppliedDisclosureModal
        isOpen={showSuppliedDisclosureModal}
        onConfirm={handleConfirmDisclosure}
        onCancel={() => {
          setShowSuppliedDisclosureModal(false);
          setPendingActionAfterDisclosure(null);
        }}
        suppliedPartsSummary={suppliedPartsList}
      />

      <CheaperPriceCheckerModal
        isOpen={isPriceCheckerOpen}
        onClose={() => setIsPriceCheckerOpen(false)}
        selectedParts={selectedParts}
        initialPart={priceCheckerInitialPart}
      />

      <PriceChangeModal
        isOpen={priceChangeModalOpen}
        onConfirm={handleConfirmPriceChange}
        onCancel={() => {
          setPriceChangeModalOpen(false);
          setPendingActionAfterDisclosure(null);
        }}
        priceChanges={recheckPriceChanges}
        originalTotal={recheckOriginalTotal}
        revisedTotal={recheckRevisedTotal}
      />

      <PeripheralsWarningModal
        isOpen={showPeripheralsModal}
        onAcknowledge={proceedAfterPeripheralsWarning}
        onCancel={() => setShowPeripheralsModal(false)}
      />
    </div>
  );
};
