import crypto from 'node:crypto';
import {
  type DatabaseSchema,
  type CustomerProfileRecord,
  type CustomerSavedBuildRecord,
  buildCustomerSafeOrderDto,
  buildCustomerSafeRepairDto,
  normalizeRepairStage
} from './db.ts';

export function computeCustomerIdServer(email: string): string {
  const normalized = String(email || '').trim().toLowerCase();
  const digest = crypto.createHash('sha256').update(`qtr_customer:${normalized}`).digest('hex');
  return `cust-${digest.slice(0, 20)}`;
}

export interface CustomerAccountOverview {
  email: string;
  profile: CustomerProfileRecord;
  orders: ReturnType<typeof buildCustomerSafeOrderDto>[];
  repairs: ReturnType<typeof buildCustomerSafeRepairDto>[];
  upgrades: Array<{
    id: string;
    referenceNumber: string;
    deviceType: string;
    manufacturerAndModel: string;
    desiredUpgrades: string[];
    serviceSpeed: string;
    status: string;
    createdAt: string;
    updatedAt: string;
  }>;
  quotes: Array<{
    id: string;
    referenceNumber: string;
    buildType: string;
    prebuiltName?: string;
    totalEstimatedPrice?: number;
    status: string;
    createdAt: string;
  }>;
  savedBuilds: CustomerSavedBuildRecord[];
  notifications: Array<{
    id: string;
    sourceType: 'order' | 'repair';
    referenceNumber: string;
    title: string;
    message: string;
    createdAt: string;
  }>;
}

export function buildCustomerAccountOverview(
  db: DatabaseSchema,
  verifiedEmail: string,
  fallbackDisplayName?: string
): CustomerAccountOverview {
  const email = verifiedEmail.trim().toLowerCase();
  const customerId = computeCustomerIdServer(email);

  const existingProfile = db.customerProfiles?.[email];
  const matchedOrder = (db.pcOrders || []).find(
    (o) => (o.email || '').trim().toLowerCase() === email
  );
  const matchedRepair = (db.repairRequests || []).find(
    (r) => (r.email || '').trim().toLowerCase() === email
  );

  const orderStreet =
    matchedOrder?.shippingAddress?.addressLine1 &&
    matchedOrder.shippingAddress.addressLine1 !== 'Workshop Pick-up'
      ? matchedOrder.shippingAddress.addressLine1
      : '';
  const orderSuburb =
    matchedOrder?.shippingAddress?.suburb &&
    matchedOrder.shippingAddress.suburb !== 'Local Pick-up'
      ? matchedOrder.shippingAddress.suburb
      : '';

  const profile: CustomerProfileRecord = {
    customerId: existingProfile?.customerId || customerId,
    uid: existingProfile?.uid ?? null,
    email,
    displayName:
      existingProfile?.displayName ||
      matchedOrder?.customerName ||
      matchedRepair?.customerName ||
      fallbackDisplayName ||
      email.split('@')[0],
    phone: existingProfile?.phone || matchedOrder?.phone || matchedRepair?.phone || '',
    address: existingProfile?.address ?? orderStreet,
    suburb: existingProfile?.suburb ?? orderSuburb,
    state: existingProfile?.state || matchedOrder?.shippingAddress?.state || 'VIC',
    postcode: existingProfile?.postcode ?? (matchedOrder?.shippingAddress?.postcode && matchedOrder.shippingAddress.postcode !== '0000' ? matchedOrder.shippingAddress.postcode : ''),
    notes: existingProfile?.notes || '',
    createdAt: existingProfile?.createdAt || matchedOrder?.createdAt || matchedRepair?.createdAt || new Date().toISOString(),
    updatedAt: existingProfile?.updatedAt || new Date().toISOString()
  };

  const orders = (db.pcOrders || [])
    .filter((o) => (o.email || '').trim().toLowerCase() === email)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map((o) => buildCustomerSafeOrderDto(o));

  const repairs = (db.repairRequests || [])
    .filter((r) => (r.email || '').trim().toLowerCase() === email)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map((r) => buildCustomerSafeRepairDto(r, { accessVia: 'email_verified' }));

  const upgrades = (db.upgradeRequests || [])
    .filter((u) => (u.email || '').trim().toLowerCase() === email)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map((u) => ({
      id: u.id,
      referenceNumber: u.referenceNumber,
      deviceType: u.deviceType,
      manufacturerAndModel: u.manufacturerAndModel,
      desiredUpgrades: u.desiredUpgrades || [],
      serviceSpeed: u.serviceSpeed,
      status: normalizeRepairStage(u.status),
      createdAt: u.createdAt,
      updatedAt: u.updatedAt
    }));

  const quotes = (db.customPcQuotes || [])
    .filter((q) => (q.email || '').trim().toLowerCase() === email)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .map((q) => ({
      id: q.id,
      referenceNumber: q.referenceNumber,
      buildType: q.buildType,
      prebuiltName: q.prebuiltName,
      totalEstimatedPrice: q.totalEstimatedPrice,
      status: q.status,
      createdAt: q.createdAt
    }));

  const savedBuilds = (db.customerSavedBuilds || [])
    .filter((b) => (b.email || '').trim().toLowerCase() === email)
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

  const notifications: CustomerAccountOverview['notifications'] = [];
  for (const ord of (db.pcOrders || []).filter((o) => (o.email || '').trim().toLowerCase() === email)) {
    for (const n of ord.notifications || []) {
      notifications.push({
        id: n.id,
        sourceType: 'order',
        referenceNumber: ord.referenceNumber,
        title: n.subject,
        message: n.body || n.title,
        createdAt: n.sentAt
      });
    }
  }
  for (const rep of (db.repairRequests || []).filter((r) => (r.email || '').trim().toLowerCase() === email)) {
    for (const upd of rep.customerUpdates || []) {
      notifications.push({
        id: upd.id,
        sourceType: 'repair',
        referenceNumber: rep.referenceNumber,
        title: `Repair Update — ${normalizeRepairStage(rep.status)}`,
        message: upd.message,
        createdAt: upd.createdAt
      });
    }
  }
  notifications.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  return {
    email,
    profile,
    orders,
    repairs,
    upgrades,
    quotes,
    savedBuilds,
    notifications
  };
}
