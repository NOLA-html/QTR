import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  computeTrackingLookupHash,
  computePublicRepairRefHash,
  stripUndefinedDeep,
  buildRepairFirestoreRecord,
  buildPublicRepairStatusFromRepair,
  buildTrackingLookupFromRepair,
  buildOrderFirestoreRecord,
  buildTrackingLookupFromOrder,
  mergeRecordsByReference
} from '../src/utils/trackingLookup';
import {
  ADMIN_ORDER_CATEGORY_FILTERS,
  ADMIN_REPAIR_CATEGORY_FILTERS,
  matchesOrderCategoryFilter,
  matchesRepairCategoryFilter
} from '../src/utils/orderRepairFilters';
import { buildCustomerSafeRepairDto } from '../server/orderLogic';

const DATA_FILES = [
  'data/db.json',
  'data/centrecom_products.json',
  'data/catalogue_import_history.json',
  'data/catalog_import_history.json'
];

const fileBackups = new Map<string, string | null>();
let server: http.Server;
let baseUrl = '';

async function apiFetch(route: string, options: RequestInit = {}) {
  const res = await fetch(`${baseUrl}${route}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json };
}

test.before(async () => {
  process.env.QTR_NO_LISTEN = '1';
  for (const rel of DATA_FILES) {
    const abs = path.resolve(process.cwd(), rel);
    fileBackups.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null);
  }
  const serverMod = await import('../server');
  server = http.createServer(serverMod.app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

test.after(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
  for (const [abs, content] of fileBackups.entries()) {
    if (content === null) {
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } else {
      fs.writeFileSync(abs, content, 'utf-8');
    }
  }
});

test('computeTrackingLookupHash normalizes case/whitespace deterministically (64-char hex)', async () => {
  const h1 = await computeTrackingLookupHash('QTR-REP-1234', 'Customer@Example.COM');
  const h2 = await computeTrackingLookupHash('  qtr-rep-1234 ', ' customer@example.com  ');
  const h3 = await computeTrackingLookupHash('QTR-REP-1234', 'other@example.com');

  assert.equal(h1.length, 64);
  assert.match(h1, /^[a-f0-9]{64}$/);
  assert.equal(h1, h2);
  assert.notEqual(h1, h3);
});

test('stripUndefinedDeep removes undefined properties and preserves nulls/nested data', () => {
  const cleaned = stripUndefinedDeep({
    id: 'QTR-REP-1',
    estimatedCompletion: null,
    optionalField: undefined,
    nested: { a: 1, b: undefined, c: ['ok', undefined] }
  });
  assert.deepEqual(cleaned, {
    id: 'QTR-REP-1',
    estimatedCompletion: null,
    nested: { a: 1, c: ['ok'] }
  });
});

test('Firestore repair & order builders generate complete records without attachment blob or private PII leak on lookup', async () => {
  const lookupHash = await computeTrackingLookupHash('QTR-REP-2026-8888', 'alex@example.com');
  const repairDoc = buildRepairFirestoreRecord({
    referenceNumber: 'QTR-REP-2026-8888',
    customerUid: 'uid-alex-1',
    lookupHash,
    customerName: 'Alex Test',
    email: 'Alex@Example.com',
    phone: '0412345678',
    deviceType: 'Desktop PC',
    manufacturerAndModel: 'Custom Ryzen Rig',
    repairCategory: 'No Display',
    problemDescription: 'No signal after GPU reseat',
    attachmentFileName: 'photo.png',
    estimatedCompletion: 'Friday 4 PM'
  });

  assert.equal(repairDoc.id, 'QTR-REP-2026-8888');
  assert.equal(repairDoc.email, 'alex@example.com');
  assert.equal(repairDoc.status, 'Received');
  assert.equal(repairDoc.estimatedCompletion, 'Friday 4 PM');
  assert.equal((repairDoc as any).attachment, undefined);

  const lookupDoc = buildTrackingLookupFromRepair(repairDoc, lookupHash);
  assert.equal(lookupDoc.recordType, 'repair');
  assert.equal(lookupDoc.referenceNumber, 'QTR-REP-2026-8888');
  assert.equal((lookupDoc as any).email, undefined);
  assert.equal((lookupDoc as any).phone, undefined);
  assert.equal((lookupDoc as any).privateAdminNotes, undefined);

  const orderHash = await computeTrackingLookupHash('QTR-2026-7777', 'alex@example.com');
  const orderDoc = buildOrderFirestoreRecord({
    order: {
      id: 'ord-1',
      referenceNumber: 'QTR-2026-7777',
      customerName: 'Alex Test',
      email: 'ALEX@EXAMPLE.COM',
      pcId: 'project-eclipse',
      pcName: 'Project Eclipse',
      finalTotal: 2599,
      status: 'Order received'
    },
    customerUid: 'uid-alex-1',
    lookupHash: orderHash
  });
  assert.equal(orderDoc.email, 'alex@example.com');
  assert.equal(orderDoc.customerUid, 'uid-alex-1');

  const orderLookup = buildTrackingLookupFromOrder(orderDoc, orderHash);
  assert.equal(orderLookup.recordType, 'pc_order');
  assert.equal((orderLookup as any).email, undefined);
  assert.equal((orderLookup as any).shippingAddress, undefined);
});

test('mergeRecordsByReference merges Firestore and API records keeping the freshest update', () => {
  const firestoreRows = [
    {
      referenceNumber: 'QTR-REP-1',
      status: 'Repairing',
      technicianNotes: 'Bench testing VRAM',
      updatedAt: '2026-12-01T10:00:00.000Z'
    },
    {
      referenceNumber: 'QTR-REP-ONLY-FS',
      status: 'Received',
      updatedAt: '2026-12-01T09:00:00.000Z'
    }
  ];
  const apiRows = [
    {
      referenceNumber: 'QTR-REP-1',
      status: 'Received',
      email: 'user@example.com',
      updatedAt: '2026-12-01T08:00:00.000Z'
    }
  ];

  const merged = mergeRecordsByReference<Record<string, any>>(firestoreRows, apiRows);
  assert.equal(merged.length, 2);
  const first = merged.find((r) => r.referenceNumber === 'QTR-REP-1')!;
  assert.equal(first.status, 'Repairing');
  assert.equal(first.email, 'user@example.com');
  assert.equal(first.technicianNotes, 'Bench testing VRAM');
});

test('Admin order and repair category filter helpers match expected workflow stages', () => {
  assert.deepEqual(Array.from(ADMIN_ORDER_CATEGORY_FILTERS), [
    'All',
    'Pending',
    'Processing',
    'Completed',
    'Cancelled'
  ]);
  assert.equal(matchesOrderCategoryFilter('Order received', 'Pending'), true);
  assert.equal(matchesOrderCategoryFilter('Assembly started', 'Processing'), true);
  assert.equal(matchesOrderCategoryFilter('Completed or collected', 'Completed'), true);
  assert.equal(matchesOrderCategoryFilter('Cancelled', 'Cancelled'), true);
  assert.equal(matchesOrderCategoryFilter('Completed or collected', 'Pending'), false);

  assert.deepEqual(Array.from(ADMIN_REPAIR_CATEGORY_FILTERS), [
    'All',
    'Awaiting inspection',
    'Diagnosing',
    'Awaiting parts',
    'In repair',
    'Ready for collection',
    'Completed'
  ]);
  assert.equal(matchesRepairCategoryFilter('Received', 'Awaiting inspection'), true);
  assert.equal(matchesRepairCategoryFilter('Awaiting Customer Approval', 'Diagnosing'), true);
  assert.equal(matchesRepairCategoryFilter('Waiting for Parts', 'Awaiting parts'), true);
  assert.equal(matchesRepairCategoryFilter('Repairing', 'In repair'), true);
  assert.equal(matchesRepairCategoryFilter('Ready for Collection or Return', 'Ready for collection'), true);
  assert.equal(matchesRepairCategoryFilter('Completed', 'Completed'), true);
});

test('buildCustomerSafeRepairDto masks PII in reference_only mode and includes estimatedCompletion for verified lookup', () => {
  const repair = {
    id: 'QTR-REP-DTO',
    referenceNumber: 'QTR-REP-DTO',
    customerName: 'Jordan Lee',
    email: 'jordan@example.com',
    deviceType: 'Laptop',
    manufacturerAndModel: 'ThinkPad X1',
    operatingSystem: 'Windows 11',
    repairCategory: 'Battery Replacement',
    problemDescription: 'Battery swollen',
    serviceSpeed: 'Regular',
    expressFee: 0,
    status: 'Received',
    estimatedCompletion: 'Tue 2 PM',
    technicianNotes: 'Parts queued',
    privateAdminNotes: 'Internal supplier margin',
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z'
  } as any;

  const masked = buildCustomerSafeRepairDto(repair, { accessVia: 'reference_only' });
  assert.equal(masked.customerName, undefined);
  assert.equal(masked.email, undefined);
  assert.equal((masked as any).privateAdminNotes, undefined);

  const verified = buildCustomerSafeRepairDto(repair, { accessVia: 'email_verified' });
  assert.equal(verified.customerName, 'Jordan Lee');
  assert.equal(verified.email, 'jordan@example.com');
  assert.equal(verified.estimatedCompletion, 'Tue 2 PM');
  assert.equal((verified as any).privateAdminNotes, undefined);
});

test('POST /api/repairs + /api/track roundtrip persists submission and protects PII', async () => {
  const res = await apiFetch('/api/repairs', {
    method: 'POST',
    body: JSON.stringify({
      customerName: 'Sam Guest',
      email: 'sam.guest@example.com',
      phone: '0400 111 222',
      deviceType: 'Desktop PC',
      manufacturerAndModel: 'MSI B650 Rig',
      operatingSystem: 'Windows 11',
      repairCategory: 'Thermal / Overheating',
      problemDescription: 'CPU hits 95C under light load',
      turnsOn: 'Yes',
      serviceSpeed: 'Regular'
    })
  });
  assert.equal(res.status, 201);
  assert.equal(res.json.status, 'Received');
  const ref = res.json.referenceNumber;
  assert.ok(ref.startsWith('QTR-REP-'));

  const bareTrack = await apiFetch(`/api/track/${encodeURIComponent(ref)}`);
  assert.equal(bareTrack.status, 200);
  assert.equal(bareTrack.json.accessMode, 'reference_only');
  assert.equal(bareTrack.json.record.email, undefined);

  const emailTrack = await apiFetch('/api/track', {
    method: 'POST',
    body: JSON.stringify({ referenceNumber: ref, email: 'sam.guest@example.com' })
  });
  assert.equal(emailTrack.status, 200);
  assert.equal(emailTrack.json.accessMode, 'email');
  assert.equal(emailTrack.json.record.customerName, 'Sam Guest');
  assert.equal(emailTrack.json.record.problemDescription, 'CPU hits 95C under light load');
});

test('computePublicRepairRefHash & buildPublicRepairStatusFromRepair enforce zero PII on reference-only lookups', async () => {
  const refHash1 = await computePublicRepairRefHash('QTR-REP-2026-9911');
  const refHash2 = await computePublicRepairRefHash(' qtr-rep-2026-9911  ');
  assert.equal(refHash1.length, 64);
  assert.equal(refHash1, refHash2);

  const publicDoc = buildPublicRepairStatusFromRepair(
    {
      referenceNumber: 'QTR-REP-2026-9911',
      customerName: 'Private Customer',
      email: 'private@example.com',
      phone: '0499888777',
      deviceType: 'Desktop PC',
      manufacturerAndModel: 'Custom X670E Tower',
      repairCategory: 'Boot Failure',
      problemDescription: 'Confidential serial/password notes here',
      technicianNotes: 'Internal bench notes',
      privateAdminNotes: 'Margin calculation',
      repairQuote: { amountAUD: 220, approvalStatus: 'pending' },
      serviceSpeed: 'Express',
      status: 'Awaiting Customer Approval',
      estimatedCompletion: 'Tomorrow 3 PM',
      stageHistory: [{ stage: 'Received', updatedAt: '2026-12-01T00:00:00.000Z', note: 'Private note' }],
      customerUpdates: [{ message: 'Status update ready', updatedAt: '2026-12-01T01:00:00.000Z' }],
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T01:00:00.000Z'
    },
    refHash1
  );

  assert.equal(publicDoc.refHash, refHash1);
  assert.equal(publicDoc.referenceNumber, 'QTR-REP-2026-9911');
  assert.equal(publicDoc.deviceType, 'Desktop PC');
  assert.equal(publicDoc.status, 'Awaiting Customer Approval');
  for (const forbiddenKey of [
    'customerName',
    'email',
    'phone',
    'problemDescription',
    'technicianNotes',
    'privateAdminNotes',
    'repairQuote'
  ]) {
    assert.equal((publicDoc as any)[forbiddenKey], undefined, `Public doc must exclude ${forbiddenKey}`);
  }
});
