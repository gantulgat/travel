import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MICROSOFT_TENANT, createTestContext, signIn, truncateAll, type TestContext } from './helpers.js';

let ctx: TestContext;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
});

describe('sign-in', () => {
  it('creates an account on first Google sign-in and reuses it afterwards', async () => {
    const token = await ctx.idp.googleToken('g-123');
    const first = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-in',
      payload: { provider: 'google', idToken: token },
    });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toMatchObject({
      isNewUser: true,
      tokenType: 'Bearer',
      user: { email: 'g-123@gmail.com' },
    });

    const second = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-in',
      payload: { provider: 'google', idToken: await ctx.idp.googleToken('g-123') },
    });
    expect(second.json()).toMatchObject({ isNewUser: false, user: { id: first.json().user.id } });
  });

  it('accepts Microsoft ID tokens and keys identities by tenant + object id', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-in',
      payload: { provider: 'microsoft', idToken: await ctx.idp.microsoftToken('oid-1') },
    });
    expect(response.statusCode).toBe(200);
    const identity = await ctx.db.selectFrom('user_identities').selectAll().executeTakeFirstOrThrow();
    expect(identity.subject).toBe(`${MICROSOFT_TENANT}:oid-1`);
    expect(identity.email).toBe('oid-1@outlook.com');
  });

  it('rejects a Microsoft token whose issuer does not match its tenant', async () => {
    const token = await ctx.idp.microsoftToken('oid-2', { tid: '11111111-2222-3333-4444-555555555555' });
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-in',
      payload: { provider: 'microsoft', idToken: token },
    });
    expect(response.statusCode).toBe(401);
  });

  it('rejects tokens signed by an unknown key', async () => {
    const other = await (await import('./helpers.js')).FakeIdentityProvider.create();
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-in',
      payload: { provider: 'google', idToken: await other.googleToken('mallory') },
    });
    expect(response.statusCode).toBe(401);
    expect(response.json().error.code).toBe('unauthorized');
  });

  it('does not merge Google and Microsoft accounts that share an email', async () => {
    const google = await signIn(ctx, 'same');
    const ms = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-in',
      payload: {
        provider: 'microsoft',
        idToken: await ctx.idp.microsoftToken('x', { preferred_username: 'same@gmail.com' }),
      },
    });
    expect(ms.json().user.id).not.toBe(google.user.id);
  });

  it('links a second provider explicitly and lists both identities', async () => {
    const session = await signIn(ctx, 'linker');
    const link = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/link',
      headers: session.headers,
      payload: { provider: 'microsoft', idToken: await ctx.idp.microsoftToken('linked-oid') },
    });
    expect(link.statusCode).toBe(204);

    const viaMicrosoft = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-in',
      payload: { provider: 'microsoft', idToken: await ctx.idp.microsoftToken('linked-oid') },
    });
    expect(viaMicrosoft.json().user.id).toBe(session.user.id);

    const me = await ctx.app.inject({ method: 'GET', url: '/v1/me', headers: session.headers });
    expect(
      me
        .json()
        .identities.map((i: { provider: string }) => i.provider)
        .sort(),
    ).toEqual(['google', 'microsoft']);
  });
});

describe('tokens', () => {
  it('requires a bearer token on protected routes', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/v1/me' })).statusCode).toBe(401);
    const bad = await ctx.app.inject({
      method: 'GET',
      url: '/v1/me',
      headers: { authorization: 'Bearer nope' },
    });
    expect(bad.statusCode).toBe(401);
  });

  it('rotates refresh tokens and detects reuse', async () => {
    const session = await signIn(ctx, 'rotator');
    const refreshed = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: session.refreshToken },
    });
    expect(refreshed.statusCode).toBe(200);
    const next = refreshed.json().refreshToken as string;
    expect(next).not.toBe(session.refreshToken);

    // Immediate replay looks like a benign race between two app isolates.
    const race = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: session.refreshToken },
    });
    expect(race.statusCode).toBe(401);
    expect(race.json().error.code).toBe('refresh_token_rotated');
    // ...and does not revoke the new token.
    const stillValid = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: next },
    });
    expect(stillValid.statusCode).toBe(200);

    // Replay outside the grace window revokes the whole family.
    await ctx.db
      .updateTable('refresh_tokens')
      .set({ revoked_at: new Date(Date.now() - 60 * 60 * 1000) })
      .where('revoked_at', 'is not', null)
      .execute();
    const theft = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: next },
    });
    expect(theft.statusCode).toBe(401);
    expect(theft.json().error.code).toBe('unauthorized');
    const latest = stillValid.json().refreshToken as string;
    const afterTheft = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: latest },
    });
    expect(afterTheft.statusCode).toBe(401);
  });

  it('signs out by revoking the refresh token family', async () => {
    const session = await signIn(ctx, 'leaver');
    const out = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/sign-out',
      payload: { refreshToken: session.refreshToken },
    });
    expect(out.statusCode).toBe(204);
    const refresh = await ctx.app.inject({
      method: 'POST',
      url: '/v1/auth/refresh',
      payload: { refreshToken: session.refreshToken },
    });
    expect(refresh.statusCode).toBe(401);
  });
});

describe('account', () => {
  it('updates preferences and validates time zones', async () => {
    const session = await signIn(ctx, 'prefs');
    const ok = await ctx.app.inject({
      method: 'PATCH',
      url: '/v1/me',
      headers: session.headers,
      payload: { preferences: { timezone: 'Asia/Ulaanbaatar', units: 'metric' } },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().preferences).toEqual({ timezone: 'Asia/Ulaanbaatar', units: 'metric' });

    const bad = await ctx.app.inject({
      method: 'PATCH',
      url: '/v1/me',
      headers: session.headers,
      payload: { preferences: { timezone: 'Mars/Olympus' } },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('exports and then deletes all data', async () => {
    const session = await signIn(ctx, 'gdpr');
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
    const exported = await ctx.app.inject({ method: 'GET', url: '/v1/me/export', headers: session.headers });
    expect(exported.statusCode).toBe(200);
    const lines = exported.body
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { kind: string });
    expect(lines.map((l) => l.kind)).toEqual(['profile', 'sample']);

    const refused = await ctx.app.inject({
      method: 'DELETE',
      url: '/v1/me',
      headers: session.headers,
      payload: {},
    });
    expect(refused.statusCode).toBe(400);
    const deleted = await ctx.app.inject({
      method: 'DELETE',
      url: '/v1/me',
      headers: session.headers,
      payload: { confirm: 'DELETE' },
    });
    expect(deleted.statusCode).toBe(204);
    const remaining = await ctx.db
      .selectFrom('health_samples')
      .select((eb) => eb.fn.countAll().as('n'))
      .executeTakeFirstOrThrow();
    expect(Number(remaining.n)).toBe(0);
    const audit = await ctx.db
      .selectFrom('audit_events')
      .select(['action', 'user_id'])
      .where('action', '=', 'account.deleted')
      .execute();
    expect(audit).toEqual([{ action: 'account.deleted', user_id: null }]);
  });
});
