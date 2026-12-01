import React, { useEffect, useState } from 'react';
import {
  User,
  LogOut,
  Package,
  Wrench,
  Bookmark,
  Bell,
  ArrowRight,
  Trash2,
  Pencil,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ShieldCheck,
  Cpu
} from 'lucide-react';
import {
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
  User as FirebaseUser
} from 'firebase/auth';
import { auth } from '../firebase.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import { formatAud } from '../utils/pricing.ts';
import {
  fetchCustomerOrdersFromFirestore,
  fetchCustomerRepairsFromFirestore,
  upsertUserProfileToFirestore
} from '../utils/firestoreSync.ts';
import { mergeRecordsByReference } from '../utils/trackingLookup.ts';

interface AccountPageProps {
  onNavigate: (page: string, params?: Record<string, string>) => void;
}

export const AccountPage: React.FC<AccountPageProps> = ({ onNavigate }) => {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(auth.currentUser);
  const [authReady, setAuthReady] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  const [loadingData, setLoadingData] = useState(false);
  const [accountData, setAccountData] = useState<any | null>(null);
  const [dataError, setDataError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'orders' | 'repairs' | 'builds' | 'notifications' | 'profile'>('orders');

  // Profile edit form
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [suburb, setSuburb] = useState('');
  const [stateCode, setStateCode] = useState('VIC');
  const [postcode, setPostcode] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileNotice, setProfileNotice] = useState<string | null>(null);

  // Saved build rename
  const [renamingBuildId, setRenamingBuildId] = useState<string | null>(null);
  const [renamingBuildValue, setRenamingBuildValue] = useState('');

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (u) => {
      setFirebaseUser(u);
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  const loadAccountData = async (user: FirebaseUser) => {
    setLoadingData(true);
    setDataError(null);
    try {
      const token = await user.getIdToken();
      const verifiedEmail = user.emailVerified ? user.email : null;
      const [apiRes, fsOrders, fsRepairs] = await Promise.all([
        safeFetchJson<any>('/api/customer/me', {
          headers: { Authorization: `Bearer ${token}` }
        }),
        fetchCustomerOrdersFromFirestore(user.uid, verifiedEmail),
        fetchCustomerRepairsFromFirestore(user.uid, verifiedEmail)
      ]);

      const { ok, data, error } = apiRes;
      if ((!ok || !data?.success) && fsOrders.length === 0 && fsRepairs.length === 0) {
        throw new Error(error || data?.error || 'Could not load your QTR account records.');
      }

      const baseAccount = data?.account || {
        profile: {
          email: user.email || '',
          displayName: user.displayName || '',
          phone: '',
          suburb: '',
          state: 'VIC',
          postcode: ''
        },
        orders: [],
        repairs: [],
        upgrades: [],
        quotes: [],
        savedBuilds: [],
        notifications: []
      };

      const mergedOrders = mergeRecordsByReference(fsOrders, baseAccount.orders || []);
      const mergedRepairs = mergeRecordsByReference(fsRepairs, baseAccount.repairs || []);

      setAccountData({
        ...baseAccount,
        orders: mergedOrders,
        repairs: mergedRepairs
      });
      const prof = baseAccount.profile || {};
      setDisplayName(prof.displayName || user.displayName || '');
      setPhone(prof.phone || '');
      setSuburb(prof.suburb || '');
      setStateCode(prof.state || 'VIC');
      setPostcode(prof.postcode || '');

      await upsertUserProfileToFirestore(user);
    } catch (err: any) {
      setDataError(err?.message || 'Failed to load account.');
    } finally {
      setLoadingData(false);
    }
  };

  useEffect(() => {
    if (firebaseUser) {
      loadAccountData(firebaseUser);
    } else {
      setAccountData(null);
    }
  }, [firebaseUser]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      const provider = new GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await signInWithPopup(auth, provider);
    } catch (err: any) {
      setAuthError(err?.message || 'Google sign-in was cancelled or blocked.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    await signOut(auth);
    setAccountData(null);
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setSavingProfile(true);
    setProfileNotice(null);
    try {
      const token = await firebaseUser.getIdToken();
      const { ok, data, error } = await safeFetchJson<any>('/api/customer/profile', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          displayName,
          phone,
          suburb,
          state: stateCode,
          postcode
        })
      });
      if (!ok || !data?.success) {
        throw new Error(error || data?.error || 'Failed to save profile.');
      }
      await upsertUserProfileToFirestore(firebaseUser, {
        displayName,
        phone,
        suburb,
        state: stateCode,
        postcode
      });
      setProfileNotice('Profile preferences saved.');
      await loadAccountData(firebaseUser);
    } catch (err: any) {
      setDataError(err?.message || 'Could not update profile.');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleOpenSavedBuildInBuilder = (build: any) => {
    try {
      const encoded = btoa(
        unescape(
          encodeURIComponent(
            JSON.stringify({
              platform: build.platform,
              partIds: build.partIds || {},
              extraStorageIds: build.extraStorageIds || [],
              fanItems: build.fanItems || []
            })
          )
        )
      );
      window.history.pushState(null, '', `/builder?build=${encodeURIComponent(encoded)}`);
      onNavigate('builder');
      window.location.assign(`/builder?build=${encodeURIComponent(encoded)}`);
    } catch {
      onNavigate('builder');
    }
  };

  const handleRenameSavedBuild = async (buildId: string) => {
    if (!firebaseUser || !renamingBuildValue.trim()) return;
    const token = await firebaseUser.getIdToken();
    const { ok } = await safeFetchJson(`/api/customer/saved-builds/${encodeURIComponent(buildId)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ name: renamingBuildValue.trim() })
    });
    if (ok) {
      setRenamingBuildId(null);
      setRenamingBuildValue('');
      await loadAccountData(firebaseUser);
    }
  };

  const handleDeleteSavedBuild = async (buildId: string) => {
    if (!firebaseUser) return;
    const token = await firebaseUser.getIdToken();
    const { ok } = await safeFetchJson(`/api/customer/saved-builds/${encodeURIComponent(buildId)}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` }
    });
    if (ok) {
      await loadAccountData(firebaseUser);
    }
  };

  return (
    <div className="qtr-wrap py-10 sm:py-14">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <div className="flex items-center gap-3">
            <span className="h-[2px] w-8 bg-brand-blue" />
            <span className="qtr-label text-brand-blue">Customer Account</span>
          </div>
          <h1 className="mt-3 font-heading text-[28px] sm:text-[34px] font-extrabold text-navy">
            Your QTR Portal
          </h1>
          <p className="mt-1 text-[13.5px] text-slate-600">
            View only your own PC orders, repair tickets, saved builds, and workshop updates.
          </p>
        </div>

        {firebaseUser && (
          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="text-[12.5px] font-bold text-navy">{firebaseUser.displayName || 'Verified Customer'}</div>
              <div className="text-[11px] font-mono text-slate-500">{firebaseUser.email}</div>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex h-9 items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 text-[12px] font-semibold text-navy hover:bg-slate-50"
            >
              <LogOut className="w-3.5 h-3.5 text-rose-600" />
              <span>Sign Out</span>
            </button>
          </div>
        )}
      </div>

      {!authReady ? (
        <div className="py-16 flex items-center justify-center text-slate-500 gap-2 text-[13px]">
          <Loader2 className="w-4 h-4 animate-spin text-brand-blue" />
          <span>Checking session...</span>
        </div>
      ) : !firebaseUser ? (
        <div className="mx-auto mt-10 max-w-md rounded-lg border border-slate-200 bg-white p-7 text-center shadow-xs space-y-4">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-sky-50 text-brand-blue">
            <User className="w-6 h-6" />
          </div>
          <div>
            <h2 className="font-heading text-[18px] font-bold text-navy">Sign in to view your account</h2>
            <p className="mt-1.5 text-[13px] leading-relaxed text-slate-600">
              Sign in with the Google email used on your orders or repair requests. Records are strictly isolated to your verified email address.
            </p>
          </div>
          {authError && (
            <div className="rounded border border-rose-200 bg-rose-50 px-3 py-2 text-[12px] text-rose-700">
              {authError}
            </div>
          )}
          <button
            type="button"
            onClick={handleGoogleSignIn}
            disabled={signingIn}
            className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-md bg-navy px-4 text-[13px] font-semibold text-white hover:bg-navy-800 disabled:opacity-50"
          >
            {signingIn ? <Loader2 className="w-4 h-4 animate-spin" /> : <ShieldCheck className="w-4 h-4 text-cyan-300" />}
            <span>{signingIn ? 'Signing in...' : 'Sign in with Google'}</span>
          </button>
          <p className="text-[11.5px] text-slate-500">
            Have a repair or order reference without signing in?{' '}
            <a
              href="/track"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('track');
              }}
              className="font-semibold text-brand-blue hover:underline"
            >
              Use Reference Tracker
            </a>
          </p>
        </div>
      ) : (
        <div className="mt-8 space-y-6">
          {dataError && (
            <div className="flex items-center gap-2 rounded-md border border-rose-200 bg-rose-50 p-3.5 text-[12.5px] text-rose-800">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{dataError}</span>
            </div>
          )}

          {/* KPI Summary */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <button
              type="button"
              onClick={() => setActiveTab('orders')}
              className={`rounded-md border p-4 text-left transition ${
                activeTab === 'orders' ? 'border-brand-blue bg-sky-50/40' : 'border-slate-200 bg-white'
              }`}
            >
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">PC Orders</div>
              <div className="mt-1 font-heading text-[24px] font-extrabold text-navy">
                {accountData?.orders?.length || 0}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('repairs')}
              className={`rounded-md border p-4 text-left transition ${
                activeTab === 'repairs' ? 'border-brand-blue bg-sky-50/40' : 'border-slate-200 bg-white'
              }`}
            >
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Repairs &amp; Upgrades</div>
              <div className="mt-1 font-heading text-[24px] font-extrabold text-navy">
                {(accountData?.repairs?.length || 0) + (accountData?.upgrades?.length || 0)}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('builds')}
              className={`rounded-md border p-4 text-left transition ${
                activeTab === 'builds' ? 'border-brand-blue bg-sky-50/40' : 'border-slate-200 bg-white'
              }`}
            >
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Saved Builds</div>
              <div className="mt-1 font-heading text-[24px] font-extrabold text-navy">
                {accountData?.savedBuilds?.length || 0}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('notifications')}
              className={`rounded-md border p-4 text-left transition ${
                activeTab === 'notifications' ? 'border-brand-blue bg-sky-50/40' : 'border-slate-200 bg-white'
              }`}
            >
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Updates</div>
              <div className="mt-1 font-heading text-[24px] font-extrabold text-navy">
                {accountData?.notifications?.length || 0}
              </div>
            </button>
          </div>

          {/* Navigation Tabs */}
          <div className="flex gap-1 overflow-x-auto border-b border-slate-200 pb-1">
            {[
              { id: 'orders', label: 'Orders', icon: Package },
              { id: 'repairs', label: 'Repairs & Upgrades', icon: Wrench },
              { id: 'builds', label: 'Saved Builds', icon: Bookmark },
              { id: 'notifications', label: 'Notifications', icon: Bell },
              { id: 'profile', label: 'Profile Settings', icon: User }
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id as any)}
                  className={`inline-flex items-center gap-1.5 border-b-2 px-4 py-2.5 text-[12.5px] font-bold whitespace-nowrap transition ${
                    activeTab === tab.id
                      ? 'border-brand-blue text-brand-blue'
                      : 'border-transparent text-slate-600 hover:text-navy'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {loadingData ? (
            <div className="py-12 flex items-center justify-center text-slate-500 gap-2 text-[13px]">
              <Loader2 className="w-4 h-4 animate-spin text-brand-blue" />
              <span>Loading your records...</span>
            </div>
          ) : (
            <div>
              {activeTab === 'orders' && (
                <div className="space-y-4">
                  {(accountData?.orders || []).length === 0 ? (
                    <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-10 text-center space-y-3">
                      <p className="font-heading text-[15px] font-bold text-navy">No PC orders found for {firebaseUser.email}</p>
                      <button
                        type="button"
                        onClick={() => onNavigate('builder')}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md bg-navy px-4 text-[12px] font-semibold text-white hover:bg-navy-800"
                      >
                        <Cpu className="w-3.5 h-3.5" />
                        <span>Open Custom PC Builder</span>
                      </button>
                    </div>
                  ) : (
                    (accountData?.orders || []).map((ord: any) => (
                      <div key={ord.id} className="rounded-md border border-slate-200 bg-white p-5 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
                          <div>
                            <span className="font-mono text-[13px] font-bold text-brand-blue">{ord.referenceNumber}</span>
                            <h3 className="font-heading text-[16px] font-bold text-navy">{ord.pcName}</h3>
                            <p className="text-[11.5px] text-slate-500">
                              Placed {new Date(ord.createdAt).toLocaleDateString('en-AU')} · {ord.deliveryMethod?.name}
                            </p>
                          </div>
                          <div className="text-right">
                            <span className="inline-block rounded border border-sky-200 bg-sky-50 px-2.5 py-1 text-[11px] font-bold text-brand-blue">
                              {ord.status}
                            </span>
                            <div className="mt-1 font-heading text-[16px] font-extrabold text-navy">
                              {formatAud(ord.finalTotal)}
                            </div>
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-slate-600">
                          <span>Assembly package: <strong>{ord.buildService?.name}</strong></span>
                          <button
                            type="button"
                            onClick={() => onNavigate('track', { code: ord.referenceNumber })}
                            className="inline-flex items-center gap-1 font-semibold text-brand-blue hover:underline"
                          >
                            <span>View full order progress</span>
                            <ArrowRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeTab === 'repairs' && (
                <div className="space-y-4">
                  {(accountData?.repairs || []).length === 0 && (accountData?.upgrades || []).length === 0 ? (
                    <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-10 text-center space-y-3">
                      <p className="font-heading text-[15px] font-bold text-navy">No repairs or upgrade requests linked to {firebaseUser.email}</p>
                      <button
                        type="button"
                        onClick={() => onNavigate('repairs', { scrollTo: 'request' })}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md bg-navy px-4 text-[12px] font-semibold text-white hover:bg-navy-800"
                      >
                        <Wrench className="w-3.5 h-3.5" />
                        <span>Request a Repair</span>
                      </button>
                    </div>
                  ) : (
                    <>
                      {(accountData?.repairs || []).map((rep: any) => (
                        <div key={rep.id} className="rounded-md border border-slate-200 bg-white p-5 space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <span className="font-mono text-[13px] font-bold text-brand-blue">{rep.referenceNumber}</span>
                              <h3 className="font-heading text-[15.5px] font-bold text-navy">{rep.manufacturerAndModel}</h3>
                              <p className="text-[12px] text-slate-600">{rep.repairCategory} · {rep.serviceSpeed} queue</p>
                            </div>
                            <span className="rounded border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-800">
                              {rep.status}
                            </span>
                          </div>
                          {rep.repairQuote && rep.repairQuote.status === 'sent' && (
                            <div className="rounded border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] font-semibold text-amber-900">
                              Quote awaiting your decision: {formatAud(rep.repairQuote.amountAUD)} — {rep.repairQuote.summary}
                            </div>
                          )}
                          <div className="flex justify-end">
                            <button
                              type="button"
                              onClick={() => onNavigate('track', { code: rep.referenceNumber })}
                              className="inline-flex items-center gap-1 text-[12px] font-semibold text-brand-blue hover:underline"
                            >
                              <span>Track &amp; Manage Ticket</span>
                              <ArrowRight className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                      {(accountData?.upgrades || []).map((upg: any) => (
                        <div key={upg.id} className="rounded-md border border-slate-200 bg-white p-5 flex items-center justify-between gap-3">
                          <div>
                            <span className="font-mono text-[12px] font-bold text-brand-blue">{upg.referenceNumber}</span>
                            <h3 className="font-heading text-[15px] font-bold text-navy">{upg.manufacturerAndModel} (Upgrade)</h3>
                            <p className="text-[11.5px] text-slate-600">{(upg.desiredUpgrades || []).join(', ')}</p>
                          </div>
                          <span className="rounded border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-navy">
                            {upg.status}
                          </span>
                        </div>
                      ))}
                    </>
                  )}
                </div>
              )}

              {activeTab === 'builds' && (
                <div className="space-y-4">
                  {(accountData?.savedBuilds || []).length === 0 ? (
                    <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-10 text-center space-y-3">
                      <p className="font-heading text-[15px] font-bold text-navy">No cloud-saved PC builds yet</p>
                      <button
                        type="button"
                        onClick={() => onNavigate('builder')}
                        className="inline-flex h-9 items-center gap-1.5 rounded-md bg-navy px-4 text-[12px] font-semibold text-white hover:bg-navy-800"
                      >
                        <Cpu className="w-3.5 h-3.5" />
                        <span>Launch Custom PC Builder</span>
                      </button>
                    </div>
                  ) : (
                    (accountData?.savedBuilds || []).map((b: any) => (
                      <div key={b.id} className="rounded-md border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          {renamingBuildId === b.id ? (
                            <div className="flex items-center gap-2">
                              <input
                                type="text"
                                value={renamingBuildValue}
                                onChange={(e) => setRenamingBuildValue(e.target.value)}
                                className="h-8 rounded border border-slate-300 px-2.5 text-[12.5px] text-navy"
                              />
                              <button
                                type="button"
                                onClick={() => handleRenameSavedBuild(b.id)}
                                className="h-8 rounded bg-navy px-3 text-[11.5px] font-semibold text-white"
                              >
                                Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setRenamingBuildId(null)}
                                className="text-[11.5px] font-semibold text-slate-500"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <>
                              <h3 className="font-heading text-[15px] font-bold text-navy">{b.name}</h3>
                              <p className="text-[12px] text-slate-600">
                                {b.platform || 'Custom'} · {Object.keys(b.partIds || {}).length} parts · {formatAud(b.totalAud || 0)}
                              </p>
                            </>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => handleOpenSavedBuildInBuilder(b)}
                            className="inline-flex h-8 items-center gap-1 rounded bg-navy px-3 text-[11.5px] font-semibold text-white hover:bg-navy-800"
                          >
                            Resume Build
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRenamingBuildId(b.id);
                              setRenamingBuildValue(b.name);
                            }}
                            aria-label={`Rename ${b.name}`}
                            className="p-1.5 text-slate-400 hover:text-navy"
                          >
                            <Pencil className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteSavedBuild(b.id)}
                            aria-label={`Delete ${b.name}`}
                            className="p-1.5 text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeTab === 'notifications' && (
                <div className="space-y-3">
                  {(accountData?.notifications || []).length === 0 ? (
                    <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 p-10 text-center text-[13px] text-slate-500">
                      No order or repair notifications yet.
                    </div>
                  ) : (
                    (accountData?.notifications || []).map((n: any) => (
                      <div key={n.id} className="rounded-md border border-slate-200 bg-white p-4 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
                          <span className="font-mono font-bold text-brand-blue">{n.referenceNumber}</span>
                          <span>{new Date(n.createdAt).toLocaleString('en-AU')}</span>
                        </div>
                        <div className="font-heading text-[14px] font-bold text-navy">{n.title}</div>
                        <p className="text-[12.5px] text-slate-700 leading-relaxed">{n.message}</p>
                      </div>
                    ))
                  )}
                </div>
              )}

              {activeTab === 'profile' && (
                <form onSubmit={handleSaveProfile} className="max-w-lg rounded-md border border-slate-200 bg-white p-6 space-y-4">
                  <h2 className="font-heading text-[17px] font-bold text-navy">Contact &amp; Delivery Profile</h2>
                  {profileNotice && (
                    <div className="flex items-center gap-2 rounded border border-emerald-200 bg-emerald-50 px-3 py-2 text-[12px] text-emerald-800">
                      <CheckCircle2 className="w-4 h-4 shrink-0" />
                      <span>{profileNotice}</span>
                    </div>
                  )}
                  <div>
                    <label className="block text-[12px] font-semibold text-navy mb-1">Verified Email</label>
                    <input
                      type="email"
                      disabled
                      value={firebaseUser.email || ''}
                      className="h-9 w-full rounded border border-slate-200 bg-slate-100 px-3 text-[12.5px] text-slate-600"
                    />
                  </div>
                  <div>
                    <label htmlFor="acc-name" className="block text-[12px] font-semibold text-navy mb-1">Full Name</label>
                    <input
                      id="acc-name"
                      type="text"
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      className="h-9 w-full rounded border border-slate-300 bg-white px-3 text-[12.5px] text-navy"
                    />
                  </div>
                  <div>
                    <label htmlFor="acc-phone" className="block text-[12px] font-semibold text-navy mb-1">Phone Number</label>
                    <input
                      id="acc-phone"
                      type="tel"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      placeholder="04xx xxx xxx"
                      className="h-9 w-full rounded border border-slate-300 bg-white px-3 text-[12.5px] text-navy"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="col-span-1">
                      <label htmlFor="acc-suburb" className="block text-[12px] font-semibold text-navy mb-1">Suburb</label>
                      <input
                        id="acc-suburb"
                        type="text"
                        value={suburb}
                        onChange={(e) => setSuburb(e.target.value)}
                        className="h-9 w-full rounded border border-slate-300 bg-white px-2.5 text-[12.5px] text-navy"
                      />
                    </div>
                    <div>
                      <label htmlFor="acc-state" className="block text-[12px] font-semibold text-navy mb-1">State</label>
                      <input
                        id="acc-state"
                        type="text"
                        value={stateCode}
                        onChange={(e) => setStateCode(e.target.value)}
                        className="h-9 w-full rounded border border-slate-300 bg-white px-2.5 text-[12.5px] text-navy"
                      />
                    </div>
                    <div>
                      <label htmlFor="acc-postcode" className="block text-[12px] font-semibold text-navy mb-1">Postcode</label>
                      <input
                        id="acc-postcode"
                        type="text"
                        value={postcode}
                        onChange={(e) => setPostcode(e.target.value)}
                        className="h-9 w-full rounded border border-slate-300 bg-white px-2.5 text-[12.5px] text-navy"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="inline-flex h-10 items-center gap-2 rounded-md bg-navy px-5 text-[12.5px] font-semibold text-white hover:bg-navy-800 disabled:opacity-50"
                  >
                    {savingProfile && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>Save Profile</span>
                  </button>
                </form>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
