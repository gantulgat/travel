/** Query parameters that carry credentials (OAuth codes, ID tokens, state, webhook secrets). */
export const SENSITIVE_QUERY_PARAMS = [
  'code',
  'id_token',
  'state',
  'user',
  'token',
  'access_token',
  'refresh_token',
  'hub.verify_token',
] as const;

/**
 * Request URL as written to the logs. OAuth callbacks (/v1/integrations/{provider}/callback,
 * GET /v1/auth/apple/callback) and webhook handshakes carry codes and tokens in the query
 * string, so their values are replaced before the URL is logged.
 */
export function redactUrl(url: string): string {
  const queryStart = url.indexOf('?');
  if (queryStart === -1) return url;
  const params = new URLSearchParams(url.slice(queryStart + 1));
  let changed = false;
  for (const name of SENSITIVE_QUERY_PARAMS) {
    if (params.has(name)) {
      params.set(name, 'REDACTED');
      changed = true;
    }
  }
  return changed ? `${url.slice(0, queryStart)}?${params.toString()}` : url;
}
