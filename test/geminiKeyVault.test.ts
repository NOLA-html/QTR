import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import {
  maskApiKey,
  saveAdminGeminiApiKey,
  removeAdminGeminiApiKey,
  getAdminStoredGeminiApiKey,
  getEffectiveGeminiApiKey,
  getEncryptedSecretEnvelopeForFirestore,
  hydrateEncryptedSecretEnvelope,
  getSafeGeminiSettingsStatus
} from '../server/geminiSettingsService';
import { getSmtpStatusSummary } from '../server/emailService';

const WATCHED_FILES = [
  'data/db.json',
  'data/.qtr-gemini-secret.enc.json',
  'data/.qtr-master.key'
];

const backups = new Map<string, string | null>();
const prevSecretsKey = process.env.QTR_SECRETS_KEY;
const prevGeminiEnv = process.env.GEMINI_API_KEY;
const prevSmtpHost = process.env.SMTP_HOST;
const prevSmtpUser = process.env.SMTP_USER;
const prevSmtpPass = process.env.SMTP_PASS;
const prevSmtpPort = process.env.SMTP_PORT;

test.before(() => {
  for (const rel of WATCHED_FILES) {
    const abs = path.resolve(process.cwd(), rel);
    backups.set(abs, fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null);
  }
});

test.after(() => {
  if (prevSecretsKey === undefined) delete process.env.QTR_SECRETS_KEY;
  else process.env.QTR_SECRETS_KEY = prevSecretsKey;

  if (prevGeminiEnv === undefined) delete process.env.GEMINI_API_KEY;
  else process.env.GEMINI_API_KEY = prevGeminiEnv;

  if (prevSmtpHost === undefined) delete process.env.SMTP_HOST;
  else process.env.SMTP_HOST = prevSmtpHost;

  if (prevSmtpUser === undefined) delete process.env.SMTP_USER;
  else process.env.SMTP_USER = prevSmtpUser;

  if (prevSmtpPass === undefined) delete process.env.SMTP_PASS;
  else process.env.SMTP_PASS = prevSmtpPass;

  if (prevSmtpPort === undefined) delete process.env.SMTP_PORT;
  else process.env.SMTP_PORT = prevSmtpPort;

  for (const [abs, content] of backups.entries()) {
    if (content === null) {
      if (fs.existsSync(abs)) fs.unlinkSync(abs);
    } else {
      fs.writeFileSync(abs, content, 'utf-8');
    }
  }
});

test('maskApiKey never exposes middle characters', () => {
  assert.equal(maskApiKey('AIzaSyTest1234567890SecretXYZ9'), 'AIza••••••••XYZ9');
  assert.equal(maskApiKey('short'), '••••••••');
  assert.equal(maskApiKey(''), null);
});

test('saveAdminGeminiApiKey encrypts key and hydrates cleanly across QTR_SECRETS_KEY instances', () => {
  process.env.QTR_SECRETS_KEY = 'qtr-test-master-secret-key-2026';
  delete process.env.GEMINI_API_KEY;

  const sampleKey = 'AIzaSyFakeKeyForTesting1234567890ABCD';
  const saved = saveAdminGeminiApiKey(sampleKey, 'n10a.yt@gmail.com');
  assert.equal(saved.maskedKey, 'AIza••••••••ABCD');

  const envelope = getEncryptedSecretEnvelopeForFirestore();
  assert.ok(envelope);
  assert.equal(envelope.v, 1);
  assert.ok(envelope.iv && envelope.tag && envelope.ciphertext);
  assert.equal(envelope.ciphertext.includes(sampleKey), false);
  assert.equal(getAdminStoredGeminiApiKey(), sampleKey);

  // Remove local encrypted file and verify env fallback activates
  removeAdminGeminiApiKey('n10a.yt@gmail.com');
  assert.equal(getAdminStoredGeminiApiKey(), null);
  process.env.GEMINI_API_KEY = 'AIzaSyEnvFallback9999';
  assert.equal(getEffectiveGeminiApiKey().source, 'environment');
  assert.equal(getEffectiveGeminiApiKey().apiKey, 'AIzaSyEnvFallback9999');

  // Re-hydrate from Firestore envelope with matching QTR_SECRETS_KEY
  const hydrated = hydrateEncryptedSecretEnvelope(
    envelope,
    { selectedModel: 'gemini-4-hydrogen', autoApplyVerifiedMatches: true },
    'n10a.yt@gmail.com'
  );
  assert.equal(hydrated.hydrated, true);
  assert.equal(getAdminStoredGeminiApiKey(), sampleKey);
  assert.equal(getEffectiveGeminiApiKey().source, 'admin_stored');

  // Safe status never contains full plaintext key
  const status = getSafeGeminiSettingsStatus();
  assert.equal(JSON.stringify(status).includes(sampleKey), false);
  assert.equal(status.hasAdminStoredKey, true);

  // Rejects decryption if QTR_SECRETS_KEY mismatches
  process.env.QTR_SECRETS_KEY = 'wrong-key-different-deployment-99';
  const failedHydration = hydrateEncryptedSecretEnvelope(envelope);
  assert.equal(failedHydration.hydrated, false);
  assert.ok(failedHydration.error?.includes('QTR_SECRETS_KEY'));
});

test('getSmtpStatusSummary masks SMTP_USER and never exposes SMTP_PASS', () => {
  process.env.SMTP_HOST = 'smtp.gmail.com';
  process.env.SMTP_PORT = '465';
  process.env.SMTP_USER = 'qtr.workshop@gmail.com';
  process.env.SMTP_PASS = 'super-secret-app-password';

  const summary = getSmtpStatusSummary();
  assert.equal(summary.configured, true);
  assert.equal(summary.host, 'smtp.gmail.com');
  assert.equal(summary.port, 465);
  assert.equal(summary.maskedUser, 'qt•••@gmail.com');
  assert.equal(JSON.stringify(summary).includes('super-secret-app-password'), false);
});
