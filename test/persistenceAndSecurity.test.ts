import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeCustomerId,
  buildCustomerFirestoreRecord,
  pickNewestCustomerProfile,
  mergeCustomerDirectoryRecords
} from '../src/utils/trackingLookup.ts';
import {
  computeCustomerIdServer,
  buildCustomerAccountOverview
} from '../server/customerAccountHelpers.ts';
import type { DatabaseSchema } from '../server/db.ts';

const readText = (relPath: string) => fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf-8');

test('computeCustomerId matches server computeCustomerIdServer deterministically', async () => {
  const emailA = '  Alex.Taylor@Example.COM  ';
  const emailB = 'alex.taylor@example.com';

  const clientA = await computeCustomerId(emailA);
  const clientB = await computeCustomerId(emailB);
  const serverId = computeCustomerIdServer(emailA);

  assert.match(clientA, /^cust-[a-f0-9]{20}$/);
  assert.equal(clientA, clientB);
  assert.equal(clientA, serverId);
});

test('buildCustomerFirestoreRecord preserves existing fields and honors overwriteEmpty on admin edits', () => {
  const id = 'cust-0123456789abcdef0123';
  const initial = buildCustomerFirestoreRecord({
    customerId: id,
    uid: 'uid-abc',
    email: 'Jamie@Example.com',
    displayName: 'Jamie Lee',
    phone: '0411 222 333',
    address: '100 Chapel St',
    suburb: 'Windsor',
    state: 'VIC',
    postcode: '3181',
    notes: 'Prefers SMS updates',
    source: 'customer_account'
  });

  assert.equal(initial.email, 'jamie@example.com');
  assert.equal(initial.fullName, 'Jamie Lee');
  assert.equal(initial.address, '100 Chapel St');
  assert.equal(initial.notes, 'Prefers SMS updates');

  // Guest / secondary submission with empty optional fields must not wipe existing notes or address
  const guestMerge = buildCustomerFirestoreRecord(
    {
      customerId: id,
      email: 'jamie@example.com',
      displayName: 'Jamie Lee',
      phone: '',
      address: '',
      source: 'repair_request'
    },
    initial
  );
  assert.equal(guestMerge.address, '100 Chapel St');
  assert.equal(guestMerge.phone, '0411 222 333');
  assert.equal(guestMerge.notes, 'Prefers SMS updates');

  // Admin explicit edit with overwriteEmpty clears cleared fields and updates non-empty ones
  const adminEdit = buildCustomerFirestoreRecord(
    {
      customerId: id,
      email: 'jamie@example.com',
      displayName: 'Jamie L.',
      phone: '0499 000 111',
      address: '',
      suburb: 'Prahran',
      state: 'VIC',
      postcode: '3181',
      notes: 'Updated workshop note',
      source: 'admin_portal'
    },
    initial,
    { overwriteEmpty: true }
  );
  assert.equal(adminEdit.fullName, 'Jamie L.');
  assert.equal(adminEdit.phone, '0499 000 111');
  assert.equal(adminEdit.address, '');
  assert.equal(adminEdit.suburb, 'Prahran');
  assert.equal(adminEdit.notes, 'Updated workshop note');
});

test('pickNewestCustomerProfile & mergeCustomerDirectoryRecords unify multi-source records by timestamp', () => {
  const older = {
    customerId: 'cust-11111111111111111111',
    email: 'sam@example.com',
    displayName: 'Sam',
    phone: '0400 111 222',
    address: '10 High St',
    suburb: 'St Kilda',
    state: 'VIC',
    postcode: '3182',
    notes: 'Old note',
    updatedAt: '2026-01-01T10:00:00.000Z'
  };
  const newer = {
    customerId: 'cust-11111111111111111111',
    email: 'sam@example.com',
    displayName: 'Sam Patel',
    phone: '0400 999 888',
    address: '22 Fitzroy St',
    suburb: 'St Kilda',
    state: 'VIC',
    postcode: '3182',
    notes: 'Newest note',
    updatedAt: '2026-02-15T12:00:00.000Z'
  };

  const newest = pickNewestCustomerProfile([older, newer]);
  assert.equal(newest.displayName, 'Sam Patel');
  assert.equal(newest.phone, '0400 999 888');
  assert.equal(newest.address, '22 Fitzroy St');
  assert.equal(newest.notes, 'Newest note');

  const mergedDir = mergeCustomerDirectoryRecords(
    [{ ...older, totalOrders: 1, totalSpentAUD: 1200, references: [{ id: 'ord-1', referenceNumber: 'QTR-PC-1' }] }],
    [{ ...newer, totalRepairs: 2, references: [{ id: 'rep-1', referenceNumber: 'QTR-REP-1' }] }]
  );
  assert.equal(mergedDir.length, 1);
  assert.equal(mergedDir[0].name, 'Sam Patel');
  assert.equal(mergedDir[0].address, '22 Fitzroy St');
  assert.equal(mergedDir[0].totalOrders, 1);
  assert.equal(mergedDir[0].totalRepairs, 2);
  assert.equal(mergedDir[0].references.length, 2);
});

test('buildCustomerAccountOverview includes customerId, address, notes, and savedBuilds', () => {
  const db = {
    reviews: [],
    repairRequests: [],
    upgradeRequests: [],
    customPcQuotes: [],
    contactMessages: [],
    pcOrders: [],
    shippingConfig: { normalPrice: 25, normalTimeframe: '3-5 days', expressPrice: 49, expressTimeframe: '1-2 days' },
    assemblyPackages: [],
    notificationSettings: {} as any,
    cheaperPriceRequests: [],
    customerSuppliedMotherboards: [],
    gmailAuditLogs: [],
    callLogs: [],
    smsLogs: [],
    smsOptOuts: [],
    appointments: [],
    dailyMonitorRuns: [],
    pricingConfig: {} as any,
    securityLogs: [],
    customerProfiles: {},
    customerSavedBuilds: [],
    geminiAutomationConfig: {} as any,
    prebuiltReviews: {},
    customPrebuiltDrafts: []
  } as unknown as DatabaseSchema;
  const email = 'pat@example.com';
  const cid = computeCustomerIdServer(email);
  db.customerProfiles[email] = {
    customerId: cid,
    uid: 'uid-pat',
    email,
    displayName: 'Pat Nguyen',
    phone: '0412 345 678',
    address: '88 Glenhuntly Rd',
    suburb: 'Elsternwick',
    state: 'VIC',
    postcode: '3185',
    notes: 'VIP workshop customer',
    createdAt: '2026-01-10T00:00:00.000Z',
    updatedAt: '2026-02-01T00:00:00.000Z'
  };
  db.customerSavedBuilds.push({
    id: 'bld-pat-1',
    email,
    name: 'Pat 1440p Gaming Rig',
    platform: 'AMD',
    partIds: { cpu: 'amd-ryzen-7-7800x3d' },
    totalAud: 2499,
    createdAt: '2026-02-01T00:00:00.000Z',
    updatedAt: '2026-02-02T00:00:00.000Z'
  });

  const overview = buildCustomerAccountOverview(db, email);
  assert.equal(overview.profile.customerId, cid);
  assert.equal(overview.profile.address, '88 Glenhuntly Rd');
  assert.equal(overview.profile.notes, 'VIP workshop customer');
  assert.equal(overview.savedBuilds.length, 1);
  assert.equal(overview.savedBuilds[0].name, 'Pat 1440p Gaming Rig');
});

test('Client forms and builder propagate Firestore persistence errors without silent swallowing', () => {
  const checkout = readText('src/pages/CheckoutPage.tsx');
  assert.doesNotMatch(checkout, /console\.warn\([^)]*saveOrderToFirestore|Firestore order persistence warning/);

  const repairs = readText('src/pages/RepairsPage.tsx');
  assert.doesNotMatch(repairs, /firestoreWarning/);
  assert.match(repairs, /await saveRepairToFirestore\(/);

  const servicePage = readText('src/pages/ComputerServicePage.tsx');
  assert.match(servicePage, /await saveRepairToFirestore\(/);
  assert.match(servicePage, /await saveUpgradeRequestToFirestore\(/);

  const builder = readText('src/components/PcPartPickerBuilder.tsx');
  assert.match(builder, /saveSavedBuildToFirestore/);
  assert.match(builder, /deleteSavedBuildFromFirestore/);
  assert.match(builder, /saveCustomPcQuoteToFirestore/);
  assert.match(builder, /fetchCustomerSavedBuildsFromFirestore/);

  const prebuiltAdmin = readText('src/components/AdminPrebuiltReviewSection.tsx');
  assert.doesNotMatch(prebuiltAdmin, /syncPrebuiltReviewToFirestore\([^)]*\)\.catch/);

  const geminiAdmin = readText('src/components/AdminGeminiAutomationSection.tsx');
  assert.doesNotMatch(geminiAdmin, /saveGeminiVaultToFirestore\([^)]*\)\.catch/);
  assert.doesNotMatch(geminiAdmin, /syncAllProductsToFirestore\([^)]*\)\.catch/);
});

test('Every collection in firebase-blueprint.json is secured in firestore.rules with zero wildcard open rules', () => {
  const blueprint = JSON.parse(readText('firebase-blueprint.json'));
  const rules = readText('firestore.rules');

  assert.doesNotMatch(rules, /allow\s+(read|write)\s*:\s*if\s+true\b/);
  assert.match(rules, /match \/\{document=\*\*\}\s*\{\s*allow read, write: if false;\s*\}/);

  const topCollections = new Set<string>();
  for (const colPath of Object.keys(blueprint.firestore || {})) {
    const firstSeg = colPath.split('/').filter(Boolean)[0];
    if (firstSeg) topCollections.add(firstSeg);
  }

  for (const colName of topCollections) {
    assert.match(
      rules,
      new RegExp(`match \\/${colName}\\/\\{`),
      `Expected explicit match block for /${colName}/ in firestore.rules`
    );
  }

  // Verify admin update support on /users/{uid} and /customers/{customerId}
  const usersBlock = rules.slice(rules.indexOf('match /users/{uid}'), rules.indexOf('match /customers/{customerId}'));
  assert.match(usersBlock, /isAdmin\(\)/);
  assert.match(usersBlock, /email_verified == true/);

  // Verify subcollections under pcOrders are matched
  assert.match(rules, /match \/parts\/\{partId\}/);
  assert.match(rules, /match \/tests\/\{testId\}/);
  assert.match(rules, /match \/notifications\/\{notificationId\}/);
});
