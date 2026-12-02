export const CATALOGUE_CORE_CATEGORIES = [
  'cpu',
  'motherboard',
  'ram',
  'gpu',
  'storage',
  'psu',
  'case',
  'cooler',
  'fan',
  'thermal_paste',
  'monitor',
  'keyboard',
  'mouse',
  'headset',
  'networking',
  'cables_accessories'
] as const;

export const INTERNAL_TOWER_IMPORT_CATEGORIES = [
  'cpu',
  'motherboard',
  'ram',
  'gpu',
  'storage',
  'psu',
  'case',
  'cooler',
  'fan',
  'fans',
  'thermal_paste',
  'rgb_accessory',
  'accessories',
  'cables_accessories',
  'networking',
  'os'
] as const;

export const EXTERNAL_PERIPHERAL_IMPORT_CATEGORIES = [
  'peripherals',
  'monitor',
  'keyboard',
  'mouse',
  'headset',
  'microphone',
  'mousepad',
  'speakers',
  'controller'
] as const;

export function isNonPlaceholderImageCandidate(url: string | null | undefined): boolean {
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  const forbidden = [
    'unsplash.com',
    'cdn.shopify.com',
    'cdn11.bigcommerce.com',
    'placeholder',
    'no-image',
    'noimage',
    '/images/parts/'
  ];
  if (forbidden.some((f) => lower.includes(f)) || lower.endsWith('.svg')) return false;
  return (
    lower.startsWith('https://') ||
    lower.startsWith('/images/centrecom/') ||
    lower.startsWith('/images/verified/')
  );
}

export function isLikelyBoxPhotoUrl(url: string | null | undefined, flag?: boolean): boolean {
  if (flag) return true;
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase();
  return /\b(box|packaging|retail-box|carton)\b/.test(lower);
}

export function isValidCentreComProductUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url.trim());
    const host = parsed.hostname.toLowerCase();
    return (
      (host === 'www.centrecom.com.au' || host === 'centrecom.com.au') &&
      url.trim().startsWith('https://') &&
      parsed.pathname.length > 1
    );
  } catch {
    return false;
  }
}

export function parseCsvLine(line: string): string[] {
  const result: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      result.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  result.push(current.trim());
  return result;
}

export function parseCatalogImportRows(payload: any): { rows: any[]; parseError?: string } {
  if (Array.isArray(payload?.rows)) return { rows: payload.rows };
  if (typeof payload?.jsonText === 'string' && payload.jsonText.trim()) {
    try {
      const parsed = JSON.parse(payload.jsonText.trim());
      if (Array.isArray(parsed)) return { rows: parsed };
      return { rows: [], parseError: 'JSON payload must be an array of product objects.' };
    } catch (e: any) {
      return { rows: [], parseError: `Invalid JSON: ${e?.message || 'parse error'}` };
    }
  }
  if (typeof payload?.csvText === 'string' && payload.csvText.trim()) {
    const lines = payload.csvText
      .split(/\r?\n/)
      .map((l: string) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) {
      return { rows: [], parseError: 'CSV must include a header row and at least one product row.' };
    }
    const headers = parseCsvLine(lines[0]).map((h) => h.trim());
    const rows = lines.slice(1).map((line: string) => {
      const cols = parseCsvLine(line);
      const obj: Record<string, any> = {};
      headers.forEach((h, idx) => {
        obj[h] = cols[idx] ?? '';
      });
      return obj;
    });
    return { rows };
  }
  return { rows: [], parseError: 'Provide rows, jsonText, or csvText.' };
}

export interface ValidatedImportRow {
  productId: string;
  sku: string;
  manufacturer: string;
  model: string;
  category: string;
  subCategory?: string;
  priceAUD: number;
  productUrl: string;
  imageUrl: string | null;
  verifiedImageAccepted: boolean;
  isBoxPhoto: boolean;
  stockStatus: 'in_stock' | 'low_stock' | 'special_order' | 'unavailable';
  description?: string;
  warranty?: string;
  gstIncluded: boolean;
  specifications: Record<string, any>;
  missingSpecs: boolean;
  operation: 'create' | 'update';
  previousPriceAUD: number | null;
}

export function validateImportRows(rows: any[], existing: any[]) {
  const existingMap = new Map(existing.map((p) => [p.productId, p]));
  const existingSkuMap = new Map(
    existing
      .filter((p) => p.sku)
      .map((p) => [String(p.sku).trim().toLowerCase(), p])
  );
  const existingNameKeys = new Set(
    existing.map((p) => `${(p.manufacturer || '').trim().toLowerCase()}::${(p.model || '').trim().toLowerCase()}`)
  );
  const seenIds = new Set<string>();
  const seenSkus = new Set<string>();
  const seenNameKeys = new Set<string>();

  const validRows: ValidatedImportRow[] = [];
  const invalidRows: Array<{ index: number; productId?: string; raw?: any; reason: string }> = [];
  const duplicates: Array<{ index: number; productId: string; reason: string }> = [];

  let verifiedImagesCount = 0;
  let unverifiedImagesCount = 0;
  let missingSpecsCount = 0;
  let unavailableCount = 0;
  const categoryBreakdown: Record<string, { found: number; verified: number; unverifiedImages: number }> = {};

  rows.forEach((raw, idx) => {
    const productId = String(raw.productId || raw.id || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, '-');
    const sku = String(raw.sku || productId).trim();
    const manufacturer = String(raw.manufacturer || raw.brand || '').trim();
    const model = String(raw.model || raw.name || '').trim();
    const category = String(raw.category || '').trim().toLowerCase();
    const subCategory = raw.subCategory ? String(raw.subCategory).trim() : undefined;
    const priceAUD = Number(raw.priceAUD ?? raw.price);
    const productUrl = String(raw.productUrl || raw.centreComUrl || '').trim();
    const rawImageUrl = raw.imageUrl ? String(raw.imageUrl).trim() : null;
    const rawStock = String(raw.stockStatus || 'in_stock').trim().toLowerCase();
    const stockStatus: ValidatedImportRow['stockStatus'] =
      rawStock === 'unavailable' || rawStock === 'out_of_stock'
        ? 'unavailable'
        : rawStock === 'low_stock'
        ? 'low_stock'
        : rawStock === 'special_order'
        ? 'special_order'
        : 'in_stock';

    if (!productId || !manufacturer || !model || !category) {
      invalidRows.push({
        index: idx + 1,
        productId,
        raw,
        reason: 'Missing required productId, manufacturer, model, or category.'
      });
      return;
    }
    if (!Number.isFinite(priceAUD) || priceAUD <= 0) {
      invalidRows.push({
        index: idx + 1,
        productId,
        raw,
        reason: 'priceAUD must be a positive number.'
      });
      return;
    }
    if (!isValidCentreComProductUrl(productUrl)) {
      invalidRows.push({
        index: idx + 1,
        productId,
        raw,
        reason: 'productUrl must point to a direct Centre Com product listing (https://www.centrecom.com.au/...).'
      });
      return;
    }

    const nameKey = `${manufacturer.toLowerCase()}::${model.toLowerCase()}`;
    const skuKey = sku.toLowerCase();
    if (seenIds.has(productId) || seenSkus.has(skuKey) || seenNameKeys.has(nameKey)) {
      duplicates.push({
        index: idx + 1,
        productId,
        reason: 'Duplicate productId, SKU, or manufacturer/model within this import batch.'
      });
      return;
    }
    seenIds.add(productId);
    seenSkus.add(skuKey);
    seenNameKeys.add(nameKey);

    const existingProd = existingMap.get(productId) || existingSkuMap.get(skuKey);
    if (!existingProd && existingNameKeys.has(nameKey)) {
      duplicates.push({
        index: idx + 1,
        productId,
        reason: 'Same manufacturer + model already exists under another productId.'
      });
      return;
    }

    const boxPhoto = isLikelyBoxPhotoUrl(rawImageUrl, Boolean(raw.isBoxPhoto));
    const validNonBoxImage = !boxPhoto && isNonPlaceholderImageCandidate(rawImageUrl);
    const verifiedImageAccepted = Boolean(
      validNonBoxImage &&
        raw.imageVerified !== false &&
        stockStatus !== 'unavailable'
    );

    const specs: Record<string, any> =
      raw.specifications && typeof raw.specifications === 'object' ? { ...raw.specifications } : {};
    if (raw.socket) specs.socket = String(raw.socket).trim();
    if (raw.chipset) specs.chipset = String(raw.chipset).trim();
    if (raw.ramType) specs.ramType = String(raw.ramType).trim();
    if (raw.capacity) specs.capacity = String(raw.capacity).trim();
    if (raw.gpuChipset) specs.gpuChipset = String(raw.gpuChipset).trim();
    if (raw.formFactor) specs.formFactor = String(raw.formFactor).trim();
    if (raw.platform) specs.platform = String(raw.platform).trim();
    if (raw.storageType) specs.storageType = String(raw.storageType).trim();
    if (raw.warranty) specs.warranty = String(raw.warranty).trim();
    if (raw.wattage !== undefined && raw.wattage !== '' && Number.isFinite(Number(raw.wattage))) {
      specs.wattage = Number(raw.wattage);
    }
    if (raw.gpuLengthMm !== undefined && raw.gpuLengthMm !== '' && Number.isFinite(Number(raw.gpuLengthMm))) {
      specs.gpuLengthMm = Number(raw.gpuLengthMm);
    }
    if (raw.coolerHeightMm !== undefined && raw.coolerHeightMm !== '' && Number.isFinite(Number(raw.coolerHeightMm))) {
      specs.coolerHeightMm = Number(raw.coolerHeightMm);
    }

    const missingSpecs = Object.keys(specs).length === 0;
    if (missingSpecs) missingSpecsCount++;
    if (stockStatus === 'unavailable') unavailableCount++;

    if (!categoryBreakdown[category]) {
      categoryBreakdown[category] = { found: 0, verified: 0, unverifiedImages: 0 };
    }
    categoryBreakdown[category].found++;
    if (verifiedImageAccepted) {
      verifiedImagesCount++;
      categoryBreakdown[category].verified++;
    } else {
      unverifiedImagesCount++;
      categoryBreakdown[category].unverifiedImages++;
    }

    validRows.push({
      productId,
      sku,
      manufacturer,
      model,
      category,
      subCategory,
      priceAUD,
      productUrl,
      imageUrl: validNonBoxImage ? rawImageUrl : null,
      verifiedImageAccepted,
      isBoxPhoto: boxPhoto,
      stockStatus,
      description: raw.description ? String(raw.description).trim() : undefined,
      warranty: raw.warranty ? String(raw.warranty).trim() : undefined,
      gstIncluded: raw.gstIncluded !== undefined ? Boolean(raw.gstIncluded) : true,
      specifications: specs,
      missingSpecs,
      operation: existingProd ? 'update' : 'create',
      previousPriceAUD: existingProd ? existingProd.priceAUD : null
    });
  });

  return {
    validRows,
    invalidRows,
    duplicates,
    metrics: {
      foundCount: rows.length,
      verifiedCount: verifiedImagesCount,
      unverifiedImagesCount,
      missingSpecsCount,
      duplicatesSkippedCount: duplicates.length,
      unavailableCount,
      failureCount: invalidRows.length,
      categoryBreakdown
    }
  };
}

export function computeCatalogueCoverageSummary(products: any[]) {
  const byCategory: Record<string, { total: number; published: number; awaitingImage: number }> = {};
  for (const cat of CATALOGUE_CORE_CATEGORIES) {
    byCategory[cat] = { total: 0, published: 0, awaitingImage: 0 };
  }
  const internalSet = new Set<string>(INTERNAL_TOWER_IMPORT_CATEGORIES);
  const peripheralSet = new Set<string>(EXTERNAL_PERIPHERAL_IMPORT_CATEGORIES);
  let connectedToBuilderCount = 0;

  for (const p of products || []) {
    const cat = String(p?.category || 'accessories').toLowerCase();
    const normCat = cat === 'fans' ? 'fan' : cat === 'accessories' ? 'cables_accessories' : cat;
    if (!byCategory[normCat]) {
      byCategory[normCat] = { total: 0, published: 0, awaitingImage: 0 };
    }
    byCategory[normCat].total++;
    if (p.published) {
      byCategory[normCat].published++;
      if (internalSet.has(cat)) {
        connectedToBuilderCount++;
      }
    } else {
      byCategory[normCat].awaitingImage++;
    }
  }
  const completedCategories = CATALOGUE_CORE_CATEGORIES.filter((c) => byCategory[c]?.published > 0);
  const remainingCategories = CATALOGUE_CORE_CATEGORIES.filter((c) => (byCategory[c]?.published || 0) === 0);
  const internalCategories = CATALOGUE_CORE_CATEGORIES.filter((c) => !peripheralSet.has(c));
  const externalPeripheralCategories = CATALOGUE_CORE_CATEGORIES.filter((c) => peripheralSet.has(c));
  return {
    completedCategories,
    remainingCategories,
    internalCategories,
    externalPeripheralCategories,
    connectedToBuilderCount,
    byCategory
  };
}
