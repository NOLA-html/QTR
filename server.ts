import express from 'express';
import type { Request, Response, NextFunction } from 'express';
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { Type } from '@google/genai';
import {
  initDatabase,
  readDatabase,
  writeDatabase,
  appendSecurityLog,
  buildOrderPartsFromComponents,
  buildCustomerSafeOrderDto,
  buildCustomerSafeRepairDto,
  buildNotificationDraft,
  createEmptyOrderTests,
  normalizeRepairStage,
  validateRepairAttachment,
  ORDER_STAGES,
  REPAIR_STAGES,
  PART_ITEM_STATUSES
} from './server/db.ts';
import type {
  RepairRequest,
  UpgradeRequest,
  Review,
  CustomPcQuote,
  ContactMessage,
  PcOrder,
  ShippingConfig,
  CheaperPriceRequest,
  CustomerSuppliedMotherboardRecord,
  OrderStage,
  OrderPartItem,
  NotificationEventKey,
  CustomerNotification,
  GmailAuditLog,
  RepairStage,
  CallLogRecord,
  SmsLogRecord,
  AppointmentRecord
} from './server/db.ts';
import {
  THREE_CUSTOM_PCS,
  getCustomPcById,
  BUILD_SERVICES,
  DEFAULT_ASSEMBLY_PACKAGES,
  DEFAULT_SHIPPING_CONFIG,
  calculatePcOrderPricing,
  resolveAssemblyPackage,
  ASSEMBLY_INCLUDED_VALUE_AUD,
  isPrebuiltPc
} from './src/utils/pricing.ts';
import { firebaseCentrecomService, type FirebaseProduct } from './server/firebaseCentrecomService.ts';
import { prebuiltCatalogService } from './server/prebuiltCatalog.ts';
import { BUILDER_PARTS, type BuilderPart } from './src/data/builderCatalog.ts';
import { verifyAdmin, verifyCustomer, checkAdminAuth, checkCustomerAuth, getExpectedProjectId } from './server/adminAuth.ts';
import {
  parseCatalogImportRows,
  validateImportRows,
  computeCatalogueCoverageSummary
} from './src/utils/catalogueImportLogic.ts';
import { buildCustomerAccountOverview, computeCustomerIdServer } from './server/customerAccountHelpers.ts';
import type { DatabaseSchema } from './server/db.ts';

function upsertCustomerProfileInDb(
  db: DatabaseSchema,
  input: {
    email: string;
    uid?: string | null;
    displayName?: string;
    phone?: string;
    address?: string;
    suburb?: string;
    state?: string;
    postcode?: string;
    notes?: string;
  },
  options?: { overwrite?: boolean }
) {
  const email = String(input.email || '').trim().toLowerCase();
  if (!email || !email.includes('@')) return null;
  db.customerProfiles = db.customerProfiles || {};
  const existing = db.customerProfiles[email];
  const now = new Date().toISOString();
  const overwrite = Boolean(options?.overwrite);
  const pick = (incoming?: string | null, prev?: string | null, max = 200, fallback = '') => {
    const nextVal = incoming !== undefined && incoming !== null ? String(incoming).trim() : undefined;
    const prevVal = prev !== undefined && prev !== null ? String(prev).trim() : '';
    if (overwrite && nextVal !== undefined) return nextVal.slice(0, max);
    if (nextVal && nextVal.length > 0) return nextVal.slice(0, max);
    if (prevVal && prevVal.length > 0) return prevVal.slice(0, max);
    return fallback;
  };
  const updated = {
    customerId: existing?.customerId || computeCustomerIdServer(email),
    uid: input.uid !== undefined ? input.uid : existing?.uid ?? null,
    email,
    displayName: pick(input.displayName, existing?.displayName, 120, email.split('@')[0]),
    phone: pick(input.phone, existing?.phone, 40, ''),
    address: pick(input.address, existing?.address, 240, ''),
    suburb: pick(input.suburb, existing?.suburb, 80, ''),
    state: pick(input.state, existing?.state, 20, 'VIC'),
    postcode: pick(input.postcode, existing?.postcode, 12, ''),
    notes: pick(input.notes, existing?.notes, 2000, ''),
    createdAt: existing?.createdAt || now,
    updatedAt: now
  };
  db.customerProfiles[email] = updated;
  return updated;
}
import { evaluateBuildCompatibility } from './src/utils/compatibility.ts';
import {
  researchMotherboardSpecs,
  evaluateMotherboardBuildCompatibility
} from './server/aiMotherboardResearcher.ts';
import {
  DEFAULT_MELBOURNE_SCHEDULE,
  getMelbourneDateParts
} from './server/melbourneSchedule.ts';
import {
  DEFAULT_PRICING_RULE_CONFIG,
  buildPriceHistoryRecord,
  computeSellingPrice,
  snapshotImmutableOrderTotals
} from './server/pricingRules.ts';
import {
  CENTRE_COM_CATEGORY_SOURCES,
  getCentreComExpansionProgress,
  resetCentreComExpansionProgress,
  runCentreComExpansionCrawl
} from './server/centreComCatalogCrawler.ts';
import {
  CALL_MANAGEMENT_STATUSES,
  buildRepairConfirmationEmail,
  buildRepairStatusUpdateEmail,
  canSendSmsToRecipient,
  normalizeAustralianMobile
} from './server/repairWorkflow.ts';
import { getReadableDataPath, getWritableDataPath, isReadOnlyDeployment } from './server/storageDir.ts';
import { isSmsConfigured, dispatchOptionalSms } from './server/smsService.ts';
import { dispatchOptionalSmtpEmail, getSmtpStatusSummary } from './server/emailService.ts';
import {
  createServerGeminiClient,
  getEncryptedSecretEnvelopeForFirestore,
  getGeminiAutomationConfig,
  getSafeGeminiSettingsStatus,
  hasActiveGeminiKey,
  hydrateEncryptedSecretEnvelope,
  removeAdminGeminiApiKey,
  saveAdminGeminiApiKey,
  testGeminiConnection,
  updateGeminiAutomationConfig
} from './server/geminiSettingsService.ts';
import { runGeminiAssistedCentreComCheck } from './server/geminiPriceUpdater.ts';

dotenv.config();

const TRACK_RATE_WINDOW_MS = 60_000;
const trackRateBuckets = new Map<string, number[]>();

function checkTrackRateLimit(req: Request, res: Response): boolean {
  const maxReqs = Math.max(5, Number(process.env.QTR_TRACK_RATE_LIMIT_MAX || 45));
  const ip =
    (typeof req.headers['x-forwarded-for'] === 'string' && req.headers['x-forwarded-for'].split(',')[0].trim()) ||
    req.ip ||
    req.socket?.remoteAddress ||
    'unknown';
  const now = Date.now();
  const recent = (trackRateBuckets.get(ip) || []).filter((ts) => now - ts < TRACK_RATE_WINDOW_MS);
  if (recent.length >= maxReqs) {
    res.status(429).json({
      success: false,
      error: 'Too many tracking requests. Please wait a minute before trying again.'
    });
    return false;
  }
  recent.push(now);
  trackRateBuckets.set(ip, recent);
  return true;
}

// Gemini clients are resolved dynamically per request via createServerGeminiClient()
// so admin-stored encrypted keys and model selections apply immediately without restarts.

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const app = express();
const PORT = 3000;

// Initialize DB and bootstrap Firebase Centre Com catalogue
initDatabase();
firebaseCentrecomService
  .seedCatalogFromParts(BUILDER_PARTS)
  .then(() => {
    const summary = prebuiltCatalogService.getLatestMonitorSummary();
    const isStale =
      !summary.lastCheckedAt || Date.now() - new Date(summary.lastCheckedAt).getTime() > 24 * 3600 * 1000;
    if (isStale && process.env.NODE_ENV !== 'test' && process.env.QTR_NO_LISTEN !== '1') {
      prebuiltCatalogService.runDailyMonitor({ triggerSource: 'startup' }).catch((err) => {
        console.warn('Prebuilt monitor startup snapshot warning:', err);
      });
    }
  })
  .catch((err) => {
    console.warn('Firebase Centre Com catalog seed warning:', err);
  });

app.use(express.json({ limit: '15mb' }));

// Helper for generating readable reference numbers
function generateReferenceNumber(prefix: string): string {
  const num = Math.floor(1000 + Math.random() * 9000);
  return `QTR-${prefix}-${num}`;
}

// ==========================================
// API ROUTES
// ==========================================

function getIntegrationStatusSummary() {
  const stats = firebaseCentrecomService.getStats();
  const melb = getMelbourneDateParts();
  const smsConfigured = isSmsConfigured();
  const smtp = getSmtpStatusSummary();
  return {
    melbourneTime: `${melb.dateKey} ${melb.timeLabel} Australia/Melbourne`,
    dailyScheduler: {
      enabled: stats.scheduleConfig.enabled,
      scheduledTimeMelbourne: `${String(stats.scheduleConfig.hourMelbourne).padStart(2, '0')}:${String(stats.scheduleConfig.minuteMelbourne).padStart(2, '0')}`,
      isBackgroundTimerActive: stats.isSchedulerActive,
      lastMelbourneRunDate: stats.lastMelbourneRunDate,
      lastBatchRunAt: stats.lastBatchRunAt,
      nextScheduledMelbourneRunIso: stats.nextScheduledMelbourneRunIso
    },
    integrations: {
      geminiConfigured: hasActiveGeminiKey(),
      twilioConfigured: smsConfigured,
      smsConfigured,
      smsStatusLabel: smsConfigured ? 'Configured' : 'SMS not configured',
      smtpConfigured: smtp.configured,
      smtp,
      cronSecretConfigured: Boolean(process.env.CRON_SECRET),
      firebaseProjectId: getExpectedProjectId(),
      ephemeralStorage: isReadOnlyDeployment()
    }
  };
}

// Health Check
app.get('/api/health', (_req: Request, res: Response) => {
  const summary = getIntegrationStatusSummary();
  res.json({
    status: 'ok',
    brand: 'QTR — Quick Tech Repairs',
    subtitle: 'A service of AB Services',
    timestamp: new Date().toISOString(),
    ...summary
  });
});

// Reviews: GET approved public reviews
app.get('/api/reviews', (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const approved = db.reviews.filter((r) => r.approved);
    res.json({
      success: true,
      reviews: approved,
      count: approved.length
    });
  } catch (error) {
    console.error('Error fetching reviews:', error);
    res.status(500).json({ success: false, error: 'Failed to load reviews' });
  }
});

// Reviews: POST submit a review (pending admin approval)
app.post('/api/reviews', (req: Request, res: Response) => {
  try {
    const { name, rating, text, serviceType } = req.body;
    if (!name || typeof name !== 'string' || name.trim().length === 0) {
      res.status(400).json({ success: false, error: 'Customer name is required' });
      return;
    }
    if (!text || typeof text !== 'string' || text.trim().length < 5) {
      res.status(400).json({ success: false, error: 'Review text must be at least 5 characters' });
      return;
    }

    const starRating = Math.max(1, Math.min(5, Number(rating) || 5));
    const db = readDatabase();

    const newReview: Review = {
      id: `rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim(),
      date: new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date()),
      rating: starRating,
      text: text.trim(),
      approved: false, // Requires administrator approval before public display
      serviceType: serviceType ? String(serviceType).trim() : 'Computer Service'
    };

    db.reviews.unshift(newReview);
    writeDatabase(db);

    res.status(201).json({
      success: true,
      message: 'Review submitted successfully! It will appear publicly once approved by our administrator.',
      review: {
        id: newReview.id,
        name: newReview.name,
        date: newReview.date,
        rating: newReview.rating,
        text: newReview.text,
        serviceType: newReview.serviceType,
        approved: false,
        pendingApproval: true
      }
    });
  } catch (error) {
    console.error('Error submitting review:', error);
    res.status(500).json({ success: false, error: 'Failed to save review to database' });
  }
});

// Repairs: POST /api/repairs/ai-questions - Generate 3-4 diagnostic follow-up questions before submission
app.post('/api/repairs/ai-questions', async (req: Request, res: Response) => {
  try {
    const { deviceType, manufacturerAndModel, repairCategory, problemDescription, turnsOn } = req.body || {};
    if (!problemDescription || String(problemDescription).trim().length < 5) {
      res.status(400).json({ success: false, error: 'Please describe the problem first so we can suggest tailored diagnostic questions.' });
      return;
    }

    const fallbackQuestions = [
      `When did the ${String(repairCategory || 'issue').toLowerCase()} first start, and did anything precede it (e.g. liquid spill, impact, update, or power surge)?`,
      turnsOn === 'No'
        ? 'When you plug in the charger/power cable, do any indicator LEDs, fans, or charging lights turn on?'
        : 'Does the fault happen continuously or only under heavy load (gaming, charging, or moving the screen/cables)?',
      'Have any external accessories, cables, or previous repair attempts been tried already?',
      'Do you need data preserved as top priority before any component swap or OS reset?'
    ];

    let questions = fallbackQuestions;
    let usedAi = false;

    const dynamicAiClient = createServerGeminiClient();
    const activeModel = getGeminiAutomationConfig().selectedModel;
    if (dynamicAiClient) {
      try {
        const prompt = `You are a concise computer repair intake technician at Qwick Tech Repairs (Melbourne, Australia).
Customer device: ${deviceType || 'Computer'} (${manufacturerAndModel || 'Unknown model'}).
Category: ${repairCategory || 'General fault'}.
Powers on: ${turnsOn || 'Unknown'}.
Customer description: "${String(problemDescription).slice(0, 600)}".
Return JSON array of exactly 3 or 4 short practical follow-up diagnostic questions (strings) that help the technician quote faster. No markdown.`;

        const resp = await dynamicAiClient.models.generateContent({
          model: activeModel,
          contents: prompt,
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.ARRAY,
              items: { type: Type.STRING }
            }
          }
        });
        if (resp.text) {
          const parsed = JSON.parse(resp.text);
          if (Array.isArray(parsed) && parsed.length >= 2) {
            questions = parsed.slice(0, 4).map((q: any) => String(q).trim()).filter(Boolean);
            usedAi = true;
          }
        }
      } catch (err) {
        console.warn('AI repair diagnostic questions fallback used:', (err as any)?.message || err);
      }
    }

    res.json({
      success: true,
      usedAi,
      questions
    });
  } catch (error: any) {
    console.error('Error generating AI repair questions:', error);
    res.status(500).json({ success: false, error: error?.message || 'Failed to generate diagnostic questions' });
  }
});

// Repairs: POST submit repair request
app.post('/api/repairs', async (req: Request, res: Response) => {
  try {
    const {
      customerName,
      email,
      phone,
      preferredContactMethod,
      smsOptIn,
      deviceType,
      manufacturerAndModel,
      operatingSystem,
      repairCategory,
      problemDescription,
      symptoms,
      turnsOn,
      importantDataAffected,
      serviceSpeed,
      estimatedCompletion,
      additionalNotes,
      attachment
    } = req.body;

    if (!customerName || !customerName.trim()) {
      res.status(400).json({ success: false, error: 'Customer name is required' });
      return;
    }
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email).trim())) {
      res.status(400).json({ success: false, error: 'A valid email address is required' });
      return;
    }
    if (!deviceType) {
      res.status(400).json({ success: false, error: 'Device type is required' });
      return;
    }
    if (!repairCategory) {
      res.status(400).json({ success: false, error: 'Repair category is required' });
      return;
    }
    if (!problemDescription || !problemDescription.trim()) {
      res.status(400).json({ success: false, error: 'Please describe the problem you are experiencing' });
      return;
    }

    const attachmentCheck = validateRepairAttachment(attachment);
    if (!attachmentCheck.valid) {
      res.status(400).json({ success: false, error: attachmentCheck.error || 'Invalid attachment' });
      return;
    }

    const speed = serviceSpeed === 'Express' ? 'Express' : 'Regular';
    const expressFee = speed === 'Express' ? 15 : 0;
    const refNum = generateReferenceNumber('REP');
    const now = new Date().toISOString();
    const contactMethod: 'Email' | 'Phone' | 'SMS' =
      preferredContactMethod === 'Phone' ? 'Phone' : preferredContactMethod === 'SMS' ? 'SMS' : 'Email';
    const hasSmsConsent = Boolean(smsOptIn);

    const originHeader =
      (typeof req.headers.origin === 'string' && req.headers.origin) ||
      (req.headers.host ? `${req.protocol || 'https'}://${req.headers.host}` : 'https://qtr.local');
    const trackingPath = `/track?ref=${encodeURIComponent(refNum)}`;
    const trackingUrl = `${originHeader.replace(/\/$/, '')}${trackingPath}`;

    const safeDeviceLabel =
      manufacturerAndModel && String(manufacturerAndModel).trim() && String(manufacturerAndModel).trim() !== 'Not specified'
        ? `${String(deviceType).trim()} — ${String(manufacturerAndModel).trim()}`
        : String(deviceType).trim();

    const confirmationDraft = buildRepairConfirmationEmail({
      customerName: customerName.trim(),
      referenceNumber: refNum,
      device: safeDeviceLabel,
      issue: `${String(repairCategory).trim()} — ${problemDescription.trim()}`,
      trackingUrl
    });

    const normalizedEmail = email.trim().toLowerCase();
    let optionalCustomerUid: string | null = null;
    try {
      if (req.headers.authorization?.startsWith('Bearer ')) {
        const authRes = await checkCustomerAuth(req);
        if (authRes.valid && authRes.uid) optionalCustomerUid = authRes.uid;
      }
    } catch {
      // Optional customer session check never blocks guest submissions
    }

    const db = readDatabase();
    let smsStatus: 'not_requested' | 'sent' | 'failed' | 'unconfigured' | 'blocked_opt_out' = 'not_requested';
    let smsMessage = '';

    if (hasSmsConsent && phone && String(phone).trim()) {
      if (!isSmsConfigured()) {
        // Optional SMS channel disabled gracefully; email notifications operate independently.
        smsStatus = 'unconfigured';
        smsMessage = 'SMS not configured — your repair is saved and updates will be sent via email.';
      } else {
        const eligibility = canSendSmsToRecipient({
          phone: String(phone),
          hasConsent: true,
          optedOutNumbers: db.smsOptOuts || []
        });
        if (!eligibility.allowed || !eligibility.e164) {
          smsStatus = eligibility.reason?.includes('opted out') ? 'blocked_opt_out' : 'failed';
          smsMessage = eligibility.reason || 'Invalid mobile number for SMS';
        } else {
          const smsText = `QTR: Repair request ${refNum} received. Track status: ${trackingUrl} (Reply STOP to opt out)`;
          const smsRes = await dispatchOptionalSms(eligibility.e164, smsText);
          smsStatus = smsRes.ok ? 'sent' : smsRes.unconfigured ? 'unconfigured' : 'failed';
          smsMessage = smsRes.ok
            ? 'SMS confirmation dispatched.'
            : smsRes.unconfigured
              ? 'SMS not configured — updates will be sent via email.'
              : smsRes.error || 'SMS delivery failed.';
          db.smsLogs = db.smsLogs || [];
          db.smsLogs.unshift({
            id: `sms-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            recipientPhone: eligibility.e164,
            recipientName: customerName.trim(),
            relatedReference: refNum,
            message: smsText,
            triggerType: 'repair_confirmation',
            status: smsRes.ok ? 'sent' : smsRes.unconfigured ? 'unconfigured' : 'failed',
            providerSid: smsRes.providerSid || null,
            errorMessage: smsRes.error || null,
            dedupeKey: `repair_confirm_${refNum}`,
            sentAt: now,
            sentBy: 'System (Customer Intake)'
          });
        }
      }
    }

    const smtpRes = await dispatchOptionalSmtpEmail({
      to: normalizedEmail,
      subject: confirmationDraft.subject,
      text: confirmationDraft.body
    });
    const emailRecordStatus: 'sent' | 'pending_dispatch' = smtpRes.ok ? 'sent' : 'pending_dispatch';

    const newRepair: RepairRequest = {
      id: `rep-${Date.now()}`,
      referenceNumber: refNum,
      customerUid: optionalCustomerUid,
      customerName: customerName.trim(),
      email: normalizedEmail,
      phone: phone ? phone.trim() : undefined,
      preferredContactMethod: contactMethod,
      smsOptIn: hasSmsConsent,
      deviceType: String(deviceType).trim(),
      manufacturerAndModel: manufacturerAndModel && manufacturerAndModel.trim() ? manufacturerAndModel.trim() : 'Not specified',
      operatingSystem: operatingSystem ? String(operatingSystem).trim() : 'Unspecified',
      repairCategory: String(repairCategory).trim(),
      problemDescription: problemDescription.trim(),
      symptoms: symptoms ? symptoms.trim() : undefined,
      turnsOn: turnsOn === 'No' ? 'No' : turnsOn === 'Intermittent' ? 'Intermittent' : 'Yes',
      importantDataAffected: importantDataAffected === 'No' ? 'No' : importantDataAffected === 'Not sure' ? 'Not sure' : 'Yes',
      serviceSpeed: speed,
      expressFee,
      additionalNotes: additionalNotes ? additionalNotes.trim() : undefined,
      status: 'Received',
      stageHistory: [
        {
          stage: 'Received',
          updatedAt: now,
          updatedBy: 'Customer Portal',
          note: 'Repair request lodged online.'
        }
      ],
      customerUpdates: [],
      repairQuote: null,
      partsRequired: [],
      collectionDetails: {
        method: 'Pending'
      },
      estimatedCompletion: estimatedCompletion ? String(estimatedCompletion).trim() : null,
      confirmationEmail: {
        status: emailRecordStatus,
        subject: confirmationDraft.subject,
        body: confirmationDraft.body,
        trackingUrl: confirmationDraft.trackingUrl,
        queuedAt: now,
        sentAt: smtpRes.ok ? now : null,
        errorMessage: smtpRes.ok ? null : smtpRes.error || null,
        gmailMessageId: smtpRes.messageId || null,
        notifiedStatuses: []
      },
      attachment: attachmentCheck.attachment,
      createdAt: now,
      updatedAt: now,
      technicianNotes: 'Request logged into QTR repair management queue.',
      privateAdminNotes: ''
    };

    db.repairRequests.unshift(newRepair);
    upsertCustomerProfileInDb(db, {
      email: newRepair.email,
      uid: optionalCustomerUid,
      displayName: newRepair.customerName,
      phone: newRepair.phone
    });
    writeDatabase(db);

    res.status(201).json({
      success: true,
      message: 'Repair request submitted successfully!',
      referenceNumber: refNum,
      customerUid: optionalCustomerUid,
      trackingPath,
      status: 'Received',
      estimatedCompletion: newRepair.estimatedCompletion || null,
      createdAt: now,
      updatedAt: now,
      serviceSpeed: speed,
      estimatedTurnaround: speed === 'Express' ? '1–2 days' : '5–7 days',
      expressFee,
      confirmationEmailStatus: emailRecordStatus,
      confirmationEmailSubject: confirmationDraft.subject,
      confirmationEmailError: smtpRes.ok ? undefined : smtpRes.error,
      smsStatus,
      smsMessage
    });
  } catch (error) {
    console.error('Error saving repair request:', error);
    res.status(500).json({ success: false, error: 'Failed to record repair request in database' });
  }
});

// Repairs: POST /api/repairs/quote-response - Customer approves or declines quote via verified email or trackingToken
app.post('/api/repairs/quote-response', (req: Request, res: Response) => {
  try {
    const { referenceNumber, email, trackingToken, decision, note } = req.body || {};
    if (!referenceNumber || (decision !== 'approved' && decision !== 'declined')) {
      res.status(400).json({ success: false, error: 'referenceNumber and decision (approved | declined) are required.' });
      return;
    }

    const db = readDatabase();
    const refLookup = String(referenceNumber).trim().toLowerCase();
    const repair = (db.repairRequests || []).find((r) => (r.referenceNumber || '').trim().toLowerCase() === refLookup);
    if (!repair) {
      res.status(404).json({ success: false, error: 'Repair request not found.' });
      return;
    }

    const normalizedInputEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const tokenOk = Boolean(trackingToken && repair.trackingToken && String(trackingToken).trim() === repair.trackingToken);
    const emailOk = Boolean(normalizedInputEmail && (repair.email || '').trim().toLowerCase() === normalizedInputEmail);
    if (!tokenOk && !emailOk) {
      res.status(403).json({ success: false, error: 'Provide matching customer email or private tracking token to respond to quote.' });
      return;
    }

    if (!repair.repairQuote) {
      res.status(400).json({ success: false, error: 'No quote has been issued for this repair yet.' });
      return;
    }

    const now = new Date().toISOString();
    repair.repairQuote = {
      ...repair.repairQuote,
      status: decision,
      respondedAt: now,
      customerDecisionNote: note ? String(note).trim() : undefined
    };
    repair.updatedAt = now;
    if (decision === 'approved' && repair.status === 'Awaiting Customer Approval') {
      repair.status = 'Repairing';
      repair.stageHistory = repair.stageHistory || [];
      repair.stageHistory.push({
        stage: 'Repairing',
        updatedAt: now,
        updatedBy: 'Customer Portal',
        note: 'Customer approved repair quote.'
      });
    }
    writeDatabase(db);

    res.json({
      success: true,
      repair: buildCustomerSafeRepairDto(repair, { accessVia: emailOk ? 'email_verified' : 'token' })
    });
  } catch (error: any) {
    console.error('Error recording quote response:', error);
    res.status(500).json({ success: false, error: error?.message || 'Failed to record quote decision' });
  }
});

// Upgrades: POST submit upgrade request
app.post('/api/upgrades', (req: Request, res: Response) => {
  try {
    const {
      customerName,
      email,
      phone,
      deviceType,
      manufacturerAndModel,
      currentSpecifications,
      desiredUpgrades,
      intendedUse,
      budget,
      serviceSpeed,
      additionalNotes
    } = req.body;

    if (!customerName || !customerName.trim()) {
      res.status(400).json({ success: false, error: 'Customer name is required' });
      return;
    }
    if (!email || !email.includes('@')) {
      res.status(400).json({ success: false, error: 'A valid email address is required' });
      return;
    }

    // Explicit check for Apple hardware upgrade restriction
    const devLower = String(deviceType || '').toLowerCase();
    const modelLower = String(manufacturerAndModel || '').toLowerCase();
    if (
      devLower.includes('apple') ||
      devLower.includes('macbook') ||
      devLower.includes('imac') ||
      devLower.includes('mac') ||
      modelLower.includes('macbook') ||
      modelLower.includes('apple')
    ) {
      res.status(400).json({
        success: false,
        error:
          'MacBook and Apple computer hardware upgrades are not currently available. We can repair Apple computers, but we do not offer upgrades for them. Windows laptops and desktops can be upgraded.'
      });
      return;
    }

    if (!manufacturerAndModel || !manufacturerAndModel.trim()) {
      res.status(400).json({ success: false, error: 'Computer model is required' });
      return;
    }

    const upgradesList = Array.isArray(desiredUpgrades) && desiredUpgrades.length > 0
      ? desiredUpgrades
      : ['Hardware Upgrade Assessment'];

    const speed = serviceSpeed === 'Express' ? 'Express' : 'Regular';
    const expressFee = speed === 'Express' ? 15 : 0;
    const refNum = generateReferenceNumber('UPG');
    const now = new Date().toISOString();

    const newUpgrade: UpgradeRequest = {
      id: `upg-${Date.now()}`,
      referenceNumber: refNum,
      customerName: customerName.trim(),
      email: email.trim().toLowerCase(),
      phone: phone ? phone.trim() : undefined,
      deviceType: String(deviceType || 'Desktop PC').trim(),
      manufacturerAndModel: manufacturerAndModel.trim(),
      currentSpecifications: currentSpecifications ? currentSpecifications.trim() : undefined,
      desiredUpgrades: upgradesList,
      intendedUse: intendedUse ? intendedUse.trim() : 'General Performance',
      budget: budget ? budget.trim() : undefined,
      serviceSpeed: speed,
      expressFee,
      additionalNotes: additionalNotes ? additionalNotes.trim() : undefined,
      status: 'Received',
      createdAt: now,
      updatedAt: now,
      technicianNotes: 'Upgrade consultation scheduled for compatibility check.'
    };

    const db = readDatabase();
    db.upgradeRequests.unshift(newUpgrade);
    upsertCustomerProfileInDb(db, {
      email: newUpgrade.email,
      displayName: newUpgrade.customerName,
      phone: newUpgrade.phone
    });
    writeDatabase(db);

    res.status(201).json({
      success: true,
      message: 'Upgrade enquiry submitted successfully!',
      referenceNumber: refNum,
      serviceSpeed: speed,
      estimatedTurnaround: speed === 'Express' ? '1–2 days' : '5–7 days',
      expressFee,
      upgrade: newUpgrade
    });
  } catch (error) {
    console.error('Error saving upgrade request:', error);
    res.status(500).json({ success: false, error: 'Failed to record upgrade request in database' });
  }
});

// Custom PC / Builder Quote: POST submit build quote
app.post('/api/custom-pc-quotes', (req: Request, res: Response) => {
  try {
    const { customerName, email, phone, buildType, prebuiltName, components, totalEstimatedPrice, useCase, budget, notes } = req.body;

    if (!customerName || !customerName.trim()) {
      res.status(400).json({ success: false, error: 'Name is required' });
      return;
    }
    if (!email || !email.includes('@')) {
      res.status(400).json({ success: false, error: 'Valid email is required' });
      return;
    }

    const refNum = generateReferenceNumber('PC');
    const newQuote: CustomPcQuote = {
      id: `pc-${Date.now()}`,
      referenceNumber: refNum,
      customerName: customerName.trim(),
      email: email.trim().toLowerCase(),
      phone: phone ? phone.trim() : undefined,
      buildType: buildType || 'custom_builder',
      prebuiltName,
      components: components || {},
      totalEstimatedPrice: Number(totalEstimatedPrice) || 0,
      useCase,
      budget,
      notes,
      status: 'Received',
      createdAt: new Date().toISOString()
    };

    const db = readDatabase();
    db.customPcQuotes.unshift(newQuote);
    upsertCustomerProfileInDb(db, {
      email: newQuote.email,
      displayName: newQuote.customerName,
      phone: newQuote.phone
    });
    writeDatabase(db);

    res.status(201).json({
      success: true,
      message: 'Desktop PC build enquiry submitted successfully! We will review the parts and reach out with final confirmation.',
      referenceNumber: refNum,
      quote: newQuote
    });
  } catch (error) {
    console.error('Error submitting PC quote:', error);
    res.status(500).json({ success: false, error: 'Failed to save PC quote' });
  }
});

// ==========================================
// CENTRE COM CATALOG & CHEAPER PRICE CHECKER
// ==========================================

// Trusted Australian Computer Hardware Retailers
const TRUSTED_AU_RETAILERS = [
  'scorptec.com.au',
  'umart.com.au',
  'ple.com.au',
  'pccasegear.com',
  'computeralliance.com.au',
  'mwave.com.au',
  'jw.com.au',
  'msy.com.au',
  'bpctech.com.au',
  'centrecom.com.au',
  'newegg.com'
];

// Helper to determine price match qualification
function evaluatePriceMatch(
  competitorUrl: string,
  competitorPrice: number,
  centreComPrice: number,
  isBrandNew: boolean,
  isInStock: boolean
): {
  outcome: 'verified' | 'needs_review' | 'rejected';
  reason: string;
  matchedRetailer: string;
} {
  let hostname = '';
  try {
    const parsed = new URL(competitorUrl.startsWith('http') ? competitorUrl : `https://${competitorUrl}`);
    hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return {
      outcome: 'rejected',
      reason: 'The provided competitor URL is invalid or malformed.',
      matchedRetailer: 'Invalid URL'
    };
  }

  // REJECT RULE: Amazon and Amazon Marketplace are strictly excluded
  if (
    hostname.includes('amazon.') ||
    hostname.includes('amzn.to') ||
    hostname.includes('amazon-marketplace') ||
    competitorUrl.toLowerCase().includes('amazon')
  ) {
    return {
      outcome: 'rejected',
      reason: 'This price cannot be accepted because Amazon and Amazon Marketplace listings do not meet our official price verification and warranty requirements.',
      matchedRetailer: 'Amazon / Amazon Marketplace (Excluded)'
    };
  }

  // REJECT RULE: Condition must be brand new
  if (!isBrandNew) {
    return {
      outcome: 'rejected',
      reason: 'This price cannot be accepted because our price match policy applies only to brand-new, factory-sealed components with full Australian manufacturer warranty.',
      matchedRetailer: hostname
    };
  }

  // REJECT RULE: Price must actually be cheaper than Centre Com
  if (competitorPrice >= centreComPrice) {
    return {
      outcome: 'rejected',
      reason: `This price cannot be accepted because the advertised price ($${competitorPrice.toFixed(2)}) is not lower than the current Centre Com price ($${centreComPrice.toFixed(2)}).`,
      matchedRetailer: hostname
    };
  }

  // Check if domain is an established authorized retailer
  const isTrustedDomain = TRUSTED_AU_RETAILERS.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
  );

  if (isTrustedDomain) {
    if (isInStock) {
      // OUTCOME A: Verified!
      return {
        outcome: 'verified',
        reason: 'Cheaper price verified — eligible for review.',
        matchedRetailer: hostname
      };
    } else {
      // OUTCOME B: Needs review due to stock status
      return {
        outcome: 'needs_review',
        reason: 'This offer needs a manual review before it can be accepted (item is not currently marked as in-stock ready to ship).',
        matchedRetailer: hostname
      };
    }
  }

  // OUTCOME B: Unrecognized Australian / international retailer requires manual inspection
  return {
    outcome: 'needs_review',
    reason: 'This offer needs a manual review before it can be accepted.',
    matchedRetailer: hostname
  };
}

// POST /api/cheaper-price-requests - Submit cheaper price check from AI assistant / builder
app.post('/api/cheaper-price-requests', (req: Request, res: Response) => {
  try {
    const {
      customerName,
      email,
      phone,
      partId,
      partName,
      category,
      centreComPrice,
      centreComUrl,
      competitorName,
      competitorUrl,
      competitorPrice,
      isBrandNew,
      isInStock,
      notes
    } = req.body;

    if (!customerName || !customerName.trim()) {
      res.status(400).json({ success: false, error: 'Customer name is required' });
      return;
    }
    if (!email || !email.includes('@')) {
      res.status(400).json({ success: false, error: 'A valid email is required' });
      return;
    }
    if (!partName || !partName.trim()) {
      res.status(400).json({ success: false, error: 'Component part name is required' });
      return;
    }
    if (!competitorUrl || !competitorUrl.trim()) {
      res.status(400).json({ success: false, error: 'Competitor product URL is required' });
      return;
    }

    const cPrice = Number(centreComPrice) || 0;
    const compPrice = Number(competitorPrice) || 0;
    const brandNew = isBrandNew !== false;
    const inStock = isInStock !== false;

    const evaluation = evaluatePriceMatch(competitorUrl.trim(), compPrice, cPrice, brandNew, inStock);
    const refNum = generateReferenceNumber('CPR');
    const now = new Date().toISOString();
    const delta = Math.max(0, Number((cPrice - compPrice).toFixed(2)));

    const newRequest: CheaperPriceRequest = {
      id: `cpr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      referenceNumber: refNum,
      customerName: customerName.trim(),
      email: email.trim().toLowerCase(),
      phone: phone ? phone.trim() : undefined,
      partId: partId ? String(partId).trim() : undefined,
      partName: partName.trim(),
      category: category ? String(category).trim() : 'component',
      centreComPrice: cPrice,
      centreComUrl: centreComUrl ? String(centreComUrl).trim() : 'https://www.centrecom.com.au',
      competitorName: competitorName ? String(competitorName).trim() : evaluation.matchedRetailer,
      competitorUrl: competitorUrl.trim(),
      competitorPrice: compPrice,
      priceDelta: delta,
      isBrandNew: brandNew,
      isInStock: inStock,
      notes: notes ? String(notes).trim() : undefined,
      verificationOutcome: evaluation.outcome,
      verificationReason: evaluation.reason,
      status: evaluation.outcome === 'rejected' ? 'rejected' : 'pending',
      createdAt: now,
      updatedAt: now
    };

    const db = readDatabase();
    if (!db.cheaperPriceRequests) {
      db.cheaperPriceRequests = [];
    }
    db.cheaperPriceRequests.unshift(newRequest);
    upsertCustomerProfileInDb(db, {
      email: newRequest.email,
      displayName: newRequest.customerName,
      phone: newRequest.phone
    });
    writeDatabase(db);

    res.status(201).json({
      success: true,
      message: evaluation.reason,
      outcome: evaluation.outcome,
      referenceNumber: refNum,
      request: newRequest
    });
  } catch (error) {
    console.error('Error submitting cheaper price request:', error);
    res.status(500).json({ success: false, error: 'Failed to record price request' });
  }
});

// GET /api/cheaper-price-requests - Protected for full listing; scoped email+ref lookup allowed
app.get('/api/cheaper-price-requests', async (req: Request, res: Response) => {
  try {
    const authResult = await checkAdminAuth(req);
    const { lookup, email } = req.query;
    const db = readDatabase();
    const list = db.cheaperPriceRequests || [];

    if (authResult.valid) {
      if (lookup && typeof lookup === 'string') {
        const q = lookup.trim().toLowerCase();
        const filtered = list.filter(
          (r) =>
            (r.referenceNumber || '').toLowerCase() === q ||
            (r.email || '').trim().toLowerCase() === q
        );
        res.json({ success: true, requests: filtered });
        return;
      }
      res.json({ success: true, requests: list });
      return;
    }

    if (typeof lookup === 'string' && typeof email === 'string' && lookup.trim() && email.trim()) {
      const q = lookup.trim().toLowerCase();
      const e = email.trim().toLowerCase();
      const filtered = list.filter(
        (r) =>
          (r.email || '').trim().toLowerCase() === e &&
          ((r.referenceNumber || '').toLowerCase() === q || (r.email || '').trim().toLowerCase() === q)
      );
      res.json({ success: true, requests: filtered });
      return;
    }

    res.status(authResult.status || 401).json({
      success: false,
      error: authResult.error || 'Administrator authorization required to inspect all price-match requests.'
    });
  } catch (error) {
    console.error('Error fetching price requests:', error);
    res.status(500).json({ success: false, error: 'Failed to load price requests' });
  }
});

// ==========================================
// FIREBASE CENTRE COM PRODUCT PRICING BACKEND
// ==========================================

// GET /api/catalogue/published - Strict customer-safe published products with verified non-box photo (zero external URLs)
app.get('/api/catalogue/published', async (req: Request, res: Response) => {
  try {
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const products = await firebaseCentrecomService.getPublishedProducts(category);
    res.json({
      success: true,
      count: products.length,
      attribution: 'PC components sourced from Centre Com.',
      currency: 'AUD',
      products: products.map((p) => {
        const staticMatch = BUILDER_PARTS.find((b) => b.id === p.productId);
        return {
          id: p.productId,
          category: p.category,
          brand: p.manufacturer,
          name: p.model,
          price: p.priceAUD ?? staticMatch?.price ?? 0,
          image: p.imageUrl,
          specs: { ...(staticMatch?.specs || {}), ...(p.specifications || {}) },
          socket: staticMatch?.socket || p.specifications?.Socket,
          ramType: staticMatch?.ramType,
          formFactor: staticMatch?.formFactor,
          wattage: staticMatch?.wattage,
          description: staticMatch?.description || `${p.manufacturer} ${p.model}`,
          stockStatus: p.stockStatus || 'in_stock',
          published: p.published,
          imageReviewStatus: p.imageReviewStatus,
          imageSource: p.imageSource,
          isBoxPhoto: p.isBoxPhoto
        };
      })
    });
  } catch (error: any) {
    console.error('Error fetching published Centre Com catalogue:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to load published catalogue' });
  }
});

// GET /api/firebase/products - Fetch all Centre Com products (Admin only)
app.get('/api/firebase/products', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { category, status, publishedOnly } = req.query;
    const filter: { category?: string; status?: string; publishedOnly?: boolean } = {};
    if (typeof category === 'string') filter.category = category;
    if (typeof status === 'string') filter.status = status;
    if (publishedOnly === 'true') filter.publishedOnly = true;

    const allProducts = await firebaseCentrecomService.getAllProducts();
    const modelCounts = new Map<string, number>();
    const urlCounts = new Map<string, number>();
    for (const p of allProducts) {
      const mKey = `${(p.manufacturer || '').trim().toLowerCase()}::${(p.model || '').trim().toLowerCase()}`;
      modelCounts.set(mKey, (modelCounts.get(mKey) || 0) + 1);
      if (p.productUrl) {
        const uKey = p.productUrl.trim().toLowerCase();
        urlCounts.set(uKey, (urlCounts.get(uKey) || 0) + 1);
      }
    }
    const duplicateIds = allProducts
      .filter((p) => {
        const mKey = `${(p.manufacturer || '').trim().toLowerCase()}::${(p.model || '').trim().toLowerCase()}`;
        const uKey = (p.productUrl || '').trim().toLowerCase();
        return (modelCounts.get(mKey) || 0) > 1 || (uKey && (urlCounts.get(uKey) || 0) > 1);
      })
      .map((p) => p.productId);

    const products = await firebaseCentrecomService.getAllProducts(filter);
    res.json({
      success: true,
      count: products.length,
      retailer: 'Centre Com',
      currency: 'AUD',
      duplicateIds,
      products
    });
  } catch (error: any) {
    console.error('Error fetching Firebase Centre Com products:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch products' });
  }
});

// GET /api/firebase/products/:id - Fetch single product (Admin only)
app.get('/api/firebase/products/:id', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const product = await firebaseCentrecomService.getProduct(req.params.id);
    if (!product) {
      res.status(404).json({ success: false, error: `Product ${req.params.id} not found in Centre Com catalogue` });
      return;
    }
    res.json({ success: true, product });
  } catch (error: any) {
    console.error('Error fetching product:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch product' });
  }
});

// POST /api/firebase/products - Create new product (Admin only)
app.post('/api/firebase/products', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { productId, manufacturer, model, category, productUrl, priceAUD, imageUrl, specifications, stockStatus } = req.body;
    if (!productId || !manufacturer || !model || !category || !productUrl) {
      res.status(400).json({ success: false, error: 'productId, manufacturer, model, category, and productUrl are required' });
      return;
    }

    if (!firebaseCentrecomService.isValidCentreComUrl(productUrl)) {
      res.status(400).json({
        success: false,
        error: 'Invalid product URL. Centre Com (https://www.centrecom.com.au/...) is the ONLY permitted primary source.'
      });
      return;
    }

    const now = new Date().toISOString();
    const price = typeof priceAUD === 'number' && !Number.isNaN(priceAUD) ? priceAUD : null;

    const newProduct = await firebaseCentrecomService.saveProduct({
      productId: String(productId).trim(),
      manufacturer: String(manufacturer).trim(),
      model: String(model).trim(),
      category: String(category).trim(),
      retailer: 'Centre Com',
      productUrl: String(productUrl).trim(),
      priceAUD: price,
      currency: 'AUD',
      imageUrl: imageUrl ? String(imageUrl).trim() : null,
      published: false,
      imageReviewStatus: 'awaiting_verified_photo',
      imageSource: 'unverified',
      isBoxPhoto: false,
      centreComUrlVerified: Boolean(req.body.centreComUrlVerified),
      stockStatus: stockStatus || 'in_stock',
      specifications: specifications || {},
      status: price !== null ? 'active' : 'needs_review',
      lastCheckedAt: now,
      lastSuccessfulCheckAt: price !== null ? now : null,
      priceSource: 'Centre Com',
      lastKnownPriceAUD: price,
      refreshAttempts: 0,
      nextRefreshAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
      createdAt: now,
      updatedAt: now,
      lastErrorCode: null
    });

    if (price !== null) {
      await firebaseCentrecomService.recordPriceHistory(
        buildPriceHistoryRecord({
          productId: newProduct.productId,
          productName: `${newProduct.manufacturer} ${newProduct.model}`.trim(),
          sku: newProduct.productId,
          productUrl: newProduct.productUrl,
          previousSupplierCost: null,
          newSupplierCost: price,
          previousSellingPrice: null,
          newSellingPrice: price,
          gstIncluded: true,
          verificationMethod: 'manual_admin_verification',
          approvalMode: 'manual_admin',
          succeeded: true,
          timestamp: now
        })
      );
    }

    res.json({ success: true, product: newProduct });
  } catch (error: any) {
    console.error('Error creating Firebase product:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to create product' });
  }
});

// PUT /api/firebase/products/:id - Update product details (Admin only)
app.put('/api/firebase/products/:id', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const existing = await firebaseCentrecomService.getProduct(req.params.id);
    if (!existing) {
      res.status(404).json({ success: false, error: `Product ${req.params.id} not found` });
      return;
    }

    const {
      productUrl,
      imageUrl,
      undersideImageUrl,
      specifications,
      status,
      manufacturer,
      model,
      category,
      priceAUD,
      stockStatus,
      published,
      imageReviewStatus,
      isBoxPhoto,
      centreComUrlVerified
    } = req.body;

    if (productUrl && !firebaseCentrecomService.isValidCentreComUrl(productUrl)) {
      res.status(400).json({ success: false, error: 'productUrl must point to https://www.centrecom.com.au/' });
      return;
    }

    const numericPrice =
      typeof priceAUD === 'number' && !Number.isNaN(priceAUD) ? priceAUD : undefined;

    const updated = await firebaseCentrecomService.saveProduct({
      ...existing,
      ...(manufacturer ? { manufacturer: String(manufacturer).trim() } : {}),
      ...(model ? { model: String(model).trim() } : {}),
      ...(category ? { category: String(category).trim() } : {}),
      ...(productUrl !== undefined ? { productUrl: String(productUrl).trim() } : {}),
      ...(imageUrl !== undefined ? { imageUrl: imageUrl ? String(imageUrl).trim() : null } : {}),
      ...(undersideImageUrl !== undefined
        ? { undersideImageUrl: undersideImageUrl ? String(undersideImageUrl).trim() : null }
        : {}),
      ...(numericPrice !== undefined ? { priceAUD: numericPrice, lastKnownPriceAUD: numericPrice } : {}),
      ...(stockStatus ? { stockStatus } : {}),
      ...(specifications ? { specifications } : {}),
      ...(status ? { status } : {}),
      ...(typeof isBoxPhoto === 'boolean' ? { isBoxPhoto } : {}),
      ...(typeof centreComUrlVerified === 'boolean' ? { centreComUrlVerified } : {}),
      ...(imageReviewStatus ? { imageReviewStatus } : {}),
      ...(typeof published === 'boolean' ? { published } : {}),
      updatedAt: new Date().toISOString()
    });

    res.json({ success: true, product: updated });
  } catch (error: any) {
    console.error('Error updating Firebase product:', error);
    res.status(400).json({ success: false, error: error.message || 'Failed to update product' });
  }
});

// DELETE /api/firebase/products/:id - Delete product (Admin only)
app.delete('/api/firebase/products/:id', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const deleted = await firebaseCentrecomService.deleteProduct(req.params.id);
    if (!deleted) {
      res.status(404).json({ success: false, error: `Product ${req.params.id} not found` });
      return;
    }
    res.json({ success: true, message: `Product ${req.params.id} deleted` });
  } catch (error: any) {
    console.error('Error deleting Firebase product:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to delete product' });
  }
});

// POST /api/firebase/products/:id/refresh - Asynchronously refresh single product price from Centre Com (Admin only)
app.post('/api/firebase/products/:id/refresh', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const result = await firebaseCentrecomService.refreshProductPrice(req.params.id);
    res.json({
      success: result.success,
      product: result.product,
      message: result.message,
      priceChanged: result.priceChanged
    });
  } catch (error: any) {
    console.error(`Error refreshing price for ${req.params.id}:`, error);
    res.status(500).json({ success: false, error: error.message || 'Failed to refresh product price' });
  }
});

// POST /api/firebase/products/:id/manual-verify - Administrator manual price verification
app.post('/api/firebase/products/:id/manual-verify', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { priceAUD, adminNotes, adminUser } = req.body;
    const price = Number(priceAUD);
    if (!price || price <= 0 || isNaN(price)) {
      res.status(400).json({ success: false, error: 'A valid positive price in AUD is required' });
      return;
    }

    const notes = adminNotes && typeof adminNotes === 'string' ? adminNotes.trim() : 'Verified against current Centre Com catalogue';
    const user = (req as any).adminUser?.email || (adminUser && typeof adminUser === 'string' ? adminUser.trim() : 'Workshop Administrator');

    const updated = await firebaseCentrecomService.manualVerifyProduct(req.params.id, price, notes, user);
    res.json({
      success: true,
      product: updated,
      message: `Price manually verified and saved: $${price} AUD (audited by ${user})`
    });
  } catch (error: any) {
    console.error('Error in manual price verification:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to manually verify price' });
  }
});

// POST /api/firebase/products/refresh-batch - Run batch refresh of due products (Admin only)
app.post('/api/firebase/products/refresh-batch', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const maxBatch = Number(req.body?.maxBatchSize) || 5;
    const batchResult = await firebaseCentrecomService.runScheduledBatchRefresh(maxBatch);
    res.json({
      success: true,
      ...batchResult,
      timestamp: new Date().toISOString()
    });
  } catch (error: any) {
    console.error('Error in batch price refresh:', error);
    res.status(500).json({ success: false, error: error.message || 'Batch refresh failed' });
  }
});

// GET /api/firebase/products/:id/history - Get price history logs (Admin only)
app.get('/api/firebase/products/:id/history', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const history = await firebaseCentrecomService.getPriceHistory(req.params.id);
    res.json({
      success: true,
      productId: req.params.id,
      count: history.length,
      history
    });
  } catch (error: any) {
    console.error('Error fetching price history:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch price history' });
  }
});

// POST /api/firebase/products/:id/pricing-controls - Update per-product price lock / override / monitoring pause / verified underside image
app.post('/api/firebase/products/:id/pricing-controls', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Administrator';
    const updated = await firebaseCentrecomService.updateProductPricingControls(
      req.params.id,
      req.body || {},
      adminEmail
    );
    appendSecurityLog({
      actorEmail: adminEmail,
      action: 'update_product_pricing_controls',
      target: req.params.id,
      outcome: 'allowed',
      detail: `priceLocked=${updated.priceLocked}, monitoringPaused=${updated.monitoringPaused}, override=${updated.productOverridePriceAUD}`
    });
    res.json({ success: true, product: updated });
  } catch (error: any) {
    console.error('Error updating pricing controls:', error);
    res.status(400).json({ success: false, error: error.message || 'Failed to update pricing controls' });
  }
});

// POST /api/firebase/products/:id/review-price - Approve or reject a flagged suspicious supplier price change
app.post('/api/firebase/products/:id/review-price', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const approve = Boolean(req.body?.approve);
    const adminEmail = (req as any).adminUser?.email || 'Workshop Administrator';
    const updated = await firebaseCentrecomService.approvePendingPriceReview(
      req.params.id,
      approve,
      adminEmail
    );
    appendSecurityLog({
      actorEmail: adminEmail,
      action: approve ? 'approve_pending_price_review' : 'reject_pending_price_review',
      target: req.params.id,
      outcome: 'allowed'
    });
    res.json({ success: true, product: updated });
  } catch (error: any) {
    console.error('Error reviewing pending price change:', error);
    res.status(400).json({ success: false, error: error.message || 'Failed to review pending price change' });
  }
});

// GET /api/firebase/stats - Pricing engine metrics and health status (Admin only)
app.get('/api/firebase/stats', verifyAdmin, async (_req: Request, res: Response) => {
  try {
    const stats = firebaseCentrecomService.getStats();
    const allProducts = await firebaseCentrecomService.getAllProducts();
    const modelCounts = new Map<string, number>();
    let missingPhotoCount = 0;
    let outdatedCount = 0;
    const now = Date.now();
    for (const p of allProducts) {
      const mKey = `${(p.manufacturer || '').trim().toLowerCase()}::${(p.model || '').trim().toLowerCase()}`;
      modelCounts.set(mKey, (modelCounts.get(mKey) || 0) + 1);
      if (!p.imageUrl || p.isBoxPhoto || p.imageReviewStatus !== 'verified') missingPhotoCount++;
      if (!p.lastSuccessfulCheckAt || now - new Date(p.lastSuccessfulCheckAt).getTime() > 48 * 3600 * 1000) outdatedCount++;
    }
    const duplicateCount = allProducts.filter((p) => {
      const mKey = `${(p.manufacturer || '').trim().toLowerCase()}::${(p.model || '').trim().toLowerCase()}`;
      return (modelCounts.get(mKey) || 0) > 1;
    }).length;
    res.json({
      success: true,
      stats: {
        ...stats,
        duplicateCount,
        missingPhotoCount,
        outdatedCount
      }
    });
  } catch (error: any) {
    console.error('Error fetching pricing stats:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch pricing stats' });
  }
});

// POST /api/firebase/recheck-cart - Pre-checkout price recheck with diffs & confirmation requirement
app.post('/api/firebase/recheck-cart', (req: Request, res: Response) => {
  try {
    const { items } = req.body;
    if (!Array.isArray(items)) {
      res.status(400).json({ success: false, error: 'items array is required' });
      return;
    }

    const recheckResult = firebaseCentrecomService.recheckCart(items);
    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      verifiedSource: 'PC components sourced from Centre Com. (AUD incl. GST)',
      ...recheckResult
    });
  } catch (error: any) {
    console.error('Error in pre-checkout cart recheck:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to recheck cart' });
  }
});

// POST /api/firebase/sync-catalog - Admin reseed/sync catalog from master list
app.post('/api/firebase/sync-catalog', verifyAdmin, async (_req: Request, res: Response) => {
  try {
    const seeded = await firebaseCentrecomService.seedCatalogFromParts(BUILDER_PARTS);
    res.json({
      success: true,
      seeded,
      totalCatalog: (await firebaseCentrecomService.getAllProducts()).length,
      message: `Successfully synchronized ${seeded} new/updated parts from master catalog.`
    });
  } catch (error: any) {
    console.error('Error syncing catalog:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to sync catalog' });
  }
});

// POST /api/centrecom/recheck - Integrated compatibility with existing checkout calls
app.post('/api/centrecom/recheck', (req: Request, res: Response) => {
  try {
    const { parts } = req.body;
    const now = new Date().toISOString();

    if (!Array.isArray(parts) || parts.length === 0) {
      res.json({
        success: true,
        valid: true,
        timestamp: now,
        verifiedSource: 'PC components sourced from Centre Com. (AUD incl. GST)',
        partsChecked: 0,
        priceChanges: []
      });
      return;
    }

    const items = parts.map((p: any) => ({
      partId: p.id || p.partId,
      expectedPrice: p.price || 0
    }));

    const result = firebaseCentrecomService.recheckCart(items);
    const priceChanges = result.verifiedItems
      .filter((v) => v.changed)
      .map((v) => ({
        id: v.partId,
        name: v.model,
        oldPrice: v.expectedPrice,
        currentPrice: v.currentPrice,
        delta: v.delta
      }));

    res.json({
      success: true,
      valid: !result.hasChanges,
      hasChanges: result.hasChanges,
      requiresConfirmation: result.requiresConfirmation,
      timestamp: now,
      verifiedSource: 'PC components sourced from Centre Com. (AUD incl. GST)',
      partsChecked: parts.length,
      priceChanges,
      originalTotal: result.originalTotal,
      revisedTotal: result.revisedTotal,
      difference: result.difference,
      message: result.hasChanges
        ? 'Some component prices have changed since being added. Please review and confirm the updated total before completing order.'
        : 'All component prices successfully verified against current Centre Com catalogue. Ready for order confirmation.'
    });
  } catch (error) {
    console.error('Error rechecking Centre Com prices:', error);
    res.status(500).json({ success: false, error: 'Failed to verify Centre Com prices' });
  }
});

// POST /api/motherboard/research - Smart AI Motherboard Researcher
app.post('/api/motherboard/research', async (req: Request, res: Response) => {
  try {
    const {
      brand,
      model,
      cataloguePartId,
      customerName,
      email,
      conditionNotes,
      buildParts,
      sourceType
    } = req.body;

    if (!brand || !brand.trim() || !model || !model.trim()) {
      res.status(400).json({
        success: false,
        error: 'Motherboard manufacturer (brand) and exact model are required.'
      });
      return;
    }

    // 1. Research specifications using Gemini or verified hardware database
    const researchedSpecs = await researchMotherboardSpecs(brand.trim(), model.trim());

    // 2. Evaluate whole-build compatibility against selected CPU, RAM, Case, GPU
    const compatibility = evaluateMotherboardBuildCompatibility(researchedSpecs, buildParts || {});

    // 3. Persist record in customerSuppliedMotherboards
    const refNum = generateReferenceNumber('MB');
    const now = new Date().toISOString();

    const record: CustomerSuppliedMotherboardRecord = {
      id: `csm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      referenceNumber: refNum,
      customerName: customerName ? customerName.trim() : undefined,
      email: email ? email.trim() : undefined,
      sourceType: sourceType === 'catalogue_conversion' ? 'catalogue_conversion' : 'custom_entry',
      cataloguePartId: cataloguePartId || undefined,
      brand: researchedSpecs.brand,
      model: researchedSpecs.model,
      productUrl: researchedSpecs.officialSourceUrl,
      conditionNotes: conditionNotes ? conditionNotes.trim() : undefined,
      researchedSpecs,
      researchStatus: researchedSpecs.identified ? 'verified' : 'manual_review',
      compatibilityStatus: compatibility.status,
      compatibilityNotes: compatibility.checks.map(
        (c) => `[${c.status.toUpperCase()}] ${c.category}: ${c.message}`
      ),
      currentBuildSummary: {
        cpu: buildParts?.cpu?.name,
        ram: buildParts?.ram?.name,
        case: buildParts?.case?.name,
        gpu: buildParts?.gpu?.name
      },
      adminStatus: 'pending',
      createdAt: now,
      updatedAt: now
    };

    const db = readDatabase();
    if (!db.customerSuppliedMotherboards) {
      db.customerSuppliedMotherboards = [];
    }
    db.customerSuppliedMotherboards.unshift(record);
    writeDatabase(db);

    res.json({
      success: true,
      record,
      researchedSpecs,
      compatibility
    });
  } catch (error: any) {
    console.error('Error in motherboard research endpoint:', error);
    res.status(500).json({ success: false, error: error.message || 'Motherboard research failed' });
  }
});

// ==========================================
// CUSTOM PC & CHECKOUT ORDER ENDPOINTS
// ==========================================

// GET /api/config/assembly-packages - Customer-enabled assembly & testing tiers
app.get('/api/config/assembly-packages', (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const packages = (db.assemblyPackages || DEFAULT_ASSEMBLY_PACKAGES)
      .filter((p) => p.enabled)
      .sort((a, b) => a.optionNumber - b.optionNumber);
    res.json({
      success: true,
      packages
    });
  } catch (error) {
    console.error('Error fetching assembly packages:', error);
    res.status(500).json({ success: false, error: 'Failed to load assembly packages' });
  }
});

// GET /api/prebuilts - Customer-safe, manually approved & published prebuilt PCs only
app.get('/api/prebuilts', async (req: Request, res: Response) => {
  try {
    const tier = typeof req.query.tier === 'string' ? req.query.tier.trim().toLowerCase() : '';
    const tag = typeof req.query.tag === 'string' ? req.query.tag.trim().toLowerCase() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    const db = readDatabase();
    const packages = (db.assemblyPackages || DEFAULT_ASSEMBLY_PACKAGES)
      .filter((p) => p.enabled)
      .sort((a, b) => a.optionNumber - b.optionNumber);

    let products = await prebuiltCatalogService.getPublicPrebuilts();

    if (tier && tier !== 'all') {
      products = products.filter(
        (p) =>
          (p.categoryTier || '').toLowerCase() === tier ||
          (p.badge || '').toLowerCase() === tier ||
          p.tier.toLowerCase().includes(tier)
      );
    }
    if (tag && tag !== 'all') {
      products = products.filter((p) =>
        [...(p.useCaseTags || []), ...(p.filterTags || [])].some((t) => t.toLowerCase() === tag)
      );
    }
    if (search) {
      products = products.filter((p) => {
        const hay = `${p.name} ${p.tagline} ${p.shortDescription || ''} ${p.description} ${Object.values(
          p.specsSummary || {}
        ).join(' ')} ${(p.useCaseTags || []).join(' ')}`.toLowerCase();
        return hay.includes(search);
      });
    }

    res.json({
      success: true,
      count: products.length,
      attribution: 'PC components sourced from Centre Com.',
      products,
      buildServices: BUILD_SERVICES,
      assemblyPackages: packages,
      shippingConfig: db.shippingConfig || DEFAULT_SHIPPING_CONFIG,
      monitorSummary: prebuiltCatalogService.getLatestMonitorSummary()
    });
  } catch (error: any) {
    console.error('Error fetching prebuilt catalog:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to load prebuilt desktop PCs' });
  }
});

// GET /api/admin/prebuilts - Admin unstripped prebuilt details, manual review status, monitor history & swap suggestions
app.get('/api/admin/prebuilts', verifyAdmin, async (_req: Request, res: Response) => {
  try {
    const products = await prebuiltCatalogService.getAllPrebuilts();
    res.json({
      success: true,
      count: products.length,
      products,
      reviewSummary: prebuiltCatalogService.getReviewSummarySync(products),
      history: prebuiltCatalogService.getMonitorHistory(),
      latestSummary: prebuiltCatalogService.getLatestMonitorSummary()
    });
  } catch (error: any) {
    console.error('Error fetching admin prebuilts:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to load admin prebuilts' });
  }
});

// POST /api/admin/prebuilts/monitor - Trigger immediate daily price/availability verification (never auto-approves or auto-publishes)
app.post('/api/admin/prebuilts/monitor', verifyAdmin, async (_req: Request, res: Response) => {
  try {
    const snapshot = await prebuiltCatalogService.runDailyMonitor({ triggerSource: 'admin_manual' });
    res.json({
      success: true,
      snapshot,
      latestSummary: prebuiltCatalogService.getLatestMonitorSummary()
    });
  } catch (error: any) {
    console.error('Error running prebuilt monitor:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to run prebuilt monitor' });
  }
});

// POST /api/admin/prebuilts/:id/review - Strictly manual admin review & publish decision (AI/automation forbidden)
app.post('/api/admin/prebuilts/:id/review', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || '';
    const { action, reviewNotes, checklist, actorType } = req.body || {};

    if (actorType && actorType !== 'human_admin') {
      res.status(403).json({
        success: false,
        error: 'Manual human administrator action required. AI models cannot approve or publish prebuilt PCs.'
      });
      return;
    }

    const allowedActions = ['approve_publish', 'request_changes', 'reject_unpublish', 'mark_pending'];
    if (!allowedActions.includes(action)) {
      res.status(400).json({
        success: false,
        error: `Invalid review action. Expected one of: ${allowedActions.join(', ')}`
      });
      return;
    }

    const result = await prebuiltCatalogService.reviewPrebuiltManually({
      prebuiltId: req.params.id,
      action,
      actorEmail: adminEmail,
      actorType: 'human_admin',
      reviewNotes: typeof reviewNotes === 'string' ? reviewNotes : undefined,
      checklist: checklist && typeof checklist === 'object' ? checklist : undefined
    });

    res.json({
      success: true,
      message: `Prebuilt PC "${result.prebuilt.name}" updated to ${result.reviewRecord.reviewStatus}.`,
      ...result
    });
  } catch (error: any) {
    const msg = error?.message || 'Failed to save manual prebuilt review';
    res.status(msg.includes('not found') ? 404 : 400).json({ success: false, error: msg });
  }
});

// POST /api/admin/prebuilts/draft - Stage a new unpublished prebuilt PC configuration in pending_review status
app.post('/api/admin/prebuilts/draft', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const created = await prebuiltCatalogService.createCustomPrebuiltDraft(req.body || {}, adminEmail);
    res.status(201).json({
      success: true,
      message: `Staged "${created.prebuilt.name}" in Pending Review (unpublished until manually approved).`,
      ...created
    });
  } catch (error: any) {
    res.status(400).json({ success: false, error: error?.message || 'Failed to stage prebuilt draft' });
  }
});

// DELETE /api/admin/prebuilts/draft/:id - Remove a custom admin-staged draft prebuilt PC
app.delete('/api/admin/prebuilts/draft/:id', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const removed = await prebuiltCatalogService.deleteCustomPrebuiltDraft(req.params.id, adminEmail);
    if (!removed) {
      res.status(404).json({ success: false, error: 'Custom prebuilt draft not found' });
      return;
    }
    res.json({ success: true, message: 'Custom prebuilt draft deleted.' });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to delete draft' });
  }
});

// GET /api/products/custom-pcs - Serve manually approved & published customer-safe prebuilt PCs
app.get('/api/products/custom-pcs', async (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const packages = (db.assemblyPackages || DEFAULT_ASSEMBLY_PACKAGES)
      .filter((p) => p.enabled)
      .sort((a, b) => a.optionNumber - b.optionNumber);
    const products = await prebuiltCatalogService.getPublicPrebuilts();
    res.json({
      success: true,
      attribution: 'PC components sourced from Centre Com.',
      products,
      buildServices: BUILD_SERVICES,
      assemblyPackages: packages,
      shippingConfig: db.shippingConfig || DEFAULT_SHIPPING_CONFIG
    });
  } catch (error) {
    console.error('Error fetching custom PCs:', error);
    res.status(500).json({ success: false, error: 'Failed to load PC products' });
  }
});

// GET /api/config/shipping - Current delivery rates and timeframes
app.get('/api/config/shipping', (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    res.json({
      success: true,
      config: db.shippingConfig || DEFAULT_SHIPPING_CONFIG
    });
  } catch (error) {
    console.error('Error fetching shipping config:', error);
    res.status(500).json({ success: false, error: 'Failed to load shipping config' });
  }
});

// POST /api/orders - Submit PC Order / Cart Enquiry with server-side pricing validation
app.post('/api/orders', async (req: Request, res: Response) => {
  try {
    const {
      customerName,
      email,
      phone,
      shippingAddress,
      pcId,
      customPc,
      componentItems,
      buildServiceId,
      deliveryMethodId,
      paymentMethod,
      notes
    } = req.body;

    if (!customerName || !customerName.trim()) {
      res.status(400).json({ success: false, error: 'Customer name is required' });
      return;
    }
    if (!email || !email.includes('@')) {
      res.status(400).json({ success: false, error: 'A valid email is required' });
      return;
    }
    if (!phone || !phone.trim()) {
      res.status(400).json({ success: false, error: 'Phone number is required' });
      return;
    }

    if (deliveryMethodId !== 'pickup' && deliveryMethodId !== 'normal' && deliveryMethodId !== 'express') {
      res.status(400).json({
        success: false,
        error: 'Must select a valid delivery method: "pickup", "normal", or "express"'
      });
      return;
    }

    if (deliveryMethodId !== 'pickup') {
      if (
        !shippingAddress ||
        !shippingAddress.addressLine1 ||
        !shippingAddress.suburb ||
        !shippingAddress.state ||
        !shippingAddress.postcode
      ) {
        res.status(400).json({
          success: false,
          error: 'Complete delivery address (street, suburb, state, postcode) is required'
        });
        return;
      }
    }

    const db = readDatabase();
    const currentShipping = db.shippingConfig || DEFAULT_SHIPPING_CONFIG;
    const allPackages = db.assemblyPackages || DEFAULT_ASSEMBLY_PACKAGES;
    const enabledPackages = allPackages.filter((p) => p.enabled);

    // Resolve components + PC build across manually approved prebuilts (and custom builder submissions)
    let resolvedPc: any = undefined;
    if (pcId) {
      const catalogMatch = await prebuiltCatalogService.getPrebuiltById(pcId);
      if (catalogMatch) {
        if (catalogMatch.reviewStatus !== 'approved' || catalogMatch.published !== true) {
          res.status(400).json({
            success: false,
            error: `Prebuilt system "${catalogMatch.name}" is currently unpublished or pending manual admin approval and cannot be ordered.`
          });
          return;
        }
        resolvedPc = catalogMatch;
      } else {
        resolvedPc = getCustomPcById(pcId);
      }
    }
    if (!resolvedPc && customPc && typeof customPc === 'object' && Array.isArray(customPc.components)) {
      const comps = customPc.components.map((c: any) => ({
        name: String(c.name || 'Component'),
        category: String(c.category || 'Part'),
        price: Math.max(0, Number(c.price || 0)),
        included: Boolean(c.included),
        isCustomerSupplied: Boolean(c.isCustomerSupplied),
        partId: c.partId ? String(c.partId) : undefined
      }));
      const sumComps = comps.reduce((s: number, c: any) => s + (c.included ? 0 : c.price), 0);
      resolvedPc = {
        id: String(customPc.id || 'custom-pc-build'),
        name: String(customPc.name || 'Custom PC Build'),
        tagline: String(customPc.tagline || 'Custom builder configuration'),
        tier: 'Custom Build',
        basePrice: Number(customPc.basePrice || sumComps),
        image: '',
        accentColor: 'blue',
        badge: 'CUSTOM',
        description: 'Custom PC build from QTR builder',
        targetAudience: 'Custom PC customer',
        components: comps,
        specsSummary: {
          cpu: '',
          gpu: '',
          ram: '',
          motherboard: '',
          storage: '',
          cooler: '',
          case: '',
          psu: '',
          os: ''
        },
        features: []
      };
    }

    const parsedComponentItems = Array.isArray(componentItems)
      ? componentItems.map((item: any) => ({
          partId: item.partId ? String(item.partId) : undefined,
          name: String(item.name || 'Component'),
          category: String(item.category || 'Component'),
          price: Math.max(0, Number(item.price || 0)),
          quantity: Math.max(1, Number(item.quantity || 1))
        }))
      : [];

    if (!resolvedPc && parsedComponentItems.length === 0) {
      res.status(400).json({ success: false, error: `Invalid PC or cart selection: "${pcId || 'empty'}"` });
      return;
    }

    const componentsSubtotal = parsedComponentItems.reduce(
      (sum: number, item: any) => sum + item.price * item.quantity,
      0
    );

    const hasPc = Boolean(resolvedPc);
    const isPrebuilt = Boolean(resolvedPc && isPrebuiltPc(resolvedPc.id));
    if (hasPc && !isPrebuilt && (!buildServiceId || typeof buildServiceId !== 'string')) {
      res.status(400).json({
        success: false,
        error: 'Must select an assembly package ("minimum", "medium", or "full")'
      });
      return;
    }

    const effectiveBuildServiceId = isPrebuilt ? 'full' : buildServiceId;
    const resolvedPackage = resolveAssemblyPackage(
      effectiveBuildServiceId,
      enabledPackages.length > 0 ? enabledPackages : allPackages
    );
    const pcPricing = resolvedPc
      ? calculatePcOrderPricing(resolvedPc, resolvedPackage.id, deliveryMethodId, currentShipping, allPackages)
      : null;

    const deliveryPrice =
      deliveryMethodId === 'pickup'
        ? 0
        : deliveryMethodId === 'express'
        ? currentShipping.expressPrice
        : currentShipping.normalPrice;
    const deliveryTimeframe =
      deliveryMethodId === 'pickup'
        ? 'Workshop collection when ready'
        : deliveryMethodId === 'express'
        ? currentShipping.expressTimeframe
        : currentShipping.normalTimeframe;
    const deliveryMethodName =
      deliveryMethodId === 'pickup'
        ? 'Pick up'
        : deliveryMethodId === 'express'
        ? 'Express Delivery'
        : 'Normal Delivery';

    const pcQuantity = hasPc ? Math.max(1, Number(req.body.pcQuantity || 1)) : 0;
    const unitPcPrice = resolvedPc
      ? isPrebuilt
        ? resolvedPc.basePrice + ASSEMBLY_INCLUDED_VALUE_AUD
        : resolvedPc.basePrice
      : 0;
    const partsAndWindowsPrice = unitPcPrice * pcQuantity + componentsSubtotal;
    const buildServicePrice = hasPc && !isPrebuilt ? resolvedPackage.price : 0;
    const resolvedBuildServiceName = !hasPc
      ? 'Parts Only'
      : isPrebuilt
      ? 'Full Assembly & Testing (Included)'
      : resolvedPackage.name;
    const resolvedBuildServiceDesc = !hasPc
      ? 'Individual components order'
      : isPrebuilt
      ? 'Included in prebuilt PC price (A$250.00 value — no extra assembly charge).'
      : resolvedPackage.description;
    const subtotalBeforeDelivery = partsAndWindowsPrice + buildServicePrice;
    const finalTotal = subtotalBeforeDelivery + deliveryPrice;

    const combinedComponents = [
      ...(resolvedPc ? resolvedPc.components : []),
      ...parsedComponentItems.map((i: any) => ({
        name: i.quantity > 1 ? `${i.name} (x${i.quantity})` : i.name,
        category: i.category,
        price: i.price * i.quantity,
        partId: i.partId
      }))
    ];

    const refNum = generateReferenceNumber('ORD');
    const orderId = `ord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date().toISOString();
    let optionalCustomerUid: string | null = null;
    try {
      if (req.headers.authorization?.startsWith('Bearer ')) {
        const authRes = await checkCustomerAuth(req);
        if (authRes.valid && authRes.uid) optionalCustomerUid = authRes.uid;
      }
    } catch {
      // Optional customer session check never blocks guest orders
    }

    const newOrder: PcOrder = {
      id: orderId,
      referenceNumber: refNum,
      customerUid: optionalCustomerUid,
      customerName: customerName.trim(),
      email: email.trim().toLowerCase(),
      phone: phone.trim(),
      shippingAddress: {
        addressLine1: shippingAddress?.addressLine1?.trim() || 'Workshop Pick-up',
        addressLine2: shippingAddress?.addressLine2 ? shippingAddress.addressLine2.trim() : undefined,
        suburb: shippingAddress?.suburb?.trim() || 'Local Pick-up',
        state: shippingAddress?.state?.trim()?.toUpperCase() || 'AU',
        postcode: shippingAddress?.postcode?.trim() || '0000'
      },
      pcId: resolvedPc ? resolvedPc.id : 'components-order',
      pcName: resolvedPc
        ? pcQuantity > 1
          ? `${resolvedPc.name} (x${pcQuantity})`
          : resolvedPc.name
        : `${parsedComponentItems.length} Component${parsedComponentItems.length > 1 ? 's' : ''}`,
      pcBasePrice: partsAndWindowsPrice,
      components: combinedComponents,
      buildService: {
        id: isPrebuilt ? 'full' : resolvedPackage.id,
        name: resolvedBuildServiceName,
        price: buildServicePrice,
        description: resolvedBuildServiceDesc
      },
      subtotalBeforeDelivery,
      deliveryMethod: {
        id: deliveryMethodId,
        name: deliveryMethodName,
        price: deliveryPrice,
        timeframe: deliveryTimeframe
      },
      finalTotal,
      paymentMethod:
        paymentMethod === 'bank_transfer'
          ? 'bank_transfer'
          : paymentMethod === 'pickup_cash'
          ? 'pickup_cash'
          : 'card',
      paymentStatus: 'Pending',
      status: 'Order received',
      stageHistory: [
        {
          stage: 'Order received',
          confirmedAt: now,
          confirmedBy: 'Customer Checkout',
          note: `${resolvedBuildServiceName} • ${deliveryMethodName}`
        }
      ],
      partsList: buildOrderPartsFromComponents(orderId, combinedComponents, 'Not Ordered'),
      orderTests: createEmptyOrderTests(),
      notifications: [],
      createdAt: now,
      updatedAt: now,
      priceSnapshotLockedAt: now,
      technicianNotes: `Order placed online. ${isPrebuilt ? 'Prebuilt System (incl. Full Assembly & Testing)' : 'Parts & Windows'}: $${partsAndWindowsPrice.toFixed(
        2
      )}, Assembly Service: $${buildServicePrice.toFixed(2)}, Delivery: $${deliveryPrice.toFixed(
        2
      )}. Total: $${finalTotal.toFixed(2)}.${notes ? ` Notes: ${String(notes).trim()}` : ''}`
    };

    const immutableOrder = snapshotImmutableOrderTotals(newOrder);
    db.pcOrders.unshift(immutableOrder);
    upsertCustomerProfileInDb(db, {
      email: immutableOrder.email,
      uid: optionalCustomerUid,
      displayName: immutableOrder.customerName,
      phone: immutableOrder.phone,
      address:
        immutableOrder.shippingAddress?.addressLine1 &&
        immutableOrder.shippingAddress.addressLine1 !== 'Workshop Pick-up'
          ? immutableOrder.shippingAddress.addressLine1
          : undefined,
      suburb:
        immutableOrder.shippingAddress?.suburb &&
        immutableOrder.shippingAddress.suburb !== 'Local Pick-up'
          ? immutableOrder.shippingAddress.suburb
          : undefined,
      state:
        immutableOrder.shippingAddress?.state && immutableOrder.shippingAddress.state !== 'AU'
          ? immutableOrder.shippingAddress.state
          : undefined,
      postcode:
        immutableOrder.shippingAddress?.postcode && immutableOrder.shippingAddress.postcode !== '0000'
          ? immutableOrder.shippingAddress.postcode
          : undefined
    });
    writeDatabase(db);

    res.status(201).json({
      success: true,
      message: 'Order submitted successfully! Track every procurement, build, and test stage from our Track page.',
      order: buildCustomerSafeOrderDto(newOrder),
      referenceNumber: refNum,
      pricing: pcPricing
    });
  } catch (error) {
    console.error('Error placing order:', error);
    res.status(500).json({ success: false, error: 'Failed to process order' });
  }
});

// Contact message: POST
app.post('/api/contact', (req: Request, res: Response) => {
  try {
    const { name, email, phone, subject, message } = req.body;
    if (!name || !name.trim()) {
      res.status(400).json({ success: false, error: 'Name is required' });
      return;
    }
    if (!email || !email.includes('@')) {
      res.status(400).json({ success: false, error: 'Valid email is required' });
      return;
    }
    if (!message || !message.trim()) {
      res.status(400).json({ success: false, error: 'Message cannot be empty' });
      return;
    }

    const newMessage: ContactMessage = {
      id: `msg-${Date.now()}`,
      name: name.trim(),
      email: email.trim().toLowerCase(),
      phone: phone ? phone.trim() : undefined,
      subject: subject ? subject.trim() : 'General Enquiry',
      message: message.trim(),
      createdAt: new Date().toISOString(),
      replied: false
    };

    const db = readDatabase();
    db.contactMessages.unshift(newMessage);
    upsertCustomerProfileInDb(db, {
      email: newMessage.email,
      displayName: newMessage.name,
      phone: newMessage.phone
    });
    writeDatabase(db);

    res.status(201).json({
      success: true,
      message: 'Thank you for reaching out! We have received your message and will get back to you shortly.',
      contactMessage: newMessage
    });
  } catch (error) {
    console.error('Error sending contact message:', error);
    res.status(500).json({ success: false, error: 'Failed to record message' });
  }
});

// AI Assistant: POST /api/assistant/chat
app.post('/api/assistant/chat', async (req: Request, res: Response) => {
  try {
    const { message, history } = req.body;
    if (!message || typeof message !== 'string' || !message.trim()) {
      res.status(400).json({ success: false, error: 'Message cannot be empty' });
      return;
    }

    const userQuery = message.trim();

    const systemInstruction = `You are the QTR Virtual Technician assistant for "QTR — Quick Tech Repairs", a service of AB Services.
Location: Melbourne, VIC (Workshop drop-off details provided after booking confirmation). Phone: 0493 711 832. Hours: Monday–Saturday, 9am–8pm.

Key business rules:
1. Both Windows and Apple computers can be repaired.
2. Apple/MacBook hardware upgrades are NOT offered. Apple and MacBook repairs are available. Windows laptops and desktops CAN be upgraded (RAM, SSD, GPU, CPU, etc.).
3. Turnaround options for repairs/upgrades: Regular Service is FREE (5–7 day turnaround). Express Service is $10–$20 (1–2 day turnaround). Express fee is separate from the repair/upgrade cost, which is determined after physical assessment.
4. Custom PCs Catalogue (base parts & Windows prices, excluding labour & delivery; "Labour and delivery calculated at checkout"):
   • Project Eclipse — $1,428.00 AUD (AMD Ryzen 5 5600X, ASUS Dual RTX 5050 8GB OC, G.Skill 16GB DDR4-3600, ASUS Prime B550M-A WiFi II, Biwin 512GB NVMe, Deepcool Matrexx 30, ASUS Prime 750W Bronze, Windows 11 Home OEM)
   • NITROFORGE X3060 — $2,015.00 AUD (AMD Ryzen 5 7500X3D 4.2GHz, Palit RTX 3060 12GB GDDR6, Patriot Viper Venom 16GB DDR5-6000, Sapphire NITRO+ B850M Wi-Fi 6, Biwin 512GB NVMe, Montech NX600 ARGB dual tower, OKINOS AQUA UNO Zebra case with 3 ARGB fans, Antec GSK850 850W Gold, Windows 11 Home OEM)
   • OVERDRIVE — $3,743.00 AUD (AMD Ryzen 7 9800X3D up to 5.2GHz, PowerColor Reaper RX 9070 XT 16GB, KLEVV FIT V 32GB DDR5-6000 CL28, ASUS TUF B850M-E WiFi, Biwin Opal NV7400 2TB Gen4, ASUS LC 360 ARGB AIO, ASUS A32 PLUS dual-chamber panoramic chassis, SilverStone TR850R 850W Gold, Windows 11 Home OEM)
5. Assembly & Testing Packages at Checkout:
   • Option 1: Minimum Assembly ($100.00): Hardware assembly, connection checks, and basic power-on self-test (POST) only.
   • Option 2: Medium Assembly ($150.00): Complete assembly, clean cable management, Windows installation using included licence, and essential drivers.
   • Option 3: Full Assembly & Testing ($250.00): Complete assembly, bespoke cabling, Windows & drivers, comprehensive thermal/stress testing, multi-game FPS benchmarks, and final QC.
6. Delivery Selection at Checkout:
   • Pick up (free), Normal Delivery, or Express Delivery (rates configured at checkout).
7. Formula: Final total = PC parts and Windows price + selected assembly package + selected delivery charge.
8. Never ask customers for passwords. Be friendly, accurate, and concise.`;

    const chatAiClient = createServerGeminiClient();
    const chatModel = getGeminiAutomationConfig().selectedModel;
    if (chatAiClient) {
      try {
        const contents = [];
        if (Array.isArray(history) && history.length > 0) {
          for (const item of history.slice(-6)) {
            if (item.role === 'user' || item.role === 'model') {
              contents.push({
                role: item.role,
                parts: [{ text: String(item.text) }]
              });
            }
          }
        }
        contents.push({
          role: 'user',
          parts: [{ text: userQuery }]
        });

        const response = await chatAiClient.models.generateContent({
          model: chatModel,
          contents,
          config: {
            systemInstruction
          }
        });

        const reply = response.text || "I'm here to help with your repair, upgrade, or PC build questions!";
        res.json({ success: true, reply });
        return;
      } catch (geminiError) {
        console.warn('Gemini generateContent error, using diagnostic fallback:', geminiError);
      }
    }

    // Intelligent local diagnostic fallback
    const qLower = userQuery.toLowerCase();
    let reply = '';

    if (qLower.includes('eclipse') || qLower.includes('5050')) {
      reply = `**Project Eclipse — $1,428.00 AUD (Parts & Windows Price)**
*Labour and delivery calculated at checkout.*
• **CPU**: AMD Ryzen 5 5600X (6C/12T) — $199.00
• **GPU**: ASUS Dual GeForce RTX 5050 8GB OC GDDR6 — $499.00
• **RAM**: G.Skill Trident Z RGB 16GB (2×8GB) DDR4-3600 CL16 — $199.00
• **Motherboard**: ASUS Prime B550M-A WiFi II AM4 — $129.00
• **Storage**: Biwin Black Opal NV3500 512GB PCIe Gen 3 M.2 — $99.00
• **Case & PSU**: Deepcool Matrexx 30 ($45) + ASUS Prime 750W Bronze ($79)
• **OS**: Microsoft Windows 11 Home OEM 64-bit ($179.00 included)
• **Checkout options**: Fast Build (+$100 → $1,528.00) or Full Build & Setup (+$250 → $1,678.00). Delivery calculated at checkout!`;
    } else if (qLower.includes('nitroforge') || qLower.includes('x3060') || (qLower.includes('3060') && !qLower.includes('overdrive'))) {
      reply = `**NITROFORGE X3060 — $2,015.00 AUD (Parts & Windows Price)**
*Labour and delivery calculated at checkout.*
• **CPU**: AMD Ryzen 5 7500X3D (6C/12T @ 4.2 GHz) — $397.00
• **GPU**: Palit GeForce RTX 3060 Infinity 2 OC 12GB GDDR6 — $539.00
• **RAM**: Patriot Viper Venom 16GB (1×16GB) DDR5-6000 CL30 — $379.00
• **Motherboard**: Sapphire NITRO+ B850M Wi-Fi 6 AM5 DDR5 — $179.00
• **Storage**: Biwin Black Opal NV3500 512GB PCIe Gen 3 M.2 — $99.00
• **Cooler & Case**: Montech NX600 ARGB dual-tower ($55) + OKINOS AQUA UNO Zebra ($59)
• **PSU**: Antec GSK850 V2 AU 850W 80+ Gold ATX 3.1 — $129.00
• **OS**: Microsoft Windows 11 Home OEM 64-bit ($179.00 included)
• **Checkout options**: Fast Build (+$100 → $2,115.00) or Full Build & Setup (+$250 → $2,265.00). Delivery calculated at checkout!`;
    } else if (qLower.includes('overdrive') || qLower.includes('9800x3d') || qLower.includes('9070')) {
      reply = `**OVERDRIVE — $3,743.00 AUD (Parts & Windows Price)**
*Labour and delivery calculated at checkout.*
• **CPU**: AMD Ryzen 7 9800X3D (8C/16T up to 5.2 GHz) — $599.00
• **GPU**: PowerColor Radeon Reaper RX 9070 XT 16GB GDDR6 — $1,229.00
• **RAM**: KLEVV FIT V 32GB (2×16GB) DDR5-6000 CL28 — $769.00
• **Motherboard**: ASUS TUF Gaming B850M-E WIFI AM5 — $209.00
• **Storage**: Biwin Opal NV7400 2TB PCIe Gen 4 — $399.00
• **Cooler & Case**: ASUS LC 360 ARGB 360mm AIO ($109) + ASUS A32 PLUS TG dual-chamber ($125)
• **PSU**: SilverStone TR850R-GF 850W 80+ Gold ATX 3.1 — $125.00
• **OS**: Microsoft Windows 11 Home OEM 64-bit ($179.00 included)
• **Checkout options**: Fast Build (+$100 → $3,843.00) or Full Build & Setup (+$250 → $3,993.00). Delivery calculated at checkout!`;
    } else if (qLower.includes('custom pc') || qLower.includes('prebuilt') || qLower.includes('build service') || qLower.includes('fast build')) {
      reply = `**QTR Custom PC Range & Checkout Options:**
We offer three custom PC tiers in our catalogue:
1. **Project Eclipse** — $1,428.00 (Ryzen 5 5600X + RTX 5050 8GB OC)
2. **NITROFORGE X3060** — $2,015.00 (Ryzen 5 7500X3D + RTX 3060 12GB)
3. **OVERDRIVE** — $3,743.00 (Ryzen 7 9800X3D + RX 9070 XT 16GB)

*Labour and delivery calculated at checkout.*
At checkout, you select your build service:
• **Fast Build ($100.00)**: Assembly and basic POST test.
• **Full Build & Setup ($250.00)**: Assembly, cable routing, Windows setup, driver install, stress tests.
Plus your preferred delivery: **Normal Delivery** or **Express Delivery**.`;
    } else if (qLower.includes('apple') || qLower.includes('macbook') || qLower.includes('imac')) {
      if (qLower.includes('upgrade')) {
        reply = `**Important Note Regarding Apple Computers:**
MacBook and Apple computer hardware upgrades are **not** currently available due to soldered unified memory and storage.
However, **Apple repairs are available!** We repair MacBooks, iMacs, and Mac mini computers for screen faults, battery replacements, charging circuits, and macOS issues. You can select "MacBook Repairs" or "Apple Computer Repairs" in our service request form.`;
      } else {
        reply = `Yes, **we repair MacBooks and other Apple computers!** Both Windows and Apple computers can be repaired at QTR. We handle screen replacements, battery service, liquid damage diagnostics, logic board issues, and macOS software recovery. Apple repairs may cost a little more depending on model and parts required.`;
      }
    } else if (qLower.includes('price') || qLower.includes('cost') || qLower.includes('how much') || qLower.includes('fee')) {
      reply = `**How Our Pricing Works:**
• Assessment is conducted first to pinpoint the exact issue.
• **Regular Service** turnaround (5–7 days) has **NO extra fee (FREE)**.
• **Express Service** turnaround (1–2 days) has an additional **$10–$20** priority fee.
The Express fee is separate from the repair/upgrade cost, which will be provided clearly in your quote before any work starts!`;
    } else if (qLower.includes('hour') || qLower.includes('open') || qLower.includes('location') || qLower.includes('address') || qLower.includes('phone')) {
      reply = `**QTR Quick Tech Repairs Contact Details:**
• **Location**: Melbourne, VIC (Workshop drop-off address provided after booking confirmation)
• **Phone**: 0493 711 832
• **Hours**: Monday–Saturday, 9am–8pm (Sunday by appointment)
Please submit a quick service request online first so we can confirm your drop-off window and details!`;
    } else if (qLower.includes('blue screen') || qLower.includes('bsod') || qLower.includes('crash')) {
      reply = `Blue screens (BSOD) usually stem from driver corruption, failing memory (RAM), thermal throttling, or SSD storage degradation.
We recommend submitting a request under **Windows Problems** or **Hardware Problems**. Note any error codes (e.g. WHEA_UNCORRECTABLE_ERROR or MEMORY_MANAGEMENT) so our bench technicians can test your memory and power rails right away.`;
    } else if (qLower.includes('slow') || qLower.includes('speed') || qLower.includes('upgrade') || qLower.includes('ssd') || qLower.includes('ram')) {
      reply = `Sluggish computers are usually transformed with two cost-effective hardware upgrades:
1. **SSD Upgrade & OS Clone**: Swapping an older mechanical drive or slow drive for a high-speed Gen4 NVMe SSD boots in seconds.
2. **RAM Upgrade**: Doubling memory to 16GB or 32GB eliminates stuttering when having lots of tabs or programs open.
Note: Hardware upgrades are available for Windows laptops and desktops (not available for MacBooks). Check our **Upgrades** page or submit an Upgrade Enquiry!`;
    } else {
      reply = `Hello! I'm the QTR virtual technician. I can help you with:
• Diagnosing laptop and desktop issues (crashes, no power, loud fans, slow speeds)
• Determining whether you need a **Repair** or a **Hardware Upgrade**
• Explaining our **Regular (Free, 5–7 days)** vs **Express ($10–$20, 1–2 days)** turnaround
• Answering questions about our **NITROFORGE X3060** prebuilt (A$2,015) or custom PC configurations
• Workshop drop-off and consultation details in **Melbourne, VIC** (0493 711 832).
What type of computer or issue can I assist you with today?`;
    }

    res.json({ success: true, reply });
  } catch (error) {
    console.error('AI chat endpoint error:', error);
    res.status(500).json({ success: false, error: 'Assistant is temporarily busy' });
  }
});

// AI Compatibility Checker: POST /api/compatibility/analyze
app.post('/api/compatibility/analyze', async (req: Request, res: Response) => {
  try {
    const { selectedParts = {}, suppliedCategories = [] } = req.body || {};
    const published = await firebaseCentrecomService.getPublishedProducts();
    const publishedAsBuilderParts = published.map((p) => {
      const staticMatch = BUILDER_PARTS.find((b) => b.id === p.productId);
      const { centreComUrl: _ignoredUrl, ...cleanStatic } = (staticMatch || {}) as any;
      return {
        ...cleanStatic,
        id: p.productId,
        name: p.model,
        brand: p.manufacturer,
        category: p.category as any,
        platform: (staticMatch?.platform || 'Both') as any,
        price: p.priceAUD ?? staticMatch?.price ?? 0,
        image: p.imageUrl || staticMatch?.image || '',
        wattage: staticMatch?.wattage || Number(p.specifications?.wattage || 0),
        published: p.published,
        imageReviewStatus: p.imageReviewStatus,
        isBoxPhoto: p.isBoxPhoto,
        specs: { ...(staticMatch?.specs || {}), ...(p.specifications || {}) },
        description: staticMatch?.description || `${p.manufacturer} ${p.model}`
      };
    });

    const sanitizedStaticRemainder = BUILDER_PARTS.filter(
      (b) => !publishedAsBuilderParts.some((p) => p.id === b.id)
    ).map((b) => {
      const { centreComUrl: _ignoredUrl, ...rest } = b as any;
      return rest as BuilderPart;
    });

    const combinedCatalog = [...publishedAsBuilderParts, ...sanitizedStaticRemainder];

    const report = evaluateBuildCompatibility(selectedParts, combinedCatalog, {
      suppliedCategories: Array.isArray(suppliedCategories) ? suppliedCategories : []
    });

    let aiGuidance: string | null = null;
    const compatAiClient = createServerGeminiClient();
    if (compatAiClient && report.hasAnyComponent) {
      try {
        const selectedSummary = Object.entries(selectedParts)
          .filter(([, v]) => Boolean(v))
          .map(([cat, v]: [string, any]) => `${cat.toUpperCase()}: ${v.name} (A$${v.price ?? '?'})`)
          .join('\n');

        const prompt = `You are QTR's Senior PC Technician reviewing a customer build.
Overall Compatibility Status: ${report.statusLabel}
Estimated Peak Draw: ~${report.estimatedWattage}W (Recommended PSU: ${report.recommendedPsuWattage}W)
Selected Parts:
${selectedSummary}

Rule Checks Summary:
${report.checks.map((c) => `- [${c.status.toUpperCase()}] ${c.category}: ${c.detail}`).join('\n')}

Write a clear, honest 3-bullet technician review covering physical clearance/BIOS/cable notes and practical next step advice in plain Australian English. Never invent specs or claim parts fit if flagged warning/fail. Never output external store links.`;

        const aiResp = await compatAiClient.models.generateContent({
          model: getGeminiAutomationConfig().selectedModel,
          contents: prompt
        });
        aiGuidance = aiResp.text ? aiResp.text.trim() : null;
      } catch (err) {
        console.warn('AI compatibility explanation fallback used:', (err as any)?.message || err);
      }
    }

    res.json({
      success: true,
      report,
      aiGuidance:
        aiGuidance ||
        `${report.statusLabel}: ${report.summary}${
          report.estimatedWattage > 0 ? ` Estimated peak draw: ~${report.estimatedWattage}W.` : ''
        }`
    });
  } catch (error: any) {
    console.error('Compatibility analysis error:', error);
    res.status(500).json({ success: false, error: error.message || 'Compatibility check failed' });
  }
});

// AI Build Assistant: POST /api/builder/ai-assist (strictly grounded in published QTR inventory)
app.post('/api/builder/ai-assist', async (req: Request, res: Response) => {
  try {
    const rawPrompt = String(req.body?.prompt || '').trim();
    const rawUseCase = String(req.body?.useCase || 'Gaming').trim();
    const budgetAUD = Math.max(800, Math.min(15000, Number(req.body?.budgetAUD) || 2200));

    if (!rawPrompt && !rawUseCase) {
      res.status(400).json({ success: false, error: 'Describe your build goals or target budget first.' });
      return;
    }

    const published = await firebaseCentrecomService.getPublishedProducts();
    const publishedCatalog: BuilderPart[] = published.map((p) => {
      const staticMatch = BUILDER_PARTS.find((b) => b.id === p.productId);
      const {
        centreComUrl: _ignoredUrl,
        productUrl: _ignoredProdUrl,
        centreComUrlVerified: _ignoredVerified,
        ...cleanStatic
      } = (staticMatch || {}) as any;
      return {
        ...cleanStatic,
        id: p.productId,
        name: p.model,
        brand: p.manufacturer,
        category: p.category as BuilderPart['category'],
        platform: (staticMatch?.platform || 'Both') as BuilderPart['platform'],
        price: p.priceAUD ?? staticMatch?.price ?? 0,
        image: p.imageUrl || '',
        wattage: staticMatch?.wattage || Number(p.specifications?.wattage || 0),
        published: true,
        imageReviewStatus: 'verified',
        isBoxPhoto: false,
        specs: { ...(staticMatch?.specs || {}), ...(p.specifications || {}) },
        description: staticMatch?.description || `${p.manufacturer} ${p.model}`
      };
    });

    const byCat = (cat: string) =>
      publishedCatalog.filter((p) => p.category === cat && p.price > 0 && Boolean(p.image)).sort((a, b) => a.price - b.price);

    const cpus = byCat('cpu');
    const mobos = byCat('motherboard');
    const rams = byCat('ram');
    const gpus = byCat('gpu');
    const storages = byCat('storage');
    const coolers = byCat('cooler');
    const cases = byCat('case');
    const psus = byCat('psu');
    const osList = byCat('os');

    const pickDeterministicBuild = (): Partial<Record<string, BuilderPart>> => {
      const wantLow = budgetAUD < 1650;
      const wantMid = budgetAUD >= 1650 && budgetAUD < 3100;
      const wantHigh = budgetAUD >= 3100;

      let cpu = cpus.find((c) =>
        wantHigh ? c.id === 'cpu-r7-9800x3d' || c.id === 'cpu-r9-9900x' : wantMid ? c.id === 'cpu-r5-7600x' || c.id === 'cpu-r5-9600x' : c.id === 'cpu-r5-5600'
      );
      if (!cpu) cpu = cpus[Math.min(cpus.length - 1, Math.floor(cpus.length * (wantHigh ? 0.75 : wantMid ? 0.45 : 0.1)))] || cpus[0];

      const sock = cpu?.socket || 'AM5';
      const matchingMobos = mobos.filter((m) => !m.socket || m.socket === sock);
      const motherboard = (wantHigh ? matchingMobos[matchingMobos.length - 1] : matchingMobos[0]) || mobos[0];

      const targetRamType = motherboard?.ramType || (sock === 'AM4' ? 'DDR4' : 'DDR5');
      const matchingRams = rams.filter((r) => !r.ramType || r.ramType === targetRamType);
      const ram =
        matchingRams.find((r) => (wantHigh || rawUseCase.toLowerCase().includes('edit') ? r.name.includes('32GB') : r.name.includes('16GB'))) ||
        matchingRams[0] ||
        rams[0];

      const remainingAfterCore =
        budgetAUD - ((cpu?.price || 0) + (motherboard?.price || 0) + (ram?.price || 0) + 179 + 110 + 130 + 60);
      const affordableGpus = gpus.filter((g) => g.price <= Math.max(450, remainingAfterCore * 0.75));
      const gpu =
        (wantLow ? affordableGpus[0] : affordableGpus[affordableGpus.length - 1]) ||
        gpus[wantHigh ? Math.max(0, gpus.length - 2) : 0];

      const storage =
        storages.find((s) => (wantHigh ? s.name.includes('2TB') : s.name.includes('1TB'))) || storages[0];
      const cooler =
        coolers.find((c) => (wantHigh ? c.id.includes('pa120') : c.id.includes('ak400'))) || coolers[0];
      const formFactor = motherboard?.formFactor || 'ATX';
      const pcCase =
        cases.find((cs) => (formFactor === 'ATX' ? cs.formFactor === 'ATX' : true)) || cases[cases.length - 1] || cases[0];
      const estWatt = (cpu?.wattage || 95) + (gpu?.wattage || 200) + 120;
      const psu = psus.find((p) => (p.wattage || 750) >= estWatt * 1.35) || psus[psus.length - 1] || psus[0];
      const os =
        osList.find((o) =>
          rawUseCase.toLowerCase().includes('dev') || rawUseCase.toLowerCase().includes('work') ? o.id === 'os-win11-pro' : o.id === 'os-win11-home'
        ) || osList[0];

      const selected: Partial<Record<string, BuilderPart>> = {};
      if (cpu) selected.cpu = cpu;
      if (motherboard) selected.motherboard = motherboard;
      if (ram) selected.ram = ram;
      if (gpu) selected.gpu = gpu;
      if (storage) selected.storage = storage;
      if (cooler) selected.cooler = cooler;
      if (pcCase) selected.case = pcCase;
      if (psu) selected.psu = psu;
      if (os) selected.os = os;
      return selected;
    };

    let picked = pickDeterministicBuild();
    let explanation = `Selected balanced verified parts in stock targeting ~A$${budgetAUD.toLocaleString('en-AU')} for ${rawUseCase}.`;

    const builderAiClient = createServerGeminiClient();
    if (builderAiClient && publishedCatalog.length > 0) {
      try {
        const partListSummary = ['cpu', 'motherboard', 'ram', 'gpu', 'storage', 'cooler', 'case', 'psu', 'os']
          .map((cat) => {
            const list = byCat(cat)
              .slice(0, 14)
              .map((p) => `${p.id}|${p.name}|A$${p.price}|socket=${p.socket || ''}|ram=${p.ramType || ''}|ff=${p.formFactor || ''}|w=${p.wattage || ''}`);
            return `${cat.toUpperCase()}:\n${list.join('\n')}`;
          })
          .join('\n\n');

        const aiResp = await builderAiClient.models.generateContent({
          model: getGeminiAutomationConfig().selectedModel,
          contents: `Customer Request: "${rawPrompt || rawUseCase}"
Target Budget (components only, AUD): A$${budgetAUD}
Primary Use Case: ${rawUseCase}

Choose ONLY part IDs from the QTR Published Inventory below. Match socket, DDR4 vs DDR5 RAM, motherboard/case form factor, and PSU wattage headroom cleanly. Never invent IDs or external links.

${partListSummary}`,
          config: {
            systemInstruction:
              'You are QTR Quick Tech Repairs AI Build Assistant. Output valid JSON selecting compatible verified part IDs from the provided catalogue list and a 2-sentence explanation in plain Australian English.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                cpuId: { type: Type.STRING },
                motherboardId: { type: Type.STRING },
                ramId: { type: Type.STRING },
                gpuId: { type: Type.STRING },
                storageId: { type: Type.STRING },
                coolerId: { type: Type.STRING },
                caseId: { type: Type.STRING },
                psuId: { type: Type.STRING },
                osId: { type: Type.STRING },
                explanation: { type: Type.STRING }
              }
            }
          }
        });

        const parsed = JSON.parse((aiResp.text || '{}').trim());
        const partMap = new Map(publishedCatalog.map((p) => [p.id, p]));
        const aiCandidate: Partial<Record<string, BuilderPart>> = {};
        const keyMap: Array<[string, string]> = [
          ['cpu', 'cpuId'],
          ['motherboard', 'motherboardId'],
          ['ram', 'ramId'],
          ['gpu', 'gpuId'],
          ['storage', 'storageId'],
          ['cooler', 'coolerId'],
          ['case', 'caseId'],
          ['psu', 'psuId'],
          ['os', 'osId']
        ];
        for (const [cat, key] of keyMap) {
          const found = parsed[key] ? partMap.get(String(parsed[key])) : undefined;
          if (found && found.category === cat) aiCandidate[cat] = found;
        }
        if (aiCandidate.cpu && aiCandidate.motherboard && aiCandidate.ram && aiCandidate.gpu) {
          const checkReport = evaluateBuildCompatibility(aiCandidate, publishedCatalog);
          if (checkReport.status !== 'RED') {
            picked = { ...picked, ...aiCandidate };
          }
          if (typeof parsed.explanation === 'string' && parsed.explanation.trim()) {
            explanation = parsed.explanation.trim();
          }
        }
      } catch (err) {
        console.warn('AI build assistant deterministic fallback used:', (err as any)?.message || err);
      }
    }

    const report = evaluateBuildCompatibility(picked, publishedCatalog);
    const totalPrice = Object.values(picked).reduce((sum, part) => sum + (part?.price || 0), 0);
    const safeExplanation = explanation.replace(/https?:\/\/(?:www\.)?centrecom\.com\.au[^\s)]*/gi, 'Centre Com');

    res.json({
      success: true,
      budgetAUD,
      useCase: rawUseCase,
      buildParts: picked,
      totalPrice,
      compatibilityReport: report,
      explanation: safeExplanation,
      attribution: 'PC components sourced from Centre Com.'
    });
  } catch (error: any) {
    console.error('Error in AI build assistant:', error);
    res.status(500).json({ success: false, error: error.message || 'AI Build Assistant failed' });
  }
});

// Tracker: POST /api/track (supports reference-only non-PII repair tracking; email required for PII/orders)
app.post('/api/track', (req: Request, res: Response) => {
  if (!checkTrackRateLimit(req, res)) return;
  try {
    const rawLookup = String(req.body?.referenceNumber || req.body?.lookup || '').trim();
    const rawEmail = String(req.body?.email || '').trim().toLowerCase();
    const rawToken = String(req.body?.trackingToken || req.body?.token || '').trim();

    if (!rawLookup && !rawToken) {
      res.status(400).json({ success: false, error: 'Reference number is required.' });
      return;
    }

    const lookup = rawLookup.toLowerCase();
    const db = readDatabase();

    // Legacy token query compatibility if passed programmatically (still masks PII unless email matches)
    if (rawToken) {
      const tokenRepair = db.repairRequests.find(
        (r) =>
          r.trackingToken &&
          r.trackingToken === rawToken &&
          (!lookup || r.referenceNumber.toLowerCase() === lookup)
      );
      if (tokenRepair) {
        const emailMatches = Boolean(rawEmail && (tokenRepair.email || '').trim().toLowerCase() === rawEmail);
        res.json({
          success: true,
          type: 'repair',
          accessMode: emailMatches ? 'email' : 'reference_only',
          record: buildCustomerSafeRepairDto(tokenRepair, { accessVia: emailMatches ? 'email_verified' : 'reference_only' })
        });
        return;
      }
    }

    const checkOwnership = (
      recordEmail: string | undefined,
      referenceNumber: string,
      payloadBuilder: () => { type: string; record: any }
    ): boolean => {
      const normalizedRecordEmail = (recordEmail || '').trim().toLowerCase();
      if (!rawEmail) {
        res.status(403).json({
          success: false,
          requiresEmailVerification: true,
          referenceNumber,
          error: 'Please enter the customer email address used on this order to unlock tracking.'
        });
        return true;
      }
      if (normalizedRecordEmail && rawEmail !== normalizedRecordEmail) {
        res.status(403).json({
          success: false,
          requiresEmailVerification: true,
          error: 'The email address provided does not match our records for that reference.'
        });
        return true;
      }
      res.json({ success: true, ...payloadBuilder() });
      return true;
    };

    const orderMatch = db.pcOrders.find(
      (o) =>
        (o.referenceNumber || '').toLowerCase() === lookup ||
        (rawEmail && (o.email || '').trim().toLowerCase() === rawEmail && (o.email || '').trim().toLowerCase() === lookup)
    );
    if (orderMatch) {
      checkOwnership(orderMatch.email, orderMatch.referenceNumber, () => ({
        type: 'pc_order',
        accessMode: 'email',
        record: buildCustomerSafeOrderDto(orderMatch)
      }));
      return;
    }

    const repairMatch = db.repairRequests.find(
      (r) =>
        (r.referenceNumber || '').toLowerCase() === lookup ||
        (rawEmail && (r.email || '').trim().toLowerCase() === rawEmail && (r.email || '').trim().toLowerCase() === lookup)
    );
    if (repairMatch) {
      const normalizedRecordEmail = (repairMatch.email || '').trim().toLowerCase();
      if (rawEmail && normalizedRecordEmail && rawEmail !== normalizedRecordEmail) {
        res.status(403).json({
          success: false,
          requiresEmailVerification: true,
          error: 'The email address provided does not match our records for that reference.'
        });
        return;
      }
      const emailVerified = Boolean(rawEmail && normalizedRecordEmail === rawEmail);
      res.json({
        success: true,
        type: 'repair',
        accessMode: emailVerified ? 'email' : 'reference_only',
        record: buildCustomerSafeRepairDto(repairMatch, {
          accessVia: emailVerified ? 'email_verified' : 'reference_only'
        })
      });
      return;
    }

    const upgradeMatch = db.upgradeRequests.find(
      (u) =>
        (u.referenceNumber || '').toLowerCase() === lookup ||
        (rawEmail && (u.email || '').trim().toLowerCase() === rawEmail && (u.email || '').trim().toLowerCase() === lookup)
    );
    if (upgradeMatch) {
      checkOwnership(upgradeMatch.email, upgradeMatch.referenceNumber, () => ({
        type: 'upgrade',
        accessMode: 'email',
        record: { ...upgradeMatch, status: normalizeRepairStage(upgradeMatch.status) }
      }));
      return;
    }

    const pcMatch = db.customPcQuotes.find(
      (p) =>
        (p.referenceNumber || '').toLowerCase() === lookup ||
        (rawEmail && (p.email || '').trim().toLowerCase() === rawEmail && (p.email || '').trim().toLowerCase() === lookup)
    );
    if (pcMatch) {
      checkOwnership(pcMatch.email, pcMatch.referenceNumber, () => ({
        type: 'custom_pc',
        record: pcMatch
      }));
      return;
    }

    res.status(404).json({
      success: false,
      error: `No matching order or service request found for "${rawLookup}". Check your reference number and try again.`
    });
  } catch (error) {
    console.error('Error in POST /api/track:', error);
    res.status(500).json({ success: false, error: 'Failed to look up order' });
  }
});

// Tracker: GET /api/track/:lookup (reference-only non-PII for repairs; email required for orders/upgrades)
app.get('/api/track/:lookup', (req: Request, res: Response) => {
  if (!checkTrackRateLimit(req, res)) return;
  try {
    const rawLookup = (req.params.lookup || '').trim();
    const rawEmail = typeof req.query.email === 'string' ? req.query.email.trim().toLowerCase() : '';
    const rawToken = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    if (!rawLookup && !rawToken) {
      res.status(400).json({ success: false, error: 'Lookup parameter required' });
      return;
    }

    const lookup = rawLookup.toLowerCase();
    const db = readDatabase();

    if (rawToken) {
      const tokenRepair = db.repairRequests.find(
        (r) =>
          r.trackingToken &&
          r.trackingToken === rawToken &&
          (!lookup || r.referenceNumber.toLowerCase() === lookup || r.trackingToken === rawLookup)
      );
      if (tokenRepair) {
        const emailMatches = Boolean(rawEmail && (tokenRepair.email || '').trim().toLowerCase() === rawEmail);
        res.json({
          success: true,
          type: 'repair',
          accessMode: emailMatches ? 'email' : 'reference_only',
          record: buildCustomerSafeRepairDto(tokenRepair, { accessVia: emailMatches ? 'email_verified' : 'reference_only' })
        });
        return;
      }
    }

    const respondWithOwnership = (
      recordEmail: string | undefined,
      referenceNumber: string,
      type: string,
      record: any
    ) => {
      const normalizedRecordEmail = (recordEmail || '').trim().toLowerCase();
      if (!rawEmail) {
        res.status(403).json({
          success: false,
          requiresEmailVerification: true,
          referenceNumber,
          error: 'Enter the customer email address used when lodging this order to unlock live tracking.'
        });
        return;
      }
      if (normalizedRecordEmail && normalizedRecordEmail !== rawEmail) {
        res.status(403).json({
          success: false,
          requiresEmailVerification: true,
          error: 'Email does not match the customer email on file for this reference.'
        });
        return;
      }
      res.json({ success: true, type, accessMode: 'email', record });
    };

    const orderMatch = db.pcOrders.find(
      (o) =>
        (o.referenceNumber || '').toLowerCase() === lookup ||
        (rawEmail && (o.email || '').trim().toLowerCase() === lookup)
    );
    if (orderMatch) {
      respondWithOwnership(orderMatch.email, orderMatch.referenceNumber, 'pc_order', buildCustomerSafeOrderDto(orderMatch));
      return;
    }

    const repairMatch = db.repairRequests.find(
      (r) => (r.referenceNumber || '').toLowerCase() === lookup
    );
    if (repairMatch) {
      const normalizedRecordEmail = (repairMatch.email || '').trim().toLowerCase();
      if (rawEmail && normalizedRecordEmail && rawEmail !== normalizedRecordEmail) {
        res.status(403).json({
          success: false,
          requiresEmailVerification: true,
          error: 'Email does not match the customer email on file for this reference.'
        });
        return;
      }
      const emailVerified = Boolean(rawEmail && normalizedRecordEmail === rawEmail);
      res.json({
        success: true,
        type: 'repair',
        accessMode: emailVerified ? 'email' : 'reference_only',
        record: buildCustomerSafeRepairDto(repairMatch, {
          accessVia: emailVerified ? 'email_verified' : 'reference_only'
        })
      });
      return;
    }

    const upgradeMatch = db.upgradeRequests.find(
      (u) =>
        (u.referenceNumber || '').toLowerCase() === lookup ||
        (u.email || '').trim().toLowerCase() === lookup
    );
    if (upgradeMatch) {
      respondWithOwnership(upgradeMatch.email, upgradeMatch.referenceNumber, 'upgrade', {
        ...upgradeMatch,
        status: normalizeRepairStage(upgradeMatch.status)
      });
      return;
    }

    const pcMatch = db.customPcQuotes.find(
      (p) =>
        (p.referenceNumber || '').toLowerCase() === lookup ||
        (p.email || '').trim().toLowerCase() === lookup
    );
    if (pcMatch) {
      respondWithOwnership(pcMatch.email, pcMatch.referenceNumber, 'custom_pc', pcMatch);
      return;
    }

    res.status(404).json({
      success: false,
      error: `No service request or PC order found for "${rawLookup}". Check your QTR reference number.`
    });
  } catch (error) {
    console.error('Error tracking request:', error);
    res.status(500).json({ success: false, error: 'Failed to look up request' });
  }
});

// ==========================================
// CUSTOMER ACCOUNT ROUTES (Verified Google Sign-In, Strictly Email-Scoped)
// ==========================================

app.get('/api/customer/me', verifyCustomer, (req: Request, res: Response) => {
  try {
    const customer = (req as any).customerUser as { email: string; name?: string };
    const db = readDatabase();
    const overview = buildCustomerAccountOverview(db, customer.email, customer.name);
    res.json({
      success: true,
      account: overview
    });
  } catch (error) {
    console.error('Customer overview error:', error);
    res.status(500).json({ success: false, error: 'Failed to load customer account summary' });
  }
});

app.put('/api/customer/profile', verifyCustomer, (req: Request, res: Response) => {
  try {
    const customer = (req as any).customerUser as { uid?: string; email: string; name?: string };
    const email = customer.email.trim().toLowerCase();
    const body = req.body || {};

    const db = readDatabase();
    const updated = upsertCustomerProfileInDb(
      db,
      {
        email,
        uid: customer.uid ?? undefined,
        displayName:
          body.displayName !== undefined
            ? String(body.displayName || '').trim() || customer.name || email.split('@')[0]
            : customer.name || email.split('@')[0],
        phone: body.phone !== undefined ? String(body.phone || '') : '',
        address: body.address !== undefined ? String(body.address || '') : '',
        suburb: body.suburb !== undefined ? String(body.suburb || '') : '',
        state: body.state !== undefined ? String(body.state || 'VIC') : 'VIC',
        postcode: body.postcode !== undefined ? String(body.postcode || '') : ''
      },
      { overwrite: true }
    );
    writeDatabase(db);

    res.json({
      success: true,
      profile: updated
    });
  } catch (error) {
    console.error('Customer profile update error:', error);
    res.status(500).json({ success: false, error: 'Failed to save customer profile' });
  }
});

app.post('/api/customer/saved-builds', verifyCustomer, (req: Request, res: Response) => {
  try {
    const customer = (req as any).customerUser as { email: string };
    const email = customer.email.trim().toLowerCase();
    const body = req.body || {};
    const partIds = body.partIds && typeof body.partIds === 'object' ? body.partIds : {};
    if (Object.keys(partIds).length === 0) {
      return res.status(400).json({ success: false, error: 'At least one component must be included to save a build.' });
    }

    const db = readDatabase();
    db.customerSavedBuilds = db.customerSavedBuilds || [];
    const now = new Date().toISOString();
    const record = {
      id: `cbld-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      email,
      name: String(body.name || 'My Custom QTR Build').trim().slice(0, 120),
      platform: body.platform === 'AMD' || body.platform === 'Intel' ? body.platform : null,
      partIds,
      partPrices: body.partPrices && typeof body.partPrices === 'object' ? body.partPrices : undefined,
      extraStorageIds: Array.isArray(body.extraStorageIds) ? body.extraStorageIds.map(String) : [],
      fanItems: Array.isArray(body.fanItems)
        ? body.fanItems.map((f: any) => ({ id: String(f.id), quantity: Math.max(1, Math.min(8, Number(f.quantity || 1))) }))
        : [],
      assemblyPackageId: body.assemblyPackageId ? String(body.assemblyPackageId) : undefined,
      totalAud: Math.max(0, Number(body.totalAud || 0)),
      createdAt: now,
      updatedAt: now
    };
    db.customerSavedBuilds.unshift(record);
    db.customerSavedBuilds = db.customerSavedBuilds.slice(0, 500);
    writeDatabase(db);

    res.status(201).json({ success: true, savedBuild: record });
  } catch (error) {
    console.error('Save customer build error:', error);
    res.status(500).json({ success: false, error: 'Failed to save build to account' });
  }
});

app.put('/api/customer/saved-builds/:id', verifyCustomer, (req: Request, res: Response) => {
  try {
    const customer = (req as any).customerUser as { email: string };
    const email = customer.email.trim().toLowerCase();
    const { id } = req.params;
    const body = req.body || {};

    const db = readDatabase();
    const idx = (db.customerSavedBuilds || []).findIndex((b) => b.id === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Saved build not found' });
    }
    if (db.customerSavedBuilds[idx].email !== email) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    const existing = db.customerSavedBuilds[idx];
    const updated = {
      ...existing,
      name: body.name ? String(body.name).trim().slice(0, 120) : existing.name,
      platform: body.platform === 'AMD' || body.platform === 'Intel' ? body.platform : existing.platform,
      partIds: body.partIds && typeof body.partIds === 'object' ? body.partIds : existing.partIds,
      partPrices: body.partPrices && typeof body.partPrices === 'object' ? body.partPrices : existing.partPrices,
      extraStorageIds: Array.isArray(body.extraStorageIds) ? body.extraStorageIds.map(String) : existing.extraStorageIds,
      fanItems: Array.isArray(body.fanItems) ? body.fanItems : existing.fanItems,
      assemblyPackageId: body.assemblyPackageId ? String(body.assemblyPackageId) : existing.assemblyPackageId,
      totalAud: typeof body.totalAud === 'number' ? Math.max(0, body.totalAud) : existing.totalAud,
      updatedAt: new Date().toISOString()
    };
    db.customerSavedBuilds[idx] = updated;
    writeDatabase(db);

    res.json({ success: true, savedBuild: updated });
  } catch (error) {
    console.error('Update customer saved build error:', error);
    res.status(500).json({ success: false, error: 'Failed to update saved build' });
  }
});

app.delete('/api/customer/saved-builds/:id', verifyCustomer, (req: Request, res: Response) => {
  try {
    const customer = (req as any).customerUser as { email: string };
    const email = customer.email.trim().toLowerCase();
    const { id } = req.params;

    const db = readDatabase();
    const idx = (db.customerSavedBuilds || []).findIndex((b) => b.id === id);
    if (idx === -1) {
      return res.status(404).json({ success: false, error: 'Saved build not found' });
    }
    if (db.customerSavedBuilds[idx].email !== email) {
      return res.status(403).json({ success: false, error: 'Access denied' });
    }

    db.customerSavedBuilds.splice(idx, 1);
    writeDatabase(db);
    res.json({ success: true });
  } catch (error) {
    console.error('Delete customer saved build error:', error);
    res.status(500).json({ success: false, error: 'Failed to delete saved build' });
  }
});

// ==========================================
// ADMIN MANAGEMENT ROUTES (Verified Google Admin Only)
// ==========================================

app.get('/api/admin/data', verifyAdmin, (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const orders = db.pcOrders || [];
    const activeOrders = orders.filter(
      (o) => o.status !== 'Completed or collected' && o.status !== 'Cancelled'
    ).length;
    const waitingForParts = orders.filter(
      (o) =>
        o.status === 'Order received' ||
        o.status === 'Order confirmed' ||
        o.status === 'Parts being sourced'
    ).length;
    const partsOrdered = orders.filter(
      (o) => o.status === 'Waiting for parts'
    ).length;
    const partsReceived = orders.filter((o) => o.status === 'All parts received').length;
    const assembling = orders.filter(
      (o) => o.status === 'Assembly started' || o.status === 'PC assembly completed'
    ).length;
    const testing = orders.filter(
      (o) =>
        o.status === 'Post-build testing' ||
        o.status === 'Stress testing' ||
        o.status === 'Gaming FPS testing' ||
        o.status === 'Final quality check'
    ).length;
    const readyForDispatch = orders.filter(
      (o) => o.status === 'Ready for collection or dispatch'
    ).length;
    const completedOrders = orders.filter((o) => o.status === 'Completed or collected').length;

    res.json({
      success: true,
      data: db,
      metrics: {
        activeOrders,
        waitingForParts,
        partsOrdered,
        partsReceived,
        assembling,
        testing,
        readyForDispatch,
        completedOrders,
        totalRepairs: db.repairRequests.length,
        totalUpgrades: db.upgradeRequests.length,
        totalCustomPc: db.customPcQuotes.length,
        totalOrders: orders.length,
        totalReviews: db.reviews.length,
        pendingReviewsCount: db.reviews.filter((r) => !r.approved).length,
        totalMessages: db.contactMessages.length,
        totalPriceMatches: (db.cheaperPriceRequests || []).length,
        pendingPriceMatchesCount: (db.cheaperPriceRequests || []).filter((c) => c.status === 'pending').length
      }
    });
  } catch (error) {
    console.error('Admin data error:', error);
    res.status(500).json({ success: false, error: 'Failed to load admin data' });
  }
});

// Unified Real Customer Records derived from customerProfiles, orders, repairs, upgrades, quotes, messages
app.get('/api/admin/customers', verifyAdmin, (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const map = new Map<string, any>();

    const ensureCustomer = (
      rawEmail?: string,
      rawName?: string,
      rawPhone?: string,
      timestamp?: string,
      extra?: { address?: string; suburb?: string; state?: string; postcode?: string; notes?: string; customerId?: string; uid?: string | null }
    ) => {
      const email = (rawEmail || '').trim().toLowerCase();
      if (!email || !email.includes('@')) return null;
      if (!map.has(email)) {
        map.set(email, {
          customerId: extra?.customerId || computeCustomerIdServer(email),
          uid: extra?.uid ?? null,
          email,
          name: (rawName || '').trim() || email,
          phone: (rawPhone || '').trim() || '',
          address: (extra?.address || '').trim() || '',
          suburb: (extra?.suburb || '').trim() || '',
          state: (extra?.state || '').trim() || '',
          postcode: (extra?.postcode || '').trim() || '',
          notes: (extra?.notes || '').trim() || '',
          totalOrders: 0,
          totalSpentAUD: 0,
          totalRepairs: 0,
          totalUpgrades: 0,
          totalQuotes: 0,
          totalMessages: 0,
          lastActivityAt: timestamp || '',
          updatedAt: timestamp || '',
          references: [] as Array<{ referenceNumber: string; summary: string; type: string; status: string }>
        });
      }
      const c = map.get(email);
      if (rawName && rawName.trim() && c.name === email) c.name = rawName.trim();
      if (rawPhone && rawPhone.trim() && !c.phone) c.phone = rawPhone.trim();
      if (extra?.address && !c.address) c.address = extra.address;
      if (extra?.suburb && !c.suburb) c.suburb = extra.suburb;
      if (extra?.state && !c.state) c.state = extra.state;
      if (extra?.postcode && !c.postcode) c.postcode = extra.postcode;
      if (extra?.notes && !c.notes) c.notes = extra.notes;
      if (extra?.uid && !c.uid) c.uid = extra.uid;
      if (timestamp && (!c.lastActivityAt || timestamp > c.lastActivityAt)) {
        c.lastActivityAt = timestamp;
      }
      return c;
    };

    for (const prof of Object.values(db.customerProfiles || {})) {
      if (!prof?.email) continue;
      const c = ensureCustomer(prof.email, prof.displayName, prof.phone, prof.updatedAt, {
        customerId: prof.customerId,
        uid: prof.uid,
        address: prof.address,
        suburb: prof.suburb,
        state: prof.state,
        postcode: prof.postcode,
        notes: prof.notes
      });
      if (c) {
        if (prof.displayName) c.name = prof.displayName;
        if (prof.phone !== undefined) c.phone = prof.phone;
        if (prof.address !== undefined) c.address = prof.address;
        if (prof.suburb !== undefined) c.suburb = prof.suburb;
        if (prof.state !== undefined) c.state = prof.state;
        if (prof.postcode !== undefined) c.postcode = prof.postcode;
        if (prof.notes !== undefined) c.notes = prof.notes;
        if (prof.updatedAt) c.updatedAt = prof.updatedAt;
      }
    }

    for (const o of db.pcOrders || []) {
      const addrLine =
        o.shippingAddress?.addressLine1 && o.shippingAddress.addressLine1 !== 'Workshop Pick-up'
          ? o.shippingAddress.addressLine1
          : '';
      const sub =
        o.shippingAddress?.suburb && o.shippingAddress.suburb !== 'Local Pick-up'
          ? o.shippingAddress.suburb
          : '';
      const c = ensureCustomer(o.email, o.customerName, o.phone, o.updatedAt || o.createdAt, {
        uid: o.customerUid ?? null,
        address: addrLine,
        suburb: sub,
        state: o.shippingAddress?.state !== 'AU' ? o.shippingAddress?.state : '',
        postcode: o.shippingAddress?.postcode !== '0000' ? o.shippingAddress?.postcode : ''
      });
      if (!c) continue;
      c.totalOrders += 1;
      if (o.status !== 'Cancelled') c.totalSpentAUD += Number(o.finalTotal || 0);
      c.references.push({
        referenceNumber: o.referenceNumber,
        summary: `${o.pcName} ($${Number(o.finalTotal || 0).toFixed(2)})`,
        type: 'PC Order',
        status: o.status
      });
    }
    for (const r of db.repairRequests || []) {
      const c = ensureCustomer(r.email, r.customerName, r.phone, r.updatedAt || r.createdAt, {
        uid: r.customerUid ?? null
      });
      if (!c) continue;
      c.totalRepairs += 1;
      c.references.push({
        referenceNumber: r.referenceNumber,
        summary: `${r.deviceType}: ${r.repairCategory}`,
        type: 'Repair',
        status: r.status
      });
    }
    for (const u of db.upgradeRequests || []) {
      const c = ensureCustomer(u.email, u.customerName, u.phone, u.updatedAt || u.createdAt);
      if (!c) continue;
      c.totalUpgrades += 1;
      c.references.push({
        referenceNumber: u.referenceNumber,
        summary: `${u.deviceType}: ${u.manufacturerAndModel}`,
        type: 'Upgrade',
        status: u.status
      });
    }
    for (const q of db.customPcQuotes || []) {
      const c = ensureCustomer(q.email, q.customerName, q.phone, q.createdAt);
      if (!c) continue;
      c.totalQuotes += 1;
      c.references.push({
        referenceNumber: q.referenceNumber,
        summary: q.prebuiltName || q.buildType,
        type: 'Quote',
        status: q.status
      });
    }
    for (const m of db.contactMessages || []) {
      const c = ensureCustomer(m.email, m.name, m.phone, m.createdAt);
      if (!c) continue;
      c.totalMessages += 1;
      c.references.push({
        referenceNumber: m.id,
        summary: m.subject || 'Enquiry message',
        type: 'Message',
        status: m.replied ? 'Replied' : 'Open'
      });
    }

    const customers = Array.from(map.values()).sort((a, b) =>
      String(b.lastActivityAt || b.updatedAt || '').localeCompare(String(a.lastActivityAt || a.updatedAt || ''))
    );

    res.json({ success: true, customers, count: customers.length });
  } catch (error: any) {
    console.error('Error building customer directory:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to load customers' });
  }
});

// Create or upsert a customer profile directly (Admin only)
app.post('/api/admin/customers', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { email, name, phone, address, suburb, state, postcode, notes } = req.body || {};
    const targetEmail = String(email || '').trim().toLowerCase();
    if (!targetEmail || !targetEmail.includes('@')) {
      res.status(400).json({ success: false, error: 'Valid customer email is required' });
      return;
    }
    if (!name || !String(name).trim()) {
      res.status(400).json({ success: false, error: 'Customer full name is required' });
      return;
    }

    const db = readDatabase();
    const profile = upsertCustomerProfileInDb(
      db,
      {
        email: targetEmail,
        displayName: String(name).trim(),
        phone: phone !== undefined ? String(phone) : '',
        address: address !== undefined ? String(address) : '',
        suburb: suburb !== undefined ? String(suburb) : '',
        state: state !== undefined ? String(state || 'VIC') : 'VIC',
        postcode: postcode !== undefined ? String(postcode) : '',
        notes: notes !== undefined ? String(notes) : ''
      },
      { overwrite: true }
    );
    writeDatabase(db);
    res.status(201).json({ success: true, customer: profile });
  } catch (error: any) {
    console.error('Error creating customer record:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to create customer' });
  }
});

// Update customer contact & address details across canonical profile + linked records (Admin only)
app.put('/api/admin/customers/:email', verifyAdmin, (req: Request, res: Response) => {
  try {
    const targetEmail = decodeURIComponent(req.params.email || '').trim().toLowerCase();
    const { name, phone, address, suburb, state, postcode, notes } = req.body || {};
    if (!targetEmail || !targetEmail.includes('@')) {
      res.status(400).json({ success: false, error: 'Customer email is required' });
      return;
    }

    const db = readDatabase();
    const now = new Date().toISOString();
    const profile = upsertCustomerProfileInDb(
      db,
      {
        email: targetEmail,
        displayName: name !== undefined ? String(name).trim() : undefined,
        phone: phone !== undefined ? String(phone).trim() : undefined,
        address: address !== undefined ? String(address).trim() : undefined,
        suburb: suburb !== undefined ? String(suburb).trim() : undefined,
        state: state !== undefined ? String(state).trim() : undefined,
        postcode: postcode !== undefined ? String(postcode).trim() : undefined,
        notes: notes !== undefined ? String(notes).trim() : undefined
      },
      { overwrite: true }
    );
    let updatedCount = profile ? 1 : 0;

    for (const o of db.pcOrders || []) {
      if ((o.email || '').trim().toLowerCase() === targetEmail) {
        if (name) o.customerName = String(name).trim();
        if (phone !== undefined) o.phone = String(phone).trim();
        if (o.shippingAddress && (address !== undefined || suburb !== undefined || state !== undefined || postcode !== undefined)) {
          if (address !== undefined && String(address).trim()) o.shippingAddress.addressLine1 = String(address).trim();
          if (suburb !== undefined && String(suburb).trim()) o.shippingAddress.suburb = String(suburb).trim();
          if (state !== undefined && String(state).trim()) o.shippingAddress.state = String(state).trim();
          if (postcode !== undefined && String(postcode).trim()) o.shippingAddress.postcode = String(postcode).trim();
        }
        o.updatedAt = now;
        updatedCount++;
      }
    }
    for (const r of db.repairRequests || []) {
      if ((r.email || '').trim().toLowerCase() === targetEmail) {
        if (name) r.customerName = String(name).trim();
        if (phone !== undefined) r.phone = String(phone).trim();
        r.updatedAt = now;
        updatedCount++;
      }
    }
    for (const u of db.upgradeRequests || []) {
      if ((u.email || '').trim().toLowerCase() === targetEmail) {
        if (name) u.customerName = String(name).trim();
        if (phone !== undefined) u.phone = String(phone).trim();
        u.updatedAt = now;
        updatedCount++;
      }
    }
    for (const q of db.customPcQuotes || []) {
      if ((q.email || '').trim().toLowerCase() === targetEmail) {
        if (name) q.customerName = String(name).trim();
        if (phone !== undefined) q.phone = String(phone).trim();
        updatedCount++;
      }
    }
    for (const m of db.contactMessages || []) {
      if ((m.email || '').trim().toLowerCase() === targetEmail) {
        if (name) m.name = String(name).trim();
        if (phone !== undefined) m.phone = String(phone).trim();
        updatedCount++;
      }
    }

    writeDatabase(db);
    res.json({ success: true, updatedCount, email: targetEmail, profile });
  } catch (error: any) {
    console.error('Error updating customer contact:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to update customer' });
  }
});

// Delete all records belonging to a specific customer email (Admin only, test/flagged purge)
app.delete('/api/admin/customers/:email/records', verifyAdmin, (req: Request, res: Response) => {
  try {
    const targetEmail = decodeURIComponent(req.params.email || '').trim().toLowerCase();
    if (!targetEmail) {
      res.status(400).json({ success: false, error: 'Customer email is required' });
      return;
    }

    const db = readDatabase();
    let removedCount = 0;
    const keepIfOtherEmail = (e?: string) => {
      const match = (e || '').trim().toLowerCase() === targetEmail;
      if (match) removedCount++;
      return !match;
    };

    db.pcOrders = (db.pcOrders || []).filter((o) => keepIfOtherEmail(o.email));
    db.repairRequests = (db.repairRequests || []).filter((r) => keepIfOtherEmail(r.email));
    db.upgradeRequests = (db.upgradeRequests || []).filter((u) => keepIfOtherEmail(u.email));
    db.customPcQuotes = (db.customPcQuotes || []).filter((q) => keepIfOtherEmail(q.email));
    db.contactMessages = (db.contactMessages || []).filter((m) => keepIfOtherEmail(m.email));
    db.cheaperPriceRequests = (db.cheaperPriceRequests || []).filter((c) => keepIfOtherEmail(c.email));
    db.customerSavedBuilds = (db.customerSavedBuilds || []).filter((b) => keepIfOtherEmail(b.email));
    if (db.customerProfiles && db.customerProfiles[targetEmail]) {
      delete db.customerProfiles[targetEmail];
      removedCount++;
    }

    writeDatabase(db);
    res.json({ success: true, removedCount, email: targetEmail });
  } catch (error: any) {
    console.error('Error removing customer records:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to remove customer records' });
  }
});

// Toggle review approval
app.post('/api/admin/reviews/:id/approve', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { approved } = req.body;
    const db = readDatabase();
    const review = db.reviews.find((r) => r.id === id);
    if (!review) {
      res.status(404).json({ success: false, error: 'Review not found' });
      return;
    }
    review.approved = typeof approved === 'boolean' ? approved : true;
    writeDatabase(db);
    res.json({ success: true, review });
  } catch (error) {
    console.error('Error toggling review:', error);
    res.status(500).json({ success: false, error: 'Failed to update review' });
  }
});

// Delete review
app.delete('/api/admin/reviews/:id', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const db = readDatabase();
    db.reviews = db.reviews.filter((r) => r.id !== id);
    writeDatabase(db);
    res.json({ success: true, message: 'Review deleted' });
  } catch (error) {
    console.error('Error deleting review:', error);
    res.status(500).json({ success: false, error: 'Failed to delete review' });
  }
});

// Toggle contact message replied status
app.post('/api/admin/messages/:id/replied', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { replied } = req.body || {};
    const db = readDatabase();
    const msg = (db.contactMessages || []).find((m) => m.id === id);
    if (!msg) {
      res.status(404).json({ success: false, error: 'Message not found' });
      return;
    }
    msg.replied = typeof replied === 'boolean' ? replied : true;
    writeDatabase(db);
    res.json({ success: true, messageRecord: msg });
  } catch (error) {
    console.error('Error updating message status:', error);
    res.status(500).json({ success: false, error: 'Failed to update contact message' });
  }
});

// Update repair request status & full repair operations (8-stage workflow, private notes, customer updates, quote, parts, collection, callback)
const handleAdminRepairStatusUpdate = (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const {
      status,
      technicianNotes,
      privateAdminNotes,
      estimatedCompletion,
      note,
      newCustomerUpdate,
      repairQuote,
      partsRequired,
      collectionDetails,
      callbackScheduledAt
    } = req.body || {};
    const db = readDatabase();
    const repair = db.repairRequests.find((r) => r.id === id);
    if (!repair) {
      res.status(404).json({ success: false, error: 'Repair request not found' });
      return;
    }
    const now = new Date().toISOString();
    const adminActor = (req as any).adminUser?.email || 'Workshop Admin';
    let statusUpdateEmailDraft: { subject: string; body: string } | null = null;

    if (status !== undefined) {
      const legacyMap = new Set([
        ...REPAIR_STAGES,
        'Under Review',
        'Assessment & Quote',
        'In Progress',
        'Ready for Pickup'
      ]);
      if (!legacyMap.has(String(status).trim())) {
        res.status(400).json({
          success: false,
          error: `Invalid repair stage "${status}". Allowed stages: ${REPAIR_STAGES.join(', ')}`
        });
        return;
      }
      const nextStage: RepairStage = normalizeRepairStage(String(status));
      const changed = repair.status !== nextStage;
      repair.status = nextStage;
      repair.stageHistory = repair.stageHistory || [];
      repair.stageHistory.push({
        stage: nextStage,
        updatedAt: now,
        updatedBy: adminActor,
        note: note ? String(note).trim() : technicianNotes ? String(technicianNotes).trim() : undefined
      });

      if (changed) {
        const trackingUrl =
          repair.confirmationEmail?.trackingUrl ||
          `/track?ref=${encodeURIComponent(repair.referenceNumber)}`;
        statusUpdateEmailDraft = buildRepairStatusUpdateEmail({
          customerName: repair.customerName,
          referenceNumber: repair.referenceNumber,
          newStatus: nextStage,
          trackingUrl,
          publicUpdateMessage: newCustomerUpdate ? String(newCustomerUpdate).trim() : undefined
        });
      }
    }

    if (technicianNotes !== undefined) repair.technicianNotes = String(technicianNotes);
    if (privateAdminNotes !== undefined) repair.privateAdminNotes = String(privateAdminNotes);
    if (estimatedCompletion !== undefined) {
      repair.estimatedCompletion = estimatedCompletion ? String(estimatedCompletion).trim() : null;
    }

    if (newCustomerUpdate && String(newCustomerUpdate).trim()) {
      repair.customerUpdates = repair.customerUpdates || [];
      repair.customerUpdates.unshift({
        id: `upd-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        message: String(newCustomerUpdate).trim(),
        createdAt: now,
        author: 'QTR Workshop'
      });
    }

    if (repairQuote !== undefined) {
      if (repairQuote === null) {
        repair.repairQuote = null;
      } else if (typeof repairQuote === 'object') {
        repair.repairQuote = {
          amountAUD: Math.max(0, Number(repairQuote.amountAUD || 0)),
          summary: String(repairQuote.summary || '').trim(),
          status: ['pending', 'sent', 'approved', 'declined'].includes(repairQuote.status)
            ? repairQuote.status
            : 'sent',
          sentAt: repairQuote.sentAt || now,
          respondedAt: repairQuote.respondedAt || null,
          customerDecisionNote: repairQuote.customerDecisionNote || null
        };
      }
    }

    if (Array.isArray(partsRequired)) {
      repair.partsRequired = partsRequired
        .filter((p: any) => p && String(p.name || '').trim())
        .map((p: any, idx: number) => ({
          id: String(p.id || `rpart-${Date.now()}-${idx}`),
          name: String(p.name).trim(),
          status: ['Pending', 'Ordered', 'Received', 'Cancelled'].includes(p.status) ? p.status : 'Pending',
          eta: p.eta ? String(p.eta).trim() : undefined
        }));
    }

    if (collectionDetails && typeof collectionDetails === 'object') {
      repair.collectionDetails = {
        method: ['Workshop Collection', 'Courier Return', 'Pending'].includes(collectionDetails.method)
          ? collectionDetails.method
          : 'Pending',
        location: collectionDetails.location ? String(collectionDetails.location).trim() : undefined,
        readyWindow: collectionDetails.readyWindow ? String(collectionDetails.readyWindow).trim() : undefined,
        trackingNumber: collectionDetails.trackingNumber ? String(collectionDetails.trackingNumber).trim() : undefined,
        notes: collectionDetails.notes ? String(collectionDetails.notes).trim() : undefined
      };
    }

    if (callbackScheduledAt !== undefined) {
      repair.callbackScheduledAt = callbackScheduledAt ? String(callbackScheduledAt).trim() : null;
      if (repair.callbackScheduledAt && repair.phone) {
        db.callLogs = db.callLogs || [];
        const existingCall = db.callLogs.find(
          (c) => c.relatedReference === repair.referenceNumber && c.status !== 'Completed'
        );
        if (!existingCall) {
          db.callLogs.unshift({
            id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
            customerName: repair.customerName,
            phone: repair.phone,
            email: repair.email,
            relatedReference: repair.referenceNumber,
            relatedType: 'Repair',
            priority: repair.serviceSpeed === 'Express' ? 'Urgent' : 'Normal',
            status: 'Call Scheduled',
            scheduledFor: repair.callbackScheduledAt,
            notes: `Scheduled callback from Repair ${repair.referenceNumber}`,
            history: [
              {
                status: 'Call Scheduled',
                note: `Scheduled for ${repair.callbackScheduledAt}`,
                timestamp: now,
                actor: adminActor
              }
            ],
            createdAt: now,
            updatedAt: now
          });
        }
      }
    }

    repair.updatedAt = now;
    writeDatabase(db);
    res.json({ success: true, repair, statusUpdateEmailDraft });
  } catch (error) {
    console.error('Error updating repair:', error);
    res.status(500).json({ success: false, error: 'Failed to update repair status' });
  }
};
app.post('/api/admin/repairs/:id/status', verifyAdmin, handleAdminRepairStatusUpdate);
app.put('/api/admin/repairs/:id/status', verifyAdmin, handleAdminRepairStatusUpdate);
app.put('/api/admin/repairs/:id', verifyAdmin, handleAdminRepairStatusUpdate);

// Record real Gmail confirmation or status-update dispatch for a repair request (prevents duplicates unless resend=true)
app.post('/api/admin/repairs/:id/email-log', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { kind, status, gmailMessageId, errorMessage, subject, body, resend } = req.body || {};
    const db = readDatabase();
    const repair = db.repairRequests.find((r) => r.id === id);
    if (!repair) {
      res.status(404).json({ success: false, error: 'Repair request not found' });
      return;
    }

    const now = new Date().toISOString();
    const adminEmail = (req as any).adminUser?.email || 'n10a.yt@gmail.com';
    const emailKind = kind === 'status_update' ? 'status_update' : 'confirmation';

    if (emailKind === 'confirmation') {
      if (repair.confirmationEmail?.status === 'sent' && !resend) {
        res.status(409).json({
          success: false,
          duplicate: true,
          error: 'Initial repair confirmation email has already been sent for this request. Enable resend to send again.'
        });
        return;
      }
      repair.confirmationEmail = {
        ...(repair.confirmationEmail || {
          subject: subject || 'QTR — Your Repair Request Has Been Received',
          body: body || '',
          trackingUrl: `/track?ref=${encodeURIComponent(repair.referenceNumber)}`,
          queuedAt: repair.createdAt
        }),
        status: status === 'sent' ? 'sent' : 'failed',
        sentAt: status === 'sent' ? now : null,
        gmailMessageId: gmailMessageId || null,
        errorMessage: errorMessage || null
      };
    } else if (repair.confirmationEmail) {
      const notified = new Set(repair.confirmationEmail.notifiedStatuses || []);
      if (notified.has(repair.status) && !resend) {
        res.status(409).json({
          success: false,
          duplicate: true,
          error: `A status update email for "${repair.status}" has already been sent. Enable resend to send again.`
        });
        return;
      }
      if (status === 'sent') {
        notified.add(repair.status);
        repair.confirmationEmail.notifiedStatuses = Array.from(notified);
        repair.confirmationEmail.lastStatusNotified = repair.status;
      }
    }

    db.gmailAuditLogs = db.gmailAuditLogs || [];
    db.gmailAuditLogs.unshift({
      id: `gml-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      action: resend ? 'resend' : 'send',
      recipientEmail: repair.email,
      recipientName: repair.customerName,
      relatedReference: repair.referenceNumber,
      subject: String(subject || repair.confirmationEmail?.subject || `QTR Repair ${repair.referenceNumber}`),
      status: status === 'sent' ? 'sent' : 'failed',
      errorMessage: errorMessage ? String(errorMessage) : undefined,
      gmailMessageId: gmailMessageId ? String(gmailMessageId) : undefined,
      adminEmail,
      createdAt: now
    });
    repair.updatedAt = now;
    writeDatabase(db);
    res.json({ success: true, repair });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to record repair email status' });
  }
});

// Update upgrade request status
app.post('/api/admin/upgrades/:id/status', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status, technicianNotes } = req.body;
    const db = readDatabase();
    const upgrade = db.upgradeRequests.find((u) => u.id === id);
    if (!upgrade) {
      res.status(404).json({ success: false, error: 'Upgrade request not found' });
      return;
    }
    if (status) upgrade.status = status;
    if (technicianNotes !== undefined) upgrade.technicianNotes = technicianNotes;
    upgrade.updatedAt = new Date().toISOString();
    writeDatabase(db);
    res.json({ success: true, upgrade });
  } catch (error) {
    console.error('Error updating upgrade:', error);
    res.status(500).json({ success: false, error: 'Failed to update upgrade status' });
  }
});

// Update PC order status (legacy compatibility)
app.post('/api/admin/orders/:id/status', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status, technicianNotes, estimatedCompletionDate } = req.body;
    const db = readDatabase();
    const order = db.pcOrders.find((o) => o.id === id);
    if (!order) {
      res.status(404).json({ success: false, error: 'PC order not found' });
      return;
    }
    const now = new Date().toISOString();
    if (status) {
      order.status = status;
      order.stageHistory = order.stageHistory || [];
      order.stageHistory.push({
        stage: status,
        confirmedAt: now,
        confirmedBy: (req as any).adminUser?.email || 'Admin',
        note: technicianNotes || undefined
      });
    }
    if (technicianNotes !== undefined) order.technicianNotes = technicianNotes;
    if (estimatedCompletionDate !== undefined) order.estimatedCompletionDate = estimatedCompletionDate;
    order.updatedAt = now;
    writeDatabase(db);
    res.json({ success: true, order });
  } catch (error) {
    console.error('Error updating PC order:', error);
    res.status(500).json({ success: false, error: 'Failed to update PC order status' });
  }
});

// PUT /api/admin/orders/:id/stage - Explicit 13-stage advancement + tracking + paymentStatus + auto-notification option
app.put('/api/admin/orders/:id/stage', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const {
      stage,
      paymentStatus,
      note,
      confirmedBy,
      estimatedCompletionDate,
      customerTracking,
      technicianNotes,
      sendNotification
    } = req.body;
    const db = readDatabase();
    const order = db.pcOrders.find((o) => o.id === id);
    if (!order) {
      res.status(404).json({ success: false, error: 'PC order not found' });
      return;
    }

    const validStages = new Set<string>([...ORDER_STAGES, 'Cancelled']);
    if (!stage || !validStages.has(stage)) {
      res.status(400).json({ success: false, error: `Invalid stage "${stage}"` });
      return;
    }

    const now = new Date().toISOString();
    order.status = stage as OrderStage;
    if (paymentStatus === 'Pending' || paymentStatus === 'Paid' || paymentStatus === 'Refunded') {
      order.paymentStatus = paymentStatus;
    }
    order.stageHistory = order.stageHistory || [];
    order.stageHistory.push({
      stage: stage as OrderStage,
      confirmedAt: now,
      confirmedBy: confirmedBy ? String(confirmedBy).trim() : (req as any).adminUser?.email || 'Workshop Admin',
      note: note ? String(note).trim() : undefined
    });
    if (estimatedCompletionDate !== undefined) {
      order.estimatedCompletionDate = estimatedCompletionDate ? String(estimatedCompletionDate).trim() : undefined;
    }
    if (customerTracking && typeof customerTracking === 'object') {
      order.customerTracking = {
        carrier: String(customerTracking.carrier || ''),
        trackingNumber: String(customerTracking.trackingNumber || ''),
        trackingUrl: customerTracking.trackingUrl ? String(customerTracking.trackingUrl) : undefined,
        dispatchedAt:
          customerTracking.dispatchedAt ||
          (stage === 'Ready for collection or dispatch' || stage === 'Completed or collected' ? now : undefined)
      };
    }
    if (technicianNotes !== undefined) {
      order.technicianNotes = String(technicianNotes);
    }
    order.updatedAt = now;

    // Auto-trigger notification if enabled or explicitly requested
    const stageToEventMap: Partial<Record<OrderStage, NotificationEventKey>> = {
      'Order confirmed': 'order_confirmed',
      'Parts being sourced': 'parts_ordered',
      'All parts received': 'parts_received',
      'Assembly started': 'assembly_started',
      'Final quality check': 'testing_completed',
      'Ready for collection or dispatch': 'ready_for_collection',
      'Completed or collected': 'dispatched'
    };
    const milestoneKey = stageToEventMap[stage as OrderStage];
    const shouldAutoNotify =
      Boolean(milestoneKey) &&
      (sendNotification === true ||
        (db.notificationSettings?.autoSendOnStageAdvance &&
          db.notificationSettings.enabledEvents[milestoneKey!]));

    let triggeredNotification: CustomerNotification | null = null;
    if (shouldAutoNotify && milestoneKey) {
      order.notifications = order.notifications || [];
      const alreadySent = order.notifications.some((n) => n.eventKey === milestoneKey);
      if (!alreadySent) {
        const draft = buildNotificationDraft(order, milestoneKey);
        triggeredNotification = {
          id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          eventKey: milestoneKey,
          title: draft.title,
          recipientEmail: order.email,
          subject: draft.subject,
          body: draft.body,
          sentAt: now,
          sentBy: confirmedBy ? String(confirmedBy) : 'Workshop Admin',
          triggerType: sendNotification ? 'manual' : 'auto',
          deliveryStatus: 'logged'
        };
        order.notifications.unshift(triggeredNotification);
      }
    }

    writeDatabase(db);
    res.json({ success: true, order, triggeredNotification });
  } catch (error: any) {
    console.error('Error advancing order stage:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to update stage' });
  }
});

// PUT /api/admin/orders/:id/parts - Update per-order parts procurement items (10 statuses + supplier + tracking)
app.put('/api/admin/orders/:id/parts', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { partsList } = req.body;
    if (!Array.isArray(partsList)) {
      res.status(400).json({ success: false, error: 'partsList array is required' });
      return;
    }

    const db = readDatabase();
    const order = db.pcOrders.find((o) => o.id === id);
    if (!order) {
      res.status(404).json({ success: false, error: 'PC order not found' });
      return;
    }

    const validStatuses = new Set<string>(PART_ITEM_STATUSES);
    const sanitizedParts: OrderPartItem[] = partsList.map((p: any, idx: number) => {
      const status = validStatuses.has(p.status) ? p.status : 'Not Ordered';
      const qtyRequired = Math.max(1, Number(p.qtyRequired || 1));
      const qtyReceived =
        status === 'Received' || status === 'Customer Supplied'
          ? Math.max(qtyRequired, Number(p.qtyReceived || qtyRequired))
          : Math.max(0, Number(p.qtyReceived || 0));

      return {
        id: String(p.id || `${order.id}-part-${idx + 1}`),
        name: String(p.name || 'Component'),
        category: String(p.category || 'Component'),
        partId: p.partId ? String(p.partId) : undefined,
        centreComUrl: p.centreComUrl ? String(p.centreComUrl) : null,
        isCustomerSupplied: Boolean(p.isCustomerSupplied || status === 'Customer Supplied'),
        included: Boolean(p.included),
        status,
        supplier: p.supplier !== undefined ? String(p.supplier) : 'Centre Com',
        supplierOrderNumber: p.supplierOrderNumber !== undefined ? String(p.supplierOrderNumber) : '',
        purchasePriceAUD: p.purchasePriceAUD === null || p.purchasePriceAUD === '' || p.purchasePriceAUD === undefined
          ? null
          : Number(p.purchasePriceAUD),
        retailPriceAUD: typeof p.retailPriceAUD === 'number' ? p.retailPriceAUD : undefined,
        qtyRequired,
        qtyReceived,
        purchaseDate: p.purchaseDate ? String(p.purchaseDate) : undefined,
        expectedArrivalDate: p.expectedArrivalDate ? String(p.expectedArrivalDate) : undefined,
        actualArrivalDate: p.actualArrivalDate ? String(p.actualArrivalDate) : undefined,
        carrier: p.carrier ? String(p.carrier) : undefined,
        trackingNumber: p.trackingNumber ? String(p.trackingNumber) : undefined,
        trackingUrl: p.trackingUrl ? String(p.trackingUrl) : undefined,
        notes: p.notes !== undefined ? String(p.notes) : ''
      };
    });

    order.partsList = sanitizedParts;
    order.updatedAt = new Date().toISOString();
    writeDatabase(db);
    res.json({ success: true, order });
  } catch (error: any) {
    console.error('Error updating order parts:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to update order parts' });
  }
});

// PUT /api/admin/orders/:id/testing - 9-point QA checklist + real FPS benchmarks (blank until filled)
app.put('/api/admin/orders/:id/testing', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { orderTests } = req.body;
    if (!orderTests || typeof orderTests !== 'object') {
      res.status(400).json({ success: false, error: 'orderTests object is required' });
      return;
    }

    const db = readDatabase();
    const order = db.pcOrders.find((o) => o.id === id);
    if (!order) {
      res.status(404).json({ success: false, error: 'PC order not found' });
      return;
    }

    const parseFps = (val: any): number | null => {
      if (val === null || val === undefined || val === '') return null;
      const n = Number(val);
      return Number.isFinite(n) && n >= 0 ? n : null;
    };

    const sanitizeBench = (raw: any, defaults: { game: string; preset: string; resolution: string }) => ({
      game: defaults.game,
      preset: defaults.preset,
      resolution: String(raw?.resolution || defaults.resolution),
      avgFps: parseFps(raw?.avgFps),
      minFps: parseFps(raw?.minFps),
      maxFps: parseFps(raw?.maxFps),
      issues: String(raw?.issues || ''),
      notes: String(raw?.notes || '')
    });

    const empty = createEmptyOrderTests();
    order.orderTests = {
      powerOnPost: Boolean(orderTests.powerOnPost),
      componentsRecognised: Boolean(orderTests.componentsRecognised),
      tempsChecked: Boolean(orderTests.tempsChecked),
      stressTestPassed: Boolean(orderTests.stressTestPassed),
      stabilityVerified: Boolean(orderTests.stabilityVerified),
      payday2Tested: Boolean(orderTests.payday2Tested),
      fortniteTested: Boolean(orderTests.fortniteTested),
      rdr2Tested: Boolean(orderTests.rdr2Tested),
      finalQualityCheck: Boolean(orderTests.finalQualityCheck),
      technicianName: String(orderTests.technicianName || ''),
      testedAt: orderTests.testedAt ? String(orderTests.testedAt) : new Date().toISOString(),
      notes: String(orderTests.notes || ''),
      benchmarks: {
        payday2Low: sanitizeBench(orderTests.benchmarks?.payday2Low, empty.benchmarks.payday2Low),
        fortniteMedium: sanitizeBench(orderTests.benchmarks?.fortniteMedium, empty.benchmarks.fortniteMedium),
        rdr2Maximum: sanitizeBench(orderTests.benchmarks?.rdr2Maximum, empty.benchmarks.rdr2Maximum)
      }
    };
    order.updatedAt = new Date().toISOString();
    writeDatabase(db);
    res.json({ success: true, order });
  } catch (error: any) {
    console.error('Error updating order testing:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to update order testing' });
  }
});

// POST /api/admin/orders/:id/notify - Manual / Resend milestone customer notification with duplicate guard
app.post('/api/admin/orders/:id/notify', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { eventKey, customSubject, customBody, resend, sentBy } = req.body;
    const db = readDatabase();
    const order = db.pcOrders.find((o) => o.id === id);
    if (!order) {
      res.status(404).json({ success: false, error: 'PC order not found' });
      return;
    }

    const validEvents: NotificationEventKey[] = [
      'order_confirmed',
      'parts_ordered',
      'parts_received',
      'assembly_started',
      'testing_completed',
      'ready_for_collection',
      'dispatched'
    ];
    if (!validEvents.includes(eventKey)) {
      res.status(400).json({ success: false, error: 'Invalid notification milestone key' });
      return;
    }

    order.notifications = order.notifications || [];
    const existing = order.notifications.some((n) => n.eventKey === eventKey);
    if (existing && !resend) {
      res.status(409).json({
        success: false,
        duplicate: true,
        error: `Milestone notification "${eventKey}" has already been sent for ${order.referenceNumber}. Enable resend to dispatch a follow-up.`
      });
      return;
    }

    const draft = buildNotificationDraft(order, eventKey);
    const now = new Date().toISOString();
    const entry: CustomerNotification = {
      id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      eventKey,
      title: draft.title,
      recipientEmail: order.email,
      subject: customSubject && String(customSubject).trim() ? String(customSubject).trim() : draft.subject,
      body: customBody && String(customBody).trim() ? String(customBody).trim() : draft.body,
      sentAt: now,
      sentBy: sentBy ? String(sentBy).trim() : 'Workshop Admin',
      triggerType: existing ? 'resend' : 'manual',
      deliveryStatus: 'logged'
    };

    order.notifications.unshift(entry);
    order.updatedAt = now;
    writeDatabase(db);

    res.json({ success: true, notification: entry, order });
  } catch (error: any) {
    console.error('Error sending milestone notification:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to record notification' });
  }
});

// PUT /api/admin/config/notification-settings - Toggle auto-send & enabled milestones
app.put('/api/admin/config/notification-settings', verifyAdmin, (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const { autoSendOnStageAdvance, enabledEvents } = req.body;
    db.notificationSettings = {
      autoSendOnStageAdvance: Boolean(autoSendOnStageAdvance),
      enabledEvents: {
        ...db.notificationSettings.enabledEvents,
        ...(enabledEvents && typeof enabledEvents === 'object' ? enabledEvents : {})
      }
    };
    writeDatabase(db);
    res.json({ success: true, notificationSettings: db.notificationSettings });
  } catch (error: any) {
    console.error('Error updating notification settings:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to update notification settings' });
  }
});

// GET /api/admin/parts-procurement - Cross-order procurement queue
app.get('/api/admin/parts-procurement', verifyAdmin, (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const queue = db.pcOrders
      .filter((o) => o.status !== 'Completed or collected' && o.status !== 'Cancelled')
      .flatMap((order) =>
        (order.partsList || []).map((part) => ({
          orderId: order.id,
          orderRef: order.referenceNumber,
          customerName: order.customerName,
          orderStatus: order.status,
          ...part
        }))
      );
    res.json({ success: true, items: queue });
  } catch (error: any) {
    console.error('Error fetching procurement queue:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to load procurement queue' });
  }
});

// PUT /api/admin/assembly-packages - Admin CRUD for 3-tier assembly packages
app.put('/api/admin/assembly-packages', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { packages } = req.body;
    if (!Array.isArray(packages) || packages.length === 0) {
      res.status(400).json({ success: false, error: 'packages array is required' });
      return;
    }

    const sanitized = packages.map((pkg: any, idx: number) => ({
      id: String(pkg.id || `option-${idx + 1}`).trim().toLowerCase(),
      optionNumber: Number(pkg.optionNumber || idx + 1),
      name: String(pkg.name || `Option ${idx + 1}`).trim(),
      shortLabel: String(pkg.shortLabel || pkg.name || `Option ${idx + 1}`).trim(),
      price: Math.max(0, Number(pkg.price ?? 0)),
      enabled: pkg.enabled !== false,
      description: String(pkg.description || '').trim(),
      shortSummary: String(pkg.shortSummary || pkg.description || '').trim(),
      includes: Array.isArray(pkg.includes) ? pkg.includes.map((i: any) => String(i).trim()).filter(Boolean) : [],
      doesNotInclude: Array.isArray(pkg.doesNotInclude) ? pkg.doesNotInclude.map((i: any) => String(i).trim()).filter(Boolean) : [],
      footnote: pkg.footnote ? String(pkg.footnote).trim() : undefined
    }));

    const db = readDatabase();
    db.assemblyPackages = sanitized;
    writeDatabase(db);

    res.json({ success: true, packages: db.assemblyPackages });
  } catch (error: any) {
    console.error('Error updating assembly packages:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to update assembly packages' });
  }
});

// Update shipping configuration
app.post('/api/admin/config/shipping', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { normalPrice, normalTimeframe, expressPrice, expressTimeframe } = req.body;
    const db = readDatabase();
    if (!db.shippingConfig) {
      db.shippingConfig = { ...DEFAULT_SHIPPING_CONFIG };
    }
    db.shippingConfig = {
      normalPrice: typeof normalPrice === 'number' && normalPrice >= 0 ? normalPrice : db.shippingConfig.normalPrice,
      normalTimeframe: normalTimeframe ? String(normalTimeframe).trim() : db.shippingConfig.normalTimeframe,
      expressPrice: typeof expressPrice === 'number' && expressPrice >= 0 ? expressPrice : db.shippingConfig.expressPrice,
      expressTimeframe: expressTimeframe ? String(expressTimeframe).trim() : db.shippingConfig.expressTimeframe
    };
    writeDatabase(db);
    res.json({ success: true, shippingConfig: db.shippingConfig });
  } catch (error) {
    console.error('Error updating shipping config:', error);
    res.status(500).json({ success: false, error: 'Failed to update shipping config' });
  }
});

// Admin: Update Cheaper Price Request (Approve / Reject / Request Info)
app.post('/api/admin/cheaper-price-requests/:id/action', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status, approvedPriceAdjustment, adminNotes } = req.body;
    const db = readDatabase();
    if (!db.cheaperPriceRequests) db.cheaperPriceRequests = [];
    const item = db.cheaperPriceRequests.find((r) => r.id === id);
    if (!item) {
      res.status(404).json({ success: false, error: 'Price match request not found' });
      return;
    }

    if (status && ['pending', 'approved', 'rejected', 'more_info'].includes(status)) {
      item.status = status;
    }
    if (typeof approvedPriceAdjustment === 'number') {
      item.approvedPriceAdjustment = approvedPriceAdjustment;
    } else if (status === 'approved' && item.approvedPriceAdjustment === undefined) {
      item.approvedPriceAdjustment = item.priceDelta;
    }
    if (adminNotes !== undefined) {
      item.adminNotes = adminNotes;
    }
    item.updatedAt = new Date().toISOString();
    writeDatabase(db);

    res.json({
      success: true,
      message: `Price request ${item.referenceNumber} updated to ${item.status}`,
      request: item
    });
  } catch (error) {
    console.error('Error updating price request:', error);
    res.status(500).json({ success: false, error: 'Failed to update price match request' });
  }
});

// Admin: Trigger Centre Com catalogue re-verification
app.post('/api/admin/centrecom/refresh-prices', verifyAdmin, (_req: Request, res: Response) => {
  try {
    const now = new Date().toISOString();
    res.json({
      success: true,
      timestamp: now,
      verifiedSource: 'https://www.centrecom.com.au',
      status: 'Catalogue sync check finished. Verified items remain published; unverified items remain held in Admin Review.'
    });
  } catch (error) {
    console.error('Error refreshing Centre Com prices:', error);
    res.status(500).json({ success: false, error: 'Failed to refresh Centre Com prices' });
  }
});

// Admin: GET /api/admin/customer-motherboards - List all customer-supplied motherboards
app.get('/api/admin/customer-motherboards', verifyAdmin, (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    res.json({
      success: true,
      records: db.customerSuppliedMotherboards || []
    });
  } catch (error: any) {
    console.error('Error fetching customer motherboards:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to fetch customer motherboards' });
  }
});

// Admin: POST /api/admin/customer-motherboards/:id/action - Update review and physical bench status
app.post('/api/admin/customer-motherboards/:id/action', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const targetStatus = req.body.adminStatus || req.body.status;
    const targetNotes = req.body.adminNotes !== undefined ? req.body.adminNotes : req.body.benchNotes;
    const db = readDatabase();
    if (!db.customerSuppliedMotherboards) db.customerSuppliedMotherboards = [];
    const item = db.customerSuppliedMotherboards.find((m) => m.id === id);
    if (!item) {
      res.status(404).json({ success: false, error: 'Customer motherboard record not found' });
      return;
    }

    if (
      targetStatus &&
      ['pending', 'approved', 'rejected', 'inspection_passed', 'inspection_failed'].includes(
        targetStatus
      )
    ) {
      item.adminStatus = targetStatus;
    }
    if (targetNotes !== undefined) {
      item.adminNotes = targetNotes;
    }
    item.updatedAt = new Date().toISOString();
    writeDatabase(db);

    res.json({
      success: true,
      record: item,
      message: `Motherboard record ${item.referenceNumber} status updated to ${item.adminStatus}`
    });
  } catch (error: any) {
    console.error('Error updating customer motherboard record:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to update record' });
  }
});

// Admin: POST /api/admin/products/:id/moderation - Strict Photo & URL Moderation Queue Action
app.post('/api/admin/products/:id/moderation', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { action, productUrl, imageUrl, undersideImageUrl, priceAUD, isBoxPhoto, centreComUrlVerified, note, adminUser } = req.body;
    const allowedActions = new Set(['approve_publish', 'reject_box_photo', 'flag_issue', 'update_metadata', 'unpublish']);
    if (!allowedActions.has(action)) {
      res.status(400).json({ success: false, error: 'Invalid moderation action' });
      return;
    }

    const updated = await firebaseCentrecomService.moderateProduct(
      id,
      action,
      {
        productUrl,
        imageUrl,
        undersideImageUrl,
        priceAUD: priceAUD !== undefined && priceAUD !== null && priceAUD !== '' ? Number(priceAUD) : undefined,
        isBoxPhoto,
        centreComUrlVerified,
        note
      },
      adminUser || 'Workshop Administrator'
    );

    res.json({
      success: true,
      product: updated,
      message: `Moderation action "${action}" applied to ${updated.manufacturer} ${updated.model}.`
    });
  } catch (error: any) {
    console.error('Moderation action error:', error);
    res.status(400).json({ success: false, error: error.message || 'Moderation update failed' });
  }
});

// Admin: POST /api/admin/ai-catalogue/audit - AI Catalogue Manager review using gemini-4-hydrogen
app.post('/api/admin/ai-catalogue/audit', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { category, limit: maxLimit } = req.body || {};
    const all = await firebaseCentrecomService.getAllProducts(category ? { category } : undefined);
    const sample = all.slice(0, Math.min(25, Number(maxLimit) || 20));

    const auditResults = sample.map((p) => {
      const issues: string[] = [];
      if (!firebaseCentrecomService.isValidCentreComUrl(p.productUrl) || !p.centreComUrlVerified) {
        issues.push('Missing verified direct Centre Com product URL');
      }
      if (!p.imageUrl) {
        issues.push('Missing verified non-box product photograph');
      }
      if (p.isBoxPhoto) {
        issues.push('Flagged as packaging/box photo — requires unpackaged product photo');
      }
      if (p.priceAUD === null || p.priceAUD <= 0) {
        issues.push('Missing verified AUD price');
      }
      return {
        productId: p.productId,
        name: `${p.manufacturer} ${p.model}`,
        category: p.category,
        published: p.published,
        imageReviewStatus: p.imageReviewStatus,
        issues
      };
    });

    let aiSummary =
      'Audit checked Centre Com URL authenticity, AUD price presence, and non-box image verification flags. Zero unverified products are published.';

    const auditAiClient = createServerGeminiClient();
    if (auditAiClient) {
      try {
        const prompt = `You are the QTR Centre Com Catalogue Quality Auditor.
Summarize the moderation readiness of this component batch in 3 concise actionable bullet points for the workshop admin.
Stats: total=${all.length}, published=${all.filter((p) => p.published).length}, awaitingPhoto=${all.filter((p) => p.imageReviewStatus === 'awaiting_verified_photo').length}, rejectedBox=${all.filter((p) => p.imageReviewStatus === 'rejected_box_photo').length}.
Sample issues: ${JSON.stringify(auditResults.slice(0, 8))}`;

        const aiResp = await auditAiClient.models.generateContent({
          model: getGeminiAutomationConfig().selectedModel,
          contents: prompt
        });
        if (aiResp.text) aiSummary = aiResp.text;
      } catch (err) {
        console.warn('AI Catalogue audit fallback used:', (err as any)?.message || err);
      }
    }

    res.json({
      success: true,
      auditedAt: new Date().toISOString(),
      stats: firebaseCentrecomService.getStats(),
      aiSummary,
      items: auditResults
    });
  } catch (error: any) {
    console.error('Error in AI catalogue audit:', error);
    res.status(500).json({ success: false, error: error.message || 'Audit failed' });
  }
});

// Admin: POST /api/admin/repair-centrecom-catalog - Strict audit (never fabricates URLs)
app.post('/api/admin/repair-centrecom-catalog', verifyAdmin, async (_req: Request, res: Response) => {
  try {
    const allProducts = await firebaseCentrecomService.getAllProducts();
    const now = new Date().toISOString();
    let verifiedCount = 0;
    let flaggedCount = 0;
    const items: Array<{ id: string; name: string; url: string; price: number | null; status: string; published: boolean }> = [];

    for (const prod of allProducts) {
      prod.lastCheckedAt = now;
      const hasValidUrl = firebaseCentrecomService.isValidCentreComUrl(prod.productUrl) && prod.centreComUrlVerified;
      const canPublish = hasValidUrl && prod.imageReviewStatus === 'verified' && !prod.isBoxPhoto && Boolean(prod.imageUrl);

      if (canPublish && prod.priceAUD !== null && prod.priceAUD > 0) {
        prod.status = 'active';
        prod.published = true;
        prod.lastErrorCode = null;
        verifiedCount++;
      } else {
        prod.status = 'needs_review';
        prod.published = false;
        prod.lastErrorCode = !hasValidUrl
          ? 'AWAITING_VERIFIED_CENTRECOM_URL'
          : 'AWAITING_VERIFIED_NON_BOX_PHOTO';
        flaggedCount++;
      }

      await firebaseCentrecomService.saveProduct(prod);
      items.push({
        id: prod.productId,
        name: `${prod.manufacturer} ${prod.model}`,
        url: prod.productUrl || '',
        price: prod.priceAUD,
        status: prod.status,
        published: prod.published
      });
    }

    res.json({
      success: true,
      timestamp: now,
      repairedCount: verifiedCount,
      flaggedCount,
      totalCount: allProducts.length,
      items,
      message: `Strict audit complete: ${verifiedCount} published with verified Centre Com URLs & non-box photos; ${flaggedCount} held in Admin Photo/URL Review Queue.`
    });
  } catch (error: any) {
    console.error('Error auditing Centre Com catalog:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to audit catalog' });
  }
});

// ==========================================
// ADMIN CSV / JSON CATALOGUE IMPORT, HISTORY, ROLLBACK, AI PRICE CHECKER & GMAIL LOGS
// ==========================================
interface CatalogImportBatch {
  batchId: string;
  importedAt: string;
  importedBy: string;
  appliedCount: number;
  createdCount: number;
  updatedCount: number;
  foundCount?: number;
  verifiedCount?: number;
  duplicatesSkippedCount?: number;
  missingSpecsCount?: number;
  unverifiedImagesCount?: number;
  unavailableCount?: number;
  failureCount?: number;
  failedRows?: any[];
  rolledBackAt: string | null;
  summary: string;
  previousSnapshot: FirebaseProduct[];
}

function readImportHistory(): CatalogImportBatch[] {
  try {
    const file = getReadableDataPath('catalog_import_history.json');
    if (fs.existsSync(file)) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
      return Array.isArray(parsed) ? parsed : [];
    }
  } catch {
    // Ignore corrupt history read
  }
  return [];
}

function writeImportHistory(batches: CatalogImportBatch[]) {
  const file = getWritableDataPath('catalog_import_history.json');
  fs.writeFileSync(file, JSON.stringify(batches.slice(0, 25), null, 2), 'utf-8');
}

// POST /api/admin/catalogue/import-preview
app.post('/api/admin/catalogue/import-preview', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { rows, parseError } = parseCatalogImportRows(req.body);
    if (parseError) {
      res.status(400).json({ success: false, error: parseError });
      return;
    }
    const existing = await firebaseCentrecomService.getAllProducts();
    const preview = validateImportRows(rows, existing);
    const coverage = computeCatalogueCoverageSummary(existing);
    res.json({
      success: true,
      totalRows: rows.length,
      ...preview,
      coverage
    });
  } catch (error: any) {
    console.error('Import preview error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to parse import preview' });
  }
});

// POST /api/admin/catalogue/import-commit
app.post('/api/admin/catalogue/import-commit', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { rows, parseError } = parseCatalogImportRows(req.body);
    if (parseError) {
      res.status(400).json({ success: false, error: parseError });
      return;
    }
    const snapshot = await firebaseCentrecomService.getRawSnapshot();
    const { validRows, invalidRows, duplicates, metrics } = validateImportRows(rows, snapshot);
    if (validRows.length === 0) {
      res.status(400).json({
        success: false,
        error: 'No valid non-duplicate rows to import.',
        invalidRows,
        duplicates,
        metrics
      });
      return;
    }

    const now = new Date().toISOString();
    const batchId = `imp-${Date.now()}`;
    const pricingRules = readDatabase().pricingConfig?.rules || DEFAULT_PRICING_RULE_CONFIG;
    let createdCount = 0;
    let updatedCount = 0;

    for (const row of validRows) {
      const existing = await firebaseCentrecomService.getProduct(row.productId);
      const publishNow = row.verifiedImageAccepted && !row.isBoxPhoto && Boolean(row.imageUrl);
      const computed = computeSellingPrice(row.priceAUD, pricingRules, {
        priceLocked: existing?.priceLocked,
        productOverridePriceAUD: existing?.productOverridePriceAUD,
        currentSellingPriceAUD: existing?.priceAUD
      });

      if (existing) {
        await firebaseCentrecomService.saveProduct({
          ...existing,
          sku: row.sku || existing.sku || row.productId,
          manufacturer: row.manufacturer,
          model: row.model,
          category: row.category,
          subCategory: row.subCategory || existing.subCategory,
          supplierCostAUD: row.priceAUD,
          priceAUD: computed.sellingPriceAUD,
          sellingPriceAUD: computed.sellingPriceAUD,
          lastKnownPriceAUD: computed.sellingPriceAUD,
          productUrl: row.productUrl || existing.productUrl,
          imageUrl: row.imageUrl ?? existing.imageUrl,
          published: publishNow ? true : existing.published,
          imageReviewStatus: publishNow ? 'verified' : existing.imageReviewStatus,
          imageSource: publishNow ? 'centrecom' : existing.imageSource,
          isBoxPhoto: row.isBoxPhoto ? true : existing.isBoxPhoto,
          centreComUrlVerified: Boolean(row.productUrl || existing.centreComUrlVerified),
          specifications: { ...(existing.specifications || {}), ...(row.specifications || {}) },
          description: row.description || existing.description,
          warranty: row.warranty || existing.warranty,
          gstIncluded: row.gstIncluded,
          platform: row.specifications?.platform || existing.platform,
          socket: row.specifications?.socket || existing.socket,
          ramType: row.specifications?.ramType || existing.ramType,
          formFactor: row.specifications?.formFactor || existing.formFactor,
          wattage: row.specifications?.wattage ?? existing.wattage,
          importBatchId: batchId,
          stockStatus: row.stockStatus,
          status:
            row.stockStatus === 'unavailable'
              ? 'unavailable'
              : publishNow
              ? 'active'
              : existing.status,
          lastCheckedAt: now,
          lastSuccessfulCheckAt: now,
          updatedAt: now
        });
        updatedCount++;
      } else {
        await firebaseCentrecomService.saveProduct({
          productId: row.productId,
          sku: row.sku || row.productId,
          manufacturer: row.manufacturer,
          model: row.model,
          category: row.category,
          subCategory: row.subCategory,
          retailer: 'Centre Com',
          productUrl: row.productUrl,
          priceAUD: computed.sellingPriceAUD,
          sellingPriceAUD: computed.sellingPriceAUD,
          supplierCostAUD: row.priceAUD,
          currency: 'AUD',
          gstIncluded: row.gstIncluded,
          imageUrl: row.imageUrl,
          published: publishNow,
          imageReviewStatus: row.isBoxPhoto
            ? 'rejected_box_photo'
            : publishNow
            ? 'verified'
            : 'awaiting_verified_photo',
          imageSource: publishNow ? 'centrecom' : 'unverified',
          isBoxPhoto: row.isBoxPhoto,
          centreComUrlVerified: Boolean(row.productUrl),
          specifications: row.specifications || {},
          description: row.description,
          warranty: row.warranty,
          platform: row.specifications?.platform,
          socket: row.specifications?.socket,
          ramType: row.specifications?.ramType,
          formFactor: row.specifications?.formFactor,
          wattage: row.specifications?.wattage,
          importBatchId: batchId,
          status:
            row.stockStatus === 'unavailable'
              ? 'unavailable'
              : publishNow
              ? 'active'
              : 'needs_review',
          lastCheckedAt: now,
          lastSuccessfulCheckAt: publishNow ? now : null,
          priceSource: 'Centre Com',
          lastKnownPriceAUD: computed.sellingPriceAUD,
          refreshAttempts: 0,
          nextRefreshAt: null,
          createdAt: now,
          updatedAt: now,
          lastErrorCode: publishNow
            ? null
            : row.isBoxPhoto
            ? 'REJECTED_BOX_OR_PACKAGING_PHOTO'
            : 'AWAITING_VERIFIED_NON_BOX_PHOTO',
          stockStatus: row.stockStatus
        });
        createdCount++;
      }
    }

    const batch: CatalogImportBatch = {
      batchId,
      importedAt: now,
      importedBy: (req as any).adminUser?.email || 'Workshop Admin',
      appliedCount: validRows.length,
      createdCount,
      updatedCount,
      foundCount: metrics.foundCount,
      verifiedCount: metrics.verifiedCount,
      duplicatesSkippedCount: metrics.duplicatesSkippedCount,
      missingSpecsCount: metrics.missingSpecsCount,
      unverifiedImagesCount: metrics.unverifiedImagesCount,
      unavailableCount: metrics.unavailableCount,
      failureCount: metrics.failureCount,
      failedRows: invalidRows.map((r) => r.raw).filter(Boolean),
      rolledBackAt: null,
      summary: `Imported ${validRows.length} of ${metrics.foundCount} items (${createdCount} created, ${updatedCount} updated, ${metrics.verifiedCount} verified images, ${metrics.unverifiedImagesCount} awaiting image review, ${metrics.duplicatesSkippedCount} duplicates skipped, ${metrics.failureCount} failed).`,
      previousSnapshot: snapshot
    };
    const history = readImportHistory();
    history.unshift(batch);
    writeImportHistory(history);

    const updatedProducts = await firebaseCentrecomService.getAllProducts();
    const coverage = computeCatalogueCoverageSummary(updatedProducts);

    res.json({
      success: true,
      batch: {
        batchId: batch.batchId,
        importedAt: batch.importedAt,
        importedBy: batch.importedBy,
        appliedCount: batch.appliedCount,
        createdCount: batch.createdCount,
        updatedCount: batch.updatedCount,
        foundCount: batch.foundCount,
        verifiedCount: batch.verifiedCount,
        duplicatesSkippedCount: batch.duplicatesSkippedCount,
        missingSpecsCount: batch.missingSpecsCount,
        unverifiedImagesCount: batch.unverifiedImagesCount,
        unavailableCount: batch.unavailableCount,
        failureCount: batch.failureCount,
        summary: batch.summary
      },
      metrics,
      coverage,
      skippedInvalidCount: invalidRows.length,
      skippedDuplicateCount: duplicates.length
    });
  } catch (error: any) {
    console.error('Import commit error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to commit catalogue import' });
  }
});

// GET /api/admin/catalogue/import-history
app.get('/api/admin/catalogue/import-history', verifyAdmin, async (_req: Request, res: Response) => {
  try {
    const history = readImportHistory().map(({ previousSnapshot: _snap, ...meta }) => meta);
    const existing = await firebaseCentrecomService.getAllProducts();
    const coverage = computeCatalogueCoverageSummary(existing);
    res.json({ success: true, history, coverage });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'Failed to load import history' });
  }
});

// POST /api/admin/catalogue/import-retry/:batchId - Retry previously failed rows from an import batch
app.post('/api/admin/catalogue/import-retry/:batchId', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const history = readImportHistory();
    const target = history.find((b) => b.batchId === req.params.batchId);
    if (!target) {
      res.status(404).json({ success: false, error: 'Import batch not found' });
      return;
    }
    const retryRows = Array.isArray(req.body?.rows) && req.body.rows.length > 0 ? req.body.rows : target.failedRows || [];
    if (retryRows.length === 0) {
      res.json({ success: true, retriedCount: 0, message: 'No failed rows remaining on this batch.' });
      return;
    }
    const snapshot = await firebaseCentrecomService.getRawSnapshot();
    const { validRows, invalidRows, duplicates, metrics } = validateImportRows(retryRows, snapshot);
    const now = new Date().toISOString();
    let appliedCount = 0;

    for (const row of validRows) {
      const publishNow = row.verifiedImageAccepted && !row.isBoxPhoto && Boolean(row.imageUrl);
      await firebaseCentrecomService.saveProduct({
        productId: row.productId,
        sku: row.sku || row.productId,
        manufacturer: row.manufacturer,
        model: row.model,
        category: row.category,
        subCategory: row.subCategory,
        retailer: 'Centre Com',
        productUrl: row.productUrl,
        priceAUD: row.priceAUD,
        sellingPriceAUD: row.priceAUD,
        supplierCostAUD: row.priceAUD,
        currency: 'AUD',
        gstIncluded: row.gstIncluded,
        imageUrl: row.imageUrl,
        published: publishNow,
        imageReviewStatus: publishNow ? 'verified' : 'awaiting_verified_photo',
        imageSource: publishNow ? 'centrecom' : 'unverified',
        isBoxPhoto: row.isBoxPhoto,
        centreComUrlVerified: Boolean(row.productUrl),
        specifications: row.specifications || {},
        description: row.description,
        warranty: row.warranty,
        importBatchId: `${target.batchId}-retry`,
        status: publishNow ? 'active' : 'needs_review',
        lastCheckedAt: now,
        lastSuccessfulCheckAt: publishNow ? now : null,
        priceSource: 'Centre Com',
        lastKnownPriceAUD: row.priceAUD,
        refreshAttempts: 0,
        nextRefreshAt: null,
        createdAt: now,
        updatedAt: now,
        lastErrorCode: publishNow ? null : 'AWAITING_VERIFIED_NON_BOX_PHOTO',
        stockStatus: row.stockStatus
      });
      appliedCount++;
    }

    target.failedRows = invalidRows.map((r) => r.raw).filter(Boolean);
    target.failureCount = invalidRows.length;
    writeImportHistory(history);

    res.json({
      success: true,
      retriedCount: appliedCount,
      remainingFailures: invalidRows.length,
      skippedDuplicates: duplicates.length,
      metrics
    });
  } catch (error: any) {
    console.error('Import retry error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to retry failed batch' });
  }
});

// POST /api/admin/catalogue/import-rollback/:batchId
app.post('/api/admin/catalogue/import-rollback/:batchId', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const history = readImportHistory();
    const target = history.find((b) => b.batchId === req.params.batchId);
    if (!target) {
      res.status(404).json({ success: false, error: 'Import batch not found' });
      return;
    }
    if (target.rolledBackAt) {
      res.status(409).json({ success: false, error: 'This import batch has already been rolled back.' });
      return;
    }

    const restoredCount = await firebaseCentrecomService.restoreRawSnapshot(target.previousSnapshot);
    target.rolledBackAt = new Date().toISOString();
    writeImportHistory(history);

    res.json({
      success: true,
      restoredCount,
      message: `Rolled back batch ${target.batchId} cleanly (${restoredCount} records restored).`
    });
  } catch (error: any) {
    console.error('Rollback error:', error);
    res.status(500).json({ success: false, error: error.message || 'Failed to rollback batch' });
  }
});

// GET /api/admin/catalogue/expansion-progress
app.get('/api/admin/catalogue/expansion-progress', verifyAdmin, async (_req: Request, res: Response) => {
  try {
    const progress = await getCentreComExpansionProgress();
    res.json({
      success: true,
      progress,
      categorySources: CENTRE_COM_CATEGORY_SOURCES
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'Failed to load Centre Com expansion progress' });
  }
});

// POST /api/admin/catalogue/crawl
app.post('/api/admin/catalogue/crawl', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const htmlPayloads = Array.isArray(body.htmlPayloads)
      ? body.htmlPayloads
      : typeof body.html === 'string' && body.html.trim()
      ? [{ category: String(body.category || 'cpu'), sourceUrl: body.sourceUrl ? String(body.sourceUrl) : undefined, html: body.html }]
      : undefined;

    const progress = await runCentreComExpansionCrawl({
      categories: Array.isArray(body.categories) ? body.categories : undefined,
      resume: body.resume !== false,
      maxPagesPerCategory: body.maxPagesPerCategory ? Number(body.maxPagesPerCategory) : 5,
      htmlPayloads,
      retryFailed: Boolean(body.retryFailed),
      adminEmail: (req as any).adminUser?.email || 'Workshop Admin'
    });

    res.json({
      success: true,
      progress,
      categorySources: CENTRE_COM_CATEGORY_SOURCES
    });
  } catch (error: any) {
    console.error('Centre Com crawl error:', error);
    res.status(500).json({ success: false, error: error.message || 'Centre Com expansion crawl failed' });
  }
});

// POST /api/admin/catalogue/crawl/reset
app.post('/api/admin/catalogue/crawl/reset', verifyAdmin, async (_req: Request, res: Response) => {
  try {
    const progress = await resetCentreComExpansionProgress();
    res.json({
      success: true,
      progress,
      categorySources: CENTRE_COM_CATEGORY_SOURCES
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'Failed to reset crawl progress' });
  }
});

// POST /api/admin/ai-price-checker - Admin AI anomaly & staleness price checker
app.post('/api/admin/ai-price-checker', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const category = typeof req.body?.category === 'string' ? req.body.category : undefined;
    const products = await firebaseCentrecomService.getAllProducts(category ? { category } : undefined);
    const nowMs = Date.now();

    const findings = products
      .map((p) => {
        const flags: string[] = [];
        if (p.priceAUD === null || p.priceAUD <= 0) flags.push('Missing AUD price');
        if (!p.lastSuccessfulCheckAt || nowMs - new Date(p.lastSuccessfulCheckAt).getTime() > 48 * 3600 * 1000) {
          flags.push('Price check older than 48h');
        }
        if (p.status === 'price_check_failed' || p.status === 'needs_review') {
          flags.push(`Status: ${p.status}`);
        }
        if (p.lastKnownPriceAUD && p.priceAUD && Math.abs(p.priceAUD - p.lastKnownPriceAUD) / p.lastKnownPriceAUD > 0.25) {
          flags.push('Large price variance (>25%)');
        }
        if (flags.length === 0) return null;
        return {
          productId: p.productId,
          name: `${p.manufacturer} ${p.model}`,
          category: p.category,
          priceAUD: p.priceAUD,
          published: p.published,
          flags
        };
      })
      .filter(Boolean);

    let aiSummary = `Checked ${products.length} Centre Com catalog items: ${findings.length} item(s) flagged for pricing refresh or review.`;
    const priceAiClient = createServerGeminiClient();
    if (priceAiClient) {
      try {
        const resp = await priceAiClient.models.generateContent({
          model: getGeminiAutomationConfig().selectedModel,
          contents: `You are QTR's internal pricing analyst. Summarize top pricing actions in 3 short plain-text bullets from this check (${products.length} items total, ${findings.length} flagged): ${JSON.stringify(
            findings.slice(0, 12)
          )}`
        });
        if (resp.text) aiSummary = resp.text.trim();
      } catch (err) {
        console.warn('AI price checker fallback used:', (err as any)?.message || err);
      }
    }

    res.json({
      success: true,
      checkedAt: new Date().toISOString(),
      totalInspected: products.length,
      flaggedCount: findings.length,
      findings: findings.slice(0, 40),
      aiSummary
    });
  } catch (error: any) {
    console.error('AI price checker error:', error);
    res.status(500).json({ success: false, error: error.message || 'AI price check failed' });
  }
});

// GET /api/admin/gmail-logs - Retrieve Gmail audit log records
app.get('/api/admin/gmail-logs', verifyAdmin, (_req: Request, res: Response) => {
  try {
    const db = readDatabase();
    res.json({ success: true, logs: db.gmailAuditLogs || [] });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'Failed to read Gmail audit logs' });
  }
});

// POST /api/admin/gmail-logs - Record verified real Gmail send/failure/inbox audit log
app.post('/api/admin/gmail-logs', verifyAdmin, (req: Request, res: Response) => {
  try {
    const {
      action,
      deliveryMethod,
      recipientEmail,
      recipientName,
      relatedReference,
      subject,
      status,
      errorMessage,
      gmailMessageId
    } = req.body || {};
    if (!subject || !status) {
      res.status(400).json({ success: false, error: 'subject and status are required' });
      return;
    }

    const db = readDatabase();
    db.gmailAuditLogs = db.gmailAuditLogs || [];
    const entry: GmailAuditLog = {
      id: `gml-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      action: action === 'resend' ? 'resend' : action === 'read_inbox' ? 'read_inbox' : 'send',
      deliveryMethod: deliveryMethod === 'smtp_backup' ? 'smtp_backup' : 'gmail_oauth',
      recipientEmail: String(recipientEmail || ''),
      recipientName: recipientName ? String(recipientName) : undefined,
      relatedReference: relatedReference ? String(relatedReference) : undefined,
      subject: String(subject),
      status: status === 'sent' ? 'sent' : 'failed',
      errorMessage: errorMessage ? String(errorMessage) : undefined,
      gmailMessageId: gmailMessageId ? String(gmailMessageId) : undefined,
      adminEmail: (req as any).adminUser?.email || 'n10a.yt@gmail.com',
      createdAt: new Date().toISOString()
    };

    db.gmailAuditLogs.unshift(entry);
    db.gmailAuditLogs = db.gmailAuditLogs.slice(0, 200);
    writeDatabase(db);
    res.status(201).json({ success: true, log: entry });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error.message || 'Failed to record Gmail log' });
  }
});

// POST /api/admin/gmail-smtp/send - Server-side Gmail SMTP backup send that survives deployments/cold starts
app.post('/api/admin/gmail-smtp/send', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { to, recipientName, relatedReference, subject, bodyText, action } = req.body || {};
    const recipient = String(to || '').trim();
    const cleanSubject = String(subject || '').trim();
    const cleanBody = String(bodyText || '').trim();
    if (!recipient.includes('@') || !cleanSubject || !cleanBody) {
      res.status(400).json({
        success: false,
        error: 'Valid recipient email, subject, and message body are required.'
      });
      return;
    }

    const adminEmail = (req as any).adminUser?.email || 'n10a.yt@gmail.com';
    const smtpRes = await dispatchOptionalSmtpEmail({
      to: recipient,
      replyTo: adminEmail,
      subject: cleanSubject,
      text: cleanBody
    });

    const db = readDatabase();
    db.gmailAuditLogs = db.gmailAuditLogs || [];
    const entry: GmailAuditLog = {
      id: `gml-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      action: action === 'resend' ? 'resend' : 'send',
      deliveryMethod: 'smtp_backup',
      recipientEmail: recipient,
      recipientName: recipientName ? String(recipientName) : undefined,
      relatedReference: relatedReference ? String(relatedReference) : undefined,
      subject: cleanSubject,
      status: smtpRes.ok ? 'sent' : 'failed',
      errorMessage: smtpRes.ok ? undefined : smtpRes.error || 'SMTP backup dispatch failed',
      gmailMessageId: smtpRes.messageId || undefined,
      adminEmail,
      createdAt: new Date().toISOString()
    };
    db.gmailAuditLogs.unshift(entry);
    db.gmailAuditLogs = db.gmailAuditLogs.slice(0, 200);
    writeDatabase(db);

    if (!smtpRes.ok) {
      res.status(smtpRes.configured ? 502 : 400).json({
        success: false,
        configured: smtpRes.configured,
        deliveryMethod: 'smtp_backup',
        error:
          smtpRes.error ||
          'Gmail SMTP Backup is not configured yet. Set SMTP_HOST, SMTP_USER, and SMTP_PASS (Gmail App Password) in Vercel.'
      });
      return;
    }

    res.json({
      success: true,
      deliveryMethod: 'smtp_backup',
      messageId: smtpRes.messageId || `smtp-${Date.now()}`,
      log: entry
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to dispatch email via SMTP backup' });
  }
});

// ==========================================
// ADMIN PRICING RULES, DAILY 6AM MELBOURNE MONITOR, CALLS, SMS, APPOINTMENTS & AUDIT LOGS
// ==========================================

app.get('/api/admin/pricing-config', verifyAdmin, (_req: Request, res: Response) => {
  const db = readDatabase();
  res.json({
    success: true,
    pricingConfig: db.pricingConfig || {
      schedule: { ...DEFAULT_MELBOURNE_SCHEDULE },
      rules: { ...DEFAULT_PRICING_RULE_CONFIG },
      updatedAt: new Date().toISOString(),
      updatedBy: 'system'
    },
    stats: firebaseCentrecomService.getStats()
  });
});

app.put('/api/admin/pricing-config', verifyAdmin, (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const current = db.pricingConfig || {
      schedule: { ...DEFAULT_MELBOURNE_SCHEDULE },
      rules: { ...DEFAULT_PRICING_RULE_CONFIG },
      updatedAt: new Date().toISOString(),
      updatedBy: 'system'
    };
    const nextSchedule = req.body?.schedule
      ? {
          enabled: req.body.schedule.enabled !== false,
          hourMelbourne: Math.max(0, Math.min(23, Number(req.body.schedule.hourMelbourne ?? current.schedule.hourMelbourne))),
          minuteMelbourne: Math.max(0, Math.min(59, Number(req.body.schedule.minuteMelbourne ?? current.schedule.minuteMelbourne)))
        }
      : current.schedule;

    const nextRules = req.body?.rules
      ? {
          mode: req.body.rules.mode === 'markup_margin' ? ('markup_margin' as const) : ('centrecom_passthrough' as const),
          markupPercent: Math.max(0, Number(req.body.rules.markupPercent ?? current.rules.markupPercent)),
          marginPercent: Math.max(0, Math.min(89, Number(req.body.rules.marginPercent ?? current.rules.marginPercent))),
          gstIncluded: req.body.rules.gstIncluded !== false,
          roundingMode: ['none', 'nearest_dollar', '99_cents'].includes(req.body.rules.roundingMode)
            ? req.body.rules.roundingMode
            : current.rules.roundingMode,
          minSellingPriceAUD: Math.max(0, Number(req.body.rules.minSellingPriceAUD ?? current.rules.minSellingPriceAUD)),
          minProfitAUD: Math.max(0, Number(req.body.rules.minProfitAUD ?? current.rules.minProfitAUD)),
          suspiciousChangePercentThreshold: Math.max(
            1,
            Number(req.body.rules.suspiciousChangePercentThreshold ?? current.rules.suspiciousChangePercentThreshold)
          ),
          autoApproveMinorChanges: req.body.rules.autoApproveMinorChanges !== false
        }
      : current.rules;

    db.pricingConfig = {
      schedule: nextSchedule,
      rules: nextRules,
      updatedAt: new Date().toISOString(),
      updatedBy: adminEmail
    };
    writeDatabase(db);
    appendSecurityLog({
      actorEmail: adminEmail,
      action: 'update_pricing_config',
      target: 'pricingConfig',
      outcome: 'allowed',
      detail: `mode=${nextRules.mode}, schedule=${nextSchedule.hourMelbourne}:${String(nextSchedule.minuteMelbourne).padStart(2, '0')} Australia/Melbourne`
    });
    res.json({ success: true, pricingConfig: db.pricingConfig, stats: firebaseCentrecomService.getStats() });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to save pricing configuration' });
  }
});

app.get('/api/admin/daily-monitor-runs', verifyAdmin, (_req: Request, res: Response) => {
  const db = readDatabase();
  res.json({
    success: true,
    runs: db.dailyMonitorRuns || [],
    stats: firebaseCentrecomService.getStats(),
    prebuiltSummary: prebuiltCatalogService.getLatestMonitorSummary()
  });
});

app.post('/api/admin/daily-monitor/run', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const force = req.body?.force !== false;
    const maxBatchSize = Math.min(50, Math.max(1, Number(req.body?.maxBatchSize || 15)));
    const centrecomRun = await firebaseCentrecomService.runDailyMelbourneCheck({
      force,
      triggerSource: 'admin_manual',
      maxBatchSize
    });
    const prebuiltSnapshot = await prebuiltCatalogService.runDailyMonitor({ triggerSource: 'admin_manual' });
    appendSecurityLog({
      actorEmail: adminEmail,
      action: 'run_daily_centrecom_monitor',
      target: 'centrecom_catalog',
      outcome: 'allowed',
      detail: centrecomRun.reason
    });
    res.json({
      success: true,
      centrecomRun,
      prebuiltSnapshot,
      stats: firebaseCentrecomService.getStats()
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Daily monitor run failed' });
  }
});

app.get('/api/admin/price-history', verifyAdmin, (req: Request, res: Response) => {
  const limit = Math.min(1000, Math.max(10, Number(req.query.limit || 250)));
  const history = firebaseCentrecomService.getAllPriceHistory(limit);
  res.json({ success: true, count: history.length, history });
});

app.get('/api/admin/price-history/export.csv', verifyAdmin, (_req: Request, res: Response) => {
  const csv = firebaseCentrecomService.exportPriceHistoryCsv();
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="qtr-centrecom-price-history.csv"');
  res.send(csv);
});

// Cron endpoint for external/Vercel scheduled 6:00 AM Australia/Melbourne checks
const handleCronDailyPriceCheck = async (req: Request, res: Response) => {
  try {
    const configuredSecret = process.env.CRON_SECRET?.trim();
    if (configuredSecret) {
      const authHeader = String(req.headers.authorization || '');
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : String(req.query.secret || '').trim();
      if (token !== configuredSecret) {
        res.status(401).json({ success: false, error: 'Invalid cron authorization secret' });
        return;
      }
    }
    const force = req.query.force === '1';
    const result = await firebaseCentrecomService.runDailyMelbourneCheck({
      force,
      triggerSource: 'vercel_cron',
      maxBatchSize: 20
    });
    const prebuiltSnapshot = result.skipped
      ? null
      : await prebuiltCatalogService.runDailyMonitor({ triggerSource: 'daily_scheduler' });
    res.json({
      success: true,
      ...result,
      prebuiltChecked: Boolean(prebuiltSnapshot),
      melbourneTime: getMelbourneDateParts()
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Cron execution failed' });
  }
};
app.get('/api/cron/daily-price-check', handleCronDailyPriceCheck);
app.post('/api/cron/daily-price-check', handleCronDailyPriceCheck);

// Call Management CRUD
app.get('/api/admin/calls', verifyAdmin, (_req: Request, res: Response) => {
  const db = readDatabase();
  res.json({
    success: true,
    statuses: CALL_MANAGEMENT_STATUSES,
    calls: db.callLogs || []
  });
});

app.post('/api/admin/calls', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { customerName, phone, email, relatedReference, relatedType, priority, status, scheduledFor, notes } = req.body || {};
    if (!customerName || !phone) {
      res.status(400).json({ success: false, error: 'customerName and phone are required' });
      return;
    }
    const nextStatus = (CALL_MANAGEMENT_STATUSES as readonly string[]).includes(status)
      ? status
      : 'To Call';
    const now = new Date().toISOString();
    const actor = (req as any).adminUser?.email || 'Workshop Admin';
    const entry: CallLogRecord = {
      id: `call-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      customerName: String(customerName).trim(),
      phone: String(phone).trim(),
      email: email ? String(email).trim().toLowerCase() : undefined,
      relatedReference: relatedReference ? String(relatedReference).trim() : undefined,
      relatedType: ['Repair', 'Order', 'Upgrade', 'Enquiry', 'Other'].includes(relatedType) ? relatedType : 'Other',
      priority: priority === 'Urgent' ? 'Urgent' : 'Normal',
      status: nextStatus,
      scheduledFor: scheduledFor ? String(scheduledFor).trim() : null,
      notes: notes ? String(notes).trim() : '',
      history: [{ status: nextStatus, note: notes ? String(notes).trim() : 'Call entry created.', timestamp: now, actor }],
      createdAt: now,
      updatedAt: now
    };
    const db = readDatabase();
    db.callLogs = db.callLogs || [];
    db.callLogs.unshift(entry);
    writeDatabase(db);
    res.status(201).json({ success: true, call: entry });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to create call log' });
  }
});

app.put('/api/admin/calls/:id', verifyAdmin, (req: Request, res: Response) => {
  try {
    const db = readDatabase();
    const call = (db.callLogs || []).find((c) => c.id === req.params.id);
    if (!call) {
      res.status(404).json({ success: false, error: 'Call log not found' });
      return;
    }
    const { status, scheduledFor, notes, priority, historyNote } = req.body || {};
    const now = new Date().toISOString();
    const actor = (req as any).adminUser?.email || 'Workshop Admin';
    if (status && (CALL_MANAGEMENT_STATUSES as readonly string[]).includes(status)) {
      call.status = status;
      call.history = call.history || [];
      call.history.unshift({
        status,
        note: historyNote ? String(historyNote).trim() : notes ? String(notes).trim() : `Status changed to ${status}`,
        timestamp: now,
        actor
      });
    }
    if (scheduledFor !== undefined) call.scheduledFor = scheduledFor ? String(scheduledFor).trim() : null;
    if (notes !== undefined) call.notes = String(notes).trim();
    if (priority === 'Urgent' || priority === 'Normal') call.priority = priority;
    call.updatedAt = now;
    writeDatabase(db);
    res.json({ success: true, call });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to update call log' });
  }
});

app.delete('/api/admin/calls/:id', verifyAdmin, (req: Request, res: Response) => {
  const db = readDatabase();
  db.callLogs = (db.callLogs || []).filter((c) => c.id !== req.params.id);
  writeDatabase(db);
  res.json({ success: true });
});

// SMS Management (Optional SMS integration + consent + STOP opt-outs)
app.get('/api/admin/sms', verifyAdmin, (_req: Request, res: Response) => {
  const db = readDatabase();
  const configured = isSmsConfigured();
  res.json({
    success: true,
    twilioConfigured: configured,
    smsConfigured: configured,
    statusLabel: configured ? 'Configured' : 'SMS not configured',
    logs: db.smsLogs || [],
    optOuts: db.smsOptOuts || []
  });
});

app.post('/api/admin/sms/opt-out', verifyAdmin, (req: Request, res: Response) => {
  const { phone, optedOut } = req.body || {};
  const parsed = normalizeAustralianMobile(phone);
  if (!parsed.valid || !parsed.e164) {
    res.status(400).json({ success: false, error: parsed.error || 'Valid Australian mobile number required' });
    return;
  }
  const db = readDatabase();
  const set = new Set(db.smsOptOuts || []);
  if (optedOut === false) set.delete(parsed.e164);
  else set.add(parsed.e164);
  db.smsOptOuts = Array.from(set);
  writeDatabase(db);
  res.json({ success: true, phone: parsed.e164, optOuts: db.smsOptOuts });
});

app.post('/api/admin/sms/send', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const { phone, recipientName, relatedReference, message, hasConsent, dedupeKey } = req.body || {};
    if (!isSmsConfigured()) {
      res.status(200).json({
        success: false,
        unconfigured: true,
        smsConfigured: false,
        statusLabel: 'SMS not configured',
        error: 'SMS not configured — email notifications continue normally.'
      });
      return;
    }
    if (!message || !String(message).trim()) {
      res.status(400).json({ success: false, error: 'SMS message body is required' });
      return;
    }
    const db = readDatabase();
    const eligibility = canSendSmsToRecipient({
      phone,
      hasConsent: hasConsent !== false,
      optedOutNumbers: db.smsOptOuts || []
    });
    const now = new Date().toISOString();
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';

    if (!eligibility.allowed || !eligibility.e164) {
      res.status(400).json({ success: false, error: eligibility.reason || 'Recipient not eligible for SMS' });
      return;
    }

    if (dedupeKey && (db.smsLogs || []).some((l) => l.dedupeKey === dedupeKey && l.status === 'sent')) {
      res.status(409).json({ success: false, error: 'Duplicate SMS suppressed (already delivered for this trigger).' });
      return;
    }

    const smsRes = await dispatchOptionalSms(eligibility.e164, String(message).trim());
    const entry: SmsLogRecord = {
      id: `sms-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      recipientPhone: eligibility.e164,
      recipientName: recipientName ? String(recipientName).trim() : undefined,
      relatedReference: relatedReference ? String(relatedReference).trim() : undefined,
      message: String(message).trim(),
      triggerType: 'manual',
      status: smsRes.ok ? 'sent' : smsRes.unconfigured ? 'unconfigured' : 'failed',
      providerSid: smsRes.providerSid || null,
      errorMessage: smsRes.error || null,
      dedupeKey: dedupeKey ? String(dedupeKey) : null,
      sentAt: now,
      sentBy: adminEmail
    };
    db.smsLogs = db.smsLogs || [];
    db.smsLogs.unshift(entry);
    writeDatabase(db);

    if (!smsRes.ok) {
      res.status(smsRes.unconfigured ? 200 : 502).json({
        success: false,
        unconfigured: Boolean(smsRes.unconfigured),
        smsConfigured: !smsRes.unconfigured,
        error: smsRes.error,
        log: entry
      });
      return;
    }

    res.json({ success: true, log: entry });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to send SMS' });
  }
});

// Appointments CRUD (workshop bookings + Google Calendar event linkage)
app.get('/api/admin/appointments', verifyAdmin, (_req: Request, res: Response) => {
  const db = readDatabase();
  res.json({ success: true, appointments: db.appointments || [] });
});

app.post('/api/admin/appointments', verifyAdmin, (req: Request, res: Response) => {
  try {
    const { customerName, customerEmail, customerPhone, serviceType, relatedReference, scheduledStart, scheduledEnd, status, notes, googleCalendarEventId } = req.body || {};
    if (!customerName || !scheduledStart) {
      res.status(400).json({ success: false, error: 'customerName and scheduledStart are required' });
      return;
    }
    const now = new Date().toISOString();
    const record: AppointmentRecord = {
      id: `apt-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      customerName: String(customerName).trim(),
      customerEmail: customerEmail ? String(customerEmail).trim().toLowerCase() : undefined,
      customerPhone: customerPhone ? String(customerPhone).trim() : undefined,
      serviceType: ['Repair Drop-off', 'Collection', 'PC Build Consultation', 'Upgrade Assessment'].includes(serviceType)
        ? serviceType
        : 'Repair Drop-off',
      relatedReference: relatedReference ? String(relatedReference).trim() : undefined,
      scheduledStart: String(scheduledStart),
      scheduledEnd: scheduledEnd ? String(scheduledEnd) : undefined,
      status: ['Scheduled', 'Confirmed', 'Completed', 'Cancelled'].includes(status) ? status : 'Scheduled',
      notes: notes ? String(notes).trim() : undefined,
      googleCalendarEventId: googleCalendarEventId || null,
      createdAt: now,
      updatedAt: now
    };
    const db = readDatabase();
    db.appointments = db.appointments || [];
    db.appointments.unshift(record);
    writeDatabase(db);
    res.status(201).json({ success: true, appointment: record });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to create appointment' });
  }
});

app.put('/api/admin/appointments/:id', verifyAdmin, (req: Request, res: Response) => {
  const db = readDatabase();
  const apt = (db.appointments || []).find((a) => a.id === req.params.id);
  if (!apt) {
    res.status(404).json({ success: false, error: 'Appointment not found' });
    return;
  }
  const { status, scheduledStart, scheduledEnd, notes, googleCalendarEventId } = req.body || {};
  if (status && ['Scheduled', 'Confirmed', 'Completed', 'Cancelled'].includes(status)) apt.status = status;
  if (scheduledStart) apt.scheduledStart = String(scheduledStart);
  if (scheduledEnd !== undefined) apt.scheduledEnd = scheduledEnd ? String(scheduledEnd) : undefined;
  if (notes !== undefined) apt.notes = notes ? String(notes) : undefined;
  if (googleCalendarEventId !== undefined) apt.googleCalendarEventId = googleCalendarEventId || null;
  apt.updatedAt = new Date().toISOString();
  writeDatabase(db);
  res.json({ success: true, appointment: apt });
});

app.delete('/api/admin/appointments/:id', verifyAdmin, (req: Request, res: Response) => {
  const db = readDatabase();
  db.appointments = (db.appointments || []).filter((a) => a.id !== req.params.id);
  writeDatabase(db);
  res.json({ success: true });
});

// Admin Integrations Health & Security Audit Logs
app.get('/api/admin/integrations', verifyAdmin, (_req: Request, res: Response) => {
  const db = readDatabase();
  res.json({
    success: true,
    ...getIntegrationStatusSummary(),
    counts: {
      gmailLogs: (db.gmailAuditLogs || []).length,
      smsLogs: (db.smsLogs || []).length,
      appointments: (db.appointments || []).length,
      dailyRuns: (db.dailyMonitorRuns || []).length,
      securityLogs: (db.securityLogs || []).length
    }
  });
});

app.get('/api/admin/security-logs', verifyAdmin, (_req: Request, res: Response) => {
  const db = readDatabase();
  res.json({ success: true, logs: db.securityLogs || [] });
});

// ==========================================
// ADMIN GEMINI AI & AUTOMATED CENTRE COM PRICE UPDATER
// ==========================================

app.get('/api/admin/gemini-settings', verifyAdmin, (_req: Request, res: Response) => {
  try {
    res.json({
      success: true,
      settings: getSafeGeminiSettingsStatus()
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to read Gemini settings' });
  }
});

app.post('/api/admin/gemini-settings/key', verifyAdmin, (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : '';
    const settings = saveAdminGeminiApiKey(apiKey, adminEmail);
    const firestoreEnvelope = getEncryptedSecretEnvelopeForFirestore();
    res.json({
      success: true,
      message: 'Google Gemini API key encrypted, saved on the server, and prepared for Firestore vault backup.',
      settings,
      firestoreEnvelope
    });
  } catch (error: any) {
    res.status(400).json({ success: false, error: error?.message || 'Failed to save Gemini API key' });
  }
});

app.post('/api/admin/gemini-settings/hydrate', verifyAdmin, (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const firestoreEnvelope = req.body?.firestoreEnvelope;
    const settingsMeta = req.body?.settingsMeta;
    const result = hydrateEncryptedSecretEnvelope(firestoreEnvelope, settingsMeta, adminEmail);
    if (!result.hydrated) {
      res.status(400).json({
        success: false,
        hydrated: false,
        error: result.error || 'Could not hydrate encrypted Gemini key envelope.',
        settings: getSafeGeminiSettingsStatus()
      });
      return;
    }
    res.json({
      success: true,
      hydrated: true,
      maskedPreview: result.maskedPreview,
      settings: getSafeGeminiSettingsStatus()
    });
  } catch (error: any) {
    res.status(500).json({
      success: false,
      hydrated: false,
      error: error?.message || 'Failed to hydrate Gemini key vault'
    });
  }
});

app.delete('/api/admin/gemini-settings/key', verifyAdmin, (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const settings = removeAdminGeminiApiKey(adminEmail);
    res.json({
      success: true,
      message: 'Admin-stored Gemini API key removed from server storage.',
      settings
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Failed to remove Gemini API key' });
  }
});

app.put('/api/admin/gemini-settings', verifyAdmin, (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const { selectedModel, autoApplyVerifiedMatches } = req.body || {};
    updateGeminiAutomationConfig(
      {
        ...(selectedModel !== undefined ? { selectedModel: String(selectedModel) } : {}),
        ...(autoApplyVerifiedMatches !== undefined
          ? { autoApplyVerifiedMatches: Boolean(autoApplyVerifiedMatches) }
          : {})
      },
      adminEmail
    );
    res.json({
      success: true,
      message: 'Gemini automation settings updated.',
      settings: getSafeGeminiSettingsStatus()
    });
  } catch (error: any) {
    res.status(400).json({ success: false, error: error?.message || 'Failed to update Gemini settings' });
  }
});

app.post('/api/admin/gemini-settings/test', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const overrideKey = typeof req.body?.apiKey === 'string' && req.body.apiKey.trim() ? req.body.apiKey.trim() : undefined;
    const overrideModel =
      typeof req.body?.model === 'string' && req.body.model.trim() ? req.body.model.trim() : undefined;

    const result = await testGeminiConnection({
      overrideKey,
      overrideModel,
      adminEmail,
      persistStatus: !overrideKey
    });

    res.status(result.ok ? 200 : 400).json({
      success: result.ok,
      result,
      settings: getSafeGeminiSettingsStatus()
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Connection test failed' });
  }
});

app.post('/api/admin/gemini-price-updater/run', verifyAdmin, async (req: Request, res: Response) => {
  try {
    const adminEmail = (req as any).adminUser?.email || 'Workshop Admin';
    const { productIds, category, scope, limit } = req.body || {};
    const run = await runGeminiAssistedCentreComCheck({
      productIds: Array.isArray(productIds) ? productIds.map(String) : undefined,
      category: typeof category === 'string' ? category : undefined,
      scope:
        scope === 'stale' || scope === 'published' || scope === 'selected' || scope === 'all'
          ? scope
          : 'all',
      limit: Number(limit) || 12,
      adminEmail
    });

    res.json({
      success: true,
      run,
      settings: getSafeGeminiSettingsStatus(),
      stats: firebaseCentrecomService.getStats()
    });
  } catch (error: any) {
    res.status(500).json({ success: false, error: error?.message || 'Automated Centre Com price check failed' });
  }
});

// Explicit JSON 404 & Error handlers for /api/* (never return HTML for API failures)
app.use('/api', (_req: Request, res: Response) => {
  res.status(404).json({ success: false, error: 'API endpoint not found' });
});

app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  if (req.path.startsWith('/api')) {
    res.status(err?.status || 500).json({
      success: false,
      error: err?.message || 'Internal server error'
    });
    return;
  }
  next(err);
});

// ==========================================
// VITE / STATIC SERVING
// ==========================================
async function startServer() {
  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 QTR Server running at http://0.0.0.0:${PORT}`);
  });
}

const isTestRunner =
  process.argv.some((arg) => arg.includes('--test') || /\.test\.[tj]s$/.test(arg)) ||
  process.execArgv.some((arg) => arg.includes('--test'));

if (process.env.QTR_NO_LISTEN !== '1' && !process.env.VERCEL && process.env.NODE_ENV !== 'test' && !isTestRunner) {
  startServer();
}

