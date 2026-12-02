import React, { useEffect, useState } from 'react';
import {
  Sparkles,
  KeyRound,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  Trash2,
  Play,
  RefreshCw,
  ShieldCheck,
  ExternalLink,
  Clock,
  Cpu,
  Lock,
  Loader2,
  Eye,
  EyeOff
} from 'lucide-react';
import { getAdminAuthHeaders } from '../utils/adminAuthHeaders.ts';
import { safeFetchJson } from '../utils/safeFetch.ts';
import { formatAud } from '../utils/pricing.ts';
import {
  isFirebaseAdminSignedIn,
  syncAllProductsToFirestore,
  saveGeminiVaultToFirestore,
  loadGeminiVaultFromFirestore,
  clearGeminiKeyFromFirestoreVault
} from '../utils/firestoreSync.ts';

interface SupportedModel {
  id: string;
  label: string;
  description: string;
}

interface GeminiSettingsStatus {
  hasKey: boolean;
  hasAdminStoredKey: boolean;
  hasEnvironmentKey: boolean;
  keySource: 'admin_stored' | 'environment' | 'none';
  maskedKey: string | null;
  keyUpdatedAt: string | null;
  keyUpdatedBy: string | null;
  selectedModel: string;
  supportedModels: SupportedModel[];
  autoApplyVerifiedMatches: boolean;
  connectionStatus: 'connected' | 'error' | 'saved_untested' | 'not_configured';
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
  lastTestModel: string | null;
  lastTestMessage: string | null;
  lastTestError?: string | null;
  lastSuccessfulConnectedAt?: string | null;
  lastSuccessfulModel?: string | null;
  lastTestLatencyMs: number | null;
  lastRunAt: string | null;
  lastRunSummary: string | null;
  updatedAt: string;
  updatedBy: string;
}

interface PriceCheckItemResult {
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
  matchVerdict: 'exact_match' | 'ambiguous' | 'mismatch' | 'skipped';
  confidenceScore: number;
  matchedSignals: string[];
  conflictReasons: string[];
  missingDataFlags: string[];
  previousSupplierCostAUD: number | null;
  verifiedCentreComPriceAUD: number | null;
  previousSellingPriceAUD: number | null;
  newSellingPriceAUD: number | null;
  appliedRule: string;
  stockStatus: string;
  suspiciousWarning: string | null;
  geminiAnalysisNote: string | null;
  lastCheckedAt: string;
  lastSuccessfulCheckAt: string | null;
  message: string;
}

interface PriceCheckRunSummary {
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
  items: PriceCheckItemResult[];
}

interface AdminGeminiAutomationSectionProps {
  onCatalogueUpdated?: () => void;
}

export const AdminGeminiAutomationSection: React.FC<AdminGeminiAutomationSectionProps> = ({
  onCatalogueUpdated
}) => {
  const [settings, setSettings] = useState<GeminiSettingsStatus | null>(null);
  const [loadingSettings, setLoadingSettings] = useState(true);
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [selectedModel, setSelectedModel] = useState('gemini-4-hydrogen');
  const [autoApply, setAutoApply] = useState(true);

  const [savingKey, setSavingKey] = useState(false);
  const [testingConn, setTestingConn] = useState(false);
  const [removingKey, setRemovingKey] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);

  const [scope, setScope] = useState<'all' | 'stale' | 'published'>('stale');
  const [category, setCategory] = useState<string>('all');
  const [batchLimit, setBatchLimit] = useState<number>(10);
  const [runningPriceCheck, setRunningPriceCheck] = useState(false);
  const [lastRun, setLastRun] = useState<PriceCheckRunSummary | null>(null);

  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [vaultSynced, setVaultSynced] = useState(false);

  const loadSettings = async () => {
    setLoadingSettings(true);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        settings?: GeminiSettingsStatus;
        error?: string;
      }>('/api/admin/gemini-settings', { headers });
      if (!ok || !data?.success || !data.settings) {
        throw new Error(error || data?.error || 'Unable to load Gemini settings');
      }

      let activeSettings = data.settings;

      // Auto-hydrate server runtime from encrypted Firestore vault after Vercel cold start / redeploy
      if (isFirebaseAdminSignedIn()) {
        const fsVault = await loadGeminiVaultFromFirestore().catch(() => null);
        if (fsVault?.ciphertext && fsVault?.iv && fsVault?.tag) {
          setVaultSynced(true);
          if (!activeSettings.hasAdminStoredKey) {
            const hydHeaders = await getAdminAuthHeaders(true);
            const hydRes = await safeFetchJson<{
              success: boolean;
              hydrated?: boolean;
              settings?: GeminiSettingsStatus;
              error?: string;
            }>('/api/admin/gemini-settings/hydrate', {
              method: 'POST',
              headers: hydHeaders,
              body: JSON.stringify({ firestoreEnvelope: fsVault, settingsMeta: fsVault })
            });
            if (hydRes.ok && hydRes.data?.hydrated && hydRes.data.settings) {
              activeSettings = hydRes.data.settings;
              setNotice('Restored encrypted Gemini API key automatically from Firestore vault.');
            } else if (hydRes.data?.error && !activeSettings.hasEnvironmentKey) {
              setErrorMsg(hydRes.data.error);
            }
          }
        } else {
          setVaultSynced(false);
        }
      }

      setSettings(activeSettings);
      setSelectedModel(activeSettings.selectedModel);
      setAutoApply(activeSettings.autoApplyVerifiedMatches);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to load Gemini AI settings');
    } finally {
      setLoadingSettings(false);
    }
  };

  useEffect(() => {
    loadSettings();
  }, []);

  const handleSaveApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setNotice(null);
    const trimmed = apiKeyInput.trim();
    if (!trimmed) {
      setErrorMsg('Enter your Google Gemini API key before saving.');
      return;
    }
    setSavingKey(true);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        message?: string;
        settings?: GeminiSettingsStatus;
        firestoreEnvelope?: Record<string, any> | null;
        error?: string;
      }>('/api/admin/gemini-settings/key', {
        method: 'POST',
        headers,
        body: JSON.stringify({ apiKey: trimmed })
      });
      if (!ok || !data?.success || !data.settings) {
        throw new Error(error || data?.error || 'Failed to save API key');
      }

      const savedToVault = await saveGeminiVaultToFirestore({
        envelope: data.firestoreEnvelope || null,
        settings: data.settings
      });
      setVaultSynced(savedToVault || Boolean(data.firestoreEnvelope));

      setSettings(data.settings);
      setApiKeyInput('');
      setShowKeyInput(false);
      setNotice(
        savedToVault
          ? 'Google Gemini API key encrypted, saved on the server, and backed up in Firestore vault.'
          : data.message || 'API key encrypted and saved on the server.'
      );
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not save Gemini API key');
    } finally {
      setSavingKey(false);
    }
  };

  const handleTestConnection = async () => {
    setErrorMsg(null);
    setNotice(null);
    setTestingConn(true);
    try {
      const headers = await getAdminAuthHeaders(true);
      const payload: Record<string, string> = { model: selectedModel };
      if (apiKeyInput.trim()) {
        payload.apiKey = apiKeyInput.trim();
      }
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        result?: { ok: boolean; model: string; latencyMs: number; message: string; source: string };
        settings?: GeminiSettingsStatus;
        error?: string;
      }>('/api/admin/gemini-settings/test', {
        method: 'POST',
        headers,
        body: JSON.stringify(payload)
      });
      if (data?.settings) {
        setSettings(data.settings);
        if (isFirebaseAdminSignedIn()) {
          await saveGeminiVaultToFirestore({ settings: data.settings });
        }
      }
      if (!ok || !data?.success) {
        throw new Error(data?.result?.message || error || data?.error || 'Connection test failed');
      }
      setNotice(data.result?.message || `Connected cleanly to ${selectedModel}.`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gemini connection test failed');
    } finally {
      setTestingConn(false);
    }
  };

  const handleRemoveApiKey = async () => {
    setErrorMsg(null);
    setNotice(null);
    setRemovingKey(true);
    try {
      const headers = await getAdminAuthHeaders();
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        message?: string;
        settings?: GeminiSettingsStatus;
        error?: string;
      }>('/api/admin/gemini-settings/key', {
        method: 'DELETE',
        headers
      });
      if (!ok || !data?.success || !data.settings) {
        throw new Error(error || data?.error || 'Failed to remove API key');
      }
      await clearGeminiKeyFromFirestoreVault(data.settings);
      setVaultSynced(false);
      setSettings(data.settings);
      setApiKeyInput('');
      setConfirmRemove(false);
      setNotice('Admin-stored Gemini API key removed from server and Firestore vault.');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Could not remove API key');
    } finally {
      setRemovingKey(false);
    }
  };

  const handleSaveModelAndAutomation = async (nextModel: string, nextAutoApply: boolean) => {
    setErrorMsg(null);
    setNotice(null);
    setSavingConfig(true);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        message?: string;
        settings?: GeminiSettingsStatus;
        error?: string;
      }>('/api/admin/gemini-settings', {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          selectedModel: nextModel,
          autoApplyVerifiedMatches: nextAutoApply
        })
      });
      if (!ok || !data?.success || !data.settings) {
        throw new Error(error || data?.error || 'Failed to save Gemini automation settings');
      }
      await saveGeminiVaultToFirestore({ settings: data.settings });
      setSettings(data.settings);
      setSelectedModel(data.settings.selectedModel);
      setAutoApply(data.settings.autoApplyVerifiedMatches);
      setNotice(`Saved model (${data.settings.selectedModel}) & automation policy.`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to update Gemini settings');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleRunManualPriceCheck = async () => {
    setErrorMsg(null);
    setNotice(null);
    setRunningPriceCheck(true);
    try {
      const headers = await getAdminAuthHeaders(true);
      const { ok, data, error } = await safeFetchJson<{
        success: boolean;
        run?: PriceCheckRunSummary;
        settings?: GeminiSettingsStatus;
        error?: string;
      }>('/api/admin/gemini-price-updater/run', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          scope,
          category,
          limit: batchLimit
        })
      });

      if (!ok || !data?.success || !data.run) {
        throw new Error(error || data?.error || 'Manual Centre Com price check failed');
      }

      setLastRun(data.run);
      if (data.settings) setSettings(data.settings);
      setNotice(data.run.summaryText);

      if (data.run.updatedCount > 0 && isFirebaseAdminSignedIn()) {
        const prodRes = await safeFetchJson<any>('/api/firebase/products', {
          headers: await getAdminAuthHeaders()
        });
        if (prodRes.ok && Array.isArray(prodRes.data?.products)) {
          await syncAllProductsToFirestore(prodRes.data.products);
        }
      }
      onCatalogueUpdated?.();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Automated price check failed');
    } finally {
      setRunningPriceCheck(false);
    }
  };

  const statusBadge = (() => {
    const st = settings?.connectionStatus || 'not_configured';
    if (st === 'connected') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
          <CheckCircle2 className="w-3.5 h-3.5" />
          Connected
        </span>
      );
    }
    if (st === 'error') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-rose-50 text-rose-700 border border-rose-200">
          <XCircle className="w-3.5 h-3.5" />
          Connection Error
        </span>
      );
    }
    if (st === 'saved_untested') {
      return (
        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
          <Clock className="w-3.5 h-3.5" />
          Key Saved (Untested)
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200">
        <AlertTriangle className="w-3.5 h-3.5" />
        Not Configured
      </span>
    );
  })();

  const outcomeBadge = (outcome: PriceCheckItemResult['outcome']) => {
    switch (outcome) {
      case 'updated':
        return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800">Updated</span>;
      case 'unchanged':
        return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700">Verified Unchanged</span>;
      case 'flagged_for_review':
        return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">Needs Review</span>;
      case 'mismatch_blocked':
        return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-100 text-rose-800">Mismatch Blocked</span>;
      case 'unavailable':
        return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-200 text-slate-700">Unavailable</span>;
      case 'skipped_paused':
        return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-indigo-100 text-indigo-700">Paused</span>;
      default:
        return <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-rose-50 text-rose-700">Check Failed</span>;
    }
  };

  return (
    <div className="space-y-6">
      {/* Alerts */}
      {errorMsg && (
        <div className="p-4 rounded-2xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-bold flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <XCircle className="w-4 h-4 shrink-0 text-rose-600" />
            <span>{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg(null)} className="text-rose-500 hover:text-rose-800">
            ✕
          </button>
        </div>
      )}

      {notice && (
        <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            <span>{notice}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} className="text-emerald-600 hover:text-emerald-900">
            ✕
          </button>
        </div>
      )}

      {/* Main Header & Status */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-amber-500/10 text-amber-700 border border-amber-500/20 mb-1.5">
              <Lock className="w-3 h-3" />
              Admin-Only Server Vault (AES-256-GCM)
            </div>
            <h2 className="text-xl font-black text-slate-900 flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-amber-500" />
              <span>Gemini AI Settings</span>
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Securely manage your Google Gemini API key on the server and run Gemini-assisted Centre Com Australia price checks.
            </p>
          </div>
          <div className="flex items-center gap-2 self-start sm:self-center">
            {statusBadge}
            <button
              type="button"
              onClick={loadSettings}
              disabled={loadingSettings}
              className="p-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 transition-colors"
              title="Refresh Gemini connection status"
            >
              <RefreshCw className={`w-4 h-4 ${loadingSettings ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Status Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[10px] font-bold uppercase text-slate-500">Stored API Key</div>
            <div className="font-mono font-bold text-slate-900">
              {settings?.maskedKey || 'No key saved'}
            </div>
            <div className="text-[11px] text-slate-500">
              Source:{' '}
              {settings?.keySource === 'admin_stored'
                ? vaultSynced
                  ? 'Encrypted Server + Firestore Vault'
                  : 'Admin Encrypted Storage'
                : settings?.keySource === 'environment'
                ? 'Vercel Env (GEMINI_API_KEY)'
                : 'Not configured'}
            </div>
            <div className="text-[10px] font-semibold text-emerald-700">
              {vaultSynced
                ? 'Firestore Vault Backed Up'
                : settings?.hasEnvironmentKey
                ? 'Vercel Env Fallback Ready'
                : 'Set QTR_SECRETS_KEY or GEMINI_API_KEY in Vercel'}
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[10px] font-bold uppercase text-slate-500">Selected Gemini Model</div>
            <div className="font-mono font-bold text-slate-900 flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-amber-500" />
              <span>{settings?.selectedModel || selectedModel}</span>
            </div>
            <div className="text-[11px] text-slate-500">Server-side @google/genai SDK</div>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[10px] font-bold uppercase text-slate-500">Last Successful Connection</div>
            <div className="font-bold text-slate-900 truncate">
              {settings?.lastSuccessfulConnectedAt
                ? new Date(settings.lastSuccessfulConnectedAt).toLocaleString('en-AU')
                : 'Never connected'}
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              {settings?.lastSuccessfulModel ? `Verified on ${settings.lastSuccessfulModel}` : 'Run Test Connection'}
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[10px] font-bold uppercase text-slate-500">Last Connection Test</div>
            <div className="font-bold text-slate-900 truncate" title={settings?.lastTestMessage || ''}>
              {settings?.lastTestedAt
                ? `${settings.lastTestOk ? 'OK' : 'Failed'}${settings.lastTestLatencyMs ? ` · ${settings.lastTestLatencyMs} ms` : ''}`
                : 'Not tested yet'}
            </div>
            <div className="text-[11px] text-slate-500 truncate">
              {settings?.lastTestedAt ? new Date(settings.lastTestedAt).toLocaleString('en-AU') : 'Click Test Connection'}
            </div>
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 border border-slate-200 space-y-1">
            <div className="text-[10px] font-bold uppercase text-slate-500">Last Price-Check Run</div>
            <div className="font-bold text-slate-900">
              {settings?.lastRunAt ? new Date(settings.lastRunAt).toLocaleString('en-AU') : 'No run recorded'}
            </div>
            <div className="text-[11px] text-slate-500 truncate" title={settings?.lastRunSummary || ''}>
              {settings?.lastRunSummary || 'Ready for manual check'}
            </div>
          </div>
        </div>

        {(settings?.lastTestError || !settings?.hasKey || settings?.lastTestMessage) && (
          <div className="space-y-2">
            {(settings?.lastTestError || (!settings?.hasKey && !loadingSettings)) && (
              <div className="px-4 py-3 rounded-xl text-xs border bg-rose-50/80 border-rose-200 text-rose-800 flex items-start gap-2">
                <XCircle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                <div>
                  <span className="font-bold">Error Messages:</span>{' '}
                  {settings?.lastTestError ||
                    'No Google Gemini API key is configured. Enter your key below and save it on the server.'}
                </div>
              </div>
            )}
            {settings?.lastTestMessage && !settings?.lastTestError && (
              <div
                className={`px-4 py-2.5 rounded-xl text-xs border ${
                  settings.lastTestOk === true
                    ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800'
                    : 'bg-slate-50 border-slate-200 text-slate-700'
                }`}
              >
                <span className="font-bold">Diagnostic:</span> {settings.lastTestMessage}
              </div>
            )}
          </div>
        )}

        {/* API Key Input & Actions */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 pt-1">
          <form onSubmit={handleSaveApiKey} className="space-y-3 p-4 rounded-2xl border border-slate-200 bg-slate-50/70">
            <div className="flex items-center justify-between">
              <label htmlFor="gemini-api-key-input" className="text-xs font-black text-slate-800 flex items-center gap-1.5">
                <KeyRound className="w-4 h-4 text-amber-500" />
                <span>Google Gemini API Key</span>
              </label>
              <span className="text-[11px] text-slate-500">Never exposed to frontend or public APIs</span>
            </div>

            <div className="relative">
              <input
                id="gemini-api-key-input"
                type={showKeyInput ? 'text' : 'password'}
                autoComplete="off"
                spellCheck={false}
                value={apiKeyInput}
                onChange={(e) => setApiKeyInput(e.target.value)}
                placeholder={
                  settings?.hasKey
                    ? `Replace stored key (${settings.maskedKey || 'configured'})...`
                    : 'Paste your Google AI Studio Gemini API key...'
                }
                className="w-full pr-10 pl-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-xs font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
              <button
                type="button"
                onClick={() => setShowKeyInput((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                aria-label={showKeyInput ? 'Hide API key input' : 'Show API key input'}
              >
                {showKeyInput ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                disabled={savingKey || !apiKeyInput.trim()}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-black disabled:opacity-50 text-amber-400 font-bold text-xs flex items-center gap-1.5 transition-colors"
              >
                {savingKey ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                <span>{savingKey ? 'Encrypting & Saving...' : 'Save API Key'}</span>
              </button>

              <button
                type="button"
                onClick={handleTestConnection}
                disabled={testingConn || (!settings?.hasKey && !apiKeyInput.trim())}
                className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs flex items-center gap-1.5 transition-colors"
              >
                {testingConn ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                <span>{testingConn ? 'Testing...' : 'Test Connection'}</span>
              </button>

              {settings?.hasAdminStoredKey && !confirmRemove && (
                <button
                  type="button"
                  onClick={() => setConfirmRemove(true)}
                  className="px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-xs flex items-center gap-1.5 transition-colors"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remove API Key</span>
                </button>
              )}

              {confirmRemove && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleRemoveApiKey}
                    disabled={removingKey}
                    className="px-3 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold text-xs"
                  >
                    {removingKey ? 'Removing...' : 'Confirm Remove'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRemove(false)}
                    className="px-2.5 py-2 rounded-xl bg-slate-200 text-slate-700 font-bold text-xs"
                  >
                    Cancel
                  </button>
                </div>
              )}
            </div>
          </form>

          {/* Model & Automation Policy */}
          <div className="space-y-3 p-4 rounded-2xl border border-slate-200 bg-slate-50/70">
            <label htmlFor="gemini-model-select" className="block text-xs font-black text-slate-800">
              Active Gemini Model &amp; Verification Policy
            </label>

            <select
              id="gemini-model-select"
              value={selectedModel}
              onChange={(e) => {
                const nextModel = e.target.value;
                setSelectedModel(nextModel);
                handleSaveModelAndAutomation(nextModel, autoApply);
              }}
              disabled={savingConfig}
              className="w-full px-3.5 py-2.5 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
            >
              {(settings?.supportedModels || [
                { id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Recommended Default)', description: '' },
                { id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash Lite (High Speed)', description: '' },
                { id: 'gemini-4-neon', label: 'Gemini 4 Neon (Complex Reasoning · Paid Key)', description: '' },
                { id: 'gemini-4-carbon', label: 'Gemini 4 Carbon (Deep Reasoning · Paid Key)', description: '' }
              ]).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ))}
            </select>

            <label className="flex items-start gap-2.5 pt-1 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoApply}
                disabled={savingConfig}
                onChange={(e) => {
                  const next = e.target.checked;
                  setAutoApply(next);
                  handleSaveModelAndAutomation(selectedModel, next);
                }}
                className="mt-0.5 rounded border-slate-300 text-amber-500 focus:ring-amber-500"
              />
              <span className="text-xs text-slate-700 leading-relaxed">
                <span className="font-bold text-slate-900">Auto-apply verified exact matches</span> when supplier price
                shifts are within the suspicious threshold (suspicious jumps, mismatched specs, or ambiguous listings
                always stay queued for manual admin review).
              </span>
            </label>

            <div className="text-[11px] text-slate-500 bg-white rounded-xl p-2.5 border border-slate-200">
              All selling price adjustments use QTR&apos;s existing <span className="font-semibold">computeSellingPrice</span>{' '}
              markup rules applied once to verified Centre Com supplier cost, preserving locked prices, product overrides,
              paused monitoring flags, and past customer order snapshots.
            </div>
          </div>
        </div>
      </div>

      {/* Manual Centre Com Price Check Panel */}
      <div className="bg-white rounded-3xl border border-slate-200 p-6 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4">
          <div>
            <h3 className="text-base font-black text-slate-900">
              Manual Centre Com Price Check &amp; Multi-Signal Verification
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Verifies manufacturer, SKU/MPN, capacity/DDR/socket/wattage, availability, and live AUD pricing strictly from{' '}
              <span className="font-mono">centrecom.com.au</span>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as 'all' | 'stale' | 'published')}
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800"
              aria-label="Price check product scope"
            >
              <option value="stale">Stale / Unchecked / Review Queue</option>
              <option value="published">Published Builder Parts Only</option>
              <option value="all">All Monitored Catalogue Parts</option>
            </select>

            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800"
              aria-label="Category filter"
            >
              <option value="all">All Categories</option>
              <option value="cpu">CPUs</option>
              <option value="gpu">GPUs</option>
              <option value="motherboard">Motherboards</option>
              <option value="ram">RAM</option>
              <option value="storage">Storage</option>
              <option value="cooler">Coolers</option>
              <option value="case">Cases</option>
              <option value="psu">PSUs</option>
              <option value="os">OS</option>
            </select>

            <select
              value={batchLimit}
              onChange={(e) => setBatchLimit(Number(e.target.value))}
              className="px-3 py-2 rounded-xl border border-slate-300 bg-white text-xs font-bold text-slate-800"
              aria-label="Batch size limit"
            >
              <option value={5}>Check 5 items</option>
              <option value={10}>Check 10 items</option>
              <option value={20}>Check 20 items</option>
              <option value={35}>Check 35 items</option>
            </select>

            <button
              type="button"
              onClick={handleRunManualPriceCheck}
              disabled={runningPriceCheck}
              className="px-4 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-slate-950 font-black text-xs flex items-center gap-1.5 shadow-xs transition-colors"
            >
              {runningPriceCheck ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>{runningPriceCheck ? 'Checking Centre Com...' : 'Run Manual Price Check'}</span>
            </button>
          </div>
        </div>

        {/* Run Summary & Results Table */}
        {lastRun && (
          <div className="space-y-3 pt-2">
            <div className="p-3.5 rounded-2xl bg-slate-900 text-slate-100 text-xs flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-amber-400">{lastRun.summaryText}</div>
              <div className="text-[11px] text-slate-400 font-mono">
                Model: {lastRun.modelUsed} · {new Date(lastRun.completedAt).toLocaleTimeString('en-AU')}
              </div>
            </div>

            <div className="overflow-x-auto border border-slate-200 rounded-2xl">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 text-slate-500 text-[10px] uppercase tracking-wider">
                  <tr>
                    <th className="p-3">Product &amp; SKU</th>
                    <th className="p-3">Outcome</th>
                    <th className="p-3">Match Signals</th>
                    <th className="p-3">Centre Com AUD</th>
                    <th className="p-3">QTR Selling AUD</th>
                    <th className="p-3">Stock &amp; Rule</th>
                    <th className="p-3">Notes / Flags</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lastRun.items.map((item) => (
                    <tr key={item.productId} className="hover:bg-slate-50/70 align-top">
                      <td className="p-3">
                        <div className="font-bold text-slate-900">
                          {item.manufacturer} {item.model}
                        </div>
                        <div className="text-[11px] font-mono text-slate-500">
                          SKU: {item.sku} · {item.category.toUpperCase()}
                        </div>
                        {item.productUrl && (
                          <a
                            href={item.productUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-[11px] text-amber-600 hover:underline mt-0.5"
                          >
                            <span>Centre Com listing</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </td>
                      <td className="p-3 space-y-1">
                        <div>{outcomeBadge(item.outcome)}</div>
                        <div className="text-[10px] text-slate-500">
                          {item.verificationSource === 'gemini_grounded_centrecom'
                            ? 'Gemini Grounded'
                            : item.verificationSource === 'centrecom_html'
                            ? 'Direct Page Parse'
                            : 'No source'}
                        </div>
                      </td>
                      <td className="p-3">
                        <div className="font-semibold text-slate-800">
                          {item.matchVerdict} ({item.confidenceScore}/100)
                        </div>
                        {item.matchedSignals.slice(0, 3).map((sig, i) => (
                          <div key={i} className="text-[11px] text-emerald-700">
                            ✓ {sig}
                          </div>
                        ))}
                        {item.conflictReasons.map((c, i) => (
                          <div key={i} className="text-[11px] text-rose-700 font-semibold">
                            ✕ {c}
                          </div>
                        ))}
                      </td>
                      <td className="p-3 font-mono">
                        <div className="text-slate-500 line-through text-[11px]">
                          {item.previousSupplierCostAUD ? formatAud(item.previousSupplierCostAUD) : '—'}
                        </div>
                        <div className="font-bold text-slate-900">
                          {item.verifiedCentreComPriceAUD ? formatAud(item.verifiedCentreComPriceAUD) : 'Unverified'}
                        </div>
                      </td>
                      <td className="p-3 font-mono">
                        <div className="text-slate-500 text-[11px]">
                          Prev: {item.previousSellingPriceAUD ? formatAud(item.previousSellingPriceAUD) : '—'}
                        </div>
                        <div className="font-bold text-slate-900">
                          {item.newSellingPriceAUD ? formatAud(item.newSellingPriceAUD) : '—'}
                        </div>
                      </td>
                      <td className="p-3">
                        <div className="font-semibold text-slate-800">{item.stockStatus}</div>
                        <div className="text-[11px] text-slate-500">{item.appliedRule}</div>
                      </td>
                      <td className="p-3 max-w-xs space-y-1">
                        <div className="text-slate-700">{item.message}</div>
                        {item.suspiciousWarning && (
                          <div className="text-[11px] text-amber-800 font-semibold">
                            ⚠ {item.suspiciousWarning}
                          </div>
                        )}
                        {item.missingDataFlags.length > 0 && (
                          <div className="text-[11px] text-slate-500">
                            Missing/Check: {item.missingDataFlags.join(', ')}
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                  {lastRun.items.length === 0 && (
                    <tr>
                      <td colSpan={7} className="p-6 text-center text-slate-400">
                        No products matched the selected scope/category filter.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
