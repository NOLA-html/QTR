import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  XCircle,
  Clock,
  AlertTriangle,
  RefreshCw,
  ShieldCheck,
  Eye,
  Plus,
  Trash2,
  X,
  Lock,
  Cpu,
  Wrench,
  Loader2,
  FileCheck2
} from 'lucide-react';
import { BUILDER_PARTS } from '../data/builderCatalog.ts';
import { formatAud, getPrebuiltPricingBreakdown } from '../utils/pricing.ts';
import { getAdminAuthHeaders } from '../utils/adminAuthHeaders.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import { isFirebaseAdminSignedIn, syncPrebuiltReviewToFirestore } from '../utils/firestoreSync.ts';

interface AdminPrebuiltReviewSectionProps {
  prebuilts: any[];
  reviewSummary?: {
    total: number;
    approvedCount: number;
    pendingCount: number;
    changesRequestedCount: number;
    rejectedCount: number;
    publishedCount: number;
  } | null;
  prebuiltHistory: any[];
  prebuiltSummary: any | null;
  runningPrebuiltMonitor: boolean;
  onRunPrebuiltMonitor: () => void;
  onPrebuiltsChanged: () => Promise<void> | void;
}

type ReviewFilter = 'all' | 'pending_review' | 'approved' | 'changes_requested' | 'rejected';

const BASE_SLOT_OPTIONS = {
  cpu: BUILDER_PARTS.filter((p) => p.category === 'cpu'),
  cooler: BUILDER_PARTS.filter((p) => p.category === 'cooler'),
  motherboard: BUILDER_PARTS.filter((p) => p.category === 'motherboard'),
  gpu: BUILDER_PARTS.filter((p) => p.category === 'gpu'),
  ram: BUILDER_PARTS.filter((p) => p.category === 'ram'),
  storage: BUILDER_PARTS.filter((p) => p.category === 'storage'),
  case: BUILDER_PARTS.filter((p) => p.category === 'case'),
  psu: BUILDER_PARTS.filter((p) => p.category === 'psu'),
  os: BUILDER_PARTS.filter((p) => p.category === 'os')
};

export const AdminPrebuiltReviewSection: React.FC<AdminPrebuiltReviewSectionProps> = ({
  prebuilts,
  reviewSummary,
  prebuiltHistory,
  prebuiltSummary,
  runningPrebuiltMonitor,
  onRunPrebuiltMonitor,
  onPrebuiltsChanged
}) => {
  const [filterStatus, setFilterStatus] = useState<ReviewFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedPc, setSelectedPc] = useState<any | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');
  const [checklist, setChecklist] = useState({
    compatibilityVerified: true,
    pricingVerified: true,
    partsAvailabilityVerified: true,
    photosVerified: true
  });
  const [submittingReview, setSubmittingReview] = useState(false);

  const [importedSlotParts, setImportedSlotParts] = useState<any[]>([]);

  useEffect(() => {
    let active = true;
    safeFetchJson<any>('/api/catalogue/published')
      .then(({ ok, data }) => {
        if (!active || !ok || !data?.success || !Array.isArray(data.products)) return;
        setImportedSlotParts(data.products);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const slotOptions = useMemo(() => {
    const merged: Record<keyof typeof BASE_SLOT_OPTIONS, Array<{ id: string; name: string; price: number }>> = {
      cpu: BASE_SLOT_OPTIONS.cpu.map((p) => ({ id: p.id, name: p.name, price: p.price })),
      cooler: BASE_SLOT_OPTIONS.cooler.map((p) => ({ id: p.id, name: p.name, price: p.price })),
      motherboard: BASE_SLOT_OPTIONS.motherboard.map((p) => ({ id: p.id, name: p.name, price: p.price })),
      gpu: BASE_SLOT_OPTIONS.gpu.map((p) => ({ id: p.id, name: p.name, price: p.price })),
      ram: BASE_SLOT_OPTIONS.ram.map((p) => ({ id: p.id, name: p.name, price: p.price })),
      storage: BASE_SLOT_OPTIONS.storage.map((p) => ({ id: p.id, name: p.name, price: p.price })),
      case: BASE_SLOT_OPTIONS.case.map((p) => ({ id: p.id, name: p.name, price: p.price })),
      psu: BASE_SLOT_OPTIONS.psu.map((p) => ({ id: p.id, name: p.name, price: p.price })),
      os: BASE_SLOT_OPTIONS.os.map((p) => ({ id: p.id, name: p.name, price: p.price }))
    };

    const existingIds = new Set(Object.values(merged).flat().map((x) => x.id));
    for (const item of importedSlotParts) {
      const cat = String(item.category || '').toLowerCase() as keyof typeof BASE_SLOT_OPTIONS;
      if (!(cat in merged)) continue;
      const id = String(item.id || item.productId || '');
      if (!id || existingIds.has(id)) continue;
      existingIds.add(id);
      merged[cat].push({
        id,
        name: `${item.brand || item.manufacturer || ''} ${item.name || item.model || id}`.trim(),
        price: Number(item.price ?? item.sellingPriceAUD ?? item.priceAUD ?? 0)
      });
    }
    return merged;
  }, [importedSlotParts]);

  const [showDraftModal, setShowDraftModal] = useState(false);
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [draftForm, setDraftForm] = useState({
    name: '',
    tagline: '',
    categoryTier: 'Mid-range' as 'Budget' | 'Mid-range' | 'High performance' | 'Specialist',
    resolution: '1440p' as '1080p' | '1440p' | '1440p high refresh / 4K',
    partIds: {
      cpu: BASE_SLOT_OPTIONS.cpu[0]?.id || '',
      cooler: BASE_SLOT_OPTIONS.cooler[0]?.id || '',
      motherboard: BASE_SLOT_OPTIONS.motherboard[0]?.id || '',
      gpu: BASE_SLOT_OPTIONS.gpu[0]?.id || '',
      ram: BASE_SLOT_OPTIONS.ram[0]?.id || '',
      storage: BASE_SLOT_OPTIONS.storage[0]?.id || '',
      case: BASE_SLOT_OPTIONS.case[0]?.id || '',
      psu: BASE_SLOT_OPTIONS.psu[0]?.id || '',
      os: BASE_SLOT_OPTIONS.os[0]?.id || ''
    }
  });

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const summary = useMemo(() => {
    if (reviewSummary) return reviewSummary;
    const total = prebuilts.length;
    const approvedCount = prebuilts.filter((p) => p.reviewStatus === 'approved').length;
    const pendingCount = prebuilts.filter((p) => !p.reviewStatus || p.reviewStatus === 'pending_review').length;
    const changesRequestedCount = prebuilts.filter((p) => p.reviewStatus === 'changes_requested').length;
    const rejectedCount = prebuilts.filter((p) => p.reviewStatus === 'rejected').length;
    const publishedCount = prebuilts.filter((p) => p.reviewStatus === 'approved' && p.published).length;
    return { total, approvedCount, pendingCount, changesRequestedCount, rejectedCount, publishedCount };
  }, [prebuilts, reviewSummary]);

  const filteredPrebuilts = useMemo(() => {
    return prebuilts.filter((pc) => {
      const status = pc.reviewStatus || 'approved';
      if (filterStatus !== 'all' && status !== filterStatus) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${pc.name} ${pc.categoryTier || pc.tier} ${pc.specsSummary?.cpu || ''} ${pc.specsSummary?.gpu || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [prebuilts, filterStatus, searchQuery]);

  const openReviewModal = (pc: any) => {
    setSelectedPc(pc);
    setReviewNotes(pc.reviewNotes || '');
    setChecklist({
      compatibilityVerified: Boolean(pc.reviewChecklist?.compatibilityVerified),
      pricingVerified: Boolean(pc.reviewChecklist?.pricingVerified),
      partsAvailabilityVerified: Boolean(pc.reviewChecklist?.partsAvailabilityVerified),
      photosVerified: Boolean(pc.reviewChecklist?.photosVerified)
    });
    setErrorMsg(null);
  };

  const handleReviewDecision = async (
    action: 'approve_publish' | 'request_changes' | 'reject_unpublish' | 'mark_pending'
  ) => {
    if (!selectedPc) return;
    setErrorMsg(null);
    setNotice(null);
    setSubmittingReview(true);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        message?: string;
        prebuilt?: any;
        error?: string;
      }>(`/api/admin/prebuilts/${encodeURIComponent(selectedPc.id)}/review`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          action,
          actorType: 'human_admin',
          reviewNotes,
          checklist
        })
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to update manual review decision');
      }
      if (data.prebuilt && isFirebaseAdminSignedIn()) {
        await syncPrebuiltReviewToFirestore(data.prebuilt);
      }
      setNotice(data.message || `Updated "${selectedPc.name}".`);
      setSelectedPc(null);
      await onPrebuiltsChanged();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to save review decision');
    } finally {
      setSubmittingReview(false);
    }
  };

  const handleCreateDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNotice(null);
    setCreatingDraft(true);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        message?: string;
        prebuilt?: any;
        error?: string;
      }>('/api/admin/prebuilts/draft', {
        method: 'POST',
        headers,
        body: JSON.stringify(draftForm)
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to stage new prebuilt draft');
      }
      if (data.prebuilt && isFirebaseAdminSignedIn()) {
        await syncPrebuiltReviewToFirestore(data.prebuilt);
      }
      setNotice(data.message || 'Staged draft prebuilt in Pending Review.');
      setShowDraftModal(false);
      setDraftForm((prev) => ({ ...prev, name: '', tagline: '' }));
      setFilterStatus('pending_review');
      await onPrebuiltsChanged();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to create prebuilt draft');
    } finally {
      setCreatingDraft(false);
    }
  };

  const handleDeleteDraft = async (pc: any) => {
    setErrorMsg(null);
    setNotice(null);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<{ success: boolean; error?: string }>(
        `/api/admin/prebuilts/draft/${encodeURIComponent(pc.id)}`,
        {
          method: 'DELETE',
          headers
        }
      );
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to delete draft');
      }
      setSelectedPc(null);
      setNotice(`Deleted custom draft "${pc.name}".`);
      await onPrebuiltsChanged();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not delete draft');
    }
  };

  const renderReviewBadge = (pc: any) => {
    const st = pc.reviewStatus || 'approved';
    const isLive = st === 'approved' && pc.published === true;
    if (isLive) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">
          <CheckCircle2 className="w-3 h-3" />
          Approved &amp; Live
        </span>
      );
    }
    if (st === 'changes_requested') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
          <Wrench className="w-3 h-3" />
          Changes Requested (Hidden)
        </span>
      );
    }
    if (st === 'rejected') {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
          <XCircle className="w-3 h-3" />
          Rejected / Unpublished
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-900 border border-sky-200">
        <Clock className="w-3 h-3" />
        Pending Manual Review
      </span>
    );
  };

  const renderCompatBadge = (compat?: any) => {
    if (!compat) return <span className="text-[11px] text-slate-400">Checked</span>;
    if (compat.status === 'RED') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800">
          <XCircle className="w-3 h-3" />
          Incompatible ({compat.estimatedWattage}W)
        </span>
      );
    }
    if (compat.status === 'YELLOW') {
      return (
        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-900">
          <AlertTriangle className="w-3 h-3" />
          Verify ({compat.estimatedWattage}W)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
        <ShieldCheck className="w-3 h-3" />
        Compatible ({compat.estimatedWattage}W)
      </span>
    );
  };

  return (
    <div className="space-y-4">
      {errorMsg && (
        <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={() => setErrorMsg(null)}>
            ✕
          </button>
        </div>
      )}

      {notice && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center justify-between gap-2">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice(null)}>
            ✕
          </button>
        </div>
      )}

      {/* Header & Manual-Only Policy Banner */}
      <div className="bg-white p-5 rounded-3xl border border-slate-200 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase tracking-wider bg-slate-900 text-amber-400 mb-1.5">
              <Lock className="w-3 h-3" />
              Manual Admin Approval Required
            </div>
            <h2 className="text-lg font-black text-slate-900 flex items-center gap-2">
              <FileCheck2 className="w-5 h-5 text-sky-600" />
              <span>Prebuilt PC Manual Review, Approval &amp; Monitor ({prebuilts.length})</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Review hardware compatibility, component pricing, stock status, and photos before publishing.
              Gemini AI and scheduled monitors never approve or auto-publish prebuilt systems.
            </p>
            {prebuiltSummary && (
              <div className="mt-1.5 text-[11px] font-semibold text-slate-600">
                {prebuiltSummary.lastCheckedAt
                  ? `Last Monitor Run: ${new Date(prebuiltSummary.lastCheckedAt).toLocaleString('en-AU')} · Monitor Alerts: ${prebuiltSummary.alertsCount ?? 0}`
                  : `Monitor Alerts: ${prebuiltSummary.alertsCount ?? 0}`}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowDraftModal(true)}
              className="px-3.5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Stage New Prebuilt Build</span>
            </button>
            <button
              type="button"
              disabled={runningPrebuiltMonitor}
              onClick={onRunPrebuiltMonitor}
              className="px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-bold text-xs flex items-center gap-2"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${runningPrebuiltMonitor ? 'animate-spin' : ''}`} />
              <span>{runningPrebuiltMonitor ? 'Running Monitor...' : 'Run Daily Monitor Now'}</span>
            </button>
          </div>
        </div>

        {/* Review Queue Filter Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                { id: 'all', label: 'All Builds', count: summary.total },
                { id: 'pending_review', label: 'Pending Review', count: summary.pendingCount },
                { id: 'approved', label: 'Approved & Live', count: summary.approvedCount },
                { id: 'changes_requested', label: 'Changes Requested', count: summary.changesRequestedCount },
                { id: 'rejected', label: 'Rejected / Hidden', count: summary.rejectedCount }
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setFilterStatus(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                  filterStatus === tab.id
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {tab.label} ({tab.count})
              </button>
            ))}
          </div>

          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter prebuilts by name, tier, CPU, GPU..."
            className="px-3 py-1.5 rounded-xl border border-slate-300 text-xs w-full sm:w-64 focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
        </div>
      </div>

      {/* Main Prebuilt Review Table */}
      <div className="overflow-x-auto bg-white rounded-3xl border border-slate-200 shadow-xs">
        <table className="w-full text-left text-xs text-slate-600">
          <thead className="bg-slate-50 text-slate-700 uppercase font-bold text-[10px] border-b border-slate-200">
            <tr>
              <th className="p-3.5">System &amp; Tier</th>
              <th className="p-3.5">Pricing (Parts / Assembled)</th>
              <th className="p-3.5">Compatibility &amp; Monitor</th>
              <th className="p-3.5">Manual Review Status</th>
              <th className="p-3.5">Last Reviewer &amp; Notes</th>
              <th className="p-3.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredPrebuilts.map((pc: any) => {
              const breakdown = getPrebuiltPricingBreakdown(pc.basePrice);
              const statusLabel = pc.pricingStatus || 'Recently verified';
              return (
                <tr key={pc.id} className="hover:bg-slate-50/70 align-top">
                  <td className="p-3.5">
                    <div className="flex items-start gap-2.5">
                      {pc.image && (
                        <img
                          src={pc.image}
                          alt={pc.name}
                          className="w-10 h-10 rounded-lg object-contain bg-slate-50 border border-slate-200 shrink-0"
                        />
                      )}
                      <div>
                        <div className="font-bold text-slate-900 flex items-center gap-1.5">
                          <span>{pc.name}</span>
                          {pc.isCustomDraft && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[9px] font-black uppercase">
                              Draft
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500">{pc.categoryTier || pc.tier}</div>
                        <div className="text-[10px] text-slate-400 truncate max-w-[220px]">
                          {pc.specsSummary?.cpu} · {pc.specsSummary?.gpu}
                        </div>
                      </div>
                    </div>
                  </td>

                  <td className="p-3.5 font-mono">
                    <div className="text-slate-600">{formatAud(breakdown.partsSubtotal)} parts</div>
                    <div className="font-black text-slate-900">{formatAud(breakdown.assembledMaxPrice)} built</div>
                  </td>

                  <td className="p-3.5 space-y-1.5">
                    <div>{renderCompatBadge(pc.compatibilitySummary)}</div>
                    <div>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          statusLabel === 'Needs manual review'
                            ? 'bg-amber-100 text-amber-900'
                            : statusLabel === 'Unavailable'
                            ? 'bg-rose-100 text-rose-800'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {statusLabel}
                      </span>
                    </div>
                    {Array.isArray(pc.swapSuggestions) && pc.swapSuggestions.length > 0 && (
                      <div className="text-[10px] text-amber-800 font-semibold">
                        {pc.swapSuggestions.length} suggested swap(s)
                      </div>
                    )}
                  </td>

                  <td className="p-3.5 space-y-1">
                    <div>{renderReviewBadge(pc)}</div>
                    <div className="text-[10px] text-slate-500">
                      {pc.published ? 'Visible on customer store' : 'Hidden from public catalog & checkout'}
                    </div>
                  </td>

                  <td className="p-3.5 max-w-[230px] space-y-1 text-[11px]">
                    <div className="font-semibold text-slate-800 truncate">
                      {pc.reviewedBy || 'Awaiting Admin'}
                    </div>
                    {pc.reviewedAt && (
                      <div className="text-[10px] text-slate-400">
                        {new Date(pc.reviewedAt).toLocaleString('en-AU')}
                      </div>
                    )}
                    {pc.reviewNotes && (
                      <div className="text-slate-600 line-clamp-2 italic">“{pc.reviewNotes}”</div>
                    )}
                  </td>

                  <td className="p-3.5 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => openReviewModal(pc)}
                      className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-bold text-xs inline-flex items-center gap-1.5"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Review &amp; Decide</span>
                    </button>
                  </td>
                </tr>
              );
            })}
            {filteredPrebuilts.length === 0 && (
              <tr>
                <td colSpan={6} className="p-8 text-center text-slate-400">
                  No prebuilt PCs match the selected filter.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Monitor History */}
      {prebuiltHistory.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 p-4 space-y-2 text-xs">
          <div className="font-bold text-slate-900">Recent Daily Monitor Snapshots (Advisory Only — Never Auto-Approves)</div>
          <div className="divide-y divide-slate-100">
            {prebuiltHistory.slice(0, 5).map((snap: any, i: number) => (
              <div key={i} className="py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-mono text-slate-700">{new Date(snap.checkedAt).toLocaleString('en-AU')}</span>
                <span className="text-slate-600">{snap.triggerSource} · {snap.totalPrebuilts ?? prebuilts.length} models</span>
                <span className="font-bold text-slate-900">Alerts: {snap.alertsCount ?? 0}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* MANUAL PREBUILT REVIEW MODAL */}
      {selectedPc && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-3xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  {renderReviewBadge(selectedPc)}
                  {renderCompatBadge(selectedPc.compatibilitySummary)}
                </div>
                <h3 className="text-xl font-black text-slate-900">{selectedPc.name}</h3>
                <p className="text-xs text-slate-500 mt-0.5">{selectedPc.tagline}</p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedPc(null)}
                className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-600"
                aria-label="Close review modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Pricing & Compatibility Overview */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-500">Parts Subtotal</div>
                <div className="font-mono font-bold text-base text-slate-900">{formatAud(selectedPc.basePrice)}</div>
              </div>
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-500">Full Assembled Price</div>
                <div className="font-mono font-black text-base text-slate-900">
                  {formatAud((selectedPc.basePrice || 0) + 250)}
                </div>
              </div>
              <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200">
                <div className="text-[10px] font-bold uppercase text-slate-500">Estimated Draw / PSU</div>
                <div className="font-bold text-slate-900">
                  ~{selectedPc.compatibilitySummary?.estimatedWattage || 350}W /{' '}
                  {selectedPc.compatibilitySummary?.recommendedPsuWattage || 650}W rec.
                </div>
              </div>
            </div>

            {/* Component List */}
            <div className="space-y-2">
              <div className="text-xs font-black text-slate-900">Component Breakdown ({(selectedPc.components || []).length} items)</div>
              <div className="border border-slate-200 rounded-2xl divide-y divide-slate-100 text-xs max-h-56 overflow-y-auto">
                {(selectedPc.components || []).map((c: any, idx: number) => (
                  <div key={idx} className="p-2.5 flex items-center justify-between gap-2">
                    <div>
                      <span className="text-[10px] font-bold uppercase text-slate-500 mr-2">{c.category}</span>
                      <span className="font-semibold text-slate-900">{c.name}</span>
                    </div>
                    <span className="font-mono font-bold text-slate-800 shrink-0">
                      {c.price === 0 ? 'Included' : formatAud(c.price)}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Compatibility & Swap Notices */}
            {Array.isArray(selectedPc.compatibilitySummary?.issues) &&
              selectedPc.compatibilitySummary.issues.filter((i: any) => i.status !== 'pass').length > 0 && (
                <div className="p-3.5 rounded-2xl bg-amber-50 border border-amber-200 text-xs space-y-1">
                  <div className="font-bold text-amber-900">Compatibility Checks Requiring Attention:</div>
                  {selectedPc.compatibilitySummary.issues
                    .filter((i: any) => i.status !== 'pass')
                    .map((i: any, idx: number) => (
                      <div key={idx} className="text-amber-800">
                        • [{i.status.toUpperCase()}] {i.category}: {i.detail}
                      </div>
                    ))}
                </div>
              )}

            {/* Manual Verification Checklist */}
            <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-2.5 text-xs">
              <div className="font-black text-slate-900">Manual Administrator Verification Checklist</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[
                  { key: 'compatibilityVerified', label: 'Hardware socket, RAM, clearance & PSU verified' },
                  { key: 'pricingVerified', label: 'Component subtotal & AU$250 assembly total verified' },
                  { key: 'partsAvailabilityVerified', label: 'Centre Com stock availability confirmed' },
                  { key: 'photosVerified', label: 'Product image verified against exact chassis/model' }
                ].map((item) => (
                  <label key={item.key} className="flex items-start gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean((checklist as any)[item.key])}
                      onChange={(e) =>
                        setChecklist((prev) => ({ ...prev, [item.key]: e.target.checked }))
                      }
                      className="mt-0.5 rounded border-slate-300 text-amber-500"
                    />
                    <span className="text-slate-700">{item.label}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Admin Notes */}
            <div className="space-y-1.5 text-xs">
              <label htmlFor="prebuilt-review-notes" className="font-bold text-slate-800 block">
                Manual Review Notes (Recorded in Audit Log)
              </label>
              <textarea
                id="prebuilt-review-notes"
                rows={3}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder="Document component verification, swap justification, or why this build was held/rejected..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 text-xs focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>

            {/* Decision Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={submittingReview}
                  onClick={() => handleReviewDecision('approve_publish')}
                  className="px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-bold text-xs flex items-center gap-1.5"
                >
                  {submittingReview ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                  <span>Approve &amp; Publish</span>
                </button>
                <button
                  type="button"
                  disabled={submittingReview}
                  onClick={() => handleReviewDecision('request_changes')}
                  className="px-3.5 py-2.5 rounded-xl bg-amber-100 hover:bg-amber-200 disabled:opacity-50 text-amber-900 font-bold text-xs flex items-center gap-1.5"
                >
                  <Wrench className="w-3.5 h-3.5" />
                  <span>Hold / Request Changes</span>
                </button>
                <button
                  type="button"
                  disabled={submittingReview}
                  onClick={() => handleReviewDecision('reject_unpublish')}
                  className="px-3.5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-bold text-xs flex items-center gap-1.5"
                >
                  <XCircle className="w-3.5 h-3.5" />
                  <span>Reject / Unpublish</span>
                </button>
                <button
                  type="button"
                  disabled={submittingReview}
                  onClick={() => handleReviewDecision('mark_pending')}
                  className="px-3 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-700 font-bold text-xs"
                >
                  Mark Pending Review
                </button>
              </div>

              {selectedPc.isCustomDraft && (
                <button
                  type="button"
                  onClick={() => handleDeleteDraft(selectedPc)}
                  className="px-3 py-2 rounded-xl text-rose-700 hover:bg-rose-50 font-bold text-xs flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Draft</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* STAGE NEW PREBUILT DRAFT MODAL */}
      {showDraftModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <form
            onSubmit={handleCreateDraft}
            className="bg-white rounded-3xl border border-slate-200 max-w-2xl w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 shadow-2xl text-xs"
          >
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-lg font-black text-slate-900 flex items-center gap-2">
                  <Cpu className="w-4 h-4 text-amber-500" />
                  <span>Stage New Prebuilt PC Draft (Starts Pending Review)</span>
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  New drafts always remain hidden from customers until you manually review and approve them.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowDraftModal(false)}
                className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="font-bold text-slate-700 block mb-1">System Name *</label>
                <input
                  required
                  value={draftForm.name}
                  onChange={(e) => setDraftForm((p) => ({ ...p, name: e.target.value }))}
                  placeholder="e.g. QTR Creator Pro 14700K"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300"
                />
              </div>
              <div>
                <label className="font-bold text-slate-700 block mb-1">Tagline</label>
                <input
                  value={draftForm.tagline}
                  onChange={(e) => setDraftForm((p) => ({ ...p, tagline: e.target.value }))}
                  placeholder="Short one-line workload summary"
                  className="w-full px-3 py-2 rounded-xl border border-slate-300"
                />
              </div>
              <div>
                <label className="font-bold text-slate-700 block mb-1">Tier</label>
                <select
                  value={draftForm.categoryTier}
                  onChange={(e) => setDraftForm((p) => ({ ...p, categoryTier: e.target.value as any }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white"
                >
                  <option value="Budget">Budget</option>
                  <option value="Mid-range">Mid-range</option>
                  <option value="High performance">High performance</option>
                  <option value="Specialist">Specialist</option>
                </select>
              </div>
              <div>
                <label className="font-bold text-slate-700 block mb-1">Target Resolution</label>
                <select
                  value={draftForm.resolution}
                  onChange={(e) => setDraftForm((p) => ({ ...p, resolution: e.target.value as any }))}
                  className="w-full px-3 py-2 rounded-xl border border-slate-300 bg-white"
                >
                  <option value="1080p">1080p</option>
                  <option value="1440p">1440p</option>
                  <option value="1440p high refresh / 4K">1440p high refresh / 4K</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              {(Object.keys(slotOptions) as Array<keyof typeof slotOptions>).map((slot) => (
                <div key={slot}>
                  <label className="font-bold text-slate-700 uppercase text-[10px] block mb-1">{slot}</label>
                  <select
                    value={draftForm.partIds[slot]}
                    onChange={(e) =>
                      setDraftForm((p) => ({
                        ...p,
                        partIds: { ...p.partIds, [slot]: e.target.value }
                      }))
                    }
                    className="w-full px-2.5 py-2 rounded-xl border border-slate-300 bg-white text-xs"
                  >
                    {slotOptions[slot].map((part) => (
                      <option key={part.id} value={part.id}>
                        {part.name} ({formatAud(part.price)})
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setShowDraftModal(false)}
                className="px-4 py-2 rounded-xl bg-slate-100 text-slate-700 font-bold"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={creatingDraft || !draftForm.name.trim()}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-bold flex items-center gap-1.5"
              >
                {creatingDraft && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save as Pending Review</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
