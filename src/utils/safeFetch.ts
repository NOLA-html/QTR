export interface SafeFetchResult<T = any> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

export async function safeParseJson<T = any>(res: Response): Promise<SafeFetchResult<T>> {
  try {
    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();

    let parsed: any = null;
    if (text) {
      const trimmed = text.trim();
      const looksLikeJson =
        contentType.includes('application/json') || trimmed.startsWith('{') || trimmed.startsWith('[');
      if (looksLikeJson) {
        try {
          parsed = JSON.parse(text);
        } catch {
          return {
            ok: false,
            status: res.status,
            data: null,
            error: `Received malformed JSON from server (HTTP ${res.status}).`
          };
        }
      } else {
        const snippet = trimmed.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 90);
        return {
          ok: false,
          status: res.status,
          data: null,
          error: snippet
            ? `Server returned non-JSON response (HTTP ${res.status}): ${snippet}`
            : `Unexpected non-JSON server response (HTTP ${res.status}).`
        };
      }
    }

    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        data: parsed,
        error: parsed?.error || parsed?.message || `Request failed with status ${res.status}`
      };
    }

    return {
      ok: true,
      status: res.status,
      data: parsed as T,
      error: null
    };
  } catch (err: any) {
    return {
      ok: false,
      status: res.status || 0,
      data: null,
      error: err?.message || 'Failed to read server response'
    };
  }
}

export async function safeFetchJson<T = any>(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<SafeFetchResult<T>> {
  try {
    const res = await fetch(input, init);
    return await safeParseJson<T>(res);
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      data: null,
      error: err?.message || 'Network request failed'
    };
  }
}
