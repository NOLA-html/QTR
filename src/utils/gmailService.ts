import { safeFetchJson } from './safeFetch.ts';

export interface GmailSendRequest {
  accessToken: string;
  to: string;
  subject: string;
  bodyText: string;
  fromEmail?: string;
  replyTo?: string;
}

export interface GmailSendResult {
  success: boolean;
  messageId?: string;
  threadId?: string;
  error?: string;
}

export interface GmailInboxMessage {
  id: string;
  threadId: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  snippet: string;
}

function encodeBase64UrlUtf8(input: string): string {
  const bytes = new TextEncoder().encode(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function buildRfc2822Email(req: GmailSendRequest): string {
  const safeTo = req.to.replace(/[\r\n]+/g, '').trim();
  const safeSubject = req.subject.replace(/[\r\n]+/g, ' ').trim();
  const headers = [
    `To: ${safeTo}`,
    ...(req.fromEmail ? [`From: Qwick Tech Repairs <${req.fromEmail.replace(/[\r\n]+/g, '').trim()}>`] : []),
    ...(req.replyTo ? [`Reply-To: ${req.replyTo.replace(/[\r\n]+/g, '').trim()}`] : []),
    `Subject: =?UTF-8?B?${btoa(unescape(encodeURIComponent(safeSubject)))}?=`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 7bit'
  ];
  return `${headers.join('\r\n')}\r\n\r\n${req.bodyText}`;
}

export async function sendGmailMessage(req: GmailSendRequest): Promise<GmailSendResult> {
  if (!req.accessToken) {
    return {
      success: false,
      error: 'No active Gmail OAuth access token. Authorize Gmail access first.'
    };
  }
  if (!req.to || !req.to.includes('@')) {
    return {
      success: false,
      error: 'A valid recipient email address is required.'
    };
  }

  try {
    const rawMime = buildRfc2822Email(req);
    const encoded = encodeBase64UrlUtf8(rawMime);

    const { ok, status, data, error } = await safeFetchJson<any>(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${req.accessToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ raw: encoded })
      }
    );

    if (!ok) {
      const apiMsg =
        data?.error?.message ||
        error ||
        `Gmail API rejected the message (HTTP ${status}). Check OAuth consent & scopes.`;
      return {
        success: false,
        error: apiMsg
      };
    }

    if (!data?.id) {
      return {
        success: false,
        error: 'Gmail API returned OK without a message ID.'
      };
    }

    return {
      success: true,
      messageId: data.id,
      threadId: data.threadId
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Network error calling Gmail API.'
    };
  }
}

export async function listRecentGmailMessages(
  accessToken: string,
  maxResults = 15,
  query = ''
): Promise<{ success: boolean; messages: GmailInboxMessage[]; error?: string }> {
  if (!accessToken) {
    return {
      success: false,
      messages: [],
      error: 'Gmail OAuth authorization required to read inbox.'
    };
  }

  try {
    const params = new URLSearchParams({
      maxResults: String(maxResults)
    });
    if (query.trim()) {
      params.set('q', query.trim());
    }

    const { ok: listOk, status: listStatus, data: listData, error: listError } = await safeFetchJson<any>(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`
        }
      }
    );
    if (!listOk) {
      return {
        success: false,
        messages: [],
        error: listData?.error?.message || listError || `Gmail list error (${listStatus})`
      };
    }

    const refs: Array<{ id: string; threadId: string }> = listData?.messages || [];
    const detailResults = await Promise.all(
      refs.slice(0, maxResults).map(async (ref) => {
        const { ok: msgOk, data: msgData } = await safeFetchJson<any>(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(ref.id)}?format=metadata&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Subject&metadataHeaders=Date`,
          {
            headers: {
              Authorization: `Bearer ${accessToken}`
            }
          }
        );
        if (!msgOk || !msgData) return null;
        const headers: Array<{ name: string; value: string }> = msgData.payload?.headers || [];
        const getHeader = (name: string) =>
          headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || '';
        return {
          id: msgData.id,
          threadId: msgData.threadId,
          from: getHeader('From'),
          to: getHeader('To'),
          subject: getHeader('Subject') || '(No subject)',
          date: getHeader('Date'),
          snippet: msgData.snippet || ''
        } satisfies GmailInboxMessage;
      })
    );

    return {
      success: true,
      messages: detailResults.filter(Boolean) as GmailInboxMessage[]
    };
  } catch (err: any) {
    return {
      success: false,
      messages: [],
      error: err?.message || 'Failed to read Gmail inbox.'
    };
  }
}
