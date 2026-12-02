import crypto from 'node:crypto';
import fs from 'node:fs';
import { GoogleGenAI, Type } from '@google/genai';
import { readDatabase, writeDatabase, appendSecurityLog, type GeminiAutomationConfig } from './db.ts';
import { getWritableDataDir, getWritableDataPath } from './storageDir.ts';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';

export const SUPPORTED_GEMINI_MODELS = [
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen (Recommended Default)',
    description: 'Fast, accurate structured verification, Centre Com matching & price anomaly checks.'
  },
  {
    id: 'gemini-3.1-flash-lite',
    label: 'Gemini 3.1 Flash Lite (High Speed)',
    description: 'Ultra-low-latency text and classification model for rapid batch audits.'
  },
  {
    id: 'gemini-4-neon',
    label: 'Gemini 4 Neon (Complex Reasoning · Paid Key)',
    description: 'Advanced multi-factor hardware & compatibility reasoning (requires billing-enabled key).'
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini 4 Carbon (Deep Reasoning · Paid Key)',
    description: 'Maximum reasoning depth for ambiguous multi-spec audits (requires billing-enabled key).'
  }
] as const;

const ALLOWED_MODEL_IDS = new Set<string>(SUPPORTED_GEMINI_MODELS.map((m) => m.id));

export interface EncryptedSecretFile {
  v: 1;
  iv: string;
  tag: string;
  ciphertext: string;
  maskedPreview: string;
  updatedAt: string;
  updatedBy: string;
}

const SECRET_FILENAME = '.qtr-gemini-secret.enc.json';
const MASTER_KEY_FILENAME = '.qtr-master.key';

function getOrCreateEncryptionKey(): Buffer {
  const envSecret = process.env.QTR_SECRETS_KEY || process.env.SESSION_SECRET;
  if (envSecret && envSecret.trim().length >= 8) {
    return crypto.createHash('sha256').update(envSecret.trim()).digest();
  }

  getWritableDataDir();
  const keyPath = getWritableDataPath(MASTER_KEY_FILENAME);
  if (fs.existsSync(keyPath)) {
    const raw = fs.readFileSync(keyPath, 'utf-8').trim();
    if (/^[a-f0-9]{64}$/i.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
  }

  const generated = crypto.randomBytes(32);
  try {
    fs.writeFileSync(keyPath, generated.toString('hex'), { mode: 0o600 });
  } catch {
    // Fallback in strictly read-only scenarios
  }
  return generated;
}

function encryptSecret(plaintext: string): { iv: string; tag: string; ciphertext: string } {
  const key = getOrCreateEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    ciphertext: encrypted.toString('base64')
  };
}

function decryptSecret(payload: EncryptedSecretFile): string | null {
  try {
    const key = getOrCreateEncryptionKey();
    const iv = Buffer.from(payload.iv, 'base64');
    const tag = Buffer.from(payload.tag, 'base64');
    const ciphertext = Buffer.from(payload.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8').trim() || null;
  } catch {
    return null;
  }
}

export function maskApiKey(key: string | null | undefined): string | null {
  if (!key || typeof key !== 'string') return null;
  const trimmed = key.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 8) return '••••••••';
  return `${trimmed.slice(0, 4)}••••••••${trimmed.slice(-4)}`;
}

export function sanitizeModelId(model: string | null | undefined): string {
  const trimmed = typeof model === 'string' ? model.trim() : '';
  if (ALLOWED_MODEL_IDS.has(trimmed)) return trimmed;
  return DEFAULT_GEMINI_MODEL;
}

function readSecretEnvelope(): EncryptedSecretFile | null {
  try {
    getWritableDataDir();
    const secretPath = getWritableDataPath(SECRET_FILENAME);
    if (!fs.existsSync(secretPath)) return null;
    const raw = fs.readFileSync(secretPath, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && parsed.v === 1 && parsed.iv && parsed.tag && parsed.ciphertext) {
      return parsed as EncryptedSecretFile;
    }
    return null;
  } catch {
    return null;
  }
}

export function getEncryptedSecretEnvelopeForFirestore(): EncryptedSecretFile | null {
  return readSecretEnvelope();
}

export function hydrateEncryptedSecretEnvelope(
  envelopeInput: Partial<EncryptedSecretFile> | null | undefined,
  configMeta?: Partial<GeminiAutomationConfig> | null,
  adminEmail = 'Workshop Admin'
): { hydrated: boolean; maskedPreview?: string; error?: string } {
  if (
    !envelopeInput ||
    Number(envelopeInput.v || 1) !== 1 ||
    typeof envelopeInput.iv !== 'string' ||
    typeof envelopeInput.tag !== 'string' ||
    typeof envelopeInput.ciphertext !== 'string' ||
    !envelopeInput.iv.trim() ||
    !envelopeInput.tag.trim() ||
    !envelopeInput.ciphertext.trim()
  ) {
    return { hydrated: false, error: 'Missing or invalid encrypted Gemini envelope.' };
  }

  const candidate: EncryptedSecretFile = {
    v: 1,
    iv: envelopeInput.iv.trim(),
    tag: envelopeInput.tag.trim(),
    ciphertext: envelopeInput.ciphertext.trim(),
    maskedPreview: String(envelopeInput.maskedPreview || '••••••••').slice(0, 64),
    updatedAt: String(envelopeInput.updatedAt || new Date().toISOString()),
    updatedBy: String(envelopeInput.updatedBy || adminEmail)
  };

  const decrypted = decryptSecret(candidate);
  if (!decrypted) {
    return {
      hydrated: false,
      error:
        'Saved Firestore Gemini vault could not be decrypted on this server instance. Set QTR_SECRETS_KEY consistently in Vercel or re-save your API key once.'
    };
  }

  getWritableDataDir();
  const secretPath = getWritableDataPath(SECRET_FILENAME);
  fs.writeFileSync(secretPath, JSON.stringify(candidate, null, 2), { mode: 0o600 });

  if (configMeta && typeof configMeta === 'object') {
    updateGeminiAutomationConfig(
      {
        selectedModel: configMeta.selectedModel,
        autoApplyVerifiedMatches: configMeta.autoApplyVerifiedMatches,
        lastTestedAt: configMeta.lastTestedAt ?? undefined,
        lastTestOk: configMeta.lastTestOk ?? undefined,
        lastTestModel: configMeta.lastTestModel ?? undefined,
        lastTestMessage: configMeta.lastTestMessage ?? undefined,
        lastTestError: configMeta.lastTestError ?? undefined,
        lastSuccessfulConnectedAt: configMeta.lastSuccessfulConnectedAt ?? undefined,
        lastSuccessfulModel: configMeta.lastSuccessfulModel ?? undefined,
        lastTestLatencyMs: configMeta.lastTestLatencyMs ?? undefined,
        lastRunAt: configMeta.lastRunAt ?? undefined,
        lastRunSummary: configMeta.lastRunSummary ?? undefined
      },
      adminEmail
    );
  }

  appendSecurityLog({
    actorEmail: adminEmail,
    action: 'hydrate_gemini_api_key',
    target: 'gemini_settings',
    outcome: 'allowed',
    detail: `Hydrated encrypted Gemini API key from Firestore vault (${candidate.maskedPreview})`
  });

  return { hydrated: true, maskedPreview: candidate.maskedPreview };
}

export function getAdminStoredGeminiApiKey(): string | null {
  const envelope = readSecretEnvelope();
  if (!envelope) return null;
  return decryptSecret(envelope);
}

export function getEffectiveGeminiApiKey(): {
  apiKey: string | null;
  source: 'admin_stored' | 'environment' | 'none';
} {
  const adminKey = getAdminStoredGeminiApiKey();
  if (adminKey) {
    return { apiKey: adminKey, source: 'admin_stored' };
  }
  const envKey = process.env.GEMINI_API_KEY?.trim();
  if (envKey && envKey !== 'MY_GEMINI_API_KEY') {
    return { apiKey: envKey, source: 'environment' };
  }
  return { apiKey: null, source: 'none' };
}

export function hasActiveGeminiKey(): boolean {
  return Boolean(getEffectiveGeminiApiKey().apiKey);
}

export function getGeminiAutomationConfig(): GeminiAutomationConfig {
  const db = readDatabase();
  const cfg = db.geminiAutomationConfig;
  return {
    selectedModel: sanitizeModelId(cfg?.selectedModel),
    autoApplyVerifiedMatches: cfg?.autoApplyVerifiedMatches !== false,
    lastTestedAt: cfg?.lastTestedAt ?? null,
    lastTestOk: cfg?.lastTestOk ?? null,
    lastTestModel: cfg?.lastTestModel ?? null,
    lastTestMessage: cfg?.lastTestMessage ?? null,
    lastTestError: cfg?.lastTestError ?? null,
    lastSuccessfulConnectedAt: cfg?.lastSuccessfulConnectedAt ?? (cfg?.lastTestOk ? cfg?.lastTestedAt ?? null : null),
    lastSuccessfulModel: cfg?.lastSuccessfulModel ?? (cfg?.lastTestOk ? cfg?.lastTestModel ?? null : null),
    lastTestLatencyMs: cfg?.lastTestLatencyMs ?? null,
    lastRunAt: cfg?.lastRunAt ?? null,
    lastRunSummary: cfg?.lastRunSummary ?? null,
    updatedAt: cfg?.updatedAt || new Date().toISOString(),
    updatedBy: cfg?.updatedBy || 'system'
  };
}

export function updateGeminiAutomationConfig(
  updates: Partial<GeminiAutomationConfig>,
  actorEmail = 'Workshop Admin'
): GeminiAutomationConfig {
  const db = readDatabase();
  const current = getGeminiAutomationConfig();
  const next: GeminiAutomationConfig = {
    ...current,
    ...updates,
    selectedModel: sanitizeModelId(updates.selectedModel ?? current.selectedModel),
    autoApplyVerifiedMatches:
      updates.autoApplyVerifiedMatches !== undefined
        ? Boolean(updates.autoApplyVerifiedMatches)
        : current.autoApplyVerifiedMatches,
    updatedAt: new Date().toISOString(),
    updatedBy: actorEmail
  };
  db.geminiAutomationConfig = next;
  writeDatabase(db);
  return next;
}

export function saveAdminGeminiApiKey(apiKeyInput: string, adminEmail: string) {
  const trimmed = typeof apiKeyInput === 'string' ? apiKeyInput.trim() : '';
  if (!trimmed || trimmed.length < 16 || /\s/.test(trimmed)) {
    throw new Error('Please enter a valid Google Gemini API key (no spaces, at least 16 characters).');
  }

  getWritableDataDir();
  const secretPath = getWritableDataPath(SECRET_FILENAME);
  const encrypted = encryptSecret(trimmed);
  const maskedPreview = maskApiKey(trimmed) || '••••••••';
  const now = new Date().toISOString();

  const envelope: EncryptedSecretFile = {
    v: 1,
    ...encrypted,
    maskedPreview,
    updatedAt: now,
    updatedBy: adminEmail
  };

  fs.writeFileSync(secretPath, JSON.stringify(envelope, null, 2), { mode: 0o600 });

  // Reset test state when key is replaced so the new key must be verified independently
  updateGeminiAutomationConfig(
    {
      lastTestedAt: null,
      lastTestOk: null,
      lastTestError: null,
      lastSuccessfulConnectedAt: null,
      lastSuccessfulModel: null,
      lastTestMessage: 'New API key saved. Click Test Connection to verify.'
    },
    adminEmail
  );

  appendSecurityLog({
    actorEmail: adminEmail,
    action: 'save_gemini_api_key',
    target: 'gemini_settings',
    outcome: 'allowed',
    detail: `Stored encrypted Gemini API key (${maskedPreview})`
  });

  return getSafeGeminiSettingsStatus();
}

export function removeAdminGeminiApiKey(adminEmail: string) {
  getWritableDataDir();
  const secretPath = getWritableDataPath(SECRET_FILENAME);
  if (fs.existsSync(secretPath)) {
    fs.unlinkSync(secretPath);
  }

  updateGeminiAutomationConfig(
    {
      lastTestedAt: null,
      lastTestOk: null,
      lastTestError: null,
      lastSuccessfulConnectedAt: null,
      lastSuccessfulModel: null,
      lastTestMessage: null
    },
    adminEmail
  );

  appendSecurityLog({
    actorEmail: adminEmail,
    action: 'remove_gemini_api_key',
    target: 'gemini_settings',
    outcome: 'allowed',
    detail: 'Removed admin-stored Gemini API key'
  });

  return getSafeGeminiSettingsStatus();
}

export function getSafeGeminiSettingsStatus() {
  const envelope = readSecretEnvelope();
  const effective = getEffectiveGeminiApiKey();
  const cfg = getGeminiAutomationConfig();
  const hasKey = Boolean(effective.apiKey);

  let connectionStatus: 'connected' | 'error' | 'saved_untested' | 'not_configured' = 'not_configured';
  if (hasKey) {
    if (cfg.lastTestOk === true) connectionStatus = 'connected';
    else if (cfg.lastTestOk === false) connectionStatus = 'error';
    else connectionStatus = 'saved_untested';
  }

  return {
    hasKey,
    hasAdminStoredKey: Boolean(envelope && getAdminStoredGeminiApiKey()),
    hasEnvironmentKey: Boolean(
      process.env.GEMINI_API_KEY?.trim() && process.env.GEMINI_API_KEY.trim() !== 'MY_GEMINI_API_KEY'
    ),
    keySource: effective.source,
    maskedKey:
      effective.source === 'admin_stored'
        ? envelope?.maskedPreview || maskApiKey(effective.apiKey)
        : effective.source === 'environment'
        ? maskApiKey(effective.apiKey)
        : null,
    keyUpdatedAt: envelope?.updatedAt || null,
    keyUpdatedBy: envelope?.updatedBy || null,
    selectedModel: cfg.selectedModel,
    supportedModels: SUPPORTED_GEMINI_MODELS,
    autoApplyVerifiedMatches: cfg.autoApplyVerifiedMatches,
    connectionStatus,
    lastTestedAt: cfg.lastTestedAt || null,
    lastTestOk: cfg.lastTestOk ?? null,
    lastTestModel: cfg.lastTestModel || null,
    lastTestMessage: cfg.lastTestMessage || null,
    lastTestError:
      cfg.lastTestError ??
      (cfg.lastTestOk === false ? cfg.lastTestMessage || 'Gemini connection failed.' : null),
    lastSuccessfulConnectedAt: cfg.lastSuccessfulConnectedAt || null,
    lastSuccessfulModel: cfg.lastSuccessfulModel || null,
    lastTestLatencyMs: cfg.lastTestLatencyMs ?? null,
    lastRunAt: cfg.lastRunAt || null,
    lastRunSummary: cfg.lastRunSummary || null,
    updatedAt: cfg.updatedAt,
    updatedBy: cfg.updatedBy
  };
}

export function createServerGeminiClient(explicitApiKey?: string): GoogleGenAI | null {
  const key = explicitApiKey?.trim() || getEffectiveGeminiApiKey().apiKey;
  if (!key) return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build'
      }
    }
  });
}

export async function testGeminiConnection(options: {
  overrideKey?: string;
  overrideModel?: string;
  adminEmail?: string;
  persistStatus?: boolean;
} = {}): Promise<{
  ok: boolean;
  model: string;
  latencyMs: number;
  message: string;
  source: 'admin_stored' | 'environment' | 'unsaved_input' | 'none';
}> {
  const cfg = getGeminiAutomationConfig();
  const model = sanitizeModelId(options.overrideModel || cfg.selectedModel);
  const usingOverride = Boolean(options.overrideKey?.trim());
  const effective = getEffectiveGeminiApiKey();
  const apiKey = options.overrideKey?.trim() || effective.apiKey;
  const source: 'admin_stored' | 'environment' | 'unsaved_input' | 'none' = usingOverride
    ? 'unsaved_input'
    : effective.source;

  if (!apiKey) {
    const missingMsg = 'No Google Gemini API key is configured. Enter an API key and save it first.';
    if (options.persistStatus !== false && !usingOverride) {
      updateGeminiAutomationConfig(
        {
          lastTestedAt: new Date().toISOString(),
          lastTestOk: false,
          lastTestModel: model,
          lastTestMessage: missingMsg,
          lastTestError: missingMsg,
          lastTestLatencyMs: 0
        },
        options.adminEmail || 'Workshop Admin'
      );
    }
    return {
      ok: false,
      model,
      latencyMs: 0,
      source: 'none',
      message: missingMsg
    };
  }

  const started = Date.now();
  try {
    const client = createServerGeminiClient(apiKey);
    if (!client) {
      throw new Error('Unable to initialize Gemini client.');
    }

    const resp = await client.models.generateContent({
      model,
      contents: 'Connection check for QTR admin automation. Respond with JSON {"ok": true, "service": "qtr-gemini"}.',
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            ok: { type: Type.BOOLEAN },
            service: { type: Type.STRING }
          }
        }
      }
    });

    const latencyMs = Date.now() - started;
    const now = new Date().toISOString();
    const text = (resp.text || '').trim();
    const message = text
      ? `Connected to ${model} (${latencyMs} ms).`
      : `Connected to ${model} with empty verification payload (${latencyMs} ms).`;

    if (options.persistStatus !== false && !usingOverride) {
      updateGeminiAutomationConfig(
        {
          lastTestedAt: now,
          lastTestOk: true,
          lastTestModel: model,
          lastTestMessage: message,
          lastTestError: null,
          lastSuccessfulConnectedAt: now,
          lastSuccessfulModel: model,
          lastTestLatencyMs: latencyMs
        },
        options.adminEmail || 'Workshop Admin'
      );
    }

    return { ok: true, model, latencyMs, source, message };
  } catch (err: any) {
    const latencyMs = Date.now() - started;
    const rawMsg = String(err?.message || err || 'Gemini API connection test failed.');
    let friendly = rawMsg;
    if (rawMsg.includes('API_KEY_INVALID') || rawMsg.includes('400')) {
      friendly = 'Gemini API rejected this API key (API_KEY_INVALID). Check the key in Google AI Studio.';
    } else if (rawMsg.includes('PERMISSION_DENIED') || rawMsg.includes('403')) {
      friendly = 'Gemini API returned PERMISSION_DENIED (403). Ensure Generative Language API access is enabled for this key.';
    } else if (rawMsg.includes('RESOURCE_EXHAUSTED') || rawMsg.includes('429')) {
      friendly = 'Gemini quota exceeded (429). Try again shortly or use a billing-enabled key.';
    } else if (rawMsg.includes('NOT_FOUND') || rawMsg.includes('404')) {
      friendly = `Model ${model} was not found for this API key (404). Switch to gemini-4-hydrogen.`;
    }

    if (options.persistStatus !== false && !usingOverride) {
      updateGeminiAutomationConfig(
        {
          lastTestedAt: new Date().toISOString(),
          lastTestOk: false,
          lastTestModel: model,
          lastTestMessage: friendly,
          lastTestError: friendly,
          lastTestLatencyMs: latencyMs
        },
        options.adminEmail || 'Workshop Admin'
      );
    }

    return { ok: false, model, latencyMs, source, message: friendly };
  }
}
