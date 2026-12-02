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
import { adminGoogleProvider, setInMemoryGoogleTokens } from './googleAuth.ts';
import {
  buildCustomerFirestoreRecord,
  buildOrderFirestoreRecord,
  buildPublicRepairStatusFromRepair,
  buildRepairFirestoreRecord,
  buildTrackingLookupFromOrder,
  buildTrackingLookupFromRepair,
  computeCustomerId,
  computePublicRepairRefHash,
  computeTrackingLookupHash,
  mergeRecordsByReference,
  normalizeTrackingEmail,
  normalizeTrackingRef,
  stripUndefinedDeep
} from './trackingLookup.ts';

export { mergeRecordsByReference };
export const ADMIN_EMAIL = 'n10a.yt@gmail.com';
const NORMALIZED_ADMIN_EMAIL = ADMIN_EMAIL.trim().toLowerCase();

/**
 * Signs in with a real Google/Firebase session.
 *
 * The server independently verifies the Firebase ID token, so this client-side
 * check is only an early access gate and is not the security boundary.
 */
export async function signInAdminForFirestore() {
  const result = await signInWithPopup(auth, adminGoogleProvider);
  const credential = GoogleAuthProvider.credentialFromResult(result);
  const user = result.user;
  const email = (user.email || '').trim().toLowerCase();
  const verified = user.emailVerified;

  // Do not leave an unauthorized account signed in on this browser.
  if (!verified || email !== NORMALIZED_ADMIN_EMAIL) {
    setInMemoryGoogleTokens({ accessToken: null, gmailAccessToken: null, email: null });
    await signOut(auth);
  } else if (credential?.accessToken) {
    setInMemoryGoogleTokens({
      accessToken: credential.accessToken,
      gmailAccessToken: credential.accessToken,
      email
    });
  }

  return {
    email: user.email || '',
    verified,
    user,
    gmailConnected: Boolean(verified && email === NORMALIZED_ADMIN_EMAIL && credential?.accessToken)
  };
}

export async function signOutAdminFromFirestore(): Promise<void> {
  setInMemoryGoogleTokens({ accessToken: null, gmailAccessToken: null, email: null });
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
// 1. CUSTOMER PROFILE & CANONICAL CUSTOMER RECORDS (/users & /customers)
// ==========================================

export async function fetchUserProfileFromFirestore(uid: string): Promise<Record<string, any> | null> {
  if (!uid) return null;
  const path = `users/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) return null;
    return { ...snap.data(), id: snap.id };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function fetchCustomerRecordByEmail(email: string): Promise<Record<string, any> | null> {
  const norm = normalizeTrackingEmail(email);
  if (!norm || !norm.includes('@')) return null;
  const customerId = await computeCustomerId(norm);
  const path = `customers/${customerId}`;
  try {
    const snap = await getDoc(doc(db, 'customers', customerId));
    if (!snap.exists()) return null;
    return { ...snap.data(), id: snap.id };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export async function upsertCustomerRecordToFirestore(
  params: {
    email: string;
    uid?: string | null;
    fullName?: string;
    displayName?: string;
    phone?: string;
    address?: string;
    suburb?: string;
    state?: string;
    postcode?: string;
    notes?: string;
    source?: string;
  },
  options?: { overwriteEmpty?: boolean }
): Promise<Record<string, any> | null> {
  const norm = normalizeTrackingEmail(params.email || '');
  if (!norm || !norm.includes('@')) return null;

  const customerId = await computeCustomerId(norm);
  const path = `customers/${customerId}`;
  const docRef = doc(db, 'customers', customerId);

  const canReadAndUpdate = Boolean(
    auth.currentUser &&
      (isFirebaseAdminSignedIn() ||
        (auth.currentUser.emailVerified &&
          normalizeTrackingEmail(auth.currentUser.email || '') === norm))
  );

  if (canReadAndUpdate) {
    try {
      const snap = await getDoc(docRef);
      const existingData = snap.exists() ? snap.data() : null;
      const payload = buildCustomerFirestoreRecord(
        { ...params, customerId, email: norm },
        existingData,
        { overwriteEmpty: options?.overwriteEmpty }
      );
      await setDoc(docRef, payload, { merge: true });
      return payload;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, path);
    }
  }

  // Unauthenticated / first-time guest submission: create canonical customer record if not yet created.
  const payload = buildCustomerFirestoreRecord({ ...params, customerId, email: norm }, null);
  try {
    await setDoc(docRef, payload);
    return payload;
  } catch (err: any) {
    const msg = String(err?.code || err?.message || '').toLowerCase();
    // Guest submissions are blocked from overwriting existing customer records to prevent PII tampering;
    // primary order/repair/enquiry document already captures this interaction for Admin merge.
    if (msg.includes('permission-denied') || msg.includes('insufficient permissions')) {
      return null;
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function upsertUserProfileToFirestore(
  user: User,
  overrides?: {
    displayName?: string;
    phone?: string;
    address?: string;
    suburb?: string;
    state?: string;
    postcode?: string;
    notes?: string;
    overwriteEmpty?: boolean;
  }
): Promise<Record<string, any>> {
  if (!user?.uid || !user.email) {
    throw new Error('Authenticated user with email is required to save profile.');
  }
  const normEmail = normalizeTrackingEmail(user.email);
  const customerId = await computeCustomerId(normEmail);
  const path = `users/${user.uid}`;
  const docRef = doc(db, 'users', user.uid);

  try {
    const existingSnap = await getDoc(docRef);
    const existingData = existingSnap.exists() ? existingSnap.data() : null;
    const now = new Date().toISOString();
    const overwrite = Boolean(overrides?.overwriteEmpty);
    const resolveField = (incoming?: string, existing?: any, max = 120, fallback = '') => {
      if (overwrite && incoming !== undefined) return String(incoming).trim().slice(0, max);
      if (incoming !== undefined && String(incoming).trim()) return String(incoming).trim().slice(0, max);
      if (existing !== undefined && String(existing).trim()) return String(existing).trim().slice(0, max);
      return fallback;
    };

    const payload = stripUndefinedDeep({
      uid: user.uid,
      customerId,
      email: normEmail,
      displayName: resolveField(
        overrides?.displayName,
        existingData?.displayName,
        120,
        String(user.displayName || normEmail.split('@')[0]).slice(0, 120)
      ),
      phone: resolveField(overrides?.phone, existingData?.phone, 40, ''),
      address: resolveField(overrides?.address, existingData?.address, 240, ''),
      suburb: resolveField(overrides?.suburb, existingData?.suburb, 80, ''),
      state: resolveField(overrides?.state, existingData?.state, 20, 'VIC'),
      postcode: resolveField(overrides?.postcode, existingData?.postcode, 12, ''),
      createdAt: String(existingData?.createdAt || now),
      updatedAt: now
    });

    await setDoc(docRef, payload);

    await upsertCustomerRecordToFirestore(
      {
        uid: user.uid,
        email: normEmail,
        displayName: payload.displayName,
        phone: payload.phone,
        address: payload.address,
        suburb: payload.suburb,
        state: payload.state,
        postcode: payload.postcode,
        notes: overrides?.notes,
        source: 'customer_account'
      },
      { overwriteEmpty: overwrite }
    );

    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function fetchAllCustomersFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'customers'));
    return snap.docs.map((d) => ({
      ...d.data(),
      id: d.id,
      name: d.data()?.fullName || d.data()?.displayName || d.data()?.email
    }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'customers');
  }
}

export async function updateCustomerInFirestoreAdmin(params: {
  email: string;
  name?: string;
  phone?: string;
  address?: string;
  suburb?: string;
  state?: string;
  postcode?: string;
  notes?: string;
  uid?: string | null;
}): Promise<Record<string, any> | null> {
  if (!isFirebaseAdminSignedIn()) {
    throw new Error('Administrator authentication is required to update customer records.');
  }
  const email = normalizeTrackingEmail(params.email || '');
  if (!email || !email.includes('@')) {
    throw new Error('Valid customer email is required.');
  }

  const now = new Date().toISOString();
  const savedCustomer = await upsertCustomerRecordToFirestore(
    {
      email,
      uid: params.uid,
      displayName: params.name,
      phone: params.phone,
      address: params.address,
      suburb: params.suburb,
      state: params.state,
      postcode: params.postcode,
      notes: params.notes,
      source: 'admin_portal'
    },
    { overwriteEmpty: true }
  );

  // Also sync /users/{uid} if a matching user profile exists
  try {
    const userDocs: Array<{ id: string; data: any }> = [];
    if (params.uid) {
      const uSnap = await getDoc(doc(db, 'users', params.uid));
      if (uSnap.exists()) userDocs.push({ id: uSnap.id, data: uSnap.data() });
    } else {
      const uQuery = await getDocs(query(collection(db, 'users'), where('email', '==', email)));
      uQuery.forEach((d) => userDocs.push({ id: d.id, data: d.data() }));
    }
    for (const u of userDocs) {
      await setDoc(
        doc(db, 'users', u.id),
        stripUndefinedDeep({
          ...u.data,
          customerId: savedCustomer?.customerId || (await computeCustomerId(email)),
          displayName: params.name !== undefined ? String(params.name).trim().slice(0, 120) : u.data.displayName,
          phone: params.phone !== undefined ? String(params.phone).trim().slice(0, 40) : u.data.phone,
          address: params.address !== undefined ? String(params.address).trim().slice(0, 240) : u.data.address,
          suburb: params.suburb !== undefined ? String(params.suburb).trim().slice(0, 80) : u.data.suburb,
          state: params.state !== undefined ? String(params.state).trim().slice(0, 20) : u.data.state,
          postcode: params.postcode !== undefined ? String(params.postcode).trim().slice(0, 12) : u.data.postcode,
          updatedAt: now
        }),
        { merge: true }
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `users(email=${email})`);
  }

  // Propagate contact updates to linked repairs & pcOrders in Firestore
  try {
    const [repSnap, ordSnap] = await Promise.all([
      getDocs(query(collection(db, 'repairs'), where('email', '==', email))),
      getDocs(query(collection(db, 'pcOrders'), where('email', '==', email)))
    ]);
    for (const d of repSnap.docs) {
      const existing = d.data();
      const updated = {
        ...existing,
        ...(params.name ? { customerName: String(params.name).trim().slice(0, 120) } : {}),
        ...(params.phone !== undefined ? { phone: String(params.phone).trim().slice(0, 40) || null } : {}),
        updatedAt: now
      };
      await setDoc(doc(db, 'repairs', d.id), stripUndefinedDeep(updated), { merge: true });
      const lookupHash = existing.lookupHash || (await computeTrackingLookupHash(existing.referenceNumber || d.id, email));
      await setDoc(
        doc(db, 'trackingLookup', lookupHash),
        buildTrackingLookupFromRepair(updated, lookupHash),
        { merge: true }
      );
    }
    for (const d of ordSnap.docs) {
      const existing = d.data();
      const nextAddr =
        existing.shippingAddress && typeof existing.shippingAddress === 'object'
          ? {
              ...existing.shippingAddress,
              ...(params.address && params.address.trim() ? { addressLine1: params.address.trim().slice(0, 200) } : {}),
              ...(params.suburb && params.suburb.trim() ? { suburb: params.suburb.trim().slice(0, 80) } : {}),
              ...(params.state && params.state.trim() ? { state: params.state.trim().slice(0, 20) } : {}),
              ...(params.postcode && params.postcode.trim() ? { postcode: params.postcode.trim().slice(0, 12) } : {})
            }
          : existing.shippingAddress;
      const updated = {
        ...existing,
        ...(params.name ? { customerName: String(params.name).trim().slice(0, 120) } : {}),
        ...(params.phone !== undefined ? { phone: String(params.phone).trim().slice(0, 40) } : {}),
        shippingAddress: nextAddr,
        updatedAt: now
      };
      await setDoc(doc(db, 'pcOrders', d.id), stripUndefinedDeep(updated), { merge: true });
      const lookupHash = existing.lookupHash || (await computeTrackingLookupHash(existing.referenceNumber || d.id, email));
      await setDoc(
        doc(db, 'trackingLookup', lookupHash),
        buildTrackingLookupFromOrder(updated, lookupHash),
        { merge: true }
      );
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `customerLinkedRecords(${email})`);
  }

  return savedCustomer;
}

export async function deleteCustomerInFirestoreAdmin(rawEmail: string): Promise<number> {
  if (!isFirebaseAdminSignedIn()) {
    throw new Error('Administrator authentication is required to delete customer records.');
  }
  const email = normalizeTrackingEmail(rawEmail);
  if (!email) return 0;

  let deleted = 0;
  const customerId = await computeCustomerId(email);
  try {
    const cRef = doc(db, 'customers', customerId);
    const cSnap = await getDoc(cRef);
    if (cSnap.exists()) {
      await deleteDoc(cRef);
      deleted++;
    }

    const targets = ['repairs', 'pcOrders', 'savedBuilds', 'upgradeRequests', 'customPcQuotes', 'contactMessages', 'cheaperPriceRequests'];
    for (const colName of targets) {
      const qSnap = await getDocs(query(collection(db, colName), where('email', '==', email)));
      for (const docSnap of qSnap.docs) {
        const data = docSnap.data();
        if (colName === 'repairs') {
          const ref = String(data.referenceNumber || docSnap.id);
          const lookupHash = data.lookupHash || (await computeTrackingLookupHash(ref, email));
          const refHash = await computePublicRepairRefHash(ref);
          await deleteDoc(doc(db, 'trackingLookup', lookupHash)).catch(() => {});
          await deleteDoc(doc(db, 'publicRepairStatus', refHash)).catch(() => {});
        } else if (colName === 'pcOrders') {
          const ref = String(data.referenceNumber || docSnap.id);
          const lookupHash = data.lookupHash || (await computeTrackingLookupHash(ref, email));
          await deleteDoc(doc(db, 'trackingLookup', lookupHash)).catch(() => {});
        }
        await deleteDoc(doc(db, colName, docSnap.id));
        deleted++;
      }
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `customers/${customerId}`);
  }
  return deleted;
}

// ==========================================
// 2. SAVED PC BUILDS (/savedBuilds/{buildId})
// ==========================================

export async function saveSavedBuildToFirestore(
  build: {
    id: string;
    name: string;
    platform: 'AMD' | 'Intel' | null;
    partIds: Record<string, string>;
    partPrices?: Record<string, number>;
    extraStorageIds?: string[];
    fanItems?: Array<{ id: string; quantity: number }>;
    assemblyPackageId?: string;
    totalAud: number;
    createdAt?: string;
    updatedAt?: string;
  },
  user?: User | null
): Promise<Record<string, any>> {
  const activeUser = user ?? auth.currentUser;
  if (!activeUser?.uid || !activeUser.email) {
    throw new Error('Sign in with your Google account to save builds to cloud storage.');
  }
  const buildId = String(build.id || `bld-${Date.now()}`).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const now = new Date().toISOString();
  const payload = stripUndefinedDeep({
    id: buildId,
    customerUid: activeUser.uid,
    email: normalizeTrackingEmail(activeUser.email),
    name: String(build.name || 'My Custom QTR Build').trim().slice(0, 120),
    platform: build.platform === 'AMD' || build.platform === 'Intel' ? build.platform : null,
    partIds: build.partIds || {},
    partPrices: build.partPrices || {},
    extraStorageIds: Array.isArray(build.extraStorageIds) ? build.extraStorageIds.map(String) : [],
    fanItems: Array.isArray(build.fanItems)
      ? build.fanItems.map((f) => ({ id: String(f.id), quantity: Math.max(1, Math.min(8, Number(f.quantity || 1))) }))
      : [],
    assemblyPackageId: build.assemblyPackageId ? String(build.assemblyPackageId).slice(0, 40) : 'minimum',
    totalAud: Math.max(0, Number(build.totalAud || 0)),
    createdAt: String(build.createdAt || now),
    updatedAt: String(build.updatedAt || now)
  });

  const path = `savedBuilds/${buildId}`;
  try {
    await setDoc(doc(db, 'savedBuilds', buildId), payload, { merge: true });
    return payload;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function deleteSavedBuildFromFirestore(buildId: string): Promise<void> {
  if (!auth.currentUser || !buildId) return;
  const cleanId = String(buildId).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const path = `savedBuilds/${cleanId}`;
  try {
    await deleteDoc(doc(db, 'savedBuilds', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function fetchCustomerSavedBuildsFromFirestore(
  uid: string | null | undefined,
  verifiedEmail?: string | null
): Promise<any[]> {
  if (!uid && !verifiedEmail) return [];
  const results: any[][] = [];
  if (uid) {
    try {
      const snap = await getDocs(query(collection(db, 'savedBuilds'), where('customerUid', '==', uid)));
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'savedBuilds(byUid)');
    }
  }
  const normEmail = verifiedEmail ? normalizeTrackingEmail(verifiedEmail) : '';
  if (normEmail && auth.currentUser?.emailVerified) {
    try {
      const snap = await getDocs(query(collection(db, 'savedBuilds'), where('email', '==', normEmail)));
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'savedBuilds(byEmail)');
    }
  }
  return mergeRecordsByReference(results[0] || [], results[1] || []);
}

// ==========================================
// 3. REPAIR REQUEST PERSISTENCE (/repairs & /trackingLookup)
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
  const refHash = await computePublicRepairRefHash(ref);
  const currentUid = auth.currentUser?.uid ?? params.customerUid ?? null;

  const repairDoc = buildRepairFirestoreRecord({
    ...params,
    referenceNumber: ref,
    email: normalizedEmail,
    customerUid: currentUid,
    lookupHash
  });

  const lookupDoc = buildTrackingLookupFromRepair(repairDoc, lookupHash);
  const publicStatusDoc = buildPublicRepairStatusFromRepair(repairDoc, refHash);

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

  try {
    await setDoc(doc(db, 'publicRepairStatus', refHash), publicStatusDoc);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `publicRepairStatus/${refHash}`);
  }

  await upsertCustomerRecordToFirestore({
    email: normalizedEmail,
    uid: currentUid,
    displayName: params.customerName,
    phone: params.phone,
    source: 'repair_request'
  });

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
      handleFirestoreError(err, OperationType.LIST, 'repairs(byUid)');
    }
  }

  const normEmail = verifiedEmail ? normalizeTrackingEmail(verifiedEmail) : '';
  if (normEmail && auth.currentUser?.emailVerified) {
    try {
      const qEmail = query(collection(db, 'repairs'), where('email', '==', normEmail));
      const snap = await getDocs(qEmail);
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'repairs(byEmail)');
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

export async function fetchPublicRepairStatusFromFirestore(
  referenceNumber: string
): Promise<any | null> {
  const ref = normalizeTrackingRef(referenceNumber);
  if (!ref) return null;

  const refHash = await computePublicRepairRefHash(ref);
  try {
    const snap = await getDoc(doc(db, 'publicRepairStatus', refHash));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      ...data,
      id: data.referenceNumber || referenceNumber.trim(),
      recordType: 'repair',
      accessMode: 'reference_only'
    };
  } catch (err) {
    console.warn(`Firestore reference-only tracking lookup failed (${refHash}):`, err);
    return null;
  }
}

export async function fetchAllRepairsFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'repairs'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'repairs');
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
  if (!ref || !email) {
    throw new Error('Repair reference number and email are required to sync update.');
  }

  const lookupHash = merged.lookupHash || (await computeTrackingLookupHash(ref, email));
  const refHash = await computePublicRepairRefHash(ref);
  const repairDoc = pickAllowedRepairFields(merged, lookupHash);
  const lookupDoc = buildTrackingLookupFromRepair(repairDoc, lookupHash);
  const publicStatusDoc = buildPublicRepairStatusFromRepair(repairDoc, refHash);

  try {
    await setDoc(doc(db, 'repairs', ref), repairDoc, { merge: true });
    await setDoc(doc(db, 'trackingLookup', lookupHash), lookupDoc, { merge: true });
    await setDoc(doc(db, 'publicRepairStatus', refHash), publicStatusDoc, { merge: true });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `repairs/${ref}`);
  }
}

export async function backfillPublicRepairStatusesAdmin(repairs: any[]): Promise<number> {
  if (!isFirebaseAdminSignedIn() || !Array.isArray(repairs) || repairs.length === 0) return 0;
  let count = 0;
  const CHUNK = 350;
  const docs: Array<{ refHash: string; payload: Record<string, any> }> = [];
  for (const r of repairs) {
    const ref = String(r?.referenceNumber || r?.id || '').trim();
    if (!ref) continue;
    const refHash = await computePublicRepairRefHash(ref);
    docs.push({
      refHash,
      payload: buildPublicRepairStatusFromRepair({ ...r, referenceNumber: ref }, refHash)
    });
  }
  for (let i = 0; i < docs.length; i += CHUNK) {
    const slice = docs.slice(i, i + CHUNK);
    const batch = writeBatch(db);
    for (const item of slice) {
      batch.set(doc(db, 'publicRepairStatus', item.refHash), item.payload, { merge: true });
    }
    try {
      await batch.commit();
      count += slice.length;
    } catch (err) {
      console.warn('Firestore publicRepairStatus backfill warning:', err);
    }
  }
  return count;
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
  const path = `repairs/${ref}`;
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
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

// ==========================================
// 4. PC ORDERS PERSISTENCE (/pcOrders & /trackingLookup)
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

  const shipAddr = order?.shippingAddress;
  await upsertCustomerRecordToFirestore({
    email,
    uid: currentUid,
    displayName: order?.customerName,
    phone: order?.phone,
    address:
      shipAddr?.addressLine1 && shipAddr.addressLine1 !== 'Workshop Pick-up'
        ? shipAddr.addressLine1
        : undefined,
    suburb:
      shipAddr?.suburb && shipAddr.suburb !== 'Local Pick-up'
        ? shipAddr.suburb
        : undefined,
    state: shipAddr?.state && shipAddr.state !== 'AU' ? shipAddr.state : undefined,
    postcode: shipAddr?.postcode && shipAddr.postcode !== '0000' ? shipAddr.postcode : undefined,
    source: 'checkout_order'
  });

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
      handleFirestoreError(err, OperationType.LIST, 'pcOrders(byUid)');
    }
  }

  const normEmail = verifiedEmail ? normalizeTrackingEmail(verifiedEmail) : '';
  if (normEmail && auth.currentUser?.emailVerified) {
    try {
      const qEmail = query(collection(db, 'pcOrders'), where('email', '==', normEmail));
      const snap = await getDocs(qEmail);
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'pcOrders(byEmail)');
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
    handleFirestoreError(err, OperationType.LIST, 'pcOrders');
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
  if (!ref || !orderId || !email) {
    throw new Error('Order ID, reference number, and email are required to sync update.');
  }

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
    handleFirestoreError(err, OperationType.UPDATE, `pcOrders/${orderId}`);
  }
}

// ==========================================
// 5. ENQUIRIES, REVIEWS, QUOTES, UPGRADES, PRICE MATCHES, MOTHERBOARDS
// ==========================================

export async function saveReviewToFirestore(review: {
  id: string;
  name: string;
  date: string;
  rating: number;
  text: string;
  serviceType?: string;
}): Promise<void> {
  const reviewId = String(review.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!reviewId) throw new Error('Review ID is required.');
  const payload = stripUndefinedDeep({
    id: reviewId,
    name: String(review.name || '').trim().slice(0, 80),
    date: String(review.date || '').trim().slice(0, 60),
    rating: Math.max(1, Math.min(5, Number(review.rating) || 5)),
    text: String(review.text || '').trim().slice(0, 1500),
    approved: false,
    serviceType: String(review.serviceType || 'Other').trim().slice(0, 80),
    createdAt: new Date().toISOString()
  });
  try {
    await setDoc(doc(db, 'reviews', reviewId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `reviews/${reviewId}`);
  }
}

export async function fetchApprovedReviewsFromFirestore(): Promise<any[]> {
  try {
    const snap = await getDocs(query(collection(db, 'reviews'), where('approved', '==', true)));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    console.warn('Firestore fetchApprovedReviews warning:', err);
    return [];
  }
}

export async function fetchAllReviewsFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'reviews'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'reviews');
  }
}

export async function updateReviewInFirestoreAdmin(review: any, approved: boolean): Promise<void> {
  if (!isFirebaseAdminSignedIn() || !review?.id) return;
  const reviewId = String(review.id).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  try {
    await setDoc(
      doc(db, 'reviews', reviewId),
      stripUndefinedDeep({
        id: reviewId,
        name: String(review.name || 'Customer').slice(0, 80),
        date: String(review.date || '').slice(0, 60),
        rating: Math.max(1, Math.min(5, Number(review.rating) || 5)),
        text: String(review.text || '').slice(0, 1500),
        approved: Boolean(approved),
        serviceType: String(review.serviceType || 'Other').slice(0, 80),
        createdAt: String(review.createdAt || new Date().toISOString()),
        updatedAt: new Date().toISOString()
      }),
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `reviews/${reviewId}`);
  }
}

export async function deleteReviewFromFirestoreAdmin(reviewId: string): Promise<void> {
  if (!isFirebaseAdminSignedIn() || !reviewId) return;
  const cleanId = String(reviewId).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  try {
    await deleteDoc(doc(db, 'reviews', cleanId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `reviews/${cleanId}`);
  }
}

export async function saveContactMessageToFirestore(msg: {
  id: string;
  name: string;
  email: string;
  phone?: string;
  subject?: string;
  message: string;
  createdAt?: string;
}): Promise<void> {
  const msgId = String(msg.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const normEmail = normalizeTrackingEmail(msg.email || '');
  if (!msgId || !normEmail) throw new Error('Message ID and valid email are required.');
  const payload = stripUndefinedDeep({
    id: msgId,
    customerUid: auth.currentUser?.uid ?? null,
    name: String(msg.name || '').trim().slice(0, 120),
    email: normEmail,
    phone: msg.phone ? String(msg.phone).trim().slice(0, 40) : null,
    subject: String(msg.subject || 'General Enquiry').trim().slice(0, 200),
    message: String(msg.message || '').trim().slice(0, 2000),
    replied: false,
    createdAt: String(msg.createdAt || new Date().toISOString())
  });
  try {
    await setDoc(doc(db, 'contactMessages', msgId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `contactMessages/${msgId}`);
  }
  await upsertCustomerRecordToFirestore({
    email: normEmail,
    uid: auth.currentUser?.uid ?? null,
    displayName: payload.name,
    phone: payload.phone || undefined,
    source: 'contact_message'
  });
}

export async function fetchAllContactMessagesFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'contactMessages'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'contactMessages');
  }
}

export async function updateContactMessageInFirestoreAdmin(msg: any, replied: boolean): Promise<void> {
  if (!isFirebaseAdminSignedIn() || !msg?.id) return;
  const msgId = String(msg.id).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  try {
    await setDoc(
      doc(db, 'contactMessages', msgId),
      stripUndefinedDeep({
        id: msgId,
        name: String(msg.name || '').slice(0, 120),
        email: normalizeTrackingEmail(msg.email || ''),
        phone: msg.phone ? String(msg.phone).slice(0, 40) : null,
        subject: String(msg.subject || 'General Enquiry').slice(0, 200),
        message: String(msg.message || '').slice(0, 2000),
        replied: Boolean(replied),
        createdAt: String(msg.createdAt || new Date().toISOString()),
        updatedAt: new Date().toISOString()
      }),
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `contactMessages/${msgId}`);
  }
}

export async function saveUpgradeRequestToFirestore(upgrade: any): Promise<void> {
  const ref = String(upgrade?.referenceNumber || upgrade?.id || '').trim();
  const id = String(upgrade?.id || ref).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const normEmail = normalizeTrackingEmail(upgrade?.email || '');
  if (!id || !ref || !normEmail) throw new Error('Upgrade reference and email are required.');
  const now = new Date().toISOString();
  const payload = stripUndefinedDeep({
    id,
    referenceNumber: ref,
    customerUid: auth.currentUser?.uid ?? null,
    customerName: String(upgrade.customerName || '').trim().slice(0, 120),
    email: normEmail,
    phone: upgrade.phone ? String(upgrade.phone).trim().slice(0, 40) : null,
    deviceType: String(upgrade.deviceType || 'Desktop PC').trim().slice(0, 60),
    manufacturerAndModel: String(upgrade.manufacturerAndModel || '').trim().slice(0, 200),
    currentSpecifications: upgrade.currentSpecifications ? String(upgrade.currentSpecifications).slice(0, 1000) : '',
    desiredUpgrades: Array.isArray(upgrade.desiredUpgrades) ? upgrade.desiredUpgrades : [],
    intendedUse: String(upgrade.intendedUse || 'General Performance').slice(0, 200),
    budget: upgrade.budget ? String(upgrade.budget).slice(0, 60) : null,
    serviceSpeed: upgrade.serviceSpeed === 'Express' ? 'Express' : 'Regular',
    expressFee: Number(upgrade.expressFee || 0),
    additionalNotes: upgrade.additionalNotes ? String(upgrade.additionalNotes).slice(0, 1000) : '',
    status: 'Received',
    technicianNotes: String(upgrade.technicianNotes || '').slice(0, 2000),
    createdAt: String(upgrade.createdAt || now),
    updatedAt: String(upgrade.updatedAt || now)
  });
  try {
    await setDoc(doc(db, 'upgradeRequests', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `upgradeRequests/${id}`);
  }
  await upsertCustomerRecordToFirestore({
    email: normEmail,
    uid: auth.currentUser?.uid ?? null,
    displayName: payload.customerName,
    phone: payload.phone || undefined,
    source: 'upgrade_request'
  });
}

export async function fetchCustomerUpgradesFromFirestore(
  uid: string | null | undefined,
  verifiedEmail?: string | null
): Promise<any[]> {
  if (!uid && !verifiedEmail) return [];
  const results: any[][] = [];
  if (uid) {
    try {
      const snap = await getDocs(query(collection(db, 'upgradeRequests'), where('customerUid', '==', uid)));
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'upgradeRequests(byUid)');
    }
  }
  const normEmail = verifiedEmail ? normalizeTrackingEmail(verifiedEmail) : '';
  if (normEmail && auth.currentUser?.emailVerified) {
    try {
      const snap = await getDocs(query(collection(db, 'upgradeRequests'), where('email', '==', normEmail)));
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'upgradeRequests(byEmail)');
    }
  }
  return mergeRecordsByReference(results[0] || [], results[1] || []);
}

export async function fetchAllUpgradesFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'upgradeRequests'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'upgradeRequests');
  }
}

export async function updateUpgradeInFirestoreAdmin(baseUpgrade: any, updates: Record<string, any>): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  const id = String(baseUpgrade?.id || updates?.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!id) return;
  try {
    await setDoc(
      doc(db, 'upgradeRequests', id),
      stripUndefinedDeep({
        ...baseUpgrade,
        ...updates,
        id,
        updatedAt: new Date().toISOString()
      }),
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `upgradeRequests/${id}`);
  }
}

export async function saveCustomPcQuoteToFirestore(quote: any): Promise<void> {
  const ref = String(quote?.referenceNumber || quote?.id || '').trim();
  const id = String(quote?.id || ref).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const normEmail = normalizeTrackingEmail(quote?.email || '');
  if (!id || !ref || !normEmail) throw new Error('Quote reference and email are required.');
  const now = new Date().toISOString();
  const payload = stripUndefinedDeep({
    id,
    referenceNumber: ref,
    customerUid: auth.currentUser?.uid ?? null,
    customerName: String(quote.customerName || '').trim().slice(0, 120),
    email: normEmail,
    phone: quote.phone ? String(quote.phone).trim().slice(0, 40) : null,
    buildType: String(quote.buildType || 'custom_builder').slice(0, 60),
    prebuiltName: quote.prebuiltName ? String(quote.prebuiltName).slice(0, 200) : null,
    components: quote.components || {},
    totalEstimatedPrice: Math.max(0, Number(quote.totalEstimatedPrice || 0)),
    useCase: quote.useCase ? String(quote.useCase).slice(0, 200) : null,
    budget: quote.budget ? String(quote.budget).slice(0, 60) : null,
    notes: quote.notes ? String(quote.notes).slice(0, 2000) : '',
    status: 'Received',
    createdAt: String(quote.createdAt || now),
    updatedAt: String(quote.updatedAt || now)
  });
  try {
    await setDoc(doc(db, 'customPcQuotes', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `customPcQuotes/${id}`);
  }
  await upsertCustomerRecordToFirestore({
    email: normEmail,
    uid: auth.currentUser?.uid ?? null,
    displayName: payload.customerName,
    phone: payload.phone || undefined,
    source: 'pc_quote'
  });
}

export async function fetchCustomerQuotesFromFirestore(
  uid: string | null | undefined,
  verifiedEmail?: string | null
): Promise<any[]> {
  if (!uid && !verifiedEmail) return [];
  const results: any[][] = [];
  if (uid) {
    try {
      const snap = await getDocs(query(collection(db, 'customPcQuotes'), where('customerUid', '==', uid)));
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'customPcQuotes(byUid)');
    }
  }
  const normEmail = verifiedEmail ? normalizeTrackingEmail(verifiedEmail) : '';
  if (normEmail && auth.currentUser?.emailVerified) {
    try {
      const snap = await getDocs(query(collection(db, 'customPcQuotes'), where('email', '==', normEmail)));
      results.push(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    } catch (err) {
      handleFirestoreError(err, OperationType.LIST, 'customPcQuotes(byEmail)');
    }
  }
  return mergeRecordsByReference(results[0] || [], results[1] || []);
}

export async function fetchAllQuotesFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'customPcQuotes'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'customPcQuotes');
  }
}

export async function saveCheaperPriceRequestToFirestore(reqDoc: any): Promise<void> {
  const id = String(reqDoc?.id || reqDoc?.referenceNumber || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  const normEmail = normalizeTrackingEmail(reqDoc?.email || '');
  if (!id || !normEmail) throw new Error('Price match ID and email are required.');
  const now = new Date().toISOString();
  const payload = stripUndefinedDeep({
    id,
    referenceNumber: String(reqDoc.referenceNumber || id),
    customerUid: auth.currentUser?.uid ?? null,
    customerName: String(reqDoc.customerName || '').trim().slice(0, 120),
    email: normEmail,
    phone: reqDoc.phone ? String(reqDoc.phone).trim().slice(0, 40) : null,
    partId: reqDoc.partId ? String(reqDoc.partId).slice(0, 80) : null,
    partName: String(reqDoc.partName || '').trim().slice(0, 200),
    category: String(reqDoc.category || 'component').slice(0, 50),
    centreComPrice: Math.max(0, Number(reqDoc.centreComPrice || 0)),
    centreComUrl: String(reqDoc.centreComUrl || 'https://www.centrecom.com.au').slice(0, 500),
    competitorName: String(reqDoc.competitorName || '').slice(0, 120),
    competitorUrl: String(reqDoc.competitorUrl || '').slice(0, 500),
    competitorPrice: Math.max(0, Number(reqDoc.competitorPrice || 0)),
    priceDelta: Math.max(0, Number(reqDoc.priceDelta || 0)),
    isBrandNew: Boolean(reqDoc.isBrandNew !== false),
    isInStock: Boolean(reqDoc.isInStock !== false),
    notes: reqDoc.notes ? String(reqDoc.notes).slice(0, 1000) : '',
    verificationOutcome: ['verified', 'needs_review', 'rejected'].includes(reqDoc.verificationOutcome)
      ? reqDoc.verificationOutcome
      : 'needs_review',
    verificationReason: String(reqDoc.verificationReason || '').slice(0, 500),
    status: reqDoc.status === 'rejected' ? 'rejected' : 'pending',
    createdAt: String(reqDoc.createdAt || now),
    updatedAt: String(reqDoc.updatedAt || now)
  });
  try {
    await setDoc(doc(db, 'cheaperPriceRequests', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `cheaperPriceRequests/${id}`);
  }
  await upsertCustomerRecordToFirestore({
    email: normEmail,
    uid: auth.currentUser?.uid ?? null,
    displayName: payload.customerName,
    phone: payload.phone || undefined,
    source: 'cheaper_price_request'
  });
}

export async function fetchAllCheaperPriceRequestsFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'cheaperPriceRequests'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'cheaperPriceRequests');
  }
}

export async function updateCheaperPriceRequestStatusInFirestoreAdmin(
  requestItem: any,
  status: 'pending' | 'approved' | 'rejected' | 'more_info'
): Promise<void> {
  if (!isFirebaseAdminSignedIn() || !requestItem?.id) return;
  const id = String(requestItem.id).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  try {
    await setDoc(
      doc(db, 'cheaperPriceRequests', id),
      stripUndefinedDeep({
        ...requestItem,
        id,
        status,
        updatedAt: new Date().toISOString()
      }),
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `cheaperPriceRequests/${id}`);
  }
}

export async function saveCustomerMotherboardToFirestore(record: any): Promise<void> {
  const id = String(record?.id || record?.referenceNumber || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  if (!id) throw new Error('Motherboard record ID is required.');
  const now = new Date().toISOString();
  const payload = stripUndefinedDeep({
    id,
    referenceNumber: String(record.referenceNumber || id),
    customerUid: auth.currentUser?.uid ?? null,
    customerName: record.customerName ? String(record.customerName).slice(0, 120) : null,
    email: record.email ? normalizeTrackingEmail(record.email) : null,
    sourceType: record.sourceType === 'catalogue_conversion' ? 'catalogue_conversion' : 'custom_entry',
    cataloguePartId: record.cataloguePartId || null,
    brand: String(record.brand || '').slice(0, 80),
    model: String(record.model || '').slice(0, 160),
    productUrl: record.productUrl ? String(record.productUrl).slice(0, 500) : null,
    conditionNotes: record.conditionNotes ? String(record.conditionNotes).slice(0, 1000) : null,
    researchedSpecs: record.researchedSpecs || null,
    researchStatus: record.researchStatus || 'manual_review',
    compatibilityStatus: record.compatibilityStatus || 'warning',
    compatibilityNotes: Array.isArray(record.compatibilityNotes) ? record.compatibilityNotes : [],
    currentBuildSummary: record.currentBuildSummary || {},
    adminStatus: 'pending',
    adminNotes: null,
    createdAt: String(record.createdAt || now),
    updatedAt: String(record.updatedAt || now)
  });
  try {
    await setDoc(doc(db, 'customerSuppliedMotherboards', id), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `customerSuppliedMotherboards/${id}`);
  }
}

export async function fetchAllCustomerMotherboardsFromFirestoreAdmin(): Promise<any[]> {
  if (!isFirebaseAdminSignedIn()) return [];
  try {
    const snap = await getDocs(collection(db, 'customerSuppliedMotherboards'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, 'customerSuppliedMotherboards');
  }
}

export async function updateCustomerMotherboardInFirestoreAdmin(
  record: any,
  adminStatus: string,
  adminNotes?: string
): Promise<void> {
  if (!isFirebaseAdminSignedIn() || !record?.id) return;
  const id = String(record.id).trim().replace(/[^a-zA-Z0-9_-]/g, '-');
  try {
    await setDoc(
      doc(db, 'customerSuppliedMotherboards', id),
      stripUndefinedDeep({
        ...record,
        id,
        adminStatus,
        adminNotes: adminNotes !== undefined ? String(adminNotes).slice(0, 2000) : record.adminNotes ?? null,
        updatedAt: new Date().toISOString()
      }),
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `customerSuppliedMotherboards/${id}`);
  }
}

// ==========================================
// 6. SITE CONFIG & ASSEMBLY PACKAGES (/assemblyPackages & /siteConfig)
// ==========================================

export async function syncAssemblyPackagesToFirestoreAdmin(packages: any[]): Promise<void> {
  if (!isFirebaseAdminSignedIn() || !Array.isArray(packages)) return;
  const now = new Date().toISOString();
  try {
    const batch = writeBatch(db);
    for (const pkg of packages) {
      const id = String(pkg.id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '-');
      if (!id) continue;
      batch.set(
        doc(db, 'assemblyPackages', id),
        stripUndefinedDeep({
          packageId: id,
          id,
          name: String(pkg.name || id).slice(0, 120),
          price: Math.max(0, Number(pkg.price || 0)),
          shortSummary: String(pkg.shortSummary || '').slice(0, 200),
          description: String(pkg.description || '').slice(0, 1000),
          includes: Array.isArray(pkg.includes) ? pkg.includes.map(String) : [],
          enabled: pkg.enabled !== false,
          updatedAt: now
        }),
        { merge: true }
      );
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'assemblyPackages');
  }
}

export async function fetchAssemblyPackagesFromFirestore(): Promise<any[]> {
  try {
    const snap = await getDocs(collection(db, 'assemblyPackages'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.data()?.packageId || d.id }));
  } catch (err) {
    console.warn('Firestore fetchAssemblyPackages warning:', err);
    return [];
  }
}

export async function saveSiteConfigToFirestoreAdmin(
  configId: 'shipping' | 'notifications',
  data: Record<string, any>
): Promise<void> {
  if (!isFirebaseAdminSignedIn()) return;
  try {
    await setDoc(
      doc(db, 'siteConfig', configId),
      stripUndefinedDeep({
        id: configId,
        ...data,
        updatedAt: new Date().toISOString(),
        updatedBy: String(auth.currentUser?.email || ADMIN_EMAIL).slice(0, 150)
      }),
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `siteConfig/${configId}`);
  }
}

export async function fetchShippingConfigFromFirestore(): Promise<Record<string, any> | null> {
  try {
    const snap = await getDoc(doc(db, 'siteConfig', 'shipping'));
    if (!snap.exists()) return null;
    return { ...snap.data(), id: snap.id };
  } catch (err) {
    console.warn('Firestore fetchShippingConfig warning:', err);
    return null;
  }
}

// ==========================================
// 7. PRODUCT CATALOGUE SYNC (/products/{productId})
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
    handleFirestoreError(err, OperationType.WRITE, `products/${mapped.productId}`);
  }
}

export async function deleteProductFromFirestore(productId: string): Promise<boolean> {
  if (!isFirebaseAdminSignedIn() || !productId) return false;
  try {
    await deleteDoc(doc(db, 'products', productId));
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `products/${productId}`);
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
      handleFirestoreError(err, OperationType.WRITE, `products(batch_${i})`);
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
// 8. PREBUILT PC REVIEW & PUBLISH SYNC (/prebuilts/{prebuiltId})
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
    handleFirestoreError(err, OperationType.WRITE, `prebuilts/${prebuiltId}`);
  }
}

// ==========================================
// 9. ENCRYPTED ADMIN GEMINI VAULT (/adminSettings/gemini)
// ==========================================

export async function saveGeminiVaultToFirestore(params: {
  envelope?: Record<string, any> | null;
  settings?: Record<string, any> | null;
}): Promise<boolean> {
  if (!isFirebaseAdminSignedIn()) return false;
  const env = params.envelope || null;
  const s = params.settings || {};
  const now = new Date().toISOString();

  const payload = stripUndefinedDeep({
    id: 'gemini',
    ...(env && env.iv && env.tag && env.ciphertext
      ? {
          v: 1,
          iv: String(env.iv).slice(0, 128),
          tag: String(env.tag).slice(0, 128),
          ciphertext: String(env.ciphertext).slice(0, 2000),
          maskedPreview: String(env.maskedPreview || s.maskedKey || '••••••••').slice(0, 64)
        }
      : {}),
    selectedModel: String(s.selectedModel || 'gemini-4-hydrogen').slice(0, 80),
    autoApplyVerifiedMatches: s.autoApplyVerifiedMatches !== false,
    lastTestedAt: s.lastTestedAt ? String(s.lastTestedAt).slice(0, 64) : undefined,
    lastTestOk: typeof s.lastTestOk === 'boolean' ? s.lastTestOk : null,
    lastTestModel: s.lastTestModel ? String(s.lastTestModel).slice(0, 80) : undefined,
    lastTestMessage: s.lastTestMessage ? String(s.lastTestMessage).slice(0, 500) : undefined,
    lastTestError: s.lastTestError ? String(s.lastTestError).slice(0, 500) : undefined,
    lastSuccessfulConnectedAt: s.lastSuccessfulConnectedAt
      ? String(s.lastSuccessfulConnectedAt).slice(0, 64)
      : undefined,
    lastSuccessfulModel: s.lastSuccessfulModel ? String(s.lastSuccessfulModel).slice(0, 80) : undefined,
    lastTestLatencyMs: typeof s.lastTestLatencyMs === 'number' ? s.lastTestLatencyMs : undefined,
    lastRunAt: s.lastRunAt ? String(s.lastRunAt).slice(0, 64) : undefined,
    lastRunSummary: s.lastRunSummary ? String(s.lastRunSummary).slice(0, 500) : undefined,
    updatedAt: now,
    updatedBy: String(auth.currentUser?.email || ADMIN_EMAIL).slice(0, 150)
  });

  try {
    await setDoc(doc(db, 'adminSettings', 'gemini'), payload, { merge: true });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'adminSettings/gemini');
  }
}

export async function loadGeminiVaultFromFirestore(): Promise<Record<string, any> | null> {
  if (!isFirebaseAdminSignedIn()) return null;
  try {
    const snap = await getDoc(doc(db, 'adminSettings', 'gemini'));
    if (!snap.exists()) return null;
    return { ...snap.data(), id: snap.id };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'adminSettings/gemini');
  }
}

export async function clearGeminiKeyFromFirestoreVault(settings?: Record<string, any> | null): Promise<boolean> {
  if (!isFirebaseAdminSignedIn()) return false;
  const s = settings || {};
  try {
    await setDoc(
      doc(db, 'adminSettings', 'gemini'),
      stripUndefinedDeep({
        id: 'gemini',
        v: null,
        iv: null,
        tag: null,
        ciphertext: null,
        maskedPreview: null,
        selectedModel: String(s.selectedModel || 'gemini-4-hydrogen').slice(0, 80),
        autoApplyVerifiedMatches: s.autoApplyVerifiedMatches !== false,
        lastTestOk: null,
        updatedAt: new Date().toISOString(),
        updatedBy: String(auth.currentUser?.email || ADMIN_EMAIL).slice(0, 150)
      }),
      { merge: true }
    );
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'adminSettings/gemini');
  }
}
