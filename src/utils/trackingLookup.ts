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

export async function computePublicRepairRefHash(referenceNumber: string): Promise<string> {
  const input = `repair_ref_only:${normalizeTrackingRef(referenceNumber)}`;
  const encoded = new TextEncoder().encode(input);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SubtleCrypto is unavailable to hash public repair reference key.');
  }
  const digest = await subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function computeCustomerId(email: string): Promise<string> {
  const norm = normalizeTrackingEmail(email);
  if (!norm) {
    throw new Error('Valid customer email is required to compute customerId.');
  }
  const input = `qtr_customer:${norm}`;
  const encoded = new TextEncoder().encode(input);
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('Web Crypto SubtleCrypto is unavailable to hash customer ID.');
  }
  const digest = await subtle.digest('SHA-256', encoded);
  const hex = Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `cust-${hex.slice(0, 20)}`;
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

export function buildPublicRepairStatusFromRepair(
  repair: any,
  refHash: string
): Record<string, any> {
  const now = repair.createdAt || new Date().toISOString();
  const updatedAt = repair.updatedAt || now;
  const rawHistory = Array.isArray(repair.stageHistory) ? repair.stageHistory : [];
  const rawUpdates = Array.isArray(repair.customerUpdates) ? repair.customerUpdates : [];
  const rawParts = Array.isArray(repair.partsRequired) ? repair.partsRequired : [];

  return stripUndefinedDeep({
    refHash,
    recordType: 'repair',
    referenceNumber: String(repair.referenceNumber || repair.id || '').trim().slice(0, 40),
    deviceType: String(repair.deviceType || 'Device').slice(0, 60),
    manufacturerAndModel: String(repair.manufacturerAndModel || 'Not specified').slice(0, 200),
    repairCategory: String(repair.repairCategory || 'Workshop Repair').slice(0, 120),
    serviceSpeed: repair.serviceSpeed === 'Express' ? 'Express' : 'Regular',
    status: normalizeRepairStage(repair.status),
    estimatedCompletion: repair.estimatedCompletion || repair.estimatedCompletionDate || null,
    stageHistory: rawHistory.map((h: any) => ({
      stage: normalizeRepairStage(h?.stage),
      updatedAt: String(h?.updatedAt || updatedAt),
      ...(typeof h?.note === 'string' && h.note ? { note: h.note.slice(0, 240) } : {})
    })),
    customerUpdates: rawUpdates.map((u: any) => ({
      id: String(u?.id || ''),
      message: String(u?.message || '').slice(0, 500),
      createdAt: String(u?.createdAt || updatedAt),
      author: String(u?.author || 'QTR Technician').slice(0, 80)
    })),
    partsRequired: rawParts.map((p: any) => ({
      name: String(p?.name || 'Part').slice(0, 120),
      status: String(p?.status || 'Pending').slice(0, 40),
      eta: p?.eta ? String(p.eta).slice(0, 60) : null
    })),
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

export interface CustomerProfileFields {
  customerId?: string;
  uid?: string | null;
  email: string;
  displayName?: string;
  fullName?: string;
  name?: string;
  phone?: string;
  address?: string;
  suburb?: string;
  state?: string;
  postcode?: string;
  notes?: string;
  source?: string;
  createdAt?: string;
  updatedAt?: string;
}

export function buildCustomerFirestoreRecord(
  params: CustomerProfileFields & { customerId: string },
  existing?: Partial<CustomerProfileFields> | null,
  options?: { overwriteEmpty?: boolean }
): Record<string, any> {
  const email = normalizeTrackingEmail(params.email || existing?.email || '');
  const now = new Date().toISOString();
  const overwrite = Boolean(options?.overwriteEmpty);
  const incomingName = String(
    params.fullName ?? params.displayName ?? params.name ?? ''
  ).trim();
  const existingName = String(
    existing?.fullName ?? existing?.displayName ?? existing?.name ?? ''
  ).trim();
  const fullName = (overwrite ? incomingName || existingName : incomingName || existingName || email.split('@')[0] || 'Customer').slice(0, 120);

  const resolveStr = (incoming?: string | null, prev?: string | null, max = 200, fallback = '') => {
    const nextVal = incoming !== undefined && incoming !== null ? String(incoming).trim() : undefined;
    const prevVal = prev !== undefined && prev !== null ? String(prev).trim() : '';
    if (overwrite && nextVal !== undefined) return nextVal.slice(0, max);
    if (nextVal && nextVal.length > 0) return nextVal.slice(0, max);
    if (prevVal && prevVal.length > 0) return prevVal.slice(0, max);
    return fallback;
  };

  return stripUndefinedDeep({
    customerId: String(params.customerId || existing?.customerId || '').trim().slice(0, 80),
    uid: params.uid !== undefined ? params.uid : existing?.uid ?? null,
    email,
    fullName,
    displayName: fullName,
    phone: resolveStr(params.phone, existing?.phone, 40, ''),
    address: resolveStr(params.address, existing?.address, 240, ''),
    suburb: resolveStr(params.suburb, existing?.suburb, 80, ''),
    state: resolveStr(params.state, existing?.state, 20, 'VIC'),
    postcode: resolveStr(params.postcode, existing?.postcode, 12, ''),
    notes: resolveStr(params.notes, existing?.notes, 2000, ''),
    source: resolveStr(params.source, existing?.source, 60, 'website'),
    createdAt: String(existing?.createdAt || params.createdAt || now),
    updatedAt: String(params.updatedAt || now)
  });
}

export function pickNewestCustomerProfile<T extends Partial<CustomerProfileFields>>(
  candidates: Array<T | null | undefined>
): CustomerProfileFields {
  const valid = candidates.filter((c): c is T => Boolean(c && (c.email || c.displayName || c.fullName || c.name)));
  if (valid.length === 0) {
    return {
      email: '',
      displayName: '',
      phone: '',
      address: '',
      suburb: '',
      state: 'VIC',
      postcode: '',
      notes: '',
      updatedAt: ''
    };
  }
  const sorted = [...valid].sort((a, b) => getRecordTimestampMs(a) - getRecordTimestampMs(b));
  const merged: CustomerProfileFields = {
    email: '',
    displayName: '',
    phone: '',
    address: '',
    suburb: '',
    state: 'VIC',
    postcode: '',
    notes: '',
    createdAt: '',
    updatedAt: ''
  };
  for (const item of sorted) {
    if (item.customerId) merged.customerId = item.customerId;
    if (item.uid) merged.uid = item.uid;
    if (item.email) merged.email = normalizeTrackingEmail(item.email);
    const name = item.displayName ?? item.fullName ?? item.name;
    if (name !== undefined && String(name).trim()) merged.displayName = String(name).trim();
    if (item.phone !== undefined) merged.phone = String(item.phone).trim();
    if (item.address !== undefined) merged.address = String(item.address).trim();
    if (item.suburb !== undefined) merged.suburb = String(item.suburb).trim();
    if (item.state !== undefined && String(item.state).trim()) merged.state = String(item.state).trim();
    if (item.postcode !== undefined) merged.postcode = String(item.postcode).trim();
    if (item.notes !== undefined) merged.notes = String(item.notes).trim();
    if (item.createdAt && (!merged.createdAt || Date.parse(item.createdAt) < Date.parse(merged.createdAt))) {
      merged.createdAt = item.createdAt;
    }
    if (item.updatedAt) merged.updatedAt = item.updatedAt;
  }
  return merged;
}

export function mergeCustomerDirectoryRecords(
  primary: Array<Record<string, any>>,
  secondary: Array<Record<string, any>>
): Array<Record<string, any>> {
  const byEmail = new Map<string, Record<string, any>>();
  const ingest = (raw: Record<string, any>) => {
    const email = normalizeTrackingEmail(raw?.email || '');
    if (!email || !email.includes('@')) return;
    const existing = byEmail.get(email);
    if (!existing) {
      byEmail.set(email, {
        ...raw,
        email,
        name: String(raw.name || raw.fullName || raw.displayName || email),
        phone: String(raw.phone || ''),
        address: String(raw.address || ''),
        suburb: String(raw.suburb || ''),
        state: String(raw.state || ''),
        postcode: String(raw.postcode || ''),
        notes: String(raw.notes || ''),
        totalOrders: Number(raw.totalOrders || 0),
        totalSpentAUD: Number(raw.totalSpentAUD || 0),
        totalRepairs: Number(raw.totalRepairs || 0),
        totalUpgrades: Number(raw.totalUpgrades || 0),
        totalQuotes: Number(raw.totalQuotes || 0),
        totalMessages: Number(raw.totalMessages || 0),
        references: Array.isArray(raw.references) ? raw.references : []
      });
      return;
    }
    const existingMs = getRecordTimestampMs(existing);
    const incomingMs = getRecordTimestampMs(raw);
    const newer = incomingMs >= existingMs ? raw : existing;
    const older = incomingMs >= existingMs ? existing : raw;

    const mergedRefsMap = new Map<string, any>();
    for (const ref of [...(older.references || []), ...(newer.references || [])]) {
      const refKey = String(ref?.referenceNumber || ref?.id || '');
      if (refKey) mergedRefsMap.set(refKey, ref);
    }

    byEmail.set(email, {
      ...older,
      ...newer,
      customerId: newer.customerId || older.customerId,
      uid: newer.uid || older.uid || null,
      email,
      name: String(newer.name || newer.fullName || newer.displayName || older.name || email),
      phone: newer.phone !== undefined && String(newer.phone).trim() !== '' ? String(newer.phone) : String(older.phone || ''),
      address: newer.address !== undefined && String(newer.address).trim() !== '' ? String(newer.address) : String(older.address || ''),
      suburb: newer.suburb !== undefined && String(newer.suburb).trim() !== '' ? String(newer.suburb) : String(older.suburb || ''),
      state: newer.state !== undefined && String(newer.state).trim() !== '' ? String(newer.state) : String(older.state || ''),
      postcode: newer.postcode !== undefined && String(newer.postcode).trim() !== '' ? String(newer.postcode) : String(older.postcode || ''),
      notes: newer.notes !== undefined && String(newer.notes).trim() !== '' ? String(newer.notes) : String(older.notes || ''),
      totalOrders: Math.max(Number(existing.totalOrders || 0), Number(raw.totalOrders || 0)),
      totalSpentAUD: Math.max(Number(existing.totalSpentAUD || 0), Number(raw.totalSpentAUD || 0)),
      totalRepairs: Math.max(Number(existing.totalRepairs || 0), Number(raw.totalRepairs || 0)),
      totalUpgrades: Math.max(Number(existing.totalUpgrades || 0), Number(raw.totalUpgrades || 0)),
      totalQuotes: Math.max(Number(existing.totalQuotes || 0), Number(raw.totalQuotes || 0)),
      totalMessages: Math.max(Number(existing.totalMessages || 0), Number(raw.totalMessages || 0)),
      lastActivityAt:
        String(newer.lastActivityAt || '') > String(older.lastActivityAt || '')
          ? newer.lastActivityAt
          : older.lastActivityAt,
      references: Array.from(mergedRefsMap.values())
    });
  };
  secondary.forEach(ingest);
  primary.forEach(ingest);
  return Array.from(byEmail.values()).sort((a, b) =>
    String(b.lastActivityAt || b.updatedAt || '').localeCompare(String(a.lastActivityAt || a.updatedAt || ''))
  );
}
