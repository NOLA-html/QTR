import React, { useState, useEffect } from 'react';
import {
  X,
  Loader2,
  Mail,
  Send,
  Plus,
  Trash2,
  CheckCircle2,
  AlertCircle,
  PhoneCall,
  Package,
  Truck,
  FileText,
  Lock
} from 'lucide-react';
import { REPAIR_STAGES, normalizeRepairStage } from '../../server/orderLogic.ts';
import { getAdminAuthHeaders } from '../utils/adminAuthHeaders.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import { formatAud } from '../utils/pricing.ts';
import { getGmailAccessToken, getGmailAccountEmail } from '../utils/googleAuth.ts';
import { sendGmailMessage } from '../utils/gmailService.ts';
import {
  ADMIN_EMAIL,
  updateRepairInFirestoreAdmin
} from '../utils/firestoreSync.ts';

interface RepairPartItem {
  id?: string;
  name: string;
  status: 'Pending' | 'Ordered' | 'Received' | 'Cancelled';
  eta?: string;
}

interface AdminRepairOperationsModalProps {
  repair: any | null;
  onClose: () => void;
  onUpdated: () => Promise<void> | void;
  onRequireGmailConnect?: () => void;
}

export const AdminRepairOperationsModal: React.FC<AdminRepairOperationsModalProps> = ({
  repair,
  onClose,
  onUpdated,
  onRequireGmailConnect
}) => {
  const [status, setStatus] = useState('Received');
  const [technicianNotes, setTechnicianNotes] = useState('');
  const [privateAdminNotes, setPrivateAdminNotes] = useState('');
  const [newCustomerUpdate, setNewCustomerUpdate] = useState('');
  const [callbackScheduledAt, setCallbackScheduledAt] = useState('');
  const [estimatedCompletion, setEstimatedCompletion] = useState('');

  // Repair quote state
  const [quoteEnabled, setQuoteEnabled] = useState(false);
  const [quoteAmount, setQuoteAmount] = useState('');
  const [quoteSummary, setQuoteSummary] = useState('');
  const [quoteStatus, setQuoteStatus] = useState<'pending' | 'sent' | 'approved' | 'declined'>('pending');

  // Parts required
  const [partsRequired, setPartsRequired] = useState<RepairPartItem[]>([]);
  const [newPartName, setNewPartName] = useState('');
  const [newPartStatus, setNewPartStatus] = useState<RepairPartItem['status']>('Pending');
  const [newPartEta, setNewPartEta] = useState('');

  // Collection details
  const [collectionMethod, setCollectionMethod] = useState<'Pending' | 'Workshop Collection' | 'Courier Return'>('Pending');
  const [collectionLocation, setCollectionLocation] = useState('25 Emma St, Caulfield South VIC 3162');
  const [collectionWindow, setCollectionWindow] = useState('');
  const [collectionTracking, setCollectionTracking] = useState('');
  const [collectionNotes, setCollectionNotes] = useState('');

  // Saving & feedback
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Email preview + explicit confirmation
  const [emailKind, setEmailKind] = useState<'confirmation' | 'status_update' | null>(null);
  const [emailSubject, setEmailSubject] = useState('');
  const [emailBody, setEmailBody] = useState('');
  const [allowResend, setAllowResend] = useState(false);
  const [sendingEmail, setSendingEmail] = useState(false);

  useEffect(() => {
    if (!repair) return;
    setStatus(normalizeRepairStage(repair.status));
    setTechnicianNotes(repair.technicianNotes || '');
    setPrivateAdminNotes(repair.privateAdminNotes || '');
    setNewCustomerUpdate('');
    setCallbackScheduledAt(repair.callbackScheduledAt || '');
    setEstimatedCompletion(repair.estimatedCompletion || '');

    if (repair.repairQuote) {
      setQuoteEnabled(true);
      setQuoteAmount(String(repair.repairQuote.amountAUD ?? ''));
      setQuoteSummary(repair.repairQuote.summary || '');
      setQuoteStatus(repair.repairQuote.status || 'pending');
    } else {
      setQuoteEnabled(false);
      setQuoteAmount('');
      setQuoteSummary('');
      setQuoteStatus('pending');
    }

    setPartsRequired(Array.isArray(repair.partsRequired) ? repair.partsRequired : []);

    const cd = repair.collectionDetails || {};
    setCollectionMethod(cd.method || 'Pending');
    setCollectionLocation(cd.location || '25 Emma St, Caulfield South VIC 3162');
    setCollectionWindow(cd.readyWindow || '');
    setCollectionTracking(cd.trackingNumber || '');
    setCollectionNotes(cd.notes || '');

    setErrorMsg(null);
    setSuccessMsg(null);
    setEmailKind(null);
    setAllowResend(false);
  }, [repair]);

  if (!repair) return null;

  const handleAddPart = () => {
    if (!newPartName.trim()) return;
    setPartsRequired((prev) => [
      ...prev,
      {
        id: `rpart-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        name: newPartName.trim(),
        status: newPartStatus,
        eta: newPartEta.trim() || undefined
      }
    ]);
    setNewPartName('');
    setNewPartEta('');
    setNewPartStatus('Pending');
  };

  const handleSaveRepair = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const headers = await getAdminAuthHeaders(true);
      const payload: any = {
        status,
        technicianNotes,
        privateAdminNotes,
        callbackScheduledAt: callbackScheduledAt.trim() || null,
        estimatedCompletion: estimatedCompletion.trim() || null,
        partsRequired,
        collectionDetails: {
          method: collectionMethod,
          location: collectionLocation.trim() || undefined,
          readyWindow: collectionWindow.trim() || undefined,
          trackingNumber: collectionTracking.trim() || undefined,
          notes: collectionNotes.trim() || undefined
        }
      };

      if (newCustomerUpdate.trim()) {
        payload.newCustomerUpdate = newCustomerUpdate.trim();
      }

      if (quoteEnabled && Number(quoteAmount) > 0) {
        payload.repairQuote = {
          ...(repair.repairQuote || {}),
          amountAUD: Number(quoteAmount),
          summary: quoteSummary.trim() || 'Diagnostic and repair estimate',
          status: quoteStatus
        };
      } else if (!quoteEnabled) {
        payload.repairQuote = null;
      }

      const { ok, data, error } = await safeFetchJson<any>(`/api/admin/repairs/${encodeURIComponent(repair.id)}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify(payload)
      });

      if (!ok || !data?.success) {
        setErrorMsg(error || data?.error || 'Failed to update repair record');
        return;
      }

      await updateRepairInFirestoreAdmin(repair, data.repair || payload);

      setNewCustomerUpdate('');
      setSuccessMsg('Repair ticket updated cleanly.');
      if (data.statusUpdateEmailDraft) {
        setEmailKind('status_update');
        setEmailSubject(data.statusUpdateEmailDraft.subject);
        setEmailBody(data.statusUpdateEmailDraft.body);
        setAllowResend(false);
      }
      await onUpdated();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error updating repair ticket');
    } finally {
      setSaving(false);
    }
  };

  const openConfirmationEmailDraft = () => {
    const trackingUrl =
      repair.confirmationEmail?.trackingUrl ||
      `${window.location.origin}/track?ref=${encodeURIComponent(repair.referenceNumber)}`;
    setEmailKind('confirmation');
    setEmailSubject(repair.confirmationEmail?.subject || 'QTR — Your Repair Request Has Been Received');
    setEmailBody(
      repair.confirmationEmail?.body ||
        `Hello ${repair.customerName},\n\nThank you for submitting your repair request with Qwick Tech Repairs (QTR).\n\nRepair Reference: ${repair.referenceNumber}\nDevice: ${repair.deviceType} — ${repair.manufacturerAndModel}\nIssue: ${repair.repairCategory}\nStatus: Received\n\nTrack your repair anytime:\n${trackingUrl.startsWith('http') ? trackingUrl : `${window.location.origin}${trackingUrl}`}\n\nRegards,\nQwick Tech Repairs (QTR)\n25 Emma St, Caulfield South VIC 3162\n0493 711 832`
    );
    setAllowResend(false);
  };

  const openStatusEmailDraft = () => {
    const trackingUrl = `${window.location.origin}/track?ref=${encodeURIComponent(repair.referenceNumber)}`;
    setEmailKind('status_update');
    setEmailSubject(`QTR Repair Update (${repair.referenceNumber}): ${status}`);
    setEmailBody(
      `Hi ${repair.customerName},\n\nThe status of your repair request (${repair.referenceNumber}) has been updated to: ${status}.${
        technicianNotes.trim() ? `\n\nWorkshop update:\n${technicianNotes.trim()}` : ''
      }\n\nYou can track live progress anytime at:\n${trackingUrl}\n\nRegards,\nQwick Tech Repairs (QTR)\n25 Emma St, Caulfield South VIC 3162\n0493 711 832`
    );
    setAllowResend(false);
  };

  const alreadySentForKind =
    emailKind === 'confirmation'
      ? repair.confirmationEmail?.status === 'sent'
      : emailKind === 'status_update'
      ? Array.isArray(repair.confirmationEmail?.notifiedStatuses) &&
        repair.confirmationEmail.notifiedStatuses.includes(status)
      : false;

  const handleConfirmSendRepairEmail = async () => {
    if (!emailKind) return;
    if (alreadySentForKind && !allowResend) {
      setErrorMsg('Duplicate protection: tick "Allow resend" to intentionally send this email again.');
      return;
    }

    setSendingEmail(true);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      const token = getGmailAccessToken();
      const fromAccount = getGmailAccountEmail() || ADMIN_EMAIL;
      const sendRes = await sendGmailMessage({
        accessToken: token || '',
        to: repair.email,
        subject: emailSubject,
        bodyText: emailBody,
        fromEmail: fromAccount,
        replyTo: ADMIN_EMAIL
      });

      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<any>(
        `/api/admin/repairs/${encodeURIComponent(repair.id)}/email-log`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            kind: emailKind,
            status: sendRes.success ? 'sent' : 'failed',
            gmailMessageId: sendRes.messageId || undefined,
            errorMessage: sendRes.error || undefined,
            subject: emailSubject,
            body: emailBody,
            resend: allowResend
          })
        }
      );

      if (!ok || !data?.success) {
        setErrorMsg(error || data?.error || 'Could not log Gmail dispatch');
        return;
      }

      await updateRepairInFirestoreAdmin(repair, {
        ...(data.repair || {}),
        confirmationEmailStatus: sendRes.success ? 'sent' : 'failed'
      });

      await onUpdated();

      if (sendRes.success) {
        setSuccessMsg(`Gmail ${emailKind === 'confirmation' ? 'confirmation' : 'status update'} sent to ${repair.email}.`);
        setEmailKind(null);
      } else {
        setErrorMsg(sendRes.error || 'Gmail send failed — logged for retry. Connect Gmail OAuth if needed.');
        if (!token && onRequireGmailConnect) {
          onRequireGmailConnect();
        }
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Error sending repair email');
    } finally {
      setSendingEmail(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/75 backdrop-blur-sm">
      <div className="bg-white rounded-3xl max-w-3xl w-full p-6 shadow-2xl border border-slate-200 flex flex-col max-h-[92vh] text-xs">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-100 pb-3 shrink-0">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-black text-amber-600">{repair.referenceNumber}</span>
              <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-bold text-[10px]">
                {repair.serviceSpeed || 'Standard'}
              </span>
              {repair.preferredContactMethod && (
                <span className="px-2 py-0.5 rounded bg-sky-50 text-sky-800 font-bold text-[10px]">
                  Prefers {repair.preferredContactMethod}
                </span>
              )}
              {repair.smsOptIn && (
                <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 font-bold text-[10px]">
                  SMS Opt-In
                </span>
              )}
            </div>
            <h3 className="text-base font-black text-slate-900 mt-1">
              {repair.customerName} — {repair.manufacturerAndModel}
            </h3>
            <p className="text-[11px] text-slate-500">
              {repair.email} · {repair.phone || 'No phone'} · {repair.deviceType} ({repair.operatingSystem})
            </p>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700 p-1">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto py-4 space-y-5 pr-1">
          {errorMsg && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
          {successMsg && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Customer Problem Summary */}
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1.5">
            <div className="font-bold text-slate-800">
              Reported Fault ({repair.repairCategory} · Turns on: {repair.turnsOn})
            </div>
            <p className="text-slate-700 whitespace-pre-line leading-relaxed">{repair.problemDescription}</p>
          </div>

          <form id="repair-ops-form" onSubmit={handleSaveRepair} className="space-y-4">
            {/* Stage, Estimated Completion & Callback */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">8-Stage Repair Workflow Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value)}
                  className="w-full p-2.5 border border-slate-300 rounded-xl bg-white font-semibold"
                >
                  {REPAIR_STAGES.map((st) => (
                    <option key={st} value={st}>
                      {st}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1">Estimated Completion</label>
                <input
                  type="text"
                  value={estimatedCompletion}
                  onChange={(e) => setEstimatedCompletion(e.target.value)}
                  placeholder="e.g. Fri 4:00 PM / 2 business days"
                  className="w-full p-2.5 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                  <PhoneCall className="w-3.5 h-3.5 text-amber-600" />
                  <span>Scheduled Callback</span>
                </label>
                <input
                  type="text"
                  value={callbackScheduledAt}
                  onChange={(e) => setCallbackScheduledAt(e.target.value)}
                  placeholder="e.g. Tomorrow 10:30 AM Melbourne time"
                  className="w-full p-2.5 border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            {/* Public Technician Notes & Customer Update */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  Customer-Visible Technician Notes
                </label>
                <textarea
                  rows={3}
                  value={technicianNotes}
                  onChange={(e) => setTechnicianNotes(e.target.value)}
                  placeholder="Visible on customer tracking page..."
                  className="w-full p-2.5 border border-slate-300 rounded-xl"
                />
              </div>
              <div>
                <label className="block font-bold text-slate-700 mb-1 flex items-center gap-1">
                  <Lock className="w-3 h-3 text-rose-600" />
                  <span>Private Admin Notes (Never Exposed to Customer)</span>
                </label>
                <textarea
                  rows={3}
                  value={privateAdminNotes}
                  onChange={(e) => setPrivateAdminNotes(e.target.value)}
                  placeholder="Internal supplier notes, bench margins, diagnostic warnings..."
                  className="w-full p-2.5 border border-rose-200 bg-rose-50/30 rounded-xl"
                />
              </div>
            </div>

            {/* Append Customer Timeline Update */}
            <div>
              <label className="block font-bold text-slate-700 mb-1">
                Post New Public Timeline Update (Optional)
              </label>
              <input
                type="text"
                value={newCustomerUpdate}
                onChange={(e) => setNewCustomerUpdate(e.target.value)}
                placeholder="e.g. Replaced thermal paste and verified motherboard VRM stability under load."
                className="w-full p-2.5 border border-slate-300 rounded-xl"
              />
              {Array.isArray(repair.customerUpdates) && repair.customerUpdates.length > 0 && (
                <div className="mt-2 space-y-1 max-h-24 overflow-y-auto rounded-xl bg-slate-50 border border-slate-200 p-2.5">
                  {repair.customerUpdates.map((u: any) => (
                    <div key={u.id} className="text-[11px] text-slate-700 flex items-center justify-between gap-2">
                      <span>• {u.message}</span>
                      <span className="text-[10px] text-slate-400 shrink-0">
                        {new Date(u.timestamp).toLocaleString('en-AU')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Repair Quote Editor */}
            <div className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 space-y-3">
              <div className="flex items-center justify-between">
                <div className="font-bold text-slate-900 flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-amber-600" />
                  <span>Customer Repair Quote (AUD)</span>
                </div>
                <label className="flex items-center gap-2 font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={quoteEnabled}
                    onChange={(e) => setQuoteEnabled(e.target.checked)}
                    className="h-4 w-4 accent-amber-500"
                  />
                  <span>Attach Quote for Customer Approval</span>
                </label>
              </div>
              {quoteEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div>
                    <span className="text-[10px] text-slate-500 font-bold">Amount (AUD incl. GST)</span>
                    <input
                      type="number"
                      step="0.01"
                      min="1"
                      value={quoteAmount}
                      onChange={(e) => setQuoteAmount(e.target.value)}
                      placeholder="189.00"
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-xl font-mono bg-white"
                    />
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 font-bold">Quote Status</span>
                    <select
                      value={quoteStatus}
                      onChange={(e) => setQuoteStatus(e.target.value as any)}
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white font-semibold"
                    >
                      <option value="pending">Pending</option>
                      <option value="sent">Sent to Customer (Actionable)</option>
                      <option value="approved">Approved</option>
                      <option value="declined">Declined</option>
                    </select>
                  </div>
                  <div>
                    <span className="text-[10px] text-slate-500 font-bold">Scope Summary</span>
                    <input
                      type="text"
                      value={quoteSummary}
                      onChange={(e) => setQuoteSummary(e.target.value)}
                      placeholder="e.g. Labour + NVMe SSD replacement"
                      className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white"
                    />
                  </div>
                </div>
              )}
              {repair.repairQuote?.customerDecisionNote && (
                <div className="text-[11px] text-slate-700 bg-white p-2 rounded-lg border border-slate-200">
                  <strong>Customer decision note:</strong> {repair.repairQuote.customerDecisionNote}
                </div>
              )}
            </div>

            {/* Parts Required */}
            <div className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 space-y-2.5">
              <div className="font-bold text-slate-900 flex items-center gap-1.5">
                <Package className="w-3.5 h-3.5 text-amber-600" />
                <span>Parts Required</span>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  type="text"
                  value={newPartName}
                  onChange={(e) => setNewPartName(e.target.value)}
                  placeholder="Part name / SKU..."
                  className="flex-1 min-w-[160px] px-2.5 py-1.5 border border-slate-300 rounded-xl bg-white"
                />
                <select
                  value={newPartStatus}
                  onChange={(e) => setNewPartStatus(e.target.value as any)}
                  className="px-2.5 py-1.5 border border-slate-300 rounded-xl bg-white"
                >
                  <option value="Pending">Pending</option>
                  <option value="Ordered">Ordered</option>
                  <option value="Received">Received</option>
                  <option value="Cancelled">Cancelled</option>
                </select>
                <input
                  type="text"
                  value={newPartEta}
                  onChange={(e) => setNewPartEta(e.target.value)}
                  placeholder="ETA (optional)"
                  className="w-28 px-2.5 py-1.5 border border-slate-300 rounded-xl bg-white"
                />
                <button
                  type="button"
                  onClick={handleAddPart}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 text-amber-400 font-bold flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Add</span>
                </button>
              </div>
              {partsRequired.length > 0 && (
                <div className="space-y-1.5">
                  {partsRequired.map((part, idx) => (
                    <div
                      key={part.id || idx}
                      className="flex flex-wrap items-center justify-between gap-2 bg-white px-3 py-2 rounded-xl border border-slate-200"
                    >
                      <span className="font-semibold text-slate-900">{part.name}</span>
                      <div className="flex items-center gap-2">
                        <select
                          value={part.status}
                          onChange={(e) => {
                            const next = [...partsRequired];
                            next[idx] = { ...next[idx], status: e.target.value as any };
                            setPartsRequired(next);
                          }}
                          className="px-2 py-1 border border-slate-300 rounded-lg bg-white text-[11px]"
                        >
                          <option value="Pending">Pending</option>
                          <option value="Ordered">Ordered</option>
                          <option value="Received">Received</option>
                          <option value="Cancelled">Cancelled</option>
                        </select>
                        {part.eta && <span className="text-[10px] text-slate-500">ETA: {part.eta}</span>}
                        <button
                          type="button"
                          onClick={() => setPartsRequired((prev) => prev.filter((_, i) => i !== idx))}
                          className="text-rose-500 hover:text-rose-700 p-1"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Collection / Return Details */}
            <div className="p-3.5 rounded-2xl border border-slate-200 bg-slate-50 space-y-2.5">
              <div className="font-bold text-slate-900 flex items-center gap-1.5">
                <Truck className="w-3.5 h-3.5 text-amber-600" />
                <span>Collection / Courier Return Details</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <select
                  value={collectionMethod}
                  onChange={(e) => setCollectionMethod(e.target.value as any)}
                  className="px-2.5 py-2 border border-slate-300 rounded-xl bg-white font-semibold"
                >
                  <option value="Pending">Pending</option>
                  <option value="Workshop Collection">Workshop Collection</option>
                  <option value="Courier Return">Courier Return</option>
                </select>
                <input
                  type="text"
                  value={collectionLocation}
                  onChange={(e) => setCollectionLocation(e.target.value)}
                  placeholder="Collection address / location"
                  className="px-2.5 py-2 border border-slate-300 rounded-xl bg-white"
                />
                <input
                  type="text"
                  value={collectionWindow}
                  onChange={(e) => setCollectionWindow(e.target.value)}
                  placeholder="Ready window (e.g. Mon–Fri 9am–5pm)"
                  className="px-2.5 py-2 border border-slate-300 rounded-xl bg-white"
                />
                <input
                  type="text"
                  value={collectionTracking}
                  onChange={(e) => setCollectionTracking(e.target.value)}
                  placeholder="Courier tracking # (if courier return)"
                  className="px-2.5 py-2 border border-slate-300 rounded-xl bg-white font-mono"
                />
              </div>
              <input
                type="text"
                value={collectionNotes}
                onChange={(e) => setCollectionNotes(e.target.value)}
                placeholder="Handover / ID / balance payment instructions..."
                className="w-full px-2.5 py-2 border border-slate-300 rounded-xl bg-white"
              />
            </div>
          </form>

          {/* Gmail Repair Notifications (Confirmation & Status Update + Duplicate Guard) */}
          <div className="p-4 rounded-2xl border border-amber-300 bg-amber-50/50 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-bold text-slate-900 flex items-center gap-1.5">
                  <Mail className="w-4 h-4 text-amber-600" />
                  <span>Repair Gmail Notifications</span>
                </div>
                <div className="text-[11px] text-slate-600 mt-0.5">
                  Confirmation status:{' '}
                  <strong className="uppercase">{repair.confirmationEmail?.status || 'pending'}</strong>
                  {repair.confirmationEmail?.notifiedStatuses?.length > 0 && (
                    <> · Notified stages: {repair.confirmationEmail.notifiedStatuses.join(', ')}</>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={openConfirmationEmailDraft}
                  className="px-3 py-1.5 rounded-xl bg-white border border-slate-300 hover:bg-slate-100 text-slate-800 font-bold"
                >
                  {repair.confirmationEmail?.status === 'sent' ? 'Resend Confirmation' : 'Send Confirmation Email'}
                </button>
                <button
                  type="button"
                  onClick={openStatusEmailDraft}
                  className="px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-black text-amber-400 font-bold"
                >
                  Draft Status Update Email
                </button>
              </div>
            </div>

            {emailKind && (
              <div className="p-3.5 rounded-2xl bg-white border border-slate-200 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-900">
                    Preview {emailKind === 'confirmation' ? 'Confirmation Email' : `Status Update (${status})`} to {repair.email}
                  </span>
                  <button type="button" onClick={() => setEmailKind(null)} className="text-slate-400 hover:text-slate-700">
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <input
                  type="text"
                  value={emailSubject}
                  onChange={(e) => setEmailSubject(e.target.value)}
                  className="w-full px-3 py-1.5 border border-slate-300 rounded-xl font-semibold"
                />
                <textarea
                  rows={5}
                  value={emailBody}
                  onChange={(e) => setEmailBody(e.target.value)}
                  className="w-full p-2.5 border border-slate-300 rounded-xl"
                />
                {alreadySentForKind && (
                  <label className="flex items-center gap-2 text-amber-800 font-bold bg-amber-50 p-2 rounded-xl border border-amber-200">
                    <input
                      type="checkbox"
                      checked={allowResend}
                      onChange={(e) => setAllowResend(e.target.checked)}
                      className="h-4 w-4 accent-amber-600"
                    />
                    <span>Duplicate protection: this email was already sent. Tick to confirm resend.</span>
                  </label>
                )}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setEmailKind(null)}
                    className="px-3 py-1.5 text-slate-600 font-semibold"
                  >
                    Cancel Draft
                  </button>
                  <button
                    type="button"
                    disabled={sendingEmail || (alreadySentForKind && !allowResend)}
                    onClick={handleConfirmSendRepairEmail}
                    className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-black flex items-center gap-1.5"
                  >
                    {sendingEmail ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                    <span>{sendingEmail ? 'Sending...' : 'Confirm & Send via Gmail'}</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 pt-3 border-t border-slate-100 shrink-0">
          <div className="text-[11px] text-slate-500">
            {repair.repairQuote?.amountAUD ? `Active Quote: ${formatAud(repair.repairQuote.amountAUD)} (${repair.repairQuote.status})` : 'No quote attached'}
          </div>
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 font-bold text-slate-600 hover:text-slate-800">
              Close
            </button>
            <button
              type="submit"
              form="repair-ops-form"
              disabled={saving}
              className="px-5 py-2.5 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-black flex items-center gap-1.5 shadow-xs"
            >
              {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Save Repair Operations</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
