import nodemailer from 'nodemailer';

export interface SmtpDispatchResult {
  ok: boolean;
  configured: boolean;
  messageId?: string;
  error?: string;
}

export function isSmtpConfigured(): boolean {
  return Boolean(
    process.env.SMTP_HOST?.trim() &&
      process.env.SMTP_USER?.trim() &&
      process.env.SMTP_PASS?.trim()
  );
}

function maskEmailPreview(email: string | null | undefined): string | null {
  const trimmed = String(email || '').trim();
  if (!trimmed) return null;
  const atIdx = trimmed.indexOf('@');
  if (atIdx <= 1) return trimmed;
  return `${trimmed.slice(0, 2)}•••${trimmed.slice(atIdx)}`;
}

export function getSmtpStatusSummary(): {
  configured: boolean;
  host: string | null;
  port: number;
  maskedUser: string | null;
  from: string | null;
} {
  const configured = isSmtpConfigured();
  const host = process.env.SMTP_HOST?.trim() || null;
  const port = Number(process.env.SMTP_PORT || 587);
  const user = process.env.SMTP_USER?.trim() || null;
  const from = (process.env.SMTP_FROM || user || '').trim() || null;
  return {
    configured,
    host,
    port: Number.isFinite(port) ? port : 587,
    maskedUser: maskEmailPreview(user),
    from
  };
}

export async function dispatchOptionalSmtpEmail(params: {
  to: string;
  subject: string;
  text: string;
  replyTo?: string;
}): Promise<SmtpDispatchResult> {
  if (!isSmtpConfigured()) {
    return {
      ok: false,
      configured: false,
      error: 'SMTP is not configured'
    };
  }

  const host = process.env.SMTP_HOST!.trim();
  const port = Number(process.env.SMTP_PORT || 587);
  const secure = port === 465;
  const user = process.env.SMTP_USER!.trim();
  const pass = process.env.SMTP_PASS!.trim();
  const from = (process.env.SMTP_FROM || user).trim();

  try {
    const transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      auth: { user, pass }
    });

    const info = await transporter.sendMail({
      from,
      to: params.to,
      replyTo: params.replyTo,
      subject: params.subject,
      text: params.text
    });

    return {
      ok: true,
      configured: true,
      messageId: info?.messageId || undefined
    };
  } catch (err: any) {
    return {
      ok: false,
      configured: true,
      error: err?.message || 'SMTP dispatch failed'
    };
  }
}
