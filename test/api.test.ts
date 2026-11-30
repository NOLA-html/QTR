import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  ASSEMBLY_MAX_FEE_AUD,
  ASSEMBLY_MIN_FEE_AUD,
  getPrebuiltPricingBreakdown
} from '../src/utils/pricing';
import {
  REPAIR_STAGES,
  normalizeRepairStage,
  validateRepairAttachment,
  buildCustomerSafeRepairDto
} from '../server/orderLogic';

const DATA_FILES = [
  'data/db.json',
  'data/centrecom_products.json',
  'data/catalogue_import_history.json',
  'data/prebuilt_price_history.json'
];

const fileBackups = new Map<string, string | null>();
let server: http.Server;
let baseUrl = '';
let prebuiltCatalogService: typeof import('../server/prebuiltCatalog').prebuiltCatalogService;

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
  return { status: res.status, headers: res.headers, text, json };
}

test.before(async () => {
  process.env.QTR_NO_LISTEN = '1';
  for (const rel of DATA_FILES) {
    const abs = path.resolve(process.cwd(), rel);
    fileBackups.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null);
  }
  const serverMod = await import('../server');
  const prebuiltMod = await import('../server/prebuiltCatalog');
  prebuiltCatalogService = prebuiltMod.prebuiltCatalogService;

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

test('13 researched prebuilt PCs follow +$250.00 max assembly fee breakdown', async () => {
  assert.equal(ASSEMBLY_MIN_FEE_AUD, 100);
  assert.equal(ASSEMBLY_MAX_FEE_AUD, 250);

  const rawPrebuilts = await prebuiltCatalogService.getAllPrebuilts();
  const prebuilts = rawPrebuilts.map((p) => prebuiltCatalogService.sanitizePrebuiltForPublic(p));
  assert.equal(prebuilts.length, 13);

  for (const pc of prebuilts) {
    const breakdown = getPrebuiltPricingBreakdown(pc.basePrice);
    assert.equal(breakdown.partsSubtotal, pc.basePrice);
    assert.equal(breakdown.assembledStartingPrice, pc.basePrice + 100);
    assert.equal(breakdown.assembledMaxPrice, pc.basePrice + 250);
    assert.equal(pc.assembledMaxPrice, pc.basePrice + 250);
  }
});

test('8-stage repair workflow, attachment validation, and PII masking helpers', () => {
  assert.deepEqual(Array.from(REPAIR_STAGES), [
    'Received',
    'Diagnosing',
    'Awaiting Customer Approval',
    'Repairing',
    'Waiting for Parts',
    'Ready for Collection or Return',
    'Completed',
    'Cancelled'
  ]);

  assert.equal(normalizeRepairStage('Under Review'), 'Diagnosing');
  assert.equal(normalizeRepairStage('Assessment & Quote'), 'Awaiting Customer Approval');
  assert.equal(normalizeRepairStage('In Progress'), 'Repairing');
  assert.equal(normalizeRepairStage('Ready for Pickup'), 'Ready for Collection or Return');
  assert.equal(normalizeRepairStage('Cancelled'), 'Cancelled');

  const badMime = validateRepairAttachment({
    fileName: 'script.exe',
    mimeType: 'application/x-msdownload',
    sizeBytes: 1024
  });
  assert.equal(badMime.valid, false);

  const oversized = validateRepairAttachment({
    fileName: 'huge.png',
    mimeType: 'image/png',
    sizeBytes: 9 * 1024 * 1024
  });
  assert.equal(oversized.valid, false);

  const validPng = validateRepairAttachment({
    fileName: 'fault.png',
    mimeType: 'image/png',
    sizeBytes: 2048,
    dataUrl: 'data:image/png;base64,iVBORw0KGgo='
  });
  assert.equal(validPng.valid, true);
  assert.equal(validPng.attachment?.fileName, 'fault.png');

  const rawRepair = {
    id: 'rep-test',
    referenceNumber: 'QTR-REP-9001',
    customerName: 'Private Customer',
    email: 'private@example.com',
    deviceType: 'Desktop PC',
    manufacturerAndModel: 'Custom Tower',
    operatingSystem: 'Windows 11',
    repairCategory: 'Power / No POST',
    problemDescription: 'Detailed private fault text',
    serviceSpeed: 'Regular',
    expressFee: 0,
    status: 'Diagnosing',
    trackingToken: 'tok123abc',
    technicianNotes: 'Internal bench notes must never leak',
    createdAt: '2026-11-26T00:00:00Z',
    updatedAt: '2026-11-26T01:00:00Z'
  };

  const tokenDto = buildCustomerSafeRepairDto(rawRepair, { accessVia: 'token' });
  assert.equal(tokenDto.email, undefined);
  assert.equal(tokenDto.customerName, undefined);
  assert.equal(tokenDto.problemDescription, undefined);
  assert.equal((tokenDto as any).technicianNotes, undefined);

  const emailDto = buildCustomerSafeRepairDto(rawRepair, { accessVia: 'email_verified' });
  assert.equal(emailDto.email, 'private@example.com');
  assert.equal(emailDto.customerName, 'Private Customer');
  assert.equal((emailDto as any).technicianNotes, undefined);
});

test('Public API endpoints never expose Centre Com URLs or supplier links', async () => {
  const pubCat = await apiFetch('/api/catalogue/published');
  assert.equal(pubCat.status, 200);
  assert.equal(pubCat.json.success, true);
  assert.ok(Array.isArray(pubCat.json.products) && pubCat.json.products.length > 0);
  assert.equal(pubCat.text.includes('centrecom.com.au'), false);
  assert.equal(pubCat.text.includes('centreComUrl'), false);

  const prebuiltsRes = await apiFetch('/api/prebuilts');
  assert.equal(prebuiltsRes.status, 200);
  assert.equal(prebuiltsRes.json.success, true);
  assert.equal(prebuiltsRes.json.products.length, 13);
  assert.equal(prebuiltsRes.text.includes('centrecom.com.au'), false);
  assert.equal(prebuiltsRes.text.includes('centreComUrl'), false);

  const compatRes = await apiFetch('/api/compatibility/analyze', {
    method: 'POST',
    body: JSON.stringify({
      selectedParts: {
        cpu: pubCat.json.products.find((p: any) => p.category === 'cpu')
      }
    })
  });
  assert.equal(compatRes.status, 200);
  assert.equal(compatRes.text.includes('centrecom.com.au'), false);

  const recheckRes = await apiFetch('/api/firebase/recheck-cart', {
    method: 'POST',
    body: JSON.stringify({
      items: [{ partId: pubCat.json.products[0].id, expectedPrice: pubCat.json.products[0].price }]
    })
  });
  assert.equal(recheckRes.status, 200);
  assert.equal(recheckRes.text.includes('centrecom.com.au'), false);

  const legacyRecheck = await apiFetch('/api/centrecom/recheck', {
    method: 'POST',
    body: JSON.stringify({
      parts: [{ id: pubCat.json.products[0].id, price: pubCat.json.products[0].price }]
    })
  });
  assert.equal(legacyRecheck.status, 200);
  assert.equal(legacyRecheck.text.includes('centrecom.com.au'), false);

  const aiBuildRes = await apiFetch('/api/builder/ai-assist', {
    method: 'POST',
    body: JSON.stringify({
      prompt: 'Quiet 1440p gaming PC',
      budgetAUD: 2300,
      useCase: 'Gaming'
    })
  });
  assert.equal(aiBuildRes.status, 200);
  assert.equal(aiBuildRes.json.success, true);
  assert.ok(aiBuildRes.json.buildParts?.cpu);
  assert.ok(aiBuildRes.json.buildParts?.gpu);
  assert.equal(aiBuildRes.text.includes('centrecom.com.au'), false);
  assert.equal(aiBuildRes.text.includes('centreComUrl'), false);
});

test('Repair lodgement generates private trackingToken and /api/track enforces token/email privacy', async () => {
  const badRes = await apiFetch('/api/repairs', {
    method: 'POST',
    body: JSON.stringify({
      customerName: 'Test Repair User',
      email: 'repairtest@example.com',
      deviceType: 'Laptop',
      repairCategory: 'Screen / Display',
      problemDescription: 'Blank internal display',
      attachment: {
        fileName: 'malware.exe',
        mimeType: 'application/octet-stream',
        sizeBytes: 512
      }
    })
  });
  assert.equal(badRes.status, 400);

  const createRes = await apiFetch('/api/repairs', {
    method: 'POST',
    body: JSON.stringify({
      customerName: 'Test Repair User',
      email: 'repairtest@example.com',
      deviceType: 'Laptop',
      manufacturerAndModel: 'Lenovo ThinkPad T14',
      operatingSystem: 'Windows 11',
      repairCategory: 'Screen / Display',
      problemDescription: 'Flickering panel on lid movement',
      serviceSpeed: 'Regular',
      attachment: {
        fileName: 'screen_flicker.png',
        mimeType: 'image/png',
        sizeBytes: 1280,
        dataUrl: 'data:image/png;base64,iVBORw0KGgo='
      }
    })
  });
  assert.equal(createRes.status, 201);
  assert.equal(createRes.json.success, true);
  assert.ok(createRes.json.referenceNumber.startsWith('QTR-REP-'));
  assert.ok(typeof createRes.json.trackingToken === 'string' && createRes.json.trackingToken.length >= 12);

  const lockedRes = await apiFetch('/api/track', {
    method: 'POST',
    body: JSON.stringify({ referenceNumber: createRes.json.referenceNumber })
  });
  assert.equal(lockedRes.status, 403);

  const tokenRes = await apiFetch('/api/track', {
    method: 'POST',
    body: JSON.stringify({
      referenceNumber: createRes.json.referenceNumber,
      trackingToken: createRes.json.trackingToken
    })
  });
  assert.equal(tokenRes.status, 200);
  assert.equal(tokenRes.json.accessMode, 'token');
  assert.equal(tokenRes.json.record.status, 'Received');
  assert.equal(tokenRes.json.record.attachmentFileName, 'screen_flicker.png');
  assert.equal(tokenRes.json.record.email, undefined);
  assert.equal(tokenRes.json.record.customerName, undefined);

  const emailRes = await apiFetch('/api/track', {
    method: 'POST',
    body: JSON.stringify({
      referenceNumber: createRes.json.referenceNumber,
      email: 'repairtest@example.com'
    })
  });
  assert.equal(emailRes.status, 200);
  assert.equal(emailRes.json.accessMode, 'email');
  assert.equal(emailRes.json.record.email, 'repairtest@example.com');
  assert.equal(emailRes.json.record.customerName, 'Test Repair User');
});

test('Admin routes strictly require authentication and unknown /api routes return JSON 404', async () => {
  const adminEndpoints: Array<{ method: 'GET' | 'POST'; path: string }> = [
    { method: 'GET', path: '/api/admin/data' },
    { method: 'GET', path: '/api/admin/prebuilts' },
    { method: 'POST', path: '/api/admin/catalogue/import-preview' },
    { method: 'POST', path: '/api/admin/ai-price-checker' },
    { method: 'GET', path: '/api/admin/gmail-logs' }
  ];

  for (const ep of adminEndpoints) {
    const res = await apiFetch(ep.path, {
      method: ep.method,
      body: ep.method === 'POST' ? JSON.stringify({}) : undefined
    });
    assert.equal(res.status, 401, `${ep.method} ${ep.path} must return 401 without token`);
    assert.equal(res.json?.success, false);
  }

  const missingRes = await apiFetch('/api/this-route-does-not-exist');
  assert.equal(missingRes.status, 404);
  assert.match(missingRes.headers.get('content-type') || '', /application\/json/);
  assert.equal(missingRes.json?.success, false);
});
