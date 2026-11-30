import fs from 'node:fs';
import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getFirestore,
  doc,
  setDoc,
  Firestore
} from 'firebase/firestore';

import firebaseConfig from '../firebase-applet-config.json' with { type: 'json' };
import {
  DEFAULT_MELBOURNE_SCHEDULE,
  getMelbourneDateParts,
  getNextScheduledMelbourneRunIso,
  isDailyMelbourneCheckDue,
  type DailyMonitorScheduleConfig
} from './melbourneSchedule.ts';
import {
  DEFAULT_PRICING_RULE_CONFIG,
  buildPriceHistoryRecord,
  computeSellingPrice,
  evaluateSuspiciousPriceChange,
  type FullPriceHistoryRecord,
  type PricingRuleConfig
} from './pricingRules.ts';
import { readDatabase, writeDatabase, type DailyMonitorRunRecord } from './db.ts';
import { getReadableDataPath, getWritableDataPath, getWritableDataDir } from './storageDir.ts';

export type ImageReviewStatus =
  | 'verified'
  | 'awaiting_verified_photo'
  | 'rejected_box_photo'
  | 'flagged';

export interface PendingPriceReviewChange {
  newSupplierCost: number;
  newSellingPrice: number;
  percentageChange: number;
  detectedAt: string;
  reason: string;
}

export interface FirebaseProduct {
  productId: string;
  sku?: string;
  manufacturer: string;
  model: string;
  category: string;
  retailer: 'Centre Com';
  productUrl: string;
  priceAUD: number | null;
  supplierCostAUD?: number | null;
  sellingPriceAUD?: number | null;
  priceLocked?: boolean;
  productOverridePriceAUD?: number | null;
  monitoringPaused?: boolean;
  pendingReviewChange?: PendingPriceReviewChange | null;
  currency: 'AUD';
  imageUrl: string | null;
  undersideImageUrl?: string | null;
  published: boolean;
  imageReviewStatus: ImageReviewStatus;
  imageSource: 'centrecom' | 'unverified';
  isBoxPhoto: boolean;
  centreComUrlVerified: boolean;
  specifications: Record<string, any>;
  status: 'active' | 'stale' | 'unavailable' | 'price_check_failed' | 'needs_review';
  lastCheckedAt: string | null;
  lastSuccessfulCheckAt: string | null;
  priceSource: 'Centre Com';
  lastKnownPriceAUD: number | null;
  refreshAttempts: number;
  nextRefreshAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastErrorCode: string | null;
  stockStatus?: 'in_stock' | 'low_stock' | 'special_order' | 'unavailable';
  manualVerificationNote?: string;
  manuallyVerifiedBy?: string;
}

export type FirebasePriceHistory = FullPriceHistoryRecord;

export interface PricingEngineStats {
  totalProducts: number;
  publishedCount: number;
  awaitingPhotoCount: number;
  rejectedBoxCount: number;
  flaggedCount: number;
  activeCount: number;
  staleCount: number;
  needsReviewCount: number;
  failedCount: number;
  unavailableCount: number;
  monitoredCount: number;
  pausedMonitoringCount: number;
  priceLockedCount: number;
  pendingReviewChangesCount: number;
  totalHistoryRecords: number;
  lastBatchRunAt: string | null;
  lastMelbourneRunDate: string | null;
  nextScheduledMelbourneRunIso: string;
  melbourneTimeNow: string;
  scheduleConfig: DailyMonitorScheduleConfig;
  scheduledIntervalHours: number;
  isSchedulerActive: boolean;
}

export function isNonPlaceholderCentreComImageUrl(url: string | null | undefined): boolean {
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

class FirebaseCentrecomService {
  private db: Firestore | null = null;
  private productsCache: Map<string, FirebaseProduct> = new Map();
  private historyCache: FirebasePriceHistory[] = [];
  private scheduledTimer: NodeJS.Timeout | null = null;
  private refreshIntervalHours = 24;
  private isBatchRunning = false;
  private lastBatchRunAt: string | null = null;

  constructor() {
    this.initFirebase();
    this.loadLocalCache();
    this.startBackgroundScheduler();
  }

  private initFirebase() {
    try {
      const app = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
      this.db = getFirestore(app, (firebaseConfig as any).firestoreDatabaseId);
    } catch (err) {
      console.warn('FirebaseCentrecomService: Failed to connect directly to Firestore SDK, fallback local persistence enabled:', err);
    }
  }

  private getPricingSettings(): { schedule: DailyMonitorScheduleConfig; rules: PricingRuleConfig } {
    try {
      const db = readDatabase();
      return {
        schedule: db.pricingConfig?.schedule || { ...DEFAULT_MELBOURNE_SCHEDULE },
        rules: db.pricingConfig?.rules || { ...DEFAULT_PRICING_RULE_CONFIG }
      };
    } catch {
      return {
        schedule: { ...DEFAULT_MELBOURNE_SCHEDULE },
        rules: { ...DEFAULT_PRICING_RULE_CONFIG }
      };
    }
  }

  private normalizeProductRecord(raw: any): FirebaseProduct {
    const validUrl = this.isValidCentreComUrl(raw.productUrl || '');
    const validImage = isNonPlaceholderCentreComImageUrl(raw.imageUrl);
    const validUnderside = isNonPlaceholderCentreComImageUrl(raw.undersideImageUrl);
    const isBox = Boolean(raw.isBoxPhoto);
    const urlVerified = Boolean(raw.centreComUrlVerified) && validUrl;
    const reviewStatus: ImageReviewStatus =
      raw.imageReviewStatus === 'verified' && validImage && !isBox && urlVerified
        ? 'verified'
        : raw.imageReviewStatus === 'rejected_box_photo'
        ? 'rejected_box_photo'
        : raw.imageReviewStatus === 'flagged'
        ? 'flagged'
        : 'awaiting_verified_photo';

    const published =
      Boolean(raw.published) &&
      reviewStatus === 'verified' &&
      validImage &&
      !isBox &&
      urlVerified;

    const sellingPrice =
      typeof raw.sellingPriceAUD === 'number'
        ? raw.sellingPriceAUD
        : typeof raw.priceAUD === 'number'
        ? raw.priceAUD
        : null;
    const supplierCost =
      typeof raw.supplierCostAUD === 'number'
        ? raw.supplierCostAUD
        : typeof raw.priceAUD === 'number'
        ? raw.priceAUD
        : null;

    return {
      ...raw,
      sku: raw.sku || raw.productId,
      retailer: 'Centre Com',
      currency: 'AUD',
      priceSource: 'Centre Com',
      productUrl: validUrl ? raw.productUrl : '',
      priceAUD: sellingPrice,
      sellingPriceAUD: sellingPrice,
      supplierCostAUD: supplierCost,
      priceLocked: Boolean(raw.priceLocked),
      productOverridePriceAUD:
        typeof raw.productOverridePriceAUD === 'number' && raw.productOverridePriceAUD > 0
          ? raw.productOverridePriceAUD
          : null,
      monitoringPaused: Boolean(raw.monitoringPaused),
      pendingReviewChange: raw.pendingReviewChange || null,
      imageUrl: validImage && !isBox ? raw.imageUrl : null,
      undersideImageUrl: validUnderside ? raw.undersideImageUrl : null,
      published,
      imageReviewStatus: reviewStatus,
      imageSource: validImage && reviewStatus === 'verified' ? 'centrecom' : 'unverified',
      isBoxPhoto: isBox,
      centreComUrlVerified: urlVerified
    };
  }

  private loadLocalCache() {
    try {
      getWritableDataDir();
      const prodPath = getReadableDataPath('centrecom_products.json');
      const histPath = getReadableDataPath('centrecom_price_history.json');
      if (fs.existsSync(prodPath)) {
        const raw = fs.readFileSync(prodPath, 'utf-8');
        const list: any[] = JSON.parse(raw);
        list.forEach((p) => {
          const normalized = this.normalizeProductRecord(p);
          this.productsCache.set(normalized.productId, normalized);
        });
      }
      if (fs.existsSync(histPath)) {
        const raw = fs.readFileSync(histPath, 'utf-8');
        this.historyCache = JSON.parse(raw);
      }
    } catch (err) {
      console.error('FirebaseCentrecomService: Error reading local cache:', err);
    }
  }

  private saveLocalCache() {
    try {
      getWritableDataDir();
      const prodPath = getWritableDataPath('centrecom_products.json');
      const histPath = getWritableDataPath('centrecom_price_history.json');
      const list = Array.from(this.productsCache.values());
      fs.writeFileSync(prodPath, JSON.stringify(list, null, 2), 'utf-8');
      fs.writeFileSync(histPath, JSON.stringify(this.historyCache, null, 2), 'utf-8');
    } catch (err) {
      console.error('FirebaseCentrecomService: Error persisting local cache:', err);
    }
  }

  public isValidCentreComUrl(url: string): boolean {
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

  public async getAllProducts(filter?: { category?: string; status?: string; publishedOnly?: boolean }): Promise<FirebaseProduct[]> {
    let list = Array.from(this.productsCache.values());
    if (filter?.category) {
      list = list.filter((p) => p.category.toLowerCase() === filter.category!.toLowerCase());
    }
    if (filter?.status) {
      list = list.filter((p) => p.status === filter.status);
    }
    if (filter?.publishedOnly) {
      list = list.filter(
        (p) =>
          p.published &&
          p.imageReviewStatus === 'verified' &&
          !p.isBoxPhoto &&
          isNonPlaceholderCentreComImageUrl(p.imageUrl) &&
          p.centreComUrlVerified &&
          this.isValidCentreComUrl(p.productUrl)
      );
    }
    return list;
  }

  public async getPublishedProducts(category?: string): Promise<FirebaseProduct[]> {
    return this.getAllProducts({ category, publishedOnly: true });
  }

  public async getProduct(productId: string): Promise<FirebaseProduct | null> {
    return this.productsCache.get(productId) || null;
  }

  public async deleteProduct(productId: string): Promise<boolean> {
    const existed = this.productsCache.delete(productId);
    if (existed) {
      this.saveLocalCache();
    }
    return existed;
  }

  public async getRawSnapshot(): Promise<FirebaseProduct[]> {
    return Array.from(this.productsCache.values()).map((p) => ({
      ...p,
      specifications: { ...(p.specifications || {}) }
    }));
  }

  public async restoreRawSnapshot(products: FirebaseProduct[]): Promise<number> {
    this.productsCache.clear();
    for (const raw of products) {
      const normalized = this.normalizeProductRecord(raw);
      this.productsCache.set(normalized.productId, normalized);
    }
    this.saveLocalCache();
    return this.productsCache.size;
  }

  public async saveProduct(product: FirebaseProduct): Promise<FirebaseProduct> {
    if (product.productUrl && !this.isValidCentreComUrl(product.productUrl)) {
      throw new Error(
        `Invalid product URL. Centre Com (https://www.centrecom.com.au/...) is the ONLY permitted source. Received: ${product.productUrl}`
      );
    }

    const normalized = this.normalizeProductRecord({
      ...product,
      updatedAt: new Date().toISOString()
    });

    if (product.published && !normalized.published) {
      throw new Error(
        'Cannot publish product without a verified Centre Com URL, non-box verified product photograph, and verified status.'
      );
    }

    this.productsCache.set(normalized.productId, normalized);
    this.saveLocalCache();

    if (this.db && typeof window !== 'undefined') {
      try {
        const docRef = doc(this.db, 'products', normalized.productId);
        await setDoc(docRef, normalized, { merge: true });
      } catch (err) {
        console.warn(`Firestore sync warning for ${normalized.productId}:`, (err as any)?.message || err);
      }
    }

    return normalized;
  }

  public async updateProductPricingControls(
    productId: string,
    updates: {
      priceLocked?: boolean;
      productOverridePriceAUD?: number | null;
      monitoringPaused?: boolean;
      supplierCostAUD?: number | null;
      undersideImageUrl?: string | null;
    },
    adminEmail = 'Workshop Administrator'
  ): Promise<FirebaseProduct> {
    const existing = this.productsCache.get(productId);
    if (!existing) throw new Error(`Product ${productId} not found`);

    const { rules } = this.getPricingSettings();
    const now = new Date().toISOString();

    const nextLocked = updates.priceLocked !== undefined ? Boolean(updates.priceLocked) : Boolean(existing.priceLocked);
    const nextOverride =
      updates.productOverridePriceAUD !== undefined
        ? updates.productOverridePriceAUD !== null && Number(updates.productOverridePriceAUD) > 0
          ? Number(updates.productOverridePriceAUD)
          : null
        : existing.productOverridePriceAUD ?? null;
    const nextPaused =
      updates.monitoringPaused !== undefined ? Boolean(updates.monitoringPaused) : Boolean(existing.monitoringPaused);
    const nextSupplierCost =
      updates.supplierCostAUD !== undefined && updates.supplierCostAUD !== null && Number(updates.supplierCostAUD) > 0
        ? Number(updates.supplierCostAUD)
        : existing.supplierCostAUD ?? existing.priceAUD ?? 0;

    const computed = computeSellingPrice(nextSupplierCost, rules, {
      priceLocked: nextLocked,
      productOverridePriceAUD: nextOverride,
      currentSellingPriceAUD: existing.priceAUD
    });

    const prevSelling = existing.priceAUD;
    const updated = await this.saveProduct({
      ...existing,
      priceLocked: nextLocked,
      productOverridePriceAUD: nextOverride,
      monitoringPaused: nextPaused,
      supplierCostAUD: nextSupplierCost,
      sellingPriceAUD: computed.sellingPriceAUD,
      priceAUD: computed.sellingPriceAUD,
      lastKnownPriceAUD: computed.sellingPriceAUD,
      ...(updates.undersideImageUrl !== undefined
        ? {
            undersideImageUrl:
              updates.undersideImageUrl && isNonPlaceholderCentreComImageUrl(updates.undersideImageUrl)
                ? updates.undersideImageUrl.trim()
                : null
          }
        : {}),
      manuallyVerifiedBy: adminEmail,
      updatedAt: now
    });

    if (prevSelling !== computed.sellingPriceAUD) {
      await this.recordPriceHistory(
        buildPriceHistoryRecord({
          productId: updated.productId,
          productName: `${updated.manufacturer} ${updated.model}`,
          sku: updated.sku,
          productUrl: updated.productUrl,
          previousSupplierCost: existing.supplierCostAUD ?? existing.priceAUD ?? null,
          newSupplierCost: nextSupplierCost,
          previousSellingPrice: prevSelling,
          newSellingPrice: computed.sellingPriceAUD,
          gstIncluded: rules.gstIncluded,
          verificationMethod: 'manual_admin_verification',
          approvalMode: nextLocked ? 'price_locked' : 'manual_admin',
          succeeded: true,
          adminNotes: `Admin pricing control update (${computed.appliedRule}) by ${adminEmail}`,
          timestamp: now
        })
      );
    }

    return updated;
  }

  public async approvePendingPriceReview(
    productId: string,
    approve: boolean,
    adminEmail = 'Workshop Administrator'
  ): Promise<FirebaseProduct> {
    const existing = this.productsCache.get(productId);
    if (!existing) throw new Error(`Product ${productId} not found`);
    if (!existing.pendingReviewChange) {
      throw new Error('No pending price change queued for review on this product.');
    }

    const pending = existing.pendingReviewChange;
    const { rules } = this.getPricingSettings();
    const now = new Date().toISOString();
    const prevSupplier = existing.supplierCostAUD ?? existing.priceAUD ?? null;
    const prevSelling = existing.priceAUD ?? null;

    if (approve) {
      const nextSelling = existing.priceLocked && prevSelling ? prevSelling : pending.newSellingPrice;
      const saved = await this.saveProduct({
        ...existing,
        supplierCostAUD: pending.newSupplierCost,
        sellingPriceAUD: nextSelling,
        priceAUD: nextSelling,
        lastKnownPriceAUD: nextSelling,
        pendingReviewChange: null,
        status: existing.published ? 'active' : 'needs_review',
        lastErrorCode: null,
        manuallyVerifiedBy: adminEmail,
        updatedAt: now
      });

      await this.recordPriceHistory(
        buildPriceHistoryRecord({
          productId: saved.productId,
          productName: `${saved.manufacturer} ${saved.model}`,
          sku: saved.sku,
          productUrl: saved.productUrl,
          previousSupplierCost: prevSupplier,
          newSupplierCost: pending.newSupplierCost,
          previousSellingPrice: prevSelling,
          newSellingPrice: nextSelling,
          gstIncluded: rules.gstIncluded,
          verificationMethod: 'manual_admin_verification',
          approvalMode: existing.priceLocked ? 'price_locked' : 'manual_admin',
          succeeded: true,
          adminNotes: `Approved flagged supplier change (${pending.percentageChange}%) by ${adminEmail}`,
          timestamp: now
        })
      );
      return saved;
    }

    const rejected = await this.saveProduct({
      ...existing,
      pendingReviewChange: null,
      status: existing.published ? 'active' : 'needs_review',
      manuallyVerifiedBy: adminEmail,
      updatedAt: now
    });

    await this.recordPriceHistory(
      buildPriceHistoryRecord({
        productId: rejected.productId,
        productName: `${rejected.manufacturer} ${rejected.model}`,
        sku: rejected.sku,
        productUrl: rejected.productUrl,
        previousSupplierCost: prevSupplier,
        newSupplierCost: pending.newSupplierCost,
        previousSellingPrice: prevSelling,
        newSellingPrice: prevSelling ?? 0,
        gstIncluded: rules.gstIncluded,
        verificationMethod: 'manual_admin_verification',
        approvalMode: 'rejected',
        succeeded: true,
        errorOrReviewReason: `Rejected by ${adminEmail}: ${pending.reason}`,
        timestamp: now
      })
    );
    return rejected;
  }

  public async moderateProduct(
    productId: string,
    action: 'approve_publish' | 'reject_box_photo' | 'flag_issue' | 'update_metadata' | 'unpublish',
    payload: {
      productUrl?: string;
      imageUrl?: string | null;
      undersideImageUrl?: string | null;
      priceAUD?: number | null;
      isBoxPhoto?: boolean;
      centreComUrlVerified?: boolean;
      note?: string;
    },
    adminUser = 'Workshop Administrator'
  ): Promise<FirebaseProduct> {
    const existing = this.productsCache.get(productId);
    if (!existing) {
      throw new Error(`Product ${productId} not found`);
    }

    const nextUrl = payload.productUrl !== undefined ? payload.productUrl.trim() : existing.productUrl;
    if (nextUrl && !this.isValidCentreComUrl(nextUrl)) {
      throw new Error('Product URL must point directly to a product page on https://www.centrecom.com.au/');
    }

    const nextImage = payload.imageUrl !== undefined ? (payload.imageUrl ? payload.imageUrl.trim() : null) : existing.imageUrl;
    const nextUnderside =
      payload.undersideImageUrl !== undefined
        ? payload.undersideImageUrl
          ? payload.undersideImageUrl.trim()
          : null
        : existing.undersideImageUrl ?? null;
    const nextPrice = payload.priceAUD !== undefined ? payload.priceAUD : existing.priceAUD;
    const now = new Date().toISOString();

    const updated: FirebaseProduct = {
      ...existing,
      productUrl: nextUrl,
      imageUrl: nextImage,
      undersideImageUrl: nextUnderside,
      priceAUD: nextPrice,
      sellingPriceAUD: nextPrice,
      supplierCostAUD: existing.supplierCostAUD ?? nextPrice,
      lastKnownPriceAUD: nextPrice !== null ? nextPrice : existing.lastKnownPriceAUD,
      manuallyVerifiedBy: adminUser,
      manualVerificationNote: payload.note ?? existing.manualVerificationNote,
      updatedAt: now
    };

    if (action === 'reject_box_photo') {
      updated.imageUrl = null;
      updated.isBoxPhoto = true;
      updated.published = false;
      updated.imageReviewStatus = 'rejected_box_photo';
      updated.imageSource = 'unverified';
      updated.status = 'needs_review';
      updated.lastErrorCode = 'REJECTED_BOX_OR_PACKAGING_PHOTO';
    } else if (action === 'flag_issue') {
      updated.published = false;
      updated.imageReviewStatus = 'flagged';
      updated.status = 'needs_review';
      updated.lastErrorCode = payload.note || 'FLAGGED_BY_ADMIN';
    } else if (action === 'unpublish') {
      updated.published = false;
      updated.imageReviewStatus = 'awaiting_verified_photo';
      updated.status = 'needs_review';
    } else if (action === 'approve_publish') {
      if (!this.isValidCentreComUrl(updated.productUrl)) {
        throw new Error('Cannot publish: direct Centre Com product URL is required.');
      }
      if (!isNonPlaceholderCentreComImageUrl(updated.imageUrl)) {
        throw new Error('Cannot publish: a genuine non-placeholder product photograph is required.');
      }
      if (payload.isBoxPhoto) {
        throw new Error('Cannot publish: packaging/box photos are prohibited. Upload/verify an unpackaged product photo.');
      }
      if (updated.priceAUD === null || updated.priceAUD <= 0) {
        throw new Error('Cannot publish: a verified positive AUD Centre Com price is required.');
      }
      updated.centreComUrlVerified = true;
      updated.isBoxPhoto = false;
      updated.imageReviewStatus = 'verified';
      updated.imageSource = 'centrecom';
      updated.published = true;
      updated.status = 'active';
      updated.lastSuccessfulCheckAt = now;
      updated.lastErrorCode = null;
    } else {
      updated.isBoxPhoto = Boolean(payload.isBoxPhoto);
      updated.centreComUrlVerified =
        payload.centreComUrlVerified !== undefined
          ? Boolean(payload.centreComUrlVerified) && this.isValidCentreComUrl(updated.productUrl)
          : existing.centreComUrlVerified && this.isValidCentreComUrl(updated.productUrl);
      if (updated.isBoxPhoto) {
        updated.imageUrl = null;
        updated.published = false;
        updated.imageReviewStatus = 'rejected_box_photo';
        updated.imageSource = 'unverified';
      } else if (!isNonPlaceholderCentreComImageUrl(updated.imageUrl)) {
        updated.published = false;
        updated.imageReviewStatus = 'awaiting_verified_photo';
        updated.imageSource = 'unverified';
      }
    }

    return this.saveProduct(updated);
  }

  public async recordPriceHistory(entry: FirebasePriceHistory): Promise<void> {
    this.historyCache.unshift(entry);
    if (this.historyCache.length > 1000) {
      this.historyCache = this.historyCache.slice(0, 1000);
    }
    this.saveLocalCache();

    if (this.db && typeof window !== 'undefined') {
      try {
        const docRef = doc(this.db, 'priceHistory', entry.id);
        await setDoc(docRef, entry);
      } catch (err) {
        console.warn(`Firestore priceHistory write warning for ${entry.id}:`, (err as any)?.message || err);
      }
    }
  }

  public async getPriceHistory(productId: string): Promise<FirebasePriceHistory[]> {
    return this.historyCache.filter((h) => h.productId === productId);
  }

  public getAllPriceHistory(limit = 250): FirebasePriceHistory[] {
    return this.historyCache.slice(0, limit);
  }

  public exportPriceHistoryCsv(): string {
    const headers = [
      'CheckedAt',
      'AppliedAt',
      'ProductId',
      'SKU',
      'ProductName',
      'Supplier',
      'PrevSupplierCostAUD',
      'NewSupplierCostAUD',
      'PrevSellingPriceAUD',
      'NewSellingPriceAUD',
      'PercentageChange',
      'GSTIncluded',
      'ApprovalMode',
      'VerificationMethod',
      'Succeeded',
      'ErrorOrReason'
    ];
    const esc = (v: any) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = this.historyCache.map((h) =>
      [
        h.checkedAt,
        h.appliedAt || '',
        h.productId,
        h.sku || h.productId,
        h.productName || h.productId,
        h.supplier || 'Centre Com',
        h.previousSupplierCost ?? h.previousPriceAUD ?? '',
        h.newSupplierCost ?? h.priceAUD,
        h.previousSellingPrice ?? h.previousPriceAUD ?? '',
        h.newSellingPrice ?? h.priceAUD,
        `${h.percentageChange ?? 0}%`,
        h.gstIncluded !== false ? 'Yes' : 'No',
        h.approvalMode || 'manual_admin',
        h.verificationMethod,
        h.succeeded !== false ? 'Yes' : 'No',
        h.errorOrReviewReason || h.adminNotes || ''
      ]
        .map(esc)
        .join(',')
    );
    return [headers.join(','), ...rows].join('\n');
  }

  public async manualVerifyProduct(
    productId: string,
    newPriceAUD: number,
    adminNotes: string,
    adminUser: string = 'admin'
  ): Promise<FirebaseProduct> {
    const product = this.productsCache.get(productId);
    if (!product) {
      throw new Error(`Product ${productId} not found`);
    }

    if (newPriceAUD <= 0 || isNaN(newPriceAUD)) {
      throw new Error('Verified price must be a valid positive AUD amount');
    }

    const { rules } = this.getPricingSettings();
    const prevSupplier = product.supplierCostAUD ?? product.priceAUD;
    const prevSelling = product.priceAUD;
    const now = new Date().toISOString();

    const computed = computeSellingPrice(newPriceAUD, rules, {
      priceLocked: product.priceLocked,
      productOverridePriceAUD: product.productOverridePriceAUD,
      currentSellingPriceAUD: prevSelling
    });

    product.supplierCostAUD = newPriceAUD;
    product.sellingPriceAUD = computed.sellingPriceAUD;
    product.priceAUD = computed.sellingPriceAUD;
    product.lastKnownPriceAUD = computed.sellingPriceAUD;
    product.pendingReviewChange = null;
    product.lastCheckedAt = now;
    product.lastSuccessfulCheckAt = now;
    product.status = product.published ? 'active' : 'needs_review';
    product.refreshAttempts = 0;
    product.lastErrorCode = null;
    product.manualVerificationNote = adminNotes;
    product.manuallyVerifiedBy = adminUser;
    product.nextRefreshAt = new Date(Date.now() + this.refreshIntervalHours * 3600 * 1000).toISOString();

    await this.saveProduct(product);

    const historyEntry = buildPriceHistoryRecord({
      productId,
      productName: `${product.manufacturer} ${product.model}`,
      sku: product.sku,
      productUrl: product.productUrl,
      previousSupplierCost: prevSupplier,
      newSupplierCost: newPriceAUD,
      previousSellingPrice: prevSelling,
      newSellingPrice: computed.sellingPriceAUD,
      gstIncluded: rules.gstIncluded,
      verificationMethod: 'manual_admin_verification',
      approvalMode: product.priceLocked ? 'price_locked' : 'manual_admin',
      succeeded: true,
      adminNotes: `${adminNotes} (Verified by ${adminUser})`,
      timestamp: now
    });

    await this.recordPriceHistory(historyEntry);
    return product;
  }

  public async refreshProductPrice(
    productId: string,
    triggerSource: 'automated_check' | 'daily_scheduler' = 'automated_check'
  ): Promise<{
    success: boolean;
    product: FirebaseProduct;
    message: string;
    priceChanged: boolean;
    flaggedForReview?: boolean;
  }> {
    const product = this.productsCache.get(productId);
    if (!product) {
      throw new Error(`Product ${productId} not found`);
    }

    if (product.monitoringPaused) {
      return {
        success: true,
        product,
        message: 'Price monitoring paused for this product.',
        priceChanged: false
      };
    }

    if (!this.isValidCentreComUrl(product.productUrl)) {
      product.status = 'needs_review';
      product.lastErrorCode = 'MISSING_VERIFIED_CENTRECOM_URL';
      await this.saveProduct(product);
      return {
        success: false,
        product,
        message: 'Product requires a verified direct https://www.centrecom.com.au product URL before automated checks can run.',
        priceChanged: false
      };
    }

    const now = new Date().toISOString();
    product.lastCheckedAt = now;
    const { rules } = this.getPricingSettings();

    try {
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 8000);

      const response = await fetch(product.productUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8',
          'Accept-Language': 'en-AU,en;q=0.9'
        },
        signal: controller.signal
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`HTTP ${response.status} from Centre Com (${response.statusText})`);
      }

      const html = await response.text();
      let extractedPrice: number | null = null;
      const jsonLdMatch = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/i);
      if (jsonLdMatch && jsonLdMatch[1]) {
        try {
          const parsed = JSON.parse(jsonLdMatch[1]);
          if (parsed.offers?.price) {
            extractedPrice = parseFloat(parsed.offers.price);
          } else if (Array.isArray(parsed) && parsed[0]?.offers?.price) {
            extractedPrice = parseFloat(parsed[0].offers.price);
          }
        } catch {}
      }

      if (!extractedPrice || isNaN(extractedPrice)) {
        const priceRegexes = [
          /itemprop="price"[^>]*content="([0-9.]+)"/i,
          /data-price="([0-9.]+)"/i,
          /class="[^"]*product-price[^"]*"[^>]*>\s*\$?([0-9,]+(\.[0-9]{2})?)/i,
          /<span[^>]*class="[^"]*price[^"]*"[^>]*>\s*\$?([0-9,]+(\.[0-9]{2})?)/i
        ];
        for (const regex of priceRegexes) {
          const match = html.match(regex);
          if (match && match[1]) {
            const raw = match[1].replace(/,/g, '');
            const parsed = parseFloat(raw);
            if (!isNaN(parsed) && parsed > 5) {
              extractedPrice = parsed;
              break;
            }
          }
        }
      }

      if (extractedPrice && extractedPrice > 0) {
        const prevSupplier = product.supplierCostAUD ?? product.priceAUD;
        const prevSelling = product.priceAUD;
        const suspicion = evaluateSuspiciousPriceChange(
          prevSupplier,
          extractedPrice,
          rules.suspiciousChangePercentThreshold
        );

        const computed = computeSellingPrice(extractedPrice, rules, {
          priceLocked: product.priceLocked,
          productOverridePriceAUD: product.productOverridePriceAUD,
          currentSellingPriceAUD: prevSelling
        });

        const priceChanged =
          (prevSupplier !== null && Math.abs(prevSupplier - extractedPrice) > 0.01) ||
          (prevSelling !== null && Math.abs(prevSelling - computed.sellingPriceAUD) > 0.01);

        // Suspicious price change: queue for manual admin review without overwriting live customer selling price
        if (suspicion.suspicious || !rules.autoApproveMinorChanges) {
          product.pendingReviewChange = {
            newSupplierCost: extractedPrice,
            newSellingPrice: computed.sellingPriceAUD,
            percentageChange: suspicion.percentageChange,
            detectedAt: now,
            reason: suspicion.reason || 'Manual review approval policy active.'
          };
          product.lastSuccessfulCheckAt = now;
          product.status = 'needs_review';
          product.refreshAttempts = 0;
          product.lastErrorCode = 'PENDING_PRICE_CHANGE_REVIEW';
          product.nextRefreshAt = new Date(Date.now() + this.refreshIntervalHours * 3600 * 1000).toISOString();
          await this.saveProduct(product);

          await this.recordPriceHistory(
            buildPriceHistoryRecord({
              productId,
              productName: `${product.manufacturer} ${product.model}`,
              sku: product.sku,
              productUrl: product.productUrl,
              previousSupplierCost: prevSupplier,
              newSupplierCost: extractedPrice,
              previousSellingPrice: prevSelling,
              newSellingPrice: prevSelling ?? computed.sellingPriceAUD,
              gstIncluded: rules.gstIncluded,
              verificationMethod: triggerSource,
              approvalMode: 'pending_review',
              succeeded: true,
              errorOrReviewReason: product.pendingReviewChange.reason,
              timestamp: now
            })
          );

          return {
            success: true,
            product,
            message: `Flagged for Admin Review: Centre Com price $${extractedPrice} AUD (${suspicion.percentageChange}%). Live selling price unchanged.`,
            priceChanged: true,
            flaggedForReview: true
          };
        }

        product.supplierCostAUD = extractedPrice;
        product.sellingPriceAUD = computed.sellingPriceAUD;
        product.priceAUD = computed.sellingPriceAUD;
        product.lastKnownPriceAUD = computed.sellingPriceAUD;
        product.pendingReviewChange = null;
        product.lastSuccessfulCheckAt = now;
        product.centreComUrlVerified = true;
        product.status = product.published ? 'active' : 'needs_review';
        product.refreshAttempts = 0;
        product.lastErrorCode = null;
        product.nextRefreshAt = new Date(Date.now() + this.refreshIntervalHours * 3600 * 1000).toISOString();

        await this.saveProduct(product);

        await this.recordPriceHistory(
          buildPriceHistoryRecord({
            productId,
            productName: `${product.manufacturer} ${product.model}`,
            sku: product.sku,
            productUrl: product.productUrl,
            previousSupplierCost: prevSupplier,
            newSupplierCost: extractedPrice,
            previousSellingPrice: prevSelling,
            newSellingPrice: computed.sellingPriceAUD,
            gstIncluded: rules.gstIncluded,
            verificationMethod: triggerSource,
            approvalMode: product.priceLocked ? 'price_locked' : 'auto_applied',
            succeeded: true,
            timestamp: now
          })
        );

        return {
          success: true,
          product,
          message: product.priceLocked
            ? `Supplier cost verified ($${extractedPrice} AUD); selling price kept locked at $${computed.sellingPriceAUD} AUD.`
            : `Verified Centre Com price: $${extractedPrice} AUD (Selling $${computed.sellingPriceAUD} AUD)`,
          priceChanged
        };
      } else {
        throw new Error('Price element could not be unambiguously extracted from page HTML');
      }
    } catch (err: any) {
      product.refreshAttempts = (product.refreshAttempts || 0) + 1;
      product.lastErrorCode = err.message || 'PRICE_CHECK_FAILED';
      product.status = product.refreshAttempts >= 3 ? 'needs_review' : 'price_check_failed';

      const backoffHours = Math.min(24, Math.pow(2, product.refreshAttempts));
      product.nextRefreshAt = new Date(Date.now() + backoffHours * 3600 * 1000).toISOString();

      await this.saveProduct(product);

      await this.recordPriceHistory(
        buildPriceHistoryRecord({
          productId,
          productName: `${product.manufacturer} ${product.model}`,
          sku: product.sku,
          productUrl: product.productUrl,
          previousSupplierCost: product.supplierCostAUD ?? product.priceAUD,
          newSupplierCost: product.supplierCostAUD ?? product.priceAUD ?? 0,
          previousSellingPrice: product.priceAUD,
          newSellingPrice: product.priceAUD ?? 0,
          gstIncluded: rules.gstIncluded,
          verificationMethod: triggerSource,
          approvalMode: 'rejected',
          succeeded: false,
          errorOrReviewReason: err.message || 'PRICE_CHECK_FAILED',
          timestamp: now
        })
      );

      return {
        success: false,
        product,
        message: `Automatic price check failed (${err.message}). Existing live price preserved; admin verification available.`,
        priceChanged: false
      };
    }
  }

  public async runScheduledBatchRefresh(maxBatchSize = 5): Promise<{
    processed: number;
    successCount: number;
    failureCount: number;
    changedCount: number;
    flaggedCount: number;
    items: Array<{ id: string; status: string; message: string }>;
  }> {
    if (this.isBatchRunning) {
      throw new Error('Batch price refresh is already currently running.');
    }

    this.isBatchRunning = true;
    this.lastBatchRunAt = new Date().toISOString();

    const now = Date.now();
    const all = Array.from(this.productsCache.values());

    const dueProducts = all
      .filter((p) => {
        if (p.monitoringPaused) return false;
        if (!this.isValidCentreComUrl(p.productUrl)) return false;
        if (!p.nextRefreshAt) return true;
        const dueTime = new Date(p.nextRefreshAt).getTime();
        return dueTime <= now || p.status === 'stale' || p.status === 'price_check_failed';
      })
      .slice(0, maxBatchSize);

    const results: Array<{ id: string; status: string; message: string }> = [];
    let successCount = 0;
    let failureCount = 0;
    let changedCount = 0;
    let flaggedCount = 0;

    try {
      for (const prod of dueProducts) {
        try {
          const res = await this.refreshProductPrice(prod.productId, 'daily_scheduler');
          if (res.success) {
            successCount++;
            if (res.priceChanged) changedCount++;
            if (res.flaggedForReview) flaggedCount++;
          } else {
            failureCount++;
          }
          results.push({ id: prod.productId, status: res.product.status, message: res.message });
        } catch (err: any) {
          failureCount++;
          results.push({ id: prod.productId, status: 'error', message: err.message });
        }

        await new Promise((r) => setTimeout(r, 800));
      }
    } finally {
      this.isBatchRunning = false;
    }

    return {
      processed: dueProducts.length,
      successCount,
      failureCount,
      changedCount,
      flaggedCount,
      items: results
    };
  }

  public async runDailyMelbourneCheck(options?: {
    force?: boolean;
    triggerSource?: DailyMonitorRunRecord['triggerSource'];
    maxBatchSize?: number;
  }): Promise<{ skipped: boolean; reason: string; run?: DailyMonitorRunRecord }> {
    const db = readDatabase();
    const schedule = db.pricingConfig?.schedule || { ...DEFAULT_MELBOURNE_SCHEDULE };
    const completedDates = new Set((db.dailyMonitorRuns || []).map((r) => r.melbourneDate));
    const dueEval = isDailyMelbourneCheckDue(schedule, completedDates);

    if (!options?.force && !dueEval.due) {
      return { skipped: true, reason: dueEval.reason };
    }

    if (this.isBatchRunning) {
      return { skipped: true, reason: 'A Centre Com check batch is already running.' };
    }

    const triggeredAt = new Date().toISOString();
    const batch = await this.runScheduledBatchRefresh(options?.maxBatchSize ?? 25);
    const completedAt = new Date().toISOString();

    const runRecord: DailyMonitorRunRecord = {
      runId: `mon-${Date.now()}`,
      melbourneDate: dueEval.melbourneDateKey,
      triggeredAt,
      completedAt,
      triggerSource: options?.triggerSource || 'daily_melbourne_scheduler',
      status:
        batch.failureCount === 0
          ? 'completed'
          : batch.successCount > 0
          ? 'completed_with_errors'
          : 'failed',
      totalChecked: batch.processed,
      succeededCount: batch.successCount,
      changedCount: batch.changedCount,
      flaggedForReviewCount: batch.flaggedCount,
      failedCount: batch.failureCount,
      summary: `Checked ${batch.processed} monitored Centre Com items (${batch.successCount} verified, ${batch.changedCount} updated, ${batch.flaggedCount} flagged for review, ${batch.failureCount} failed).`
    };

    const latestDb = readDatabase();
    latestDb.dailyMonitorRuns = [runRecord, ...(latestDb.dailyMonitorRuns || [])].slice(0, 90);
    writeDatabase(latestDb);

    return {
      skipped: false,
      reason: runRecord.summary,
      run: runRecord
    };
  }

  private startBackgroundScheduler() {
    if (process.env.VERCEL || process.env.QTR_NO_LISTEN === '1' || process.env.NODE_ENV === 'test') {
      return;
    }
    // Check once per minute whether the daily 6:00 AM Australia/Melbourne run is due (with persistent per-day lock)
    this.scheduledTimer = setInterval(async () => {
      try {
        await this.runDailyMelbourneCheck({ triggerSource: 'daily_melbourne_scheduler', maxBatchSize: 15 });
      } catch (err) {
        console.warn('FirebaseCentrecomService: Daily Melbourne scheduler error:', err);
      }
    }, 60 * 1000);
    this.scheduledTimer.unref();
  }

  public stopScheduler() {
    if (this.scheduledTimer) {
      clearInterval(this.scheduledTimer);
      this.scheduledTimer = null;
    }
  }

  public getStats(): PricingEngineStats {
    const all = Array.from(this.productsCache.values());
    let active = 0;
    let stale = 0;
    let needsReview = 0;
    let failed = 0;
    let unavailable = 0;
    let publishedCount = 0;
    let awaitingPhotoCount = 0;
    let rejectedBoxCount = 0;
    let flaggedCount = 0;
    let monitoredCount = 0;
    let pausedMonitoringCount = 0;
    let priceLockedCount = 0;
    let pendingReviewChangesCount = 0;

    const now = Date.now();
    for (const p of all) {
      if (p.published) publishedCount++;
      if (p.imageReviewStatus === 'awaiting_verified_photo') awaitingPhotoCount++;
      else if (p.imageReviewStatus === 'rejected_box_photo') rejectedBoxCount++;
      else if (p.imageReviewStatus === 'flagged') flaggedCount++;

      if (p.monitoringPaused) pausedMonitoringCount++;
      else if (this.isValidCentreComUrl(p.productUrl)) monitoredCount++;
      if (p.priceLocked) priceLockedCount++;
      if (p.pendingReviewChange) pendingReviewChangesCount++;

      if (p.status === 'active') {
        if (p.lastSuccessfulCheckAt && now - new Date(p.lastSuccessfulCheckAt).getTime() > 48 * 3600 * 1000) {
          stale++;
        } else {
          active++;
        }
      } else if (p.status === 'stale') stale++;
      else if (p.status === 'needs_review') needsReview++;
      else if (p.status === 'price_check_failed') failed++;
      else if (p.status === 'unavailable') unavailable++;
    }

    const db = readDatabase();
    const scheduleConfig = db.pricingConfig?.schedule || { ...DEFAULT_MELBOURNE_SCHEDULE };
    const latestDailyRun = (db.dailyMonitorRuns || [])[0] || null;
    const melbParts = getMelbourneDateParts();

    return {
      totalProducts: all.length,
      publishedCount,
      awaitingPhotoCount,
      rejectedBoxCount,
      flaggedCount,
      activeCount: active,
      staleCount: stale,
      needsReviewCount: needsReview,
      failedCount: failed,
      unavailableCount: unavailable,
      monitoredCount,
      pausedMonitoringCount,
      priceLockedCount,
      pendingReviewChangesCount,
      totalHistoryRecords: this.historyCache.length,
      lastBatchRunAt: this.lastBatchRunAt || latestDailyRun?.completedAt || null,
      lastMelbourneRunDate: latestDailyRun?.melbourneDate || null,
      nextScheduledMelbourneRunIso: getNextScheduledMelbourneRunIso(scheduleConfig),
      melbourneTimeNow: `${melbParts.dateKey} ${melbParts.timeLabel} Australia/Melbourne`,
      scheduleConfig,
      scheduledIntervalHours: this.refreshIntervalHours,
      isSchedulerActive: Boolean(this.scheduledTimer)
    };
  }

  public recheckCart(items: Array<{ partId: string; expectedPrice: number }>): {
    hasChanges: boolean;
    requiresConfirmation: boolean;
    verifiedItems: Array<{
      partId: string;
      model: string;
      expectedPrice: number;
      currentPrice: number;
      delta: number;
      changed: boolean;
      status: string;
    }>;
    originalTotal: number;
    revisedTotal: number;
    difference: number;
  } {
    let hasChanges = false;
    let originalTotal = 0;
    let revisedTotal = 0;

    const verified = items.map((item) => {
      const prod = this.productsCache.get(item.partId);
      const expected = item.expectedPrice || 0;
      const current = prod && prod.priceAUD !== null ? prod.priceAUD : expected;
      const changed = Math.abs(current - expected) > 0.01;
      const delta = current - expected;

      originalTotal += expected;
      revisedTotal += current;
      if (changed) hasChanges = true;

      return {
        partId: item.partId,
        model: prod ? prod.model : item.partId,
        expectedPrice: expected,
        currentPrice: current,
        delta,
        changed,
        status: prod?.status || 'active'
      };
    });

    return {
      hasChanges,
      requiresConfirmation: hasChanges,
      verifiedItems: verified,
      originalTotal,
      revisedTotal,
      difference: revisedTotal - originalTotal
    };
  }

  public async seedCatalogFromParts(parts: any[]): Promise<number> {
    let seeded = 0;
    const now = new Date().toISOString();

    for (const part of parts) {
      if (!this.productsCache.has(part.id)) {
        const hasVerifiedUrl = Boolean(part.centreComUrlVerified) && this.isValidCentreComUrl(part.centreComUrl || '');
        const hasVerifiedImg =
          part.imageReviewStatus === 'verified' &&
          !part.isBoxPhoto &&
          isNonPlaceholderCentreComImageUrl(part.image);
        const canPublish = Boolean(part.published) && hasVerifiedUrl && hasVerifiedImg;

        const newProd: FirebaseProduct = {
          productId: part.id,
          sku: part.id,
          manufacturer: part.brand,
          model: part.name,
          category: part.category,
          retailer: 'Centre Com',
          productUrl: hasVerifiedUrl ? part.centreComUrl : '',
          priceAUD: part.price,
          supplierCostAUD: part.price,
          sellingPriceAUD: part.price,
          priceLocked: false,
          productOverridePriceAUD: null,
          monitoringPaused: false,
          pendingReviewChange: null,
          currency: 'AUD',
          imageUrl: hasVerifiedImg ? part.image : null,
          undersideImageUrl:
            part.undersideImageUrl && isNonPlaceholderCentreComImageUrl(part.undersideImageUrl)
              ? part.undersideImageUrl
              : null,
          published: canPublish,
          imageReviewStatus: hasVerifiedImg ? 'verified' : 'awaiting_verified_photo',
          imageSource: hasVerifiedImg ? 'centrecom' : 'unverified',
          isBoxPhoto: Boolean(part.isBoxPhoto),
          centreComUrlVerified: hasVerifiedUrl,
          specifications: part.specs || {},
          status: canPublish ? 'active' : 'needs_review',
          lastCheckedAt: null,
          lastSuccessfulCheckAt: null,
          priceSource: 'Centre Com',
          lastKnownPriceAUD: part.price,
          refreshAttempts: 0,
          nextRefreshAt: null,
          createdAt: now,
          updatedAt: now,
          lastErrorCode: canPublish ? null : 'AWAITING_VERIFIED_CENTRECOM_PHOTO_AND_URL'
        };

        this.productsCache.set(part.id, newProd);
        seeded++;
      }
    }

    if (seeded > 0) {
      this.saveLocalCache();
      console.log(`FirebaseCentrecomService: Seeded ${seeded} products (strict moderation enabled)`);
    }

    return seeded;
  }
}

export const firebaseCentrecomService = new FirebaseCentrecomService();
