import { randomUUID } from 'node:crypto';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { sql } from 'kysely';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig, type Config } from '../src/config.js';
import { createDatabase, type DB } from '../src/db/database.js';
import { migrateToLatest } from '../src/db/migrator.js';
import { appleAudiences } from '../src/auth/apple-client.js';
import { APPLE_ISSUER, OidcIdTokenVerifier } from '../src/auth/id-token-verifier.js';
import { InMemoryJobQueue } from '../src/jobs/job-queue.js';
import { sha256 } from '../src/lib/crypto.js';
import type { FetchFn } from '../src/lib/http.js';

export const GOOGLE_CLIENT_ID = 'test-google-client.apps.googleusercontent.com';
export const MICROSOFT_CLIENT_ID = '00000000-1111-2222-3333-444444444444';
export const MICROSOFT_TENANT = '9188040d-6c67-4c5b-b112-36a304b66dad';
export const APPLE_BUNDLE_ID = 'com.example.wholehealth';
export const APPLE_SERVICES_ID = 'com.example.wholehealth.signin';

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/wholehealth_test',
    JWT_SECRET: 'test-secret-test-secret-test-secret-123',
    TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    PUBLIC_BASE_URL: 'https://api.example.test',
    GOOGLE_CLIENT_IDS: GOOGLE_CLIENT_ID,
    MICROSOFT_CLIENT_ID,
    STRAVA_CLIENT_ID: 'strava-id',
    STRAVA_CLIENT_SECRET: 'strava-secret',
    STRAVA_WEBHOOK_VERIFY_TOKEN: 'verify-me',
    WITHINGS_CLIENT_ID: 'withings-id',
    WITHINGS_CLIENT_SECRET: 'withings-secret',
    GOOGLE_HEALTH_CLIENT_ID: 'gh-id',
    GOOGLE_HEALTH_CLIENT_SECRET: 'gh-secret',
    RATE_LIMIT_PER_MINUTE: '10000',
    AUTH_RATE_LIMIT_PER_MINUTE: '10000',
    ...overrides,
  });
}

type PrivateKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

/** Signs OIDC ID tokens with a throwaway RSA key that the verifier trusts. */
export class FakeIdentityProvider {
  private constructor(
    private readonly privateKey: PrivateKey,
    readonly jwks: { keys: JWK[] },
  ) {}

  static async create(): Promise<FakeIdentityProvider> {
    const { privateKey, publicKey } = await generateKeyPair('RS256');
    const jwk = { ...(await exportJWK(publicKey)), kid: 'test-key', alg: 'RS256', use: 'sig' };
    return new FakeIdentityProvider(privateKey, { keys: [jwk] });
  }

  /** The JWKS as a jose key resolver (stands in for every provider's published keys). */
  get keySet() {
    return createLocalJWKSet(this.jwks);
  }

  verifier(options: { allowedTenants?: string[]; appleClientIds?: string[] } = {}) {
    const keySet = this.keySet;
    return new OidcIdTokenVerifier({
      googleClientIds: [GOOGLE_CLIENT_ID],
      microsoftClientId: MICROSOFT_CLIENT_ID,
      microsoftAllowedTenants: options.allowedTenants ?? [],
      appleClientIds: options.appleClientIds ?? [],
      googleJwks: keySet,
      microsoftJwks: keySet,
      appleJwks: keySet,
    });
  }

  async googleToken(sub: string, claims: Record<string, unknown> = {}): Promise<string> {
    return this.sign(
      { email: `${sub}@gmail.com`, email_verified: true, name: `User ${sub}`, ...claims },
      {
        sub,
        iss: 'https://accounts.google.com',
        aud: GOOGLE_CLIENT_ID,
      },
    );
  }

  async microsoftToken(
    oid: string,
    claims: Record<string, unknown> = {},
    tenant = MICROSOFT_TENANT,
  ): Promise<string> {
    return this.sign(
      { oid, tid: tenant, preferred_username: `${oid}@outlook.com`, name: `MS ${oid}`, ...claims },
      {
        sub: `pairwise-${oid}`,
        iss: `https://login.microsoftonline.com/${tenant}/v2.0`,
        aud: MICROSOFT_CLIENT_ID,
      },
    );
  }

  /**
   * Sign in with Apple ID token. The `nonce` claim is SHA-256(rawNonce), as the app
   * asks Apple for; pass rawNonce null for a token without one. `expiresAt` is in
   * epoch seconds (default: 10 minutes from now).
   */
  async appleToken(
    sub: string,
    options: {
      rawNonce?: string | null;
      aud?: string;
      iss?: string;
      expiresAt?: number;
      claims?: Record<string, unknown>;
    } = {},
  ): Promise<string> {
    const rawNonce = options.rawNonce === undefined ? 'test-raw-nonce' : options.rawNonce;
    return this.sign(
      {
        email: `${sub.replace(/\W/g, '')}@privaterelay.appleid.com`,
        email_verified: 'true',
        is_private_email: 'true',
        ...(rawNonce === null ? {} : { nonce: sha256(rawNonce), nonce_supported: true }),
        ...options.claims,
      },
      {
        sub,
        iss: options.iss ?? APPLE_ISSUER,
        aud: options.aud ?? APPLE_BUNDLE_ID,
        expiresAt: options.expiresAt,
      },
    );
  }

  /**
   * Apple server-to-server notification JWT. Apple encodes `events` as a JSON string;
   * a string argument is used verbatim.
   */
  async appleNotification(
    events: Record<string, unknown> | string,
    options: { aud?: string; eventsAsObject?: boolean } = {},
  ): Promise<string> {
    const claim = typeof events === 'string' || options.eventsAsObject ? events : JSON.stringify(events);
    return new SignJWT({ events: claim })
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setIssuer(APPLE_ISSUER)
      .setAudience(options.aud ?? APPLE_BUNDLE_ID)
      .setIssuedAt()
      .setJti(randomUUID())
      .sign(this.privateKey);
  }

  /** The standard claims are set last, so `claims` cannot override them; use `std` instead. */
  private async sign(
    claims: Record<string, unknown>,
    std: { sub: string; iss: string; aud: string; expiresAt?: number },
  ): Promise<string> {
    // Ten minute lifetime; an explicit expiry moves the issue time back with it.
    const expiresAt = std.expiresAt ?? Math.floor(Date.now() / 1000) + 600;
    return new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256', kid: 'test-key' })
      .setSubject(std.sub)
      .setIssuer(std.iss)
      .setAudience(std.aud)
      .setIssuedAt(expiresAt - 600)
      .setExpirationTime(expiresAt)
      .sign(this.privateKey);
  }
}

export async function resetDatabase(db: DB): Promise<void> {
  await sql`DROP SCHEMA IF EXISTS public CASCADE`.execute(db);
  await sql`CREATE SCHEMA public`.execute(db);
  await migrateToLatest(db, { enableTimescale: false, logger: { info: () => {}, warn: () => {} } });
}

export async function truncateAll(db: DB): Promise<void> {
  await sql`TRUNCATE users, audit_events RESTART IDENTITY CASCADE`.execute(db);
}

/** Route table for faking outbound provider HTTP calls. */
export type FakeRoute = (url: URL, init: RequestInit) => Response | undefined | Promise<Response | undefined>;

export function fakeFetch(routes: FakeRoute[], calls: { url: URL; init: RequestInit }[] = []): FetchFn {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    calls.push({ url, init });
    for (const route of routes) {
      const response = await route(url, init);
      if (response) return response;
    }
    return new Response(JSON.stringify({ message: `no fake for ${url}` }), { status: 404 });
  }) as FetchFn;
}

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export interface TestContext {
  app: FastifyInstance;
  db: DB;
  jobs: InMemoryJobQueue;
  idp: FakeIdentityProvider;
  config: Config;
}

export async function createTestContext(
  options: { fetch?: FetchFn; now?: () => Date; config?: Record<string, string> } = {},
): Promise<TestContext> {
  const config = testConfig(options.config);
  const db = createDatabase(config);
  await resetDatabase(db);
  const idp = await FakeIdentityProvider.create();
  const jobs = new InMemoryJobQueue();
  const app = await buildApp({
    config,
    db,
    jobs,
    idTokenVerifier: idp.verifier({ appleClientIds: appleAudiences(config) }),
    appleJwks: idp.keySet,
    fetch: options.fetch,
    now: options.now,
  });
  await app.ready();
  return { app, db, jobs, idp, config };
}

export async function signIn(ctx: TestContext, sub = 'alice') {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/v1/auth/sign-in',
    payload: { provider: 'google', idToken: await ctx.idp.googleToken(sub) },
  });
  if (response.statusCode !== 200) throw new Error(`sign-in failed: ${response.body}`);
  const body = response.json() as { accessToken: string; refreshToken: string; user: { id: string } };
  return { ...body, headers: { authorization: `Bearer ${body.accessToken}` } };
}
