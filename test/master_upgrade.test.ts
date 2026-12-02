import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import { BUILDER_PARTS, type BuilderPart } from '../src/data/builderCatalog.ts';
import { BUILD_TEMPLATES, resolveBuildTemplate } from '../src/data/buildTemplates.ts';
import { evaluateBuildCompatibility } from '../src/utils/compatibility.ts';
import {
  evaluateSavedBuildDrift,
  computeBuildCostBreakdown,
  filterStepPartsByCompatibility
} from '../src/utils/savedBuildUtils.ts';
import { verifyFirebaseCustomerTokenWithKey, verifyFirebaseTokenWithKey } from '../server/adminAuth.ts';
import { buildCustomerAccountOverview } from '../server/customerAccountHelpers.ts';
import type { DatabaseSchema } from '../server/db.ts';
import { getPrebuiltPricingBreakdown, ASSEMBLY_MAX_FEE_AUD } from '../src/utils/pricing.ts';

function signFakeFirebaseJwt(
  payload: Record<string, any>,
  privateKey: crypto.KeyObject,
  kid = 'test-kid-1'
): string {
  const encodeB64Url = (obj: Record<string, any>) =>
    Buffer.from(JSON.stringify(obj), 'utf-8').toString('base64url');
  const header = { alg: 'RS256', typ: 'JWT', kid };
  const signingInput = `${encodeB64Url(header)}.${encodeB64Url(payload)}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const signature = signer.sign(privateKey).toString('base64url');
  return `${signingInput}.${signature}`;
}

test('All 10 quick-build templates resolve verified parts and pass compatibility without RED errors', () => {
  assert.equal(BUILD_TEMPLATES.length, 10);

  for (const tpl of BUILD_TEMPLATES) {
    const resolved = resolveBuildTemplate(tpl, BUILDER_PARTS);
    assert.equal(resolved.platform, tpl.platform);
    assert.equal(
      resolved.unavailableCategories.length,
      0,
      `Template "${tpl.name}" has unavailable categories: ${resolved.unavailableCategories.join(', ')}`
    );
    assert.ok(resolved.resolvedCount >= 9, `Template "${tpl.name}" resolved only ${resolved.resolvedCount} parts`);

    const compat = evaluateBuildCompatibility(resolved.selectedParts);
    assert.notEqual(
      compat.status,
      'RED',
      `Template "${tpl.name}" failed compatibility: ${compat.issues.map((i) => i.message).join('; ')}`
    );
    assert.equal(compat.isCompleteBuild, true, `Template "${tpl.name}" should form a complete build`);
  }
});

test('evaluateSavedBuildDrift detects price increases, missing items, and stock alerts', () => {
  const cpu = BUILDER_PARTS.find((p) => p.id === 'cpu-r5-7600')!;
  const gpu = BUILDER_PARTS.find((p) => p.id === 'gpu-xfx-rx7600')!;
  const removedPartId = 'nonexistent-part-999';

  const clonedCatalog: BuilderPart[] = BUILDER_PARTS.map((p) => {
    if (p.id === cpu.id) {
      return { ...p, price: cpu.price + 40 };
    }
    if (p.id === gpu.id) {
      return { ...p, stockStatus: 'low_stock' as any };
    }
    return p;
  });

  const report = evaluateSavedBuildDrift(
    {
      id: 'sb-1',
      name: 'Saved Rig',
      platform: 'AMD',
      partIds: {
        cpu: cpu.id,
        gpu: gpu.id,
        case: removedPartId
      },
      partPrices: {
        [cpu.id]: cpu.price,
        [gpu.id]: gpu.price
      },
      totalAud: cpu.price + gpu.price + 150,
      savedAt: '2026-11-01T00:00:00.000Z'
    },
    clonedCatalog,
    150
  );

  assert.equal(report.hasDrift, true);
  assert.equal(report.priceDiffs.length, 1);
  assert.equal(report.priceDiffs[0].delta, 40);
  assert.ok(report.missingPartIds.includes(removedPartId));
  assert.equal(report.stockAlerts.length, 2); // gpu low_stock + case removed
  assert.ok(report.summaryText?.includes('Saved Rig'));
});

test('computeBuildCostBreakdown cleanly splits core components, optional extras, and assembly fee', () => {
  const cpu = BUILDER_PARTS.find((p) => p.id === 'cpu-r5-7600')!;
  const mobo = BUILDER_PARTS.find((p) => p.id === 'mb-msi-b650m-gaming-plus')!;
  const os = BUILDER_PARTS.find((p) => p.id === 'os-win11-home')!;
  const extraDrive = BUILDER_PARTS.find((p) => p.id === 'ssd-lexar-nq780-1tb')!;

  const breakdown = computeBuildCostBreakdown(
    { cpu, motherboard: mobo, os },
    { motherboard: { brand: 'ASUS', model: 'Customer Board' } },
    [extraDrive],
    [],
    250
  );

  // Motherboard is customer-supplied so its price ($0) is excluded, while coreCountSelected includes both cpu + mobo
  assert.equal(breakdown.coreCountSelected, 2);
  assert.equal(breakdown.coreTotalCount, 8);
  assert.equal(breakdown.coreComponentsSubtotal, cpu.price + extraDrive.price);
  assert.equal(breakdown.optionalExtrasSubtotal, os.price);
  assert.equal(breakdown.assemblyFee, 250);
  assert.equal(
    breakdown.grandTotal,
    cpu.price + extraDrive.price + os.price + 250
  );
});

test('filterStepPartsByCompatibility hides incompatible motherboards by default and exposes reasons when toggled', () => {
  const cpuAm5 = BUILDER_PARTS.find((p) => p.id === 'cpu-r5-7600')!;
  const moboAm5 = BUILDER_PARTS.find((p) => p.id === 'mb-msi-b650m-gaming-plus')!;
  const moboAm4 = BUILDER_PARTS.find((p) => p.id === 'mb-asus-b550m-a')!;

  const hidden = filterStepPartsByCompatibility(
    [moboAm5, moboAm4],
    'motherboard',
    'AMD',
    { cpu: cpuAm5 },
    false
  );
  assert.equal(hidden.visibleParts.length, 1);
  assert.equal(hidden.visibleParts[0].id, moboAm5.id);
  assert.equal(hidden.hiddenIncompatibleCount, 1);
  assert.ok(hidden.incompatibleReasons[moboAm4.id]?.includes('AM4'));

  const shown = filterStepPartsByCompatibility(
    [moboAm5, moboAm4],
    'motherboard',
    'AMD',
    { cpu: cpuAm5 },
    true
  );
  assert.equal(shown.visibleParts.length, 2);
  assert.equal(shown.hiddenIncompatibleCount, 1);
  assert.ok(shown.incompatibleReasons[moboAm4.id]);
});

test('verifyFirebaseCustomerTokenWithKey enforces verified Google identity without granting admin privilege', () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const publicPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const projectId = 'gen-lang-client-0974352825';
  const now = Math.floor(Date.now() / 1000);

  const validCustomerToken = signFakeFirebaseJwt(
    {
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: 'uid-customer-1',
      email: 'customer.one@gmail.com',
      email_verified: true,
      name: 'Customer One',
      iat: now - 30,
      exp: now + 3600
    },
    privateKey
  );

  const customerRes = verifyFirebaseCustomerTokenWithKey(validCustomerToken, publicPem, projectId, now);
  assert.equal(customerRes.valid, true);
  assert.equal(customerRes.email, 'customer.one@gmail.com');

  // Same customer token MUST be rejected by strict admin verifier
  const adminRes = verifyFirebaseTokenWithKey(validCustomerToken, publicPem, projectId, 'n10a.yt@gmail.com', now);
  assert.equal(adminRes.valid, false);
  assert.equal(adminRes.status, 403);

  // Unverified email token must fail customer verification too
  const unverifiedToken = signFakeFirebaseJwt(
    {
      aud: projectId,
      iss: `https://securetoken.google.com/${projectId}`,
      sub: 'uid-unverified',
      email: 'unverified@gmail.com',
      email_verified: false,
      iat: now - 30,
      exp: now + 3600
    },
    privateKey
  );
  const unverifiedRes = verifyFirebaseCustomerTokenWithKey(unverifiedToken, publicPem, projectId, now);
  assert.equal(unverifiedRes.valid, false);
  assert.equal(unverifiedRes.status, 403);
});

test('buildCustomerAccountOverview strictly isolates orders, repairs, saved builds, and notifications by email', () => {
  const mockDb = {
    pcOrders: [
      {
        id: 'ord-a',
        referenceNumber: 'QTR-ORD-A',
        customerName: 'Alice Customer',
        email: 'alice@gmail.com',
        phone: '0400111222',
        shippingAddress: { addressLine1: '1 Main St', suburb: 'Melbourne', state: 'VIC', postcode: '3000' },
        pcId: 'custom',
        pcName: 'Alice Custom',
        pcBasePrice: 2000,
        components: [],
        buildService: { id: 'full', name: 'Full Assembly', price: 250, description: '' },
        subtotalBeforeDelivery: 2250,
        deliveryMethod: { id: 'pickup', name: 'Workshop Collection', price: 0, timeframe: 'Same day' },
        finalTotal: 2250,
        paymentMethod: 'card',
        status: 'Order received',
        stageHistory: [],
        partsList: [],
        orderTests: { overallStatus: 'Pending' },
        notifications: [{ id: 'n1', subject: 'Order Confirmed', message: 'Hi Alice', sentAt: '2026-11-30T10:00:00Z' }],
        createdAt: '2026-11-30T10:00:00Z',
        updatedAt: '2026-11-30T10:00:00Z'
      },
      {
        id: 'ord-b',
        referenceNumber: 'QTR-ORD-B',
        customerName: 'Bob Other',
        email: 'bob@gmail.com',
        phone: '0499888777',
        shippingAddress: { addressLine1: '99 Secret Rd', suburb: 'Richmond', state: 'VIC', postcode: '3121' },
        pcId: 'custom',
        pcName: 'Bob Private PC',
        pcBasePrice: 3000,
        components: [],
        buildService: { id: 'full', name: 'Full Assembly', price: 250, description: '' },
        subtotalBeforeDelivery: 3250,
        deliveryMethod: { id: 'pickup', name: 'Workshop Collection', price: 0, timeframe: 'Same day' },
        finalTotal: 3250,
        paymentMethod: 'card',
        status: 'Order received',
        stageHistory: [],
        partsList: [],
        orderTests: { overallStatus: 'Pending' },
        notifications: [{ id: 'n2', subject: 'Secret Note', message: 'Hi Bob', sentAt: '2026-11-30T11:00:00Z' }],
        createdAt: '2026-11-30T11:00:00Z',
        updatedAt: '2026-11-30T11:00:00Z'
      }
    ],
    repairRequests: [],
    upgradeRequests: [],
    customPcQuotes: [],
    customerProfiles: {},
    customerSavedBuilds: [
      {
        id: 'sb-alice',
        email: 'alice@gmail.com',
        name: 'Alice Rig',
        platform: 'AMD',
        partIds: { cpu: 'cpu-r5-7600' },
        totalAud: 1500,
        createdAt: '2026-11-30T10:00:00Z',
        updatedAt: '2026-11-30T10:00:00Z'
      },
      {
        id: 'sb-bob',
        email: 'bob@gmail.com',
        name: 'Bob Rig',
        platform: 'Intel',
        partIds: { cpu: 'cpu-i9-14900k' },
        totalAud: 4000,
        createdAt: '2026-11-30T10:00:00Z',
        updatedAt: '2026-11-30T10:00:00Z'
      }
    ]
  } as unknown as DatabaseSchema;

  const aliceOverview = buildCustomerAccountOverview(mockDb, 'ALICE@gmail.com');
  assert.equal(aliceOverview.orders.length, 1);
  assert.equal(aliceOverview.orders[0].referenceNumber, 'QTR-ORD-A');
  assert.equal(aliceOverview.savedBuilds.length, 1);
  assert.equal(aliceOverview.savedBuilds[0].id, 'sb-alice');
  assert.equal(aliceOverview.notifications.length, 1);
  assert.equal(aliceOverview.notifications[0].referenceNumber, 'QTR-ORD-A');
});

test('Prebuilt pricing includes Full Assembly (A$250 value) automatically with zero extra surcharge', () => {
  const breakdown = getPrebuiltPricingBreakdown(1999);
  assert.equal(breakdown.partsSubtotal, 1999);
  assert.equal(breakdown.includedAssemblyValue, ASSEMBLY_MAX_FEE_AUD);
  assert.equal(breakdown.minAssemblyFee, 0);
  assert.equal(breakdown.maxAssemblyFee, 0);
  assert.equal(breakdown.assembledMaxPrice, 1999 + ASSEMBLY_MAX_FEE_AUD);
});

test('Customer account endpoint rejects unauthenticated requests cleanly (HTTP 401)', async () => {
  process.env.QTR_NO_LISTEN = '1';
  const serverMod = await import('../server');
  const srv = http.createServer(serverMod.app);
  await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
  const addr = srv.address() as AddressInfo;

  try {
    const res = await fetch(`http://127.0.0.1:${addr.port}/api/customer/me`);
    assert.equal(res.status, 401);
    const body = (await res.json()) as any;
    assert.equal(body.success, false);
  } finally {
    srv.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => srv.close((err) => (err ? reject(err) : resolve())));
  }
});
