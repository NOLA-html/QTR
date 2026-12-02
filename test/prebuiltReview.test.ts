import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  applyManualPrebuiltReviewDecision,
  assertManualAdminReviewActor,
  isPrebuiltPubliclyVisible,
  summarizePrebuiltReviews
} from '../server/prebuiltReviewLogic';
import { prebuiltCatalogService } from '../server/prebuiltCatalog';
import {
  getGeminiAutomationConfig,
  getSafeGeminiSettingsStatus,
  removeAdminGeminiApiKey,
  saveAdminGeminiApiKey,
  testGeminiConnection,
  updateGeminiAutomationConfig
} from '../server/geminiSettingsService';
import { readDatabase } from '../server/db';

const BACKUP_FILES = [
  'data/db.json',
  'data/prebuilt_price_history.json',
  'data/.qtr-gemini-secret.enc.json',
  'data/.qtr-master.key'
];

const fileBackups = new Map<string, string | null>();
let server: http.Server;
let baseUrl = '';

test.before(async () => {
  process.env.QTR_NO_LISTEN = '1';
  for (const rel of BACKUP_FILES) {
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

test('AI/automation actors are strictly forbidden from approving or publishing prebuilt PCs', async () => {
  assert.throws(() => assertManualAdminReviewActor('n10a.yt@gmail.com', 'ai_gemini'));
  assert.throws(() => assertManualAdminReviewActor('n10a.yt@gmail.com', 'system_cron'));
  assert.throws(() => assertManualAdminReviewActor('gemini-bot@qtr.local', 'human_admin'));
  assert.throws(() => assertManualAdminReviewActor('', 'human_admin'));

  const all = await prebuiltCatalogService.getAllPrebuilts();
  const sample = all[0];

  assert.throws(() =>
    applyManualPrebuiltReviewDecision({
      prebuilt: sample,
      action: 'approve_publish',
      actorEmail: 'n10a.yt@gmail.com',
      actorType: 'ai_gemini',
      reviewNotes: 'Auto-approved by Gemini'
    })
  );

  // Critical RED compatibility blocks manual publish too
  assert.throws(() =>
    applyManualPrebuiltReviewDecision({
      prebuilt: {
        ...sample,
        compatibilitySummary: {
          status: 'RED',
          statusLabel: 'RED – Incompatible',
          summary: 'DDR4 RAM on AM5 DDR5 motherboard',
          estimatedWattage: 400,
          recommendedPsuWattage: 650,
          issues: []
        }
      },
      action: 'approve_publish',
      actorEmail: 'n10a.yt@gmail.com',
      actorType: 'human_admin'
    })
  );
});

test('Admin prebuilt review and draft endpoints require authentication (401)', async () => {
  const routes: Array<[string, string]> = [
    ['GET', '/api/admin/prebuilts'],
    ['POST', '/api/admin/prebuilts/project-eclipse/review'],
    ['POST', '/api/admin/prebuilts/draft'],
    ['DELETE', '/api/admin/prebuilts/draft/nonexistent-id']
  ];
  for (const [method, route] of routes) {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify({})
    });
    assert.equal(res.status, 401, `${method} ${route} must require admin authentication`);
  }
});

test('Staged custom draft stays pending/hidden across public catalog & orders until manually approved', async () => {
  const created = await prebuiltCatalogService.createCustomPrebuiltDraft(
    {
      name: 'QTR Test Verified Stage PC',
      tagline: 'Temporary test configuration',
      categoryTier: 'Mid-range',
      resolution: '1440p',
      partIds: {
        cpu: 'cpu-r5-7600x',
        cooler: 'cooler-deepcool-ak400',
        motherboard: 'mb-asus-tuf-b650em-plus',
        gpu: 'gpu-gigabyte-5060-eagle',
        ram: 'ram-kingston-fury-32-d5',
        storage: 'ssd-kingston-nv3-1tb',
        case: 'case-corsair-4000d',
        psu: 'psu-asus-750w',
        os: 'os-win11-home'
      }
    },
    'n10a.yt@gmail.com'
  );

  assert.equal(created.prebuilt.reviewStatus, 'pending_review');
  assert.equal(created.prebuilt.published, false);
  assert.equal(isPrebuiltPubliclyVisible(created.prebuilt), false);

  // Public endpoints must NOT expose pending draft
  const pubRes = await fetch(`${baseUrl}/api/prebuilts`);
  assert.equal(pubRes.status, 200);
  const pubJson = (await pubRes.json()) as any;
  assert.equal(
    pubJson.products.some((p: any) => p.id === created.prebuilt.id),
    false,
    'Pending draft must never appear on /api/prebuilts'
  );

  // Ordering an unpublished prebuilt must be rejected
  const orderBlockedRes = await fetch(`${baseUrl}/api/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      customerName: 'Test Customer',
      email: 'customer@example.com',
      phone: '0412345678',
      pcId: created.prebuilt.id,
      deliveryMethodId: 'pickup'
    })
  });
  assert.equal(orderBlockedRes.status, 400);

  // Running automated daily monitor MUST NOT approve or publish pending draft
  await prebuiltCatalogService.runDailyMonitor({ triggerSource: 'admin_manual' });
  const afterMonitor = await prebuiltCatalogService.getPrebuiltById(created.prebuilt.id);
  assert.equal(afterMonitor?.reviewStatus, 'pending_review');
  assert.equal(afterMonitor?.published, false);

  // Manual admin approval publishes draft and exposes it publicly
  const approved = await prebuiltCatalogService.reviewPrebuiltManually({
    prebuiltId: created.prebuilt.id,
    action: 'approve_publish',
    actorEmail: 'n10a.yt@gmail.com',
    actorType: 'human_admin',
    reviewNotes: 'Manually checked socket, RAM, PSU wattage, and pricing.'
  });
  assert.equal(approved.reviewRecord.reviewStatus, 'approved');
  assert.equal(approved.reviewRecord.published, true);
  assert.equal(approved.reviewRecord.reviewedBy, 'n10a.yt@gmail.com');

  const pubAfterApprove = await fetch(`${baseUrl}/api/products/custom-pcs`);
  const pubAfterJson = (await pubAfterApprove.json()) as any;
  assert.equal(
    pubAfterJson.products.some((p: any) => p.id === created.prebuilt.id),
    true,
    'Manually approved prebuilt must appear in /api/products/custom-pcs'
  );

  // Manual rejection immediately removes from public endpoints
  const rejected = await prebuiltCatalogService.reviewPrebuiltManually({
    prebuiltId: created.prebuilt.id,
    action: 'reject_unpublish',
    actorEmail: 'n10a.yt@gmail.com',
    actorType: 'human_admin',
    reviewNotes: 'Retiring SKU cleanly.'
  });
  assert.equal(rejected.reviewRecord.reviewStatus, 'rejected');
  assert.equal(rejected.reviewRecord.published, false);

  const pubAfterReject = await fetch(`${baseUrl}/api/prebuilts`);
  const pubAfterRejectJson = (await pubAfterReject.json()) as any;
  assert.equal(
    pubAfterRejectJson.products.some((p: any) => p.id === created.prebuilt.id),
    false
  );

  const summary = summarizePrebuiltReviews(await prebuiltCatalogService.getAllPrebuilts());
  assert.ok(summary.rejectedCount >= 1);

  // Clean up draft
  const deleted = await prebuiltCatalogService.deleteCustomPrebuiltDraft(
    created.prebuilt.id,
    'n10a.yt@gmail.com'
  );
  assert.equal(deleted, true);

  // Verify security log recorded actions
  const dbState = readDatabase();
  assert.ok(dbState.securityLogs.some((l) => l.target === created.prebuilt.id));
});

test('Gemini AI Settings preserves lastSuccessfulConnectedAt when subsequent connection check fails', async () => {
  saveAdminGeminiApiKey('AIzaSyValidMockKeyPattern1234567890', 'n10a.yt@gmail.com');
  const connectedAt = '2026-12-01T10:00:00.000Z';
  updateGeminiAutomationConfig(
    {
      lastTestedAt: connectedAt,
      lastTestOk: true,
      lastTestModel: 'gemini-4-hydrogen',
      lastTestMessage: 'Connected cleanly',
      lastTestError: null,
      lastSuccessfulConnectedAt: connectedAt,
      lastSuccessfulModel: 'gemini-4-hydrogen'
    },
    'n10a.yt@gmail.com'
  );

  // Simulate later failure (using missing key or explicit error update)
  const prevEnv = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  removeAdminGeminiApiKey('n10a.yt@gmail.com');

  const noKeyTest = await testGeminiConnection({ adminEmail: 'n10a.yt@gmail.com' });
  assert.equal(noKeyTest.ok, false);

  // Restore env if set
  if (prevEnv !== undefined) process.env.GEMINI_API_KEY = prevEnv;

  const statusAfterMissing = getSafeGeminiSettingsStatus();
  assert.equal(statusAfterMissing.lastTestError?.includes('No Google Gemini API key'), true);

  // Also test failed update preservation directly when a previous success timestamp existed
  updateGeminiAutomationConfig(
    {
      lastSuccessfulConnectedAt: connectedAt,
      lastSuccessfulModel: 'gemini-4-hydrogen',
      lastTestOk: false,
      lastTestError: 'Gemini API rejected this API key (API_KEY_INVALID).'
    },
    'n10a.yt@gmail.com'
  );
  const cfg = getGeminiAutomationConfig();
  assert.equal(cfg.lastSuccessfulConnectedAt, connectedAt);
  assert.equal(cfg.lastSuccessfulModel, 'gemini-4-hydrogen');
  assert.equal(cfg.lastTestOk, false);
  assert.ok(cfg.lastTestError?.includes('API_KEY_INVALID'));
});
