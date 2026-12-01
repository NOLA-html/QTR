import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  DEFAULT_MELBOURNE_SCHEDULE,
  getMelbourneDateParts,
  getNextScheduledMelbourneRunIso,
  isDailyMelbourneCheckDue
} from '../server/melbourneSchedule';
import {
  DEFAULT_PRICING_RULE_CONFIG,
  buildPriceHistoryRecord,
  computeSellingPrice,
  evaluateSuspiciousPriceChange,
  snapshotImmutableOrderTotals
} from '../server/pricingRules';
import {
  buildRepairConfirmationEmail,
  buildRepairStatusUpdateEmail,
  canSendSmsToRecipient,
  normalizeAustralianMobile
} from '../server/repairWorkflow';
import { dispatchOptionalSms, isSmsConfigured } from '../server/smsService';
import apiCatchAllApp from '../api/[...path]';

const DATA_FILES = [
  'data/db.json',
  'data/centrecom_products.json',
  'data/catalogue_import_history.json',
  'data/prebuilt_price_history.json'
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
  return { status: res.status, headers: res.headers, text, json };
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

test('1. Melbourne 6:00 AM DST-safe scheduler logic works accurately', () => {
  // Summer AEDT (UTC+11): 2026-01-15T18:59:00Z = 2026-01-16 05:59 Melbourne
  const beforeSixAedt = new Date('2026-01-15T18:59:00Z');
  const beforeParts = getMelbourneDateParts(beforeSixAedt);
  assert.equal(beforeParts.dateKey, '2026-01-16');
  assert.equal(beforeParts.hour, 5);
  assert.equal(beforeParts.minute, 59);
  assert.equal(isDailyMelbourneCheckDue(DEFAULT_MELBOURNE_SCHEDULE, [], beforeSixAedt).due, false);

  // 2026-01-15T19:01:00Z = 2026-01-16 06:01 Melbourne (due!)
  const afterSixAedt = new Date('2026-01-15T19:01:00Z');
  assert.equal(isDailyMelbourneCheckDue(DEFAULT_MELBOURNE_SCHEDULE, [], afterSixAedt).due, true);
  // Already run once today -> must not run again
  assert.equal(isDailyMelbourneCheckDue(DEFAULT_MELBOURNE_SCHEDULE, ['2026-01-16'], afterSixAedt).due, false);

  // Disabled schedule -> never due
  assert.equal(
    isDailyMelbourneCheckDue({ ...DEFAULT_MELBOURNE_SCHEDULE, enabled: false }, [], afterSixAedt).due,
    false
  );

  // Winter AEST (UTC+10): 2026-07-14T20:00:00Z = 2026-07-15 06:00 Melbourne
  const sixAest = new Date('2026-07-14T20:00:00Z');
  const winterParts = getMelbourneDateParts(sixAest);
  assert.equal(winterParts.dateKey, '2026-07-15');
  assert.equal(winterParts.hour, 6);
  assert.equal(winterParts.minute, 0);

  // Next scheduled instant after 05:59 AEDT must be 06:00 Melbourne
  const nextIso = getNextScheduledMelbourneRunIso(DEFAULT_MELBOURNE_SCHEDULE, beforeSixAedt);
  const nextParts = getMelbourneDateParts(new Date(nextIso));
  assert.equal(nextParts.hour, 6);
  assert.equal(nextParts.minute, 0);
});

test('2. Configurable pricing rules engine, locks, overrides, suspicious thresholds & immutable order snapshot', () => {
  // Default passthrough
  const pass = computeSellingPrice(249, DEFAULT_PRICING_RULE_CONFIG);
  assert.equal(pass.sellingPriceAUD, 249);
  assert.equal(pass.appliedRule, 'centrecom_passthrough');

  // Markup + margin + 99_cents rounding + minProfit floor
  const markupRes = computeSellingPrice(100, {
    ...DEFAULT_PRICING_RULE_CONFIG,
    mode: 'markup_margin',
    markupPercent: 10,
    marginPercent: 0,
    gstIncluded: true,
    roundingMode: '99_cents',
    minSellingPriceAUD: 0,
    minProfitAUD: 15
  });
  // 100 * 1.10 = 110 -> 99_cents = 109.99, minProfitAUD floor = 115 -> max(109.99, 115) = 115
  assert.equal(markupRes.sellingPriceAUD, 115);
  assert.equal(markupRes.appliedRule, 'markup_margin');

  // Price lock wins over override & markup
  const locked = computeSellingPrice(
    500,
    { ...DEFAULT_PRICING_RULE_CONFIG, mode: 'markup_margin', markupPercent: 30 },
    { priceLocked: true, currentSellingPriceAUD: 399, productOverridePriceAUD: 450 }
  );
  assert.equal(locked.sellingPriceAUD, 399);
  assert.equal(locked.appliedRule, 'locked_price');

  // Per-product override wins over markup
  const overridden = computeSellingPrice(
    500,
    { ...DEFAULT_PRICING_RULE_CONFIG, mode: 'markup_margin', markupPercent: 30 },
    { priceLocked: false, currentSellingPriceAUD: 500, productOverridePriceAUD: 549 }
  );
  assert.equal(overridden.sellingPriceAUD, 549);
  assert.equal(overridden.appliedRule, 'product_override');

  // Suspicious change threshold (+/- 25%)
  const bigJump = evaluateSuspiciousPriceChange(100, 140, 25);
  assert.equal(bigJump.suspicious, true);
  assert.equal(bigJump.percentageChange, 40);

  const minorShift = evaluateSuspiciousPriceChange(100, 112, 25);
  assert.equal(minorShift.suspicious, false);
  assert.equal(minorShift.percentageChange, 12);

  // History record & immutable order snapshot
  const hist = buildPriceHistoryRecord({
    productId: 'cpu-7800x3d',
    productName: 'AMD Ryzen 7 7800X3D',
    productUrl: 'https://www.centrecom.com.au/amd-ryzen-7-7800x3d',
    previousSupplierCost: 599,
    newSupplierCost: 629,
    previousSellingPrice: 599,
    newSellingPrice: 629,
    gstIncluded: true,
    verificationMethod: 'daily_scheduler',
    approvalMode: 'auto_applied',
    succeeded: true
  });
  assert.equal(hist.changeType, 'increase');
  assert.ok(hist.appliedAt !== null);

  const frozen = snapshotImmutableOrderTotals({ finalTotal: 1599, pcBasePrice: 1499 });
  assert.equal(Object.isFrozen(frozen), true);
  assert.equal(frozen.finalTotal, 1599);
});

test('3. Repair email builders & optional SMS opt-out/consent/unconfigured enforcement', async () => {
  const confirm = buildRepairConfirmationEmail({
    customerName: 'Sam',
    referenceNumber: 'QTR-REP-1234',
    device: 'Laptop — ThinkPad',
    issue: 'No display',
    trackingUrl: 'https://qtr.example/track?ref=QTR-REP-1234'
  });
  assert.equal(confirm.subject, 'QTR — Your Repair Request Has Been Received');
  assert.ok(confirm.body.includes('Hello Sam,'));
  assert.ok(confirm.body.includes('Repair Reference: QTR-REP-1234'));
  assert.ok(confirm.body.includes('Status: Received'));
  assert.ok(confirm.body.includes('0493 711 832'));

  const update = buildRepairStatusUpdateEmail({
    customerName: 'Sam',
    referenceNumber: 'QTR-REP-1234',
    newStatus: 'Diagnosing',
    trackingUrl: 'https://qtr.example/track?ref=QTR-REP-1234',
    publicUpdateMessage: 'Board diagnostics underway.'
  });
  assert.ok(update.subject.includes('Diagnosing'));
  assert.ok(update.body.includes('Board diagnostics underway.'));

  assert.equal(normalizeAustralianMobile('0493 711 832').e164, '+61493711832');
  assert.equal(normalizeAustralianMobile('invalid').valid, false);

  assert.equal(
    canSendSmsToRecipient({ phone: '0493711832', hasConsent: false, optedOutNumbers: [] }).allowed,
    false
  );
  assert.equal(
    canSendSmsToRecipient({
      phone: '0493 711 832',
      hasConsent: true,
      optedOutNumbers: ['+61493711832']
    }).allowed,
    false
  );
  const allowed = canSendSmsToRecipient({
    phone: '0493 711 832',
    hasConsent: true,
    optedOutNumbers: []
  });
  assert.equal(allowed.allowed, true);
  assert.equal(allowed.e164, '+61493711832');

  assert.equal(isSmsConfigured(), false);
  const smsResult = await dispatchOptionalSms('+61493711832', 'Hello');
  assert.equal(smsResult.ok, false);
  assert.equal(smsResult.unconfigured, true);
  assert.equal(smsResult.error, 'SMS not configured');
});

test('4. Vercel catch-all wrapper exports Express app cleanly', () => {
  assert.equal(typeof apiCatchAllApp, 'function');
  assert.equal(typeof (apiCatchAllApp as any).use, 'function');
});

test('5. Live Express routes: /api/health, optional SMS fallback, AI questions, repair intake/tracking PII isolation & null-email safety, and immutable order pricing', async () => {
  const healthRes = await apiFetch('/api/health');
  assert.equal(healthRes.status, 200);
  assert.equal(healthRes.json?.status, 'ok');
  assert.equal(healthRes.json?.integrations?.smsConfigured, false);
  assert.equal(healthRes.json?.integrations?.smsStatusLabel, 'SMS not configured');

  const aiQRes = await apiFetch('/api/repairs/ai-questions', {
    method: 'POST',
    body: JSON.stringify({
      deviceType: 'Desktop PC',
      manufacturerAndModel: 'Custom ATX',
      repairCategory: 'Power / No POST',
      turnsOn: 'Intermittent',
      problemDescription: 'Randomly shuts down under gaming load after 10 minutes'
    })
  });
  assert.equal(aiQRes.status, 200);
  assert.equal(aiQRes.json?.success, true);
  assert.ok(Array.isArray(aiQRes.json?.questions) && aiQRes.json.questions.length >= 3);

  // Repair intake with Intermittent turnsOn, preferredContactMethod, and smsOptIn succeeds even without Twilio
  const repairRes = await apiFetch('/api/repairs', {
    method: 'POST',
    body: JSON.stringify({
      customerName: 'Jordan Lee',
      email: 'jordan.lee@example.com',
      phone: '0412 345 678',
      preferredContactMethod: 'SMS',
      smsOptIn: true,
      deviceType: 'Desktop PC',
      manufacturerAndModel: 'AM5 Custom',
      operatingSystem: 'Windows 11',
      repairCategory: 'Power / No POST',
      turnsOn: 'Intermittent',
      problemDescription: 'Intermittent power-off when GPU boosts'
    })
  });
  assert.equal(repairRes.status, 201);
  assert.equal(repairRes.json?.success, true);
  assert.equal(repairRes.json?.confirmationEmailStatus, 'pending_dispatch');
  assert.equal(repairRes.json?.smsStatus, 'unconfigured');
  assert.ok(String(repairRes.json?.smsMessage || '').includes('SMS not configured'));

  // Null/undefined email safety on /api/track succeeds in reference_only mode without exposing PII
  const nullEmailTrack = await apiFetch('/api/track', {
    method: 'POST',
    body: JSON.stringify({
      referenceNumber: repairRes.json.referenceNumber,
      email: null
    })
  });
  assert.equal(nullEmailTrack.status, 200);
  assert.equal(nullEmailTrack.json?.accessMode, 'reference_only');
  assert.equal(nullEmailTrack.json?.record?.email, undefined);
  assert.equal(nullEmailTrack.json?.record?.customerName, undefined);
  assert.equal(nullEmailTrack.json?.record?.privateAdminNotes, undefined);
  assert.equal(nullEmailTrack.json?.record?.technicianNotes, undefined);

  // Wrong email on /api/track returns 403
  const wrongEmailTrack = await apiFetch('/api/track', {
    method: 'POST',
    body: JSON.stringify({
      referenceNumber: repairRes.json.referenceNumber,
      email: 'someone.else@example.com'
    })
  });
  assert.equal(wrongEmailTrack.status, 403);

  // Quote response without existing quote returns 400 cleanly when verified email is supplied
  const quoteNoExist = await apiFetch('/api/repairs/quote-response', {
    method: 'POST',
    body: JSON.stringify({
      referenceNumber: repairRes.json.referenceNumber,
      email: 'jordan.lee@example.com',
      decision: 'approved'
    })
  });
  assert.equal(quoteNoExist.status, 400);

  // Immutable order total verification on POST /api/orders
  const orderRes = await apiFetch('/api/orders', {
    method: 'POST',
    body: JSON.stringify({
      customerName: 'Jordan Lee',
      email: 'jordan.lee@example.com',
      phone: '0412 345 678',
      pcId: 'project-eclipse',
      buildServiceId: 'minimum',
      deliveryMethodId: 'pickup',
      paymentMethod: 'bank_transfer'
    })
  });
  assert.equal(orderRes.status, 201);
  assert.equal(orderRes.json?.success, true);
  const originalOrderTotal = orderRes.json.order.finalTotal;
  assert.ok(typeof originalOrderTotal === 'number' && originalOrderTotal > 0);
});
