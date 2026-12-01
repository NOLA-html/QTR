import { BuilderPart, isPublishedVerifiedPart } from '../data/builderCatalog.ts';

export interface SavedBuildSnapshot {
  id: string;
  name: string;
  platform: 'AMD' | 'Intel' | null;
  partIds: Record<string, string>;
  partPrices?: Record<string, number>;
  extraStorageIds?: string[];
  fanItems?: Array<{ id: string; quantity: number }>;
  assemblyPackageId?: string;
  totalAud: number;
  savedAt: string;
}

export interface PartPriceDrift {
  category: string;
  partId: string;
  name: string;
  oldPrice: number;
  newPrice: number;
  delta: number;
}

export interface StockAvailabilityAlert {
  partId: string;
  name: string;
  category: string;
  stockStatus: 'out_of_stock' | 'unavailable' | 'low_stock' | 'special_order' | 'removed';
}

export interface SavedBuildDriftReport {
  oldTotal: number;
  newTotal: number;
  totalDelta: number;
  priceDiffs: PartPriceDrift[];
  stockAlerts: StockAvailabilityAlert[];
  missingPartIds: string[];
  hasDrift: boolean;
  summaryText: string | null;
}

export const CORE_BUILD_CATEGORIES: BuilderPart['category'][] = [
  'cpu',
  'cooler',
  'motherboard',
  'ram',
  'gpu',
  'storage',
  'psu',
  'case'
];

export const OPTIONAL_EXTRAS_CATEGORIES: BuilderPart['category'][] = [
  'os',
  'fans',
  'accessories',
  'thermal_paste',
  'rgb_accessory',
  'peripherals',
  'monitor',
  'keyboard',
  'mouse',
  'headset',
  'microphone',
  'mousepad',
  'speakers',
  'controller'
];

export function evaluateSavedBuildDrift(
  entry: SavedBuildSnapshot,
  liveCatalog: BuilderPart[],
  currentAssemblyFee: number
): SavedBuildDriftReport {
  const partMap = new Map(liveCatalog.map((p) => [p.id, p]));
  const priceDiffs: PartPriceDrift[] = [];
  const stockAlerts: StockAvailabilityAlert[] = [];
  const missingPartIds: string[] = [];

  let partsSum = 0;

  for (const [cat, id] of Object.entries(entry.partIds || {})) {
    const live = partMap.get(id);
    if (!live || !isPublishedVerifiedPart(live)) {
      missingPartIds.push(id);
      stockAlerts.push({
        partId: id,
        name: `${cat.toUpperCase()} (${id})`,
        category: cat,
        stockStatus: 'removed'
      });
      continue;
    }

    partsSum += live.price;
    if (live.stockStatus && live.stockStatus !== 'in_stock') {
      stockAlerts.push({
        partId: live.id,
        name: live.name,
        category: cat,
        stockStatus: live.stockStatus
      });
    }

    const recordedPrice = entry.partPrices?.[id];
    if (typeof recordedPrice === 'number' && Math.abs(live.price - recordedPrice) >= 0.5) {
      priceDiffs.push({
        category: cat,
        partId: live.id,
        name: live.name,
        oldPrice: recordedPrice,
        newPrice: live.price,
        delta: live.price - recordedPrice
      });
    }
  }

  for (const id of entry.extraStorageIds || []) {
    const live = partMap.get(id);
    if (!live || !isPublishedVerifiedPart(live)) {
      missingPartIds.push(id);
      stockAlerts.push({
        partId: id,
        name: `Secondary Storage (${id})`,
        category: 'storage',
        stockStatus: 'removed'
      });
      continue;
    }
    partsSum += live.price;
    if (live.stockStatus && live.stockStatus !== 'in_stock') {
      stockAlerts.push({
        partId: live.id,
        name: live.name,
        category: 'storage',
        stockStatus: live.stockStatus
      });
    }
  }

  for (const fan of entry.fanItems || []) {
    const live = partMap.get(fan.id);
    if (!live || !isPublishedVerifiedPart(live)) {
      missingPartIds.push(fan.id);
      stockAlerts.push({
        partId: fan.id,
        name: `Case Fans (${fan.id})`,
        category: 'fans',
        stockStatus: 'removed'
      });
      continue;
    }
    const qty = Math.max(1, Number(fan.quantity || 1));
    partsSum += live.price * qty;
    if (live.stockStatus && live.stockStatus !== 'in_stock') {
      stockAlerts.push({
        partId: live.id,
        name: live.name,
        category: 'fans',
        stockStatus: live.stockStatus
      });
    }
  }

  const newTotal = partsSum + Math.max(0, Number(currentAssemblyFee || 0));
  const oldTotal = Number(entry.totalAud || 0);
  const totalDelta = oldTotal > 0 ? newTotal - oldTotal : 0;
  const totalDiffers = oldTotal > 0 && Math.abs(totalDelta) >= 1;
  const hasDrift = totalDiffers || priceDiffs.length > 0 || stockAlerts.length > 0;

  let summaryText: string | null = null;
  if (hasDrift) {
    const notes: string[] = [];
    if (totalDiffers) {
      notes.push(
        `Live price updated from A$${oldTotal.toFixed(2)} to A$${newTotal.toFixed(2)}`
      );
    }
    if (priceDiffs.length > 0) {
      notes.push(
        `${priceDiffs.length} component price${priceDiffs.length === 1 ? '' : 's'} changed`
      );
    }
    if (stockAlerts.length > 0) {
      notes.push(
        `${stockAlerts.length} item${stockAlerts.length === 1 ? '' : 's'} flagged for stock/availability`
      );
    }
    summaryText = `Loaded "${entry.name}" — ${notes.join(' · ')}.`;
  }

  return {
    oldTotal,
    newTotal,
    totalDelta,
    priceDiffs,
    stockAlerts,
    missingPartIds,
    hasDrift,
    summaryText
  };
}

export interface BuildCostBreakdown {
  coreComponentsSubtotal: number;
  optionalExtrasSubtotal: number;
  partsSubtotal: number;
  assemblyFee: number;
  grandTotal: number;
  coreCountSelected: number;
  coreTotalCount: number;
}

export function computeBuildCostBreakdown(
  selectedParts: Partial<Record<BuilderPart['category'], BuilderPart>>,
  customerSuppliedParts: Partial<Record<BuilderPart['category'], unknown>>,
  extraStorage: BuilderPart[],
  selectedFans: Array<{ part: BuilderPart; quantity: number }>,
  assemblyFee: number
): BuildCostBreakdown {
  let coreComponentsSubtotal = 0;
  let optionalExtrasSubtotal = 0;
  let coreCountSelected = 0;

  for (const cat of CORE_BUILD_CATEGORIES) {
    const part = selectedParts[cat];
    const supplied = Boolean(customerSuppliedParts[cat]);
    if (part || supplied) {
      coreCountSelected += 1;
    }
    if (part && !supplied) {
      coreComponentsSubtotal += Number(part.price || 0);
    }
  }

  for (const [cat, part] of Object.entries(selectedParts)) {
    if (!part) continue;
    if (CORE_BUILD_CATEGORIES.includes(cat as BuilderPart['category'])) continue;
    if (customerSuppliedParts[cat as BuilderPart['category']]) continue;
    optionalExtrasSubtotal += Number(part.price || 0);
  }

  for (const drive of extraStorage) {
    coreComponentsSubtotal += Number(drive.price || 0);
  }

  for (const fan of selectedFans) {
    optionalExtrasSubtotal += Number(fan.part.price || 0) * Math.max(1, Number(fan.quantity || 1));
  }

  const partsSubtotal = coreComponentsSubtotal + optionalExtrasSubtotal;
  const cleanAssemblyFee = Math.max(0, Number(assemblyFee || 0));

  return {
    coreComponentsSubtotal,
    optionalExtrasSubtotal,
    partsSubtotal,
    assemblyFee: cleanAssemblyFee,
    grandTotal: partsSubtotal + cleanAssemblyFee,
    coreCountSelected,
    coreTotalCount: CORE_BUILD_CATEGORIES.length
  };
}

export interface CompatibilityFilterResult {
  visibleParts: BuilderPart[];
  hiddenIncompatibleCount: number;
  incompatibleReasons: Record<string, string>;
}

export function filterStepPartsByCompatibility(
  categoryParts: BuilderPart[],
  stepCategory: BuilderPart['category'],
  platform: 'AMD' | 'Intel' | null,
  selectedParts: Partial<Record<BuilderPart['category'], BuilderPart>>,
  showIncompatible: boolean
): CompatibilityFilterResult {
  const incompatibleReasons: Record<string, string> = {};
  const visibleParts: BuilderPart[] = [];
  let hiddenIncompatibleCount = 0;

  for (const part of categoryParts) {
    let reason: string | null = null;

    if (stepCategory === 'cpu' && platform) {
      if (part.platform !== platform && part.platform !== 'Both') {
        reason = `Requires ${part.platform} platform (selected ${platform})`;
      }
    } else if (stepCategory === 'motherboard') {
      if (selectedParts.cpu?.socket) {
        if (part.socket && part.socket !== selectedParts.cpu.socket) {
          reason = `Socket ${part.socket} does not match ${selectedParts.cpu.socket} CPU`;
        }
      } else if (platform && part.platform !== platform && part.platform !== 'Both') {
        reason = `${part.platform} motherboard (platform is ${platform})`;
      }
    } else if (stepCategory === 'ram' && selectedParts.motherboard?.ramType) {
      if (part.ramType && part.ramType !== selectedParts.motherboard.ramType) {
        reason = `${part.ramType} memory does not fit ${selectedParts.motherboard.ramType} motherboard`;
      }
    } else if (stepCategory === 'case' && selectedParts.motherboard?.formFactor) {
      if (
        Array.isArray(part.supportedFormFactors) &&
        part.supportedFormFactors.length > 0 &&
        !part.supportedFormFactors.includes(selectedParts.motherboard.formFactor)
      ) {
        reason = `Supports ${part.supportedFormFactors.join('/')} only (board is ${selectedParts.motherboard.formFactor})`;
      }
    } else if (stepCategory === 'gpu' && selectedParts.case?.maxGpuLengthMm) {
      if (part.gpuLengthMm && part.gpuLengthMm > selectedParts.case.maxGpuLengthMm) {
        reason = `${part.gpuLengthMm}mm card exceeds case ${selectedParts.case.maxGpuLengthMm}mm max GPU clearance`;
      }
    } else if (stepCategory === 'cooler' && selectedParts.case?.maxCoolerHeightMm) {
      if (part.coolerType === 'air' && part.coolerHeightMm && part.coolerHeightMm > selectedParts.case.maxCoolerHeightMm) {
        reason = `${part.coolerHeightMm}mm cooler exceeds case ${selectedParts.case.maxCoolerHeightMm}mm max clearance`;
      }
    }

    if (reason) {
      hiddenIncompatibleCount += 1;
      incompatibleReasons[part.id] = reason;
      if (showIncompatible) {
        visibleParts.push(part);
      }
    } else {
      visibleParts.push(part);
    }
  }

  return {
    visibleParts,
    hiddenIncompatibleCount,
    incompatibleReasons
  };
}
