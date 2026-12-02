import React, { useState, useEffect } from 'react';
import {
  Search,
  Loader2,
  AlertCircle,
  ShieldCheck,
  ChevronRight,
  ArrowLeft,
  Wrench,
  CheckCircle2,
  Clock,
  Truck,
  Package,
  Gauge,
  Bell,
  Calendar,
  Paperclip,
  MessageSquare,
  DollarSign,
  UserCheck,
  LogIn
} from 'lucide-react';
import { GoogleAuthProvider, onAuthStateChanged, signInWithPopup, type User as FirebaseUser } from 'firebase/auth';
import { ORDER_STAGES, REPAIR_STAGES, normalizeRepairStage } from '../../server/orderLogic.ts';
import { formatAud } from '../utils/pricing.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import { auth } from '../firebase.ts';
import {
  fetchCustomerOrdersFromFirestore,
  fetchCustomerRepairsFromFirestore,
  fetchGuestTrackingFromFirestore,
  fetchPublicRepairStatusFromFirestore,
  updateCustomerRepairQuoteInFirestore
} from '../utils/firestoreSync.ts';
import { mergeRecordsByReference } from '../utils/trackingLookup.ts';

interface TrackPageProps {
  initialCode?: string;
  onNavigate?: (page: string, params?: Record<string, string>) => void;
}

export const TrackPage: React.FC<TrackPageProps> = ({ initialCode = '', onNavigate }) => {
  const [lookupQuery, setLookupQuery] = useState(initialCode);
  const [customerEmail, setCustomerEmail] = useState('');
  const [requiresEmail, setRequiresEmail] = useState(false);
  const [loading, setLoading] = useState(false);
  const [recordData, setRecordData] = useState<any | null>(null);
  const [recordType, setRecordType] = useState<string | null>(null);
  const [accessMode, setAccessMode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [quoteNote, setQuoteNote] = useState('');
  const [quoteConfirmEmail, setQuoteConfirmEmail] = useState('');
  const [quoteSubmitting, setQuoteSubmitting] = useState(false);
  const [quoteFeedback, setQuoteFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(auth.currentUser);
  const [savedRepairs, setSavedRepairs] = useState<any[]>([]);
  const [savedOrders, setSavedOrders] = useState<any[]>([]);
  const [loadingSaved, setLoadingSaved] = useState(false);
  const [signingIn, setSigningIn] = useState(false);

  const loadSignedInCustomerRecords = async (user: FirebaseUser) => {
    setLoadingSaved(true);
    try {
      const verifiedEmail = user.emailVerified ? user.email : null;
      const [fsRepairs, fsOrders] = await Promise.all([
        fetchCustomerRepairsFromFirestore(user.uid, verifiedEmail),
        fetchCustomerOrdersFromFirestore(user.uid, verifiedEmail)
      ]);
      setSavedRepairs(fsRepairs);
      setSavedOrders(fsOrders);
    } finally {
      setLoadingSaved(false);
    }
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setFirebaseUser(u);
      if (u) {
        if (!customerEmail && u.email) {
          setCustomerEmail(u.email);
        }
        loadSignedInCustomerRecords(u);
      } else {
        setSavedRepairs([]);
        setSavedOrders([]);
      }
    });
    return () => unsub();
  }, []);

  const handleGoogleSignInForTrack = async () => {
    setSigningIn(true);
    setError(null);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);
    } catch (err: any) {
      setError(err?.message || 'Google sign-in was cancelled or unavailable.');
    } finally {
      setSigningIn(false);
    }
  };

  const performLookup = async (code: string, emailOverride?: string) => {
    const q = code.trim();
    const em = (emailOverride !== undefined ? emailOverride : customerEmail).trim().toLowerCase();
    if (!q) return;

    setLoading(true);
    setError(null);
    setRecordData(null);
    setQuoteFeedback(null);

    try {
      const [apiRes, fsGuestRecord, fsPublicRepair] = await Promise.all([
        safeFetchJson('/api/track', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            referenceNumber: q,
            email: em || undefined
          })
        }),
        em ? fetchGuestTrackingFromFirestore(q, em) : Promise.resolve(null),
        !em ? fetchPublicRepairStatusFromFirestore(q) : Promise.resolve(null)
      ]);

      // Also check signed-in customer's own Firestore records by reference
      const signedInRepair = savedRepairs.find(
        (r) => String(r.referenceNumber || '').toLowerCase() === q.toLowerCase()
      );
      const signedInOrder = savedOrders.find(
        (o) => String(o.referenceNumber || '').toLowerCase() === q.toLowerCase()
      );
      const fsOwnedMatch = signedInOrder
        ? { ...signedInOrder, recordType: 'pc_order', accessMode: 'email' }
        : signedInRepair
        ? { ...signedInRepair, recordType: 'repair', accessMode: 'email' }
        : null;

      const fsVerifiedBest = fsOwnedMatch || fsGuestRecord;
      const fsBest = fsVerifiedBest || fsPublicRepair;
      const { ok, data, error: fetchErr } = apiRes;

      if (ok && data?.success && data?.record) {
        let mergedRecord = data.record;
        if (fsBest) {
          const mergedArr = mergeRecordsByReference([fsBest], [data.record]);
          if (mergedArr[0]) mergedRecord = mergedArr[0];
        }
        const resolvedMode = fsVerifiedBest
          ? 'email'
          : data.accessMode || fsBest?.accessMode || 'reference_only';
        setRequiresEmail(false);
        setRecordData(mergedRecord);
        setRecordType(data.type || (fsBest?.recordType === 'pc_order' ? 'pc_order' : 'repair'));
        setAccessMode(resolvedMode);
        return;
      }

      if (fsBest) {
        setRequiresEmail(false);
        setRecordData(fsBest);
        setRecordType(fsBest.recordType === 'pc_order' ? 'pc_order' : 'repair');
        setAccessMode(fsVerifiedBest ? 'email' : 'reference_only');
        return;
      }

      if (data?.requiresEmailVerification) {
        setRequiresEmail(true);
      }
      throw new Error(fetchErr || data?.error || 'No record found with that reference code.');
    } catch (err: any) {
      setError(err.message || 'Service tracking lookup failed.');
    } finally {
      setLoading(false);
    }
  };

  const handleQuoteResponse = async (decision: 'approved' | 'declined') => {
    if (!recordData?.referenceNumber) return;
    const emailToVerify = (customerEmail || quoteConfirmEmail).trim().toLowerCase();
    if (!emailToVerify) {
      setQuoteFeedback({
        type: 'error',
        text: 'Please enter your customer email address to confirm your quote decision.'
      });
      return;
    }

    setQuoteSubmitting(true);
    setQuoteFeedback(null);
    try {
      const { ok, data, error: fetchErr } = await safeFetchJson('/api/repairs/quote-response', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          referenceNumber: recordData.referenceNumber,
          email: emailToVerify,
          decision,
          note: quoteNote.trim() || undefined
        })
      });
      if (!ok || !data?.success || !data?.repair) {
        throw new Error(fetchErr || data?.error || 'Could not record your quote decision.');
      }
      if (firebaseUser) {
        await updateCustomerRepairQuoteInFirestore(recordData, data.repair.repairQuote);
      }
      setRecordData(data.repair);
      setAccessMode('email');
      setQuoteNote('');
      setQuoteFeedback({
        type: 'success',
        text: decision === 'approved' ? 'Quote approved. We will proceed with your repair.' : 'Quote declined. We have recorded your decision.'
      });
    } catch (err: any) {
      setQuoteFeedback({
        type: 'error',
        text: err?.message || 'Failed to submit quote decision.'
      });
    } finally {
      setQuoteSubmitting(false);
    }
  };

  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const refParam = (params.get('ref') || params.get('code') || initialCode || '').trim();
      const emailParam = (params.get('email') || '').trim();
      if (emailParam) {
        setCustomerEmail(emailParam);
      }
      if (refParam) {
        setLookupQuery(refParam);
        performLookup(refParam, emailParam || undefined);
      }
    } catch {
      if (initialCode) {
        setLookupQuery(initialCode);
        performLookup(initialCode);
      }
    }
  }, [initialCode]);

  const activeRepairStages = REPAIR_STAGES.filter((s) => s !== 'Cancelled');

  const getRepairStageIndex = (status: string) => {
    const normalized = normalizeRepairStage(status);
    if (normalized === 'Cancelled') return -1;
    const idx = activeRepairStages.indexOf(normalized as any);
    return idx === -1 ? 0 : idx;
  };

  const getOrderStageIndex = (status: string) => {
    if (status === 'Cancelled') return -1;
    const idx = ORDER_STAGES.indexOf(status as any);
    return idx === -1 ? 0 : idx;
  };

  const readiness = recordData?.partsReadiness;
  const testing = recordData?.testingSummary;
  const benchmarks = testing?.benchmarks;
  const enteredBenchmarks = [
    benchmarks?.payday2Low,
    benchmarks?.fortniteMedium,
    benchmarks?.rdr2Maximum
  ].filter(Boolean);

  return (
    <div>
      {/* Header */}
      <div className="border-b border-slate-200 bg-white">
        <div className="qtr-wrap py-10 sm:py-14">
          <nav
            aria-label="Breadcrumb"
            className="mb-5 flex flex-wrap items-center gap-1 text-[11.5px] text-slate-500"
          >
            <a
              href="/"
              onClick={(e) => {
                if (onNavigate) {
                  e.preventDefault();
                  onNavigate('home');
                }
              }}
              className="hover:text-brand-blue"
            >
              Home
            </a>
            <span className="flex items-center gap-1">
              <ChevronRight className="w-[11px] h-[11px] text-slate-400" />
              <span className="text-slate-700">Track Repair &amp; Order</span>
            </span>
          </nav>

          <div className="flex items-center gap-3">
            <span className="h-[2px] w-8 bg-brand-blue" />
            <span className="qtr-label text-brand-blue">Workshop tracking</span>
          </div>

          <h1 className="mt-4 max-w-3xl font-heading text-[32px] font-extrabold leading-[1.1] text-navy sm:text-[42px]">
            Track your repair or PC build
          </h1>
          <p className="mt-4 max-w-2xl text-[14.5px] leading-relaxed text-slate-600">
            Enter your reference code (and order email for PC builds) to check live workshop progress,
            parts arrival readiness, quality testing benchmarks, and courier updates.
          </p>
        </div>
      </div>

      {/* Main Content */}
      <div className="qtr-wrap py-10 sm:py-12">
        <div className="mx-auto max-w-4xl">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              performLookup(lookupQuery);
            }}
            className="rounded-md border border-slate-200 bg-white p-5 sm:p-6"
          >
            <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <div>
                <label htmlFor="reference" className="text-[12.5px] font-semibold text-slate-700">
                  Reference number <span className="text-rose-600">*</span>
                </label>
                <input
                  id="reference"
                  type="text"
                  required
                  value={lookupQuery}
                  onChange={(e) => setLookupQuery(e.target.value)}
                  placeholder="e.g. QTR-ORD-5120 or QTR-REP-1024"
                  className="mt-1.5 h-11 w-full rounded-md border border-slate-300 px-3.5 font-mono text-[13.5px] uppercase tracking-wider text-navy placeholder:text-slate-400 focus:border-brand-blue focus:outline-none"
                />
              </div>

              <div>
                <label htmlFor="track-email" className="text-[12.5px] font-semibold text-slate-700">
                  Customer email {requiresEmail ? <span className="text-rose-600">*</span> : <span className="text-slate-400 font-normal">(optional for repairs — required for PC orders)</span>}
                </label>
                <input
                  id="track-email"
                  type="email"
                  required={requiresEmail}
                  value={customerEmail}
                  onChange={(e) => setCustomerEmail(e.target.value)}
                  placeholder="Optional for repair status"
                  className="mt-1.5 h-11 w-full rounded-md border border-slate-300 px-3.5 text-[13.5px] text-navy placeholder:text-slate-400 focus:border-brand-blue focus:outline-none"
                />
              </div>

              <button
                type="submit"
                disabled={loading}
                className="inline-flex h-11 items-center justify-center gap-2 rounded-md bg-navy px-6 text-[13.5px] font-semibold text-white hover:bg-navy-800 disabled:opacity-50"
              >
                {loading ? <Loader2 className="w-[15px] h-[15px] animate-spin" /> : <Search className="w-[15px] h-[15px]" />}
                <span>Look up status</span>
              </button>
            </div>

            <p className="mt-3 flex items-center gap-1.5 text-[11.5px] text-slate-500">
              <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-brand-blue" />
              Enter only your Repair Reference Number to check repair progress permanently (personal details stay hidden). Add your email or sign in with Google to view full fault notes, quotes, or Custom PC Orders.
            </p>

            {error && (
              <div className="mt-4 flex items-start gap-2 rounded-md border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}
          </form>

          {/* Option A: Saved Account Repairs & Orders Panel */}
          <div className="mt-4 rounded-md border border-slate-200 bg-white p-4 sm:p-5">
            {firebaseUser ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-[13px] font-bold text-navy">
                    <UserCheck className="w-4 h-4 text-emerald-600" />
                    <span>Your Saved Repairs &amp; Orders ({firebaseUser.email})</span>
                  </div>
                  {loadingSaved && <Loader2 className="w-4 h-4 animate-spin text-brand-blue" />}
                </div>
                {savedRepairs.length === 0 && savedOrders.length === 0 && !loadingSaved ? (
                  <p className="text-[12px] text-slate-500">
                    No cloud-saved repairs or PC orders linked to {firebaseUser.email} yet.
                  </p>
                ) : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {savedRepairs.map((r) => (
                      <button
                        key={r.referenceNumber}
                        type="button"
                        onClick={() => {
                          setLookupQuery(r.referenceNumber);
                          setRecordData(r);
                          setRecordType('repair');
                          setAccessMode('email');
                          setError(null);
                        }}
                        className="text-left rounded-md border border-slate-200 bg-slate-50 hover:border-brand-blue hover:bg-sky-50/40 px-3.5 py-2.5 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[12px] font-bold text-navy">{r.referenceNumber}</span>
                          <span className="rounded bg-sky-100 px-2 py-0.5 text-[10.5px] font-semibold text-brand-blue">
                            {normalizeRepairStage(r.status)}
                          </span>
                        </div>
                        <div className="mt-1 text-[12px] font-medium text-slate-700 truncate">
                          {r.deviceType} · {r.manufacturerAndModel || r.repairCategory}
                        </div>
                      </button>
                    ))}
                    {savedOrders.map((o) => (
                      <button
                        key={o.referenceNumber}
                        type="button"
                        onClick={() => {
                          setLookupQuery(o.referenceNumber);
                          setRecordData(o);
                          setRecordType('pc_order');
                          setAccessMode('email');
                          setError(null);
                        }}
                        className="text-left rounded-md border border-slate-200 bg-slate-50 hover:border-brand-blue hover:bg-sky-50/40 px-3.5 py-2.5 transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[12px] font-bold text-navy">{o.referenceNumber}</span>
                          <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-800">
                            {o.status}
                          </span>
                        </div>
                        <div className="mt-1 text-[12px] font-medium text-slate-700 truncate">
                          {o.pcName}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="text-[12.5px] text-slate-600">
                  <strong className="text-navy">Closed your browser tab?</strong> Sign in with Google to automatically load all your saved repairs and PC orders, or enter Reference + Email above.
                </div>
                <button
                  type="button"
                  onClick={handleGoogleSignInForTrack}
                  disabled={signingIn}
                  className="inline-flex h-9 shrink-0 items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3.5 text-[12px] font-semibold text-navy hover:bg-slate-50 disabled:opacity-50"
                >
                  {signingIn ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <LogIn className="w-3.5 h-3.5 text-brand-blue" />}
                  <span>Sign in with Google</span>
                </button>
              </div>
            )}
          </div>

          {/* Empty state vs Found record */}
          {!recordData ? (
            <div className="mt-6">
              <div className="rounded-md border border-dashed border-slate-300 bg-white px-6 py-10 text-center">
                <p className="text-[13px] text-slate-600">
                  Enter a reference above (or sign in with Google) to see where your repair or PC build is up to.
                </p>
                <a
                  href="/repairs#request"
                  onClick={(e) => {
                    if (onNavigate) {
                      e.preventDefault();
                      onNavigate('repairs', { scrollTo: 'request' });
                    }
                  }}
                  className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-brand-blue hover:text-navy"
                >
                  <ArrowLeft className="w-[13px] h-[13px]" />
                  <span>Haven&apos;t lodged a repair yet?</span>
                </a>
              </div>
            </div>
          ) : recordType === 'pc_order' ? (
            <div className="mt-6 space-y-6">
              {/* Order Summary Header */}
              <div className="rounded-md border border-slate-200 bg-white p-6 sm:p-8 space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4 border-b border-slate-200 pb-5">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-brand-blue">
                        Custom PC Order
                      </span>
                      <span className="font-mono text-[12.5px] font-bold text-slate-600">
                        {recordData.referenceNumber}
                      </span>
                    </div>
                    <h2 className="mt-1.5 font-heading text-[22px] font-extrabold text-navy">
                      {recordData.pcName}
                    </h2>
                    <p className="mt-1 text-[12px] text-slate-500 flex flex-wrap items-center gap-3">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3.5 h-3.5" />
                        Logged {new Date(recordData.createdAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}
                      </span>
                      {recordData.estimatedCompletionDate && (
                        <span className="inline-flex items-center gap-1 font-semibold text-navy">
                          <Calendar className="w-3.5 h-3.5 text-brand-blue" />
                          Estimated Completion: {recordData.estimatedCompletionDate}
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="sm:text-right">
                    <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                      Current Stage
                    </div>
                    <div className={`mt-0.5 font-heading text-[18px] font-extrabold ${
                      recordData.status === 'Cancelled' ? 'text-rose-600' : 'text-brand-blue'
                    }`}>
                      {recordData.status}
                    </div>
                    <div className="text-[12px] text-slate-500">
                      Package: <strong className="text-navy">{recordData.buildService?.name || 'Assembly'}</strong>
                      {typeof recordData.finalTotal === 'number' && ` · ${formatAud(recordData.finalTotal)}`}
                    </div>
                  </div>
                </div>

                {/* 13-Stage Order Progress Stepper */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                      13-Stage Build &amp; Dispatch Pipeline
                    </span>
                    <span className="text-[11px] font-semibold text-slate-500">
                      {recordData.status === 'Cancelled'
                        ? 'Order Cancelled'
                        : `Step ${getOrderStageIndex(recordData.status) + 1} of ${ORDER_STAGES.length}`}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2">
                    {ORDER_STAGES.map((stage, i) => {
                      const currentIdx = getOrderStageIndex(recordData.status);
                      const isCurrent = i === currentIdx && recordData.status !== 'Cancelled';
                      const isDone = i < currentIdx;
                      const historyMatch = Array.isArray(recordData.stageHistory)
                        ? [...recordData.stageHistory].reverse().find((h: any) => h.stage === stage)
                        : null;

                      return (
                        <div
                          key={stage}
                          className={`rounded-md border p-2.5 transition-colors ${
                            isCurrent
                              ? 'border-navy bg-navy text-white'
                              : isDone
                              ? 'border-sky-200 bg-sky-50 text-navy'
                              : 'border-slate-200 bg-slate-50 text-slate-400'
                          }`}
                        >
                          <div className="flex items-center justify-between text-[10px] font-semibold uppercase tracking-wider opacity-80">
                            <span>{String(i + 1).padStart(2, '0')}</span>
                            {isDone && <CheckCircle2 className="w-3 h-3 text-brand-blue" />}
                          </div>
                          <div className="mt-1 text-[11.5px] font-semibold leading-tight">{stage}</div>
                          {historyMatch && (
                            <div className={`mt-1 text-[9.5px] ${isCurrent ? 'text-sky-200' : 'text-slate-500'}`}>
                              {new Date(historyMatch.confirmedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Courier Dispatch Card */}
                {recordData.customerTracking && (recordData.customerTracking.trackingNumber || recordData.customerTracking.carrier) && (
                  <div className="rounded-md border border-sky-200 bg-sky-50/70 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <Truck className="w-5 h-5 text-brand-blue shrink-0 mt-0.5" />
                      <div>
                        <div className="text-[12.5px] font-bold text-navy">
                          Courier Dispatch Details
                        </div>
                        <div className="text-[12px] text-slate-700 mt-0.5">
                          Carrier: <strong>{recordData.customerTracking.carrier || 'Courier'}</strong>
                          {recordData.customerTracking.trackingNumber && (
                            <> · Tracking #: <strong className="font-mono">{recordData.customerTracking.trackingNumber}</strong></>
                          )}
                        </div>
                      </div>
                    </div>
                    {recordData.customerTracking.trackingUrl && (
                      <a
                        href={recordData.customerTracking.trackingUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex h-9 items-center rounded-md bg-navy px-4 text-[12px] font-semibold text-white hover:bg-navy-800 shrink-0"
                      >
                        Track parcel
                      </a>
                    )}
                  </div>
                )}
              </div>

              {/* Parts Readiness & Sanitized Component Statuses */}
              {readiness && (
                <div className="rounded-md border border-slate-200 bg-white p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Package className="w-4 h-4 text-brand-blue" />
                      <h3 className="font-heading text-[16px] font-bold text-navy">
                        Parts Arrival &amp; Readiness
                      </h3>
                    </div>
                    <span className={`rounded px-2.5 py-0.5 text-[11px] font-bold ${
                      readiness.allPartsReady
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-slate-100 text-slate-700'
                    }`}>
                      {readiness.receivedCount + readiness.customerSuppliedCount} / {readiness.totalParts} parts ready
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12px]">
                    <div className="rounded border border-slate-200 bg-slate-50 p-3">
                      <div className="text-[10.5px] font-semibold uppercase text-slate-500">Received / Ready</div>
                      <div className="mt-1 font-heading text-[18px] font-bold text-emerald-700">
                        {readiness.receivedCount + readiness.customerSuppliedCount}
                      </div>
                    </div>
                    <div className="rounded border border-slate-200 bg-slate-50 p-3">
                      <div className="text-[10.5px] font-semibold uppercase text-slate-500">In Transit</div>
                      <div className="mt-1 font-heading text-[18px] font-bold text-brand-blue">
                        {readiness.inTransitCount}
                      </div>
                    </div>
                    <div className="rounded border border-slate-200 bg-slate-50 p-3">
                      <div className="text-[10.5px] font-semibold uppercase text-slate-500">Ordered</div>
                      <div className="mt-1 font-heading text-[18px] font-bold text-amber-700">
                        {readiness.orderedCount}
                      </div>
                    </div>
                    <div className="rounded border border-slate-200 bg-slate-50 p-3">
                      <div className="text-[10.5px] font-semibold uppercase text-slate-500">Awaiting / Review</div>
                      <div className="mt-1 font-heading text-[18px] font-bold text-slate-700">
                        {readiness.awaitingOrderCount + readiness.issueCount}
                      </div>
                    </div>
                  </div>

                  {Array.isArray(recordData.partsSummary) && recordData.partsSummary.length > 0 && (
                    <div className="overflow-x-auto rounded border border-slate-200">
                      <table className="w-full text-left text-[12px]">
                        <thead className="bg-slate-50 text-[10.5px] font-semibold uppercase text-slate-500 border-b border-slate-200">
                          <tr>
                            <th className="px-3.5 py-2.5">Component</th>
                            <th className="px-3.5 py-2.5">Category</th>
                            <th className="px-3.5 py-2.5">Qty</th>
                            <th className="px-3.5 py-2.5">Workshop Status</th>
                            <th className="px-3.5 py-2.5">ETA</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {recordData.partsSummary.map((p: any) => (
                            <tr key={p.id}>
                              <td className="px-3.5 py-2.5 font-medium text-navy">{p.name}</td>
                              <td className="px-3.5 py-2.5 text-slate-500 uppercase text-[11px]">{p.category}</td>
                              <td className="px-3.5 py-2.5 font-mono text-slate-700">
                                {p.qtyReceived}/{p.qtyRequired}
                              </td>
                              <td className="px-3.5 py-2.5">
                                <span className={`inline-block rounded px-2 py-0.5 text-[10.5px] font-semibold ${
                                  p.status === 'Received' || p.status === 'Customer Supplied'
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : p.status === 'In Transit' || p.status === 'Ordered'
                                    ? 'bg-sky-50 text-brand-blue'
                                    : p.status === 'Missing' || p.status === 'Damaged'
                                    ? 'bg-rose-50 text-rose-700'
                                    : 'bg-slate-100 text-slate-600'
                                }`}>
                                  {p.status}
                                </span>
                              </td>
                              <td className="px-3.5 py-2.5 text-slate-500">
                                {p.actualArrivalDate || p.expectedArrivalDate || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* 9-Point Quality Checklist & Real FPS Benchmarks */}
              {testing && (
                <div className="rounded-md border border-slate-200 bg-white p-6 space-y-5">
                  <div className="flex items-center gap-2">
                    <Gauge className="w-4 h-4 text-brand-blue" />
                    <h3 className="font-heading text-[16px] font-bold text-navy">
                      Workshop Testing &amp; Quality Control
                    </h3>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-[12px]">
                    {[
                      { key: 'powerOnPost', label: '1. Power-on POST check' },
                      { key: 'componentsRecognised', label: '2. All components recognised' },
                      { key: 'tempsChecked', label: '3. Thermal inspection passed' },
                      { key: 'stressTestPassed', label: '4. Stress test passed' },
                      { key: 'stabilityVerified', label: '5. Stability verified' },
                      { key: 'payday2Tested', label: '6. Payday 2 benchmarked' },
                      { key: 'fortniteTested', label: '7. Fortnite benchmarked' },
                      { key: 'rdr2Tested', label: '8. RDR2 benchmarked' },
                      { key: 'finalQualityCheck', label: '9. Final QC sign-off' }
                    ].map((item) => {
                      const passed = Boolean(testing[item.key]);
                      return (
                        <div
                          key={item.key}
                          className={`flex items-center gap-2 rounded border px-3 py-2 ${
                            passed
                              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900 font-semibold'
                              : 'border-slate-200 bg-slate-50 text-slate-500'
                          }`}
                        >
                          <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${passed ? 'text-emerald-600' : 'text-slate-300'}`} />
                          <span>{item.label}</span>
                        </div>
                      );
                    })}
                  </div>

                  {enteredBenchmarks.length > 0 && (
                    <div className="space-y-2.5 border-t border-slate-200 pt-4">
                      <h4 className="text-[12px] font-bold uppercase tracking-wider text-slate-500">
                        Verified Bench FPS Results
                      </h4>
                      <div className="grid gap-3 sm:grid-cols-3">
                        {enteredBenchmarks.map((b: any) => (
                          <div key={b.game} className="rounded-md border border-slate-200 bg-slate-50 p-3.5 text-[12px]">
                            <div className="font-heading font-bold text-navy">{b.game}</div>
                            <div className="text-[11px] text-slate-500">{b.preset} · {b.resolution}</div>
                            <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
                              <div className="rounded bg-white p-1.5 border border-slate-200">
                                <div className="text-[9.5px] text-slate-400 uppercase">Avg</div>
                                <div className="font-mono font-bold text-navy">{b.avgFps ?? '—'}</div>
                              </div>
                              <div className="rounded bg-white p-1.5 border border-slate-200">
                                <div className="text-[9.5px] text-slate-400 uppercase">Min</div>
                                <div className="font-mono font-bold text-navy">{b.minFps ?? '—'}</div>
                              </div>
                              <div className="rounded bg-white p-1.5 border border-slate-200">
                                <div className="text-[9.5px] text-slate-400 uppercase">Max</div>
                                <div className="font-mono font-bold text-navy">{b.maxFps ?? '—'}</div>
                              </div>
                            </div>
                            {b.notes && <p className="mt-2 text-[11px] text-slate-600">{b.notes}</p>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Customer Notifications Log */}
              {Array.isArray(recordData.notifications) && recordData.notifications.length > 0 && (
                <div className="rounded-md border border-slate-200 bg-white p-6 space-y-3">
                  <div className="flex items-center gap-2">
                    <Bell className="w-4 h-4 text-brand-blue" />
                    <h3 className="font-heading text-[16px] font-bold text-navy">
                      Customer Milestone Notifications
                    </h3>
                  </div>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-md">
                    {recordData.notifications.map((n: any) => (
                      <div key={n.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 text-[12px]">
                        <div>
                          <div className="font-semibold text-navy">{n.title}</div>
                          <div className="text-slate-500">{n.subject}</div>
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {new Date(n.sentAt).toLocaleString('en-AU')}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-md border border-slate-200 bg-white px-5 py-4 text-[12px] text-slate-500">
                <span className="flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5 text-brand-blue" />
                  <span>Qwick Tech Repairs · Mon–Sat, 9am–8pm</span>
                </span>
                <span>Melbourne, VIC · 0493 711 832</span>
              </div>
            </div>
          ) : (
            /* 8-Stage Repair / Upgrade View */
            <div className="mt-6 rounded-md border border-slate-200 bg-white p-6 sm:p-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-sky-50 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-brand-blue">
                      {recordType === 'repair'
                        ? 'Repair Ticket'
                        : recordType === 'upgrade'
                        ? 'Upgrade Request'
                        : 'Custom PC Quote'}
                    </span>
                    <span className="font-mono text-[12.5px] text-slate-500">
                      {recordData.referenceNumber}
                    </span>
                    {(accessMode === 'reference_only' || accessMode === 'token') && (
                      <span className="rounded border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10.5px] font-semibold text-slate-600">
                        Reference-Only View (Personal Details Hidden)
                      </span>
                    )}
                  </div>
                  <h2 className="mt-1.5 font-heading text-[20px] font-bold text-navy">
                    {recordData.manufacturerAndModel || recordData.pcName || recordData.prebuiltName || 'Workshop Service'}
                  </h2>
                  <p className="mt-0.5 text-[12px] text-slate-500 flex flex-wrap items-center gap-3">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="w-3.5 h-3.5" />
                      Logged{' '}
                      {new Date(recordData.createdAt).toLocaleDateString('en-AU', {
                        day: 'numeric',
                        month: 'long',
                        year: 'numeric'
                      })}
                    </span>
                    {recordData.estimatedCompletion && (
                      <span className="inline-flex items-center gap-1 font-semibold text-navy">
                        <Calendar className="w-3.5 h-3.5 text-brand-blue" />
                        Estimated completion: {recordData.estimatedCompletion}
                      </span>
                    )}
                    {recordData.attachmentFileName && (
                      <span className="inline-flex items-center gap-1 text-slate-600">
                        <Paperclip className="w-3.5 h-3.5 text-brand-blue" />
                        Attachment: {recordData.attachmentFileName}
                      </span>
                    )}
                  </p>
                  {accessMode === 'email' && recordData.problemDescription && (
                    <p className="mt-2 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-[12px] text-slate-700">
                      <strong className="text-navy">Reported issue:</strong> {recordData.problemDescription}
                    </p>
                  )}
                </div>

                <div className="sm:text-right">
                  <div className="text-[11px] uppercase tracking-wider text-slate-500 font-semibold">
                    Current stage
                  </div>
                  <div
                    className={`mt-0.5 font-heading text-[18px] font-extrabold ${
                      normalizeRepairStage(recordData.status) === 'Cancelled' ? 'text-rose-600' : 'text-brand-blue'
                    }`}
                  >
                    {normalizeRepairStage(recordData.status)}
                  </div>
                  <div className="text-[12px] text-slate-500">
                    Service: <strong className="text-navy">{recordData.repairCategory || recordData.serviceSpeed || 'Standard'}</strong>
                  </div>
                </div>
              </div>

              {accessMode === 'email' && recordData.technicianNotes && (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-[12.5px] text-slate-700">
                  <strong className="text-navy">Technician Notes:</strong> {recordData.technicianNotes}
                </div>
              )}

              {normalizeRepairStage(recordData.status) === 'Cancelled' && (
                <div className="rounded-md border border-rose-200 bg-rose-50 px-4 py-3 text-[12.5px] text-rose-800">
                  This workshop ticket has been marked <strong>Cancelled</strong>. Contact QTR on 0493 711 832 if you wish to reopen it.
                </div>
              )}

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500">
                    8-Stage Repair Workflow
                  </span>
                  <span className="text-[11px] font-semibold text-slate-500">
                    {normalizeRepairStage(recordData.status) === 'Cancelled'
                      ? 'Stage 8 · Cancelled'
                      : `Step ${getRepairStageIndex(recordData.status) + 1} of ${activeRepairStages.length}`}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
                  {activeRepairStages.map((stage, i) => {
                    const currentIdx = getRepairStageIndex(recordData.status);
                    const isCurrent = i === currentIdx && normalizeRepairStage(recordData.status) !== 'Cancelled';
                    const isDone = currentIdx !== -1 && i < currentIdx;
                    const historyMatch = Array.isArray(recordData.stageHistory)
                      ? [...recordData.stageHistory].reverse().find((h: any) => normalizeRepairStage(h.stage) === stage)
                      : null;

                    return (
                      <div
                        key={stage}
                        className={`rounded-md border p-2.5 text-center transition-colors ${
                          isCurrent
                            ? 'border-navy bg-navy text-white'
                            : isDone
                            ? 'border-sky-200 bg-sky-50 text-navy'
                            : 'border-slate-200 bg-slate-50 text-slate-400'
                        }`}
                      >
                        <div className="flex items-center justify-center gap-1 text-[10px] font-semibold uppercase tracking-wider opacity-80">
                          {isDone && <CheckCircle2 className="w-3 h-3 text-brand-blue" />}
                          <span>0{i + 1}</span>
                        </div>
                        <div className="mt-1 text-[11px] font-semibold leading-tight">{stage}</div>
                        {historyMatch?.updatedAt && (
                          <div className={`mt-1 text-[9.5px] ${isCurrent ? 'text-sky-200' : 'text-slate-500'}`}>
                            {new Date(historyMatch.updatedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {Array.isArray(recordData.stageHistory) && recordData.stageHistory.length > 0 && (
                <div className="rounded-md border border-slate-200 bg-slate-50 p-4 space-y-2">
                  <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Stage History
                  </div>
                  <div className="space-y-1.5 text-[12px]">
                    {recordData.stageHistory.map((h: any, idx: number) => (
                      <div key={idx} className="flex flex-wrap items-center justify-between gap-2 text-slate-700">
                        <span className="font-semibold text-navy">{normalizeRepairStage(h.stage)}</span>
                        <span className="text-[11px] text-slate-500">
                          {new Date(h.updatedAt).toLocaleString('en-AU')}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {recordData.preferredContactMethod && (
                <div className="rounded-md border border-slate-200 bg-slate-50 px-4 py-3 text-[12.5px] text-slate-700 flex flex-wrap items-center justify-between gap-2">
                  <span>
                    <strong className="text-navy">Preferred contact method:</strong> {recordData.preferredContactMethod}
                  </span>
                  {recordData.callbackScheduledAt && (
                    <span className="text-[12px] text-brand-blue font-semibold">
                      Callback scheduled: {new Date(recordData.callbackScheduledAt).toLocaleString('en-AU')}
                    </span>
                  )}
                </div>
              )}

              {accessMode !== 'email' && normalizeRepairStage(recordData.status) === 'Awaiting Customer Approval' && (
                <div className="rounded-md border border-sky-200 bg-sky-50/70 p-4 text-[12.5px] text-slate-700">
                  <strong className="text-navy">Repair Quote Prepared:</strong> Enter your customer email above or sign in with Google to view your quote amount and approve or decline.
                </div>
              )}

              {/* Interactive Repair Quote Card (Email/Google verified only) */}
              {accessMode === 'email' && recordData.repairQuote && typeof recordData.repairQuote.amountAUD === 'number' && (
                <div className="rounded-md border border-sky-200 bg-sky-50/60 p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <DollarSign className="w-4 h-4 text-brand-blue" />
                      <h3 className="font-heading text-[15.5px] font-bold text-navy">Repair Quote</h3>
                    </div>
                    <span
                      className={`rounded px-2.5 py-0.5 text-[11px] font-bold uppercase ${
                        recordData.repairQuote.status === 'approved'
                          ? 'bg-emerald-100 text-emerald-800'
                          : recordData.repairQuote.status === 'declined'
                          ? 'bg-rose-100 text-rose-800'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {recordData.repairQuote.status || 'pending'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-baseline justify-between gap-3">
                    <div className="text-[22px] font-extrabold font-heading text-navy">
                      {formatAud(recordData.repairQuote.amountAUD)}
                    </div>
                    {recordData.repairQuote.quotedAt && (
                      <div className="text-[11px] text-slate-500">
                        Quoted {new Date(recordData.repairQuote.quotedAt).toLocaleString('en-AU')}
                      </div>
                    )}
                  </div>

                  {recordData.repairQuote.summary && (
                    <p className="text-[13px] text-slate-700 leading-relaxed">{recordData.repairQuote.summary}</p>
                  )}

                  {recordData.repairQuote.customerDecisionNote && (
                    <p className="text-[12px] text-slate-600 bg-white rounded border border-slate-200 px-3 py-2">
                      <strong>Your note:</strong> {recordData.repairQuote.customerDecisionNote}
                    </p>
                  )}

                  {quoteFeedback && (
                    <div
                      className={`rounded border px-3 py-2 text-[12px] ${
                        quoteFeedback.type === 'success'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                          : 'border-rose-200 bg-rose-50 text-rose-700'
                      }`}
                    >
                      {quoteFeedback.text}
                    </div>
                  )}

                  {(recordData.repairQuote.status === 'pending' || recordData.repairQuote.status === 'sent' || !recordData.repairQuote.status) && (
                    <div className="space-y-2.5 border-t border-sky-200 pt-3">
                      {accessMode !== 'email' && !customerEmail.trim() && (
                        <div className="space-y-1">
                          <label htmlFor="quote-confirm-email" className="block text-[12px] font-semibold text-navy">
                            Customer email <span className="text-rose-600">*</span>{' '}
                            <span className="font-normal text-slate-500">(required to confirm quote decision)</span>
                          </label>
                          <input
                            id="quote-confirm-email"
                            type="email"
                            value={quoteConfirmEmail}
                            onChange={(e) => setQuoteConfirmEmail(e.target.value)}
                            placeholder="you@example.com"
                            className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-[12.5px] text-navy focus:border-brand-blue focus:outline-none"
                          />
                        </div>
                      )}
                      <label htmlFor="quote-decision-note" className="block text-[12px] font-semibold text-navy">
                        Optional note for the technician
                      </label>
                      <input
                        id="quote-decision-note"
                        type="text"
                        value={quoteNote}
                        onChange={(e) => setQuoteNote(e.target.value)}
                        placeholder="e.g. Please go ahead, or ask a question before declining"
                        className="h-10 w-full rounded-md border border-slate-300 bg-white px-3 text-[12.5px] text-navy focus:border-brand-blue focus:outline-none"
                      />
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={quoteSubmitting}
                          onClick={() => handleQuoteResponse('approved')}
                          className="inline-flex h-10 items-center justify-center rounded-md bg-emerald-600 px-4 text-[12.5px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                        >
                          Approve Quote
                        </button>
                        <button
                          type="button"
                          disabled={quoteSubmitting}
                          onClick={() => handleQuoteResponse('declined')}
                          className="inline-flex h-10 items-center justify-center rounded-md border border-rose-300 bg-white px-4 text-[12.5px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                        >
                          Decline Quote
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Parts Required List */}
              {Array.isArray(recordData.partsRequired) && recordData.partsRequired.length > 0 && (
                <div className="rounded-md border border-slate-200 bg-white p-4 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <Package className="w-4 h-4 text-brand-blue" />
                    <h3 className="font-heading text-[14.5px] font-bold text-navy">Parts Required</h3>
                  </div>
                  <div className="divide-y divide-slate-100 rounded border border-slate-200">
                    {recordData.partsRequired.map((part: any, idx: number) => (
                      <div key={part.id || idx} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-[12.5px]">
                        <span className="font-medium text-navy">{part.name || part.partName || 'Replacement part'}</span>
                        <div className="flex items-center gap-3 text-[12px]">
                          {typeof part.priceAUD === 'number' && (
                            <span className="font-semibold text-navy">{formatAud(part.priceAUD)}</span>
                          )}
                          {part.status && (
                            <span className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700">
                              {part.status}
                            </span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Customer Updates Timeline */}
              {Array.isArray(recordData.customerUpdates) && recordData.customerUpdates.length > 0 && (
                <div className="rounded-md border border-slate-200 bg-white p-4 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-brand-blue" />
                    <h3 className="font-heading text-[14.5px] font-bold text-navy">Workshop Updates</h3>
                  </div>
                  <div className="space-y-2">
                    {recordData.customerUpdates.map((upd: any, idx: number) => (
                      <div key={upd.id || idx} className="rounded border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[12.5px]">
                        <p className="text-navy leading-relaxed">{upd.message || upd.text}</p>
                        {upd.createdAt && (
                          <p className="mt-1 text-[11px] text-slate-500">
                            {new Date(upd.createdAt).toLocaleString('en-AU')}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Collection / Return Details */}
              {recordData.collectionDetails && (
                <div className="rounded-md border border-emerald-200 bg-emerald-50/60 p-4 text-[12.5px] text-emerald-950 space-y-1.5">
                  <div className="font-bold text-navy">Collection &amp; Return Details</div>
                  {typeof recordData.collectionDetails === 'string' ? (
                    <p>{recordData.collectionDetails}</p>
                  ) : (
                    <div className="grid gap-1 sm:grid-cols-2 text-[12px]">
                      {recordData.collectionDetails.method && (
                        <div>
                          <span className="font-semibold text-navy">Method:</span> {recordData.collectionDetails.method}
                        </div>
                      )}
                      {recordData.collectionDetails.location && (
                        <div>
                          <span className="font-semibold text-navy">Location:</span> {recordData.collectionDetails.location}
                        </div>
                      )}
                      {recordData.collectionDetails.readyWindow && (
                        <div>
                          <span className="font-semibold text-navy">Ready window:</span> {recordData.collectionDetails.readyWindow}
                        </div>
                      )}
                      {recordData.collectionDetails.trackingNumber && (
                        <div>
                          <span className="font-semibold text-navy">Courier tracking:</span>{' '}
                          <span className="font-mono">{recordData.collectionDetails.trackingNumber}</span>
                        </div>
                      )}
                      {recordData.collectionDetails.notes && (
                        <div className="sm:col-span-2">
                          <span className="font-semibold text-navy">Notes:</span> {recordData.collectionDetails.notes}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-t border-slate-200 pt-4 text-[12px] text-slate-500">
                <span className="flex items-center gap-1.5">
                  <Wrench className="w-3.5 h-3.5 text-brand-blue" />
                  <span>Qwick Tech Repairs · Mon–Sat, 9am–8pm</span>
                </span>
                <span>Melbourne, VIC · 0493 711 832</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
