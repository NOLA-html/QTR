import React, { useState, useEffect } from 'react';
import {
  Lock,
  ShieldCheck,
  CheckCircle2,
  XCircle,
  Clock,
  Loader2,
  RefreshCw,
  Star,
  Wrench,
  Zap,
  Cpu,
  Mail,
  AlertCircle,
  ShoppingCart,
  Truck,
  Boxes,
  Eye,
  ExternalLink,
  Tag,
  Users,
  Pencil,
  Trash2,
  LogOut,
  X,
  Send,
  Paperclip,
  RotateCcw,
  Inbox,
  Sparkles,
  PhoneCall,
  MessageSquare,
  Calendar,
  Activity,
  ShieldAlert,
  Search
} from 'lucide-react';
import { onAuthStateChanged } from 'firebase/auth';
import { auth } from '../firebase.ts';
import {
  ADMIN_EMAIL,
  signInAdminForFirestore,
  signOutAdminFromFirestore,
  fetchAllOrdersFromFirestoreAdmin,
  fetchAllRepairsFromFirestoreAdmin,
  fetchAllCustomersFromFirestoreAdmin,
  fetchAllReviewsFromFirestoreAdmin,
  fetchAllUpgradesFromFirestoreAdmin,
  fetchAllQuotesFromFirestoreAdmin,
  fetchAllContactMessagesFromFirestoreAdmin,
  fetchAllCheaperPriceRequestsFromFirestoreAdmin,
  fetchAllCustomerMotherboardsFromFirestoreAdmin,
  fetchShippingConfigFromFirestore,
  fetchAssemblyPackagesFromFirestore,
  updateOrderInFirestoreAdmin,
  updateRepairInFirestoreAdmin,
  updateCustomerInFirestoreAdmin,
  deleteCustomerInFirestoreAdmin,
  updateReviewInFirestoreAdmin,
  deleteReviewFromFirestoreAdmin,
  updateContactMessageInFirestoreAdmin,
  updateUpgradeInFirestoreAdmin,
  updateCheaperPriceRequestStatusInFirestoreAdmin,
  updateCustomerMotherboardInFirestoreAdmin,
  saveSiteConfigToFirestoreAdmin,
  loadGeminiVaultFromFirestore,
  backfillPublicRepairStatusesAdmin
} from '../utils/firestoreSync.ts';
import {
  computeCustomerId,
  mergeCustomerDirectoryRecords,
  mergeRecordsByReference
} from '../utils/trackingLookup.ts';
import {
  ADMIN_ORDER_CATEGORY_FILTERS,
  ADMIN_REPAIR_CATEGORY_FILTERS,
  matchesOrderCategoryFilter,
  matchesRepairCategoryFilter,
  type AdminOrderCategoryFilter,
  type AdminRepairCategoryFilter
} from '../utils/orderRepairFilters.ts';
import { getAdminAuthHeaders } from '../utils/adminAuthHeaders.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import { GoogleSignInButton } from '../components/GoogleSignInButton.tsx';
import { formatAud, getPrebuiltPricingBreakdown } from '../utils/pricing.ts';
import {
  gmailSignIn,
  getGmailAccessToken,
  getGmailAccountEmail
} from '../utils/googleAuth.ts';
import {
  sendGmailMessage,
  listRecentGmailMessages,
  GmailInboxMessage
} from '../utils/gmailService.ts';
import { CentreComPriceManager } from '../components/CentreComPriceManager.tsx';
import { AdminOrderOperationsModal } from '../components/AdminOrderOperationsModal.tsx';
import { AdminPartsProcurementTab } from '../components/AdminPartsProcurementTab.tsx';
import { AdminAssemblyPackagesTab } from '../components/AdminAssemblyPackagesTab.tsx';
import { AdminRepairOperationsModal } from '../components/AdminRepairOperationsModal.tsx';
import { AdminOperationsTabs, type AdminOpsSection } from '../components/AdminOperationsTabs.tsx';
import { AdminGeminiAutomationSection } from '../components/AdminGeminiAutomationSection.tsx';
import { AdminPrebuiltReviewSection } from '../components/AdminPrebuiltReviewSection.tsx';
import { useCart } from '../context/CartContext.tsx';
import {
  ORDER_STAGES,
  REPAIR_STAGES,
  normalizeRepairStage,
  PART_ITEM_STATUSES,
  computePartsReadiness
} from '../../server/orderLogic.ts';

export const AdminPage: React.FC = () => {
  const [authReady, setAuthReady] = useState(false);
  const [adminEmail, setAdminEmail] = useState<string | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<'overview' | 'orders' | 'customers' | 'procurement' | 'packages' | 'prebuilts' | 'gmail' | 'priceMatches' | 'customerMotherboards' | 'shipping' | 'reviews' | 'repairs' | 'upgrades' | 'pcQuotes' | 'messages' | 'catalog' | 'geminiAutomation' | AdminOpsSection>('overview');
  const [adminData, setAdminData] = useState<any | null>(null);
  const [metrics, setMetrics] = useState<any | null>(null);
  const [loading, setLoading] = useState(false);
  const [selectedRepairOpsId, setSelectedRepairOpsId] = useState<string | null>(null);

  const { refreshPrebuilts } = useCart();

  // Prebuilts daily monitor & manual review tab state
  const [adminPrebuilts, setAdminPrebuilts] = useState<any[]>([]);
  const [prebuiltReviewSummary, setPrebuiltReviewSummary] = useState<any | null>(null);
  const [prebuiltHistory, setPrebuiltHistory] = useState<any[]>([]);
  const [prebuiltSummary, setPrebuiltSummary] = useState<any | null>(null);
  const [runningPrebuiltMonitor, setRunningPrebuiltMonitor] = useState(false);

  // Gmail real OAuth, SMTP backup & persistent audit logs state
  const [gmailToken, setGmailToken] = useState<string | null>(() => getGmailAccessToken());
  const [gmailAccount, setGmailAccount] = useState<string | null>(() => getGmailAccountEmail());
  const [smtpStatus, setSmtpStatus] = useState<{
    configured: boolean;
    maskedUser: string | null;
    from: string | null;
  }>({ configured: false, maskedUser: null, from: null });
  const [preferredSendChannel, setPreferredSendChannel] = useState<'auto' | 'gmail_oauth' | 'smtp_backup'>('auto');
  const [gmailConnecting, setGmailConnecting] = useState(false);
  const [gmailInbox, setGmailInbox] = useState<GmailInboxMessage[]>([]);
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [inboxQuery, setInboxQuery] = useState('');
  const [gmailLogs, setGmailLogs] = useState<any[]>([]);
  const [gmailCompose, setGmailCompose] = useState({
    to: '',
    recipientName: '',
    relatedReference: '',
    subject: '',
    body: '',
    action: 'send' as 'send' | 'resend'
  });
  const [showGmailConfirmModal, setShowGmailConfirmModal] = useState(false);
  const [sendingGmail, setSendingGmail] = useState(false);
  const [gmailFeedback, setGmailFeedback] = useState<{ type: 'ok' | 'err'; message: string } | null>(null);

  // Customers tab state
  const [customers, setCustomers] = useState<any[]>([]);
  const [customerSearch, setCustomerSearch] = useState('');
  const [selectedCustomerDetail, setSelectedCustomerDetail] = useState<any | null>(null);
  const [editCustomerTarget, setEditCustomerTarget] = useState<any | null>(null);
  const [editCustomerName, setEditCustomerName] = useState('');
  const [editCustomerPhone, setEditCustomerPhone] = useState('');
  const [editCustomerAddress, setEditCustomerAddress] = useState('');
  const [editCustomerSuburb, setEditCustomerSuburb] = useState('');
  const [editCustomerState, setEditCustomerState] = useState('VIC');
  const [editCustomerPostcode, setEditCustomerPostcode] = useState('');
  const [editCustomerNotes, setEditCustomerNotes] = useState('');
  const [savingCustomer, setSavingCustomer] = useState(false);
  const [addCustomerOpen, setAddCustomerOpen] = useState(false);
  const [newCustomerEmail, setNewCustomerEmail] = useState('');
  const [newCustomerName, setNewCustomerName] = useState('');
  const [newCustomerPhone, setNewCustomerPhone] = useState('');
  const [newCustomerAddress, setNewCustomerAddress] = useState('');
  const [newCustomerSuburb, setNewCustomerSuburb] = useState('');
  const [newCustomerState, setNewCustomerState] = useState('VIC');
  const [newCustomerPostcode, setNewCustomerPostcode] = useState('');
  const [newCustomerNotes, setNewCustomerNotes] = useState('');
  const [addingCustomer, setAddingCustomer] = useState(false);
  const [deleteCustomerTarget, setDeleteCustomerTarget] = useState<any | null>(null);
  const [deletingCustomer, setDeletingCustomer] = useState(false);

  // Review deletion confirmation modal
  const [reviewToDelete, setReviewToDelete] = useState<any | null>(null);
  const [deletingReview, setDeletingReview] = useState(false);

  // Orders & repairs search & multi-filter
  const [orderSearch, setOrderSearch] = useState('');
  const [orderStageFilter, setOrderStageFilter] = useState('all');
  const [orderCategoryFilter, setOrderCategoryFilter] = useState<AdminOrderCategoryFilter>('All');
  const [orderPartStatusFilter, setOrderPartStatusFilter] = useState('all');
  const [repairSearch, setRepairSearch] = useState('');
  const [repairStageFilter, setRepairStageFilter] = useState('all');
  const [repairCategoryFilter, setRepairCategoryFilter] = useState<AdminRepairCategoryFilter>('All');
  const [operationsOrderId, setOperationsOrderId] = useState<string | null>(null);
  const [operationsInitialTab, setOperationsInitialTab] = useState<'stage' | 'parts' | 'testing' | 'notifications'>('stage');

  // Customer-supplied motherboard review modal state
  const [selectedMotherboardRecord, setSelectedMotherboardRecord] = useState<any | null>(null);
  const [moboActionStatus, setMoboActionStatus] = useState<'pending' | 'inspection_passed' | 'inspection_failed' | 'approved' | 'rejected'>('inspection_passed');
  const [moboActionNotes, setMoboActionNotes] = useState('');
  const [updatingMoboStatus, setUpdatingMoboStatus] = useState(false);

  // Shipping configuration state
  const [shippingForm, setShippingForm] = useState({
    normalPrice: 25,
    normalTimeframe: '3–5 business days across Australia',
    expressPrice: 55,
    expressTimeframe: '1–2 business days via Express Courier'
  });
  const [savingShipping, setSavingShipping] = useState(false);
  const [shippingSaveSuccess, setShippingSaveSuccess] = useState(false);

  // Status edit modal state
  const [selectedRequest, setSelectedRequest] = useState<any | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<any | null>(null);
  const [newStatus, setNewStatus] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [updatingStatus, setUpdatingStatus] = useState(false);

  const fetchAdminData = async () => {
    setLoading(true);
    setAuthError(null);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const [
        res,
        custRes,
        prebuiltsRes,
        gmailLogsRes,
        integrationsRes,
        fsOrders,
        fsRepairs,
        fsCustomers,
        fsReviews,
        fsUpgrades,
        fsQuotes,
        fsMessages,
        fsPriceMatches,
        fsMotherboards,
        fsShipping,
        fsAssemblyPkgs
      ] = await Promise.all([
        safeFetchJson<any>('/api/admin/data', { headers }),
        safeFetchJson<any>('/api/admin/customers', { headers }),
        safeFetchJson<any>('/api/admin/prebuilts', { headers }),
        safeFetchJson<any>('/api/admin/gmail-logs', { headers }),
        safeFetchJson<any>('/api/admin/integrations', { headers }),
        fetchAllOrdersFromFirestoreAdmin().catch(() => []),
        fetchAllRepairsFromFirestoreAdmin().catch(() => []),
        fetchAllCustomersFromFirestoreAdmin().catch(() => []),
        fetchAllReviewsFromFirestoreAdmin().catch(() => []),
        fetchAllUpgradesFromFirestoreAdmin().catch(() => []),
        fetchAllQuotesFromFirestoreAdmin().catch(() => []),
        fetchAllContactMessagesFromFirestoreAdmin().catch(() => []),
        fetchAllCheaperPriceRequestsFromFirestoreAdmin().catch(() => []),
        fetchAllCustomerMotherboardsFromFirestoreAdmin().catch(() => []),
        fetchShippingConfigFromFirestore().catch(() => null),
        fetchAssemblyPackagesFromFirestore().catch(() => [])
      ]);
      if (!res.ok || !res.data?.success) {
        throw new Error(res.error || res.data?.error || 'Administrator authorization failed');
      }

      const apiData = res.data.data || {};
      const mergedOrders = mergeRecordsByReference(fsOrders, apiData.pcOrders || []);
      const mergedRepairs = mergeRecordsByReference(fsRepairs, apiData.repairRequests || []);
      const mergedReviews = mergeRecordsByReference(fsReviews, apiData.reviews || []);
      const mergedUpgrades = mergeRecordsByReference(fsUpgrades, apiData.upgradeRequests || []);
      const mergedQuotes = mergeRecordsByReference(fsQuotes, apiData.customPcQuotes || []);
      const mergedMessages = mergeRecordsByReference(fsMessages, apiData.contactMessages || []);
      const mergedPriceMatches = mergeRecordsByReference(fsPriceMatches, apiData.cheaperPriceRequests || []);
      const mergedMotherboards = mergeRecordsByReference(fsMotherboards, apiData.customerSuppliedMotherboards || []);
      const mergedShipping = fsShipping || apiData?.shippingConfig;
      const mergedPackages = fsAssemblyPkgs.length > 0 ? fsAssemblyPkgs : apiData.assemblyPackages;

      setAdminData({
        ...apiData,
        pcOrders: mergedOrders,
        repairRequests: mergedRepairs,
        reviews: mergedReviews,
        upgradeRequests: mergedUpgrades,
        customPcQuotes: mergedQuotes,
        contactMessages: mergedMessages,
        cheaperPriceRequests: mergedPriceMatches,
        customerSuppliedMotherboards: mergedMotherboards,
        shippingConfig: mergedShipping,
        assemblyPackages: mergedPackages
      });

      backfillPublicRepairStatusesAdmin(mergedRepairs).catch(() => {});

      const activeOrders = mergedOrders.filter(
        (o: any) => o.status !== 'Completed or collected' && o.status !== 'Cancelled'
      ).length;
      const waitingForParts = mergedOrders.filter(
        (o: any) =>
          o.status === 'Order received' ||
          o.status === 'Order confirmed' ||
          o.status === 'Parts being sourced'
      ).length;
      const partsOrdered = mergedOrders.filter((o: any) => o.status === 'Waiting for parts').length;
      const partsReceived = mergedOrders.filter((o: any) => o.status === 'All parts received').length;
      const assembling = mergedOrders.filter(
        (o: any) => o.status === 'Assembly started' || o.status === 'PC assembly completed'
      ).length;
      const testing = mergedOrders.filter(
        (o: any) =>
          o.status === 'Post-build testing' ||
          o.status === 'Stress testing' ||
          o.status === 'Gaming FPS testing' ||
          o.status === 'Final quality check'
      ).length;
      const readyForDispatch = mergedOrders.filter(
        (o: any) => o.status === 'Ready for collection or dispatch'
      ).length;
      const completedOrders = mergedOrders.filter(
        (o: any) => o.status === 'Completed or collected'
      ).length;

      setMetrics({
        ...(res.data.metrics || {}),
        activeOrders,
        waitingForParts,
        partsOrdered,
        partsReceived,
        assembling,
        testing,
        readyForDispatch,
        completedOrders,
        totalOrders: mergedOrders.length,
        totalRepairs: mergedRepairs.length,
        totalUpgrades: mergedUpgrades.length,
        totalCustomPc: mergedQuotes.length,
        totalReviews: mergedReviews.length,
        pendingReviewsCount: mergedReviews.filter((r: any) => !r.approved).length,
        totalMessages: mergedMessages.length,
        totalPriceMatches: mergedPriceMatches.length,
        pendingPriceMatchesCount: mergedPriceMatches.filter((c: any) => c.status === 'pending').length
      });

      if (mergedShipping) {
        setShippingForm({
          normalPrice: Number(mergedShipping.normalPrice ?? 25),
          normalTimeframe: String(mergedShipping.normalTimeframe || '3–5 business days'),
          expressPrice: Number(mergedShipping.expressPrice ?? 49),
          expressTimeframe: String(mergedShipping.expressTimeframe || '1–2 business days')
        });
      }

      const apiCustomers: any[] =
        custRes.ok && custRes.data?.success ? [...(custRes.data.customers || [])] : [];
      const activityCustomers: any[] = [];
      const activityByEmail = new Map<string, any>();

      const ensureActivityCust = async (
        rawEmail?: string,
        rawName?: string,
        rawPhone?: string,
        ts?: string,
        extra?: { address?: string; suburb?: string; state?: string; postcode?: string; uid?: string | null }
      ) => {
        const em = String(rawEmail || '').trim().toLowerCase();
        if (!em || !em.includes('@')) return null;
        if (!activityByEmail.has(em)) {
          const cid = await computeCustomerId(em).catch(() => `cust-${em}`);
          const rec = {
            customerId: cid,
            uid: extra?.uid ?? null,
            email: em,
            name: (rawName || '').trim() || em,
            phone: (rawPhone || '').trim() || '',
            address: (extra?.address || '').trim() || '',
            suburb: (extra?.suburb || '').trim() || '',
            state: (extra?.state || '').trim() || '',
            postcode: (extra?.postcode || '').trim() || '',
            totalOrders: 0,
            totalSpentAUD: 0,
            totalRepairs: 0,
            totalUpgrades: 0,
            totalQuotes: 0,
            totalMessages: 0,
            lastActivityAt: ts || '',
            references: [] as any[]
          };
          activityByEmail.set(em, rec);
          activityCustomers.push(rec);
        }
        const c = activityByEmail.get(em);
        if (rawName && rawName.trim() && c.name === em) c.name = rawName.trim();
        if (rawPhone && rawPhone.trim() && !c.phone) c.phone = rawPhone.trim();
        if (extra?.address && !c.address) c.address = extra.address;
        if (extra?.suburb && !c.suburb) c.suburb = extra.suburb;
        if (extra?.state && !c.state) c.state = extra.state;
        if (extra?.postcode && !c.postcode) c.postcode = extra.postcode;
        if (extra?.uid && !c.uid) c.uid = extra.uid;
        if (ts && (!c.lastActivityAt || ts > c.lastActivityAt)) c.lastActivityAt = ts;
        return c;
      };

      for (const ord of mergedOrders) {
        const c = await ensureActivityCust(ord.email, ord.customerName, ord.phone, ord.updatedAt || ord.createdAt, {
          uid: ord.customerUid ?? null,
          address: ord.shippingAddress?.addressLine1 !== 'Workshop Pick-up' ? ord.shippingAddress?.addressLine1 : '',
          suburb: ord.shippingAddress?.suburb !== 'Local Pick-up' ? ord.shippingAddress?.suburb : '',
          state: ord.shippingAddress?.state !== 'AU' ? ord.shippingAddress?.state : '',
          postcode: ord.shippingAddress?.postcode !== '0000' ? ord.shippingAddress?.postcode : ''
        });
        if (!c) continue;
        c.totalOrders += 1;
        if (ord.status !== 'Cancelled') c.totalSpentAUD += Number(ord.finalTotal || 0);
        c.references.push({
          referenceNumber: ord.referenceNumber,
          type: 'PC Order',
          summary: `${ord.pcName || 'PC Order'} ($${Number(ord.finalTotal || 0).toFixed(2)})`,
          status: ord.status || 'Order received'
        });
      }
      for (const rep of mergedRepairs) {
        const c = await ensureActivityCust(rep.email, rep.customerName, rep.phone, rep.updatedAt || rep.createdAt, {
          uid: rep.customerUid ?? null
        });
        if (!c) continue;
        c.totalRepairs += 1;
        c.references.push({
          referenceNumber: rep.referenceNumber,
          type: 'Repair',
          summary: rep.manufacturerAndModel || rep.repairCategory || 'Repair Request',
          status: rep.status || 'Received'
        });
      }
      for (const upg of mergedUpgrades) {
        const c = await ensureActivityCust(upg.email, upg.customerName, upg.phone, upg.updatedAt || upg.createdAt);
        if (!c) continue;
        c.totalUpgrades += 1;
        c.references.push({
          referenceNumber: upg.referenceNumber,
          type: 'Upgrade',
          summary: upg.manufacturerAndModel || upg.deviceType,
          status: upg.status || 'Received'
        });
      }
      for (const qte of mergedQuotes) {
        const c = await ensureActivityCust(qte.email, qte.customerName, qte.phone, qte.createdAt);
        if (!c) continue;
        c.totalQuotes += 1;
        c.references.push({
          referenceNumber: qte.referenceNumber,
          type: 'Quote',
          summary: qte.prebuiltName || qte.buildType || 'Custom Quote',
          status: qte.status || 'Received'
        });
      }
      for (const msg of mergedMessages) {
        const c = await ensureActivityCust(msg.email, msg.name, msg.phone, msg.createdAt);
        if (!c) continue;
        c.totalMessages += 1;
        c.references.push({
          referenceNumber: msg.id,
          type: 'Message',
          summary: msg.subject || 'Enquiry message',
          status: msg.replied ? 'Replied' : 'Open'
        });
      }

      const unifiedCustomers = mergeCustomerDirectoryRecords(
        fsCustomers,
        mergeCustomerDirectoryRecords(apiCustomers, activityCustomers)
      );
      setCustomers(unifiedCustomers);

      if (prebuiltsRes.ok && prebuiltsRes.data?.success) {
        setAdminPrebuilts(prebuiltsRes.data.products || []);
        setPrebuiltReviewSummary(prebuiltsRes.data.reviewSummary || null);
        setPrebuiltHistory(prebuiltsRes.data.history || []);
        setPrebuiltSummary(prebuiltsRes.data.latestSummary || null);
      }
      if (gmailLogsRes.ok && gmailLogsRes.data?.success) {
        setGmailLogs(gmailLogsRes.data.logs || []);
      }
      if (integrationsRes.ok && integrationsRes.data?.success) {
        const smtpInfo = integrationsRes.data.integrations?.smtp;
        setSmtpStatus({
          configured: Boolean(smtpInfo?.configured || integrationsRes.data.integrations?.smtpConfigured),
          maskedUser: smtpInfo?.maskedUser || null,
          from: smtpInfo?.from || null
        });
      }
      const inMemToken = getGmailAccessToken();
      const inMemAccount = getGmailAccountEmail();
      if (inMemToken) {
        setGmailToken(inMemToken);
      }
      if (inMemAccount) {
        setGmailAccount(inMemAccount);
      }

      // Cold-start hydration of encrypted Gemini API key vault from Firestore
      safeFetchJson<any>('/api/admin/gemini-settings', { headers })
        .then(async (gemRes) => {
          if (gemRes.ok && gemRes.data?.settings && !gemRes.data.settings.hasAdminStoredKey) {
            const fsVault = await loadGeminiVaultFromFirestore().catch(() => null);
            if (fsVault?.ciphertext && fsVault?.iv && fsVault?.tag) {
              const postHeaders = await getAdminAuthHeaders(true);
              await safeFetchJson('/api/admin/gemini-settings/hydrate', {
                method: 'POST',
                headers: postHeaders,
                body: JSON.stringify({ firestoreEnvelope: fsVault, settingsMeta: fsVault })
              }).catch(() => {});
            }
          }
        })
        .catch(() => {});

      setIsAuthenticated(true);
    } catch (err: any) {
      setAuthError(err.message || 'Authentication failed');
      setIsAuthenticated(false);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setAuthReady(true);
      if (!user) {
        setAdminEmail(null);
        setIsAuthenticated(false);
        setAdminData(null);
        return;
      }
      const email = (user.email || '').trim().toLowerCase();
      if (!user.emailVerified || email !== ADMIN_EMAIL.toLowerCase()) {
        await signOutAdminFromFirestore().catch(() => {});
        setAdminEmail(null);
        setIsAuthenticated(false);
        setAuthError(
          `Access denied for ${email || 'signed-in account'}. Only the authorised administrator Google account (${ADMIN_EMAIL}) is permitted.`
        );
        return;
      }
      setAdminEmail(email);
      await fetchAdminData();
    });
    return () => unsub();
  }, []);

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setAuthError(null);
    try {
      const result: any = await signInAdminForFirestore();
      const email = (result?.email || result?.user?.email || auth.currentUser?.email || '').trim().toLowerCase();
      const verified = Boolean(result?.verified ?? result?.user?.emailVerified ?? auth.currentUser?.emailVerified);
      if (!verified || email !== ADMIN_EMAIL.toLowerCase()) {
        await signOutAdminFromFirestore().catch(() => {});
        setIsAuthenticated(false);
        setAuthError(
          `Access denied for ${email || 'that Google account'}. Only ${ADMIN_EMAIL} is authorised for QTR Admin access.`
        );
      } else {
        setGmailToken(getGmailAccessToken());
        setGmailAccount(getGmailAccountEmail() || email);
      }
    } catch (err: any) {
      setAuthError(err.message || 'Google Sign-In failed or was cancelled.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOutAdminFromFirestore();
    setIsAuthenticated(false);
    setAdminData(null);
    setCustomers([]);
    setAdminEmail(null);
  };

  // Save shipping configuration
  const handleSaveShipping = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingShipping(true);
    setShippingSaveSuccess(false);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/config/shipping', {
        method: 'POST',
        headers,
        body: JSON.stringify(shippingForm)
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to update shipping config');
      }
      await saveSiteConfigToFirestoreAdmin('shipping', shippingForm);
      setShippingSaveSuccess(true);
      setTimeout(() => setShippingSaveSuccess(false), 3000);
      await fetchAdminData();
    } catch (err: any) {
      console.error('Failed to update shipping config:', err);
      setActionError(err.message || 'Failed to update shipping config');
    } finally {
      setSavingShipping(false);
    }
  };

  // Toggle review approval
  const toggleReviewApproval = async (rev: any, currentApproved: boolean) => {
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error, status } = await safeFetchJson<any>(`/api/admin/reviews/${rev.id}/approve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ approved: !currentApproved })
      });
      if (!ok && status !== 404) {
        throw new Error(error || data?.error || 'Failed to update review');
      }
      await updateReviewInFirestoreAdmin(rev, !currentApproved);
      await fetchAdminData();
    } catch (err: any) {
      console.error(err);
      setActionError(err.message || 'Failed to update review');
    }
  };

  const handleToggleMessageReplied = async (msg: any) => {
    setActionError(null);
    const nextReplied = !msg.replied;
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error, status } = await safeFetchJson<any>(`/api/admin/messages/${msg.id}/replied`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ replied: nextReplied })
      });
      if (!ok && status !== 404) {
        throw new Error(error || data?.error || 'Failed to update message status');
      }
      await updateContactMessageInFirestoreAdmin(msg, nextReplied);
      await fetchAdminData();
    } catch (err: any) {
      setActionError(err?.message || 'Failed to update message status');
    }
  };

  // Price Match Request Handlers
  const [refreshingCentreCom, setRefreshingCentreCom] = useState(false);
  const [centreComRefreshMessage, setCentreComRefreshMessage] = useState<string | null>(null);

  const handlePriceMatchAction = async (reqItem: any, action: 'pending' | 'approved' | 'rejected' | 'more_info') => {
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error, status } = await safeFetchJson<any>(`/api/admin/cheaper-price-requests/${reqItem.id}/action`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ status: action })
      });
      if (!ok && status !== 404) {
        throw new Error(error || data?.error || 'Failed to update price request');
      }
      await updateCheaperPriceRequestStatusInFirestoreAdmin(reqItem, action);
      await fetchAdminData();
    } catch (err: any) {
      console.error('Failed to update price request', err);
      setActionError(err.message || 'Failed to update price request');
    }
  };

  const handleRefreshCentreCom = async () => {
    setRefreshingCentreCom(true);
    setCentreComRefreshMessage(null);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/centrecom/refresh-prices', {
        method: 'POST',
        headers
      });
      if (ok && data?.success) {
        setCentreComRefreshMessage('All component prices confirmed against Centre Com Australian catalogue (AUD incl. GST).');
        setTimeout(() => setCentreComRefreshMessage(null), 4000);
      } else {
        setActionError(error || data?.error || 'Failed to refresh Centre Com catalogue');
      }
    } catch (err: any) {
      console.error(err);
      setActionError(err.message || 'Failed to refresh Centre Com catalogue');
    } finally {
      setRefreshingCentreCom(false);
    }
  };

  const handleUpdateMotherboardStatus = async (id: string, status: string, notes?: string) => {
    setUpdatingMoboStatus(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error, status: httpStatus } = await safeFetchJson<any>(`/api/admin/customer-motherboards/${id}/action`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          adminStatus: status,
          adminNotes: notes
        })
      });
      if (!ok && httpStatus !== 404) {
        throw new Error(error || data?.error || 'Failed to update customer motherboard record');
      }
      const targetRecord =
        selectedMotherboardRecord ||
        (adminData?.customerSuppliedMotherboards || []).find((m: any) => m.id === id) ||
        { id };
      await updateCustomerMotherboardInFirestoreAdmin(targetRecord, status, notes);
      setSelectedMotherboardRecord(null);
      setActionSuccess('Customer motherboard bench log saved.');
      setTimeout(() => setActionSuccess(null), 4000);
      await fetchAdminData();
    } catch (err: any) {
      console.error('Error updating motherboard record:', err);
      setActionError(err?.message || 'Error while updating motherboard record');
    } finally {
      setUpdatingMoboStatus(false);
    }
  };

  // Delete review (confirmed via inline React modal)
  const confirmDeleteReview = async () => {
    if (!reviewToDelete) return;
    setDeletingReview(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error, status } = await safeFetchJson<any>(`/api/admin/reviews/${reviewToDelete.id}`, {
        method: 'DELETE',
        headers
      });
      if (!ok && status !== 404) {
        throw new Error(error || data?.error || 'Failed to delete review');
      }
      await deleteReviewFromFirestoreAdmin(reviewToDelete.id);
      setReviewToDelete(null);
      await fetchAdminData();
    } catch (err: any) {
      console.error(err);
      setActionError(err.message || 'Failed to delete review');
    } finally {
      setDeletingReview(false);
    }
  };

  // Customer management handlers
  const handleSaveCustomerEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editCustomerTarget) return;
    setSavingCustomer(true);
    setActionError(null);
    try {
      const payload = {
        name: editCustomerName.trim(),
        phone: editCustomerPhone.trim(),
        address: editCustomerAddress.trim(),
        suburb: editCustomerSuburb.trim(),
        state: editCustomerState.trim() || 'VIC',
        postcode: editCustomerPostcode.trim(),
        notes: editCustomerNotes.trim()
      };
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/admin/customers/${encodeURIComponent(editCustomerTarget.email)}`,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify(payload)
        }
      );
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to update customer');
      }
      await updateCustomerInFirestoreAdmin({
        email: editCustomerTarget.email,
        uid: editCustomerTarget.uid ?? null,
        ...payload
      });
      setEditCustomerTarget(null);
      setActionSuccess(`Saved permanent customer record for ${editCustomerTarget.email}.`);
      setTimeout(() => setActionSuccess(null), 4000);
      await fetchAdminData();
    } catch (err: any) {
      setActionError(err.message || 'Failed to update customer');
    } finally {
      setSavingCustomer(false);
    }
  };

  const handleCreateCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    const emailClean = newCustomerEmail.trim().toLowerCase();
    if (!emailClean || !emailClean.includes('@') || !newCustomerName.trim()) {
      setActionError('Valid customer email and full name are required.');
      return;
    }
    setAddingCustomer(true);
    setActionError(null);
    try {
      const payload = {
        email: emailClean,
        name: newCustomerName.trim(),
        phone: newCustomerPhone.trim(),
        address: newCustomerAddress.trim(),
        suburb: newCustomerSuburb.trim(),
        state: newCustomerState.trim() || 'VIC',
        postcode: newCustomerPostcode.trim(),
        notes: newCustomerNotes.trim()
      };
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/customers', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to create customer record');
      }
      await updateCustomerInFirestoreAdmin(payload);
      setAddCustomerOpen(false);
      setNewCustomerEmail('');
      setNewCustomerName('');
      setNewCustomerPhone('');
      setNewCustomerAddress('');
      setNewCustomerSuburb('');
      setNewCustomerState('VIC');
      setNewCustomerPostcode('');
      setNewCustomerNotes('');
      setActionSuccess(`Created persistent customer record for ${emailClean}.`);
      setTimeout(() => setActionSuccess(null), 4000);
      await fetchAdminData();
    } catch (err: any) {
      setActionError(err?.message || 'Failed to create customer record');
    } finally {
      setAddingCustomer(false);
    }
  };

  const handleConfirmDeleteCustomer = async () => {
    if (!deleteCustomerTarget) return;
    setDeletingCustomer(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const [{ ok, data, error }, fsRemoved] = await Promise.all([
        safeFetchJson<any>(
          `/api/admin/customers/${encodeURIComponent(deleteCustomerTarget.email)}/records`,
          {
            method: 'DELETE',
            headers
          }
        ),
        deleteCustomerInFirestoreAdmin(deleteCustomerTarget.email)
      ]);
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to remove customer records');
      }
      const removedEmail = deleteCustomerTarget.email;
      setDeleteCustomerTarget(null);
      setSelectedCustomerDetail(null);
      setActionSuccess(
        `Removed ${(data.removedCount || 0) + fsRemoved} record(s) across database and cloud storage for ${removedEmail}.`
      );
      setTimeout(() => setActionSuccess(null), 4000);
      await fetchAdminData();
    } catch (err: any) {
      setActionError(err.message || 'Failed to remove customer records');
    } finally {
      setDeletingCustomer(false);
    }
  };

  const handleRunPrebuiltMonitor = async () => {
    setRunningPrebuiltMonitor(true);
    setActionError(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<any>('/api/admin/prebuilts/monitor', {
        method: 'POST',
        headers
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to run prebuilt monitor');
      }
      setActionSuccess(
        `Prebuilts monitor completed (${data.snapshot?.totalModels || 13} models checked, ${data.snapshot?.alertCount || 0} alerts).`
      );
      setTimeout(() => setActionSuccess(null), 4000);
      await fetchAdminData();
    } catch (err: any) {
      setActionError(err?.message || 'Prebuilts monitor failed');
    } finally {
      setRunningPrebuiltMonitor(false);
    }
  };

  const handleConnectGmail = async (forceConsent = false) => {
    setGmailConnecting(true);
    setGmailFeedback(null);
    try {
      const res = await gmailSignIn(forceConsent);
      if (!res) {
        setGmailFeedback({ type: 'err', message: 'Gmail authorization popup was closed before completing.' });
        return;
      }
      setGmailToken(res.accessToken);
      setGmailAccount(res.email);
      setGmailFeedback({ type: 'ok', message: `Connected Gmail inbox (${res.email}) with send & read scopes.` });
    } catch (err: any) {
      setGmailFeedback({ type: 'err', message: err?.message || 'Failed to authorize Gmail access.' });
    } finally {
      setGmailConnecting(false);
    }
  };

  const handleRefreshGmailInbox = async (tokenOverride?: string) => {
    const token = tokenOverride || gmailToken;
    if (!token) {
      setGmailFeedback({ type: 'err', message: 'Connect Gmail OAuth first to read inbox messages.' });
      return;
    }
    setLoadingInbox(true);
    setGmailFeedback(null);
    try {
      const res = await listRecentGmailMessages(token, 12, inboxQuery);
      if (!res.success) {
        throw new Error(res.error || 'Failed to load Gmail inbox');
      }
      setGmailInbox(res.messages || []);
    } catch (err: any) {
      setGmailFeedback({ type: 'err', message: err?.message || 'Could not load Gmail inbox.' });
    } finally {
      setLoadingInbox(false);
    }
  };

  const openEmailComposerForCustomer = (opts: {
    to: string;
    recipientName?: string;
    relatedReference?: string;
    subject?: string;
    body?: string;
  }) => {
    setGmailCompose({
      to: opts.to,
      recipientName: opts.recipientName || '',
      relatedReference: opts.relatedReference || '',
      subject: opts.subject || (opts.relatedReference ? `QTR Update: ${opts.relatedReference}` : 'Qwick Tech Repairs Update'),
      body:
        opts.body ||
        `Hi ${opts.recipientName || 'there'},\n\nFollowing up on your QTR request${
          opts.relatedReference ? ` (${opts.relatedReference})` : ''
        }.\n\nKind regards,\nQwick Tech Repairs\nMelbourne, VIC\n0493 711 832`,
      action: 'send'
    });
    setActiveTab('gmail');
  };

  const executeConfirmedGmailSend = async () => {
    setSendingGmail(true);
    setGmailFeedback(null);
    const activeToken = gmailToken || getGmailAccessToken();
    const useSmtpBackupDirectly =
      preferredSendChannel === 'smtp_backup' || (!activeToken && smtpStatus.configured);

    if (useSmtpBackupDirectly) {
      try {
        const headers = await getAdminAuthHeaders(true);
        const res = await safeFetchJson<any>('/api/admin/gmail-smtp/send', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            to: gmailCompose.to,
            recipientName: gmailCompose.recipientName || undefined,
            relatedReference: gmailCompose.relatedReference || undefined,
            subject: gmailCompose.subject,
            bodyText: gmailCompose.body,
            action: gmailCompose.action
          })
        });
        await fetchAdminData();
        setSendingGmail(false);
        setShowGmailConfirmModal(false);
        if (res.ok && res.data?.success) {
          setGmailFeedback({
            type: 'ok',
            message: `Email sent via Gmail SMTP Backup to ${gmailCompose.to} (Message ID: ${res.data.messageId}).`
          });
        } else {
          setGmailFeedback({
            type: 'err',
            message: res.error || res.data?.error || 'Gmail SMTP Backup send failed.'
          });
        }
      } catch (err: any) {
        setSendingGmail(false);
        setShowGmailConfirmModal(false);
        setGmailFeedback({ type: 'err', message: err?.message || 'Gmail SMTP Backup send failed.' });
      }
      return;
    }

    const result = await sendGmailMessage({
      accessToken: activeToken || '',
      to: gmailCompose.to,
      subject: gmailCompose.subject,
      bodyText: gmailCompose.body,
      fromEmail: gmailAccount || ADMIN_EMAIL,
      replyTo: ADMIN_EMAIL
    });

    if (!result.success && smtpStatus.configured && preferredSendChannel === 'auto') {
      try {
        const headers = await getAdminAuthHeaders(true);
        const smtpRes = await safeFetchJson<any>('/api/admin/gmail-smtp/send', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            to: gmailCompose.to,
            recipientName: gmailCompose.recipientName || undefined,
            relatedReference: gmailCompose.relatedReference || undefined,
            subject: gmailCompose.subject,
            bodyText: gmailCompose.body,
            action: gmailCompose.action
          })
        });
        await fetchAdminData();
        setSendingGmail(false);
        setShowGmailConfirmModal(false);
        if (smtpRes.ok && smtpRes.data?.success) {
          setGmailFeedback({
            type: 'ok',
            message: `OAuth token unavailable — email delivered automatically via Gmail SMTP Backup to ${gmailCompose.to} (${smtpRes.data.messageId}).`
          });
          return;
        }
      } catch {}
    }

    try {
      const headers = await getAdminAuthHeaders(true);
      await fetch('/api/admin/gmail-logs', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action: gmailCompose.action,
          deliveryMethod: 'gmail_oauth',
          recipientEmail: gmailCompose.to,
          recipientName: gmailCompose.recipientName || undefined,
          relatedReference: gmailCompose.relatedReference || undefined,
          subject: gmailCompose.subject,
          status: result.success ? 'sent' : 'failed',
          errorMessage: result.error || undefined,
          gmailMessageId: result.messageId || undefined
        })
      });
      await fetchAdminData();
    } catch {}

    setSendingGmail(false);
    setShowGmailConfirmModal(false);

    if (result.success) {
      setGmailFeedback({
        type: 'ok',
        message: `Email sent via Gmail OAuth to ${gmailCompose.to} (Message ID: ${result.messageId}).`
      });
    } else {
      setGmailFeedback({
        type: 'err',
        message: result.error || 'Gmail send failed and has been logged for retry.'
      });
    }
  };

  // Save status and technician notes
  const saveStatusUpdate = async () => {
    if (!selectedRequest && !selectedOrder) return;
    setUpdatingStatus(true);
    setActionError(null);
    try {
      let endpoint = '';
      let method: 'POST' | 'PUT' = 'POST';
      if (selectedOrder) {
        endpoint = `/api/admin/orders/${selectedOrder.id}/status`;
      } else if (selectedRequest.repairCategory) {
        endpoint = `/api/admin/repairs/${selectedRequest.id}/status`;
        method = 'PUT';
      } else {
        endpoint = `/api/admin/upgrades/${selectedRequest.id}/status`;
      }

      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error, status } = await safeFetchJson<any>(endpoint, {
        method,
        headers,
        body: JSON.stringify({
          status: newStatus,
          technicianNotes: newNotes
        })
      });

      if (ok && data?.success) {
        if (selectedOrder) {
          await updateOrderInFirestoreAdmin(selectedOrder, {
            ...(data.order || {}),
            status: newStatus,
            technicianNotes: newNotes
          });
        } else if (selectedRequest?.repairCategory) {
          await updateRepairInFirestoreAdmin(selectedRequest, {
            ...(data.repair || {}),
            status: newStatus,
            technicianNotes: newNotes
          });
        } else if (selectedRequest) {
          await updateUpgradeInFirestoreAdmin(selectedRequest, {
            ...(data.upgrade || {}),
            status: newStatus,
            technicianNotes: newNotes
          });
        }
        setSelectedRequest(null);
        setSelectedOrder(null);
        await fetchAdminData();
      } else if (status === 404 && selectedRequest && !selectedRequest.repairCategory) {
        await updateUpgradeInFirestoreAdmin(selectedRequest, {
          status: newStatus,
          technicianNotes: newNotes
        });
        setSelectedRequest(null);
        await fetchAdminData();
      } else {
        setActionError(error || data?.error || 'Failed to update status');
      }
    } catch (err: any) {
      console.error(err);
      setActionError(err.message || 'Failed to update status');
    } finally {
      setUpdatingStatus(false);
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="qtr-wrap py-16">
        <div className="mx-auto max-w-md rounded-md border border-slate-200 bg-white p-8 shadow-sm space-y-6 text-center">
          <div className="w-12 h-12 bg-navy text-white rounded-md flex items-center justify-center mx-auto">
            <Lock className="w-6 h-6 text-sky-400" />
          </div>

          <div>
            <h1 className="font-heading text-2xl font-extrabold text-navy">
              QTR Staff Portal
            </h1>
            <p className="text-xs text-slate-500 mt-1.5 leading-relaxed">
              Private workshop dashboard. Sign in with the authorised QTR administrator Google account to manage orders, customers, parts procurement, and the Centre Com catalogue.
            </p>
          </div>

          {authError && (
            <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-md flex items-start gap-2 text-left">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          {!authReady || loading ? (
            <div className="py-4 flex items-center justify-center gap-2 text-xs font-semibold text-slate-500">
              <Loader2 className="w-4 h-4 animate-spin text-brand-blue" />
              <span>Verifying administrator session...</span>
            </div>
          ) : (
            <div className="space-y-3">
              <GoogleSignInButton
                onClick={handleGoogleSignIn}
                loading={signingIn}
                label="Sign in with Google (Admin Only)"
              />
              <p className="text-[11px] text-slate-400">
                Access is strictly restricted on the server via verified Firebase Google ID tokens. Unauthorised Google accounts are automatically blocked.
              </p>
            </div>
          )}

          <div className="text-[11px] text-slate-400 pt-2 border-t border-slate-100">
            QTR Workshop Management · Melbourne, VIC
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="qtr-wrap py-8 space-y-8">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-heading text-2xl font-extrabold text-navy">
              QTR Workshop Control Panel
            </h1>
            <span className="text-xs bg-emerald-100 text-emerald-800 px-2.5 py-0.5 rounded font-bold inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{adminEmail || 'Authenticated Admin'}</span>
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Melbourne, VIC · 0493 711 832
          </p>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => fetchAdminData()}
            className="inline-flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs px-3 py-2 rounded-lg font-semibold transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            onClick={handleSignOut}
            className="inline-flex items-center gap-1 text-xs text-rose-600 hover:text-rose-800 font-semibold px-2.5 py-1.5 rounded-lg hover:bg-rose-50 transition-colors"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {/* Inline Feedback Banners */}
      {actionError && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-semibold flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button type="button" onClick={() => setActionError(null)} className="text-rose-500 hover:text-rose-800">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {actionSuccess && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
          <button type="button" onClick={() => setActionSuccess(null)} className="text-emerald-600 hover:text-emerald-900">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Overview Order Pipeline & Workshop KPIs (Clickable Navigation) */}
      {metrics && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
            <button
              type="button"
              onClick={() => { setActiveTab('orders'); setOrderStageFilter('all'); }}
              className="text-left bg-white p-3.5 rounded-xl border border-amber-500/30 shadow-xs ring-1 ring-amber-500/20 hover:border-amber-500 transition-colors"
            >
              <div className="text-[10px] font-bold text-amber-600 uppercase">Active Orders</div>
              <div className="text-2xl font-black text-slate-900 mt-1">{metrics.activeOrders ?? 0}</div>
            </button>
            <button
              type="button"
              onClick={() => { setActiveTab('orders'); setOrderStageFilter('Waiting for parts'); }}
              className="text-left bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs hover:border-amber-400 transition-colors"
            >
              <div className="text-[10px] font-bold text-slate-400 uppercase">Waiting Parts</div>
              <div className="text-2xl font-black text-slate-900 mt-1">{metrics.waitingForParts ?? 0}</div>
            </button>
            <button
              type="button"
              onClick={() => { setActiveTab('orders'); setOrderStageFilter('Parts ordered'); }}
              className="text-left bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs hover:border-amber-400 transition-colors"
            >
              <div className="text-[10px] font-bold text-slate-400 uppercase">Parts Ordered</div>
              <div className="text-2xl font-black text-slate-900 mt-1">{metrics.partsOrdered ?? 0}</div>
            </button>
            <button
              type="button"
              onClick={() => { setActiveTab('orders'); setOrderStageFilter('All parts received'); }}
              className="text-left bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs hover:border-emerald-400 transition-colors"
            >
              <div className="text-[10px] font-bold text-slate-400 uppercase">Parts Received</div>
              <div className="text-2xl font-black text-emerald-700 mt-1">{metrics.partsReceived ?? 0}</div>
            </button>
            <button
              type="button"
              onClick={() => { setActiveTab('orders'); setOrderStageFilter('PC being built'); }}
              className="text-left bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs hover:border-sky-400 transition-colors"
            >
              <div className="text-[10px] font-bold text-slate-400 uppercase">Assembling</div>
              <div className="text-2xl font-black text-sky-700 mt-1">{metrics.assembling ?? 0}</div>
            </button>
            <button
              type="button"
              onClick={() => { setActiveTab('orders'); setOrderStageFilter('System testing and setup'); }}
              className="text-left bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs hover:border-indigo-400 transition-colors"
            >
              <div className="text-[10px] font-bold text-slate-400 uppercase">Testing / QC</div>
              <div className="text-2xl font-black text-indigo-700 mt-1">{metrics.testing ?? 0}</div>
            </button>
            <button
              type="button"
              onClick={() => { setActiveTab('orders'); setOrderStageFilter('Ready for pickup or delivery'); }}
              className="text-left bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs hover:border-amber-400 transition-colors"
            >
              <div className="text-[10px] font-bold text-slate-400 uppercase">Ready Dispatch</div>
              <div className="text-2xl font-black text-amber-600 mt-1">{metrics.readyForDispatch ?? 0}</div>
            </button>
            <button
              type="button"
              onClick={() => { setActiveTab('orders'); setOrderStageFilter('Completed or collected'); }}
              className="text-left bg-white p-3.5 rounded-xl border border-slate-200 shadow-xs hover:border-emerald-400 transition-colors"
            >
              <div className="text-[10px] font-bold text-slate-400 uppercase">Completed</div>
              <div className="text-2xl font-black text-emerald-800 mt-1">{metrics.completedOrders ?? 0}</div>
            </button>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <button
              type="button"
              onClick={() => setActiveTab('customers')}
              className="bg-slate-50 hover:bg-slate-100 px-4 py-2.5 rounded-xl border border-slate-200 flex items-center justify-between transition-colors"
            >
              <span className="text-[11px] font-semibold text-slate-500 uppercase">Customers</span>
              <span className="text-base font-black text-slate-900">{customers.length}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('repairs')}
              className="bg-slate-50 hover:bg-slate-100 px-4 py-2.5 rounded-xl border border-slate-200 flex items-center justify-between transition-colors"
            >
              <span className="text-[11px] font-semibold text-slate-500 uppercase">Repairs</span>
              <span className="text-base font-black text-slate-900">{metrics.totalRepairs}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('upgrades')}
              className="bg-slate-50 hover:bg-slate-100 px-4 py-2.5 rounded-xl border border-slate-200 flex items-center justify-between transition-colors"
            >
              <span className="text-[11px] font-semibold text-slate-500 uppercase">Upgrades</span>
              <span className="text-base font-black text-slate-900">{metrics.totalUpgrades}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('pcQuotes')}
              className="bg-slate-50 hover:bg-slate-100 px-4 py-2.5 rounded-xl border border-slate-200 flex items-center justify-between transition-colors"
            >
              <span className="text-[11px] font-semibold text-slate-500 uppercase">Quotes</span>
              <span className="text-base font-black text-slate-900">{metrics.totalCustomPc}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('reviews')}
              className="bg-slate-50 hover:bg-slate-100 px-4 py-2.5 rounded-xl border border-slate-200 flex items-center justify-between transition-colors"
            >
              <span className="text-[11px] font-semibold text-slate-500 uppercase">Pending Reviews</span>
              <span className="text-base font-black text-amber-600">{metrics.pendingReviewsCount}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('messages')}
              className="bg-slate-50 hover:bg-slate-100 px-4 py-2.5 rounded-xl border border-slate-200 flex items-center justify-between transition-colors"
            >
              <span className="text-[11px] font-semibold text-slate-500 uppercase">Messages</span>
              <span className="text-base font-black text-slate-900">{metrics.totalMessages}</span>
            </button>
          </div>
        </div>
      )}

      {/* Tab Selectors */}
      <div className="flex border-b border-slate-200 gap-1 overflow-x-auto pb-1">
        <button
          onClick={() => setActiveTab('overview')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'overview'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Activity className="w-3.5 h-3.5" />
          <span>Overview</span>
        </button>
        <button
          onClick={() => setActiveTab('orders')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'orders'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <ShoppingCart className="w-3.5 h-3.5" />
          <span>PC Orders ({adminData?.pcOrders?.length || 0})</span>
        </button>
        <button
          onClick={() => setActiveTab('customers')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'customers'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Users className="w-3.5 h-3.5" />
          <span>Customers ({customers.length})</span>
        </button>
        <button
          onClick={() => setActiveTab('procurement')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'procurement'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Boxes className="w-3.5 h-3.5" />
          <span>Parts Procurement</span>
        </button>
        <button
          onClick={() => setActiveTab('packages')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'packages'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Wrench className="w-3.5 h-3.5" />
          <span>Assembly Packages &amp; Notifications</span>
        </button>
        <button
          onClick={() => setActiveTab('priceMatches')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'priceMatches'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Tag className="w-3.5 h-3.5" />
          <span>
            Price Matches ({adminData?.cheaperPriceRequests?.length || 0})
            {(adminData?.cheaperPriceRequests || []).filter((r: any) => r.status === 'pending').length > 0 && (
              <span className="ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] bg-amber-500 text-slate-950 font-black">
                {(adminData?.cheaperPriceRequests || []).filter((r: any) => r.status === 'pending').length}
              </span>
            )}
          </span>
        </button>
        <button
          onClick={() => setActiveTab('customerMotherboards')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'customerMotherboards'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Boxes className="w-3.5 h-3.5" />
          <span>
            Customer Motherboards ({(adminData?.customerSuppliedMotherboards || []).length})
            {(adminData?.customerSuppliedMotherboards || []).filter((m: any) => m.adminStatus === 'pending').length > 0 && (
              <span className="ml-1.5 px-1.5 py-0.5 rounded-full text-[10px] bg-amber-500 text-slate-950 font-black">
                {(adminData?.customerSuppliedMotherboards || []).filter((m: any) => m.adminStatus === 'pending').length}
              </span>
            )}
          </span>
        </button>
        <button
          onClick={() => setActiveTab('shipping')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'shipping'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Truck className="w-3.5 h-3.5" />
          <span>Delivery Rates &amp; Shipping</span>
        </button>
        <button
          onClick={() => setActiveTab('reviews')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'reviews'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Reviews Moderation ({adminData?.reviews?.length || 0})
        </button>
        <button
          onClick={() => setActiveTab('repairs')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'repairs'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Repair Requests ({adminData?.repairRequests?.length || 0})
        </button>
        <button
          onClick={() => setActiveTab('upgrades')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'upgrades'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Upgrade Requests ({adminData?.upgradeRequests?.length || 0})
        </button>
        <button
          onClick={() => setActiveTab('pcQuotes')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'pcQuotes'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Custom PC / Prebuilt Quotes ({adminData?.customPcQuotes?.length || 0})
        </button>
        <button
          onClick={() => setActiveTab('messages')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap ${
            activeTab === 'messages'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          Contact Messages ({adminData?.contactMessages?.length || 0})
        </button>
        <button
          onClick={() => setActiveTab('catalog')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'catalog'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Tag className="w-3.5 h-3.5 text-amber-500" />
          <span>Centre Com Price Manager</span>
        </button>
        <button
          onClick={() => setActiveTab('geminiAutomation')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'geminiAutomation'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-500" />
          <span>Gemini AI Settings</span>
        </button>
        <button
          onClick={() => setActiveTab('prebuilts')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'prebuilts'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Cpu className="w-3.5 h-3.5 text-sky-600" />
          <span>Prebuilt Review ({adminPrebuilts.length || 13})</span>
        </button>
        <button
          onClick={() => setActiveTab('gmail')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'gmail'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Mail className="w-3.5 h-3.5 text-emerald-600" />
          <span>Gmail &amp; Email Logs ({gmailLogs.length})</span>
        </button>
        <button
          onClick={() => setActiveTab('calls')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'calls'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <PhoneCall className="w-3.5 h-3.5 text-amber-600" />
          <span>Calls</span>
        </button>
        <button
          onClick={() => setActiveTab('sms')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'sms'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5 text-sky-600" />
          <span>SMS Notifications</span>
        </button>
        <button
          onClick={() => setActiveTab('appointments')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'appointments'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Calendar className="w-3.5 h-3.5 text-indigo-600" />
          <span>Appointments</span>
        </button>
        <button
          onClick={() => setActiveTab('integrations')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'integrations'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <Activity className="w-3.5 h-3.5 text-emerald-600" />
          <span>Integrations</span>
        </button>
        <button
          onClick={() => setActiveTab('securityLogs')}
          className={`px-4 py-2.5 text-xs font-bold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
            activeTab === 'securityLogs'
              ? 'border-amber-500 text-amber-600'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5 text-rose-600" />
          <span>Security Logs</span>
        </button>
      </div>

      {/* Tab Contents */}

      {/* OVERVIEW DASHBOARD */}
      {activeTab === 'overview' && (() => {
        const orders: any[] = adminData?.pcOrders || [];
        const savedBuilds: any[] = adminData?.customerSavedBuilds || [];
        const repairs: any[] = adminData?.repairRequests || [];
        const securityLogs: any[] = adminData?.securityLogs || [];
        const priceMatches: any[] = adminData?.cheaperPriceRequests || [];
        const pendingPriceMatches = priceMatches.filter((r) => r.status === 'pending');
        const flaggedPrebuilts = adminPrebuilts.filter(
          (p) => p.pricingStatus === 'Needs manual review' || p.pricingStatus === 'Unavailable'
        );

        const tierCounts = {
          minimum: orders.filter((o) => String(o.buildService?.id || o.buildService?.name || '').toLowerCase().includes('min')).length,
          medium: orders.filter((o) => String(o.buildService?.id || o.buildService?.name || '').toLowerCase().includes('med')).length,
          fullCustom: orders.filter(
            (o) =>
              String(o.buildService?.id || o.buildService?.name || '').toLowerCase().includes('full') &&
              Number(o.buildService?.price ?? 0) > 0
          ).length,
          prebuiltIncluded: orders.filter(
            (o) =>
              Number(o.buildService?.price ?? -1) === 0 ||
              String(o.buildService?.name || '').toLowerCase().includes('included')
          ).length
        };

        const emailStats = {
          sent: repairs.filter((r) => r.confirmationEmail?.status === 'sent').length,
          pending: repairs.filter((r) => !r.confirmationEmail || r.confirmationEmail.status === 'pending_dispatch').length,
          failed: repairs.filter((r) => r.confirmationEmail?.status === 'failed').length
        };

        const errorAndDeniedLogs = securityLogs.filter(
          (l) => l.outcome === 'error' || l.outcome === 'denied'
        );
        const recentSecurityLogs = [...securityLogs]
          .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
          .slice(0, 6);

        return (
          <div className="space-y-5">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Assembly Tier Breakdown */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-black text-slate-900">Assembly Tier Selections</h2>
                    <p className="text-xs text-slate-500">Breakdown across {orders.length} PC orders</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('orders')}
                    className="text-xs font-bold text-brand-blue hover:underline"
                  >
                    View Orders
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                    <div className="text-[11px] font-semibold text-slate-500">Minimum (A$100)</div>
                    <div className="mt-1 text-xl font-black text-slate-900">{tierCounts.minimum}</div>
                  </div>
                  <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                    <div className="text-[11px] font-semibold text-slate-500">Medium (A$150)</div>
                    <div className="mt-1 text-xl font-black text-slate-900">{tierCounts.medium}</div>
                  </div>
                  <div className="rounded-xl border border-slate-100 bg-slate-50 p-3">
                    <div className="text-[11px] font-semibold text-slate-500">Full Custom (A$250)</div>
                    <div className="mt-1 text-xl font-black text-slate-900">{tierCounts.fullCustom}</div>
                  </div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                    <div className="text-[11px] font-semibold text-emerald-800">Prebuilt Included (A$0 extra)</div>
                    <div className="mt-1 text-xl font-black text-emerald-900">{tierCounts.prebuiltIncluded}</div>
                  </div>
                </div>
              </div>

              {/* Email Failures, SMS Status & Dispatch Health */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-black text-slate-900">Email &amp; Notification Health</h2>
                    <p className="text-xs text-slate-500">Gmail audit logs: {gmailLogs.length} · SMS optional</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('gmail')}
                    className="text-xs font-bold text-brand-blue hover:underline"
                  >
                    Open Gmail Logs
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2.5 text-xs">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3">
                    <div className="text-[11px] font-semibold text-emerald-800">Emails Sent</div>
                    <div className="mt-1 text-xl font-black text-emerald-900">{emailStats.sent}</div>
                  </div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3">
                    <div className="text-[11px] font-semibold text-amber-800">Pending Dispatch</div>
                    <div className="mt-1 text-xl font-black text-amber-900">{emailStats.pending}</div>
                  </div>
                  <div className={`rounded-xl border p-3 ${emailStats.failed > 0 ? 'border-rose-200 bg-rose-50' : 'border-slate-100 bg-slate-50'}`}>
                    <div className={`text-[11px] font-semibold ${emailStats.failed > 0 ? 'text-rose-800' : 'text-slate-500'}`}>
                      Email Failures
                    </div>
                    <div className={`mt-1 text-xl font-black ${emailStats.failed > 0 ? 'text-rose-900' : 'text-slate-900'}`}>
                      {emailStats.failed}
                    </div>
                  </div>
                </div>
                <div className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-600">
                  <span>SMS Gateway Status: <strong className="text-slate-800">SMS not configured</strong> (email works independently)</span>
                  <button
                    type="button"
                    onClick={() => setActiveTab('sms')}
                    className="font-semibold text-brand-blue hover:underline"
                  >
                    SMS Tab
                  </button>
                </div>
              </div>

              {/* Flagged Price Alerts & Prebuilt Monitor */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-black text-slate-900">Flagged Price Alerts</h2>
                    <p className="text-xs text-slate-500">
                      Price match queue &amp; daily Centre Com prebuilt monitor
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('prebuilts')}
                    className="text-xs font-bold text-brand-blue hover:underline"
                  >
                    Prebuilt Monitor
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2.5 text-xs">
                  <button
                    type="button"
                    onClick={() => setActiveTab('priceMatches')}
                    className="text-left rounded-xl border border-slate-200 bg-slate-50 p-3 hover:border-amber-400 transition-colors"
                  >
                    <div className="text-[11px] font-semibold text-slate-500">Pending Price Matches</div>
                    <div className="mt-1 text-xl font-black text-amber-700">{pendingPriceMatches.length}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab('prebuilts')}
                    className="text-left rounded-xl border border-slate-200 bg-slate-50 p-3 hover:border-amber-400 transition-colors"
                  >
                    <div className="text-[11px] font-semibold text-slate-500">Prebuilt Systems Flagged</div>
                    <div className="mt-1 text-xl font-black text-rose-700">{flaggedPrebuilts.length}</div>
                  </button>
                </div>
                <div className="text-xs text-slate-600 rounded-xl border border-slate-100 bg-slate-50 px-3 py-2">
                  {prebuiltSummary?.lastCheckedAt
                    ? `Latest 24h check: ${new Date(prebuiltSummary.lastCheckedAt).toLocaleString('en-AU')} (${prebuiltSummary.alertsCount ?? 0} alerts)`
                    : 'Run daily Centre Com price verification from Centre Com Price Manager or Prebuilt Monitor.'}
                </div>
              </div>

              {/* Customer Saved Builds Summary */}
              <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-black text-slate-900">Customer Saved Builds</h2>
                    <p className="text-xs text-slate-500">
                      {savedBuilds.length} saved configuration{savedBuilds.length === 1 ? '' : 's'} synced to customer accounts
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('customers')}
                    className="text-xs font-bold text-brand-blue hover:underline"
                  >
                    Customers ({customers.length})
                  </button>
                </div>
                {savedBuilds.length === 0 ? (
                  <p className="text-xs text-slate-500 rounded-xl border border-dashed border-slate-200 bg-slate-50 p-4">
                    No Google-synced customer saved builds recorded yet.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-100">
                    {savedBuilds.slice(0, 4).map((b: any) => (
                      <div key={b.id} className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-bold text-slate-900 truncate">{b.name}</div>
                          <div className="text-[11px] text-slate-500 truncate">{b.email} · {b.platform || 'Custom'}</div>
                        </div>
                        <div className="font-mono font-bold text-slate-900 shrink-0">
                          {formatAud(Number(b.totalAud || 0))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Recent Error & Security Logs */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-black text-slate-900">Recent Security &amp; Error Logs</h2>
                  <p className="text-xs text-slate-500">
                    {errorAndDeniedLogs.length} denied/error event{errorAndDeniedLogs.length === 1 ? '' : 's'} out of {securityLogs.length} logged events
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setActiveTab('securityLogs')}
                  className="text-xs font-bold text-brand-blue hover:underline"
                >
                  Open Security Logs
                </button>
              </div>
              {recentSecurityLogs.length === 0 ? (
                <p className="text-xs text-slate-500">No security audit entries recorded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs text-slate-600">
                    <thead className="bg-slate-50 text-slate-600 uppercase font-bold text-[10px] border-b border-slate-200">
                      <tr>
                        <th className="p-2.5">Time</th>
                        <th className="p-2.5">Actor</th>
                        <th className="p-2.5">Action</th>
                        <th className="p-2.5">Outcome</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {recentSecurityLogs.map((log: any) => (
                        <tr key={log.id}>
                          <td className="p-2.5 whitespace-nowrap text-[11px] text-slate-500">
                            {new Date(log.timestamp).toLocaleString('en-AU')}
                          </td>
                          <td className="p-2.5 font-medium text-slate-800">{log.actorEmail || 'anonymous'}</td>
                          <td className="p-2.5">{log.action}</td>
                          <td className="p-2.5">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                                log.outcome === 'allowed'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : log.outcome === 'denied'
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {log.outcome}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* 0. PC ORDERS */}
      {activeTab === 'orders' && (
        <div className="space-y-4">
          <div className="bg-white p-4 rounded-2xl border border-slate-200 space-y-3">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Order status filter categories">
              {ADMIN_ORDER_CATEGORY_FILTERS.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setOrderCategoryFilter(cat);
                    setOrderStageFilter('all');
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                    orderCategoryFilter === cat
                      ? 'bg-slate-900 text-amber-400'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <input
                type="text"
                value={orderSearch}
                onChange={(e) => setOrderSearch(e.target.value)}
                placeholder="Search ref #, customer name, email, PC model, or supplier ref..."
                className="flex-1 rounded-xl border border-slate-200 px-3.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <div className="flex flex-wrap gap-2">
                <select
                  value={orderStageFilter}
                  onChange={(e) => setOrderStageFilter(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                >
                  <option value="all">Stage: All</option>
                  {ORDER_STAGES.map((st) => (
                    <option key={st} value={st}>{st}</option>
                  ))}
                  <option value="Cancelled">Cancelled</option>
                </select>
                <select
                  value={orderPartStatusFilter}
                  onChange={(e) => setOrderPartStatusFilter(e.target.value)}
                  className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700"
                >
                  <option value="all">Parts Filter: All</option>
                  {PART_ITEM_STATUSES.map((ps) => (
                    <option key={ps} value={ps}>Has part: {ps}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          {(() => {
            const orders = (adminData?.pcOrders || []).filter((ord: any) => {
              if (!matchesOrderCategoryFilter(ord.status, orderCategoryFilter)) return false;
              if (orderStageFilter !== 'all' && ord.status !== orderStageFilter) return false;
              if (orderPartStatusFilter !== 'all') {
                const hasPartStatus = (ord.partsList || []).some((p: any) => p.status === orderPartStatusFilter);
                if (!hasPartStatus) return false;
              }
              if (orderSearch.trim()) {
                const q = orderSearch.toLowerCase();
                const hay = `${ord.referenceNumber} ${ord.customerName} ${ord.email} ${ord.pcName} ${(ord.partsList || []).map((p: any) => `${p.supplier || ''} ${p.supplierOrderNumber || ''}`).join(' ')}`.toLowerCase();
                if (!hay.includes(q)) return false;
              }
              return true;
            });

            if (orders.length === 0) {
              return (
                <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
                  <ShoppingCart className="w-10 h-10 text-slate-300 mx-auto" />
                  <div className="font-bold text-slate-700">No Matching PC Orders</div>
                  <p className="text-xs text-slate-400 max-w-sm mx-auto">
                    Try adjusting the stage/parts filter or search query.
                  </p>
                </div>
              );
            }

            return (
              <div className="overflow-x-auto bg-white rounded-2xl border border-slate-200 shadow-xs">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                    <tr>
                      <th className="p-3.5">Order Ref #</th>
                      <th className="p-3.5">Customer &amp; Shipping</th>
                      <th className="p-3.5">Custom PC</th>
                      <th className="p-3.5">Parts Ready</th>
                      <th className="p-3.5">Assembly Package</th>
                      <th className="p-3.5">Total (AUD)</th>
                      <th className="p-3.5">Stage</th>
                      <th className="p-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {orders.map((ord: any) => {
                      const readiness = computePartsReadiness(ord.partsList || []);
                      return (
                        <tr key={ord.id} className="hover:bg-slate-50/80">
                          <td className="p-3.5 font-mono font-bold text-amber-500">
                            {ord.referenceNumber}
                            <div className="text-[10px] text-slate-400 font-normal">
                              {new Date(ord.createdAt).toLocaleDateString()}
                            </div>
                          </td>
                          <td className="p-3.5 font-semibold text-slate-900">
                            {ord.customerName}
                            <div className="text-[10px] text-slate-400 font-normal">
                              {ord.email} · {ord.phone}
                            </div>
                          </td>
                          <td className="p-3.5">
                            <div className="font-bold text-slate-800">{ord.pcName}</div>
                            <div className="text-[10px] text-slate-500">
                              Parts: {formatAud(Number(ord.pcBasePrice || 0))}
                            </div>
                          </td>
                          <td className="p-3.5">
                            <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              readiness.allPartsReady
                                ? 'bg-emerald-100 text-emerald-800'
                                : readiness.issueCount > 0
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-slate-100 text-slate-700'
                            }`}>
                              {readiness.receivedCount + readiness.customerSuppliedCount}/{readiness.totalParts} ready
                            </span>
                          </td>
                          <td className="p-3.5">
                            <span className="inline-block px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900">
                              {ord.buildService?.name || ord.buildService?.id} (+${Number(ord.buildService?.price || 0).toFixed(2)})
                            </span>
                          </td>
                          <td className="p-3.5">
                            <div className="font-black text-slate-900 text-sm">
                              ${Number(ord.finalTotal).toFixed(2)}
                            </div>
                            <span className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold uppercase ${
                              ord.paymentStatus === 'Paid'
                                ? 'bg-emerald-100 text-emerald-800'
                                : ord.paymentStatus === 'Refunded'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}>
                              {ord.paymentStatus || 'Pending'}
                            </span>
                          </td>
                          <td className="p-3.5">
                            <span className={`inline-block px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider ${
                              ord.status === 'Completed or collected'
                                ? 'bg-emerald-100 text-emerald-800'
                                : ord.status === 'Cancelled'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-amber-100 text-amber-900'
                            }`}>
                              {ord.status}
                            </span>
                          </td>
                          <td className="p-3.5 text-right whitespace-nowrap space-x-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setOperationsInitialTab('stage');
                                setOperationsOrderId(ord.id);
                              }}
                              className="bg-slate-900 hover:bg-black text-amber-400 border border-amber-500/40 font-bold text-[11px] px-3 py-1.5 rounded-lg shadow-xs"
                            >
                              Manage Order
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            );
          })()}
        </div>
      )}

      {/* 0.05 CUSTOMERS MANAGEMENT */}
      {activeTab === 'customers' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-5 rounded-2xl border border-slate-200">
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Users className="w-5 h-5 text-amber-500" />
                <span>Real Customer Profiles &amp; Activity</span>
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Unified genuine customer records synced with Firestore across accounts, orders, repairs, upgrades, quotes, and enquiries. Zero demo data.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={customerSearch}
                onChange={(e) => setCustomerSearch(e.target.value)}
                placeholder="Search name, email, phone, address..."
                className="w-full sm:w-64 rounded-xl border border-slate-200 px-3.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <button
                type="button"
                onClick={() => setAddCustomerOpen(true)}
                className="rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-bold text-xs px-3.5 py-2 whitespace-nowrap"
              >
                + Add Customer
              </button>
            </div>
          </div>

          {(() => {
            const q = customerSearch.trim().toLowerCase();
            const list = customers.filter(
              (c) =>
                !q ||
                (c.name || '').toLowerCase().includes(q) ||
                (c.email || '').toLowerCase().includes(q) ||
                (c.phone || '').toLowerCase().includes(q) ||
                (c.address || '').toLowerCase().includes(q) ||
                (c.suburb || '').toLowerCase().includes(q) ||
                (c.customerId || '').toLowerCase().includes(q)
            );
            if (list.length === 0) {
              return (
                <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-2">
                  <Users className="w-10 h-10 text-slate-300 mx-auto" />
                  <div className="font-bold text-slate-700">No Matching Customer Records</div>
                  <p className="text-xs text-slate-400">Genuine customer profiles appear automatically when submitted through the website or added manually.</p>
                </div>
              );
            }
            return (
              <div className="overflow-x-auto bg-white rounded-2xl border border-slate-200 shadow-xs">
                <table className="w-full text-left text-xs text-slate-600">
                  <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                    <tr>
                      <th className="p-3.5">Customer</th>
                      <th className="p-3.5">Contact &amp; Address</th>
                      <th className="p-3.5">Orders / Spent</th>
                      <th className="p-3.5">Workshop Tickets</th>
                      <th className="p-3.5">Last Activity</th>
                      <th className="p-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {list.map((cust) => (
                      <tr key={cust.email} className="hover:bg-slate-50/80">
                        <td className="p-3.5">
                          <div className="font-bold text-slate-900">{cust.name}</div>
                          {cust.customerId && (
                            <div className="font-mono text-[10px] text-slate-400">{cust.customerId}</div>
                          )}
                        </td>
                        <td className="p-3.5">
                          <div className="font-mono text-[11px] text-slate-800">{cust.email}</div>
                          <div className="text-[10px] text-slate-500">{cust.phone || 'No phone logged'}</div>
                          {(cust.address || cust.suburb) && (
                            <div className="text-[10px] text-slate-400 mt-0.5">
                              {[cust.address, cust.suburb, cust.state, cust.postcode].filter(Boolean).join(', ')}
                            </div>
                          )}
                        </td>
                        <td className="p-3.5">
                          <span className="font-bold text-slate-900">{cust.totalOrders}</span> order(s)
                          {cust.totalSpentAUD > 0 && (
                            <div className="text-[10px] font-mono text-emerald-700 font-bold">
                              {formatAud(cust.totalSpentAUD)}
                            </div>
                          )}
                        </td>
                        <td className="p-3.5 text-[11px]">
                          {cust.totalRepairs} repair · {cust.totalUpgrades} upgrade · {cust.totalQuotes} quote · {cust.totalMessages} msg
                        </td>
                        <td className="p-3.5 text-[11px] text-slate-500">
                          {cust.lastActivityAt ? new Date(cust.lastActivityAt).toLocaleDateString('en-AU') : '—'}
                        </td>
                        <td className="p-3.5 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedCustomerDetail(cust)}
                            className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px]"
                          >
                            History ({cust.references?.length || 0})
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditCustomerTarget(cust);
                              setEditCustomerName(cust.name || '');
                              setEditCustomerPhone(cust.phone || '');
                              setEditCustomerAddress(cust.address || '');
                              setEditCustomerSuburb(cust.suburb || '');
                              setEditCustomerState(cust.state || 'VIC');
                              setEditCustomerPostcode(cust.postcode || '');
                              setEditCustomerNotes(cust.notes || '');
                            }}
                            className="p-1.5 rounded-lg text-slate-600 hover:bg-slate-100"
                            title="Edit customer details"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteCustomerTarget(cust)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            title="Remove flagged/test customer records"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          })()}
        </div>
      )}

      {/* 0.1 PARTS PROCUREMENT QUEUE */}
      {activeTab === 'procurement' && (
        <AdminPartsProcurementTab
          onOpenOrderParts={(orderId) => {
            setOperationsInitialTab('parts');
            setOperationsOrderId(orderId);
          }}
        />
      )}

      {/* 0.2 ASSEMBLY PACKAGES & NOTIFICATIONS */}
      {activeTab === 'packages' && (
        <AdminAssemblyPackagesTab
          initialPackages={adminData?.assemblyPackages}
          initialNotificationSettings={adminData?.notificationSettings}
          onSaved={() => fetchAdminData()}
        />
      )}

      {/* 0.05 CHEAPER PRICE MATCH REQUESTS & CENTRE COM MANAGEMENT */}
      {activeTab === 'priceMatches' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-5 rounded-2xl border border-slate-200">
            <div>
              <div className="flex items-center gap-2">
                <Tag className="w-5 h-5 text-amber-500" />
                <h2 className="text-base font-bold text-slate-900">
                  Cheaper Price Requests (Centre Com Price Match Policy)
                </h2>
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                Primary component pricing source: <strong className="text-slate-800">https://www.centrecom.com.au/</strong>. Review competitor offers from authorized Australian retailers.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleRefreshCentreCom}
                disabled={refreshingCentreCom}
                className="bg-slate-900 hover:bg-black text-amber-400 border border-amber-500/40 text-xs font-bold px-3.5 py-2 rounded-xl transition-all flex items-center gap-1.5 shadow-xs whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingCentreCom ? 'animate-spin' : ''}`} />
                <span>Re-verify Centre Com Catalogue</span>
              </button>
            </div>
          </div>

          {centreComRefreshMessage && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-800 font-semibold flex items-center gap-2 animate-fade-in">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{centreComRefreshMessage}</span>
            </div>
          )}

          {(!adminData?.cheaperPriceRequests || adminData.cheaperPriceRequests.length === 0) ? (
            <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center space-y-3">
              <Tag className="w-10 h-10 text-slate-300 mx-auto" />
              <div className="font-bold text-slate-700">No Price Match Requests</div>
              <p className="text-xs text-slate-400 max-w-sm mx-auto">
                When customers submit competitor pricing through the "FOUND A CHEAPER PRICE?" checker, submissions appear here for review and quote adjustment.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto bg-white rounded-2xl border border-slate-200 shadow-xs">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                  <tr>
                    <th className="p-3.5">Request Ref #</th>
                    <th className="p-3.5">Customer</th>
                    <th className="p-3.5">Component &amp; Model</th>
                    <th className="p-3.5">Centre Com Reference</th>
                    <th className="p-3.5">Competitor Offer</th>
                    <th className="p-3.5">Delta</th>
                    <th className="p-3.5">Verification Outcome</th>
                    <th className="p-3.5">Status</th>
                    <th className="p-3.5 text-right">Admin Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {adminData.cheaperPriceRequests.map((req: any) => (
                    <tr key={req.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="p-3.5">
                        <span className="font-mono font-bold text-slate-900 block">
                          {req.referenceNumber}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {new Date(req.createdAt).toLocaleDateString('en-AU', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric'
                          })}
                        </span>
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold text-slate-900">{req.customerName}</div>
                        <div className="text-[11px] text-slate-500 font-mono">{req.email}</div>
                        {req.phone && <div className="text-[10px] text-slate-400">{req.phone}</div>}
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold text-slate-900">{req.partName}</div>
                        <span className="text-[10px] uppercase font-bold text-slate-500 px-1.5 py-0.5 rounded bg-slate-100">
                          {req.category}
                        </span>
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold font-mono text-slate-900">{formatAud(req.centreComPrice)}</div>
                        <a
                          href={req.centreComUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-amber-700 hover:underline font-semibold"
                        >
                          <span>Centre Com URL</span>
                          <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      </td>
                      <td className="p-3.5">
                        <div className="font-bold font-mono text-slate-900">{formatAud(req.competitorPrice)}</div>
                        <a
                          href={req.competitorUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-amber-600 hover:underline font-semibold max-w-[140px] truncate block"
                        >
                          <span>{req.competitorName || 'View Listing'}</span>
                          <ExternalLink className="w-2.5 h-2.5 shrink-0" />
                        </a>
                      </td>
                      <td className="p-3.5 font-mono font-bold text-emerald-700">
                        -{formatAud(req.priceDelta)}
                      </td>
                      <td className="p-3.5">
                        {req.verificationOutcome === 'verified' ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            Verified Eligible
                          </span>
                        ) : req.verificationOutcome === 'rejected' ? (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-300">
                            Rejected (Ineligible)
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                            Manual Review Req.
                          </span>
                        )}
                        <div className="text-[10px] text-slate-500 mt-1 max-w-[160px] truncate" title={req.verificationReason}>
                          {req.verificationReason}
                        </div>
                      </td>
                      <td className="p-3.5">
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          req.status === 'approved'
                            ? 'bg-emerald-500 text-white'
                            : req.status === 'rejected'
                            ? 'bg-slate-200 text-slate-700'
                            : req.status === 'more_info'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}>
                          {req.status === 'approved' ? 'Approved Discount' : req.status}
                        </span>
                      </td>
                      <td className="p-3.5 text-right space-x-1 whitespace-nowrap">
                        {req.status === 'pending' && (
                          <>
                            <button
                              onClick={() => handlePriceMatchAction(req, 'approved')}
                              className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-[11px] px-2.5 py-1 rounded-lg shadow-xs"
                              title="Approve price match and deduct delta from quote"
                            >
                              Approve
                            </button>
                            <button
                              onClick={() => handlePriceMatchAction(req, 'rejected')}
                              className="bg-rose-50 hover:bg-rose-100 text-rose-700 font-bold text-[11px] px-2 py-1 rounded-lg border border-rose-200"
                              title="Reject price match"
                            >
                              Reject
                            </button>
                            <button
                              onClick={() => handlePriceMatchAction(req, 'more_info')}
                              className="bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-[11px] px-2 py-1 rounded-lg"
                              title="Request proof or invoice"
                            >
                              More Info
                            </button>
                          </>
                        )}
                        {req.status !== 'pending' && (
                          <button
                            onClick={() => handlePriceMatchAction(req, 'pending')}
                            className="text-[10px] text-slate-400 hover:text-slate-700 underline"
                          >
                            Re-open
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 0.05 CUSTOMER-SUPPLIED MOTHERBOARDS & BENCH INSPECTION */}
      {activeTab === 'customerMotherboards' && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-5 rounded-3xl border border-slate-200">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <span className="text-[10px] font-black uppercase tracking-wider px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 border border-amber-500/20">
                  Workshop Hardware Diagnostics
                </span>
              </div>
              <h3 className="text-lg font-black text-slate-900">
                Customer-Supplied Motherboards &amp; Physical Bench Testing
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                All customer-supplied motherboards researched via AI engine. Verified for socket, chipset, memory DDR generation, and chassis fit. Physical drop-offs at our QTR Melbourne workshop require visual pin check and bench POST verification before assembly.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-xs font-bold text-slate-700 bg-slate-100 px-3 py-1.5 rounded-xl">
                Total Records: {(adminData?.customerSuppliedMotherboards || []).length}
              </span>
            </div>
          </div>

          {(!adminData?.customerSuppliedMotherboards || adminData.customerSuppliedMotherboards.length === 0) ? (
            <div className="text-center py-12 bg-white rounded-2xl border border-slate-200 space-y-2">
              <Boxes className="w-8 h-8 text-slate-400 mx-auto" />
              <h4 className="text-sm font-bold text-slate-700">No customer motherboard records logged yet</h4>
              <p className="text-xs text-slate-400 max-w-sm mx-auto">
                When customers choose "I WILL SUPPLY THIS PART" for a motherboard or submit a custom board model, verified specifications and compatibility analyses will appear here for bench testing.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto bg-white rounded-2xl border border-slate-200 shadow-xs">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                  <tr>
                    <th className="p-3.5">Reference #</th>
                    <th className="p-3.5">Motherboard Details</th>
                    <th className="p-3.5">Verified Specs</th>
                    <th className="p-3.5">Build Context</th>
                    <th className="p-3.5">AI Compatibility</th>
                    <th className="p-3.5">Bench Status</th>
                    <th className="p-3.5">Technician Notes</th>
                    <th className="p-3.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {adminData.customerSuppliedMotherboards.map((mobo: any) => (
                    <tr key={mobo.id} className="hover:bg-slate-50/70 transition-colors">
                      <td className="p-3.5">
                        <span className="font-mono font-bold text-slate-900 block">
                          {mobo.referenceNumber}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          {new Date(mobo.createdAt).toLocaleDateString('en-AU', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric'
                          })}
                        </span>
                        <span className="mt-1 inline-block text-[9px] uppercase font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          {mobo.sourceType === 'catalogue_conversion' ? 'Catalogue $0.00' : 'Custom Entry'}
                        </span>
                      </td>

                      <td className="p-3.5">
                        <div className="font-bold text-slate-900">{mobo.brand} {mobo.model}</div>
                        {mobo.conditionNotes && (
                          <div className="text-[11px] text-slate-500 italic mt-0.5">
                            Customer note: "{mobo.conditionNotes}"
                          </div>
                        )}
                        {mobo.productUrl && (
                          <a
                            href={mobo.productUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-[10px] font-semibold text-amber-600 hover:underline mt-1"
                          >
                            <span>Official Technical Specs</span>
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        )}
                      </td>

                      <td className="p-3.5">
                        <div className="space-y-0.5 text-[11px]">
                          <div><strong className="text-slate-700">Socket:</strong> {mobo.researchedSpecs?.socket || '—'}</div>
                          <div><strong className="text-slate-700">RAM:</strong> {mobo.researchedSpecs?.ramType || '—'}</div>
                          <div><strong className="text-slate-700">Format:</strong> {mobo.researchedSpecs?.formFactor || '—'}</div>
                          <div><strong className="text-slate-700">Chipset:</strong> {mobo.researchedSpecs?.chipset || '—'}</div>
                        </div>
                      </td>

                      <td className="p-3.5">
                        <div className="space-y-0.5 text-[11px]">
                          {mobo.currentBuildSummary?.cpu && (
                            <div><strong className="text-slate-700">CPU:</strong> {mobo.currentBuildSummary.cpu}</div>
                          )}
                          {mobo.currentBuildSummary?.ram && (
                            <div><strong className="text-slate-700">RAM:</strong> {mobo.currentBuildSummary.ram}</div>
                          )}
                          {mobo.currentBuildSummary?.case && (
                            <div><strong className="text-slate-700">Case:</strong> {mobo.currentBuildSummary.case}</div>
                          )}
                        </div>
                      </td>

                      <td className="p-3.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            mobo.compatibilityStatus === 'compatible'
                              ? 'bg-emerald-100 text-emerald-800'
                              : mobo.compatibilityStatus === 'warning'
                              ? 'bg-amber-100 text-amber-800'
                              : 'bg-rose-100 text-rose-800'
                          }`}
                        >
                          {mobo.compatibilityStatus}
                        </span>
                        {mobo.compatibilityNotes && mobo.compatibilityNotes.length > 0 && (
                          <div className="text-[10px] text-slate-500 mt-1 max-w-[200px] line-clamp-2" title={mobo.compatibilityNotes.join('\n')}>
                            {mobo.compatibilityNotes[0]}
                          </div>
                        )}
                      </td>

                      <td className="p-3.5">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            mobo.adminStatus === 'inspection_passed'
                              ? 'bg-emerald-500 text-white'
                              : mobo.adminStatus === 'inspection_failed'
                              ? 'bg-rose-500 text-white'
                              : mobo.adminStatus === 'approved'
                              ? 'bg-emerald-100 text-emerald-800'
                              : mobo.adminStatus === 'rejected'
                              ? 'bg-slate-200 text-slate-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {mobo.adminStatus === 'inspection_passed'
                            ? 'Inspection Passed'
                            : mobo.adminStatus === 'inspection_failed'
                            ? 'Inspection Failed'
                            : mobo.adminStatus === 'pending'
                            ? 'Pending Bench Test'
                            : mobo.adminStatus}
                        </span>
                      </td>

                      <td className="p-3.5">
                        <div className="text-[11px] text-slate-600 max-w-[160px] truncate">
                          {mobo.adminNotes || 'No notes yet.'}
                        </div>
                      </td>

                      <td className="p-3.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedMotherboardRecord(mobo);
                            setMoboActionStatus(mobo.adminStatus || 'inspection_passed');
                            setMoboActionNotes(mobo.adminNotes || '');
                          }}
                          className="bg-slate-900 hover:bg-black text-amber-400 font-bold text-[11px] px-3 py-1.5 rounded-lg border border-amber-500/40 transition-colors shadow-xs"
                        >
                          Bench Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* 0.1 DELIVERY RATES & SHIPPING CONFIGURATION */}
      {activeTab === 'shipping' && (
        <div className="max-w-2xl bg-white rounded-3xl border border-slate-200 p-6 sm:p-8 space-y-6 shadow-sm">
          <div>
            <div className="flex items-center gap-2">
              <Truck className="w-5 h-5 text-amber-500" />
              <h2 className="text-lg font-bold text-slate-900">Delivery Rates &amp; Timeframes Configuration</h2>
            </div>
            <p className="text-xs text-slate-500 mt-1">
              Adjust checkout delivery options shown to customers. Rates are strictly applied on the server during order price validation.
            </p>
          </div>

          {shippingSaveSuccess && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-xl flex items-center gap-2 font-semibold">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>Delivery rates and timeframes updated successfully!</span>
            </div>
          )}

          <form onSubmit={handleSaveShipping} className="space-y-6 text-xs">
            {/* Normal Delivery */}
            <div className="p-4 rounded-2xl border border-slate-200 bg-slate-50/50 space-y-4">
              <div className="font-bold text-slate-900 text-sm flex items-center justify-between">
                <span>Normal Delivery (Standard)</span>
                <span className="text-[11px] bg-slate-200 text-slate-700 font-semibold px-2 py-0.5 rounded">Standard Option</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Price (AUD $)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={shippingForm.normalPrice}
                    onChange={(e) => setShippingForm({ ...shippingForm, normalPrice: parseFloat(e.target.value) || 0 })}
                    className="w-full p-2.5 bg-white border border-slate-300 rounded-xl font-bold text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Estimated Timeframe Notice</label>
                  <input
                    type="text"
                    required
                    value={shippingForm.normalTimeframe}
                    onChange={(e) => setShippingForm({ ...shippingForm, normalTimeframe: e.target.value })}
                    className="w-full p-2.5 bg-white border border-slate-300 rounded-xl text-slate-900"
                    placeholder="e.g. 3–5 business days across Australia"
                  />
                </div>
              </div>
            </div>

            {/* Express Delivery */}
            <div className="p-4 rounded-2xl border border-amber-500/30 bg-amber-500/10 space-y-4">
              <div className="font-bold text-amber-950 text-sm flex items-center justify-between">
                <span>Express Delivery (Priority)</span>
                <span className="text-[11px] bg-amber-100 text-amber-900 font-semibold px-2 py-0.5 rounded">Priority Option</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Price (AUD $)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    required
                    value={shippingForm.expressPrice}
                    onChange={(e) => setShippingForm({ ...shippingForm, expressPrice: parseFloat(e.target.value) || 0 })}
                    className="w-full p-2.5 bg-white border border-slate-300 rounded-xl font-bold text-amber-950"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Estimated Timeframe Notice</label>
                  <input
                    type="text"
                    required
                    value={shippingForm.expressTimeframe}
                    onChange={(e) => setShippingForm({ ...shippingForm, expressTimeframe: e.target.value })}
                    className="w-full p-2.5 bg-white border border-slate-300 rounded-xl text-slate-900"
                    placeholder="e.g. 1–2 business days via Express Courier"
                  />
                </div>
              </div>
            </div>

            <div className="pt-2 flex justify-end">
              <button
                type="submit"
                disabled={savingShipping}
                className="bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white font-bold text-xs px-6 py-3 rounded-xl transition-colors shadow-sm flex items-center gap-2"
              >
                {savingShipping && <Loader2 className="w-4 h-4 animate-spin text-amber-500" />}
                <span>Save Delivery Configuration</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 1. REVIEWS MODERATION */}
      {activeTab === 'reviews' && (
        <div className="space-y-4">
          <div className="text-xs text-slate-500">
            Per company policy, newly submitted reviews require administrator approval before appearing publicly to prevent spam.
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {adminData?.reviews?.map((rev: any) => (
              <div
                key={rev.id}
                className={`p-5 rounded-2xl border flex flex-col justify-between transition-all ${
                  rev.approved
                    ? 'bg-white border-slate-200'
                    : 'bg-amber-50/50 border-amber-300 ring-2 ring-amber-300/30'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-sm text-slate-900">{rev.name}</span>
                    <span
                      className={`text-[10px] font-bold px-2 py-0.5 rounded-full uppercase ${
                        rev.approved
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-200 text-amber-900'
                      }`}
                    >
                      {rev.approved ? 'Live (Approved)' : 'Pending Approval'}
                    </span>
                  </div>

                  <div className="flex items-center gap-1 text-amber-400">
                    {[...Array(rev.rating || 5)].map((_, i) => (
                      <Star key={i} className="w-3.5 h-3.5 fill-amber-400" />
                    ))}
                    <span className="text-[11px] text-slate-400 ml-2">{rev.date}</span>
                  </div>

                  <p className="text-xs text-slate-700 leading-relaxed italic">
                    "{rev.text}"
                  </p>
                </div>

                <div className="pt-4 mt-3 border-t border-slate-100 flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">{rev.serviceType || 'Service'}</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => toggleReviewApproval(rev, rev.approved)}
                      className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                        rev.approved
                          ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                          : 'bg-emerald-600 text-white hover:bg-emerald-700'
                      }`}
                    >
                      {rev.approved ? 'Unpublish' : 'Approve & Publish'}
                    </button>
                    {rev.id !== 'rev-damiano-2026' && (
                      <button
                        onClick={() => setReviewToDelete(rev)}
                        className="px-2 py-1 rounded-lg text-xs font-semibold text-rose-600 hover:bg-rose-50"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 2. REPAIRS QUEUE */}
      {activeTab === 'repairs' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Repair status filter categories">
              {ADMIN_REPAIR_CATEGORY_FILTERS.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setRepairCategoryFilter(cat);
                    setRepairStageFilter('all');
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                    repairCategoryFilter === cat
                      ? 'bg-slate-900 text-amber-400'
                      : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                  }`}
                >
                  {cat}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-slate-400" />
                <input
                  type="text"
                  value={repairSearch}
                  onChange={(e) => setRepairSearch(e.target.value)}
                  placeholder="Search reference #, customer name, email, or device..."
                  className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs text-slate-900 focus:border-amber-500 focus:bg-white focus:outline-none"
                />
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={repairStageFilter}
                  onChange={(e) => setRepairStageFilter(e.target.value)}
                  className="h-9 rounded-xl border border-slate-200 bg-slate-50 px-3 text-xs font-semibold text-slate-800 focus:border-amber-500 focus:outline-none"
                >
                  <option value="all">All Stages ({adminData?.repairRequests?.length || 0})</option>
                  {REPAIR_STAGES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div className="overflow-x-auto bg-white rounded-2xl border border-slate-200 shadow-xs">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                <tr>
                  <th className="p-3.5">Ref #</th>
                  <th className="p-3.5">Customer</th>
                  <th className="p-3.5">Device &amp; Model</th>
                  <th className="p-3.5">Category</th>
                  <th className="p-3.5">Email Status</th>
                  <th className="p-3.5">Speed</th>
                  <th className="p-3.5">Current Status</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(adminData?.repairRequests || [])
                  .filter((rep: any) => {
                    const catOk = matchesRepairCategoryFilter(rep.status, repairCategoryFilter);
                    const stageOk = repairStageFilter === 'all' || normalizeRepairStage(rep.status) === repairStageFilter;
                    if (!catOk || !stageOk) return false;
                    const q = repairSearch.trim().toLowerCase();
                    if (!q) return true;
                    return [
                      rep.referenceNumber,
                      rep.customerName,
                      rep.email,
                      rep.manufacturerAndModel,
                      rep.deviceType,
                      rep.repairCategory
                    ]
                      .filter(Boolean)
                      .some((v) => String(v).toLowerCase().includes(q));
                  })
                  .map((rep: any) => {
                    const emailStatus = rep.confirmationEmail?.status || 'pending_dispatch';
                    return (
                      <tr key={rep.id} className="hover:bg-slate-50/80">
                        <td className="p-3.5">
                          <div className="font-mono font-bold text-amber-600">{rep.referenceNumber}</div>
                          {rep.createdAt && (
                            <div className="mt-0.5 text-[10px] text-slate-400">
                              {new Date(rep.createdAt).toLocaleDateString('en-AU')}
                            </div>
                          )}
                        </td>
                        <td className="p-3.5 font-semibold text-slate-900">
                          {rep.customerName}
                          <div className="text-[10px] text-slate-400 font-normal">{rep.email} · {rep.phone || 'No phone'}</div>
                        </td>
                        <td className="p-3.5">
                          <div className="font-semibold text-slate-800">{rep.manufacturerAndModel}</div>
                          <div className="text-[10px] text-slate-400">{rep.deviceType} · {rep.operatingSystem}</div>
                          {rep.attachment?.fileName && (
                            <div className="mt-0.5 inline-flex items-center gap-1 rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800">
                              <Paperclip className="w-3 h-3" />
                              <span>{rep.attachment.fileName}</span>
                            </div>
                          )}
                        </td>
                        <td className="p-3.5">{rep.repairCategory}</td>
                        <td className="p-3.5">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                              emailStatus === 'sent'
                                ? 'bg-emerald-100 text-emerald-800'
                                : emailStatus === 'failed'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {emailStatus === 'sent'
                              ? 'Sent'
                              : emailStatus === 'failed'
                              ? 'Failed'
                              : 'Pending Dispatch'}
                          </span>
                        </td>
                        <td className="p-3.5">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                            rep.serviceSpeed === 'Express' ? 'bg-amber-500/15 text-amber-900 border border-amber-300' : 'bg-slate-100 text-slate-700'
                          }`}>
                            {rep.serviceSpeed}
                          </span>
                        </td>
                        <td className="p-3.5 font-semibold text-slate-900">{normalizeRepairStage(rep.status)}</td>
                        <td className="p-3.5 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              openEmailComposerForCustomer({
                                to: rep.email,
                                recipientName: rep.customerName,
                                relatedReference: rep.referenceNumber,
                                subject: `QTR Repair Update (${rep.referenceNumber}) — ${normalizeRepairStage(rep.status)}`,
                                body: `Hi ${rep.customerName},\n\nYour repair ticket ${rep.referenceNumber} (${rep.manufacturerAndModel}) is currently at stage: ${normalizeRepairStage(rep.status)}.\n\nTrack your repair anytime: ${window.location.origin}/track?ref=${encodeURIComponent(rep.referenceNumber)}\n\nKind regards,\nQwick Tech Repairs\nMelbourne, VIC`
                              })
                            }
                            className="bg-slate-100 hover:bg-slate-200 text-slate-800 font-semibold text-[11px] px-2.5 py-1.5 rounded-lg inline-flex items-center gap-1"
                          >
                            <Mail className="w-3 h-3" />
                            <span>Email</span>
                          </button>
                          <button
                            onClick={() => setSelectedRepairOpsId(rep.id)}
                            className="bg-slate-900 hover:bg-black text-amber-400 border border-amber-500/30 font-semibold text-[11px] px-3 py-1.5 rounded-lg"
                          >
                            Manage Repair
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

      {/* 3. UPGRADES QUEUE */}
      {activeTab === 'upgrades' && (
        <div className="space-y-4">
          <div className="overflow-x-auto bg-white rounded-2xl border border-slate-200 shadow-xs">
            <table className="w-full text-left text-xs text-slate-600">
              <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                <tr>
                  <th className="p-3.5">Ref #</th>
                  <th className="p-3.5">Customer</th>
                  <th className="p-3.5">Device</th>
                  <th className="p-3.5">Desired Upgrades</th>
                  <th className="p-3.5">Target Budget</th>
                  <th className="p-3.5">Speed</th>
                  <th className="p-3.5">Status</th>
                  <th className="p-3.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {adminData?.upgradeRequests?.map((upg: any) => (
                  <tr key={upg.id} className="hover:bg-slate-50/80">
                    <td className="p-3.5 font-mono font-bold text-amber-600">{upg.referenceNumber}</td>
                    <td className="p-3.5 font-semibold text-slate-900">
                      {upg.customerName}
                      <div className="text-[10px] text-slate-400 font-normal">{upg.email}</div>
                    </td>
                    <td className="p-3.5 font-semibold text-slate-800">{upg.manufacturerAndModel}</td>
                    <td className="p-3.5">
                      <div className="flex flex-wrap gap-1">
                        {upg.desiredUpgrades?.map((d: string) => (
                          <span key={d} className="bg-amber-50 text-amber-800 border border-amber-200 px-1.5 py-0.5 rounded text-[10px] font-medium">
                            {d}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="p-3.5">{upg.budget || 'Flexible'}</td>
                    <td className="p-3.5">{upg.serviceSpeed}</td>
                    <td className="p-3.5 font-semibold text-slate-900">{upg.status}</td>
                    <td className="p-3.5 text-right">
                      <button
                        onClick={() => {
                          setSelectedRequest(upg);
                          setNewStatus(upg.status);
                          setNewNotes(upg.technicianNotes || '');
                        }}
                        className="bg-slate-900 hover:bg-black text-amber-400 border border-amber-500/30 font-semibold text-[11px] px-3 py-1.5 rounded-lg"
                      >
                        Update
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 4. CUSTOM PC / PREBUILTS */}
      {activeTab === 'pcQuotes' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {adminData?.customPcQuotes?.map((quote: any) => (
              <div key={quote.id} className="bg-white p-5 rounded-2xl border border-slate-200 space-y-3">
                <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                  <span className="font-mono font-bold text-amber-600">{quote.referenceNumber}</span>
                  <span className="text-xs font-bold px-2 py-0.5 bg-slate-100 rounded text-slate-700">
                    {quote.buildType}
                  </span>
                </div>
                <div className="text-xs">
                  <div className="font-bold text-slate-900">{quote.customerName} ({quote.email})</div>
                  {quote.prebuiltName && <div className="text-amber-700 font-semibold mt-1">Prebuilt: {quote.prebuiltName}</div>}
                  {quote.totalEstimatedPrice > 0 && (
                    <div className="text-slate-800 font-extrabold mt-1">Total: A${quote.totalEstimatedPrice.toLocaleString()}</div>
                  )}
                  {quote.notes && <p className="text-slate-500 mt-2 italic">"{quote.notes}"</p>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 5. CONTACT MESSAGES */}
      {activeTab === 'messages' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {adminData?.contactMessages?.map((msg: any) => (
              <div key={msg.id} className="bg-white p-5 rounded-2xl border border-slate-200 space-y-2 text-xs">
                <div className="flex justify-between font-bold text-slate-900 border-b border-slate-100 pb-2">
                  <span>{msg.name} ({msg.email})</span>
                  <span className="text-slate-400 font-normal">{new Date(msg.createdAt).toLocaleDateString()}</span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <div className="font-semibold text-amber-700">{msg.subject}</div>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      msg.replied ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'
                    }`}
                  >
                    {msg.replied ? 'Replied' : 'Open'}
                  </span>
                </div>
                <p className="text-slate-700 leading-relaxed bg-slate-50 p-3 rounded-xl border border-slate-100">
                  {msg.message}
                </p>
                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleToggleMessageReplied(msg)}
                    className="px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700"
                  >
                    {msg.replied ? 'Mark Open' : 'Mark Replied'}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      openEmailComposerForCustomer({
                        to: msg.email,
                        recipientName: msg.name,
                        subject: `Re: ${msg.subject || 'Your QTR Enquiry'}`
                      })
                    }
                    className="px-2.5 py-1 rounded-lg bg-slate-900 text-amber-400 font-semibold"
                  >
                    Reply via Gmail
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 6. CENTRE COM PRICE MANAGER */}
      {activeTab === 'catalog' && (
        <CentreComPriceManager onOpenGeminiAutomation={() => setActiveTab('geminiAutomation')} />
      )}

      {/* 6B. GEMINI AI & PRICE AUTOMATION SETTINGS */}
      {activeTab === 'geminiAutomation' && (
        <AdminGeminiAutomationSection onCatalogueUpdated={fetchAdminData} />
      )}

      {/* 7. PREBUILTS MANUAL REVIEW, APPROVAL & DAILY MONITOR */}
      {activeTab === 'prebuilts' && (
        <AdminPrebuiltReviewSection
          prebuilts={adminPrebuilts}
          reviewSummary={prebuiltReviewSummary}
          prebuiltHistory={prebuiltHistory}
          prebuiltSummary={prebuiltSummary}
          runningPrebuiltMonitor={runningPrebuiltMonitor}
          onRunPrebuiltMonitor={handleRunPrebuiltMonitor}
          onPrebuiltsChanged={async () => {
            await Promise.all([fetchAdminData(), refreshPrebuilts()]);
          }}
        />
      )}

      {/* 8. GMAIL COMMUNICATIONS & AUDIT LOGS (n10a.yt@gmail.com) */}
      {activeTab === 'gmail' && (
        <div className="space-y-6">
          {/* Connection Header */}
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 bg-white p-5 rounded-2xl border border-slate-200">
            <div>
              <h2 className="text-lg font-black text-slate-900">Gmail Workshop Communications ({ADMIN_EMAIL})</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Real OAuth Gmail send &amp; inbox read. Every outbound email requires explicit admin preview &amp; confirmation before dispatch.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {gmailToken ? (
                <span className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Gmail OAuth: {gmailAccount || ADMIN_EMAIL}</span>
                </span>
              ) : (
                <span className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-600 text-xs font-semibold">
                  Gmail OAuth not in memory (click Connect or use SMTP Backup)
                </span>
              )}
              {smtpStatus.configured ? (
                <span className="px-3 py-1.5 rounded-xl bg-sky-50 text-sky-800 border border-sky-200 text-xs font-bold flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  <span>SMTP Backup Ready{smtpStatus.maskedUser ? ` (${smtpStatus.maskedUser})` : ''}</span>
                </span>
              ) : (
                <span className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold">
                  SMTP Backup: set SMTP_HOST / SMTP_USER / SMTP_PASS in Vercel
                </span>
              )}
              <button
                type="button"
                disabled={gmailConnecting}
                onClick={() => handleConnectGmail(false)}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-bold text-xs flex items-center gap-1.5"
              >
                <Mail className="w-3.5 h-3.5" />
                <span>{gmailConnecting ? 'Authorizing...' : gmailToken ? 'Refresh Gmail OAuth' : 'Connect Gmail OAuth'}</span>
              </button>
              <button
                type="button"
                disabled={gmailConnecting}
                onClick={() => handleConnectGmail(true)}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-bold text-xs"
                title="Re-open Google permission prompt if inbox or send scopes are missing"
              >
                Re-Consent Scopes
              </button>
            </div>
          </div>

          {gmailFeedback && (
            <div
              className={`p-3.5 rounded-2xl border text-xs font-bold flex items-center justify-between ${
                gmailFeedback.type === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              <span>{gmailFeedback.message}</span>
              <button type="button" onClick={() => setGmailFeedback(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Compose Customer Email */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setGmailFeedback(null);
                if (!gmailCompose.to.includes('@') || !gmailCompose.subject.trim() || !gmailCompose.body.trim()) {
                  setGmailFeedback({ type: 'err', message: 'Recipient email, subject, and message body are required.' });
                  return;
                }
                setShowGmailConfirmModal(true);
              }}
              className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs"
            >
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <h3 className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
                  <Send className="w-4 h-4 text-amber-600" />
                  <span>Compose Customer Email</span>
                </h3>
                {gmailCompose.relatedReference && (
                  <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-amber-50 text-amber-800 font-bold">
                    Ref: {gmailCompose.relatedReference}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Recipient Email *</label>
                  <input
                    type="email"
                    required
                    value={gmailCompose.to}
                    onChange={(e) => setGmailCompose((p) => ({ ...p, to: e.target.value }))}
                    placeholder="customer@example.com"
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Reference # (Optional)</label>
                  <input
                    type="text"
                    value={gmailCompose.relatedReference}
                    onChange={(e) => setGmailCompose((p) => ({ ...p, relatedReference: e.target.value }))}
                    placeholder="QTR-REP-..."
                    className="w-full px-3 py-2 border border-slate-300 rounded-xl font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Subject *</label>
                <input
                  type="text"
                  required
                  value={gmailCompose.subject}
                  onChange={(e) => setGmailCompose((p) => ({ ...p, subject: e.target.value }))}
                  placeholder="QTR Repair / Order Update"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">Message Body *</label>
                <textarea
                  rows={6}
                  required
                  value={gmailCompose.body}
                  onChange={(e) => setGmailCompose((p) => ({ ...p, body: e.target.value }))}
                  placeholder="Write plain-English update for the customer..."
                  className="w-full p-2.5 border border-slate-300 rounded-xl"
                />
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black flex items-center gap-1.5"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Review &amp; Send Email</span>
                </button>
              </div>
            </form>

            {/* Recent Gmail Inbox */}
            <div className="bg-white rounded-2xl border border-slate-200 p-5 space-y-3 text-xs flex flex-col">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <h3 className="font-bold text-sm text-slate-900 flex items-center gap-1.5">
                  <Inbox className="w-4 h-4 text-sky-600" />
                  <span>Recent Gmail Inbox</span>
                </h3>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={inboxQuery}
                    onChange={(e) => setInboxQuery(e.target.value)}
                    placeholder="Filter inbox..."
                    className="px-2.5 py-1.5 border border-slate-300 rounded-lg text-[11px] w-36"
                  />
                  <button
                    type="button"
                    disabled={loadingInbox}
                    onClick={() => handleRefreshGmailInbox()}
                    className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 font-bold text-slate-700 flex items-center gap-1"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingInbox ? 'animate-spin' : ''}`} />
                    <span>Load Inbox</span>
                  </button>
                </div>
              </div>

              <div className="flex-1 max-h-72 overflow-y-auto space-y-2 pr-1">
                {gmailInbox.length === 0 ? (
                  <div className="py-10 text-center text-slate-400">
                    {gmailToken ? 'Click "Load Inbox" to inspect recent Gmail messages.' : 'Authorize Gmail OAuth above to view inbox messages.'}
                  </div>
                ) : (
                  gmailInbox.map((msg) => (
                    <div key={msg.id} className="p-3 rounded-xl border border-slate-200 bg-slate-50 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-slate-900 truncate">{msg.subject}</span>
                        <button
                          type="button"
                          onClick={() => {
                            const emailMatch = msg.from.match(/<([^>]+)>/)?.[1] || msg.from;
                            openEmailComposerForCustomer({
                              to: emailMatch,
                              subject: msg.subject.startsWith('Re:') ? msg.subject : `Re: ${msg.subject}`,
                              body: `\n\n--- Original Message ---\n${msg.snippet}`
                            });
                          }}
                          className="text-[10px] font-bold text-sky-700 hover:underline shrink-0"
                        >
                          Reply
                        </button>
                      </div>
                      <div className="text-[10px] text-slate-500 truncate">From: {msg.from}</div>
                      <p className="text-[11px] text-slate-600 line-clamp-2">{msg.snippet}</p>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Persistent Outbound Gmail Audit Logs */}
          <div className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between">
              <h3 className="font-bold text-sm text-slate-900">Persistent Gmail Audit Log</h3>
              <span className="text-[11px] text-slate-500">{gmailLogs.length} recorded send attempt(s)</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-600">
                <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
                  <tr>
                    <th className="p-3.5">Timestamp</th>
                    <th className="p-3.5">Recipient</th>
                    <th className="p-3.5">Subject &amp; Ref</th>
                    <th className="p-3.5">Status</th>
                    <th className="p-3.5 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {gmailLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="p-8 text-center text-slate-400">
                        No Gmail dispatches logged yet.
                      </td>
                    </tr>
                  ) : (
                    gmailLogs.map((log: any) => (
                      <tr key={log.id}>
                        <td className="p-3.5 whitespace-nowrap text-[11px]">
                          {new Date(log.createdAt).toLocaleString('en-AU')}
                        </td>
                        <td className="p-3.5 font-semibold text-slate-900">{log.recipientEmail}</td>
                        <td className="p-3.5">
                          <div className="font-semibold text-slate-800">{log.subject}</div>
                          {log.relatedReference && (
                            <div className="font-mono text-[10px] text-slate-400">{log.relatedReference}</div>
                          )}
                          {log.errorMessage && (
                            <div className="text-[10px] text-rose-600 mt-0.5">{log.errorMessage}</div>
                          )}
                        </td>
                        <td className="p-3.5">
                          <span
                            className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                              log.status === 'sent' ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {log.status}
                          </span>
                        </td>
                        <td className="p-3.5 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setGmailCompose({
                                to: log.recipientEmail || '',
                                recipientName: log.recipientName || '',
                                relatedReference: log.relatedReference || '',
                                subject: log.subject || '',
                                body: `Follow-up regarding ${log.subject}${log.relatedReference ? ` (${log.relatedReference})` : ''}.`,
                                action: 'resend'
                              });
                              setShowGmailConfirmModal(true);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-[11px]"
                          >
                            <RotateCcw className="w-3 h-3" />
                            <span>Resend</span>
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 9. OPERATIONAL SECTIONS (CALLS, SMS, APPOINTMENTS, INTEGRATIONS, SECURITY LOGS) */}
      {(activeTab === 'calls' ||
        activeTab === 'sms' ||
        activeTab === 'appointments' ||
        activeTab === 'integrations' ||
        activeTab === 'securityLogs') && (
        <AdminOperationsTabs section={activeTab} />
      )}

      {/* Status Update Modal (Repairs, Upgrades & PC Orders) */}
      {(selectedRequest || selectedOrder) && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 sm:p-8 space-y-5 shadow-2xl border border-slate-200">
            <div className="flex justify-between items-center border-b border-slate-100 pb-3">
              <div>
                <div className="text-xs font-bold text-amber-500 font-mono">
                  {selectedOrder ? selectedOrder.referenceNumber : selectedRequest?.referenceNumber}
                </div>
                <h3 className="text-lg font-bold text-slate-900">
                  {selectedOrder ? `Update PC Order Status (${selectedOrder.pcName})` : 'Update Service Progress'}
                </h3>
              </div>
              <button
                onClick={() => {
                  setSelectedRequest(null);
                  setSelectedOrder(null);
                }}
                className="text-slate-400 hover:text-slate-700"
              >
                ✕
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Queue / Order Stage</label>
                {selectedOrder ? (
                  <select
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value)}
                    className="w-full p-2.5 border border-slate-300 rounded-xl font-medium"
                  >
                    {ORDER_STAGES.map((st) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                    <option value="Cancelled">Cancelled</option>
                  </select>
                ) : selectedRequest?.repairCategory ? (
                  <select
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value)}
                    className="w-full p-2.5 border border-slate-300 rounded-xl font-medium"
                  >
                    {REPAIR_STAGES.map((st) => (
                      <option key={st} value={st}>{st}</option>
                    ))}
                  </select>
                ) : (
                  <select
                    value={newStatus}
                    onChange={(e) => setNewStatus(e.target.value)}
                    className="w-full p-2.5 border border-slate-300 rounded-xl"
                  >
                    <option value="Received">Received</option>
                    <option value="Under Review">Under Review</option>
                    <option value="Assessment & Quote">Assessment &amp; Quote</option>
                    <option value="In Progress">In Progress</option>
                    <option value="Ready for Pickup">Ready for Pickup</option>
                    <option value="Completed">Completed</option>
                  </select>
                )}
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Technician Diagnostic &amp; Build Notes (Visible to Customer via Live Tracker)
                </label>
                <textarea
                  rows={4}
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder={
                    selectedOrder
                      ? 'e.g. Ryzen 7 9800X3D and motherboard bench tested. Thermal paste applied, cables routed, Windows 11 installed and activated...'
                      : 'e.g. Heatsink cleaned, thermal paste reapplied, 24h burn-in test passed...'
                  }
                  className="w-full p-2.5 border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                onClick={() => {
                  setSelectedRequest(null);
                  setSelectedOrder(null);
                }}
                className="px-4 py-2 text-xs text-slate-600 hover:text-slate-800"
              >
                Cancel
              </button>
              <button
                disabled={updatingStatus}
                onClick={saveStatusUpdate}
                className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs px-5 py-2.5 rounded-xl flex items-center gap-1.5 transition-colors shadow-xs"
              >
                {updatingStatus && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Status Update</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Customer-Supplied Motherboard Inspection Modal */}
      {selectedMotherboardRecord && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <div className="flex justify-between items-start border-b border-slate-100 pb-3">
              <div>
                <span className="text-[10px] uppercase font-black px-2 py-0.5 rounded bg-amber-500/10 text-amber-600 border border-amber-500/20">
                  Technician Bench Diagnostic
                </span>
                <h3 className="text-base font-bold text-slate-900 mt-1">
                  Bench Inspection: {selectedMotherboardRecord.referenceNumber}
                </h3>
                <p className="text-xs text-slate-500">
                  {selectedMotherboardRecord.brand} {selectedMotherboardRecord.model}
                </p>
              </div>
              <button
                onClick={() => setSelectedMotherboardRecord(null)}
                className="text-slate-400 hover:text-slate-600"
              >
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4 text-xs">
              <div className="bg-slate-50 p-3 rounded-2xl border border-slate-200 space-y-1">
                <div><strong>Socket / RAM:</strong> {selectedMotherboardRecord.researchedSpecs?.socket} • {selectedMotherboardRecord.researchedSpecs?.ramType} ({selectedMotherboardRecord.researchedSpecs?.formFactor})</div>
                <div><strong>AI Compatibility:</strong> <span className="uppercase font-bold">{selectedMotherboardRecord.compatibilityStatus}</span></div>
                {selectedMotherboardRecord.conditionNotes && (
                  <div><strong>Customer Note:</strong> {selectedMotherboardRecord.conditionNotes}</div>
                )}
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Physical Bench Inspection Status</label>
                <select
                  value={moboActionStatus}
                  onChange={(e) => setMoboActionStatus(e.target.value as any)}
                  className="w-full p-2.5 border border-slate-300 rounded-xl font-medium bg-white"
                >
                  <option value="pending">Pending Bench Drop-off / Visual Check</option>
                  <option value="inspection_passed">Inspection Passed — Socket Pins Straight &amp; Power Rails Verified</option>
                  <option value="inspection_failed">Inspection Failed — Bent Pins / Damaged PCB / No POST</option>
                  <option value="approved">Approved for System Assembly</option>
                  <option value="rejected">Rejected (Incompatible with build parts)</option>
                </select>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">
                  Workshop Bench Inspection Log / Notes
                </label>
                <textarea
                  rows={4}
                  value={moboActionNotes}
                  onChange={(e) => setMoboActionNotes(e.target.value)}
                  placeholder="e.g. Visual socket inspection under magnifying lamp passed (no bent pins). M.2 standoffs checked. Tested POST with bench AM5 CPU and DDR5 test kit. Flashed latest BIOS version 1802. Ready for assembly."
                  className="w-full p-2.5 border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                onClick={() => setSelectedMotherboardRecord(null)}
                className="px-4 py-2 text-xs text-slate-600 hover:text-slate-800"
              >
                Cancel
              </button>
              <button
                disabled={updatingMoboStatus}
                onClick={() => handleUpdateMotherboardStatus(selectedMotherboardRecord.id, moboActionStatus, moboActionNotes)}
                className="bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs px-5 py-2.5 rounded-xl flex items-center gap-1.5 transition-colors shadow-xs"
              >
                {updatingMoboStatus && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Bench Inspection Log</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Customer History Modal */}
      {selectedCustomerDetail && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-2xl w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs max-h-[85vh] flex flex-col">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <div className="text-[10px] font-black uppercase text-amber-600">
                  Customer Activity History {selectedCustomerDetail.customerId ? `· ${selectedCustomerDetail.customerId}` : ''}
                </div>
                <h3 className="text-base font-black text-slate-900">{selectedCustomerDetail.name}</h3>
                <div className="text-slate-500 font-mono">{selectedCustomerDetail.email} · {selectedCustomerDetail.phone || 'No phone'}</div>
                {(selectedCustomerDetail.address || selectedCustomerDetail.suburb) && (
                  <div className="text-slate-500 mt-0.5">
                    {[selectedCustomerDetail.address, selectedCustomerDetail.suburb, selectedCustomerDetail.state, selectedCustomerDetail.postcode].filter(Boolean).join(', ')}
                  </div>
                )}
                {selectedCustomerDetail.notes && (
                  <div className="text-slate-600 italic mt-1">Notes: {selectedCustomerDetail.notes}</div>
                )}
              </div>
              <button onClick={() => setSelectedCustomerDetail(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto space-y-2 pr-1">
              {(selectedCustomerDetail.references || []).length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-slate-200 text-center text-slate-400">
                  No orders, repairs, or enquiries linked yet.
                </div>
              ) : (
                (selectedCustomerDetail.references || []).map((ref: any, idx: number) => (
                  <div key={idx} className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-mono font-bold text-slate-900">{ref.referenceNumber}</div>
                      <div className="text-slate-600">{ref.summary}</div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-bold text-[10px] uppercase">{ref.type}</span>
                      <div className="text-[10px] text-slate-500 mt-1">{ref.status}</div>
                    </div>
                  </div>
                ))
              )}
            </div>
            <div className="flex justify-end pt-2 border-t border-slate-100">
              <button onClick={() => setSelectedCustomerDetail(null)} className="px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 font-bold">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add New Customer Modal */}
      {addCustomerOpen && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <div className="text-[10px] font-black uppercase text-amber-600">New Customer Profile</div>
                <h3 className="text-base font-black text-slate-900">Add Customer Record</h3>
              </div>
              <button onClick={() => setAddCustomerOpen(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleCreateCustomer} className="space-y-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Full Name *</label>
                <input
                  type="text"
                  required
                  value={newCustomerName}
                  onChange={(e) => setNewCustomerName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Email *</label>
                <input
                  type="email"
                  required
                  value={newCustomerEmail}
                  onChange={(e) => setNewCustomerEmail(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Phone</label>
                <input
                  type="text"
                  value={newCustomerPhone}
                  onChange={(e) => setNewCustomerPhone(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Street Address</label>
                <input
                  type="text"
                  value={newCustomerAddress}
                  onChange={(e) => setNewCustomerAddress(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Suburb</label>
                  <input
                    type="text"
                    value={newCustomerSuburb}
                    onChange={(e) => setNewCustomerSuburb(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">State</label>
                  <input
                    type="text"
                    value={newCustomerState}
                    onChange={(e) => setNewCustomerState(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Postcode</label>
                  <input
                    type="text"
                    value={newCustomerPostcode}
                    onChange={(e) => setNewCustomerPostcode(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Admin Notes</label>
                <textarea
                  rows={2}
                  value={newCustomerNotes}
                  onChange={(e) => setNewCustomerNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setAddCustomerOpen(false)} className="px-4 py-2 font-bold text-slate-600">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={addingCustomer}
                  className="px-5 py-2.5 rounded-xl bg-slate-900 text-amber-400 font-black flex items-center gap-1.5"
                >
                  {addingCustomer && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Create Customer</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Customer Contact Modal */}
      {editCustomerTarget && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <div className="text-[10px] font-black uppercase text-amber-600">Edit Customer Record</div>
                <h3 className="text-base font-black text-slate-900">{editCustomerTarget.email}</h3>
              </div>
              <button onClick={() => setEditCustomerTarget(null)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveCustomerEdit} className="space-y-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={editCustomerName}
                  onChange={(e) => setEditCustomerName(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Phone</label>
                <input
                  type="text"
                  value={editCustomerPhone}
                  onChange={(e) => setEditCustomerPhone(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Street Address</label>
                <input
                  type="text"
                  value={editCustomerAddress}
                  onChange={(e) => setEditCustomerAddress(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Suburb</label>
                  <input
                    type="text"
                    value={editCustomerSuburb}
                    onChange={(e) => setEditCustomerSuburb(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">State</label>
                  <input
                    type="text"
                    value={editCustomerState}
                    onChange={(e) => setEditCustomerState(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">Postcode</label>
                  <input
                    type="text"
                    value={editCustomerPostcode}
                    onChange={(e) => setEditCustomerPostcode(e.target.value)}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-xl"
                  />
                </div>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Admin Notes</label>
                <textarea
                  rows={2}
                  value={editCustomerNotes}
                  onChange={(e) => setEditCustomerNotes(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button type="button" onClick={() => setEditCustomerTarget(null)} className="px-4 py-2 font-bold text-slate-600">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingCustomer}
                  className="px-5 py-2.5 rounded-xl bg-slate-900 text-amber-400 font-black flex items-center gap-1.5"
                >
                  {savingCustomer && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Customer</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Delete Customer Records Confirmation Modal */}
      {deleteCustomerTarget && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs">
            <h3 className="text-base font-black text-slate-900">Remove Customer Records?</h3>
            <p className="text-slate-600 leading-relaxed">
              This will permanently remove all test or flagged orders, repair tickets, upgrades, quotes, and messages linked to <strong className="font-mono">{deleteCustomerTarget.email}</strong>.
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={deletingCustomer}
                onClick={() => setDeleteCustomerTarget(null)}
                className="px-4 py-2 font-bold text-slate-600"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingCustomer}
                onClick={handleConfirmDeleteCustomer}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black flex items-center gap-1.5"
              >
                {deletingCustomer && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirm Delete</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Review Delete Confirmation Modal */}
      {reviewToDelete && (
        <div className="fixed inset-0 bg-slate-950/75 backdrop-blur-xs z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs">
            <h3 className="text-base font-black text-slate-900">Delete Customer Review?</h3>
            <p className="text-slate-600 leading-relaxed">
              Are you sure you want to delete the review by <strong>{reviewToDelete.name}</strong>?
            </p>
            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={deletingReview}
                onClick={() => setReviewToDelete(null)}
                className="px-4 py-2 font-bold text-slate-600"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deletingReview}
                onClick={confirmDeleteReview}
                className="px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-black flex items-center gap-1.5"
              >
                {deletingReview && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Delete Review</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full 13-Stage / Parts Procurement / Bench Testing / Milestone Notifications Workspace */}
      <AdminOrderOperationsModal
        order={(adminData?.pcOrders || []).find((o: any) => o.id === operationsOrderId) || null}
        initialTab={operationsInitialTab}
        onClose={() => setOperationsOrderId(null)}
        onOrderUpdated={() => fetchAdminData()}
      />

      {/* Full 8-Stage Repair Operations, Quotes, Parts, Collection & Gmail Notifications Modal */}
      <AdminRepairOperationsModal
        repair={(adminData?.repairRequests || []).find((r: any) => r.id === selectedRepairOpsId) || null}
        onClose={() => setSelectedRepairOpsId(null)}
        onUpdated={() => fetchAdminData()}
        onRequireGmailConnect={() => {
          setSelectedRepairOpsId(null);
          setActiveTab('gmail');
        }}
      />

      {/* Explicit Mandatory Pre-Send Gmail Confirmation Modal */}
      {showGmailConfirmModal && (
        <div className="fixed inset-0 bg-slate-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4 text-xs">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <div className="text-[10px] font-black uppercase text-amber-600 tracking-wider">
                  Explicit Gmail Dispatch Confirmation
                </div>
                <h3 className="text-base font-black text-slate-900 mt-0.5">
                  Confirm Outbound Email via {gmailAccount || ADMIN_EMAIL}
                </h3>
              </div>
              <button
                type="button"
                disabled={sendingGmail}
                onClick={() => setShowGmailConfirmModal(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
              <div>
                <span className="font-bold text-slate-600">To:</span>{' '}
                <span className="font-mono font-bold text-slate-900">{gmailCompose.to}</span>
              </div>
              {gmailCompose.relatedReference && (
                <div>
                  <span className="font-bold text-slate-600">Reference:</span>{' '}
                  <span className="font-mono text-slate-900">{gmailCompose.relatedReference}</span>
                </div>
              )}
              <div>
                <span className="font-bold text-slate-600">Subject:</span>{' '}
                <span className="font-semibold text-slate-900">{gmailCompose.subject}</span>
              </div>
              <div className="border-t border-slate-200 pt-2 whitespace-pre-line text-slate-700 leading-relaxed max-h-44 overflow-y-auto">
                {gmailCompose.body}
              </div>
            </div>

            <div className="space-y-2">
              <label className="block font-bold text-slate-700">Delivery Channel</label>
              <select
                value={preferredSendChannel}
                onChange={(e) => setPreferredSendChannel(e.target.value as 'auto' | 'gmail_oauth' | 'smtp_backup')}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-800"
              >
                <option value="auto">
                  Auto ({gmailToken ? 'Gmail OAuth first, SMTP Backup fallback' : smtpStatus.configured ? 'Gmail SMTP Backup (Ready)' : 'Gmail OAuth'})
                </option>
                <option value="gmail_oauth">Gmail OAuth Only</option>
                <option value="smtp_backup">Gmail SMTP Backup Only</option>
              </select>
            </div>

            {!gmailToken && !smtpStatus.configured && (
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 font-semibold">
                Neither an in-memory Gmail OAuth token nor Vercel SMTP Backup is active. Connect Gmail OAuth or set SMTP_HOST / SMTP_USER / SMTP_PASS in Vercel.
              </div>
            )}
            {!gmailToken && smtpStatus.configured && (
              <div className="p-2.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 font-semibold">
                Gmail OAuth token is not in memory — sending will use your configured Gmail SMTP Backup automatically.
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                disabled={sendingGmail}
                onClick={() => setShowGmailConfirmModal(false)}
                className="px-4 py-2 font-bold text-slate-600 hover:text-slate-800"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={sendingGmail}
                onClick={executeConfirmedGmailSend}
                className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-black flex items-center gap-1.5"
              >
                {sendingGmail ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                <span>{sendingGmail ? 'Sending...' : 'Confirm & Send via Gmail'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
