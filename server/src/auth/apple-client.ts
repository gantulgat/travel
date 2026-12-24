import { importPKCS8, SignJWT } from 'jose';
import type { Config } from '../config.js';
import { providerFetch, type FetchFn } from '../lib/http.js';
import { APPLE_ISSUER } from './id-token-verifier.js';

export const APPLE_TOKEN_URL = 'https://appleid.apple.com/auth/token';
export const APPLE_REVOKE_URL = 'https://appleid.apple.com/auth/revoke';
/** Apple allows up to 6 months; a short-lived secret per request leaves nothing worth stealing. */
const CLIENT_SECRET_TTL_SECONDS = 300;
/** These calls sit on the sign-in / deletion path and are best effort, so fail fast. */
const REQUEST_TIMEOUT_MS = 10_000;

/** Every client ID whose Apple tokens we accept: the iOS bundle IDs plus the Services ID. */
export function appleAudiences(config: Pick<Config, 'APPLE_CLIENT_IDS' | 'APPLE_SERVICES_ID'>): string[] {
  const ids = [...config.APPLE_CLIENT_IDS];
  if (config.APPLE_SERVICES_ID && !ids.includes(config.APPLE_SERVICES_ID)) ids.push(config.APPLE_SERVICES_ID);
  return ids;
}

export interface AppleClientOptions {
  teamId?: string;
  keyId?: string;
  /** PKCS#8 PEM of the Sign in with Apple .p8 key. */
  privateKey?: string;
  /** Services ID; only its (web flow) codes are bound to a redirect URI. */
  servicesId?: string;
  /** Return URL registered for the Services ID. */
  redirectUri: string;
  now?: () => Date;
}

interface AppleTokenResponse {
  access_token?: string;
  refresh_token?: string;
  id_token?: string;
  expires_in?: number;
  token_type?: string;
}

/**
 * Talks to Apple's token and revocation endpoints. Both authenticate with a
 * client secret: a short-lived ES256 JWT signed with the team's Sign in with
 * Apple key, whose subject is the client ID (bundle ID or Services ID).
 */
export class AppleAuthClient {
  private signingKey?: ReturnType<typeof importPKCS8>;
  private readonly now: () => Date;

  constructor(
    private readonly options: AppleClientOptions,
    private readonly fetchFn: FetchFn = fetch,
  ) {
    this.now = options.now ?? (() => new Date());
  }

  isConfigured(): boolean {
    return Boolean(this.options.teamId && this.options.keyId && this.options.privateKey);
  }

  async clientSecret(clientId: string): Promise<string> {
    const { teamId, keyId, privateKey } = this.options;
    if (!teamId || !keyId || !privateKey) throw new Error('Sign in with Apple key is not configured');
    this.signingKey ??= importPKCS8(privateKey, 'ES256');
    const nowSeconds = Math.floor(this.now().getTime() / 1000);
    return new SignJWT({})
      .setProtectedHeader({ alg: 'ES256', kid: keyId })
      .setIssuer(teamId)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + CLIENT_SECRET_TTL_SECONDS)
      .setAudience(APPLE_ISSUER)
      .setSubject(clientId)
      .sign(await this.signingKey);
  }

  /** Redeems the one-time authorization code from the app for a long-lived refresh token. */
  async exchangeCode(code: string, clientId: string): Promise<{ refreshToken: string | null }> {
    const response = await providerFetch<AppleTokenResponse | undefined>(this.fetchFn, {
      provider: 'apple',
      url: APPLE_TOKEN_URL,
      form: {
        client_id: clientId,
        client_secret: await this.clientSecret(clientId),
        code,
        grant_type: 'authorization_code',
        // Native (bundle ID) codes have no redirect URI; web-flow codes must repeat the registered one.
        redirect_uri: clientId === this.options.servicesId ? this.options.redirectUri : undefined,
      },
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    return { refreshToken: response?.refresh_token ?? null };
  }

  /** Revokes a refresh token, which also removes the app from the user's "Sign in with Apple" list. */
  async revoke(refreshToken: string, clientId: string): Promise<void> {
    await providerFetch<unknown>(this.fetchFn, {
      provider: 'apple',
      url: APPLE_REVOKE_URL,
      form: {
        client_id: clientId,
        client_secret: await this.clientSecret(clientId),
        token: refreshToken,
        token_type_hint: 'refresh_token',
      },
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
  }
}
