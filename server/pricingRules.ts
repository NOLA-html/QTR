export type PricingMode = 'centrecom_passthrough' | 'markup_margin';
export type PricingRoundingMode = 'none' | 'nearest_dollar' | '99_cents';

export interface PricingRuleConfig {
  mode: PricingMode;
  markupPercent: number;
  marginPercent: number;
  gstIncluded: boolean;
  roundingMode: PricingRoundingMode;
  minSellingPriceAUD: number;
  minProfitAUD: number;
  suspiciousChangePercentThreshold: number;
  autoApproveMinorChanges: boolean;
}

export const DEFAULT_PRICING_RULE_CONFIG: PricingRuleConfig = {
  // Default preserves QTR's existing Centre Com retail passthrough + separate assembly fee model.
  mode: 'centrecom_passthrough',
  markupPercent: 0,
  marginPercent: 0,
  gstIncluded: true,
  roundingMode: 'none',
  minSellingPriceAUD: 0,
  minProfitAUD: 0,
  suspiciousChangePercentThreshold: 25,
  autoApproveMinorChanges: true
};

export interface ProductPricingOverrides {
  priceLocked?: boolean;
  productOverridePriceAUD?: number | null;
  currentSellingPriceAUD?: number | null;
}

export interface ComputedSellingPriceResult {
  supplierCostAUD: number;
  sellingPriceAUD: number;
  appliedRule: 'locked_price' | 'product_override' | 'centrecom_passthrough' | 'markup_margin';
  gstIncluded: boolean;
}

function applyRounding(amount: number, mode: PricingRoundingMode): number {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (mode === 'nearest_dollar') {
    return Math.round(amount);
  }
  if (mode === '99_cents') {
    const whole = Math.floor(amount);
    return Number((Math.max(1, whole) - 0.01).toFixed(2));
  }
  return Number(amount.toFixed(2));
}

export function computeSellingPrice(
  supplierCostAUD: number,
  config: PricingRuleConfig = DEFAULT_PRICING_RULE_CONFIG,
  overrides: ProductPricingOverrides = {}
): ComputedSellingPriceResult {
  const safeCost = Math.max(0, Number(supplierCostAUD || 0));

  if (
    overrides.priceLocked &&
    typeof overrides.currentSellingPriceAUD === 'number' &&
    overrides.currentSellingPriceAUD > 0
  ) {
    return {
      supplierCostAUD: safeCost,
      sellingPriceAUD: Number(overrides.currentSellingPriceAUD.toFixed(2)),
      appliedRule: 'locked_price',
      gstIncluded: config.gstIncluded
    };
  }

  if (typeof overrides.productOverridePriceAUD === 'number' && overrides.productOverridePriceAUD > 0) {
    return {
      supplierCostAUD: safeCost,
      sellingPriceAUD: Number(overrides.productOverridePriceAUD.toFixed(2)),
      appliedRule: 'product_override',
      gstIncluded: config.gstIncluded
    };
  }

  if (config.mode === 'centrecom_passthrough') {
    const rounded = applyRounding(safeCost, config.roundingMode);
    const floored = Math.max(rounded, config.minSellingPriceAUD || 0, safeCost + (config.minProfitAUD || 0));
    return {
      supplierCostAUD: safeCost,
      sellingPriceAUD: Number(floored.toFixed(2)),
      appliedRule: 'centrecom_passthrough',
      gstIncluded: config.gstIncluded
    };
  }

  // Configurable markup / margin pricing formula
  let candidate = safeCost;
  if (config.markupPercent > 0) {
    candidate = candidate * (1 + config.markupPercent / 100);
  }
  if (config.marginPercent > 0 && config.marginPercent < 90) {
    candidate = candidate / (1 - config.marginPercent / 100);
  }
  if (!config.gstIncluded) {
    // If supplier cost entered ex-GST and config expects GST-inclusive customer pricing, add 10% AU GST
    candidate = candidate * 1.1;
  }

  candidate = applyRounding(candidate, config.roundingMode);
  const minFloor = Math.max(
    config.minSellingPriceAUD || 0,
    safeCost + (config.minProfitAUD || 0)
  );
  const finalSelling = Math.max(candidate, minFloor);

  return {
    supplierCostAUD: safeCost,
    sellingPriceAUD: Number(finalSelling.toFixed(2)),
    appliedRule: 'markup_margin',
    gstIncluded: config.gstIncluded
  };
}

export function evaluateSuspiciousPriceChange(
  previousSupplierCost: number | null | undefined,
  newSupplierCost: number | null | undefined,
  thresholdPercent = 25
): { suspicious: boolean; percentageChange: number; reason?: string } {
  if (newSupplierCost === null || newSupplierCost === undefined || !Number.isFinite(newSupplierCost) || newSupplierCost <= 0) {
    return {
      suspicious: true,
      percentageChange: 0,
      reason: 'Missing or non-positive supplier price extracted.'
    };
  }
  if (previousSupplierCost === null || previousSupplierCost === undefined || previousSupplierCost <= 0) {
    return { suspicious: false, percentageChange: 0 };
  }

  const pct = Number((((newSupplierCost - previousSupplierCost) / previousSupplierCost) * 100).toFixed(2));
  if (Math.abs(pct) > Math.max(1, thresholdPercent)) {
    return {
      suspicious: true,
      percentageChange: pct,
      reason: `Supplier price shifted by ${pct > 0 ? '+' : ''}${pct}% (exceeds +/-${thresholdPercent}% review threshold).`
    };
  }
  return { suspicious: false, percentageChange: pct };
}

export interface FullPriceHistoryRecord {
  id: string;
  productId: string;
  productName: string;
  sku: string;
  supplier: 'Centre Com';
  previousSupplierCost: number | null;
  newSupplierCost: number;
  previousSellingPrice: number | null;
  newSellingPrice: number;
  priceAUD: number;
  previousPriceAUD: number | null;
  currency: 'AUD';
  productUrl: string;
  percentageChange: number;
  gstIncluded: boolean;
  checkedAt: string;
  appliedAt: string | null;
  changeType: 'initial' | 'increase' | 'decrease' | 'unchanged';
  verificationMethod: 'automated_check' | 'manual_admin_verification' | 'initial_seed' | 'daily_scheduler';
  approvalMode: 'auto_applied' | 'manual_admin' | 'pending_review' | 'rejected' | 'price_locked';
  succeeded: boolean;
  errorOrReviewReason?: string;
  adminNotes?: string;
}

export function buildPriceHistoryRecord(params: {
  productId: string;
  productName: string;
  sku?: string;
  productUrl: string;
  previousSupplierCost: number | null;
  newSupplierCost: number;
  previousSellingPrice: number | null;
  newSellingPrice: number;
  gstIncluded: boolean;
  verificationMethod: FullPriceHistoryRecord['verificationMethod'];
  approvalMode: FullPriceHistoryRecord['approvalMode'];
  succeeded: boolean;
  errorOrReviewReason?: string;
  adminNotes?: string;
  timestamp?: string;
}): FullPriceHistoryRecord {
  const now = params.timestamp || new Date().toISOString();
  const prevCost = params.previousSupplierCost;
  const pct =
    prevCost && prevCost > 0
      ? Number((((params.newSupplierCost - prevCost) / prevCost) * 100).toFixed(2))
      : 0;

  let changeType: FullPriceHistoryRecord['changeType'] = 'unchanged';
  if (prevCost === null) changeType = 'initial';
  else if (params.newSupplierCost > prevCost) changeType = 'increase';
  else if (params.newSupplierCost < prevCost) changeType = 'decrease';

  return {
    id: `hist-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    productId: params.productId,
    productName: params.productName,
    sku: params.sku || params.productId,
    supplier: 'Centre Com',
    previousSupplierCost: prevCost,
    newSupplierCost: Number(params.newSupplierCost.toFixed(2)),
    previousSellingPrice: params.previousSellingPrice,
    newSellingPrice: Number(params.newSellingPrice.toFixed(2)),
    priceAUD: Number(params.newSellingPrice.toFixed(2)),
    previousPriceAUD: params.previousSellingPrice,
    currency: 'AUD',
    productUrl: params.productUrl || 'https://www.centrecom.com.au',
    percentageChange: pct,
    gstIncluded: params.gstIncluded,
    checkedAt: now,
    appliedAt: params.approvalMode === 'pending_review' || params.approvalMode === 'rejected' ? null : now,
    changeType,
    verificationMethod: params.verificationMethod,
    approvalMode: params.approvalMode,
    succeeded: params.succeeded,
    errorOrReviewReason: params.errorOrReviewReason,
    adminNotes: params.adminNotes
  };
}

/**
 * Guarantees previously accepted/submitted orders and locked quotes remain price-immutable
 * when upstream Centre Com supplier prices change later.
 */
export function snapshotImmutableOrderTotals<T extends { finalTotal: number; pcBasePrice: number }>(
  acceptedOrder: T
): T {
  return Object.freeze({ ...acceptedOrder });
}
