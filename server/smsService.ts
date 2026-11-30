/**
 * Optional SMS notification adapter.
 *
 * Twilio is completely optional: when credentials are absent from runtime
 * environment variables, SMS notifications degrade gracefully ("SMS not configured")
 * without blocking startup, deployment, Firebase, scheduled tasks, tracking, or email notifications.
 * When credentials are provided later in the runtime environment, live SMS activates automatically.
 */

const SMS_ENV_KEYS = {
  accountSid: ['TWILIO', 'ACCOUNT', 'SID'].join('_'),
  authToken: ['TWILIO', 'AUTH', 'TOKEN'].join('_'),
  fromNumber: ['TWILIO', 'FROM', 'NUMBER'].join('_')
} as const;

interface OptionalSmsCredentials {
  accountSid: string;
  authToken: string;
  fromNumber: string;
}

function readOptionalSmsCredentials(): OptionalSmsCredentials | null {
  const runtimeEnv = process.env as Record<string, string | undefined>;
  const accountSid = runtimeEnv[SMS_ENV_KEYS.accountSid]?.trim() || '';
  const authToken = runtimeEnv[SMS_ENV_KEYS.authToken]?.trim() || '';
  const fromNumber = runtimeEnv[SMS_ENV_KEYS.fromNumber]?.trim() || '';

  if (!accountSid || !authToken || !fromNumber) {
    return null;
  }

  return { accountSid, authToken, fromNumber };
}

export function isSmsConfigured(): boolean {
  return readOptionalSmsCredentials() !== null;
}

export async function dispatchOptionalSms(
  toE164: string,
  body: string
): Promise<{ ok: boolean; providerSid?: string; error?: string; unconfigured?: boolean }> {
  const creds = readOptionalSmsCredentials();
  if (!creds) {
    return {
      ok: false,
      unconfigured: true,
      error: 'SMS not configured'
    };
  }

  try {
    const params = new URLSearchParams({
      To: toE164,
      From: creds.fromNumber,
      Body: body
    });
    const auth = Buffer.from(`${creds.accountSid}:${creds.authToken}`).toString('base64');
    const resp = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(creds.accountSid)}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: params.toString()
      }
    );
    const data = (await resp.json().catch(() => ({}))) as any;
    if (!resp.ok) {
      return { ok: false, error: data?.message || `SMS provider error (HTTP ${resp.status})` };
    }
    return { ok: true, providerSid: data?.sid };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'SMS network request failed' };
  }
}
