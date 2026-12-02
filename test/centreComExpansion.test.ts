import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  CENTRE_COM_CATEGORY_SOURCES,
  extractSpecsFromTitleAndMeta,
  extractCategoryPaginationUrls,
  parseCentreComCategoryHtml,
  runCentreComExpansionCrawl,
  resetCentreComExpansionProgress
} from '../server/centreComCatalogCrawler';
import { computeCatalogueCoverageSummary, validateImportRows } from '../src/utils/catalogueImportLogic';

const WATCHED_FILES = [
  'data/centrecom_products.json',
  'data/centrecom_import_progress.json',
  'data/centrecom_price_history.json'
];

const backups = new Map<string, string | null>();

test.before(() => {
  for (const rel of WATCHED_FILES) {
    const abs = path.resolve(process.cwd(), rel);
    backups.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null);
  }
});

test.after(() => {
  for (const [abs, content] of backups.entries()) {
    if (content === null) {
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } else {
      fs.writeFileSync(abs, content, 'utf-8');
    }
  }
});

test('CENTRE_COM_CATEGORY_SOURCES enforces Centre Com Australia exclusive URLs across 16 categories', () => {
  assert.ok(CENTRE_COM_CATEGORY_SOURCES.length >= 15);
  for (const src of CENTRE_COM_CATEGORY_SOURCES) {
    assert.ok(src.urls.length >= 1);
    for (const u of src.urls) {
      assert.ok(u.startsWith('https://www.centrecom.com.au/'), `Non-Centre Com URL found: ${u}`);
    }
  }
});

test('extractSpecsFromTitleAndMeta extracts socket, chipset, RAM generation, capacity, GPU chipset, wattage, and storage type', () => {
  const moboSpecs = extractSpecsFromTitleAndMeta('ASUS TUF GAMING B650M-PLUS WIFI AM5 Micro-ATX DDR5 Motherboard', 'motherboard');
  assert.equal(moboSpecs.socket, 'AM5');
  assert.equal(moboSpecs.chipset, 'B650');
  assert.equal(moboSpecs.ramType, 'DDR5');
  assert.equal(moboSpecs.formFactor, 'Micro-ATX');
  assert.equal(moboSpecs.platform, 'AMD');

  const gpuSpecs = extractSpecsFromTitleAndMeta('MSI GeForce RTX 5070 12GB Gaming Trio OC Graphics Card', 'gpu');
  assert.equal(gpuSpecs.gpuChipset, 'RTX 5070');
  assert.equal(gpuSpecs.capacity, '12GB');

  const psuSpecs = extractSpecsFromTitleAndMeta('Corsair RM850e 850W 80 Plus Gold ATX Modular Power Supply', 'psu');
  assert.equal(psuSpecs.wattage, 850);
  assert.equal(psuSpecs.formFactor, 'ATX');

  const nvmeSpecs = extractSpecsFromTitleAndMeta('Samsung 990 PRO 2TB PCIe 4.0 NVMe M.2 SSD', 'storage');
  assert.equal(nvmeSpecs.capacity, '2TB');
  assert.equal(nvmeSpecs.storageType, 'NVMe M.2 PCIe 4.0');
});

test('parseCentreComCategoryHtml parses cards, extracts pagination, and blocks Cloudflare challenge or box/missing images', () => {
  const challengeResult = parseCentreComCategoryHtml(
    '<html><head><title>Just a moment...</title></head><body>cf-browser-verification</body></html>',
    'cpu',
    'https://www.centrecom.com.au/amd-processors'
  );
  assert.equal(challengeResult.isBotChallenge, true);
  assert.equal(challengeResult.items.length, 0);

  const sampleHtml = `
    <html>
      <head>
        <link rel="next" href="/amd-processors?pagenumber=2" />
      </head>
      <body>
        <div class="item-box">
          <h2 class="product-title"><a href="/amd-ryzen-7-9800x3d-am5-processor">AMD Ryzen 7 9800X3D AM5 Processor</a></h2>
          <img src="https://www.centrecom.com.au/images/thumbs/0012345_amd-ryzen-7-9800x3d.jpeg" />
          <span class="price actual-price">$829.00</span>
        </div>
        <div class="item-box">
          <h2 class="product-title"><a href="/amd-ryzen-5-7600-am5-processor">AMD Ryzen 5 7600 AM5 Processor</a></h2>
          <img src="https://www.centrecom.com.au/images/thumbs/0012346_retail-box-photo.jpeg" />
          <span class="price actual-price">$319.00</span>
        </div>
        <div class="pager">
          <a href="/amd-processors?pagenumber=2">2</a>
          <a href="https://evil.example.com/amd-processors?pagenumber=3">3</a>
        </div>
      </body>
    </html>
  `;

  const parsed = parseCentreComCategoryHtml(sampleHtml, 'cpu', 'https://www.centrecom.com.au/amd-processors');
  assert.equal(parsed.isBotChallenge, false);
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].manufacturer, 'AMD');
  assert.equal(parsed.items[0].priceAUD, 829);
  assert.equal(parsed.items[0].specifications.socket, 'AM5');
  assert.equal(parsed.items[0].missingImage, false);

  // Retail box photo must be flagged and rejected as imageUrl = null
  assert.equal(parsed.items[1].isBoxPhoto, true);
  assert.equal(parsed.items[1].imageUrl, null);
  assert.equal(parsed.items[1].missingImage, true);

  // Pagination only keeps www.centrecom.com.au links
  assert.deepEqual(parsed.paginationUrls, ['https://www.centrecom.com.au/amd-processors?pagenumber=2']);
});

test('runCentreComExpansionCrawl ingests HTML safely, holds missing/box photos unpublished, and deduplicates duplicates', async () => {
  await resetCentreComExpansionProgress();
  const uniqueSuffix = Date.now();
  const html = `
    <div class="item-box">
      <h2 class="product-title"><a href="/test-crawl-ram-${uniqueSuffix}">Corsair Vengeance 32GB (2x16GB) DDR5 RAM</a></h2>
      <img src="https://www.centrecom.com.au/images/thumbs/test-vengeance-${uniqueSuffix}.jpg" />
      <span class="price actual-price">$179.00</span>
    </div>
    <div class="item-box">
      <h2 class="product-title"><a href="/test-crawl-ram-noimg-${uniqueSuffix}">G.Skill Trident Z5 64GB DDR5 RAM</a></h2>
      <img src="https://www.centrecom.com.au/images/no-image-placeholder.png" />
      <span class="price actual-price">$349.00</span>
    </div>
  `;

  const progress = await runCentreComExpansionCrawl({
    resume: false,
    htmlPayloads: [
      {
        category: 'ram',
        sourceUrl: 'https://www.centrecom.com.au/desktop-ram-memory',
        html
      }
    ]
  });

  assert.ok(progress.discoveredCount >= 2);
  assert.ok(progress.missingImagesCount >= 1);
  assert.ok(progress.completedCategories.includes('ram'));

  // Re-ingesting identical HTML detects/updates cleanly rather than creating duplicates
  const progress2 = await runCentreComExpansionCrawl({
    resume: true,
    htmlPayloads: [
      {
        category: 'ram',
        sourceUrl: 'https://www.centrecom.com.au/desktop-ram-memory',
        html
      }
    ]
  });
  assert.ok(progress2.updatedCount >= 2);
});

test('computeCatalogueCoverageSummary includes thermal_paste and builder-connected counts', () => {
  const { validRows } = validateImportRows(
    [
      {
        productId: 'tp-noctua-nth2',
        manufacturer: 'Noctua',
        model: 'NT-H2 3.5g Thermal Paste',
        category: 'thermal_paste',
        priceAUD: 19,
        productUrl: 'https://www.centrecom.com.au/noctua-nt-h2-35g',
        imageUrl: 'https://www.centrecom.com.au/images/thumbs/nth2.jpg',
        capacity: '3.5g'
      }
    ],
    []
  );
  assert.equal(validRows.length, 1);
  assert.equal(validRows[0].specifications.capacity, '3.5g');

  const cov = computeCatalogueCoverageSummary([
    { productId: 'tp-1', category: 'thermal_paste', published: true },
    { productId: 'mon-1', category: 'monitor', published: true }
  ]);
  assert.equal(cov.connectedToBuilderCount, 1);
  assert.ok(cov.internalCategories.includes('thermal_paste'));
  assert.ok(cov.externalPeripheralCategories.includes('monitor'));
});
