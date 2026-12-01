import { GoogleGenAI, Type } from '@google/genai';
import { appendSecurityLog, readDatabase } from './db.ts';
import {
  assertSafeCentreComUrl,
  extractCentreComPageData,
  isSafeCentreComUrl,
  mapSchemaAvailabilityToStockStatus,
  verifyCentreComMatch,
  type CentreComStockStatus,
  type ExtractedCentreComPageData,
  type MatchVerificationResult
} from './centreComMatcher.ts';
import { firebaseCentrecomService, type FirebaseProduct } from './firebaseCentrecomService.ts';
import {
  createServerGeminiClient,
  getGeminiAutomationConfig,
  sanitizeModelId,
  updateGeminiAutomationConfig
} from './geminiSettingsService.ts';
import {
  DEFAULT_PRICING_RULE_CONFIG,
  buildPriceHistoryRecord,
  computeSellingPrice,
  evaluateSuspiciousPriceChange
} from './pricingRules.ts';

export interface GeminiPriceCheckRequest {
  productIds?: string[];
  category?: string;
  scope?: 'all' | 'stale' | 'published' | 'selected';
  limit?: number;
  adminEmail?: string;
  forceAutoApply?: boolean;
}

export interface GeminiProductCheckItemResult {
  productId: string;
  manufacturer: string;
  model: string;
  sku: string;
  productUrl: string;
  category: string;
  outcome:
    | 'updated'
    | 'unchanged'
    | 'flagged_for_review'
    | 'skipped_paused'
    | 'unavailable'
    | 'failed'
    | 'mismatch_blocked';
  verificationSource: 'centrecom_html' | 'gemini_grounded_centrecom' | 'none';
  matchVerdict: MatchVerificationResult['verdict'] | 'skipped';
  confidenceScore: number;
  matchedSignals: string[];
  conflictReasons: string[];
  missingDataFlags: string[];
  previousSupplierCostAUD: number | null;
  verifiedCentreComPriceAUD: number | null;
  previousSellingPriceAUD: number | null;
  newSellingPriceAUD: number | null;
  appliedRule: string;
  stockStatus: CentreComStockStatus;
  suspiciousWarning: string | null;
  geminiAnalysisNote: string | null;
  lastCheckedAt: string;
  lastSuccessfulCheckAt: string | null;
  message: string;
}

export interface GeminiPriceCheckRunSummary {
  runId: string;
  startedAt: string;
  completedAt: string;
  modelUsed: string;
  geminiConfigured: boolean;
  totalInspected: number;
  updatedCount: number;
  unchangedCount: number;
  flaggedForReviewCount: number;
  mismatchBlockedCount: number;
  unavailableCount: number;
  skippedPausedCount: number;
  failedCount: number;
  summaryText: string;
  items: GeminiProductCheckItemResult[];
}

export interface PriceUpdaterDependencies {
  fetchHtml?: (url: string) => Promise<{ ok: boolean; status: number; statusText: string; html: string }>;
  geminiClient?: GoogleGenAI | null;
  modelOverride?: string;
}

async function defaultFetchCentreComHtml(
  url: string
): Promise<{ ok: boolean; status: number; statusText: string; html: string }> {
  const safeUrl = assertSafeCentreComUrl(url).toString();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 9000);
  try {
    const resp = await fetch(safeUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'en-AU,en;q=0.9'
      },
      signal: controller.signal
    });
    const html = await resp.text().catch(() => '');
    return {
      ok: resp.ok,
      status: resp.status,
      statusText: resp.statusText,
      html
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseJsonFromGeminiText(rawText: string): any | null {
  if (!rawText || typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() || trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function analyzeExtractedMatchWithGemini(
  client: GoogleGenAI,
  model: string,
  product: FirebaseProduct,
  extracted: ExtractedCentreComPageData,
  prevSupplierCost: number | null
): Promise<{
  matchVerdict: 'exact_match' | 'ambiguous' | 'mismatch';
  suspiciousPriceChange: boolean;
  suspiciousReason: string | null;
  missingOrInconsistentData: string[];
  summaryNote: string | null;
} | null> {
  try {
    const resp = await client.models.generateContent({
      model,
      contents: `Verify whether the extracted Centre Com Australia listing matches QTR's catalogue product and check for suspicious price jumps or missing/inconsistent product data.

QTR PRODUCT:
${JSON.stringify({
  productId: product.productId,
  sku: product.sku || '',
  manufacturer: product.manufacturer,
  model: product.model,
  category: product.category,
  socket: product.socket || product.specifications?.socket || '',
  ramType: product.ramType || product.specifications?.ramType || '',
  formFactor: product.formFactor || product.specifications?.formFactor || '',
  wattage: product.wattage || product.specifications?.wattage || '',
  previousSupplierCostAUD: prevSupplierCost,
  currentSellingPriceAUD: product.priceAUD,
  productUrl: product.productUrl
})}

EXTRACTED CENTRE COM DATA:
${JSON.stringify(extracted)}

RULES:
- Never approve a match by name similarity alone; verify manufacturer, model code/SKU, capacity, DDR gen, GPU tier (e.g. Ti/XT/SUPER), socket, and wattage.
- Flag suspiciousPriceChange if price looks like an accessory/bundle/misread or extreme unexplained change.`,
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            matchVerdict: { type: Type.STRING, enum: ['exact_match', 'ambiguous', 'mismatch'] },
            suspiciousPriceChange: { type: Type.BOOLEAN },
            suspiciousReason: { type: Type.STRING },
            missingOrInconsistentData: { type: Type.ARRAY, items: { type: Type.STRING } },
            summaryNote: { type: Type.STRING }
          }
        }
      }
    });

    const parsed = parseJsonFromGeminiText(resp.text || '');
    if (!parsed || typeof parsed !== 'object') return null;
    const verdict =
      parsed.matchVerdict === 'exact_match' || parsed.matchVerdict === 'mismatch'
        ? parsed.matchVerdict
        : 'ambiguous';
    return {
      matchVerdict: verdict,
      suspiciousPriceChange: Boolean(parsed.suspiciousPriceChange),
      suspiciousReason: typeof parsed.suspiciousReason === 'string' && parsed.suspiciousReason.trim() ? parsed.suspiciousReason.trim() : null,
      missingOrInconsistentData: Array.isArray(parsed.missingOrInconsistentData)
        ? parsed.missingOrInconsistentData.map((x: any) => String(x)).filter(Boolean)
        : [],
      summaryNote: typeof parsed.summaryNote === 'string' && parsed.summaryNote.trim() ? parsed.summaryNote.trim() : null
    };
  } catch {
    return null;
  }
}

async function lookupCentreComViaGeminiGrounding(
  client: GoogleGenAI,
  model: string,
  product: FirebaseProduct,
  prevSupplierCost: number | null
): Promise<{
  candidate: ExtractedCentreComPageData | null;
  groundingUrls: string[];
  suspiciousReason: string | null;
  missingOrInconsistentData: string[];
  summaryNote: string | null;
}> {
  // Per gemini-api tools_and_grounding.md: do NOT combine googleSearch/urlContext with responseMimeType/responseSchema.
  try {
    const prompt = `Search official Centre Com Australia (site:centrecom.com.au) and inspect the exact product URL if reachable:
Product URL: ${product.productUrl}
Manufacturer: ${product.manufacturer}
Model: ${product.model}
SKU / Part Code: ${product.sku || 'unknown'}
Category: ${product.category}
Previous Centre Com AUD price: ${prevSupplierCost ?? 'unknown'}

STRICT RULES:
1. ONLY use verified data observed directly from centrecom.com.au search/URL results.
2. NEVER guess, estimate, or invent a price or URL. If you cannot verify an exact AUD price on centrecom.com.au for this exact manufacturer + model + spec variant, set verifiedPriceAUD to null.
3. Verify capacity, DDR generation, socket, wattage, and GPU tier variant (e.g. Ti/XT/SUPER) match exactly.
4. Reply ONLY with a single raw JSON object (no prose before or after):
{
  "verifiedUrl": "https://www.centrecom.com.au/..." | null,
  "verifiedTitle": string | null,
  "manufacturer": string | null,
  "sku": string | null,
  "mpn": string | null,
  "verifiedPriceAUD": number | null,
  "currency": "AUD",
  "availability": "in_stock" | "low_stock" | "special_order" | "unavailable" | "unknown",
  "specSummary": string | null,
  "suspiciousPriceChange": boolean,
  "suspiciousReason": string | null,
  "missingOrInconsistentData": string[],
  "summaryNote": string | null
}`;

    const resp = await client.models.generateContent({
      model,
      contents: prompt,
      config: {
        tools: [{ googleSearch: {} }, { urlContext: {} }]
      }
    });

    const groundingChunks: any[] = (resp as any)?.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
    const groundingUrls = groundingChunks
      .map((c) => c?.web?.uri || c?.retrievedContext?.uri || '')
      .filter((u): u is string => typeof u === 'string' && u.length > 0);

    const centreComGroundedUrls = groundingUrls.filter((u) => isSafeCentreComUrl(u));
    const parsed = parseJsonFromGeminiText(resp.text || '');

    if (!parsed || typeof parsed !== 'object') {
      return {
        candidate: null,
        groundingUrls,
        suspiciousReason: null,
        missingOrInconsistentData: [],
        summaryNote: 'Gemini grounded response could not be parsed cleanly as JSON.'
      };
    }

    const chosenUrl =
      (typeof parsed.verifiedUrl === 'string' && isSafeCentreComUrl(parsed.verifiedUrl) && parsed.verifiedUrl) ||
      centreComGroundedUrls[0] ||
      (isSafeCentreComUrl(product.productUrl) ? product.productUrl : null);

    // Strict anti-hallucination check: must have at least one Centre Com grounding source confirming the lookup
    if (centreComGroundedUrls.length === 0) {
      return {
        candidate: null,
        groundingUrls,
        suspiciousReason: null,
        missingOrInconsistentData: Array.isArray(parsed.missingOrInconsistentData)
          ? parsed.missingOrInconsistentData.map((x: any) => String(x)).filter(Boolean)
          : [],
        summaryNote: 'Rejected ungrounded price: no verified centrecom.com.au grounding citation returned.'
      };
    }

    const numericPrice =
      typeof parsed.verifiedPriceAUD === 'number' && Number.isFinite(parsed.verifiedPriceAUD) && parsed.verifiedPriceAUD > 0
        ? Number(parsed.verifiedPriceAUD.toFixed(2))
        : null;

    if (!chosenUrl) {
      return {
        candidate: null,
        groundingUrls,
        suspiciousReason: null,
        missingOrInconsistentData: [],
        summaryNote: 'No verified Centre Com URL found.'
      };
    }

    const stockStatus = mapSchemaAvailabilityToStockStatus(parsed.availability);

    return {
      candidate: {
        productUrl: chosenUrl,
        title: typeof parsed.verifiedTitle === 'string' ? parsed.verifiedTitle : null,
        manufacturer: typeof parsed.manufacturer === 'string' ? parsed.manufacturer : null,
        sku: typeof parsed.sku === 'string' ? parsed.sku : null,
        mpn: typeof parsed.mpn === 'string' ? parsed.mpn : null,
        priceAUD: numericPrice,
        currency: typeof parsed.currency === 'string' ? parsed.currency.toUpperCase() : 'AUD',
        stockStatus,
        rawAvailabilityText: typeof parsed.availability === 'string' ? parsed.availability : null,
        specSummaryText: typeof parsed.specSummary === 'string' ? parsed.specSummary : null,
        extractionMethod: 'gemini_grounded'
      },
      groundingUrls,
      suspiciousReason:
        parsed.suspiciousPriceChange && typeof parsed.suspiciousReason === 'string' && parsed.suspiciousReason.trim()
          ? parsed.suspiciousReason.trim()
          : null,
      missingOrInconsistentData: Array.isArray(parsed.missingOrInconsistentData)
        ? parsed.missingOrInconsistentData.map((x: any) => String(x)).filter(Boolean)
        : [],
      summaryNote: typeof parsed.summaryNote === 'string' && parsed.summaryNote.trim() ? parsed.summaryNote.trim() : null
    };
  } catch (err: any) {
    return {
      candidate: null,
      groundingUrls: [],
      suspiciousReason: null,
      missingOrInconsistentData: [],
      summaryNote: `Gemini grounded Centre Com check failed: ${err?.message || 'Unknown error'}`
    };
  }
}

export async function runGeminiAssistedCentreComCheck(
  request: GeminiPriceCheckRequest = {},
  deps: PriceUpdaterDependencies = {}
): Promise<GeminiPriceCheckRunSummary> {
  const startedAt = new Date().toISOString();
  const runId = `gem-run-${Date.now()}`;
  const adminEmail = request.adminEmail || 'Workshop Admin';

  const cfg = getGeminiAutomationConfig();
  const modelUsed = sanitizeModelId(deps.modelOverride || cfg.selectedModel);
  const geminiClient = deps.geminiClient !== undefined ? deps.geminiClient : createServerGeminiClient();
  const geminiConfigured = Boolean(geminiClient);
  const fetchHtml = deps.fetchHtml || defaultFetchCentreComHtml;

  const db = readDatabase();
  const rules = db.pricingConfig?.rules || { ...DEFAULT_PRICING_RULE_CONFIG };

  let targets = await firebaseCentrecomService.getAllProducts(
    request.category && request.category !== 'all' ? { category: request.category } : undefined
  );

  if (Array.isArray(request.productIds) && request.productIds.length > 0) {
    const idSet = new Set(request.productIds);
    targets = targets.filter((p) => idSet.has(p.productId));
  } else if (request.scope === 'published') {
    targets = targets.filter((p) => p.published);
  } else if (request.scope === 'stale') {
    const staleCutoff = Date.now() - 48 * 3600 * 1000;
    targets = targets.filter(
      (p) =>
        p.status === 'stale' ||
        p.status === 'price_check_failed' ||
        p.status === 'needs_review' ||
        !p.lastSuccessfulCheckAt ||
        new Date(p.lastSuccessfulCheckAt).getTime() < staleCutoff
    );
  }

  const maxBatch = Math.max(1, Math.min(50, Number(request.limit) || 15));
  targets = targets.slice(0, maxBatch);

  const items: GeminiProductCheckItemResult[] = [];
  let updatedCount = 0;
  let unchangedCount = 0;
  let flaggedForReviewCount = 0;
  let mismatchBlockedCount = 0;
  let unavailableCount = 0;
  let skippedPausedCount = 0;
  let failedCount = 0;

  for (const existing of targets) {
    const checkNow = new Date().toISOString();
    const prevSupplierCost = existing.supplierCostAUD ?? existing.priceAUD ?? null;
    const prevSellingPrice = existing.sellingPriceAUD ?? existing.priceAUD ?? null;

    if (existing.monitoringPaused) {
      skippedPausedCount++;
      items.push({
        productId: existing.productId,
        manufacturer: existing.manufacturer,
        model: existing.model,
        sku: existing.sku || existing.productId,
        productUrl: existing.productUrl,
        category: existing.category,
        outcome: 'skipped_paused',
        verificationSource: 'none',
        matchVerdict: 'skipped',
        confidenceScore: 100,
        matchedSignals: [],
        conflictReasons: [],
        missingDataFlags: [],
        previousSupplierCostAUD: prevSupplierCost,
        verifiedCentreComPriceAUD: null,
        previousSellingPriceAUD: prevSellingPrice,
        newSellingPriceAUD: prevSellingPrice,
        appliedRule: existing.priceLocked ? 'locked_price' : 'monitoring_paused',
        stockStatus: existing.stockStatus || 'in_stock',
        suspiciousWarning: null,
        geminiAnalysisNote: null,
        lastCheckedAt: existing.lastCheckedAt || checkNow,
        lastSuccessfulCheckAt: existing.lastSuccessfulCheckAt || null,
        message: 'Monitoring is paused for this product; price untouched.'
      });
      continue;
    }

    if (!isSafeCentreComUrl(existing.productUrl)) {
      failedCount++;
      const updated = await firebaseCentrecomService.saveProduct({
        ...existing,
        status: 'needs_review',
        lastCheckedAt: checkNow,
        lastErrorCode: 'MISSING_VERIFIED_CENTRECOM_URL'
      });
      items.push({
        productId: updated.productId,
        manufacturer: updated.manufacturer,
        model: updated.model,
        sku: updated.sku || updated.productId,
        productUrl: updated.productUrl,
        category: updated.category,
        outcome: 'failed',
        verificationSource: 'none',
        matchVerdict: 'mismatch',
        confidenceScore: 0,
        matchedSignals: [],
        conflictReasons: ['Missing or invalid direct https://www.centrecom.com.au product URL.'],
        missingDataFlags: ['Missing Centre Com product URL'],
        previousSupplierCostAUD: prevSupplierCost,
        verifiedCentreComPriceAUD: null,
        previousSellingPriceAUD: prevSellingPrice,
        newSellingPriceAUD: prevSellingPrice,
        appliedRule: 'unchanged',
        stockStatus: updated.stockStatus || 'in_stock',
        suspiciousWarning: null,
        geminiAnalysisNote: null,
        lastCheckedAt: checkNow,
        lastSuccessfulCheckAt: updated.lastSuccessfulCheckAt || null,
        message: 'Skipped: valid direct Centre Com product URL is required.'
      });
      continue;
    }

    // Stage 1: Direct Centre Com HTML / JSON-LD extraction
    let verificationSource: GeminiProductCheckItemResult['verificationSource'] = 'none';
    let candidateData: ExtractedCentreComPageData | null = null;
    let stage1Error: string | null = null;
    let geminiSuspiciousNote: string | null = null;
    let geminiNote: string | null = null;
    let geminiMissingFlags: string[] = [];
    let geminiVerdictOverride: 'exact_match' | 'ambiguous' | 'mismatch' | null = null;

    try {
      const httpRes = await fetchHtml(existing.productUrl);
      if (httpRes.ok && httpRes.html && httpRes.html.length > 200) {
        const parsed = extractCentreComPageData(httpRes.html, existing.productUrl);
        if (parsed.priceAUD && parsed.priceAUD > 0) {
          candidateData = parsed;
          verificationSource = 'centrecom_html';
        } else if (parsed.stockStatus === 'unavailable' && parsed.title) {
          candidateData = parsed;
          verificationSource = 'centrecom_html';
        } else {
          stage1Error = 'Centre Com page loaded but price element could not be unambiguously extracted.';
        }
      } else {
        stage1Error = `HTTP ${httpRes.status} from Centre Com (${httpRes.statusText || 'blocked'})`;
      }
    } catch (err: any) {
      stage1Error = err?.message || 'Network error fetching Centre Com listing';
    }

    // If Stage 1 extracted facts AND Gemini is configured, have Gemini verify match & data quality
    if (candidateData && geminiClient) {
      const aiCheck = await analyzeExtractedMatchWithGemini(
        geminiClient,
        modelUsed,
        existing,
        candidateData,
        prevSupplierCost
      );
      if (aiCheck) {
        geminiVerdictOverride = aiCheck.matchVerdict;
        geminiNote = aiCheck.summaryNote;
        geminiMissingFlags = aiCheck.missingOrInconsistentData;
        if (aiCheck.suspiciousPriceChange) {
          geminiSuspiciousNote = aiCheck.suspiciousReason || 'Gemini flagged a suspicious price anomaly.';
        }
      }
    }

    // Stage 2: If Stage 1 failed/blocked (e.g. HTTP 403 WAF) AND Gemini is configured, use grounded search + URL context
    if (!candidateData && geminiClient) {
      const grounded = await lookupCentreComViaGeminiGrounding(
        geminiClient,
        modelUsed,
        existing,
        prevSupplierCost
      );
      geminiNote = grounded.summaryNote;
      geminiMissingFlags = grounded.missingOrInconsistentData;
      geminiSuspiciousNote = grounded.suspiciousReason;
      if (grounded.candidate) {
        candidateData = grounded.candidate;
        verificationSource = 'gemini_grounded_centrecom';
      } else if (grounded.summaryNote) {
        stage1Error = `${stage1Error || 'Direct fetch unavailable'} · ${grounded.summaryNote}`;
      }
    }

    if (!candidateData) {
      failedCount++;
      const attempts = (existing.refreshAttempts || 0) + 1;
      const savedFailed = await firebaseCentrecomService.saveProduct({
        ...existing,
        refreshAttempts: attempts,
        lastCheckedAt: checkNow,
        status: attempts >= 3 ? 'needs_review' : 'price_check_failed',
        lastErrorCode: stage1Error || 'CENTRECOM_VERIFICATION_FAILED'
      });

      await firebaseCentrecomService.recordPriceHistory(
        buildPriceHistoryRecord({
          productId: existing.productId,
          productName: `${existing.manufacturer} ${existing.model}`,
          sku: existing.sku,
          productUrl: existing.productUrl,
          previousSupplierCost: prevSupplierCost,
          newSupplierCost: prevSupplierCost ?? 0,
          previousSellingPrice: prevSellingPrice,
          newSellingPrice: prevSellingPrice ?? 0,
          gstIncluded: rules.gstIncluded,
          verificationMethod: 'automated_check',
          approvalMode: 'rejected',
          succeeded: false,
          errorOrReviewReason: stage1Error || 'Could not verify live Centre Com price.',
          timestamp: checkNow
        })
      );

      items.push({
        productId: savedFailed.productId,
        manufacturer: savedFailed.manufacturer,
        model: savedFailed.model,
        sku: savedFailed.sku || savedFailed.productId,
        productUrl: savedFailed.productUrl,
        category: savedFailed.category,
        outcome: 'failed',
        verificationSource: 'none',
        matchVerdict: 'ambiguous',
        confidenceScore: 0,
        matchedSignals: [],
        conflictReasons: [],
        missingDataFlags: geminiMissingFlags,
        previousSupplierCostAUD: prevSupplierCost,
        verifiedCentreComPriceAUD: null,
        previousSellingPriceAUD: prevSellingPrice,
        newSellingPriceAUD: prevSellingPrice,
        appliedRule: 'preserved_live_price',
        stockStatus: savedFailed.stockStatus || 'in_stock',
        suspiciousWarning: geminiSuspiciousNote,
        geminiAnalysisNote: geminiNote,
        lastCheckedAt: checkNow,
        lastSuccessfulCheckAt: savedFailed.lastSuccessfulCheckAt || null,
        message: stage1Error || 'Verification failed; existing live QTR price preserved.'
      });
      continue;
    }

    // Run deterministic multi-signal match verification
    const deterministicMatch = verifyCentreComMatch(existing, {
      productUrl: candidateData.productUrl,
      title: candidateData.title,
      manufacturer: candidateData.manufacturer,
      sku: candidateData.sku,
      mpn: candidateData.mpn,
      priceAUD: candidateData.priceAUD,
      currency: candidateData.currency,
      stockStatus: candidateData.stockStatus,
      specSummaryText: candidateData.specSummaryText
    });

    const combinedMissingFlags = Array.from(
      new Set([...deterministicMatch.missingDataFlags, ...geminiMissingFlags])
    );

    let finalVerdict = deterministicMatch.verdict;
    if (geminiVerdictOverride === 'mismatch') finalVerdict = 'mismatch';
    else if (geminiVerdictOverride === 'ambiguous' && finalVerdict === 'exact_match') finalVerdict = 'ambiguous';

    // Handle mismatch (wrong model/capacity/tier/manufacturer) — NEVER overwrite price
    if (finalVerdict === 'mismatch') {
      mismatchBlockedCount++;
      const reason =
        deterministicMatch.conflictReasons.join('; ') ||
        geminiNote ||
        'Centre Com listing failed multi-signal model/spec verification.';
      const savedMismatch = await firebaseCentrecomService.saveProduct({
        ...existing,
        lastCheckedAt: checkNow,
        status: 'needs_review',
        lastErrorCode: `MATCH_MISMATCH: ${reason}`.slice(0, 180)
      });

      items.push({
        productId: savedMismatch.productId,
        manufacturer: savedMismatch.manufacturer,
        model: savedMismatch.model,
        sku: savedMismatch.sku || savedMismatch.productId,
        productUrl: savedMismatch.productUrl,
        category: savedMismatch.category,
        outcome: 'mismatch_blocked',
        verificationSource,
        matchVerdict: 'mismatch',
        confidenceScore: deterministicMatch.confidenceScore,
        matchedSignals: deterministicMatch.matchedSignals,
        conflictReasons: deterministicMatch.conflictReasons,
        missingDataFlags: combinedMissingFlags,
        previousSupplierCostAUD: prevSupplierCost,
        verifiedCentreComPriceAUD: candidateData.priceAUD,
        previousSellingPriceAUD: prevSellingPrice,
        newSellingPriceAUD: prevSellingPrice,
        appliedRule: 'blocked_mismatch',
        stockStatus: savedMismatch.stockStatus || 'in_stock',
        suspiciousWarning: reason,
        geminiAnalysisNote: geminiNote,
        lastCheckedAt: checkNow,
        lastSuccessfulCheckAt: savedMismatch.lastSuccessfulCheckAt || null,
        message: `Blocked price update due to product mismatch (${reason}).`
      });
      continue;
    }

    // Handle out-of-stock / unavailable without valid price
    if (candidateData.stockStatus === 'unavailable' && (!candidateData.priceAUD || candidateData.priceAUD <= 0)) {
      unavailableCount++;
      const savedUnavailable = await firebaseCentrecomService.saveProduct({
        ...existing,
        stockStatus: 'unavailable',
        status: 'unavailable',
        lastCheckedAt: checkNow,
        lastSuccessfulCheckAt: checkNow,
        lastErrorCode: 'CENTRECOM_OUT_OF_STOCK'
      });
      items.push({
        productId: savedUnavailable.productId,
        manufacturer: savedUnavailable.manufacturer,
        model: savedUnavailable.model,
        sku: savedUnavailable.sku || savedUnavailable.productId,
        productUrl: savedUnavailable.productUrl,
        category: savedUnavailable.category,
        outcome: 'unavailable',
        verificationSource,
        matchVerdict: finalVerdict,
        confidenceScore: deterministicMatch.confidenceScore,
        matchedSignals: deterministicMatch.matchedSignals,
        conflictReasons: deterministicMatch.conflictReasons,
        missingDataFlags: combinedMissingFlags,
        previousSupplierCostAUD: prevSupplierCost,
        verifiedCentreComPriceAUD: null,
        previousSellingPriceAUD: prevSellingPrice,
        newSellingPriceAUD: prevSellingPrice,
        appliedRule: 'preserved_live_price',
        stockStatus: 'unavailable',
        suspiciousWarning: null,
        geminiAnalysisNote: geminiNote,
        lastCheckedAt: checkNow,
        lastSuccessfulCheckAt: checkNow,
        message: 'Verified on Centre Com as unavailable / out of stock.'
      });
      continue;
    }

    if (!candidateData.priceAUD || candidateData.priceAUD <= 0) {
      failedCount++;
      items.push({
        productId: existing.productId,
        manufacturer: existing.manufacturer,
        model: existing.model,
        sku: existing.sku || existing.productId,
        productUrl: existing.productUrl,
        category: existing.category,
        outcome: 'failed',
        verificationSource,
        matchVerdict: finalVerdict,
        confidenceScore: deterministicMatch.confidenceScore,
        matchedSignals: deterministicMatch.matchedSignals,
        conflictReasons: deterministicMatch.conflictReasons,
        missingDataFlags: combinedMissingFlags,
        previousSupplierCostAUD: prevSupplierCost,
        verifiedCentreComPriceAUD: null,
        previousSellingPriceAUD: prevSellingPrice,
        newSellingPriceAUD: prevSellingPrice,
        appliedRule: 'preserved_live_price',
        stockStatus: candidateData.stockStatus,
        suspiciousWarning: geminiSuspiciousNote,
        geminiAnalysisNote: geminiNote,
        lastCheckedAt: checkNow,
        lastSuccessfulCheckAt: existing.lastSuccessfulCheckAt || null,
        message: 'Centre Com listing verified, but no positive AUD price was returned.'
      });
      continue;
    }

    // Verified positive AUD supplier price from Centre Com!
    const verifiedCost = candidateData.priceAUD;
    const suspicion = evaluateSuspiciousPriceChange(
      prevSupplierCost,
      verifiedCost,
      rules.suspiciousChangePercentThreshold
    );

    // IMPORTANT: computeSellingPrice ALWAYS takes raw Centre Com supplier cost (never previous sellingPriceAUD),
    // guaranteeing no duplicate markup!
    const computed = computeSellingPrice(verifiedCost, rules, {
      priceLocked: existing.priceLocked,
      productOverridePriceAUD: existing.productOverridePriceAUD,
      currentSellingPriceAUD: prevSellingPrice
    });

    const supplierChanged = prevSupplierCost === null || Math.abs(prevSupplierCost - verifiedCost) > 0.01;
    const sellingChanged = prevSellingPrice === null || Math.abs(prevSellingPrice - computed.sellingPriceAUD) > 0.01;
    const isAutoApplyEnabled =
      request.forceAutoApply === true || (cfg.autoApplyVerifiedMatches && rules.autoApproveMinorChanges);

    const requiresReview =
      finalVerdict !== 'exact_match' ||
      suspicion.suspicious ||
      Boolean(geminiSuspiciousNote) ||
      (!isAutoApplyEnabled && (supplierChanged || sellingChanged));

    if (requiresReview) {
      flaggedForReviewCount++;
      const reviewReason =
        geminiSuspiciousNote ||
        suspicion.reason ||
        (finalVerdict !== 'exact_match'
          ? `Ambiguous match confidence (${deterministicMatch.confidenceScore}/100) — verify SKU/model before applying.`
          : 'Manual review policy enabled.');

      const savedReview = await firebaseCentrecomService.saveProduct({
        ...existing,
        stockStatus: candidateData.stockStatus,
        pendingReviewChange: {
          newSupplierCost: verifiedCost,
          newSellingPrice: computed.sellingPriceAUD,
          percentageChange: suspicion.percentageChange,
          detectedAt: checkNow,
          reason: reviewReason
        },
        status: 'needs_review',
        lastCheckedAt: checkNow,
        lastSuccessfulCheckAt: checkNow,
        refreshAttempts: 0,
        lastErrorCode: 'PENDING_PRICE_CHANGE_REVIEW'
      });

      await firebaseCentrecomService.recordPriceHistory(
        buildPriceHistoryRecord({
          productId: savedReview.productId,
          productName: `${savedReview.manufacturer} ${savedReview.model}`,
          sku: savedReview.sku,
          productUrl: savedReview.productUrl,
          previousSupplierCost: prevSupplierCost,
          newSupplierCost: verifiedCost,
          previousSellingPrice: prevSellingPrice,
          newSellingPrice: prevSellingPrice ?? computed.sellingPriceAUD,
          gstIncluded: rules.gstIncluded,
          verificationMethod: 'automated_check',
          approvalMode: 'pending_review',
          succeeded: true,
          errorOrReviewReason: reviewReason,
          timestamp: checkNow
        })
      );

      items.push({
        productId: savedReview.productId,
        manufacturer: savedReview.manufacturer,
        model: savedReview.model,
        sku: savedReview.sku || savedReview.productId,
        productUrl: savedReview.productUrl,
        category: savedReview.category,
        outcome: 'flagged_for_review',
        verificationSource,
        matchVerdict: finalVerdict,
        confidenceScore: deterministicMatch.confidenceScore,
        matchedSignals: deterministicMatch.matchedSignals,
        conflictReasons: deterministicMatch.conflictReasons,
        missingDataFlags: combinedMissingFlags,
        previousSupplierCostAUD: prevSupplierCost,
        verifiedCentreComPriceAUD: verifiedCost,
        previousSellingPriceAUD: prevSellingPrice,
        newSellingPriceAUD: computed.sellingPriceAUD,
        appliedRule: computed.appliedRule,
        stockStatus: candidateData.stockStatus,
        suspiciousWarning: reviewReason,
        geminiAnalysisNote: geminiNote,
        lastCheckedAt: checkNow,
        lastSuccessfulCheckAt: checkNow,
        message: `Queued for admin review: Centre Com $${verifiedCost.toFixed(2)} AUD (${reviewReason}). Live selling price unchanged.`
      });
      continue;
    }

    // Exact match + safe price shift -> apply verified price while preserving unrelated fields & price locks
    const nextSku = existing.sku && existing.sku !== existing.productId ? existing.sku : candidateData.sku || existing.sku;
    const saved = await firebaseCentrecomService.saveProduct({
      ...existing,
      sku: nextSku,
      supplierCostAUD: verifiedCost,
      sellingPriceAUD: computed.sellingPriceAUD,
      priceAUD: computed.sellingPriceAUD,
      lastKnownPriceAUD: computed.sellingPriceAUD,
      stockStatus: candidateData.stockStatus,
      pendingReviewChange: null,
      centreComUrlVerified: true,
      status:
        candidateData.stockStatus === 'unavailable'
          ? 'unavailable'
          : existing.published
          ? 'active'
          : 'needs_review',
      lastCheckedAt: checkNow,
      lastSuccessfulCheckAt: checkNow,
      refreshAttempts: 0,
      lastErrorCode: null,
      nextRefreshAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString()
    });

    await firebaseCentrecomService.recordPriceHistory(
      buildPriceHistoryRecord({
        productId: saved.productId,
        productName: `${saved.manufacturer} ${saved.model}`,
        sku: saved.sku,
        productUrl: saved.productUrl,
        previousSupplierCost: prevSupplierCost,
        newSupplierCost: verifiedCost,
        previousSellingPrice: prevSellingPrice,
        newSellingPrice: computed.sellingPriceAUD,
        gstIncluded: rules.gstIncluded,
        verificationMethod: 'automated_check',
        approvalMode: saved.priceLocked ? 'price_locked' : 'auto_applied',
        succeeded: true,
        adminNotes: `Gemini-assisted Centre Com check (${verificationSource}, rule=${computed.appliedRule})`,
        timestamp: checkNow
      })
    );

    if (supplierChanged || sellingChanged) {
      updatedCount++;
    } else {
      unchangedCount++;
    }

    items.push({
      productId: saved.productId,
      manufacturer: saved.manufacturer,
      model: saved.model,
      sku: saved.sku || saved.productId,
      productUrl: saved.productUrl,
      category: saved.category,
      outcome: supplierChanged || sellingChanged ? 'updated' : 'unchanged',
      verificationSource,
      matchVerdict: finalVerdict,
      confidenceScore: deterministicMatch.confidenceScore,
      matchedSignals: deterministicMatch.matchedSignals,
      conflictReasons: deterministicMatch.conflictReasons,
      missingDataFlags: combinedMissingFlags,
      previousSupplierCostAUD: prevSupplierCost,
      verifiedCentreComPriceAUD: verifiedCost,
      previousSellingPriceAUD: prevSellingPrice,
      newSellingPriceAUD: computed.sellingPriceAUD,
      appliedRule: computed.appliedRule,
      stockStatus: candidateData.stockStatus,
      suspiciousWarning: null,
      geminiAnalysisNote: geminiNote,
      lastCheckedAt: checkNow,
      lastSuccessfulCheckAt: checkNow,
      message: saved.priceLocked
        ? `Centre Com cost verified ($${verifiedCost.toFixed(2)} AUD); selling price kept locked at $${computed.sellingPriceAUD.toFixed(2)} AUD.`
        : supplierChanged || sellingChanged
        ? `Updated: Centre Com $${verifiedCost.toFixed(2)} AUD → QTR selling $${computed.sellingPriceAUD.toFixed(2)} AUD.`
        : `Verified unchanged at $${verifiedCost.toFixed(2)} AUD.`
    });
  }

  const completedAt = new Date().toISOString();
  const summaryText = `Checked ${targets.length} item(s): ${updatedCount} updated, ${unchangedCount} unchanged, ${flaggedForReviewCount} flagged for review, ${mismatchBlockedCount} mismatch blocked, ${unavailableCount} unavailable, ${skippedPausedCount} paused, ${failedCount} unverified/failed.`;

  updateGeminiAutomationConfig(
    {
      lastRunAt: completedAt,
      lastRunSummary: summaryText
    },
    adminEmail
  );

  appendSecurityLog({
    actorEmail: adminEmail,
    action: 'run_gemini_centrecom_price_check',
    target: `catalogue_batch_${targets.length}`,
    outcome: 'allowed',
    detail: summaryText
  });

  return {
    runId,
    startedAt,
    completedAt,
    modelUsed,
    geminiConfigured,
    totalInspected: targets.length,
    updatedCount,
    unchangedCount,
    flaggedForReviewCount,
    mismatchBlockedCount,
    unavailableCount,
    skippedPausedCount,
    failedCount,
    summaryText,
    items
  };
}
