import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { exportPKCS8, generateKeyPair, jwtVerify } from 'jose';
import { buildApp } from '../src/app.js';
import { appleAudiences } from '../src/auth/apple-client.js';
import { TokenCipher } from '../src/lib/crypto.js';
import {
  APPLE_BUNDLE_ID,
  APPLE_SERVICES_ID,
  FakeIdentityProvider,
  createTestContext,
  fakeFetch,
  json,
  signIn,
  testConfig,
  truncateAll,
  type TestContext,
} from './helpers.js';

const TEAM_ID = 'TEAM123456';
const KEY_ID = 'KEY1234567';
const NONCE = 'raw-nonce-Zq3xX0c1Hkq2Y9Vw7a5bQ';
const SUB = '001234.0123456789abcdef0123456789abcdef.0042';
const CALLBACK_URL = 'https://api.example.test/v1/auth/apple/callback';

type PublicKey = Awaited<ReturnType<typeof generateKeyPair>>['publicKey'];

let ctx: TestContext;
let clientSecretKey: PublicKey;
let appleConfig: Record<string, string>;
/** Requests that reached Apple's (fake) token and revocation endpoints. */
const tokenRequests: URLSearchParams[] = [];
const revokeRequests: { form: URLSearchParams; usersAtRevoke: number }[] = [];
/** Requests that reached Strava's (fake) deauthorize endpoint. */
const stravaDeauthorizations: { accessToken: string | null; usersAtRequest: number }[] = [];
let tokenResponse: () => Response | Promise<Response>;
let revokeResponse: () => Response;
let stravaDeauthorizeResponse: () => Response;

async function countUsers(): Promise<number> {
  const row = await ctx.db
    .selectFrom('users')
    .select((eb) => eb.fn.countAll().as('n'))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

async function countConnections(): Promise<number> {
  const row = await ctx.db
    .selectFrom('integration_connections')
    .select((eb) => eb.fn.countAll().as('n'))
    .executeTakeFirstOrThrow();
  return Number(row.n);
}

const appleFetch = fakeFetch([
  async (url, init) => {
    const form = new URLSearchParams(String(init.body ?? ''));
    if (url.href === 'https://appleid.apple.com/auth/token') {
      tokenRequests.push(form);
      return tokenResponse();
    }
    if (url.href === 'https://appleid.apple.com/auth/revoke') {
      revokeRequests.push({ form, usersAtRevoke: await countUsers() });
      return revokeResponse();
    }
    // Strava, to check that account erasure also disconnects integrations.
    if (url.href === 'https://www.strava.com/oauth/token') {
      return json({
        access_token: 'strava-at',
        refresh_token: 'strava-rt',
        expires_at: 4_000_000_000,
        athlete: { id: 4242 },
      });
    }
    if (url.href === 'https://www.strava.com/oauth/deauthorize') {
      stravaDeauthorizations.push({
        accessToken: form.get('access_token'),
        usersAtRequest: await countUsers(),
      });
      return stravaDeauthorizeResponse();
    }
    return undefined;
  },
]);

beforeAll(async () => {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  clientSecretKey = publicKey;
  appleConfig = {
    APPLE_CLIENT_IDS: APPLE_BUNDLE_ID,
    APPLE_SERVICES_ID,
    APPLE_TEAM_ID: TEAM_ID,
    APPLE_KEY_ID: KEY_ID,
    // Single-line form with literal "\n", as it would be pasted into .env.
    APPLE_PRIVATE_KEY: (await exportPKCS8(privateKey)).trim().replace(/\n/g, '\\n'),
  };
  ctx = await createTestContext({ fetch: appleFetch, config: appleConfig });
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  tokenRequests.length = 0;
  revokeRequests.length = 0;
  stravaDeauthorizations.length = 0;
  stravaDeauthorizeResponse = () => json({});
  tokenResponse = () =>
    json({
      access_token: 'apple-access',
      refresh_token: 'apple-refresh-1',
      id_token: 'unused',
      token_type: 'Bearer',
      expires_in: 3600,
    });
  revokeResponse = () => new Response(null, { status: 200 });
});

async function appleSignIn(
  body: Record<string, unknown> = {},
  token: Parameters<FakeIdentityProvider['appleToken']>[1] = {},
  sub = SUB,
) {
  return ctx.app.inject({
    method: 'POST',
    url: '/v1/auth/sign-in',
    payload: {
      provider: 'apple',
      idToken: await ctx.idp.appleToken(sub, { rawNonce: NONCE, ...token }),
      nonce: NONCE,
      ...body,
    },
  });
}

async function appleSession(body: Record<string, unknown> = {}, sub = SUB) {
  const response = await appleSignIn(body, {}, sub);
  expect(response.statusCode).toBe(200);
  const result = response.json() as { accessToken: string; refreshToken: string; user: { id: string } };
  return { ...result, headers: { authorization: `Bearer ${result.accessToken}` } };
}

async function linkApple(headers: Record<string, string>, body: Record<string, unknown> = {}) {
  return ctx.app.inject({
    method: 'POST',
    url: '/v1/auth/link',
    headers,
    payload: {
      provider: 'apple',
      idToken: await ctx.idp.appleToken(SUB, { rawNonce: NONCE }),
      nonce: NONCE,
      ...body,
    },
  });
}

async function appleIdentity(sub = SUB) {
  return ctx.db
    .selectFrom('user_identities')
    .selectAll()
    .where('provider', '=', 'apple')
    .where('subject', '=', sub)
    .executeTakeFirst();
}

/** Connects Strava through the OAuth endpoints, as integrations.test.ts does. */
async function connectStrava(headers: Record<string, string>) {
  const authorize = await ctx.app.inject({
    method: 'POST',
    url: '/v1/integrations/strava/authorize',
    headers,
    payload: { appRedirectUri: 'wholehealth://integrations/callback' },
  });
  expect(authorize.statusCode).toBe(200);
  const state = new URL(authorize.json().authorizeUrl).searchParams.get('state')!;
  const callback = await ctx.app.inject({
    method: 'GET',
    url: `/v1/integrations/strava/callback?code=strava-code&state=${state}`,
  });
  expect(callback.headers.location).toContain('status=success');
}

async function auditActions() {
  const rows = await ctx.db
    .selectFrom('audit_events')
    .select(['action', 'user_id', 'details'])
    .orderBy('id')
    .execute();
  return rows;
}

/** Checks the ES256 client secret Apple would receive. */
async function expectClientSecret(form: URLSearchParams, clientId: string) {
  const { payload, protectedHeader } = await jwtVerify(form.get('client_secret')!, clientSecretKey, {
    algorithms: ['ES256'],
    issuer: TEAM_ID,
    audience: 'https://appleid.apple.com',
    subject: clientId,
  });
  expect(protectedHeader).toMatchObject({ alg: 'ES256', kid: KEY_ID });
  expect(payload.exp! - payload.iat!).toBe(300);
  expect(Math.abs(payload.iat! - Date.now() / 1000)).toBeLessThan(30);
}

async function refreshStatus(refreshToken: string): Promise<number> {
  const response = await ctx.app.inject({
    method: 'POST',
    url: '/v1/auth/refresh',
    payload: { refreshToken },
  });
  return response.statusCode;
}

/** A second app on the same database with a different configuration. */
async function withApp(overrides: Record<string, string>, run: (app: TestContext['app']) => Promise<void>) {
  const config = testConfig(overrides);
  const app = await buildApp({
    config,
    db: ctx.db,
    idTokenVerifier: ctx.idp.verifier({ appleClientIds: appleAudiences(config) }),
    appleJwks: ctx.idp.keySet,
    fetch: appleFetch,
  });
  await app.ready();
  try {
    await run(app);
  } finally {
    await app.close();
  }
}

describe('Sign in with Apple', () => {
  it('signs in with a nonce-bound ID token and keeps the private relay email', async () => {
    const response = await appleSignIn();
    expect(response.statusCode).toBe(200);
    const relay = '0012340123456789abcdef0123456789abcdef0042@privaterelay.appleid.com';
    expect(response.json()).toMatchObject({ isNewUser: true, user: { email: relay, displayName: null } });

    const identity = await appleIdentity();
    expect(identity).toMatchObject({ subject: SUB, email: relay, provider_refresh_token_enc: null });
    const again = await appleSignIn();
    expect(again.json()).toMatchObject({ isNewUser: false, user: { id: response.json().user.id } });
    expect((await auditActions()).map((a) => [a.action, a.details])).toEqual([
      ['auth.sign_up', { provider: 'apple' }],
      ['auth.sign_in', { provider: 'apple' }],
    ]);
  });

  it('requires the raw nonce', async () => {
    const response = await appleSignIn({ nonce: undefined });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('bad_request');
    const tooLong = await appleSignIn({ nonce: 'x'.repeat(257) });
    expect(tooLong.statusCode).toBe(400);
  });

  it('rejects a token whose nonce does not match', async () => {
    const wrong = await appleSignIn({}, { rawNonce: 'a-different-nonce' });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.json().error.code).toBe('unauthorized');
    // The raw nonce itself (unhashed) in the token must not pass either.
    const unhashed = await appleSignIn({}, { rawNonce: null, claims: { nonce: NONCE } });
    expect(unhashed.statusCode).toBe(401);
    const missing = await appleSignIn({}, { rawNonce: null });
    expect(missing.statusCode).toBe(401);
    expect(await countUsers()).toBe(0);
  });

  it('rejects a token issued to another client ID or signed by an unknown key', async () => {
    const otherApp = await appleSignIn({}, { aud: 'com.attacker.app' });
    expect(otherApp.statusCode).toBe(401);
    const stranger = await FakeIdentityProvider.create();
    const forged = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-in',
      payload: {
        provider: 'apple',
        idToken: await stranger.appleToken(SUB, { rawNonce: NONCE }),
        nonce: NONCE,
      },
    });
    expect(forged.statusCode).toBe(401);
  });

  it('rejects a token from another issuer or expired beyond the clock tolerance', async () => {
    const otherIssuer = await appleSignIn({}, { iss: 'https://evil.example' });
    expect(otherIssuer.statusCode).toBe(401);
    expect(otherIssuer.json().error.code).toBe('unauthorized');
    const now = Math.floor(Date.now() / 1000);
    const expired = await appleSignIn({}, { expiresAt: now - 120 });
    expect(expired.statusCode).toBe(401);
    expect(await countUsers()).toBe(0);

    // Within the 60 second tolerance for clock skew between Apple, the phone and us.
    const justExpired = await appleSignIn({}, { expiresAt: now - 30 });
    expect(justExpired.statusCode).toBe(200);
    expect(await countUsers()).toBe(1);
  });

  it('uses fullName for the display name on first sign-in only', async () => {
    const first = await appleSignIn({ fullName: { givenName: ' Ada ', familyName: 'Lovelace' } });
    expect(first.json().user.displayName).toBe('Ada Lovelace');
    const later = await appleSignIn({ fullName: { givenName: 'Someone', familyName: 'Else' } });
    expect(later.json().user.displayName).toBe('Ada Lovelace');

    const blank = await appleSignIn({ fullName: { givenName: '  ', familyName: null } }, {}, 'other.sub');
    expect(blank.json().user.displayName).toBeNull();
    // An existing account without a name picks it up when Apple sends one.
    const filled = await appleSignIn({ fullName: { givenName: 'Grace', familyName: null } }, {}, 'other.sub');
    expect(filled.json().user.displayName).toBe('Grace');
  });

  it('ignores the Apple-only fields for Google', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-in',
      payload: {
        provider: 'google',
        idToken: await ctx.idp.googleToken('g-apple-fields'),
        authorizationCode: 'code-for-google',
        fullName: { givenName: 'Not', familyName: 'Used' },
      },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().user.displayName).toBe('User g-apple-fields');
    expect(tokenRequests).toHaveLength(0);
  });

  it('redeems the authorization code and stores the refresh token encrypted', async () => {
    const response = await appleSignIn({ authorizationCode: 'native-code' });
    expect(response.statusCode).toBe(200);

    expect(tokenRequests).toHaveLength(1);
    const form = tokenRequests[0]!;
    expect(Object.fromEntries([...form].filter(([key]) => key !== 'client_secret'))).toEqual({
      client_id: APPLE_BUNDLE_ID,
      code: 'native-code',
      grant_type: 'authorization_code',
    });
    await expectClientSecret(form, APPLE_BUNDLE_ID);

    const identity = await appleIdentity();
    expect(identity?.provider_client_id).toBe(APPLE_BUNDLE_ID);
    expect(identity?.provider_refresh_token_enc).toMatch(/^v1\./);
    expect(identity?.provider_refresh_token_enc).not.toContain('apple-refresh-1');
    const cipher = new TokenCipher(ctx.config.TOKEN_ENCRYPTION_KEY);
    expect(cipher.decrypt(identity!.provider_refresh_token_enc!)).toBe('apple-refresh-1');
  });

  it('accepts the Services ID audience and exchanges its codes with the redirect URI', async () => {
    const response = await appleSignIn({ authorizationCode: 'web-code' }, { aud: APPLE_SERVICES_ID });
    expect(response.statusCode).toBe(200);
    const form = tokenRequests[0]!;
    expect(form.get('client_id')).toBe(APPLE_SERVICES_ID);
    expect(form.get('redirect_uri')).toBe(CALLBACK_URL);
    await expectClientSecret(form, APPLE_SERVICES_ID);
    expect((await appleIdentity())?.provider_client_id).toBe(APPLE_SERVICES_ID);
  });

  it('still signs in when the code exchange fails', async () => {
    tokenResponse = () => json({ error: 'invalid_grant' }, 400);
    const rejected = await appleSignIn({ authorizationCode: 'expired-code' });
    expect(rejected.statusCode).toBe(200);
    expect((await appleIdentity())?.provider_refresh_token_enc).toBeNull();

    tokenResponse = () => {
      throw new TypeError('fetch failed');
    };
    const unreachable = await appleSignIn({ authorizationCode: 'another-code' });
    expect(unreachable.statusCode).toBe(200);
    expect(tokenRequests).toHaveLength(2);
  });

  it('skips the code exchange when no Apple key is configured', async () => {
    await withApp({ APPLE_CLIENT_IDS: APPLE_BUNDLE_ID }, async (app) => {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/auth/sign-in',
        payload: {
          provider: 'apple',
          idToken: await ctx.idp.appleToken(SUB, { rawNonce: NONCE }),
          nonce: NONCE,
          authorizationCode: 'native-code',
        },
      });
      expect(response.statusCode).toBe(200);
    });
    expect(tokenRequests).toHaveLength(0);
  });

  it('returns 503 when Sign in with Apple is not configured', async () => {
    await withApp({}, async (app) => {
      const signInResponse = await app.inject({
        method: 'POST',
        url: '/v1/auth/sign-in',
        payload: {
          provider: 'apple',
          idToken: await ctx.idp.appleToken(SUB, { rawNonce: NONCE }),
          nonce: NONCE,
        },
      });
      expect(signInResponse.statusCode).toBe(503);
      expect(signInResponse.json().error.code).toBe('provider_not_configured');
      const webhook = await app.inject({
        method: 'POST',
        url: '/webhooks/apple',
        payload: { payload: await ctx.idp.appleNotification({ type: 'consent-revoked', sub: SUB }) },
      });
      expect(webhook.statusCode).toBe(503);
    });
  });

  it('links an Apple identity to an existing account', async () => {
    const session = await signIn(ctx, 'linker');
    expect((await linkApple(session.headers, { nonce: undefined })).statusCode).toBe(400);

    const link = await linkApple(session.headers, {
      authorizationCode: 'link-code',
      fullName: { givenName: 'Ignored', familyName: 'Because-Named' },
    });
    expect(link.statusCode).toBe(204);
    expect((await appleIdentity())?.provider_client_id).toBe(APPLE_BUNDLE_ID);

    const me = await ctx.app.inject({ method: 'GET', url: '/v1/me', headers: session.headers });
    expect(me.json().displayName).toBe('User linker');
    expect(me.json().identities.map((i: { provider: string }) => i.provider)).toEqual(['google', 'apple']);
    const viaApple = await appleSignIn();
    expect(viaApple.json().user.id).toBe(session.user.id);

    // The same Apple ID cannot be attached to a second account.
    const other = await signIn(ctx, 'someone-else');
    expect((await linkApple(other.headers)).statusCode).toBe(409);
  });

  it('fills a missing display name from fullName when linking Apple', async () => {
    const session = await signIn(ctx, 'nameless');
    const clearName = () =>
      ctx.app.inject({
        method: 'PATCH',
        url: '/v1/me',
        headers: session.headers,
        payload: { displayName: null },
      });
    const displayName = async () =>
      (await ctx.app.inject({ method: 'GET', url: '/v1/me', headers: session.headers })).json().displayName;
    expect((await clearName()).json().displayName).toBeNull();

    const link = await linkApple(session.headers, {
      fullName: { givenName: ' Grace ', familyName: 'Hopper' },
    });
    expect(link.statusCode).toBe(204);
    expect(await displayName()).toBe('Grace Hopper');

    // Linking the same Apple ID again adds no identity and never renames the user...
    const relink = await linkApple(session.headers, {
      fullName: { givenName: 'Someone', familyName: 'Else' },
    });
    expect(relink.statusCode).toBe(204);
    expect(await displayName()).toBe('Grace Hopper');
    // ...but, like sign-in, fills the name in once the user has none.
    await clearName();
    await linkApple(session.headers, { fullName: { givenName: 'Amazing', familyName: 'Grace' } });
    expect(await displayName()).toBe('Amazing Grace');
    const identities = await ctx.db.selectFrom('user_identities').select('provider').execute();
    expect(identities.map((i) => i.provider).sort()).toEqual(['apple', 'google']);
  });

  it('revokes the Apple token when Apple is unlinked', async () => {
    const session = await signIn(ctx, 'unlinker');
    await linkApple(session.headers, { authorizationCode: 'link-code' });
    const identity = await appleIdentity();

    const response = await ctx.app.inject({
      method: 'DELETE',
      url: `/v1/me/identities/${identity!.id}`,
      headers: session.headers,
    });
    expect(response.statusCode).toBe(204);
    expect(await appleIdentity()).toBeUndefined();
    expect(revokeRequests).toHaveLength(1);
    const form = revokeRequests[0]!.form;
    expect(form.get('client_id')).toBe(APPLE_BUNDLE_ID);
    expect(form.get('token')).toBe('apple-refresh-1');
    expect(form.get('token_type_hint')).toBe('refresh_token');
    await expectClientSecret(form, APPLE_BUNDLE_ID);
  });

  it('refuses to unlink the only sign-in method and revokes nothing for other providers', async () => {
    const session = await appleSession({ authorizationCode: 'native-code' });
    const apple = await appleIdentity();
    expect(apple?.provider_refresh_token_enc).toMatch(/^v1\./);
    const unlink = (identityId: string, headers = session.headers) =>
      ctx.app.inject({ method: 'DELETE', url: `/v1/me/identities/${identityId}`, headers });

    const onlyOne = await unlink(apple!.id);
    expect(onlyOne.statusCode).toBe(400);
    expect(onlyOne.json().error.code).toBe('bad_request');
    // Another user cannot unlink (or get Apple to revoke) an identity that is not theirs.
    const stranger = await signIn(ctx, 'stranger');
    expect((await unlink(apple!.id, stranger.headers)).statusCode).toBe(404);
    expect(revokeRequests).toHaveLength(0);
    expect(await appleIdentity()).toEqual(apple);

    const link = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/link',
      headers: session.headers,
      payload: { provider: 'google', idToken: await ctx.idp.googleToken('apple-first') },
    });
    expect(link.statusCode).toBe(204);
    const google = await ctx.db
      .selectFrom('user_identities')
      .select('id')
      .where('user_id', '=', session.user.id)
      .where('provider', '=', 'google')
      .executeTakeFirstOrThrow();
    expect((await unlink(google.id)).statusCode).toBe(204);
    expect(revokeRequests).toHaveLength(0);
    expect(await appleIdentity()).toEqual(apple);
  });

  it('revokes the Apple token and disconnects integrations before deleting the account', async () => {
    const session = await appleSession({ authorizationCode: 'native-code' });
    await connectStrava(session.headers);
    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: '/v1/me',
      headers: session.headers,
      payload: { confirm: 'DELETE' },
    });
    expect(deleted.statusCode).toBe(204);
    expect(revokeRequests).toEqual([{ form: expect.any(URLSearchParams), usersAtRevoke: 1 }]);
    expect(revokeRequests[0]!.form.get('token')).toBe('apple-refresh-1');
    expect(stravaDeauthorizations).toEqual([{ accessToken: 'strava-at', usersAtRequest: 1 }]);
    expect(await countUsers()).toBe(0);
    expect(await countConnections()).toBe(0);
  });

  it('still deletes the account when Apple revocation fails', async () => {
    revokeResponse = () => json({ error: 'invalid_client' }, 400);
    const session = await appleSession({ authorizationCode: 'native-code' });
    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: '/v1/me',
      headers: session.headers,
      payload: { confirm: 'DELETE' },
    });
    expect(deleted.statusCode).toBe(204);
    expect(revokeRequests).toHaveLength(1);
    expect(await countUsers()).toBe(0);
  });
});

describe('Apple server-to-server notifications', () => {
  async function notify(
    events: Record<string, unknown>,
    options: Parameters<FakeIdentityProvider['appleNotification']>[1] = {},
    idp: FakeIdentityProvider = ctx.idp,
  ) {
    return ctx.app.inject({
      method: 'POST',
      url: '/webhooks/apple',
      payload: { payload: await idp.appleNotification(events, options) },
    });
  }

  it('consent-revoked signs the user out everywhere but keeps the identity', async () => {
    const session = await appleSession({ authorizationCode: 'native-code' });
    // events arrives as a JSON-encoded string, as Apple sends it.
    const response = await notify({ type: 'consent-revoked', sub: SUB, event_time: Date.now() });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ received: true });

    expect(await refreshStatus(session.refreshToken)).toBe(401);
    const identity = await appleIdentity();
    expect(identity).toMatchObject({ provider_refresh_token_enc: null, provider_client_id: null });
    expect(revokeRequests).toHaveLength(1);
    expect((await auditActions()).map((a) => a.action)).toContain('auth.apple_consent_revoked');

    const again = await appleSignIn();
    expect(again.json()).toMatchObject({ isNewUser: false, user: { id: session.user.id } });
  });

  it('account-deleted removes only the Apple identity when another sign-in remains', async () => {
    const session = await signIn(ctx, 'two-ways');
    await linkApple(session.headers);
    const response = await notify({ type: 'account-deleted', sub: SUB }, { eventsAsObject: true });
    expect(response.statusCode).toBe(200);

    expect(await countUsers()).toBe(1);
    expect(await appleIdentity()).toBeUndefined();
    expect(await refreshStatus(session.refreshToken)).toBe(401);
    const audit = await auditActions();
    expect(audit.at(-1)).toMatchObject({ action: 'auth.apple_account_deleted', user_id: session.user.id });
  });

  it('account-deleted erases an account that only had Apple', async () => {
    const session = await appleSession({ authorizationCode: 'native-code' });
    await ctx.app.inject({
      method: 'POST',
      url: '/v1/health/samples/batch',
      headers: session.headers,
      payload: {
        samples: [
          {
            type: 'weight',
            value: 70,
            unit: 'kg',
            startTime: '2026-10-01T07:00:00Z',
            endTime: '2026-10-01T07:00:00Z',
            sourcePlatform: 'manual',
          },
        ],
      },
    });
    const response = await notify({ type: 'account-deleted', sub: SUB });
    expect(response.statusCode).toBe(200);

    expect(await countUsers()).toBe(0);
    const samples = await ctx.db
      .selectFrom('health_samples')
      .select((eb) => eb.fn.countAll().as('n'))
      .executeTakeFirstOrThrow();
    expect(Number(samples.n)).toBe(0);
    expect(revokeRequests).toEqual([{ form: expect.any(URLSearchParams), usersAtRevoke: 1 }]);
    const deletion = (await auditActions()).filter((a) => a.action === 'account.deleted');
    expect(deletion).toEqual([
      { action: 'account.deleted', user_id: null, details: { reason: 'apple_account_deleted' } },
    ]);
  });

  it('account-deleted disconnects integrations before erasing the account', async () => {
    const session = await appleSession({ authorizationCode: 'native-code' });
    await connectStrava(session.headers);
    expect(await countConnections()).toBe(1);

    const response = await notify({ type: 'account-deleted', sub: SUB });
    expect(response.statusCode).toBe(200);
    expect(stravaDeauthorizations).toEqual([{ accessToken: 'strava-at', usersAtRequest: 1 }]);
    expect(revokeRequests).toEqual([{ form: expect.any(URLSearchParams), usersAtRevoke: 1 }]);
    expect(await countConnections()).toBe(0);
    expect(await countUsers()).toBe(0);
    expect((await auditActions()).map((a) => a.action)).toContain('integration.disconnected');
  });

  it('account-deleted still erases the account when an integration cannot be disconnected', async () => {
    stravaDeauthorizeResponse = () => json({ message: 'Server Error' }, 500);
    const session = await appleSession({ authorizationCode: 'native-code' });
    await connectStrava(session.headers);
    expect((await notify({ type: 'account-deleted', sub: SUB })).statusCode).toBe(200);
    expect(stravaDeauthorizations).toHaveLength(1);
    expect(revokeRequests).toHaveLength(1);
    expect(await countUsers()).toBe(0);
    expect(await countConnections()).toBe(0);

    // A stored token that no longer decrypts makes the disconnect itself fail; erasure carries on.
    const other = await appleSession({ authorizationCode: 'native-code' }, 'other.sub');
    await connectStrava(other.headers);
    await ctx.db.updateTable('integration_connections').set({ access_token_enc: 'v1.corrupt' }).execute();
    expect((await notify({ type: 'account-deleted', sub: 'other.sub' })).statusCode).toBe(200);
    expect(stravaDeauthorizations).toHaveLength(1);
    expect(revokeRequests).toHaveLength(2);
    expect(await countUsers()).toBe(0);
    expect(await countConnections()).toBe(0);
  });

  it('email-enabled updates the identity email; email-disabled is only audited', async () => {
    await appleSession();
    const enabled = await notify({
      type: 'email-enabled',
      sub: SUB,
      email: 'new-relay@privaterelay.appleid.com',
      is_private_email: 'true',
    });
    expect(enabled.statusCode).toBe(200);
    expect((await appleIdentity())?.email).toBe('new-relay@privaterelay.appleid.com');

    const disabled = await notify({ type: 'email-disabled', sub: SUB, email: 'ignored@example.com' });
    expect(disabled.statusCode).toBe(200);
    expect((await appleIdentity())?.email).toBe('new-relay@privaterelay.appleid.com');
    expect((await auditActions()).map((a) => a.action)).toEqual(
      expect.arrayContaining(['auth.apple_email_enabled', 'auth.apple_email_disabled']),
    );
  });

  it('acknowledges notifications for unknown users and unknown event types', async () => {
    const session = await appleSession();
    expect((await notify({ type: 'account-deleted', sub: 'never.signed.up' })).statusCode).toBe(200);
    expect((await notify({ type: 'something-new', sub: SUB })).statusCode).toBe(200);
    expect(await countUsers()).toBe(1);
    expect(await refreshStatus(session.refreshToken)).toBe(200);
  });

  it('rejects unsigned, forged or misaddressed payloads without side effects', async () => {
    const session = await appleSession();
    const stranger = await FakeIdentityProvider.create();
    const forged = await notify({ type: 'account-deleted', sub: SUB }, {}, stranger);
    expect(forged.statusCode).toBe(400);
    const misaddressed = await notify({ type: 'account-deleted', sub: SUB }, { aud: 'com.someone.else' });
    expect(misaddressed.statusCode).toBe(400);
    const header = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    const body = Buffer.from(
      JSON.stringify({
        iss: 'https://appleid.apple.com',
        aud: APPLE_BUNDLE_ID,
        events: { type: 'account-deleted', sub: SUB },
      }),
    ).toString('base64url');
    const unsigned = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/apple',
      payload: { payload: `${header}.${body}.` },
    });
    expect(unsigned.statusCode).toBe(400);
    const garbage = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/apple',
      payload: { payload: 'nope' },
    });
    expect(garbage.statusCode).toBe(400);
    const missing = await ctx.app.inject({ method: 'POST', url: '/webhooks/apple', payload: {} });
    expect(missing.statusCode).toBe(400);

    expect(await countUsers()).toBe(1);
    expect(await appleIdentity()).toBeDefined();
    expect(await refreshStatus(session.refreshToken)).toBe(200);
    expect((await auditActions()).map((a) => a.action)).toEqual(['auth.sign_up']);
  });

  it('rejects a payload whose events claim is not valid JSON', async () => {
    await appleSession();
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/apple',
      payload: { payload: await ctx.idp.appleNotification('{"type":"account-deleted",') },
    });
    expect(response.statusCode).toBe(400);
    const noSubject = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/apple',
      payload: { payload: await ctx.idp.appleNotification({ type: 'account-deleted' }) },
    });
    expect(noSubject.statusCode).toBe(400);
    expect(await countUsers()).toBe(1);
  });
});

describe('Android web-flow callback', () => {
  const user = JSON.stringify({ name: { firstName: 'Ada', lastName: 'Lovelace' }, email: 'a@b.c' });
  const intentSuffix = '#Intent;package=com.example.wholehealth;scheme=signinwithapple;end';

  it('forwards the form_post fields Apple sends to the app', async () => {
    const form = new URLSearchParams({
      state: 'st-1',
      code: 'c-1',
      id_token: 'id.token.value',
      user,
      client_secret: 'must-not-leak',
    });
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/apple/callback',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: form.toString(),
    });
    expect(response.statusCode).toBe(303);
    const expected = new URLSearchParams({ code: 'c-1', id_token: 'id.token.value', state: 'st-1', user });
    expect(response.headers.location).toBe(`intent://callback?${expected.toString()}${intentSuffix}`);
    expect(response.headers.location).not.toContain('must-not-leak');
  });

  it('accepts GET with query parameters, including errors', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/v1/auth/apple/callback?error=user_cancelled_authorize&state=st-2&utm=x',
    });
    expect(response.statusCode).toBe(303);
    expect(response.headers.location).toBe(
      `intent://callback?state=st-2&error=user_cancelled_authorize${intentSuffix}`,
    );
  });

  it('validates APPLE_ANDROID_PACKAGE and unescapes APPLE_PRIVATE_KEY', () => {
    expect(() => testConfig({ APPLE_ANDROID_PACKAGE: 'com.example;end' })).toThrow(/APPLE_ANDROID_PACKAGE/);
    expect(testConfig({ APPLE_ANDROID_PACKAGE: 'org.acme.health' }).APPLE_ANDROID_PACKAGE).toBe(
      'org.acme.health',
    );
    expect(testConfig().APPLE_ANDROID_PACKAGE).toBe('com.example.wholehealth');
    expect(testConfig(appleConfig).APPLE_PRIVATE_KEY).toMatch(
      /^-----BEGIN PRIVATE KEY-----\n.+\n-----END PRIVATE KEY-----$/s,
    );
  });
});
