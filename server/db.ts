import fs from 'node:fs';
import {
  DEFAULT_ASSEMBLY_PACKAGES,
  type AssemblyPackage
} from '../src/utils/pricing.ts';
import {
  createDefaultNotificationSettings,
  createEmptyOrderTests,
  normalizeLegacyOrderStage,
  normalizeRepairStage,
  type CustomerNotification,
  type GmailAuditLog,
  type NotificationSettings,
  type OrderPartItem,
  type OrderStage,
  type OrderStageEntry,
  type OrderTestRecord,
  type RepairAttachmentMeta,
  type RepairStage,
  type RepairStageEntry
} from './orderLogic.ts';
import {
  DEFAULT_MELBOURNE_SCHEDULE,
  type DailyMonitorScheduleConfig
} from './melbourneSchedule.ts';
import {
  DEFAULT_PRICING_RULE_CONFIG,
  type PricingRuleConfig
} from './pricingRules.ts';
import type { CallManagementStatus } from './repairWorkflow.ts';
import { getReadableDataPath, getWritableDataPath, getWritableDataDir } from './storageDir.ts';

export * from './orderLogic.ts';

export interface Review {
  id: string;
  name: string;
  date: string;
  rating?: number | null;
  text: string;
  approved: boolean;
  serviceType?: string;
}

export interface RepairPublicUpdate {
  id: string;
  message: string;
  createdAt: string;
  author: string;
}

export interface RepairQuoteInfo {
  amountAUD: number;
  summary: string;
  status: 'pending' | 'sent' | 'approved' | 'declined';
  sentAt?: string | null;
  respondedAt?: string | null;
  customerDecisionNote?: string | null;
}

export interface RepairPartRequirement {
  id: string;
  name: string;
  status: 'Pending' | 'Ordered' | 'Received' | 'Cancelled';
  eta?: string;
}

export interface RepairConfirmationEmailRecord {
  status: 'pending_dispatch' | 'sent' | 'failed';
  subject: string;
  body: string;
  trackingUrl: string;
  queuedAt: string;
  sentAt?: string | null;
  errorMessage?: string | null;
  gmailMessageId?: string | null;
  lastStatusNotified?: string | null;
  notifiedStatuses?: string[];
}

export interface RepairRequest {
  id: string;
  referenceNumber: string;
  customerUid?: string | null;
  customerName: string;
  email: string;
  phone?: string;
  preferredContactMethod?: 'Email' | 'Phone' | 'SMS';
  smsOptIn?: boolean;
  deviceType: string;
  manufacturerAndModel: string;
  operatingSystem: string;
  repairCategory: string;
  problemDescription: string;
  symptoms?: string;
  turnsOn: 'Yes' | 'No' | 'Intermittent';
  importantDataAffected: 'Yes' | 'No' | 'Not sure';
  serviceSpeed: 'Regular' | 'Express';
  expressFee: number;
  additionalNotes?: string;
  status: RepairStage;
  trackingToken?: string;
  stageHistory?: RepairStageEntry[];
  attachment?: RepairAttachmentMeta;
  createdAt: string;
  updatedAt: string;
  technicianNotes?: string;
  privateAdminNotes?: string;
  estimatedCompletion?: string | null;
  customerUpdates?: RepairPublicUpdate[];
  repairQuote?: RepairQuoteInfo | null;
  partsRequired?: RepairPartRequirement[];
  collectionDetails?: {
    method: 'Workshop Collection' | 'Courier Return' | 'Pending';
    location?: string;
    readyWindow?: string;
    trackingNumber?: string;
    notes?: string;
  } | null;
  callbackScheduledAt?: string | null;
  confirmationEmail?: RepairConfirmationEmailRecord;
}

export interface UpgradeRequest {
  id: string;
  referenceNumber: string;
  customerName: string;
  email: string;
  phone?: string;
  deviceType: string;
  manufacturerAndModel: string;
  currentSpecifications?: string;
  desiredUpgrades: string[];
  intendedUse: string;
  budget?: string;
  serviceSpeed: 'Regular' | 'Express';
  expressFee: number;
  additionalNotes?: string;
  status: RepairStage | 'Under Review' | 'Assessment & Quote' | 'In Progress' | 'Ready for Pickup';
  trackingToken?: string;
  createdAt: string;
  updatedAt: string;
  technicianNotes?: string;
}

export interface CustomPcQuote {
  id: string;
  referenceNumber: string;
  customerName: string;
  email: string;
  phone?: string;
  buildType: 'custom_builder' | 'prebuilt_enquiry' | 'help_me_choose';
  prebuiltName?: string;
  components?: Record<string, any>;
  totalEstimatedPrice?: number;
  useCase?: string;
  budget?: string;
  notes?: string;
  status: 'Received' | 'Under Review' | 'Quote Sent' | 'Order Confirmed' | 'Building' | 'Completed';
  createdAt: string;
}

export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  phone?: string;
  subject?: string;
  message: string;
  createdAt: string;
  replied: boolean;
}

export interface ShippingConfig {
  normalPrice: number;
  normalTimeframe: string;
  expressPrice: number;
  expressTimeframe: string;
}

export interface PcOrder {
  id: string;
  referenceNumber: string;
  customerUid?: string | null;
  customerName: string;
  email: string;
  phone: string;
  shippingAddress: {
    addressLine1: string;
    addressLine2?: string;
    suburb: string;
    state: string;
    postcode: string;
  };
  pcId: string;
  pcName: string;
  pcBasePrice: number;
  components: { name: string; category: string; price: number; included?: boolean; isCustomerSupplied?: boolean; partId?: string }[];
  buildService: {
    id: string;
    name: string;
    price: number;
    description: string;
  };
  subtotalBeforeDelivery: number;
  deliveryMethod: {
    id: 'pickup' | 'normal' | 'express';
    name: string;
    price: number;
    timeframe: string;
  };
  finalTotal: number;
  paymentMethod: 'card' | 'bank_transfer' | 'pickup_cash';
  paymentStatus?: 'Pending' | 'Paid' | 'Refunded';
  status: OrderStage;
  stageHistory: OrderStageEntry[];
  partsList: OrderPartItem[];
  orderTests: OrderTestRecord;
  notifications: CustomerNotification[];
  estimatedCompletionDate?: string;
  customerTracking?: {
    carrier: string;
    trackingNumber: string;
    trackingUrl?: string;
    dispatchedAt?: string;
  };
  createdAt: string;
  updatedAt: string;
  technicianNotes?: string;
  priceSnapshotLockedAt?: string;
}

export interface CheaperPriceRequest {
  id: string;
  referenceNumber: string;
  customerName: string;
  email: string;
  phone?: string;
  partId?: string;
  partName: string;
  category: string;
  centreComPrice: number;
  centreComUrl: string;
  competitorName: string;
  competitorUrl: string;
  competitorPrice: number;
  priceDelta: number;
  isBrandNew: boolean;
  isInStock: boolean;
  notes?: string;
  verificationOutcome: 'verified' | 'needs_review' | 'rejected';
  verificationReason: string;
  status: 'pending' | 'approved' | 'rejected' | 'more_info';
  approvedPriceAdjustment?: number;
  adminNotes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerSuppliedMotherboardRecord {
  id: string;
  referenceNumber: string;
  buildId?: string;
  customerName?: string;
  email?: string;
  sourceType: 'catalogue_conversion' | 'custom_entry';
  cataloguePartId?: string;
  brand: string;
  model: string;
  productUrl?: string;
  imageUrl?: string;
  conditionNotes?: string;
  researchedSpecs: {
    socket?: 'AM4' | 'AM5' | 'LGA1700' | 'LGA1851' | string;
    chipset?: string;
    ramType?: 'DDR4' | 'DDR5' | string;
    formFactor?: 'ATX' | 'Micro-ATX' | 'Mini-ITX' | string;
    memorySlots?: number;
    maxMemoryGb?: number;
    m2Slots?: number;
    sataPorts?: number;
    pcieX16Slots?: number;
    biosRequirements?: string;
    supportedGenerations?: string[];
    officialSourceUrl?: string;
    sourcesUsed: string[];
  };
  researchStatus: 'pending' | 'researching' | 'verified' | 'needs_info' | 'manual_review';
  compatibilityStatus: 'compatible' | 'warning' | 'incompatible' | 'unable_to_verify';
  compatibilityNotes: string[];
  currentBuildSummary?: {
    cpu?: string;
    ram?: string;
    case?: string;
    gpu?: string;
  };
  adminStatus: 'pending' | 'approved' | 'rejected' | 'inspection_passed' | 'inspection_failed';
  adminNotes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CallLogHistoryEntry {
  status: CallManagementStatus;
  note: string;
  timestamp: string;
  actor: string;
}

export interface CallLogRecord {
  id: string;
  customerName: string;
  phone: string;
  email?: string;
  relatedReference?: string;
  relatedType?: 'Repair' | 'Order' | 'Upgrade' | 'Enquiry' | 'Other';
  priority: 'Normal' | 'Urgent';
  status: CallManagementStatus;
  scheduledFor?: string | null;
  notes?: string;
  history: CallLogHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

export interface SmsLogRecord {
  id: string;
  recipientPhone: string;
  recipientName?: string;
  relatedReference?: string;
  message: string;
  triggerType: 'manual' | 'repair_confirmation' | 'status_change' | 'callback_reminder';
  status: 'sent' | 'failed' | 'blocked_opt_out' | 'unconfigured';
  providerSid?: string | null;
  errorMessage?: string | null;
  dedupeKey?: string | null;
  sentAt: string;
  sentBy: string;
}

export interface AppointmentRecord {
  id: string;
  customerName: string;
  customerEmail?: string;
  customerPhone?: string;
  serviceType: 'Repair Drop-off' | 'Collection' | 'PC Build Consultation' | 'Upgrade Assessment';
  relatedReference?: string;
  scheduledStart: string;
  scheduledEnd?: string;
  status: 'Scheduled' | 'Confirmed' | 'Completed' | 'Cancelled';
  notes?: string;
  googleCalendarEventId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DailyMonitorRunRecord {
  runId: string;
  melbourneDate: string; // YYYY-MM-DD in Australia/Melbourne
  triggeredAt: string;
  completedAt: string;
  triggerSource: 'daily_melbourne_scheduler' | 'vercel_cron' | 'admin_manual';
  status: 'completed' | 'completed_with_errors' | 'failed';
  totalChecked: number;
  succeededCount: number;
  changedCount: number;
  flaggedForReviewCount: number;
  failedCount: number;
  summary: string;
}

export interface PricingConfigurationState {
  schedule: DailyMonitorScheduleConfig;
  rules: PricingRuleConfig;
  updatedAt: string;
  updatedBy: string;
}

export interface GeminiAutomationConfig {
  selectedModel: string;
  autoApplyVerifiedMatches: boolean;
  lastTestedAt?: string | null;
  lastTestOk?: boolean | null;
  lastTestModel?: string | null;
  lastTestMessage?: string | null;
  lastTestError?: string | null;
  lastSuccessfulConnectedAt?: string | null;
  lastSuccessfulModel?: string | null;
  lastTestLatencyMs?: number | null;
  lastRunAt?: string | null;
  lastRunSummary?: string | null;
  updatedAt: string;
  updatedBy: string;
}

export type PrebuiltReviewStatus = 'approved' | 'pending_review' | 'changes_requested' | 'rejected';

export interface PrebuiltReviewChecklist {
  compatibilityVerified: boolean;
  pricingVerified: boolean;
  partsAvailabilityVerified: boolean;
  photosVerified: boolean;
}

export interface PrebuiltReviewRecord {
  prebuiltId: string;
  reviewStatus: PrebuiltReviewStatus;
  published: boolean;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNotes: string;
  reviewSource: 'manual_admin' | 'initial_verified_catalog';
  checklist: PrebuiltReviewChecklist;
  updatedAt: string;
}

export interface CustomPrebuiltDraft {
  id: string;
  name: string;
  tagline: string;
  shortDescription: string;
  tier: string;
  categoryTier: 'Budget' | 'Mid-range' | 'High performance' | 'Specialist';
  resolution: '1080p' | '1440p' | '1440p high refresh / 4K';
  useCaseTags: string[];
  description: string;
  targetAudience: string;
  partIds: {
    cpu: string;
    cooler: string;
    motherboard: string;
    gpu: string;
    ram: string;
    storage: string;
    case: string;
    psu: string;
    os: string;
  };
  features: string[];
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerProfileRecord {
  customerId?: string;
  uid?: string | null;
  email: string;
  displayName?: string;
  phone?: string;
  address?: string;
  suburb?: string;
  state?: string;
  postcode?: string;
  notes?: string;
  createdAt?: string;
  updatedAt: string;
}

export interface CustomerSavedBuildRecord {
  id: string;
  email: string;
  name: string;
  platform: 'AMD' | 'Intel' | null;
  partIds: Record<string, string>;
  partPrices?: Record<string, number>;
  extraStorageIds?: string[];
  fanItems?: Array<{ id: string; quantity: number }>;
  assemblyPackageId?: string;
  totalAud: number;
  createdAt: string;
  updatedAt: string;
}

export interface SecurityAuditLog {
  id: string;
  timestamp: string;
  actorEmail: string;
  action: string;
  target: string;
  outcome: 'allowed' | 'denied' | 'error';
  detail?: string;
}

export interface DatabaseSchema {
  reviews: Review[];
  repairRequests: RepairRequest[];
  upgradeRequests: UpgradeRequest[];
  customPcQuotes: CustomPcQuote[];
  contactMessages: ContactMessage[];
  pcOrders: PcOrder[];
  shippingConfig: ShippingConfig;
  assemblyPackages: AssemblyPackage[];
  notificationSettings: NotificationSettings;
  cheaperPriceRequests: CheaperPriceRequest[];
  customerSuppliedMotherboards: CustomerSuppliedMotherboardRecord[];
  gmailAuditLogs: GmailAuditLog[];
  callLogs: CallLogRecord[];
  smsLogs: SmsLogRecord[];
  smsOptOuts: string[];
  appointments: AppointmentRecord[];
  dailyMonitorRuns: DailyMonitorRunRecord[];
  pricingConfig: PricingConfigurationState;
  securityLogs: SecurityAuditLog[];
  customerProfiles: Record<string, CustomerProfileRecord>;
  customerSavedBuilds: CustomerSavedBuildRecord[];
  geminiAutomationConfig?: GeminiAutomationConfig;
  prebuiltReviews?: Record<string, PrebuiltReviewRecord>;
  customPrebuiltDrafts?: CustomPrebuiltDraft[];
}

export function buildOrderPartsFromComponents(
  orderId: string,
  components: Array<{ name: string; category: string; price: number; included?: boolean; isCustomerSupplied?: boolean; partId?: string }>,
  defaultStatus: OrderPartItem['status'] = 'Not Ordered'
): OrderPartItem[] {
  return components.map((comp, idx) => {
    const isSupplied = Boolean(comp.isCustomerSupplied);
    const isIncluded = Boolean(comp.included);
    return {
      id: `${orderId}-part-${idx + 1}`,
      name: comp.name,
      category: comp.category,
      partId: comp.partId,
      isCustomerSupplied: isSupplied,
      included: isIncluded,
      status: isSupplied ? 'Customer Supplied' : isIncluded ? 'Received' : defaultStatus,
      supplier: isSupplied ? 'Customer Supplied' : 'Centre Com',
      supplierOrderNumber: '',
      purchasePriceAUD: null,
      retailPriceAUD: comp.price,
      qtyRequired: 1,
      qtyReceived: isSupplied || isIncluded || defaultStatus === 'Received' ? 1 : 0,
      notes: ''
    };
  });
}

const initialData: DatabaseSchema = {
  reviews: [
    {
      id: 'rev-damiano-2026',
      name: 'Damiano',
      date: '27 August 2026',
      text: 'QTR was able to diagnose the problem, recover lost data and do so when other companies engaged for the same service could not. His technical acumen and customer service were fantastic and very reassuring!',
      approved: true,
      serviceType: 'Computer Repairs & Data Recovery'
    }
  ],
  repairRequests: [],
  upgradeRequests: [],
  customPcQuotes: [],
  contactMessages: [],
  pcOrders: [],
  shippingConfig: {
    normalPrice: 25.0,
    normalTimeframe: '3–5 business days',
    expressPrice: 49.0,
    expressTimeframe: '1–2 business days'
  },
  assemblyPackages: DEFAULT_ASSEMBLY_PACKAGES,
  notificationSettings: createDefaultNotificationSettings(),
  cheaperPriceRequests: [],
  customerSuppliedMotherboards: [],
  gmailAuditLogs: [],
  callLogs: [],
  smsLogs: [],
  smsOptOuts: [],
  appointments: [],
  dailyMonitorRuns: [],
  pricingConfig: {
    schedule: { ...DEFAULT_MELBOURNE_SCHEDULE },
    rules: { ...DEFAULT_PRICING_RULE_CONFIG },
    updatedAt: new Date().toISOString(),
    updatedBy: 'system'
  },
  securityLogs: [],
  customerProfiles: {},
  customerSavedBuilds: [],
  geminiAutomationConfig: {
    selectedModel: 'gemini-4-hydrogen',
    autoApplyVerifiedMatches: true,
    lastTestedAt: null,
    lastTestOk: null,
    lastTestModel: null,
    lastTestMessage: null,
    lastTestError: null,
    lastSuccessfulConnectedAt: null,
    lastSuccessfulModel: null,
    lastTestLatencyMs: null,
    lastRunAt: null,
    lastRunSummary: null,
    updatedAt: new Date().toISOString(),
    updatedBy: 'system'
  },
  prebuiltReviews: {},
  customPrebuiltDrafts: []
};

function migrateOrderRecord(order: any): PcOrder {
  const normalizedStatus = normalizeLegacyOrderStage(order.status || 'Order received');
  const stageHistory: OrderStageEntry[] = Array.isArray(order.stageHistory) && order.stageHistory.length > 0
    ? order.stageHistory
    : [{ stage: normalizedStatus, confirmedAt: order.createdAt || new Date().toISOString(), confirmedBy: 'System' }];
  const partsList: OrderPartItem[] = Array.isArray(order.partsList) && order.partsList.length > 0
    ? order.partsList
    : buildOrderPartsFromComponents(
        order.id,
        Array.isArray(order.components) ? order.components : [],
        normalizedStatus === 'All parts received' || normalizedStatus === 'Completed or collected' ? 'Received' : 'Not Ordered'
      );
  const emptyTests = createEmptyOrderTests();
  const orderTests: OrderTestRecord = order.orderTests
    ? {
        ...emptyTests,
        ...order.orderTests,
        benchmarks: {
          payday2Low: { ...emptyTests.benchmarks.payday2Low, ...(order.orderTests.benchmarks?.payday2Low || {}) },
          fortniteMedium: { ...emptyTests.benchmarks.fortniteMedium, ...(order.orderTests.benchmarks?.fortniteMedium || {}) },
          rdr2Maximum: { ...emptyTests.benchmarks.rdr2Maximum, ...(order.orderTests.benchmarks?.rdr2Maximum || {}) }
        }
      }
    : emptyTests;

  return {
    ...order,
    paymentStatus: order.paymentStatus || 'Pending',
    status: normalizedStatus,
    stageHistory,
    partsList,
    orderTests,
    notifications: Array.isArray(order.notifications) ? order.notifications : [],
    priceSnapshotLockedAt: order.priceSnapshotLockedAt || order.createdAt
  };
}

export function initDatabase(): DatabaseSchema {
  getWritableDataDir();
  const readFile = getReadableDataPath('db.json');
  const writeFile = getWritableDataPath('db.json');

  if (!fs.existsSync(readFile)) {
    try {
      fs.writeFileSync(writeFile, JSON.stringify(initialData, null, 2), 'utf-8');
    } catch {
      // Ignore write error in strictly ephemeral check
    }
    return initialData;
  }

  try {
    const raw = fs.readFileSync(readFile, 'utf-8');
    const parsed = JSON.parse(raw);
    const merged: DatabaseSchema = {
      reviews: (parsed.reviews || initialData.reviews).map((r: any) => {
        if (r?.id === 'rev-damiano-2026' && r?.rating === 5) {
          const { rating: _ignored, ...rest } = r;
          return rest;
        }
        return r;
      }),
      repairRequests: (parsed.repairRequests || initialData.repairRequests).map((r: any) => ({
        ...r,
        status: normalizeRepairStage(r.status)
      })),
      upgradeRequests: parsed.upgradeRequests || initialData.upgradeRequests,
      customPcQuotes: parsed.customPcQuotes || [],
      contactMessages: parsed.contactMessages || [],
      pcOrders: (parsed.pcOrders || initialData.pcOrders).map(migrateOrderRecord),
      shippingConfig: parsed.shippingConfig || initialData.shippingConfig,
      assemblyPackages: Array.isArray(parsed.assemblyPackages) && parsed.assemblyPackages.length > 0
        ? parsed.assemblyPackages
        : DEFAULT_ASSEMBLY_PACKAGES,
      notificationSettings: parsed.notificationSettings || createDefaultNotificationSettings(),
      cheaperPriceRequests: parsed.cheaperPriceRequests || initialData.cheaperPriceRequests,
      customerSuppliedMotherboards: parsed.customerSuppliedMotherboards || [],
      gmailAuditLogs: Array.isArray(parsed.gmailAuditLogs) ? parsed.gmailAuditLogs : [],
      callLogs: Array.isArray(parsed.callLogs) ? parsed.callLogs : [],
      smsLogs: Array.isArray(parsed.smsLogs) ? parsed.smsLogs : [],
      smsOptOuts: Array.isArray(parsed.smsOptOuts) ? parsed.smsOptOuts : [],
      appointments: Array.isArray(parsed.appointments) ? parsed.appointments : [],
      dailyMonitorRuns: Array.isArray(parsed.dailyMonitorRuns) ? parsed.dailyMonitorRuns : [],
      pricingConfig: parsed.pricingConfig || initialData.pricingConfig,
      securityLogs: Array.isArray(parsed.securityLogs) ? parsed.securityLogs : [],
      customerProfiles: parsed.customerProfiles && typeof parsed.customerProfiles === 'object' ? parsed.customerProfiles : {},
      customerSavedBuilds: Array.isArray(parsed.customerSavedBuilds) ? parsed.customerSavedBuilds : [],
      geminiAutomationConfig:
        parsed.geminiAutomationConfig && typeof parsed.geminiAutomationConfig === 'object'
          ? parsed.geminiAutomationConfig
          : initialData.geminiAutomationConfig,
      prebuiltReviews:
        parsed.prebuiltReviews && typeof parsed.prebuiltReviews === 'object'
          ? parsed.prebuiltReviews
          : {},
      customPrebuiltDrafts: Array.isArray(parsed.customPrebuiltDrafts) ? parsed.customPrebuiltDrafts : []
    };
    return merged;
  } catch (err) {
    console.error('Failed to parse db.json, recreating with initial data', err);
    try {
      fs.writeFileSync(writeFile, JSON.stringify(initialData, null, 2), 'utf-8');
    } catch {}
    return initialData;
  }
}

export function readDatabase(): DatabaseSchema {
  return initDatabase();
}

export function writeDatabase(data: DatabaseSchema): void {
  getWritableDataDir();
  const dbFile = getWritableDataPath('db.json');
  const tempFile = `${dbFile}.tmp.${Date.now()}`;
  fs.writeFileSync(tempFile, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tempFile, dbFile);
}

export function appendSecurityLog(entry: Omit<SecurityAuditLog, 'id' | 'timestamp'>): void {
  try {
    const db = readDatabase();
    db.securityLogs = db.securityLogs || [];
    db.securityLogs.unshift({
      id: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: new Date().toISOString(),
      ...entry
    });
    db.securityLogs = db.securityLogs.slice(0, 250);
    writeDatabase(db);
  } catch {
    // Non-fatal audit log failure
  }
}
