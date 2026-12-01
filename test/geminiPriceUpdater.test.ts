import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  assertSafeCentreComUrl,
  extractCentreComPageData,
  verifyCentreComMatch
} from '../server/centreComMatcher';
import {
  getEffectiveGeminiApiKey,
  getSafeGeminiSettingsStatus,
  removeAdminGeminiApiKey,
  saveAdminGeminiApiKey
} from '../server/geminiSettingsService';
import { runGeminiAssistedCentreComCheck } from '../server/geminiPriceUpdater';
import { readDatabase, writeDatabase } from '../server/db';
import { firebaseCentrecomService, type FirebaseProduct } from '../server/firebaseCentrecomService';
import { DEFAULT_PRICING_RULE_CONFIG } from '../server/pricingRules';

const BACKUP_FILES = [
  'data/db.json',
  'data/centrecom_products.json',
  'data/centrecom_price_history.json',
  'data/.qtr-gemini-secret.enc.json',
  'data/.qtr-master.key'
];

const fileBackups = new Map<string, string | null>();
let initialProductsSnapshot: FirebaseProduct[] = [];
let server: http.Server;
let baseUrl = '';

test.before(async () => {
  process.env.QTR_NO_LISTEN = '1';
  for (const rel of BACKUP_FILES) {
    const abs = path.resolve(process.cwd(), rel);
    fileBackups.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null);
  }
  initialProductsSnapshot = await firebaseCentrecomService.getRawSnapshot();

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
  await firebaseCentrecomService.restoreRawSnapshot(initialProductsSnapshot);
  for (const [abs, content] of fileBackups.entries()) {
    if (content === null) {
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } else {
      fs.writeFileSync(abs, content, 'utf-8');
    }
  }
});

test('Gemini API key is encrypted at rest on server and never exposed in plaintext', () => {
  const secretKey = 'AIzaSyTestSecretExampleKey1234567890';
  const status = saveAdminGeminiApiKey(secretKey, 'n10a.yt@gmail.com');

  assert.equal(status.hasKey, true);
  assert.equal(status.hasAdminStoredKey, true);
  assert.equal(status.keySource, 'admin_stored');
  assert.equal(status.maskedKey, 'AIza••••••••7890');
  assert.equal(status.connectionStatus, 'saved_untested');
  assert.equal(JSON.stringify(status).includes(secretKey), false);

  const encFile = path.resolve(process.cwd(), 'data/.qtr-gemini-secret.enc.json');
  assert.equal(fs.existsSync(encFile), true);
  const rawEncText = fs.readFileSync(encFile, 'utf-8');
  assert.equal(rawEncText.includes(secretKey), false);

  const dbText = fs.readFileSync(path.resolve(process.cwd(), 'data/db.json'), 'utf-8');
  assert.equal(dbText.includes(secretKey), false);

  const effective = getEffectiveGeminiApiKey();
  assert.equal(effective.apiKey, secretKey);
  assert.equal(effective.source, 'admin_stored');

  const removed = removeAdminGeminiApiKey('n10a.yt@gmail.com');
  assert.equal(removed.hasAdminStoredKey, false);
  assert.equal(fs.existsSync(encFile), false);
});

test('All /api/admin/gemini-* endpoints reject unauthenticated callers (401) and /api/health hides keys', async () => {
  const routes: Array<[string, string]> = [
    ['GET', '/api/admin/gemini-settings'],
    ['POST', '/api/admin/gemini-settings/key'],
    ['DELETE', '/api/admin/gemini-settings/key'],
    ['PUT', '/api/admin/gemini-settings'],
    ['POST', '/api/admin/gemini-settings/test'],
    ['POST', '/api/admin/gemini-price-updater/run']
  ];

  for (const [method, route] of routes) {
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify({})
    });
    assert.equal(res.status, 401, `${method} ${route} must require admin auth`);
  }

  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const healthText = await healthRes.text();
  assert.equal(healthText.includes('AIza'), false);
  assert.equal(healthText.includes('maskedKey'), false);
});

test('assertSafeCentreComUrl enforces strict HTTPS centrecom.com.au SSRF allowlist', () => {
  const valid = assertSafeCentreComUrl('https://www.centrecom.com.au/amd-ryzen-5-5600x');
  assert.equal(valid.hostname, 'www.centrecom.com.au');

  assert.throws(() => assertSafeCentreComUrl('http://www.centrecom.com.au/amd-ryzen-5-5600x'));
  assert.throws(() => assertSafeCentreComUrl('https://localhost/product'));
  assert.throws(() => assertSafeCentreComUrl('https://127.0.0.1/product'));
  assert.throws(() => assertSafeCentreComUrl('https://169.254.169.254/latest/meta-data'));
  assert.throws(() => assertSafeCentreComUrl('https://evil.example.com/centrecom-product'));
});

test('extractCentreComPageData parses JSON-LD price, SKU, brand, and availability accurately', () => {
  const sampleHtml = `
    <html>
      <head>
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "Product",
            "name": "G.Skill Ripjaws S5 32GB (2x16GB) DDR5-6000 CL30",
            "sku": "F5-6000J3040F16GX2-RS5K",
            "mpn": "F5-6000J3040F16GX2-RS5K",
            "brand": { "@type": "Brand", "name": "G.Skill" },
            "offers": {
              "@type": "Offer",
              "priceCurrency": "AUD",
              "price": "189.00",
              "availability": "https://schema.org/InStock"
            }
          }
        </script>
      </head>
      <body><h1>G.Skill Ripjaws S5 32GB (2x16GB) DDR5-6000 CL30</h1></body>
    </html>
  `;
  const extracted = extractCentreComPageData(
    sampleHtml,
    'https://www.centrecom.com.au/gskill-ripjaws-s5-32gb-2x16gb-ddr5-6000'
  );
  assert.equal(extracted.priceAUD, 189);
  assert.equal(extracted.manufacturer, 'G.Skill');
  assert.equal(extracted.sku, 'F5-6000J3040F16GX2-RS5K');
  assert.equal(extracted.stockStatus, 'in_stock');
  assert.equal(extracted.extractionMethod, 'json_ld');
});

test('verifyCentreComMatch blocks capacity, DDR gen, GPU tier, and brand mismatches', () => {
  const qtrRam = {
    productId: 'ram-gskill-32-ddr5',
    sku: 'F5-6000J3040F16GX2-RS5K',
    manufacturer: 'G.Skill',
    model: 'Ripjaws S5 32GB (2x16GB) DDR5-6000',
    category: 'ram',
    ramType: 'DDR5',
    productUrl: 'https://www.centrecom.com.au/gskill-ripjaws-s5-32gb-2x16gb-ddr5-6000'
  };

  // Exact match
  const exact = verifyCentreComMatch(qtrRam, {
    productUrl: qtrRam.productUrl,
    title: 'G.Skill Ripjaws S5 32GB (2x16GB) DDR5-6000 CL30 Desktop Memory',
    manufacturer: 'G.Skill',
    sku: 'F5-6000J3040F16GX2-RS5K',
    priceAUD: 189
  });
  assert.equal(exact.verdict, 'exact_match');

  // Wrong capacity (16GB vs 32GB)
  const wrongCapacity = verifyCentreComMatch(qtrRam, {
    productUrl: qtrRam.productUrl,
    title: 'G.Skill Ripjaws S5 16GB (2x8GB) DDR5-6000 Desktop Memory',
    manufacturer: 'G.Skill',
    priceAUD: 109
  });
  assert.equal(wrongCapacity.verdict, 'mismatch');

  // Wrong DDR gen (DDR4 vs DDR5)
  const wrongDdr = verifyCentreComMatch(qtrRam, {
    productUrl: qtrRam.productUrl,
    title: 'G.Skill Ripjaws V 32GB (2x16GB) DDR4-3600',
    manufacturer: 'G.Skill',
    priceAUD: 119
  });
  assert.equal(wrongDdr.verdict, 'mismatch');

  // Wrong GPU tier (5070 vs 5070 Ti)
  const qtrGpu = {
    productId: 'gpu-asus-5070',
    sku: 'DUAL-RTX5070-O12G',
    manufacturer: 'ASUS',
    model: 'Dual GeForce RTX 5070 12GB OC',
    category: 'gpu',
    productUrl: 'https://www.centrecom.com.au/asus-dual-geforce-rtx-5070-12gb-oc'
  };
  const wrongGpuTier = verifyCentreComMatch(qtrGpu, {
    productUrl: qtrGpu.productUrl,
    title: 'ASUS TUF Gaming GeForce RTX 5070 Ti 16GB OC',
    manufacturer: 'ASUS',
    priceAUD: 1599
  });
  assert.equal(wrongGpuTier.verdict, 'mismatch');
});

test('runGeminiAssistedCentreComCheck applies single markup cleanly, respects locks/pause, queues suspicious shifts, and enforces grounding', async () => {
  const now = new Date().toISOString();
  const baseProd = (overrides: Partial<FirebaseProduct>): FirebaseProduct => ({
    productId: 'test-prod-1',
    sku: 'TEST-SKU-1',
    manufacturer: 'AMD',
    model: 'Ryzen 5 7600X AM5',
    category: 'cpu',
    retailer: 'Centre Com',
    productUrl: 'https://www.centrecom.com.au/amd-ryzen-5-7600x-am5-processor',
    priceAUD: 330,
    supplierCostAUD: 300,
    sellingPriceAUD: 330,
    priceLocked: false,
    productOverridePriceAUD: null,
    monitoringPaused: false,
    pendingReviewChange: null,
    currency: 'AUD',
    imageUrl: '/images/centrecom/test.png',
    published: true,
    imageReviewStatus: 'verified',
    imageSource: 'centrecom',
    isBoxPhoto: false,
    centreComUrlVerified: true,
    specifications: { socket: 'AM5' },
    socket: 'AM5',
    status: 'active',
    lastCheckedAt: now,
    lastSuccessfulCheckAt: now,
    priceSource: 'Centre Com',
    lastKnownPriceAUD: 330,
    refreshAttempts: 0,
    nextRefreshAt: null,
    createdAt: now,
    updatedAt: now,
    lastErrorCode: null,
    stockStatus: 'in_stock',
    ...overrides
  });

  // Enable 10% markup in pricingConfig to verify zero double-markup
  const db = readDatabase();
  db.pricingConfig = {
    schedule: db.pricingConfig?.schedule || { enabled: true, hourMelbourne: 6, minuteMelbourne: 0 },
    rules: {
      ...DEFAULT_PRICING_RULE_CONFIG,
      mode: 'markup_margin',
      markupPercent: 10,
      marginPercent: 0,
      gstIncluded: true,
      suspiciousChangePercentThreshold: 25,
      autoApproveMinorChanges: true
    },
    updatedAt: now,
    updatedBy: 'test'
  };
  writeDatabase(db);

  const pUpdate = baseProd({
    productId: 'test-gemini-update',
    sku: '100-100000593WOF',
    supplierCostAUD: 300,
    sellingPriceAUD: 330,
    priceAUD: 330
  });
  const pLocked = baseProd({
    productId: 'test-gemini-locked',
    sku: 'LOCKED-CPU-1',
    model: 'Ryzen 7 9800X3D AM5',
    productUrl: 'https://www.centrecom.com.au/amd-ryzen-7-9800x3d-am5-processor',
    supplierCostAUD: 700,
    sellingPriceAUD: 799,
    priceAUD: 799,
    priceLocked: true
  });
  const pPaused = baseProd({
    productId: 'test-gemini-paused',
    sku: 'PAUSED-CPU-1',
    model: 'Ryzen 5 5600X AM4',
    productUrl: 'https://www.centrecom.com.au/amd-ryzen-5-5600x-am4-processor',
    supplierCostAUD: 200,
    sellingPriceAUD: 220,
    priceAUD: 220,
    monitoringPaused: true
  });
  const pSuspicious = baseProd({
    productId: 'test-gemini-suspicious',
    sku: 'SUSP-CPU-1',
    model: 'Ryzen 9 9900X AM5',
    productUrl: 'https://www.centrecom.com.au/amd-ryzen-9-9900x-am5-processor',
    supplierCostAUD: 650,
    sellingPriceAUD: 715,
    priceAUD: 715
  });
  const pUngrounded = baseProd({
    productId: 'test-gemini-ungrounded',
    sku: 'UNGROUND-CPU-1',
    model: 'Ryzen 5 8400F AM5',
    productUrl: 'https://www.centrecom.com.au/amd-ryzen-5-8400f-am5-processor',
    supplierCostAUD: 220,
    sellingPriceAUD: 242,
    priceAUD: 242
  });

  await firebaseCentrecomService.restoreRawSnapshot([
    pUpdate,
    pLocked,
    pPaused,
    pSuspicious,
    pUngrounded
  ]);

  const htmlPage = (name: string, sku: string, price: number) => `
    <html><head><script type="application/ld+json">${JSON.stringify({
      '@type': 'Product',
      name,
      sku,
      brand: { '@type': 'Brand', name: 'AMD' },
      offers: { '@type': 'Offer', price: String(price), priceCurrency: 'AUD', availability: 'https://schema.org/InStock' }
    })}</script></head></html>
  `;

  const mockFetch = async (url: string) => {
    if (url.includes('7600x')) {
      return { ok: true, status: 200, statusText: 'OK', html: htmlPage('AMD Ryzen 5 7600X AM5 Processor', '100-100000593WOF', 320) };
    }
    if (url.includes('9800x3d')) {
      return { ok: true, status: 200, statusText: 'OK', html: htmlPage('AMD Ryzen 7 9800X3D AM5 Processor', 'LOCKED-CPU-1', 740) };
    }
    if (url.includes('9900x')) {
      // +53.8% jump -> triggers suspicious price review
      return { ok: true, status: 200, statusText: 'OK', html: htmlPage('AMD Ryzen 9 9900X AM5 Processor', 'SUSP-CPU-1', 1000) };
    }
    // Simulate Centre Com WAF 403 for Stage 2 grounding test
    return { ok: false, status: 403, statusText: 'Forbidden', html: '' };
  };

  const mockGeminiClient: any = {
    models: {
      generateContent: async (req: any) => {
        // Stage 1 verification call (no googleSearch tool)
        if (!req.config?.tools) {
          return {
            text: JSON.stringify({
              matchVerdict: 'exact_match',
              suspiciousPriceChange: false,
              suspiciousReason: '',
              missingOrInconsistentData: [],
              summaryNote: 'Exact manufacturer, SKU, and AM5 socket match.'
            })
          };
        }
        // Stage 2 grounded call WITHOUT centrecom.com.au groundingChunks -> MUST be rejected!
        return {
          text: JSON.stringify({
            verifiedUrl: pUngrounded.productUrl,
            verifiedTitle: 'AMD Ryzen 5 8400F AM5',
            manufacturer: 'AMD',
            sku: 'UNGROUND-CPU-1',
            verifiedPriceAUD: 199,
            currency: 'AUD',
            availability: 'in_stock'
          }),
          candidates: [
            {
              groundingMetadata: {
                groundingChunks: [{ web: { uri: 'https://random-blog.example.com/ryzen-8400f' } }]
              }
            }
          ]
        };
      }
    }
  };

  const run1 = await runGeminiAssistedCentreComCheck(
    {
      productIds: [
        'test-gemini-update',
        'test-gemini-locked',
        'test-gemini-paused',
        'test-gemini-suspicious',
        'test-gemini-ungrounded'
      ],
      adminEmail: 'n10a.yt@gmail.com'
    },
    { fetchHtml: mockFetch, geminiClient: mockGeminiClient, modelOverride: 'gemini-4-hydrogen' }
  );

  assert.equal(run1.totalInspected, 5);
  assert.equal(run1.updatedCount, 2); // pUpdate (cost+selling) and pLocked (supplierCost updated, selling kept locked)
  assert.equal(run1.skippedPausedCount, 1);
  assert.equal(run1.flaggedForReviewCount, 1);
  assert.equal(run1.failedCount, 1); // ungrounded rejected cleanly!

  // 1) Updated item: 320 * 1.10 = 352.00
  const savedUpdate = await firebaseCentrecomService.getProduct('test-gemini-update');
  assert.equal(savedUpdate?.supplierCostAUD, 320);
  assert.equal(savedUpdate?.sellingPriceAUD, 352);

  // Re-run on same item -> must stay 352.00 (no double markup!)
  const run2 = await runGeminiAssistedCentreComCheck(
    { productIds: ['test-gemini-update'], adminEmail: 'n10a.yt@gmail.com' },
    { fetchHtml: mockFetch, geminiClient: mockGeminiClient, modelOverride: 'gemini-4-hydrogen' }
  );
  assert.equal(run2.unchangedCount, 1);
  const savedAfterRerun = await firebaseCentrecomService.getProduct('test-gemini-update');
  assert.equal(savedAfterRerun?.sellingPriceAUD, 352);

  // 2) Locked item: supplier cost updates to 740, selling price remains locked at 799!
  const savedLocked = await firebaseCentrecomService.getProduct('test-gemini-locked');
  assert.equal(savedLocked?.supplierCostAUD, 740);
  assert.equal(savedLocked?.sellingPriceAUD, 799);

  // 3) Paused item: untouched
  const savedPaused = await firebaseCentrecomService.getProduct('test-gemini-paused');
  assert.equal(savedPaused?.supplierCostAUD, 200);
  assert.equal(savedPaused?.sellingPriceAUD, 220);

  // 4) Suspicious jump: queued in pendingReviewChange, live price preserved at 715
  const savedSuspicious = await firebaseCentrecomService.getProduct('test-gemini-suspicious');
  assert.equal(savedSuspicious?.status, 'needs_review');
  assert.equal(savedSuspicious?.sellingPriceAUD, 715);
  assert.equal(savedSuspicious?.pendingReviewChange?.newSupplierCost, 1000);

  // 5) Ungrounded Stage 2 price: rejected, live price preserved at 242
  const savedUngrounded = await firebaseCentrecomService.getProduct('test-gemini-ungrounded');
  assert.equal(savedUngrounded?.sellingPriceAUD, 242);
});

test('runGeminiAssistedCentreComCheck accepts Stage 2 price ONLY when grounded on centrecom.com.au and multi-signal match passes', async () => {
  const now = new Date().toISOString();
  const groundedProd: FirebaseProduct = {
    productId: 'test-gemini-grounded-ok',
    sku: 'RTX5070-12G',
    manufacturer: 'MSI',
    model: 'GeForce RTX 5070 12G Ventus 2X OC',
    category: 'gpu',
    retailer: 'Centre Com',
    productUrl: 'https://www.centrecom.com.au/msi-geforce-rtx-5070-12g-ventus-2x-oc',
    priceAUD: 999,
    supplierCostAUD: 999,
    sellingPriceAUD: 999,
    priceLocked: false,
    productOverridePriceAUD: null,
    monitoringPaused: false,
    pendingReviewChange: null,
    currency: 'AUD',
    imageUrl: '/images/centrecom/test.png',
    published: true,
    imageReviewStatus: 'verified',
    imageSource: 'centrecom',
    isBoxPhoto: false,
    centreComUrlVerified: true,
    specifications: {},
    status: 'active',
    lastCheckedAt: now,
    lastSuccessfulCheckAt: now,
    priceSource: 'Centre Com',
    lastKnownPriceAUD: 999,
    refreshAttempts: 0,
    nextRefreshAt: null,
    createdAt: now,
    updatedAt: now,
    lastErrorCode: null,
    stockStatus: 'in_stock'
  };

  const db = readDatabase();
  db.pricingConfig = {
    schedule: db.pricingConfig?.schedule || { enabled: true, hourMelbourne: 6, minuteMelbourne: 0 },
    rules: { ...DEFAULT_PRICING_RULE_CONFIG },
    updatedAt: now,
    updatedBy: 'test'
  };
  writeDatabase(db);
  await firebaseCentrecomService.restoreRawSnapshot([groundedProd]);

  const mockGroundedClient: any = {
    models: {
      generateContent: async () => ({
        text: JSON.stringify({
          verifiedUrl: 'https://www.centrecom.com.au/msi-geforce-rtx-5070-12g-ventus-2x-oc',
          verifiedTitle: 'MSI GeForce RTX 5070 12G Ventus 2X OC Graphics Card',
          manufacturer: 'MSI',
          sku: 'RTX5070-12G',
          verifiedPriceAUD: 949,
          currency: 'AUD',
          availability: 'low_stock',
          specSummary: '12GB GDDR7 Graphics Card'
        }),
        candidates: [
          {
            groundingMetadata: {
              groundingChunks: [
                { web: { uri: 'https://www.centrecom.com.au/msi-geforce-rtx-5070-12g-ventus-2x-oc' } }
              ]
            }
          }
        ]
      })
    }
  };

  const run = await runGeminiAssistedCentreComCheck(
    { productIds: ['test-gemini-grounded-ok'], adminEmail: 'n10a.yt@gmail.com' },
    {
      fetchHtml: async () => ({ ok: false, status: 403, statusText: 'Forbidden', html: '' }),
      geminiClient: mockGroundedClient,
      modelOverride: 'gemini-4-hydrogen'
    }
  );

  assert.equal(run.updatedCount, 1);
  assert.equal(run.items[0].verificationSource, 'gemini_grounded_centrecom');
  assert.equal(run.items[0].matchVerdict, 'exact_match');
  assert.equal(run.items[0].stockStatus, 'low_stock');

  const updated = await firebaseCentrecomService.getProduct('test-gemini-grounded-ok');
  assert.equal(updated?.supplierCostAUD, 949);
  assert.equal(updated?.sellingPriceAUD, 949);
  assert.equal(updated?.stockStatus, 'low_stock');
});
