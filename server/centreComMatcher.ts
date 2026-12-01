import net from 'node:net';

export type CentreComStockStatus = 'in_stock' | 'low_stock' | 'special_order' | 'unavailable';

export interface ExtractedCentreComPageData {
  productUrl: string;
  title: string | null;
  manufacturer: string | null;
  sku: string | null;
  mpn: string | null;
  priceAUD: number | null;
  currency: string | null;
  stockStatus: CentreComStockStatus;
  rawAvailabilityText: string | null;
  specSummaryText: string | null;
  extractionMethod: 'json_ld' | 'meta_microdata' | 'html_pattern' | 'gemini_grounded';
}

export interface MatchVerificationProductInput {
  productId: string;
  sku?: string;
  manufacturer: string;
  brand?: string;
  model: string;
  category: string;
  productUrl: string;
  socket?: string;
  ramType?: string;
  formFactor?: string;
  wattage?: number;
  specifications?: Record<string, any>;
}

export interface CentreComCandidateInput {
  productUrl?: string | null;
  title?: string | null;
  manufacturer?: string | null;
  sku?: string | null;
  mpn?: string | null;
  priceAUD?: number | null;
  currency?: string | null;
  stockStatus?: CentreComStockStatus | null;
  specSummaryText?: string | null;
}

export interface MatchVerificationResult {
  verdict: 'exact_match' | 'ambiguous' | 'mismatch';
  confidenceScore: number;
  matchedSignals: string[];
  conflictReasons: string[];
  missingDataFlags: string[];
}

const ALLOWED_CENTRECOM_HOSTS = new Set(['www.centrecom.com.au', 'centrecom.com.au']);

function isPrivateOrLocalHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.local') || lower.endsWith('.internal')) return true;
  if (net.isIP(lower)) return true;
  return false;
}

export function assertSafeCentreComUrl(rawUrl: string): URL {
  if (!rawUrl || typeof rawUrl !== 'string') {
    throw new Error('Centre Com product URL is missing.');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error(`Invalid Centre Com URL format: ${rawUrl}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Centre Com product URL must use HTTPS.');
  }
  if (parsed.username || parsed.password) {
    throw new Error('Centre Com URL cannot contain embedded credentials.');
  }
  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLocalHostname(host) || !ALLOWED_CENTRECOM_HOSTS.has(host)) {
    throw new Error(`Blocked non-Centre Com host (${host}). Only https://www.centrecom.com.au/ URLs are allowed.`);
  }
  if (!parsed.pathname || parsed.pathname === '/') {
    throw new Error('Centre Com URL must point to a specific product page, not the homepage.');
  }
  return parsed;
}

export function isSafeCentreComUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  try {
    assertSafeCentreComUrl(rawUrl);
    return true;
  } catch {
    return false;
  }
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parsePositiveAudAmount(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? Number(value.toFixed(2)) : null;
  }
  if (typeof value === 'string') {
    const cleaned = value.replace(/,/g, '').replace(/[^0-9.]/g, '');
    if (!cleaned) return null;
    const num = Number.parseFloat(cleaned);
    return Number.isFinite(num) && num > 0 ? Number(num.toFixed(2)) : null;
  }
  return null;
}

export function mapSchemaAvailabilityToStockStatus(raw: string | null | undefined): CentreComStockStatus {
  const s = String(raw || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  if (!s) return 'in_stock';
  if (
    s.includes('outofstock') ||
    s.includes('out of stock') ||
    s.includes('sold out') ||
    s.includes('discontinued') ||
    s.includes('unavailable') ||
    s.includes('no stock')
  ) {
    return 'unavailable';
  }
  if (s.includes('preorder') || s.includes('pre order') || s.includes('backorder') || s.includes('special order')) {
    return 'special_order';
  }
  if (s.includes('limitedavailability') || s.includes('low stock') || s.includes('limited stock')) {
    return 'low_stock';
  }
  if (s.includes('instock') || s.includes('in stock') || s.includes('available')) {
    return 'in_stock';
  }
  return 'in_stock';
}

function flattenJsonLdObjects(node: any, out: any[] = []): any[] {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) flattenJsonLdObjects(item, out);
    return out;
  }
  if (typeof node === 'object') {
    out.push(node);
    if (Array.isArray(node['@graph'])) {
      flattenJsonLdObjects(node['@graph'], out);
    }
  }
  return out;
}

function readMetaContent(html: string, keys: string[]): string | null {
  for (const key of keys) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re1 = new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, 'i');
    const re2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name|itemprop)=["']${escaped}["']`, 'i');
    const match = html.match(re1) || html.match(re2);
    if (match?.[1]) {
      return decodeHtmlEntities(match[1]);
    }
  }
  return null;
}

export function extractCentreComPageData(html: string, rawUrl: string): ExtractedCentreComPageData {
  const safeUrl = assertSafeCentreComUrl(rawUrl).toString();
  let title: string | null = null;
  let manufacturer: string | null = null;
  let sku: string | null = null;
  let mpn: string | null = null;
  let priceAUD: number | null = null;
  let currency: string | null = null;
  let rawAvailabilityText: string | null = null;
  let specSummaryText: string | null = null;
  let extractionMethod: ExtractedCentreComPageData['extractionMethod'] = 'html_pattern';

  // 1. JSON-LD Product / Offer blocks
  const jsonLdScripts = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const m of jsonLdScripts) {
    if (!m[1]) continue;
    try {
      const parsed = JSON.parse(m[1].trim());
      const objects = flattenJsonLdObjects(parsed);
      for (const obj of objects) {
        const types = Array.isArray(obj['@type']) ? obj['@type'] : [obj['@type']];
        const isProduct = types.some((t: any) => typeof t === 'string' && t.toLowerCase() === 'product');
        if (!isProduct) continue;

        if (!title && typeof obj.name === 'string') title = decodeHtmlEntities(obj.name);
        if (!sku && (typeof obj.sku === 'string' || typeof obj.sku === 'number')) sku = String(obj.sku).trim();
        if (!mpn && (typeof obj.mpn === 'string' || typeof obj.mpn === 'number')) mpn = String(obj.mpn).trim();
        if (!manufacturer) {
          if (typeof obj.brand === 'string') manufacturer = decodeHtmlEntities(obj.brand);
          else if (obj.brand && typeof obj.brand.name === 'string') manufacturer = decodeHtmlEntities(obj.brand.name);
          else if (typeof obj.manufacturer === 'string') manufacturer = decodeHtmlEntities(obj.manufacturer);
        }
        if (!specSummaryText && typeof obj.description === 'string') {
          specSummaryText = decodeHtmlEntities(obj.description).slice(0, 500);
        }

        const offers = Array.isArray(obj.offers) ? obj.offers : obj.offers ? [obj.offers] : [];
        for (const offer of offers) {
          if (!offer || typeof offer !== 'object') continue;
          const offerPrice = parsePositiveAudAmount(offer.price ?? offer.lowPrice ?? offer.highPrice);
          const offerCurrency = typeof offer.priceCurrency === 'string' ? offer.priceCurrency.toUpperCase() : null;
          if (offerPrice && (!offerCurrency || offerCurrency === 'AUD')) {
            priceAUD = offerPrice;
            currency = offerCurrency || 'AUD';
            extractionMethod = 'json_ld';
          }
          if (!rawAvailabilityText && typeof offer.availability === 'string') {
            rawAvailabilityText = offer.availability;
          }
          if (priceAUD) break;
        }
      }
    } catch {
      // Ignore malformed JSON-LD script blocks
    }
  }

  // 2. Meta / OpenGraph / Microdata fallbacks
  if (!title) {
    title =
      readMetaContent(html, ['og:title', 'twitter:title']) ||
      (() => {
        const h1Match = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        return h1Match?.[1] ? decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, ' ')) : null;
      })();
  }
  if (!manufacturer) {
    manufacturer = readMetaContent(html, ['product:brand', 'brand']);
  }
  if (!sku) {
    sku =
      readMetaContent(html, ['product:retailer_item_id', 'sku']) ||
      html.match(/itemprop=["']sku["'][^>]*content=["']([^"']+)["']/i)?.[1]?.trim() ||
      html.match(/(?:SKU|Part\s*#|Product\s*Code)\s*[:#]?\s*<[^>]*>?\s*([A-Z0-9._-]{4,32})/i)?.[1]?.trim() ||
      null;
  }
  if (!mpn) {
    mpn =
      readMetaContent(html, ['mpn']) ||
      html.match(/itemprop=["']mpn["'][^>]*content=["']([^"']+)["']/i)?.[1]?.trim() ||
      null;
  }

  if (!priceAUD) {
    const metaPrice = parsePositiveAudAmount(readMetaContent(html, ['product:price:amount', 'og:price:amount', 'price']));
    const metaCurrency = readMetaContent(html, ['product:price:currency', 'og:price:currency', 'priceCurrency']);
    if (metaPrice && (!metaCurrency || metaCurrency.toUpperCase() === 'AUD')) {
      priceAUD = metaPrice;
      currency = (metaCurrency || 'AUD').toUpperCase();
      extractionMethod = 'meta_microdata';
    }
  }

  if (!priceAUD) {
    const microMatch =
      html.match(/itemprop=["']price["'][^>]*content=["']([0-9.,]+)["']/i) ||
      html.match(/content=["']([0-9.,]+)["'][^>]*itemprop=["']price["']/i) ||
      html.match(/data-price=["']([0-9.,]+)["']/i);
    const parsedMicro = parsePositiveAudAmount(microMatch?.[1]);
    if (parsedMicro) {
      priceAUD = parsedMicro;
      currency = 'AUD';
      extractionMethod = 'meta_microdata';
    }
  }

  if (!priceAUD) {
    const htmlRegexes = [
      /class=["'][^"']*product-price[^"']*["'][^>]*>\s*\$?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i,
      /class=["'][^"']*price-value[^"']*["'][^>]*>\s*\$?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i,
      /id=["'][^"']*price-value[^"']*["'][^>]*>\s*\$?\s*([0-9,]+(?:\.[0-9]{1,2})?)/i
    ];
    for (const re of htmlRegexes) {
      const m = html.match(re);
      const parsedHtml = parsePositiveAudAmount(m?.[1]);
      if (parsedHtml && parsedHtml > 5) {
        priceAUD = parsedHtml;
        currency = 'AUD';
        extractionMethod = 'html_pattern';
        break;
      }
    }
  }

  if (!rawAvailabilityText) {
    rawAvailabilityText =
      readMetaContent(html, ['product:availability', 'og:availability', 'availability']) ||
      html.match(/itemprop=["']availability["'][^>]*href=["']([^"']+)["']/i)?.[1] ||
      html.match(/(Out of Stock|In Stock|Low Stock|Limited Stock|Pre-?Order|Special Order|Discontinued)/i)?.[1] ||
      null;
  }

  const stockStatus = mapSchemaAvailabilityToStockStatus(rawAvailabilityText);

  return {
    productUrl: safeUrl,
    title,
    manufacturer,
    sku,
    mpn,
    priceAUD,
    currency: currency || 'AUD',
    stockStatus,
    rawAvailabilityText,
    specSummaryText,
    extractionMethod
  };
}

function normalizeToken(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function extractModelTokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9.+/-]+/)
    .map((t) => t.replace(/^[./-]+|[./-]+$/g, ''))
    .filter((t) => t.length >= 2 && !['the', 'and', 'with', 'for', 'edition', 'series', 'gaming', 'desktop', 'processor', 'card', 'graphics', 'memory', 'kit', 'black', 'white'].includes(t));
}

function extractCriticalSpecs(text: string): {
  capacitiesGb: Set<string>;
  ddrGen: Set<string>;
  sockets: Set<string>;
  wattages: Set<string>;
  formFactors: Set<string>;
  gpuTierSuffixes: Set<string>;
} {
  const lower = text.toLowerCase();
  const capacitiesGb = new Set<string>();
  for (const m of lower.matchAll(/\b(\d+(?:\.\d+)?)\s*(tb|gb)\b/gi)) {
    const val = Number.parseFloat(m[1]);
    const unit = m[2].toLowerCase();
    if (!Number.isFinite(val)) continue;
    const gb = unit === 'tb' ? Math.round(val * 1024) : Math.round(val);
    capacitiesGb.add(`${gb}gb`);
  }

  const ddrGen = new Set<string>();
  for (const m of lower.matchAll(/\b(ddr[45]|gddr6x?|gddr7)\b/gi)) {
    ddrGen.add(m[1].toLowerCase());
  }

  const sockets = new Set<string>();
  for (const m of lower.matchAll(/\b(am4|am5|lga\s?1700|lga\s?1851|lga\s?1200)\b/gi)) {
    sockets.add(m[1].replace(/\s+/g, '').toLowerCase());
  }

  const wattages = new Set<string>();
  for (const m of lower.matchAll(/\b(450|500|550|600|650|700|750|800|850|1000|1200|1300|1500|1600)\s*w\b/gi)) {
    wattages.add(`${m[1]}w`);
  }

  const formFactors = new Set<string>();
  for (const m of lower.matchAll(/\b(eatx|e-atx|micro-?atx|matx|mini-?itx|itx|atx)\b/gi)) {
    const norm = m[1].replace(/-/g, '').toLowerCase();
    formFactors.add(norm === 'microatx' ? 'matx' : norm === 'miniitx' ? 'itx' : norm);
  }

  const gpuTierSuffixes = new Set<string>();
  for (const m of lower.matchAll(/\b(ti|super|xt|xtx)\b/gi)) {
    gpuTierSuffixes.add(m[1].toLowerCase());
  }

  return { capacitiesGb, ddrGen, sockets, wattages, formFactors, gpuTierSuffixes };
}

function setsHaveNonEmptyConflict(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const v of a) {
    if (b.has(v)) return false;
  }
  return true;
}

export function verifyCentreComMatch(
  qtrProduct: MatchVerificationProductInput,
  candidate: CentreComCandidateInput
): MatchVerificationResult {
  const matchedSignals: string[] = [];
  const conflictReasons: string[] = [];
  const missingDataFlags: string[] = [];

  if (!qtrProduct.sku) missingDataFlags.push('Missing QTR SKU/part code');
  if (!qtrProduct.manufacturer) missingDataFlags.push('Missing manufacturer');
  if (!qtrProduct.model) missingDataFlags.push('Missing model');
  if (!isSafeCentreComUrl(qtrProduct.productUrl)) missingDataFlags.push('Missing or invalid Centre Com URL');

  const candidateUrl = candidate.productUrl || qtrProduct.productUrl;
  if (!isSafeCentreComUrl(candidateUrl)) {
    conflictReasons.push('Candidate product URL is missing or not on https://www.centrecom.com.au/');
  } else {
    matchedSignals.push('Verified Centre Com domain URL');
  }

  const candidateCombinedText = [
    candidate.title || '',
    candidate.manufacturer || '',
    candidate.sku || '',
    candidate.mpn || '',
    candidate.specSummaryText || '',
    candidateUrl || ''
  ]
    .join(' ')
    .trim();

  const qtrBrand = (qtrProduct.manufacturer || qtrProduct.brand || '').trim();
  const qtrBrandNorm = normalizeToken(qtrBrand);
  const candTextNorm = normalizeToken(candidateCombinedText);
  const candBrandNorm = normalizeToken(candidate.manufacturer || '');

  // 1. Manufacturer / brand signal
  let brandMatched = false;
  if (qtrBrandNorm) {
    if (candBrandNorm && (candBrandNorm.includes(qtrBrandNorm) || qtrBrandNorm.includes(candBrandNorm))) {
      brandMatched = true;
      matchedSignals.push(`Manufacturer matched (${qtrBrand})`);
    } else if (candTextNorm.includes(qtrBrandNorm)) {
      brandMatched = true;
      matchedSignals.push(`Manufacturer found in title/specs (${qtrBrand})`);
    } else if (candidate.manufacturer) {
      conflictReasons.push(`Manufacturer mismatch: QTR="${qtrBrand}" vs Centre Com="${candidate.manufacturer}"`);
    }
  }

  // 2. SKU / MPN / model code signal
  let skuMatched = false;
  const qtrSkuNorm = normalizeToken(qtrProduct.sku || '');
  const candSkuNorm = normalizeToken(candidate.sku || '');
  const candMpnNorm = normalizeToken(candidate.mpn || '');
  const qtrMpnNorm = normalizeToken(
    String(qtrProduct.specifications?.mpn || qtrProduct.specifications?.sku || qtrProduct.specifications?.partNumber || '')
  );

  if (qtrSkuNorm && candSkuNorm && (qtrSkuNorm === candSkuNorm || candSkuNorm.includes(qtrSkuNorm))) {
    skuMatched = true;
    matchedSignals.push(`Exact SKU match (${qtrProduct.sku})`);
  } else if (qtrMpnNorm && (candMpnNorm === qtrMpnNorm || candSkuNorm === qtrMpnNorm || candTextNorm.includes(qtrMpnNorm))) {
    skuMatched = true;
    matchedSignals.push(`MPN/Part # match (${qtrMpnNorm})`);
  } else if (qtrSkuNorm && qtrSkuNorm.length >= 5 && !qtrSkuNorm.startsWith('cpu') && !qtrSkuNorm.startsWith('gpu') && candTextNorm.includes(qtrSkuNorm)) {
    skuMatched = true;
    matchedSignals.push(`SKU token verified on listing`);
  }

  // 3. Model token overlap (alphanumeric model identifiers like 5600X, 9800X3D, RTX 5070, B850M)
  const qtrModelTokens = extractModelTokens(qtrProduct.model || '');
  const candTokens = new Set(extractModelTokens(`${candidate.title || ''} ${candidateUrl || ''} ${candidate.specSummaryText || ''}`));
  const alphaNumModelCodes = qtrModelTokens.filter((t) => /\d/.test(t) && /[a-z]/.test(t));
  const numericCodes = qtrModelTokens.filter((t) => /^\d{3,4}x?$/i.test(t));

  let matchedModelTokens = 0;
  for (const tok of qtrModelTokens) {
    if (candTokens.has(tok) || candTextNorm.includes(normalizeToken(tok))) {
      matchedModelTokens++;
    }
  }

  const missingCriticalCode = alphaNumModelCodes.filter(
    (code) => !candTokens.has(code) && !candTextNorm.includes(normalizeToken(code))
  );
  if (missingCriticalCode.length > 0 && candidate.title) {
    conflictReasons.push(`Critical model code missing on Centre Com listing: ${missingCriticalCode.join(', ')}`);
  } else if (alphaNumModelCodes.length > 0) {
    matchedSignals.push(`Model identifier verified (${alphaNumModelCodes.slice(0, 3).join(' ')})`);
  } else if (numericCodes.length > 0 && matchedModelTokens >= Math.max(1, Math.ceil(qtrModelTokens.length * 0.5))) {
    matchedSignals.push(`Model tokens matched (${matchedModelTokens}/${qtrModelTokens.length})`);
  }

  // 4. Critical specification conflict checks (capacity, DDR gen, socket, GPU Ti/SUPER/XT suffix, PSU wattage, form factor)
  const qtrSpecText = [
    qtrProduct.model,
    qtrProduct.socket || '',
    qtrProduct.ramType || '',
    qtrProduct.formFactor || '',
    qtrProduct.wattage ? `${qtrProduct.wattage}W` : '',
    JSON.stringify(qtrProduct.specifications || {})
  ].join(' ');
  const qtrSpecs = extractCriticalSpecs(qtrSpecText);
  const candSpecs = extractCriticalSpecs(`${candidate.title || ''} ${candidate.specSummaryText || ''}`);

  if (setsHaveNonEmptyConflict(qtrSpecs.capacitiesGb, candSpecs.capacitiesGb)) {
    conflictReasons.push(
      `Capacity mismatch: QTR=[${[...qtrSpecs.capacitiesGb].join(', ')}] vs Centre Com=[${[...candSpecs.capacitiesGb].join(', ')}]`
    );
  } else if (qtrSpecs.capacitiesGb.size > 0 && candSpecs.capacitiesGb.size > 0) {
    matchedSignals.push(`Capacity matched (${[...qtrSpecs.capacitiesGb][0].toUpperCase()})`);
  }

  if (setsHaveNonEmptyConflict(qtrSpecs.ddrGen, candSpecs.ddrGen)) {
    conflictReasons.push(
      `Memory generation mismatch: QTR=[${[...qtrSpecs.ddrGen].join(', ')}] vs Centre Com=[${[...candSpecs.ddrGen].join(', ')}]`
    );
  } else if (qtrSpecs.ddrGen.size > 0 && candSpecs.ddrGen.size > 0) {
    matchedSignals.push(`Memory spec matched (${[...qtrSpecs.ddrGen][0].toUpperCase()})`);
  }

  if (setsHaveNonEmptyConflict(qtrSpecs.sockets, candSpecs.sockets)) {
    conflictReasons.push(
      `Socket mismatch: QTR=[${[...qtrSpecs.sockets].join(', ')}] vs Centre Com=[${[...candSpecs.sockets].join(', ')}]`
    );
  } else if (qtrSpecs.sockets.size > 0 && candSpecs.sockets.size > 0) {
    matchedSignals.push(`Socket matched (${[...qtrSpecs.sockets][0].toUpperCase()})`);
  }

  if (setsHaveNonEmptyConflict(qtrSpecs.wattages, candSpecs.wattages)) {
    conflictReasons.push(
      `Wattage mismatch: QTR=[${[...qtrSpecs.wattages].join(', ')}] vs Centre Com=[${[...candSpecs.wattages].join(', ')}]`
    );
  } else if (qtrSpecs.wattages.size > 0 && candSpecs.wattages.size > 0) {
    matchedSignals.push(`Wattage matched (${[...qtrSpecs.wattages][0].toUpperCase()})`);
  }

  // GPU tier suffix guard (e.g. RTX 5070 vs RTX 5070 Ti, RX 9070 vs RX 9070 XT)
  if (qtrProduct.category.toLowerCase() === 'gpu' && candidate.title) {
    const qtrTier = [...qtrSpecs.gpuTierSuffixes].sort().join('+');
    const candTier = [...candSpecs.gpuTierSuffixes].sort().join('+');
    if (qtrTier !== candTier) {
      conflictReasons.push(
        `GPU tier variant mismatch: QTR="${qtrTier || 'base'}" vs Centre Com="${candTier || 'base'}"`
      );
    }
  }

  // Check URL slug match when HTML title was not present (still must not rely solely on name)
  const urlSlug = (() => {
    try {
      return new URL(candidateUrl).pathname.toLowerCase();
    } catch {
      return '';
    }
  })();

  const modelRatio = qtrModelTokens.length > 0 ? matchedModelTokens / qtrModelTokens.length : 0;

  let confidenceScore = 0;
  if (isSafeCentreComUrl(candidateUrl)) confidenceScore += 20;
  if (brandMatched) confidenceScore += 25;
  if (skuMatched) confidenceScore += 25;
  confidenceScore += Math.round(modelRatio * 30);
  confidenceScore = Math.max(0, Math.min(100, confidenceScore - conflictReasons.length * 35));

  // Never match on product name alone: require either (brand + model + URL) or (SKU/MPN + brand/model) with zero conflicts.
  const hasMultiSignalExactMatch =
    conflictReasons.length === 0 &&
    isSafeCentreComUrl(candidateUrl) &&
    Boolean(candidate.priceAUD && candidate.priceAUD > 0) &&
    ((brandMatched && (skuMatched || modelRatio >= 0.65) && Boolean(candidate.title || urlSlug.length > 10)) ||
      (skuMatched && modelRatio >= 0.4));

  let verdict: MatchVerificationResult['verdict'] = 'ambiguous';
  if (conflictReasons.length > 0) {
    verdict = 'mismatch';
  } else if (hasMultiSignalExactMatch && confidenceScore >= 75) {
    verdict = 'exact_match';
  } else {
    verdict = 'ambiguous';
  }

  return {
    verdict,
    confidenceScore,
    matchedSignals,
    conflictReasons,
    missingDataFlags
  };
}
