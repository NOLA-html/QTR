import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

import {
  parseCatalogImportRows,
  validateImportRows,
  computeCatalogueCoverageSummary,
  isNonPlaceholderImageCandidate,
  isLikelyBoxPhotoUrl,
  isValidCentreComProductUrl
} from '../src/utils/catalogueImportLogic';

const DATA_FILES = [
  'data/db.json',
  'data/centrecom_products.json',
  'data/catalogue_import_history.json',
  'data/catalog_import_history.json'
];

const fileBackups = new Map<string, string | null>();
let server: http.Server;
let baseUrl = '';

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

test('Strict no-placeholder and non-box photo validators enforce Centre Com verification rules', () => {
  assert.equal(isValidCentreComProductUrl('https://www.centrecom.com.au/amd-ryzen-5-7600'), true);
  assert.equal(isValidCentreComProductUrl('https://example.com/item'), false);

  assert.equal(isNonPlaceholderImageCandidate('https://cdn.centrecom.com.au/images/cpu.jpg'), true);
  assert.equal(isNonPlaceholderImageCandidate('/images/centrecom/cpu-r5-7600.png'), true);
  assert.equal(isNonPlaceholderImageCandidate('https://images.unsplash.com/photo-123'), false);
  assert.equal(isNonPlaceholderImageCandidate('/images/parts/placeholder.png'), false);
  assert.equal(isNonPlaceholderImageCandidate('https://example.com/icon.svg'), false);

  assert.equal(isLikelyBoxPhotoUrl('https://www.centrecom.com.au/media/ryzen-retail-box.jpg'), true);
  assert.equal(isLikelyBoxPhotoUrl('https://www.centrecom.com.au/media/ryzen-cpu-top.jpg', false), false);
});

test('parseCatalogImportRows handles quoted CSV fields and JSON arrays cleanly', () => {
  const csvRes = parseCatalogImportRows({
    csvText:
      'productId,manufacturer,model,category,priceAUD,productUrl,imageUrl,socket\n' +
      'cpu-r5-7600x,AMD,"Ryzen 5 7600X, 6-Core",cpu,329,https://www.centrecom.com.au/amd-ryzen-5-7600x,/images/centrecom/cpu-r5-7600x.png,AM5'
  });
  assert.equal(csvRes.parseError, undefined);
  assert.equal(csvRes.rows.length, 1);
  assert.equal(csvRes.rows[0].model, 'Ryzen 5 7600X, 6-Core');
  assert.equal(csvRes.rows[0].socket, 'AM5');

  const jsonRes = parseCatalogImportRows({
    jsonText: JSON.stringify([{ productId: 'ram-1', manufacturer: 'Corsair', model: 'Vengeance 32GB', category: 'ram' }])
  });
  assert.equal(jsonRes.parseError, undefined);
  assert.equal(jsonRes.rows.length, 1);
});

test('validateImportRows deduplicates, flags missing specs, holds box/placeholder photos, and tracks metrics', () => {
  const existing = [
    {
      productId: 'cpu-existing-1',
      sku: 'SKU-EXIST-1',
      manufacturer: 'AMD',
      model: 'Ryzen 7 7800X3D',
      category: 'cpu',
      priceAUD: 649
    }
  ];

  const rows = [
    {
      productId: 'cpu-r5-7600',
      sku: 'CC-7600',
      manufacturer: 'AMD',
      model: 'Ryzen 5 7600 Processor',
      category: 'cpu',
      priceAUD: 299,
      productUrl: 'https://www.centrecom.com.au/amd-ryzen-5-7600',
      imageUrl: 'https://cdn.centrecom.com.au/images/ryzen-5-7600.jpg',
      socket: 'AM5',
      platform: 'AMD',
      wattage: 65
    },
    {
      productId: 'gpu-box-1',
      sku: 'CC-GPU-BOX',
      manufacturer: 'ASUS',
      model: 'RTX 4070 Dual OC',
      category: 'gpu',
      priceAUD: 899,
      productUrl: 'https://www.centrecom.com.au/asus-dual-rtx-4070',
      imageUrl: 'https://cdn.centrecom.com.au/images/rtx4070-retail-box.jpg'
    },
    {
      productId: 'cpu-dup-name',
      sku: 'CC-DUP-NAME',
      manufacturer: 'AMD',
      model: 'Ryzen 7 7800X3D',
      category: 'cpu',
      priceAUD: 649,
      productUrl: 'https://www.centrecom.com.au/amd-ryzen-7-7800x3d'
    },
    {
      productId: 'bad-url-item',
      manufacturer: 'Logitech',
      model: 'G Pro X',
      category: 'mouse',
      priceAUD: 199,
      productUrl: 'https://www.competitor.com.au/g-pro'
    },
    {
      productId: 'mon-unavail',
      sku: 'CC-MON-1',
      manufacturer: 'LG',
      model: 'UltraGear 27',
      category: 'monitor',
      priceAUD: 449,
      stockStatus: 'unavailable',
      productUrl: 'https://www.centrecom.com.au/lg-ultragear-27',
      imageUrl: 'https://cdn.centrecom.com.au/images/lg-27.jpg'
    }
  ];

  const result = validateImportRows(rows, existing);
  assert.equal(result.validRows.length, 3);
  assert.equal(result.duplicates.length, 1);
  assert.equal(result.invalidRows.length, 1);

  assert.equal(result.metrics.foundCount, 5);
  assert.equal(result.metrics.verifiedCount, 1); // Only cpu-r5-7600 (non-box + in_stock)
  assert.equal(result.metrics.unverifiedImagesCount, 2); // gpu-box-1 & mon-unavail
  assert.equal(result.metrics.missingSpecsCount, 2); // gpu-box-1 & mon-unavail
  assert.equal(result.metrics.duplicatesSkippedCount, 1);
  assert.equal(result.metrics.unavailableCount, 1);
  assert.equal(result.metrics.failureCount, 1);

  const gpu = result.validRows.find((r) => r.productId === 'gpu-box-1')!;
  assert.equal(gpu.isBoxPhoto, true);
  assert.equal(gpu.imageUrl, null);
  assert.equal(gpu.verifiedImageAccepted, false);
});

test('computeCatalogueCoverageSummary identifies completed and remaining categories', () => {
  const coverage = computeCatalogueCoverageSummary([
    { productId: 'c1', category: 'cpu', published: true },
    { productId: 'g1', category: 'gpu', published: true },
    { productId: 'r1', category: 'ram', published: false }
  ]);
  assert.deepEqual(coverage.completedCategories, ['cpu', 'gpu']);
  assert.ok(coverage.remainingCategories.includes('ram'));
  assert.ok(coverage.remainingCategories.includes('networking'));
  assert.equal(coverage.byCategory.ram.awaitingImage, 1);
});

test('Admin import-retry route enforces admin authentication', async () => {
  const res = await fetch(`${baseUrl}/api/admin/catalogue/import-retry/imp-test`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({})
  });
  assert.equal(res.status, 401);
});
