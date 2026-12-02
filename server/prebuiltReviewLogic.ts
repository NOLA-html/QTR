import type {
  PrebuiltReviewChecklist,
  PrebuiltReviewRecord,
  PrebuiltReviewStatus
} from './db.ts';
import type { CustomPcProduct } from '../src/utils/pricing.ts';

export type PrebuiltReviewAction =
  | 'approve_publish'
  | 'request_changes'
  | 'reject_unpublish'
  | 'mark_pending';

export type ReviewActorType = 'human_admin' | 'ai_gemini' | 'system_cron';

export function assertManualAdminReviewActor(
  actorEmail: string | null | undefined,
  actorType: ReviewActorType
): string {
  if (actorType !== 'human_admin') {
    throw new Error(
      'Manual human administrator action required. AI models and automated jobs cannot approve or publish prebuilt PCs.'
    );
  }
  const normalized = typeof actorEmail === 'string' ? actorEmail.trim().toLowerCase() : '';
  if (!normalized || !normalized.includes('@')) {
    throw new Error('Verified administrator email is required for manual prebuilt PC review.');
  }
  if (
    normalized.startsWith('gemini') ||
    normalized.startsWith('system@') ||
    normalized.startsWith('bot@')
  ) {
    throw new Error('Automated/AI accounts are forbidden from reviewing or publishing prebuilt PCs.');
  }
  return normalized;
}

export function createDefaultChecklist(allChecked: boolean): PrebuiltReviewChecklist {
  return {
    compatibilityVerified: allChecked,
    pricingVerified: allChecked,
    partsAvailabilityVerified: allChecked,
    photosVerified: allChecked
  };
}

export function resolvePrebuiltReviewRecord(
  pc: Pick<CustomPcProduct, 'id' | 'isCustomDraft' | 'pricingStatus' | 'compatibilitySummary'>,
  storedRecord?: PrebuiltReviewRecord
): PrebuiltReviewRecord {
  const now = new Date().toISOString();
  if (storedRecord) {
    const validStatus: PrebuiltReviewStatus =
      storedRecord.reviewStatus === 'approved' ||
      storedRecord.reviewStatus === 'pending_review' ||
      storedRecord.reviewStatus === 'changes_requested' ||
      storedRecord.reviewStatus === 'rejected'
        ? storedRecord.reviewStatus
        : 'pending_review';
    return {
      prebuiltId: pc.id,
      reviewStatus: validStatus,
      published: validStatus === 'approved' && Boolean(storedRecord.published),
      reviewedBy: storedRecord.reviewedBy ?? null,
      reviewedAt: storedRecord.reviewedAt ?? null,
      reviewNotes: typeof storedRecord.reviewNotes === 'string' ? storedRecord.reviewNotes : '',
      reviewSource:
        storedRecord.reviewSource === 'manual_admin'
          ? 'manual_admin'
          : 'initial_verified_catalog',
      checklist: {
        compatibilityVerified: Boolean(storedRecord.checklist?.compatibilityVerified),
        pricingVerified: Boolean(storedRecord.checklist?.pricingVerified),
        partsAvailabilityVerified: Boolean(storedRecord.checklist?.partsAvailabilityVerified),
        photosVerified: Boolean(storedRecord.checklist?.photosVerified)
      },
      updatedAt: storedRecord.updatedAt || now
    };
  }

  // Newly drafted / custom-staged builds ALWAYS start unpublished and pending manual review
  if (pc.isCustomDraft) {
    return {
      prebuiltId: pc.id,
      reviewStatus: 'pending_review',
      published: false,
      reviewedBy: null,
      reviewedAt: null,
      reviewNotes: 'New draft staged. Manual administrator review required before publishing.',
      reviewSource: 'manual_admin',
      checklist: createDefaultChecklist(false),
      updatedAt: now
    };
  }

  // Preserve existing live curated catalogue PCs unless their compatibility is invalid
  const isCompatRed = pc.compatibilitySummary?.status === 'RED';
  const isUnavailable = pc.pricingStatus === 'Unavailable';
  const initiallyLive = !isCompatRed && !isUnavailable;

  return {
    prebuiltId: pc.id,
    reviewStatus: initiallyLive ? 'approved' : 'pending_review',
    published: initiallyLive,
    reviewedBy: initiallyLive ? 'QTR Verified Catalogue' : null,
    reviewedAt: null,
    reviewNotes: initiallyLive
      ? ''
      : 'Flagged for manual review due to component availability or compatibility issue.',
    reviewSource: 'initial_verified_catalog',
    checklist: createDefaultChecklist(initiallyLive),
    updatedAt: now
  };
}

export function applyManualPrebuiltReviewDecision(params: {
  prebuilt: CustomPcProduct;
  currentRecord?: PrebuiltReviewRecord;
  action: PrebuiltReviewAction;
  actorEmail: string;
  actorType: ReviewActorType;
  reviewNotes?: string;
  checklist?: Partial<PrebuiltReviewChecklist>;
}): PrebuiltReviewRecord {
  const verifiedAdminEmail = assertManualAdminReviewActor(params.actorEmail, params.actorType);
  const existing = resolvePrebuiltReviewRecord(params.prebuilt, params.currentRecord);
  const now = new Date().toISOString();
  const nextNotes =
    typeof params.reviewNotes === 'string' ? params.reviewNotes.trim().slice(0, 2000) : existing.reviewNotes;

  const nextChecklist: PrebuiltReviewChecklist = {
    compatibilityVerified:
      params.checklist?.compatibilityVerified !== undefined
        ? Boolean(params.checklist.compatibilityVerified)
        : existing.checklist.compatibilityVerified,
    pricingVerified:
      params.checklist?.pricingVerified !== undefined
        ? Boolean(params.checklist.pricingVerified)
        : existing.checklist.pricingVerified,
    partsAvailabilityVerified:
      params.checklist?.partsAvailabilityVerified !== undefined
        ? Boolean(params.checklist.partsAvailabilityVerified)
        : existing.checklist.partsAvailabilityVerified,
    photosVerified:
      params.checklist?.photosVerified !== undefined
        ? Boolean(params.checklist.photosVerified)
        : existing.checklist.photosVerified
  };

  if (params.action === 'approve_publish') {
    if (params.prebuilt.compatibilitySummary?.status === 'RED') {
      throw new Error(
        `Cannot approve "${params.prebuilt.name}" while a critical hardware incompatibility is detected.`
      );
    }
    if (params.prebuilt.pricingStatus === 'Unavailable') {
      throw new Error(
        `Cannot publish "${params.prebuilt.name}" while one or more components are marked Unavailable. Swap or verify parts first.`
      );
    }
    return {
      prebuiltId: params.prebuilt.id,
      reviewStatus: 'approved',
      published: true,
      reviewedBy: verifiedAdminEmail,
      reviewedAt: now,
      reviewNotes: nextNotes,
      reviewSource: 'manual_admin',
      checklist: {
        compatibilityVerified: true,
        pricingVerified: params.checklist?.pricingVerified ?? true,
        partsAvailabilityVerified: params.checklist?.partsAvailabilityVerified ?? true,
        photosVerified: params.checklist?.photosVerified ?? true
      },
      updatedAt: now
    };
  }

  if (params.action === 'request_changes') {
    return {
      prebuiltId: params.prebuilt.id,
      reviewStatus: 'changes_requested',
      published: false,
      reviewedBy: verifiedAdminEmail,
      reviewedAt: now,
      reviewNotes: nextNotes || 'Held for component or pricing verification.',
      reviewSource: 'manual_admin',
      checklist: nextChecklist,
      updatedAt: now
    };
  }

  if (params.action === 'reject_unpublish') {
    return {
      prebuiltId: params.prebuilt.id,
      reviewStatus: 'rejected',
      published: false,
      reviewedBy: verifiedAdminEmail,
      reviewedAt: now,
      reviewNotes: nextNotes || 'Unpublished from public store by administrator.',
      reviewSource: 'manual_admin',
      checklist: nextChecklist,
      updatedAt: now
    };
  }

  // mark_pending
  return {
    prebuiltId: params.prebuilt.id,
    reviewStatus: 'pending_review',
    published: false,
    reviewedBy: verifiedAdminEmail,
    reviewedAt: now,
    reviewNotes: nextNotes,
    reviewSource: 'manual_admin',
    checklist: nextChecklist,
    updatedAt: now
  };
}

export function isPrebuiltPubliclyVisible(pc: Pick<CustomPcProduct, 'reviewStatus' | 'published'>): boolean {
  return pc.reviewStatus === 'approved' && pc.published === true;
}

export function summarizePrebuiltReviews(
  prebuilts: Array<Pick<CustomPcProduct, 'reviewStatus' | 'published'>>
) {
  let approvedCount = 0;
  let pendingCount = 0;
  let changesRequestedCount = 0;
  let rejectedCount = 0;
  let publishedCount = 0;

  for (const pc of prebuilts) {
    if (pc.published) publishedCount++;
    switch (pc.reviewStatus) {
      case 'approved':
        approvedCount++;
        break;
      case 'changes_requested':
        changesRequestedCount++;
        break;
      case 'rejected':
        rejectedCount++;
        break;
      default:
        pendingCount++;
        break;
    }
  }

  return {
    total: prebuilts.length,
    approvedCount,
    pendingCount,
    changesRequestedCount,
    rejectedCount,
    publishedCount
  };
}
