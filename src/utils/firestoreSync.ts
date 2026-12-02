import { GoogleAuthProvider, signInWithPopup, signOut, type User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  query,
  setDoc,
  where,
  writeBatch
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from '../firebase.ts';
import {
  buildOrderFirestoreRecord,
  buildRepairFirestoreRecord,
  buildTrackingLookupFromOrder,
  buildTrackingLookupFromRepair,
  computeTrackingLookupHash,
  mergeRecordsByReference,
  normalizeTrackingEmail,
  normalizeTrackingRef,
  stripUndefinedDeep
} from './trackingLookup.ts';

export const ADMIN_EMAIL = 'n10a.yt@gmail.com';
const NORMALIZED_ADMIN_EMAIL = ADMIN_EMAIL.trim().toLowerCase();

/**
 * Signs in with a real Google/Firebase session.
 *
 * The server independently verifies the Firebase ID token, so this client-side
 * check is only an early access gate and is not the security boundary.
 */
export async function signInAdminForFirestore() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });

  const credential = await signInWithPopup(auth, provider);
  const user = credential.user;
  const email = (user.email || '').trim().toLowerCase();
  const verified = user.emailVerified;

  // Do not leave an unauthorized account signed in on this browser.
  if (!verified || email !== NORMALIZED_ADMIN_EMAIL) {
    await signOut(auth);
  }

  return {
    email: user.email || '',
    verified,
    user
  };
}

export async function signOutAdminFromFirestore(): Promise<void> {
  await signOut(auth);
}

export function isFirebaseAdminSignedIn(): boolean {
  const user = auth.currentUser;
  return Boolean(
    user &&
      user.emailVerified &&
      (user.email || '').trim().toLowerCase() === NORMALIZED_ADMIN_EMAIL
  );
}

// ==========================================
// 1. CUSTOMER PROFILE SYNC (/users/{uid})
// ==========================================

export async function upsertUserProfileToFirestore(
  user: User,
  overrides?: {
    displayName?: string;
    phone?: string;
    suburb?: string;
    state?: string;
    postcode?: string;
  }
): Promise<void> {
  if (!user?.uid || !user.email) return;
  const path = `users/${user.uid}`;
  const docRef = doc(db, 'users', user.uid);
  try {
    const existingSnap = await getDoc(docRef);
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const now = new Date().toISOString();
    const payload = stripUndefinedDeep({
      uid: user.uid,
      email: normalizeTrackingEmail(user.email),
      displayName: String(
        overrides?.displayName ?? existingData?.displayName ?? user.displayName ?? ''
      )
        .trim()
        .slice(0, 120),
      phone: String(overrides?.phone ?? existingData?.phone ?? '')
        .trim()
        .slice(0, 40),
      suburb: String(overrides?.suburb ?? existingData?.suburb ?? '')
        .trim()
        .slice(0, 80),
      state: String(overrides?.state ?? existingData?.state ?? 'VIC')
        .trim()
        .slice(0, 20),
      postcode: String(overrides?.postcode ?? existingData?.postcode ?? '')
        .trim()
        .slice(0, 12),
      createdAt: String(existingData?.createdAt || now),
      updatedAt: now
    });
    await setDoc(docRef, payload);
  } catch (err) {
    console.warn(`Firestore profile sync warning (${path}):`, err);
  }
}

// ==========================================
// 2. REPAIR REQUEST PERSISTENCE (/repairs & /trackingLookup)
// ==========================================

export async function saveRepairToFirestore(params: {
  referenceNumber: string;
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
  customerUid?: string | null;
}): Promise<{ lookupHash: string; saved: boolean }> {
  const ref = String(params.referenceNumber || '').trim();
  const normalizedEmail = normalizeTrackingEmail(params.email);
  if (!ref || !normalizedEmail) {
    throw new Error('Reference number and email are required to persist repair record.');
  }

  const lookupHash = await computeTrackingLookupHash(ref, normalizedEmail);
  const currentUid = auth.currentUser?.uid ?? params.customerUid ?? null;

  const repairDoc = buildRepairFirestoreRecord({
    ...params,
    referenceNumber: ref,
    email: normalizedEmail,
    customerUid: currentUid,
    lookupHash
  });

  const lookupDoc = buildTrackingLookupFromRepair(repairDoc, lookupHash);

  try {
    await setDoc(doc(db, 'repairs', ref), repairDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `repairs/${ref}`);
  }

  try {
    await setDoc(doc(db, 'trackingLookup', lookupHash), lookupDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `trackingLookup/${lookupHash}`);
  }

  return { lookupHash, saved: true };
}

export async function fetchCustomerRepairsFromFirestore(
  uid: string | null | undefined,
  verifiedEmail?: string | null
): Promise<any[]> {
  if (!uid && !verifiedEmail) return [];
  const results: any[][] = [];

  if (uid) {
    try {
      const qUid = query(collection(db, 'repairs'), where('customerUid', '==', uid));
      const snap = await getDocs(qUid);
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      console.warn('Firestore customer repairs query by UID failed:', err);
    }
  }

  const normEmail = verifiedEmail ? normalizeTrackingEmail(verifiedEmail) : '';
  if (normEmail && auth.currentUser?.emailVerified) {
    try {
      const qEmail = query(collection(db, 'repairs'), where('email', '==', normEmail));
      const snap = await getDocs(qEmail);
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      console.warn('Firestore customer repairs query by email failed:', err);
    }
  }

  return mergeRecordsByReference(results[0] || [], results[1] || []);
}

export async function fetchGuestTrackingFromFirestore(
  referenceNumber: string,
  email: string
): Promise<any | null> {
  const ref = normalizeTrackingRef(referenceNumber);
  const normEmail = normalizeTrackingEmail(email);
  if (!ref || !normEmail) return null;

  const lookupHash = await computeTrackingLookupHash(ref, normEmail);
  try {
    const snap = await getDoc(doc(db, 'trackingLookup', lookupHash));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      ...data,
      id: data.referenceNumber || ref,
      accessMode: 'email_verified'
    };
  } catch (err) {
    console.warn(`Firestore guest tracking lookup failed (${lookupHash}):`, err);
    return null;
  }
}

export async function fetchAllRepairsFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'repairs'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    console.warn('Firestore admin fetchAllRepairs failed:', err);
    return [];
  }
}

function pickAllowedRepairFields(raw: any, lookupHash: string): Record<string, any> {
  const ref = String(raw.referenceNumber || raw.id).trim();
  const now = new Date().toISOString();
  const allowed: Record<string, any> = {
    id: ref,
    referenceNumber: ref,
    customerUid: raw.customerUid ?? null,
    lookupHash,
    customerName: String(raw.customerName || 'Customer').slice(0, 120),
    email: normalizeTrackingEmail(raw.email || ''),
    phone: raw.phone ? String(raw.phone).slice(0, 40) : null,
    preferredContactMethod: raw.preferredContactMethod || 'Email',
    smsOptIn: Boolean(raw.smsOptIn),
    deviceType: String(raw.deviceType || 'Device').slice(0, 60),
    manufacturerAndModel: String(raw.manufacturerAndModel || 'Not specified').slice(0, 200),
    operatingSystem: String(raw.operatingSystem || 'Not sure').slice(0, 60),
    repairCategory: String(raw.repairCategory || 'General Repair').slice(0, 120),
    problemDescription: String(raw.problemDescription || 'Repair submission').slice(0, 3000),
    symptoms: raw.symptoms ? String(raw.symptoms) : '',
    turnsOn: raw.turnsOn || 'Yes',
    importantDataAffected: raw.importantDataAffected || 'Not sure',
    serviceSpeed: raw.serviceSpeed === 'Express' ? 'Express' : 'Regular',
    expressFee: Number(raw.expressFee ?? 0),
    additionalNotes: raw.additionalNotes ? String(raw.additionalNotes).slice(0, 1000) : '',
    status: raw.status || 'Received',
    stageHistory: Array.isArray(raw.stageHistory) ? raw.stageHistory : [],
    customerUpdates: Array.isArray(raw.customerUpdates) ? raw.customerUpdates : [],
    repairQuote: raw.repairQuote ?? null,
    partsRequired: Array.isArray(raw.partsRequired) ? raw.partsRequired : [],
    collectionDetails: raw.collectionDetails ?? null,
    technicianNotes: raw.technicianNotes ? String(raw.technicianNotes).slice(0, 2000) : '',
    privateAdminNotes: raw.privateAdminNotes ? String(raw.privateAdminNotes).slice(0, 2000) : '',
    estimatedCompletion: raw.estimatedCompletion || raw.estimatedCompletionDate || null,
    callbackScheduledAt: raw.callbackScheduledAt ?? null,
    attachmentFileName: raw.attachmentFileName ?? raw.attachment?.fileName ?? null,
    confirmationEmailStatus: raw.confirmationEmailStatus ?? raw.confirmationEmail?.status ?? 'pending_dispatch',
    createdAt: String(raw.createdAt || now),
    updatedAt: String(raw.updatedAt || now)
  };
  return stripUndefinedDeep(allowed);
}

export async function updateRepairInFirestoreAdmin(
  baseRepair: any,
  updatedFields: Record<string, any>
): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  const merged = { ...baseRepair, ...updatedFields };
  const ref = String(merged.referenceNumber || merged.id || '').trim();
  const email = normalizeTrackingEmail(merged.email || '');
  if (!ref || !email) return;

  const lookupHash = merged.lookupHash || (await computeTrackingLookupHash(ref, email));
  const repairDoc = pickAllowedRepairFields(merged, lookupHash);
  const lookupDoc = buildTrackingLookupFromRepair(repairDoc, lookupHash);

  try {
    await setDoc(doc(db, 'repairs', ref), repairDoc, { merge: true });
    await setDoc(doc(db, 'trackingLookup', lookupHash), lookupDoc, { merge: true });
  } catch (err) {
    console.warn(`Firestore admin repair sync warning (${ref}):`, err);
  }
}

export async function updateCustomerRepairQuoteInFirestore(
  repair: any,
  repairQuote: {
    amountAUD: number;
    summary: string;
    status: 'approved' | 'declined';
    sentAt?: string | null;
    respondedAt?: string | null;
    customerDecisionNote?: string | null;
  }
): Promise<void> {
  if (!auth.currentUser || !repair?.referenceNumber) return;
  const ref = String(repair.referenceNumber).trim();
  try {
    const docRef = doc(db, 'repairs', ref);
    const snap = await getDoc(docRef);
    if (!snap.exists()) return;
    await setDoc(
      docRef,
      stripUndefinedDeep({
        repairQuote,
        updatedAt: new Date().toISOString()
      }),
      { merge: true }
    );
  } catch (err) {
    console.warn(`Firestore customer quote update warning (${ref}):`, err);
  }
}

// ==========================================
// 3. PC ORDERS PERSISTENCE (/pcOrders & /trackingLookup)
// ==========================================

export async function saveOrderToFirestore(order: any): Promise<{ lookupHash: string; saved: boolean }> {
  const ref = String(order?.referenceNumber || '').trim();
  const orderId = String(order?.id || ref).trim();
  const email = normalizeTrackingEmail(order?.email || '');
  if (!ref || !orderId || !email) {
    throw new Error('Order ID, reference number, and email are required to persist order.');
  }

  const lookupHash = await computeTrackingLookupHash(ref, email);
  const currentUid = auth.currentUser?.uid ?? order?.customerUid ?? null;

  const orderDoc = buildOrderFirestoreRecord({
    order: { ...order, id: orderId },
    customerUid: currentUid,
    lookupHash
  });
  const lookupDoc = buildTrackingLookupFromOrder(orderDoc, lookupHash);

  try {
    await setDoc(doc(db, 'pcOrders', orderId), orderDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `pcOrders/${orderId}`);
  }

  try {
    await setDoc(doc(db, 'trackingLookup', lookupHash), lookupDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `trackingLookup/${lookupHash}`);
  }

  return { lookupHash, saved: true };
}

export async function fetchCustomerOrdersFromFirestore(
  uid: string | null | undefined,
  verifiedEmail?: string | null
): Promise<any[]> {
  if (!uid && !verifiedEmail) return [];
  const results: any[][] = [];

  if (uid) {
    try {
      const qUid = query(collection(db, 'pcOrders'), where('customerUid', '==', uid));
      const snap = await getDocs(qUid);
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      console.warn('Firestore customer orders query by UID failed:', err);
    }
  }

  const normEmail = verifiedEmail ? normalizeTrackingEmail(verifiedEmail) : '';
  if (normEmail && auth.currentUser?.emailVerified) {
    try {
      const qEmail = query(collection(db, 'pcOrders'), where('email', '==', normEmail));
      const snap = await getDocs(qEmail);
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      console.warn('Firestore customer orders query by email failed:', err);
    }
  }

  return mergeRecordsByReference(results[0] || [], results[1] || []);
}

export async function fetchAllOrdersFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'pcOrders'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    console.warn('Firestore admin fetchAllOrders failed:', err);
    return [];
  }
}

export async function updateOrderInFirestoreAdmin(
  baseOrder: any,
  updatedFields: Record<string, any>
): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  const merged = { ...baseOrder, ...updatedFields };
  const ref = String(merged.referenceNumber || '').trim();
  const orderId = String(merged.id || ref).trim();
  const email = normalizeTrackingEmail(merged.email || '');
  if (!ref || !orderId || !email) return;

  const lookupHash = merged.lookupHash || (await computeTrackingLookupHash(ref, email));
  const orderDoc = buildOrderFirestoreRecord({
    order: { ...merged, id: orderId },
    customerUid: merged.customerUid ?? null,
    lookupHash
  });
  const lookupDoc = buildTrackingLookupFromOrder(orderDoc, lookupHash);

  try {
    await setDoc(doc(db, 'pcOrders', orderId), orderDoc, { merge: true });
    await setDoc(doc(db, 'trackingLookup', lookupHash), lookupDoc, { merge: true });
  } catch (err) {
    console.warn(`Firestore admin order sync warning (${orderId}):`, err);
  }
}

// ==========================================
// 4. PRODUCT CATALOGUE SYNC (/products/{productId})
// ==========================================

export function mapCatalogueProductToFirestoreDoc(raw: any): Record<string, any> | null {
  if (!raw || typeof raw !== 'object') return null;
  const productId = String(raw.productId || raw.id || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!productId) return null;

  const productUrl = typeof raw.productUrl === 'string' ? raw.productUrl.trim() : '';
  const hasValidUrl = /^https:\/\/(www\.)?centrecom\.com\.au\/.+$/.test(productUrl);
  const isBoxPhoto = Boolean(raw.isBoxPhoto);
  const centreComUrlVerified = Boolean(raw.centreComUrlVerified) && hasValidUrl;
  const imageUrl =
    typeof raw.imageUrl === 'string' && raw.imageUrl.trim() && !isBoxPhoto ? raw.imageUrl.trim() : null;
  const imageReviewStatus =
    raw.imageReviewStatus === 'verified' && imageUrl && !isBoxPhoto && centreComUrlVerified
      ? 'verified'
      : raw.imageReviewStatus === 'rejected_box_photo'
      ? 'rejected_box_photo'
      : raw.imageReviewStatus === 'flagged'
      ? 'flagged'
      : 'awaiting_verified_photo';
  const published =
    Boolean(raw.published) &&
    imageReviewStatus === 'verified' &&
    Boolean(imageUrl) &&
    !isBoxPhoto &&
    centreComUrlVerified;

  const allowedStatus = ['active', 'stale', 'unavailable', 'price_check_failed', 'needs_review'].includes(
    raw.status
  )
    ? raw.status
    : 'needs_review';

  const now = new Date().toISOString();

  return stripUndefinedDeep({
    productId,
    sku: raw.sku ? String(raw.sku).slice(0, 80) : productId,
    manufacturer: String(raw.manufacturer || raw.brand || 'Unknown').slice(0, 100),
    brand: raw.brand ? String(raw.brand).slice(0, 100) : undefined,
    model: String(raw.model || raw.name || 'Component').slice(0, 200),
    category: String(raw.category || 'accessories').slice(0, 50),
    subCategory: raw.subCategory ? String(raw.subCategory).slice(0, 80) : undefined,
    retailer: 'Centre Com',
    productUrl: hasValidUrl ? productUrl.slice(0, 500) : '',
    priceAUD: typeof raw.priceAUD === 'number' && raw.priceAUD >= 0 ? raw.priceAUD : null,
    supplierCostAUD:
      typeof raw.supplierCostAUD === 'number' && raw.supplierCostAUD >= 0 ? raw.supplierCostAUD : null,
    sellingPriceAUD:
      typeof raw.sellingPriceAUD === 'number' && raw.sellingPriceAUD >= 0 ? raw.sellingPriceAUD : null,
    priceLocked: Boolean(raw.priceLocked),
    productOverridePriceAUD:
      typeof raw.productOverridePriceAUD === 'number' && raw.productOverridePriceAUD > 0
        ? raw.productOverridePriceAUD
        : null,
    monitoringPaused: Boolean(raw.monitoringPaused),
    pendingReviewChange: raw.pendingReviewChange ?? null,
    currency: 'AUD',
    gstIncluded: raw.gstIncluded !== undefined ? Boolean(raw.gstIncluded) : true,
    imageUrl: imageUrl ? imageUrl.slice(0, 500) : null,
    undersideImageUrl:
      typeof raw.undersideImageUrl === 'string' && raw.undersideImageUrl.trim()
        ? raw.undersideImageUrl.trim().slice(0, 500)
        : null,
    published,
    imageReviewStatus,
    imageSource: published ? 'centrecom' : 'unverified',
    isBoxPhoto,
    centreComUrlVerified,
    specifications: raw.specifications && typeof raw.specifications === 'object' ? raw.specifications : {},
    description: raw.description ? String(raw.description).slice(0, 1500) : undefined,
    warranty: raw.warranty ? String(raw.warranty).slice(0, 120) : undefined,
    importBatchId: raw.importBatchId ? String(raw.importBatchId).slice(0, 80) : undefined,
    platform: raw.platform || raw.specifications?.platform || undefined,
    socket: raw.socket || raw.specifications?.socket || undefined,
    ramType: raw.ramType || raw.specifications?.ramType || undefined,
    formFactor: raw.formFactor || raw.specifications?.formFactor || undefined,
    wattage: raw.wattage ?? raw.specifications?.wattage ?? undefined,
    stockStatus: raw.stockStatus || undefined,
    status: allowedStatus,
    lastCheckedAt: raw.lastCheckedAt ?? null,
    lastSuccessfulCheckAt: raw.lastSuccessfulCheckAt ?? null,
    priceSource: 'Centre Com',
    lastKnownPriceAUD: typeof raw.lastKnownPriceAUD === 'number' ? raw.lastKnownPriceAUD : null,
    refreshAttempts: Number(raw.refreshAttempts || 0),
    nextRefreshAt: raw.nextRefreshAt ?? null,
    createdAt: String(raw.createdAt || now),
    updatedAt: String(raw.updatedAt || now),
    lastErrorCode: raw.lastErrorCode ?? null
  });
}

export async function syncProductToFirestore(product: any): Promise<boolean> {
  if (!isFirebaseAdminSignedIn()) return false;
  const mapped = mapCatalogueProductToFirestoreDoc(product);
  if (!mapped) return false;
  try {
    await setDoc(doc(db, 'products', mapped.productId), mapped, { merge: true });
    return true;
  } catch (err) {
    console.warn(`Firestore product sync warning (${mapped.productId}):`, err);
    return false;
  }
}

export async function deleteProductFromFirestore(productId: string): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !productId) return false;
  try {
    await deleteDoc(doc(db, 'products', productId));
    return true;
  } catch (err) {
    console.warn(`Firestore product delete warning (${productId}):`, err);
    return false;
  }
}

export async function syncAllProductsToFirestore(
  products: any[]
): Promise<{ syncedCount: number; skippedCount: number }> {
  if (!isFirebaseAdminSignedIn() || !Array.isArray(products)) {
    return { syncedCount: 0, skippedCount: Array.isArray(products) ? products.length : 0 };
  }

  let syncedCount = 0;
  let skippedCount = 0;
  const mappedList: Record<string, any>[] = [];

  for (const raw of products) {
    const mapped = mapCatalogueProductToFirestoreDoc(raw);
    if (mapped) mappedList.push(mapped);
    else skippedCount++;
  }

  const CHUNK = 400;
  for (let i = 0; i < mappedList.length; i += CHUNK) {
    const slice = mappedList.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    for (const item of slice) {
      batch.set(doc(db, 'products', item.productId), item, { merge: true });
    }
    try {
      await batch.commit();
      syncedCount += slice.length;
    } catch (err) {
      console.warn(`Firestore batch sync warning (chunk ${i}):`, err);
      skippedCount += slice.length;
    }
  }

  return { syncedCount, skippedCount };
}

export async function fetchProductsFromFirestore(publishedOnly = true): Promise<any[]> {
  try {
    const colRef = collection(db, 'products');
    const q = publishedOnly ? query(colRef, where('published', '==', true)) : colRef;
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    console.warn('Firestore fetchProductsFromFirestore warning:', err);
    return [];
  }
}

// ==========================================
// 5. PREBUILT PC REVIEW & PUBLISH SYNC (/prebuilts/{prebuiltId})
// ==========================================

export async function syncPrebuiltReviewToFirestore(prebuilt: any): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !prebuilt?.id) return false;
  const prebuiltId = String(prebuilt.id)
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!prebuiltId) return false;

  const reviewStatus = ['approved', 'pending_review', 'changes_requested', 'rejected'].includes(
    prebuilt.reviewStatus
  )
    ? prebuilt.reviewStatus
    : 'pending_review';
  const published = reviewStatus === 'approved' && Boolean(prebuilt.published);
  const compatStatus = ['GREEN', 'YELLOW', 'RED'].includes(prebuilt.compatibilitySummary?.status)
    ? prebuilt.compatibilitySummary.status
    : 'GREEN';

  const docData = stripUndefinedDeep({
    prebuiltId,
    name: String(prebuilt.name || prebuiltId).slice(0, 160),
    categoryTier: String(prebuilt.categoryTier || prebuilt.tier || 'Mid-range').slice(0, 60),
    basePrice: Math.max(0, Number(prebuilt.basePrice || 0)),
    assembledMaxPrice: Math.max(0, Number(prebuilt.assembledMaxPrice ?? Number(prebuilt.basePrice || 0) + 250)),
    pricingStatus: String(prebuilt.pricingStatus || 'Recently verified').slice(0, 60),
    compatibilityStatus: compatStatus,
    reviewStatus,
    published,
    reviewedBy: prebuilt.reviewedBy ? String(prebuilt.reviewedBy).slice(0, 150) : null,
    reviewedAt: prebuilt.reviewedAt ? String(prebuilt.reviewedAt).slice(0, 64) : null,
    reviewNotes: String(prebuilt.reviewNotes || '').slice(0, 2000),
    reviewSource: prebuilt.reviewSource === 'manual_admin' ? 'manual_admin' : 'initial_verified_catalog',
    checklist: prebuilt.reviewChecklist || {
      compatibilityVerified: false,
      pricingVerified: false,
      partsAvailabilityVerified: false,
      photosVerified: false
    },
    updatedAt: new Date().toISOString()
  });

  try {
    await setDoc(doc(db, 'prebuilts', prebuiltId), docData, { merge: true });
    return true;
  } catch (err) {
    console.warn(`Firestore prebuilt review sync warning (${prebuiltId}):`, err);
    return false;
  }
}
