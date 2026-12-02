import fs from 'node:fs';
import { readDatabase } from './db.ts';
import { getReadableDataPath, getWritableDataDir, getWritableDataPath } from './storageDir.ts';
import { computeSellingPrice, DEFAULT_PRICING_RULE_CONFIG, type PricingRuleConfig } from './pricingRules.ts';
import { isSafeCentreComUrl, mapSchemaAvailabilityToStockStatus, type CentreComStockStatus } from './centreComMatcher.ts';
import {
  firebaseCentrecomService,
  isNonPlaceholderCentreComImageUrl,
  type FirebaseProduct
} from './firebaseCentrecomService.ts';

export interface CentreComCategorySource {
  category: string;
  label: string;
  group: 'internal' | 'peripheral';
  urls: string[];
}

export const CENTRE_COM_CATEGORY_SOURCES: CentreComCategorySource[] = [
  {
    category: 'cpu',
    label: 'Processors (CPUs)',
    group: 'internal',
    urls: [
      'https://www.centrecom.com.au/amd-processors',
      'https://www.centrecom.com.au/intel-processors'
    ]
  },
  {
    category: 'gpu',
    label: 'Graphics Cards (GPUs)',
    group: 'internal',
    urls: [
      'https://www.centrecom.com.au/nvidia-graphics-cards',
      'https://www.centrecom.com.au/amd-radeon-graphics-cards'
    ]
  },
  {
    category: 'motherboard',
    label: 'Motherboards',
    group: 'internal',
    urls: [
      'https://www.centrecom.com.au/amd-motherboards',
      'https://www.centrecom.com.au/intel-motherboards'
    ]
  },
  {
    category: 'ram',
    label: 'Memory (RAM)',
    group: 'internal',
    urls: ['https://www.centrecom.com.au/desktop-ram-memory']
  },
  {
    category: 'storage',
    label: 'Storage (NVMe, SSD, HDD)',
    group: 'internal',
    urls: [
      'https://www.centrecom.com.au/nvme-ssd',
      'https://www.centrecom.com.au/solid-state-drives-ssd',
      'https://www.centrecom.com.au/internal-hard-drives'
    ]
  },
  {
    category: 'psu',
    label: 'Power Supplies (PSUs)',
    group: 'internal',
    urls: ['https://www.centrecom.com.au/power-supplies']
  },
  {
    category: 'case',
    label: 'PC Cases',
    group: 'internal',
    urls: ['https://www.centrecom.com.au/pc-cases']
  },
  {
    category: 'cooler',
    label: 'CPU Coolers',
    group: 'internal',
    urls: [
      'https://www.centrecom.com.au/cpu-coolers',
      'https://www.centrecom.com.au/liquid-cpu-coolers'
    ]
  },
  {
    category: 'fan',
    label: 'Case Fans',
    group: 'internal',
    urls: ['https://www.centrecom.com.au/case-fans']
  },
  {
    category: 'thermal_paste',
    label: 'Thermal Paste & Cooling Compounds',
    group: 'internal',
    urls: ['https://www.centrecom.com.au/thermal-paste']
  },
  {
    category: 'monitor',
    label: 'Monitors',
    group: 'peripheral',
    urls: ['https://www.centrecom.com.au/monitors']
  },
  {
    category: 'keyboard',
    label: 'Keyboards',
    group: 'peripheral',
    urls: ['https://www.centrecom.com.au/keyboards']
  },
  {
    category: 'mouse',
    label: 'Mice',
    group: 'peripheral',
    urls: ['https://www.centrecom.com.au/mice']
  },
  {
    category: 'headset',
    label: 'Headsets & Audio',
    group: 'peripheral',
    urls: ['https://www.centrecom.com.au/gaming-headsets']
  },
  {
    category: 'networking',
    label: 'Networking & Wi-Fi',
    group: 'peripheral',
    urls: ['https://www.centrecom.com.au/networking']
  },
  {
    category: 'cables_accessories',
    label: 'Cables, Brackets & PC Accessories',
    group: 'internal',
    urls: ['https://www.centrecom.com.au/cables-adapters']
  }
];

export interface ExtractedProductSpecs {
  socket?: string;
  chipset?: string;
  ramType?: string;
  capacity?: string;
  gpuChipset?: string;
  wattage?: number;
  formFactor?: string;
  storageType?: string;
  platform?: 'AMD' | 'Intel' | 'Both';
}

export interface ParsedCentreComCatalogItem {
  productId: string;
  sku: string;
  manufacturer: string;
  model: string;
  category: string;
  productUrl: string;
  priceAUD: number | null;
  imageUrl: string | null;
  isBoxPhoto: boolean;
  stockStatus: CentreComStockStatus;
  description?: string;
  specifications: ExtractedProductSpecs;
  missingSpecs: boolean;
  missingImage: boolean;
  unverifiedPrice: boolean;
}

export interface CategoryProgressEntry {
  discovered: number;
  imported: number;
  updated: number;
  missingImages: number;
  published: number;
  pagesScanned: number;
  status: 'pending' | 'in_progress' | 'completed' | 'paused_waf' | 'error';
}

export interface CrawlErrorEntry {
  category: string;
  pageUrl: string;
  statusCode: number | null;
  message: string;
  timestamp: string;
  retryable: boolean;
}

export interface CentreComExpansionProgress {
  runId: string;
  status: 'idle' | 'running' | 'paused_waf' | 'completed' | 'error';
  startedAt: string | null;
  updatedAt: string;
  discoveredCount: number;
  importedCount: number;
  updatedCount: number;
  skippedExistingCount: number;
  duplicatesDetectedCount: number;
  missingImagesCount: number;
  incompleteSpecsCount: number;
  unverifiedPricesCount: number;
  unavailableCount: number;
  connectedToBuilderCount: number;
  byCategory: Record<string, CategoryProgressEntry>;
  completedCategories: string[];
  remainingCategories: string[];
  lastCategory: string | null;
  lastPageCompleted: number;
  nextPageUrl: string | null;
  lastMessage: string | null;
  errors: CrawlErrorEntry[];
}

const PROGRESS_FILENAME = 'centrecom_import_progress.json';

const KNOWN_MANUFACTURERS = [
  'AMD',
  'Intel',
  'NVIDIA',
  'ASUS',
  'MSI',
  'Gigabyte',
  'ASRock',
  'Sapphire',
  'PowerColor',
  'XFX',
  'ZOTAC',
  'PNY',
  'Galax',
  'Inno3D',
  'Corsair',
  'G.Skill',
  'Kingston',
  'Crucial',
  'TeamGroup',
  'Team Group',
  'Lexar',
  'ADATA',
  'Samsung',
  'Western Digital',
  'WD',
  'Seagate',
  'Toshiba',
  'Sabrent',
  'Noctua',
  'be quiet!',
  'DeepCool',
  'Thermalright',
  'Arctic',
  'Cooler Master',
  'NZXT',
  'Lian Li',
  'Fractal Design',
  'Phanteks',
  'Thermaltake',
  'Antec',
  'Seasonic',
  'SilverStone',
  'Super Flower',
  'FSP',
  'Montech',
  'Hyte',
  'Logitech',
  'Razer',
  'SteelSeries',
  'HyperX',
  'Keychron',
  'LG',
  'Dell',
  'Alienware',
  'AOC',
  'BenQ',
  'ViewSonic',
  'TP-Link',
  'Netgear',
  'Ubiquiti',
  'Thermal Grizzly'
];

const BUILDER_CONNECTED_CATEGORIES = new Set([
  'cpu',
  'motherboard',
  'ram',
  'gpu',
  'storage',
  'cooler',
  'case',
  'psu',
  'fan',
  'fans',
  'thermal_paste',
  'rgb_accessory',
  'accessories',
  'cables_accessories',
  'networking',
  'os'
]);

function decodeEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '));
}

function isBoxOrPackagingUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return /\b(box|packaging|retail-box|carton|bundle-box)\b/i.test(url);
}

function normalizeAbsoluteCentreComUrl(rawHref: string | null | undefined, baseUrl = 'https://www.centrecom.com.au'): string | null {
  if (!rawHref || typeof rawHref !== 'string') return null;
  const trimmed = rawHref.trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('javascript:')) return null;
  try {
    const resolved = new URL(trimmed, baseUrl);
    if (resolved.protocol !== 'https:' && resolved.protocol !== 'http:') return null;
    if (resolved.protocol === 'http:') resolved.protocol = 'https:';
    const host = resolved.hostname.toLowerCase();
    if (host !== 'www.centrecom.com.au' && host !== 'centrecom.com.au') {
      // Allow verified CDN images if from https URL and valid image host, but product URLs must stay Centre Com
      return resolved.toString();
    }
    return resolved.toString();
  } catch {
    return null;
  }
}

function slugifyProductId(category: string, sku: string, title: string): string {
  const base = (sku && sku.length >= 3 ? sku : title)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `cc-${category}-${base || 'item'}`.replace(/[^a-z0-9_-]/g, '-');
}

function inferManufacturerFromTitle(title: string, explicitBrand?: string | null): { manufacturer: string; model: string } {
  const cleanTitle = decodeEntities(title);
  if (explicitBrand && explicitBrand.trim()) {
    const brand = decodeEntities(explicitBrand);
    const modelWithoutBrand = cleanTitle.toLowerCase().startsWith(brand.toLowerCase())
      ? cleanTitle.slice(brand.length).trim()
      : cleanTitle;
    return { manufacturer: brand, model: modelWithoutBrand || cleanTitle };
  }
  const lower = cleanTitle.toLowerCase();
  for (const brand of KNOWN_MANUFACTURERS) {
    const bLower = brand.toLowerCase();
    if (lower.startsWith(bLower + ' ') || lower.includes(' ' + bLower + ' ')) {
      const stripped = lower.startsWith(bLower + ' ')
        ? cleanTitle.slice(brand.length).trim()
        : cleanTitle;
      return { manufacturer: brand === 'WD' ? 'Western Digital' : brand, model: stripped || cleanTitle };
    }
  }
  const firstWord = cleanTitle.split(/\s+/)[0] || 'Centre Com';
  const rest = cleanTitle.split(/\s+/).slice(1).join(' ').trim();
  return { manufacturer: firstWord, model: rest || cleanTitle };
}

export function extractSpecsFromTitleAndMeta(text: string, category: string): ExtractedProductSpecs {
  const specs: ExtractedProductSpecs = {};
  const source = decodeEntities(text || '');
  const upper = source.toUpperCase();

  // Socket
  const socketPatterns: Array<[RegExp, string]> = [
    [/\bAM5\b/i, 'AM5'],
    [/\bAM4\b/i, 'AM4'],
    [/\bsTR5\b|\bTRX50\b|\bSP6\b/i, 'sTR5'],
    [/\bLGA\s*1851\b/i, 'LGA1851'],
    [/\bLGA\s*1700\b/i, 'LGA1700'],
    [/\bLGA\s*1200\b/i, 'LGA1200']
  ];
  for (const [re, value] of socketPatterns) {
    if (re.test(source)) {
      specs.socket = value;
      break;
    }
  }

  // Chipset (Motherboard)
  const chipsetMatch = source.match(
    /\b(X870E|X870|B850|B840|X670E|X670|B650E|B650|A620|X570|B550|A520|Z890|B860|H810|Z790|B760|H770|H610|Z690|B660|TRX50)(?:M|I)?\b/i
  );
  if (chipsetMatch) {
    specs.chipset = chipsetMatch[1].toUpperCase();
    if (!specs.socket) {
      if (/^(X870E|X870|B850|B840|X670E|X670|B650E|B650|A620)$/i.test(specs.chipset)) specs.socket = 'AM5';
      else if (/^(X570|B550|A520)$/i.test(specs.chipset)) specs.socket = 'AM4';
      else if (/^(Z890|B860|H810)$/i.test(specs.chipset)) specs.socket = 'LGA1851';
      else if (/^(Z790|B760|H770|H610|Z690|B660)$/i.test(specs.chipset)) specs.socket = 'LGA1700';
      else if (/^TRX50$/i.test(specs.chipset)) specs.socket = 'sTR5';
    }
  }

  // Platform inference
  if (/\b(AMD|RYZEN|RADEON|THREADRIPPER|AM4|AM5|STR5)\b/i.test(source) && !/\b(INTEL|CORE ULTRA)\b/i.test(source)) {
    specs.platform = 'AMD';
  } else if (/\b(INTEL|CORE ULTRA|CORE I[3579]|LGA1700|LGA1851|LGA1200)\b/i.test(source)) {
    specs.platform = 'Intel';
  } else if (category === 'cpu' || category === 'motherboard') {
    if (specs.socket === 'AM5' || specs.socket === 'AM4' || specs.socket === 'sTR5') specs.platform = 'AMD';
    else if (specs.socket === 'LGA1851' || specs.socket === 'LGA1700' || specs.socket === 'LGA1200') specs.platform = 'Intel';
  } else {
    specs.platform = 'Both';
  }

  // RAM Generation
  if (/\bDDR5\b/i.test(source)) specs.ramType = 'DDR5';
  else if (/\bDDR4\b/i.test(source)) specs.ramType = 'DDR4';
  else if (specs.socket === 'AM5' || specs.socket === 'LGA1851') specs.ramType = 'DDR5';

  // GPU Chipset
  const rtxMatch = source.match(/\b((?:GeForce\s+)?RTX\s*\d{4}(?:\s*(?:Ti|SUPER))*)\b/i);
  const rxMatch = source.match(/\b((?:Radeon\s+)?RX\s*\d{4}(?:\s*(?:XTX|XT|GRE))*)\b/i);
  const arcMatch = source.match(/\b(Intel\s+Arc\s*[AB]\d{3})\b/i);
  if (rtxMatch) {
    specs.gpuChipset = rtxMatch[1].replace(/\s+/g, ' ').replace(/^GeForce\s+/i, '').trim().toUpperCase();
  } else if (rxMatch) {
    specs.gpuChipset = rxMatch[1].replace(/\s+/g, ' ').replace(/^Radeon\s+/i, '').trim().toUpperCase();
  } else if (arcMatch) {
    specs.gpuChipset = arcMatch[1].replace(/\s+/g, ' ').trim();
  }

  // Capacity (RAM / Storage / GPU VRAM)
  const kitCapMatch = source.match(/\b(\d+\s*GB)\s*(?:\(\s*\d+\s*x\s*\d+\s*GB\s*\))?/i);
  const tbMatch = source.match(/\b(\d+(?:\.\d+)?\s*TB)\b/i);
  if (category === 'storage') {
    if (tbMatch) specs.capacity = tbMatch[1].replace(/\s+/g, '').toUpperCase();
    else if (kitCapMatch) specs.capacity = kitCapMatch[1].replace(/\s+/g, '').toUpperCase();
  } else if (category === 'ram' || category === 'gpu') {
    if (kitCapMatch) specs.capacity = kitCapMatch[1].replace(/\s+/g, '').toUpperCase();
  }

  // Storage Type
  if (category === 'storage' || /\b(NVMe|M\.2|Gen\s*[45]|PCIe\s*[45]\.0|SATA)\b/i.test(source)) {
    if (/\bNVMe\b/i.test(source) || /\bM\.2\b/i.test(source)) {
      if (/\b(Gen\s*5|PCIe\s*5\.0)\b/i.test(source)) specs.storageType = 'NVMe M.2 PCIe 5.0';
      else if (/\b(Gen\s*4|PCIe\s*4\.0)\b/i.test(source)) specs.storageType = 'NVMe M.2 PCIe 4.0';
      else specs.storageType = 'NVMe M.2';
    } else if (/\bSATA\b/i.test(source)) {
      specs.storageType = upper.includes('HDD') || upper.includes('3.5') ? '3.5" SATA HDD' : '2.5" SATA SSD';
    }
  }

  // Form Factor (Motherboard / Case / PSU)
  if (/\bE-?ATX\b/i.test(source)) specs.formFactor = 'E-ATX';
  else if (/\bMicro-?ATX\b|\bmATX\b|\bM-ATX\b/i.test(source)) specs.formFactor = 'Micro-ATX';
  else if (/\bMini-?ITX\b|\bITX\b/i.test(source)) specs.formFactor = 'Mini-ITX';
  else if (/\bATX\b/i.test(source)) specs.formFactor = 'ATX';
  else if (/\bSFX-?L?\b/i.test(source)) specs.formFactor = 'SFX';

  // PSU Wattage
  const wattMatch = source.match(/\b(\d{3,4})\s*W\b/i);
  if (wattMatch && (category === 'psu' || category === 'cpu' || category === 'gpu')) {
    const w = Number(wattMatch[1]);
    if (Number.isFinite(w) && w >= 15 && w <= 2500) {
      specs.wattage = w;
    }
  }

  return specs;
}

export function extractCategoryPaginationUrls(html: string, currentUrl: string): string[] {
  const discovered = new Set<string>();
  if (!html) return [];

  // Look for pagination links (?pagenumber=2, next-page, page links on centrecom.com.au)
  const linkMatches = [...html.matchAll(/<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)];
  for (const m of linkMatches) {
    const href = m[1];
    const text = stripTags(m[2]).toLowerCase();
    const fullTag = m[0].toLowerCase();
    const isPagerHref = /[?&](?:pagenumber|page)=\d+/i.test(href);
    const isNextClass = /next-page|pager|pagination/i.test(fullTag) || text === 'next' || text === '›' || /^\d+$/.test(text);
    if (!isPagerHref && !isNextClass) continue;

    const normalized = normalizeAbsoluteCentreComUrl(href, currentUrl);
    if (!normalized) continue;
    try {
      const parsed = new URL(normalized);
      const host = parsed.hostname.toLowerCase();
      if ((host === 'www.centrecom.com.au' || host === 'centrecom.com.au') && normalized !== currentUrl) {
        discovered.add(parsed.toString());
      }
    } catch {
      // ignore invalid URL
    }
  }

  // Also inspect <link rel="next" href="...">
  const relNext = html.match(/<link[^>]+rel=["']next["'][^>]+href=["']([^"']+)["']/i)?.[1];
  if (relNext) {
    const normalized = normalizeAbsoluteCentreComUrl(relNext, currentUrl);
    if (normalized && isSafeCentreComUrl(normalized) && normalized !== currentUrl) {
      discovered.add(normalized);
    }
  }

  return Array.from(discovered);
}

function parseAudPriceString(raw: string | number | null | undefined): number | null {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 ? Number(raw.toFixed(2)) : null;
  }
  if (typeof raw !== 'string') return null;
  const match = raw.replace(/,/g, '').match(/\$?\s*(\d+(?:\.\d{1,2})?)/);
  if (!match) return null;
  const val = Number.parseFloat(match[1]);
  return Number.isFinite(val) && val > 0 ? Number(val.toFixed(2)) : null;
}

function flattenJsonLd(node: any, out: any[] = []): any[] {
  if (!node) return out;
  if (Array.isArray(node)) {
    for (const item of node) flattenJsonLd(item, out);
    return out;
  }
  if (typeof node === 'object') {
    out.push(node);
    if (Array.isArray(node['@graph'])) flattenJsonLd(node['@graph'], out);
    if (Array.isArray(node.itemListElement)) flattenJsonLd(node.itemListElement, out);
    if (node.item && typeof node.item === 'object') flattenJsonLd(node.item, out);
  }
  return out;
}

export function parseCentreComCategoryHtml(
  html: string,
  categoryKey: string,
  sourceUrl: string
): {
  items: ParsedCentreComCatalogItem[];
  paginationUrls: string[];
  isBotChallenge: boolean;
} {
  const lowerHtml = (html || '').toLowerCase();
  const isBotChallenge =
    lowerHtml.includes('just a moment') ||
    lowerHtml.includes('cf-browser-verification') ||
    lowerHtml.includes('attention required! | cloudflare') ||
    lowerHtml.includes('enable javascript and cookies to continue');

  if (isBotChallenge || !html || !html.trim()) {
    return { items: [], paginationUrls: [], isBotChallenge: true };
  }

  const byUrl = new Map<string, ParsedCentreComCatalogItem>();
  const baseUrl = isSafeCentreComUrl(sourceUrl) ? sourceUrl : 'https://www.centrecom.com.au/';

  // 1. Parse JSON-LD Product & ItemList blocks first
  const jsonLdScripts = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)];
  for (const scriptMatch of jsonLdScripts) {
    if (!scriptMatch[1]) continue;
    try {
      const parsed = JSON.parse(scriptMatch[1].trim());
      const objects = flattenJsonLd(parsed);
      for (const obj of objects) {
        const types = Array.isArray(obj['@type']) ? obj['@type'] : [obj['@type']];
        const isProduct = types.some((t: any) => typeof t === 'string' && t.toLowerCase() === 'product');
        if (!isProduct) continue;

        const rawUrl = obj.url || obj['@id'];
        const normalizedUrl = normalizeAbsoluteCentreComUrl(rawUrl, baseUrl);
        if (!normalizedUrl || !isSafeCentreComUrl(normalizedUrl)) continue;

        const title = typeof obj.name === 'string' ? decodeEntities(obj.name) : '';
        if (!title) continue;

        const brandStr =
          typeof obj.brand === 'string'
            ? obj.brand
            : obj.brand && typeof obj.brand.name === 'string'
            ? obj.brand.name
            : typeof obj.manufacturer === 'string'
            ? obj.manufacturer
            : null;
        const { manufacturer, model } = inferManufacturerFromTitle(title, brandStr);
        const sku = String(obj.sku || obj.mpn || '').trim() || slugifyProductId(categoryKey, '', title);

        const offers = Array.isArray(obj.offers) ? obj.offers : obj.offers ? [obj.offers] : [];
        let priceAUD: number | null = null;
        let stockStatus: CentreComStockStatus = 'in_stock';
        for (const offer of offers) {
          if (!offer || typeof offer !== 'object') continue;
          const cur = typeof offer.priceCurrency === 'string' ? offer.priceCurrency.toUpperCase() : 'AUD';
          if (cur !== 'AUD') continue;
          const p = parseAudPriceString(offer.price ?? offer.lowPrice ?? offer.highPrice);
          if (p) {
            priceAUD = p;
            if (typeof offer.availability === 'string') {
              stockStatus = mapSchemaAvailabilityToStockStatus(offer.availability);
            }
            break;
          }
        }

        const rawImg = Array.isArray(obj.image) ? obj.image[0] : typeof obj.image === 'object' ? obj.image?.url : obj.image;
        const absImg = normalizeAbsoluteCentreComUrl(typeof rawImg === 'string' ? rawImg : null, baseUrl);
        const boxPhoto = isBoxOrPackagingUrl(absImg);
        const validImg = absImg && !boxPhoto && isNonPlaceholderCentreComImageUrl(absImg) ? absImg : null;

        const desc = typeof obj.description === 'string' ? decodeEntities(obj.description).slice(0, 400) : undefined;
        const specs = extractSpecsFromTitleAndMeta(`${title} ${desc || ''}`, categoryKey);
        const productId = slugifyProductId(categoryKey, sku, title);

        byUrl.set(normalizedUrl, {
          productId,
          sku,
          manufacturer,
          model,
          category: categoryKey,
          productUrl: normalizedUrl,
          priceAUD,
          imageUrl: validImg,
          isBoxPhoto: boxPhoto,
          stockStatus,
          description: desc || `${manufacturer} ${model}`,
          specifications: specs,
          missingSpecs: Object.keys(specs).length === 0,
          missingImage: !validImg,
          unverifiedPrice: priceAUD === null || priceAUD <= 0
        });
      }
    } catch {
      // Ignore invalid JSON-LD block
    }
  }

  // 2. Parse nopCommerce / Centre Com product cards (.item-box / .product-item)
  const cardBlocks = html.split(/<div[^>]+class=["'][^"']*(?:item-box|product-item)[^"']*["'][^>]*>/i).slice(1);
  for (const block of cardBlocks) {
    const chunk = block.slice(0, 4500);
    const titleMatch =
      chunk.match(/<h[23][^>]*class=["'][^"']*product-title[^"']*["'][^>]*>[\s\S]*?<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i) ||
      chunk.match(/<a[^>]+href=["']([^"']+)["'][^>]+title=["']([^"']+)["']/i);
    if (!titleMatch) continue;

    const productUrl = normalizeAbsoluteCentreComUrl(titleMatch[1], baseUrl);
    if (!productUrl || !isSafeCentreComUrl(productUrl)) continue;

    const title = stripTags(titleMatch[2]);
    if (!title || title.length < 4) continue;

    const priceMatch =
      chunk.match(/class=["'][^"']*(?:actual-price|price)[^"']*["'][^>]*>\s*([^<]+)/i) ||
      chunk.match(/\$\s*\d[\d,]*(?:\.\d{2})?/);
    const priceAUD = parseAudPriceString(priceMatch ? (priceMatch[1] ?? priceMatch[0]) : null);

    const imgMatch = chunk.match(/<img[^>]+(?:data-src|src)=["']([^"']+)["']/i);
    const absImg = normalizeAbsoluteCentreComUrl(imgMatch?.[1] || null, baseUrl);
    const boxPhoto = isBoxOrPackagingUrl(absImg);
    const validImg = absImg && !boxPhoto && isNonPlaceholderCentreComImageUrl(absImg) ? absImg : null;

    const skuMatch = chunk.match(/(?:SKU|data-productid)=["']?([A-Za-z0-9._-]{3,40})["']?/i);
    const sku = skuMatch?.[1] ? skuMatch[1].trim() : slugifyProductId(categoryKey, '', title);

    const availText =
      chunk.match(/class=["'][^"']*(?:stock|availability|out-of-stock)[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
    const stockStatus = mapSchemaAvailabilityToStockStatus(stripTags(availText));

    const { manufacturer, model } = inferManufacturerFromTitle(title);
    const specs = extractSpecsFromTitleAndMeta(title, categoryKey);
    const existingCard = byUrl.get(productUrl);
    if (existingCard) {
      if (!existingCard.priceAUD && priceAUD) {
        existingCard.priceAUD = priceAUD;
        existingCard.unverifiedPrice = false;
      }
      if (!existingCard.imageUrl && validImg) {
        existingCard.imageUrl = validImg;
        existingCard.missingImage = false;
      }
      continue;
    }

    byUrl.set(productUrl, {
      productId: slugifyProductId(categoryKey, sku, title),
      sku,
      manufacturer,
      model,
      category: categoryKey,
      productUrl,
      priceAUD,
      imageUrl: validImg,
      isBoxPhoto: boxPhoto,
      stockStatus,
      description: `${manufacturer} ${model}`,
      specifications: specs,
      missingSpecs: Object.keys(specs).length === 0,
      missingImage: !validImg,
      unverifiedPrice: priceAUD === null || priceAUD <= 0
    });
  }

  return {
    items: Array.from(byUrl.values()),
    paginationUrls: extractCategoryPaginationUrls(html, baseUrl),
    isBotChallenge: false
  };
}

function createEmptyProgress(): CentreComExpansionProgress {
  const byCategory: Record<string, CategoryProgressEntry> = {};
  for (const src of CENTRE_COM_CATEGORY_SOURCES) {
    byCategory[src.category] = {
      discovered: 0,
      imported: 0,
      updated: 0,
      missingImages: 0,
      published: 0,
      pagesScanned: 0,
      status: 'pending'
    };
  }
  return {
    runId: `crawl-${Date.now()}`,
    status: 'idle',
    startedAt: null,
    updatedAt: new Date().toISOString(),
    discoveredCount: 0,
    importedCount: 0,
    updatedCount: 0,
    skippedExistingCount: 0,
    duplicatesDetectedCount: 0,
    missingImagesCount: 0,
    incompleteSpecsCount: 0,
    unverifiedPricesCount: 0,
    unavailableCount: 0,
    connectedToBuilderCount: 0,
    byCategory,
    completedCategories: [],
    remainingCategories: CENTRE_COM_CATEGORY_SOURCES.map((s) => s.category),
    lastCategory: null,
    lastPageCompleted: 0,
    nextPageUrl: null,
    lastMessage: 'Ready to run paginated Centre Com expansion or ingest Centre Com category HTML.',
    errors: []
  };
}

function readProgressFile(): CentreComExpansionProgress {
  try {
    getWritableDataDir();
    const readPath = getReadableDataPath(PROGRESS_FILENAME);
    if (fs.existsSync(readPath)) {
      const parsed = JSON.parse(fs.readFileSync(readPath, 'utf-8'));
      if (parsed && typeof parsed === 'object' && parsed.byCategory) {
        return parsed as CentreComExpansionProgress;
      }
    }
  } catch {
    // Fallback cleanly
  }
  return createEmptyProgress();
}

function writeProgressFile(progress: CentreComExpansionProgress): void {
  try {
    getWritableDataDir();
    const writePath = getWritableDataPath(PROGRESS_FILENAME);
    fs.writeFileSync(writePath, JSON.stringify(progress, null, 2), 'utf-8');
  } catch {
    // Ignore read-only filesystem fallback
  }
}

function computeConnectedToBuilderCount(products: FirebaseProduct[]): number {
  let count = 0;
  for (const p of products) {
    if (!p.published) continue;
    const cat = String(p.category || '').toLowerCase();
    if (BUILDER_CONNECTED_CATEGORIES.has(cat)) count++;
  }
  return count;
}

export async function getCentreComExpansionProgress(): Promise<CentreComExpansionProgress> {
  const progress = readProgressFile();
  const snapshot = await firebaseCentrecomService.getRawSnapshot();
  progress.connectedToBuilderCount = computeConnectedToBuilderCount(snapshot);
  return progress;
}

export async function resetCentreComExpansionProgress(): Promise<CentreComExpansionProgress> {
  const fresh = createEmptyProgress();
  const snapshot = await firebaseCentrecomService.getRawSnapshot();
  fresh.connectedToBuilderCount = computeConnectedToBuilderCount(snapshot);
  writeProgressFile(fresh);
  return fresh;
}

async function applyParsedItemsToCatalogue(
  items: ParsedCentreComCatalogItem[],
  progress: CentreComExpansionProgress,
  pricingRules: PricingRuleConfig,
  batchId: string
): Promise<void> {
  const snapshot = await firebaseCentrecomService.getRawSnapshot();
  const byId = new Map(snapshot.map((p) => [p.productId, p]));
  const bySku = new Map(snapshot.filter((p) => p.sku).map((p) => [String(p.sku).trim().toLowerCase(), p]));
  const byUrl = new Map(snapshot.filter((p) => p.productUrl).map((p) => [p.productUrl.trim().toLowerCase(), p]));
  const byName = new Map(
    snapshot.map((p) => [`${p.manufacturer.trim().toLowerCase()}::${p.model.trim().toLowerCase()}`, p])
  );
  const batchSeenKeys = new Set<string>();
  const now = new Date().toISOString();

  for (const item of items) {
    progress.discoveredCount++;
    const catStats = progress.byCategory[item.category] || {
      discovered: 0,
      imported: 0,
      updated: 0,
      missingImages: 0,
      published: 0,
      pagesScanned: 0,
      status: 'in_progress' as const
    };
    catStats.discovered++;
    progress.byCategory[item.category] = catStats;

    if (item.missingSpecs) progress.incompleteSpecsCount++;
    if (item.stockStatus === 'unavailable') progress.unavailableCount++;

    if (item.unverifiedPrice || !item.priceAUD || item.priceAUD <= 0) {
      progress.unverifiedPricesCount++;
      continue;
    }

    const nameKey = `${item.manufacturer.trim().toLowerCase()}::${item.model.trim().toLowerCase()}`;
    const urlKey = item.productUrl.trim().toLowerCase();
    const skuKey = item.sku.trim().toLowerCase();

    if (batchSeenKeys.has(urlKey) || batchSeenKeys.has(nameKey)) {
      progress.duplicatesDetectedCount++;
      continue;
    }
    batchSeenKeys.add(urlKey);
    batchSeenKeys.add(nameKey);

    const existing =
      byId.get(item.productId) || bySku.get(skuKey) || byUrl.get(urlKey) || byName.get(nameKey);

    if (item.missingImage || !item.imageUrl || item.isBoxPhoto) {
      progress.missingImagesCount++;
      catStats.missingImages++;
    }

    const canPublish = Boolean(
      !item.missingImage &&
        item.imageUrl &&
        !item.isBoxPhoto &&
        item.stockStatus !== 'unavailable'
    );

    const sellingComputed = computeSellingPrice(item.priceAUD, pricingRules, {
      priceLocked: existing?.priceLocked,
      productOverridePriceAUD: existing?.productOverridePriceAUD,
      currentSellingPriceAUD: existing?.priceAUD
    });

    if (existing) {
      const priceChanged = existing.supplierCostAUD !== item.priceAUD;
      if (!priceChanged && existing.stockStatus === item.stockStatus && existing.imageUrl) {
        progress.skippedExistingCount++;
      }
      const saved = await firebaseCentrecomService.saveProduct({
        ...existing,
        sku: item.sku || existing.sku || existing.productId,
        priceAUD: sellingComputed.sellingPriceAUD,
        sellingPriceAUD: sellingComputed.sellingPriceAUD,
        supplierCostAUD: item.priceAUD,
        lastKnownPriceAUD: sellingComputed.sellingPriceAUD,
        productUrl: item.productUrl || existing.productUrl,
        imageUrl: item.imageUrl || existing.imageUrl,
        published: existing.published || canPublish,
        imageReviewStatus: existing.published || canPublish ? 'verified' : existing.imageReviewStatus,
        imageSource: existing.published || canPublish ? 'centrecom' : existing.imageSource,
        specifications: { ...(existing.specifications || {}), ...(item.specifications || {}) },
        socket: item.specifications.socket || existing.socket,
        ramType: item.specifications.ramType || existing.ramType,
        formFactor: item.specifications.formFactor || existing.formFactor,
        platform: item.specifications.platform || existing.platform,
        wattage: item.specifications.wattage ?? existing.wattage,
        stockStatus: item.stockStatus,
        lastCheckedAt: now,
        lastSuccessfulCheckAt: now,
        updatedAt: now
      });
      byId.set(saved.productId, saved);
      progress.updatedCount++;
      catStats.updated++;
      if (saved.published) catStats.published++;
    } else {
      const saved = await firebaseCentrecomService.saveProduct({
        productId: item.productId,
        sku: item.sku,
        manufacturer: item.manufacturer,
        model: item.model,
        category: item.category,
        retailer: 'Centre Com',
        productUrl: item.productUrl,
        priceAUD: sellingComputed.sellingPriceAUD,
        sellingPriceAUD: sellingComputed.sellingPriceAUD,
        supplierCostAUD: item.priceAUD,
        currency: 'AUD',
        gstIncluded: pricingRules.gstIncluded,
        imageUrl: item.imageUrl,
        published: canPublish,
        imageReviewStatus: item.isBoxPhoto
          ? 'rejected_box_photo'
          : canPublish
          ? 'verified'
          : 'awaiting_verified_photo',
        imageSource: canPublish ? 'centrecom' : 'unverified',
        isBoxPhoto: item.isBoxPhoto,
        centreComUrlVerified: true,
        specifications: item.specifications,
        description: item.description,
        platform: item.specifications.platform,
        socket: item.specifications.socket,
        ramType: item.specifications.ramType,
        formFactor: item.specifications.formFactor,
        wattage: item.specifications.wattage,
        importBatchId: batchId,
        status: item.stockStatus === 'unavailable' ? 'unavailable' : canPublish ? 'active' : 'needs_review',
        lastCheckedAt: now,
        lastSuccessfulCheckAt: canPublish ? now : null,
        priceSource: 'Centre Com',
        lastKnownPriceAUD: sellingComputed.sellingPriceAUD,
        refreshAttempts: 0,
        nextRefreshAt: null,
        createdAt: now,
        updatedAt: now,
        lastErrorCode: canPublish ? null : item.isBoxPhoto ? 'REJECTED_BOX_OR_PACKAGING_PHOTO' : 'AWAITING_VERIFIED_NON_BOX_PHOTO',
        stockStatus: item.stockStatus
      });
      byId.set(saved.productId, saved);
      progress.importedCount++;
      catStats.imported++;
      if (saved.published) catStats.published++;
    }
  }
}

export async function runCentreComExpansionCrawl(options: {
  categories?: string[];
  resume?: boolean;
  maxPagesPerCategory?: number;
  htmlPayloads?: Array<{ category: string; sourceUrl?: string; html: string }>;
  retryFailed?: boolean;
  adminEmail?: string;
}): Promise<CentreComExpansionProgress> {
  const maxPages = Math.max(1, Math.min(25, Number(options.maxPagesPerCategory || 5)));
  const db = readDatabase();
  const pricingRules = db.pricingConfig?.rules || DEFAULT_PRICING_RULE_CONFIG;
  const batchId = `crawl-${Date.now()}`;

  const progress: CentreComExpansionProgress = options.resume ? readProgressFile() : createEmptyProgress();
  if (!progress.startedAt) progress.startedAt = new Date().toISOString();
  progress.status = 'running';
  progress.updatedAt = new Date().toISOString();

  // Mode 1: Direct HTML payload ingestion (for Browser-Supplied Centre Com category pages when WAF blocks headless server fetch)
  if (Array.isArray(options.htmlPayloads) && options.htmlPayloads.length > 0) {
    for (const payload of options.htmlPayloads) {
      const cat = String(payload.category || 'cables_accessories').trim().toLowerCase();
      const sourceMeta = CENTRE_COM_CATEGORY_SOURCES.find((s) => s.category === cat);
      const sourceUrl = payload.sourceUrl || sourceMeta?.urls[0] || 'https://www.centrecom.com.au/';
      const parsed = parseCentreComCategoryHtml(payload.html || '', cat, sourceUrl);
      if (parsed.isBotChallenge) {
        progress.errors.unshift({
          category: cat,
          pageUrl: sourceUrl,
          statusCode: 403,
          message: 'Supplied HTML contained a Cloudflare challenge instead of a rendered Centre Com product listing.',
          timestamp: new Date().toISOString(),
          retryable: true
        });
        continue;
      }

      if (!progress.byCategory[cat]) {
        progress.byCategory[cat] = {
          discovered: 0,
          imported: 0,
          updated: 0,
          missingImages: 0,
          published: 0,
          pagesScanned: 0,
          status: 'in_progress'
        };
      }
      progress.byCategory[cat].pagesScanned++;
      await applyParsedItemsToCatalogue(parsed.items, progress, pricingRules, batchId);
      progress.byCategory[cat].status = parsed.items.length > 0 ? 'completed' : progress.byCategory[cat].status;
      if (parsed.items.length > 0 && !progress.completedCategories.includes(cat)) {
        progress.completedCategories.push(cat);
      }
      progress.remainingCategories = progress.remainingCategories.filter(
        (c) => !progress.completedCategories.includes(c)
      );
      progress.lastCategory = cat;
      progress.lastPageCompleted++;
    }

    const snapshot = await firebaseCentrecomService.getRawSnapshot();
    progress.connectedToBuilderCount = computeConnectedToBuilderCount(snapshot);
    progress.status = progress.errors.length > 0 && progress.importedCount === 0 ? 'paused_waf' : 'completed';
    progress.updatedAt = new Date().toISOString();
    progress.lastMessage = `Processed ${options.htmlPayloads.length} Centre Com HTML page(s): ${progress.importedCount} imported, ${progress.updatedCount} updated, ${progress.missingImagesCount} awaiting verified photos.`;
    writeProgressFile(progress);
    return progress;
  }

  // Mode 2: Live HTTP paginated crawl (with graceful 403/429 Cloudflare WAF pause & resume checkpoint)
  const retryableErrors = options.retryFailed ? progress.errors.filter((e) => e.retryable) : [];
  if (options.retryFailed) {
    progress.errors = [];
  }

  const targetCategories =
    Array.isArray(options.categories) && options.categories.length > 0
      ? options.categories
      : options.resume && progress.remainingCategories.length > 0
      ? progress.remainingCategories
      : CENTRE_COM_CATEGORY_SOURCES.map((s) => s.category);

  let wafPaused = false;

  for (const catKey of targetCategories) {
    const source = CENTRE_COM_CATEGORY_SOURCES.find((s) => s.category === catKey);
    if (!source) continue;

    if (!progress.byCategory[catKey]) {
      progress.byCategory[catKey] = {
        discovered: 0,
        imported: 0,
        updated: 0,
        missingImages: 0,
        published: 0,
        pagesScanned: 0,
        status: 'in_progress'
      };
    }
    progress.byCategory[catKey].status = 'in_progress';
    progress.lastCategory = catKey;

    const retryUrlsForCat = retryableErrors.filter((e) => e.category === catKey).map((e) => e.pageUrl);
    const seedUrls =
      progress.nextPageUrl && options.resume && progress.lastCategory === catKey
        ? [progress.nextPageUrl, ...source.urls]
        : retryUrlsForCat.length > 0
        ? retryUrlsForCat
        : source.urls;

    const queue = Array.from(new Set(seedUrls));
    const visited = new Set<string>();
    let pagesScannedForCat = 0;

    while (queue.length > 0 && pagesScannedForCat < maxPages) {
      const pageUrl = queue.shift()!;
      if (visited.has(pageUrl)) continue;
      visited.add(pageUrl);

      try {
        const res = await fetch(pageUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-AU,en;q=0.9'
          },
          signal: AbortSignal.timeout(10000)
        });

        if (res.status === 403 || res.status === 429) {
          progress.byCategory[catKey].status = 'paused_waf';
          progress.status = 'paused_waf';
          progress.nextPageUrl = pageUrl;
          progress.errors.unshift({
            category: catKey,
            pageUrl,
            statusCode: res.status,
            message: `Centre Com returned HTTP ${res.status} (Cloudflare WAF bot protection from cloud IP). Checkpoint saved — paste rendered Centre Com category HTML or CSV/JSON to continue without fabricating data.`,
            timestamp: new Date().toISOString(),
            retryable: true
          });
          wafPaused = true;
          break;
        }

        if (!res.ok) {
          progress.errors.unshift({
            category: catKey,
            pageUrl,
            statusCode: res.status,
            message: `HTTP ${res.status} fetching Centre Com category page`,
            timestamp: new Date().toISOString(),
            retryable: true
          });
          continue;
        }

        const html = await res.text();
        const parsed = parseCentreComCategoryHtml(html, catKey, pageUrl);
        if (parsed.isBotChallenge) {
          progress.byCategory[catKey].status = 'paused_waf';
          progress.status = 'paused_waf';
          progress.nextPageUrl = pageUrl;
          progress.errors.unshift({
            category: catKey,
            pageUrl,
            statusCode: 403,
            message:
              'Centre Com returned a Cloudflare browser verification challenge. Checkpoint saved — use Centre Com Category HTML Paste/Upload fallback.',
            timestamp: new Date().toISOString(),
            retryable: true
          });
          wafPaused = true;
          break;
        }

        pagesScannedForCat++;
        progress.byCategory[catKey].pagesScanned++;
        progress.lastPageCompleted++;

        await applyParsedItemsToCatalogue(parsed.items, progress, pricingRules, batchId);

        for (const nextUrl of parsed.paginationUrls) {
          if (!visited.has(nextUrl) && !queue.includes(nextUrl)) {
            queue.push(nextUrl);
          }
        }
      } catch (err: any) {
        progress.errors.unshift({
          category: catKey,
          pageUrl,
          statusCode: null,
          message: err?.message || 'Network timeout fetching Centre Com category page',
          timestamp: new Date().toISOString(),
          retryable: true
        });
      }
    }

    if (wafPaused) break;

    progress.byCategory[catKey].status = 'completed';
    if (!progress.completedCategories.includes(catKey)) {
      progress.completedCategories.push(catKey);
    }
    progress.remainingCategories = progress.remainingCategories.filter((c) => c !== catKey);
    progress.nextPageUrl = null;
  }

  const snapshot = await firebaseCentrecomService.getRawSnapshot();
  progress.connectedToBuilderCount = computeConnectedToBuilderCount(snapshot);
  progress.updatedAt = new Date().toISOString();

  if (wafPaused) {
    progress.status = 'paused_waf';
    progress.lastMessage = `Paused cleanly at ${progress.lastCategory}: Centre Com WAF (HTTP 403/429) blocked cloud server fetch. ${progress.remainingCategories.length} categories checkpointed.`;
  } else {
    progress.status = 'completed';
    progress.lastMessage = `Completed crawl: ${progress.discoveredCount} discovered, ${progress.importedCount} imported, ${progress.updatedCount} updated.`;
  }

  writeProgressFile(progress);
  return progress;
}
