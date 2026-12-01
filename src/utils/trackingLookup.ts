import { normalizeRepairStage } from '../../server/orderLogic.ts';

export function normalizeTrackingRef(ref: string): string {
  return String(ref || '').trim().toLowerCase();
}

export function normalizeTrackingEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

export async function computeTrackingLookupHash(
  referenceNumber: string,
  email: string
): Promise<string> {
  const input = `${normalizeTrackingRef(referenceNumber)}:${normalizeTrackingEmail(email)}`;
  const encoded = new TextEncoder().encode(input);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SubtleCrypto is unavailable to hash tracking lookup key.');
  }
  const digest = await subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function stripUndefinedDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => stripUndefinedDeep(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(value as Record<string, any>)) {
      if (v !== undefined) {
        out[k] = stripUndefinedDeep(v);
      }
    }
    return out as T;
  }
  return value;
}

export function buildRepairFirestoreRecord(params: {
  referenceNumber: string;
  customerUid: string | null;
  lookupHash: string;
  customerName: string;
  email: string;
  phone?: string;
  preferredContactMethod?: 'Email' | 'Phone' | 'SMS';
  smsOptIn?: boolean;
  deviceType: string;
  manufacturerAndModel?: string;
  operatingSystem?: string;
  repairCategory: string;
  problemDescription: string;
  symptoms?: string;
  turnsOn?: 'Yes' | 'No' | 'Intermittent';
  importantDataAffected?: 'Yes' | 'No' | 'Not sure';
  serviceSpeed?: 'Regular' | 'Express';
  expressFee?: number;
  additionalNotes?: string;
  attachmentFileName?: string | null;
  confirmationEmailStatus?: string;
  createdAt?: string;
  updatedAt?: string;
  technicianNotes?: string;
  estimatedCompletion?: string | null;
}) {
  const now = params.createdAt || new Date().toISOString();
  const updatedAt = params.updatedAt || now;
  const ref = String(params.referenceNumber).trim();

  return stripUndefinedDeep({
    id: ref,
    referenceNumber: ref,
    customerUid: params.customerUid ?? null,
    lookupHash: params.lookupHash,
    customerName: String(params.customerName || '').trim().slice(0, 120),
    email: normalizeTrackingEmail(params.email),
    phone: params.phone ? String(params.phone).trim().slice(0, 40) : null,
    preferredContactMethod: params.preferredContactMethod || 'Email',
    smsOptIn: Boolean(params.smsOptIn),
    deviceType: String(params.deviceType || '').trim().slice(0, 60),
    manufacturerAndModel: String(params.manufacturerAndModel || 'Not specified').trim().slice(0, 200),
    operatingSystem: String(params.operatingSystem || 'Not sure').trim().slice(0, 60),
    repairCategory: String(params.repairCategory || '').trim().slice(0, 120),
    problemDescription: String(params.problemDescription || '').trim().slice(0, 3000),
    symptoms: params.symptoms ? String(params.symptoms).trim() : '',
    turnsOn: params.turnsOn || 'Yes',
    importantDataAffected: params.importantDataAffected || 'Not sure',
    serviceSpeed: params.serviceSpeed === 'Express' ? 'Express' : 'Regular',
    expressFee: Number(params.expressFee ?? (params.serviceSpeed === 'Express' ? 15 : 0)),
    additionalNotes: params.additionalNotes ? String(params.additionalNotes).trim().slice(0, 1000) : '',
    status: 'Received',
    stageHistory: [
      {
        stage: 'Received',
        updatedAt: now,
        note: 'Repair request lodged online.'
      }
    ],
    customerUpdates: [],
    repairQuote: null,
    partsRequired: [],
    collectionDetails: { method: 'Pending' },
    technicianNotes: String(params.technicianNotes || 'Request logged into QTR repair management queue.').slice(0, 2000),
    privateAdminNotes: '',
    estimatedCompletion: params.estimatedCompletion || null,
    callbackScheduledAt: null,
    attachmentFileName: params.attachmentFileName || null,
    confirmationEmailStatus: params.confirmationEmailStatus || 'pending_dispatch',
    createdAt: now,
    updatedAt
  });
}

export function buildTrackingLookupFromRepair(
  repair: any,
  lookupHash: string
): Record<string, any> {
  const now = repair.createdAt || new Date().toISOString();
  const updatedAt = repair.updatedAt || now;
  return stripUndefinedDeep({
    lookupHash,
    recordType: 'repair',
    referenceNumber: String(repair.referenceNumber),
    customerName: String(repair.customerName || '').slice(0, 120),
    deviceType: String(repair.deviceType || '').slice(0, 60),
    manufacturerAndModel: String(repair.manufacturerAndModel || 'Not specified').slice(0, 200),
    operatingSystem: String(repair.operatingSystem || 'Unspecified').slice(0, 60),
    repairCategory: String(repair.repairCategory || '').slice(0, 120),
    problemDescription: String(repair.problemDescription || '').slice(0, 3000),
    serviceSpeed: repair.serviceSpeed === 'Express' ? 'Express' : 'Regular',
    status: normalizeRepairStage(repair.status),
    technicianNotes: repair.technicianNotes ? String(repair.technicianNotes).slice(0, 2000) : '',
    estimatedCompletion: repair.estimatedCompletion || repair.estimatedCompletionDate || null,
    stageHistory: Array.isArray(repair.stageHistory) ? repair.stageHistory : [],
    customerUpdates: Array.isArray(repair.customerUpdates) ? repair.customerUpdates : [],
    partsRequired: Array.isArray(repair.partsRequired) ? repair.partsRequired : [],
    collectionDetails: repair.collectionDetails || null,
    repairQuote: repair.repairQuote ?? null,
    attachmentFileName: repair.attachmentFileName || repair.attachment?.fileName || null,
    createdAt: now,
    updatedAt
  });
}

export function buildOrderFirestoreRecord(params: {
  order: any;
  customerUid: string | null;
  lookupHash: string;
}): Record<string, any> {
  const o = params.order || {};
  const now = o.createdAt || new Date().toISOString();
  return stripUndefinedDeep({
    id: String(o.id),
    referenceNumber: String(o.referenceNumber),
    customerUid: params.customerUid ?? null,
    lookupHash: params.lookupHash,
    customerName: String(o.customerName || '').slice(0, 120),
    email: normalizeTrackingEmail(o.email),
    phone: o.phone ? String(o.phone).slice(0, 40) : '',
    shippingAddress: o.shippingAddress || null,
    pcId: String(o.pcId || 'custom-pc-build').slice(0, 128),
    pcName: String(o.pcName || 'Custom PC Order').slice(0, 200),
    pcBasePrice: Number(o.pcBasePrice || 0),
    components: Array.isArray(o.components) ? o.components : [],
    buildService: o.buildService || { id: 'minimum', name: 'Assembly', price: 0, description: '' },
    subtotalBeforeDelivery: Number(o.subtotalBeforeDelivery || 0),
    deliveryMethod: o.deliveryMethod || { id: 'pickup', name: 'Pick up', price: 0, timeframe: '' },
    finalTotal: Number(o.finalTotal || 0),
    paymentMethod: o.paymentMethod || 'card',
    paymentStatus: o.paymentStatus || 'Pending',
    status: o.status || 'Order received',
    stageHistory: Array.isArray(o.stageHistory) ? o.stageHistory : [],
    partsList: Array.isArray(o.partsList) ? o.partsList : [],
    orderTests: o.orderTests || null,
    notifications: Array.isArray(o.notifications) ? o.notifications : [],
    estimatedCompletionDate: o.estimatedCompletionDate || null,
    customerTracking: o.customerTracking || null,
    technicianNotes: o.technicianNotes ? String(o.technicianNotes).slice(0, 2000) : '',
    priceSnapshotLockedAt: o.priceSnapshotLockedAt || now,
    createdAt: now,
    updatedAt: o.updatedAt || now
  });
}

export function buildTrackingLookupFromOrder(
  order: any,
  lookupHash: string
): Record<string, any> {
  const now = order.createdAt || new Date().toISOString();
  return stripUndefinedDeep({
    lookupHash,
    recordType: 'pc_order',
    referenceNumber: String(order.referenceNumber),
    customerName: String(order.customerName || '').slice(0, 120),
    pcName: String(order.pcName || 'Custom PC Order').slice(0, 200),
    finalTotal: Number(order.finalTotal || 0),
    buildService: order.buildService || null,
    deliveryMethod: order.deliveryMethod || null,
    status: String(order.status || 'Order received'),
    estimatedCompletion: order.estimatedCompletionDate || null,
    stageHistory: Array.isArray(order.stageHistory) ? order.stageHistory : [],
    customerTracking: order.customerTracking || null,
    technicianNotes: order.technicianNotes ? String(order.technicianNotes).slice(0, 2000) : '',
    createdAt: now,
    updatedAt: order.updatedAt || now
  });
}

function getRecordTimestampMs(rec: any): number {
  const raw = rec?.updatedAt || rec?.createdAt || '';
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : 0;
}

export function mergeRecordsByReference<T extends Record<string, any>>(
  primary: T[],
  secondary: T[]
): T[] {
  const byKey = new Map<string, T>();
  const ingest = (item: T) => {
    if (!item) return;
    const key = String(item.referenceNumber || item.id || '').trim().toUpperCase();
    if (!key) return;
    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, item);
      return;
    }
    const existingMs = getRecordTimestampMs(existing);
    const incomingMs = getRecordTimestampMs(item);
    if (incomingMs >= existingMs) {
      byKey.set(key, { ...existing, ...item });
    } else {
      byKey.set(key, { ...item, ...existing });
    }
  };
  secondary.forEach(ingest);
  primary.forEach(ingest);
  return Array.from(byKey.values()).sort((a, b) => {
    const aMs = Date.parse(a?.createdAt || a?.updatedAt || '') || 0;
    const bMs = Date.parse(b?.createdAt || b?.updatedAt || '') || 0;
    return bMs - aMs;
  });
}
