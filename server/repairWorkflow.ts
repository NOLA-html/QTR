export const CALL_MANAGEMENT_STATUSES = [
  'To Call',
  'Call Scheduled',
  'Attempted',
  'Customer Contacted',
  'Follow-up Required',
  'Completed'
] as const;

export type CallManagementStatus = (typeof CALL_MANAGEMENT_STATUSES)[number];

export interface RepairConfirmationEmailContent {
  subject: string;
  body: string;
  trackingUrl: string;
}

export function buildRepairConfirmationEmail(params: {
  customerName: string;
  referenceNumber: string;
  device?: string;
  issue?: string;
  trackingUrl: string;
}): RepairConfirmationEmailContent {
  const safeName = (params.customerName || 'Customer').trim();
  const safeRef = (params.referenceNumber || '').trim();
  const safeDevice = (params.device || 'Computer / Device').trim();
  const safeIssue = (params.issue || 'Diagnostic assessment').trim();
  const safeLink = (params.trackingUrl || '').trim();

  const subject = 'QTR — Your Repair Request Has Been Received';
  const body = `Hello ${safeName},

Thank you for submitting your repair request with Qwick Tech Repairs (QTR).

Repair Reference: ${safeRef}
Device: ${safeDevice}
Issue: ${safeIssue}
Status: Received

You can track the status of your repair at any time using your reference number:
${safeLink}

We will review your request and update you if further details are needed or once your device has been assessed.

Regards,
Qwick Tech Repairs (QTR)
25 Emma St, Caulfield South VIC 3162
0493 711 832`;

  return {
    subject,
    body,
    trackingUrl: safeLink
  };
}

export function buildRepairStatusUpdateEmail(params: {
  customerName: string;
  referenceNumber: string;
  newStatus: string;
  trackingUrl: string;
  publicUpdateMessage?: string;
}): { subject: string; body: string } {
  const safeName = (params.customerName || 'Customer').trim();
  const safeRef = (params.referenceNumber || '').trim();
  const safeStatus = (params.newStatus || '').trim();
  const noteBlock = params.publicUpdateMessage?.trim()
    ? `\nWorkshop update:\n${params.publicUpdateMessage.trim()}\n`
    : '';

  return {
    subject: `QTR Repair Update (${safeRef}): ${safeStatus}`,
    body: `Hi ${safeName},

The status of your repair request (${safeRef}) has been updated to: ${safeStatus}.
${noteBlock}
You can track live progress anytime at:
${params.trackingUrl}

Regards,
Qwick Tech Repairs (QTR)
25 Emma St, Caulfield South VIC 3162
0493 711 832`
  };
}

/**
 * Normalizes Australian mobile numbers to E.164 (+614XXXXXXXX) and rejects invalid/non-AU mobile numbers.
 */
export function normalizeAustralianMobile(rawPhone?: string | null): {
  valid: boolean;
  e164?: string;
  error?: string;
} {
  if (!rawPhone || typeof rawPhone !== 'string') {
    return { valid: false, error: 'Phone number is missing.' };
  }
  const cleaned = rawPhone.replace(/[\s\-().]+/g, '').trim();
  if (/^04\d{8}$/.test(cleaned)) {
    return { valid: true, e164: `+61${cleaned.slice(1)}` };
  }
  if (/^\+614\d{8}$/.test(cleaned)) {
    return { valid: true, e164: cleaned };
  }
  if (/^614\d{8}$/.test(cleaned)) {
    return { valid: true, e164: `+${cleaned}` };
  }
  if (/^\+[1-9]\d{7,14}$/.test(cleaned)) {
    return { valid: true, e164: cleaned };
  }
  return {
    valid: false,
    error: 'Enter a valid Australian mobile number (e.g. 04XX XXX XXX or +614XXXXXXXX).'
  };
}

export function canSendSmsToRecipient(params: {
  phone?: string | null;
  hasConsent: boolean;
  optedOutNumbers: string[];
}): { allowed: boolean; e164?: string; reason?: string } {
  if (!params.hasConsent) {
    return { allowed: false, reason: 'Customer SMS consent has not been granted.' };
  }
  const parsed = normalizeAustralianMobile(params.phone);
  if (!parsed.valid || !parsed.e164) {
    return { allowed: false, reason: parsed.error || 'Invalid mobile number.' };
  }
  const normalizedOptOuts = new Set(
    (params.optedOutNumbers || []).map((n) => normalizeAustralianMobile(n).e164 || n.trim())
  );
  if (normalizedOptOuts.has(parsed.e164)) {
    return { allowed: false, reason: `Recipient ${parsed.e164} has opted out of SMS updates (STOP).` };
  }
  return { allowed: true, e164: parsed.e164 };
}
