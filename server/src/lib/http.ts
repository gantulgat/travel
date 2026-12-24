import { ProviderAuthError, ProviderRequestError } from './errors.js';

export type FetchFn = typeof fetch;

export interface ProviderRequest {
  provider: string;
  url: string;
  method?: 'GET' | 'POST' | 'DELETE';
  accessToken?: string;
  /** JSON body (sent as application/json). */
  json?: unknown;
  /** Form body (sent as application/x-www-form-urlencoded). */
  form?: Record<string, string | number | undefined>;
  query?: Record<string, string | number | undefined>;
  timeoutMs?: number;
}

/**
 * Small fetch wrapper used by every provider client: timeouts, consistent error
 * mapping (401/403 -> ProviderAuthError so the connection is flagged for re-auth),
 * and Retry-After propagation for 429s.
 */
export async function providerFetch<T>(fetchFn: FetchFn, req: ProviderRequest): Promise<T> {
  const url = new URL(req.url);
  for (const [key, value] of Object.entries(req.query ?? {})) {
    if (value !== undefined) url.searchParams.set(key, String(value));
  }
  const headers: Record<string, string> = { accept: 'application/json' };
  let body: string | undefined;
  if (req.accessToken) headers.authorization = `Bearer ${req.accessToken}`;
  if (req.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(req.json);
  } else if (req.form) {
    headers['content-type'] = 'application/x-www-form-urlencoded';
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(req.form)) {
      if (value !== undefined) params.set(key, String(value));
    }
    body = params.toString();
  }

  const response = await fetchFn(url, {
    method: req.method ?? (body ? 'POST' : 'GET'),
    headers,
    body,
    signal: AbortSignal.timeout(req.timeoutMs ?? 30_000),
  });

  const text = await response.text();
  if (response.status === 401 || response.status === 403) {
    throw new ProviderAuthError(
      req.provider,
      `${req.provider} rejected credentials (${response.status}): ${truncate(text)}`,
    );
  }
  if (!response.ok) {
    const retryAfter = Number(response.headers.get('retry-after'));
    throw new ProviderRequestError(
      req.provider,
      response.status,
      `${req.provider} request failed (${response.status}): ${truncate(text)}`,
      Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
    );
  }
  if (text.length === 0) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ProviderRequestError(req.provider, response.status, `${req.provider} returned invalid JSON`);
  }
}

function truncate(text: string, max = 300): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
