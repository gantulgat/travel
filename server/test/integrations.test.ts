import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { JOBS } from '../src/jobs/job-queue.js';
import {
  createTestContext,
  fakeFetch,
  json,
  signIn,
  truncateAll,
  type FakeRoute,
  type TestContext,
} from './helpers.js';

const APP_REDIRECT = 'wholehealth://integrations/callback';

let ctx: TestContext;
let session: Awaited<ReturnType<typeof signIn>>;
let routes: FakeRoute[] = [];
const calls: { url: URL; init: RequestInit }[] = [];

beforeAll(async () => {
  ctx = await createTestContext({
    fetch: fakeFetch([(url, init) => routes.map((r) => r(url, init)).find(Boolean)], calls),
  });
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  ctx.jobs.clear();
  calls.length = 0;
  routes = [];
  session = await signIn(ctx, 'athlete');
});

const formOf = (init: RequestInit) => new URLSearchParams(String(init.body ?? ''));

async function connect(provider: string, code = 'auth-code', extra = '') {
  const authorize = await ctx.app.inject({
    method: 'POST',
    url: `/v1/integrations/${provider}/authorize`,
    headers: session.headers,
    payload: { appRedirectUri: APP_REDIRECT },
  });
  expect(authorize.statusCode).toBe(200);
  const authorizeUrl = new URL(authorize.json().authorizeUrl);
  const state = authorizeUrl.searchParams.get('state')!;
  const callback = await ctx.app.inject({
    method: 'GET',
    url: `/v1/integrations/${provider}/callback?code=${code}&state=${state}${extra}`,
  });
  return { authorizeUrl, callback };
}

async function runQueuedSyncs() {
  const jobs = ctx.jobs.sent.filter((j) => j.name === JOBS.syncConnection);
  ctx.jobs.clear();
  const results = [];
  for (const job of jobs) {
    results.push(
      await ctx.app.services.integrations.syncConnection((job.data as { connectionId: string }).connectionId),
    );
  }
  return results;
}

describe('catalog & authorization', () => {
  it('lists providers with configuration and connection status', async () => {
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/v1/integrations',
      headers: session.headers,
    });
    expect(
      response
        .json()
        .items.map((i: { id: string; configured: boolean; connection: unknown }) => [
          i.id,
          i.configured,
          i.connection,
        ]),
    ).toEqual([
      ['strava', true, null],
      ['withings', true, null],
      ['google_health', true, null],
    ]);
  });

  it('only redirects to allow-listed app URIs', async () => {
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/v1/integrations/strava/authorize',
      headers: session.headers,
      payload: { appRedirectUri: 'https://evil.example/steal' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('rejects unknown providers and replayed or forged state', async () => {
    const unknown = await ctx.app.inject({
      method: 'POST',
      url: '/v1/integrations/myspace/authorize',
      headers: session.headers,
      payload: { appRedirectUri: APP_REDIRECT },
    });
    expect(unknown.statusCode).toBe(404);
    const forged = await ctx.app.inject({
      method: 'GET',
      url: '/v1/integrations/strava/callback?code=x&state=forged',
    });
    expect(forged.statusCode).toBe(400);
    expect(forged.headers['content-type']).toContain('text/html');
  });

  it('sends the user back to the app with the provider error', async () => {
    const authorize = await ctx.app.inject({
      method: 'POST',
      url: '/v1/integrations/strava/authorize',
      headers: session.headers,
      payload: { appRedirectUri: APP_REDIRECT },
    });
    const state = new URL(authorize.json().authorizeUrl).searchParams.get('state');
    const callback = await ctx.app.inject({
      method: 'GET',
      url: `/v1/integrations/strava/callback?error=access_denied&state=${state}`,
    });
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(
      `${APP_REDIRECT}?provider=strava&status=error&reason=access_denied`,
    );
  });
});

describe('Strava', () => {
  const activity = {
    id: 9001,
    name: 'Morning Run',
    sport_type: 'TrailRun',
    start_date: '2026-10-12T05:30:00Z',
    elapsed_time: 3600,
    moving_time: 3400,
    distance: 10500.5,
    total_elevation_gain: 210,
    average_heartrate: 148,
    max_heartrate: 176,
  };

  beforeEach(() => {
    routes = [
      (url, init) => {
        if (url.href !== 'https://www.strava.com/oauth/token') return;
        const form = formOf(init);
        if (form.get('grant_type') === 'authorization_code') {
          return json({
            access_token: 'strava-at',
            refresh_token: 'strava-rt',
            expires_at: 4_000_000_000,
            athlete: { id: 4242 },
          });
        }
        return json({ access_token: 'strava-at-2', refresh_token: 'strava-rt-2', expires_at: 4_000_000_000 });
      },
      (url) =>
        url.pathname === '/api/v3/athlete/activities'
          ? json(url.searchParams.get('page') === '1' ? [activity] : [])
          : undefined,
      (url) =>
        url.pathname === '/api/v3/activities/9002'
          ? json({ ...activity, id: 9002, name: 'Evening Ride', sport_type: 'Ride', calories: 640 })
          : undefined,
      (url) => (url.href === 'https://www.strava.com/oauth/deauthorize' ? json({}) : undefined),
    ];
  });

  it('connects, encrypts tokens and imports activities', async () => {
    const { authorizeUrl, callback } = await connect('strava', 'abc', '&scope=read,activity:read_all');
    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe('https://www.strava.com/oauth/authorize');
    expect(authorizeUrl.searchParams.get('redirect_uri')).toBe(
      'https://api.example.test/v1/integrations/strava/callback',
    );
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(`${APP_REDIRECT}?provider=strava&status=success`);

    const stored = await ctx.db.selectFrom('integration_connections').selectAll().executeTakeFirstOrThrow();
    expect(stored.external_user_id).toBe('4242');
    expect(stored.scopes).toBe('read,activity:read_all');
    expect(stored.access_token_enc).not.toContain('strava-at');

    const [result] = await runQueuedSyncs();
    expect(result).toEqual({ samples: 0, workouts: 1 });
    const workouts = await ctx.app.inject({ method: 'GET', url: '/v1/workouts', headers: session.headers });
    expect(workouts.json().items[0]).toMatchObject({
      sourcePlatform: 'strava',
      externalId: '9001',
      activityType: 'running',
      distanceMeters: 10500.5,
      avgHeartRate: 148,
      durationSeconds: 3600,
    });
    const activitiesCall = calls.find((c) => c.url.pathname === '/api/v3/athlete/activities')!;
    expect(new Headers(activitiesCall.init.headers).get('authorization')).toBe('Bearer strava-at');
  });

  it('refreshes expired tokens before syncing', async () => {
    await connect('strava');
    await ctx.db
      .updateTable('integration_connections')
      .set({ token_expires_at: new Date(Date.now() - 1000) })
      .execute();
    await runQueuedSyncs();
    const call = calls.filter((c) => c.url.pathname === '/api/v3/athlete/activities').at(-1)!;
    expect(new Headers(call.init.headers).get('authorization')).toBe('Bearer strava-at-2');
    const refreshCall = calls.find((c) => formOf(c.init).get('grant_type') === 'refresh_token')!;
    expect(formOf(refreshCall.init).get('refresh_token')).toBe('strava-rt');
  });

  it('flags the connection for re-auth when Strava rejects the token', async () => {
    await connect('strava');
    routes.unshift((url) =>
      url.pathname === '/api/v3/athlete/activities'
        ? json({ message: 'Authorization Error' }, 401)
        : undefined,
    );
    expect(await runQueuedSyncs()).toEqual([null]);
    const catalog = await ctx.app.inject({
      method: 'GET',
      url: '/v1/integrations',
      headers: session.headers,
    });
    expect(catalog.json().items[0].connection).toMatchObject({ status: 'reauth_required' });
  });

  it('verifies the webhook subscription handshake', async () => {
    const ok = await ctx.app.inject({
      method: 'GET',
      url: '/webhooks/strava?hub.mode=subscribe&hub.challenge=xyz&hub.verify_token=verify-me',
    });
    expect(ok.json()).toEqual({ 'hub.challenge': 'xyz' });
    const bad = await ctx.app.inject({
      method: 'GET',
      url: '/webhooks/strava?hub.mode=subscribe&hub.challenge=xyz&hub.verify_token=wrong',
    });
    expect(bad.statusCode).toBe(403);
  });

  it('processes activity create/delete and deauthorization events', async () => {
    await connect('strava');
    ctx.jobs.clear();
    const event = {
      object_type: 'activity',
      object_id: 9002,
      aspect_type: 'create',
      owner_id: 4242,
      subscription_id: 1,
    };
    const hook = await ctx.app.inject({ method: 'POST', url: '/webhooks/strava', payload: event });
    expect(hook.statusCode).toBe(200);
    expect(ctx.jobs.sent).toEqual([{ name: JOBS.stravaEvent, data: event, options: undefined }]);

    await ctx.app.services.integrations.handleStravaEvent(event as never);
    let workouts = await ctx.db
      .selectFrom('workouts')
      .select(['external_id', 'activity_type', 'energy_kcal'])
      .execute();
    expect(workouts).toEqual([{ external_id: '9002', activity_type: 'cycling', energy_kcal: 640 }]);

    await ctx.app.services.integrations.handleStravaEvent({ ...event, aspect_type: 'delete' } as never);
    workouts = await ctx.db
      .selectFrom('workouts')
      .select(['external_id', 'activity_type', 'energy_kcal'])
      .execute();
    expect(workouts).toEqual([]);

    await ctx.app.services.integrations.handleStravaEvent({
      object_type: 'athlete',
      object_id: 4242,
      aspect_type: 'update',
      owner_id: 4242,
      updates: { authorized: 'false' },
    });
    expect(await ctx.db.selectFrom('integration_connections').selectAll().execute()).toEqual([]);
  });

  it('disconnects, revokes at Strava and optionally purges imported data', async () => {
    await connect('strava');
    await runQueuedSyncs();
    const response = await ctx.app.inject({
      method: 'DELETE',
      url: '/v1/integrations/strava?purge=true',
      headers: session.headers,
    });
    expect(response.json()).toEqual({ deletedSamples: 0, deletedWorkouts: 1 });
    expect(calls.some((c) => c.url.href === 'https://www.strava.com/oauth/deauthorize')).toBe(true);
  });
});

describe('Withings', () => {
  beforeEach(async () => {
    await ctx.app.inject({
      method: 'PATCH',
      url: '/v1/me',
      headers: session.headers,
      payload: { preferences: { timezone: 'Europe/Paris' } },
    });
    routes = [
      (url, init) => {
        if (url.href !== 'https://wbsapi.withings.net/v2/oauth2') return;
        const form = formOf(init);
        expect(form.get('action')).toBe('requesttoken');
        return json({
          status: 0,
          body: {
            userid: 777,
            access_token: 'w-at',
            refresh_token: 'w-rt',
            expires_in: 10800,
            scope: 'user.metrics,user.activity',
          },
        });
      },
      (url) =>
        url.href === 'https://wbsapi.withings.net/notify' ? json({ status: 0, body: {} }) : undefined,
      (url) =>
        url.href === 'https://wbsapi.withings.net/measure'
          ? json({
              status: 0,
              body: {
                more: 0,
                measuregrps: [
                  {
                    grpid: 1,
                    attrib: 0,
                    date: 1_791_695_400,
                    category: 1,
                    model: 'Body Comp',
                    measures: [
                      { value: 72350, type: 1, unit: -3 },
                      { value: 182, type: 6, unit: -1 },
                      { value: 5600, type: 76, unit: -2 },
                      { value: 999, type: 8, unit: 0 },
                    ],
                  },
                ],
              },
            })
          : undefined,
      (url) =>
        url.href === 'https://wbsapi.withings.net/v2/measure'
          ? json({
              status: 0,
              body: {
                more: false,
                activities: [
                  {
                    date: '2026-10-11',
                    timezone: 'Europe/Paris',
                    steps: 8123,
                    distance: 6100,
                    calories: 310,
                  },
                ],
              },
            })
          : undefined,
      (url) =>
        url.href === 'https://wbsapi.withings.net/v2/sleep'
          ? json({
              status: 0,
              body: {
                more: false,
                series: [
                  {
                    id: 55,
                    startdate: 1_791_664_200,
                    enddate: 1_791_693_000,
                    data: {
                      total_timeinbed: 28800,
                      lightsleepduration: 14400,
                      deepsleepduration: 5400,
                      remsleepduration: 5400,
                      wakeupduration: 1800,
                    },
                  },
                ],
              },
            })
          : undefined,
    ];
  });

  it('connects, subscribes to notifications and imports scale, activity and sleep data', async () => {
    const { callback } = await connect('withings');
    expect(callback.headers.location).toContain('status=success');
    const subscriptions = calls
      .filter((c) => c.url.href === 'https://wbsapi.withings.net/notify')
      .map((c) => formOf(c.init));
    expect(subscriptions.map((f) => f.get('appli'))).toEqual(['1', '4', '16', '44']);
    expect(subscriptions[0]!.get('callbackurl')).toBe('https://api.example.test/webhooks/withings');

    const [result] = await runQueuedSyncs();
    expect(result).toEqual({ samples: 11, workouts: 0 });
    const rows = await ctx.db
      .selectFrom('health_samples')
      .select(['type', 'value', 'start_time'])
      .orderBy('type')
      .execute();
    const byType = Object.fromEntries(rows.map((r) => [r.type, r]));
    expect(byType.weight!.value).toBeCloseTo(72.35);
    expect(byType.body_fat_percentage!.value).toBeCloseTo(18.2);
    expect(byType.muscle_mass!.value).toBeCloseTo(56);
    expect(byType.steps!.value).toBe(8123);
    // Daily totals are anchored to local midnight (Paris is UTC+2 in October).
    expect(byType.steps!.start_time.toISOString()).toBe('2026-10-10T22:00:00.000Z');
    expect(byType.sleep_deep!.value).toBe(90);

    const daily = await ctx.app.inject({
      method: 'GET',
      url: '/v1/health/summary/daily?from=2026-10-11&to=2026-10-11&types=steps,sleep_total',
      headers: session.headers,
    });
    expect(daily.json().days).toEqual([
      expect.objectContaining({ type: 'sleep_total', value: 420, date: '2026-10-11' }),
      expect.objectContaining({ type: 'steps', value: 8123 }),
    ]);
  });

  it('turns a notification into a sync job for the right connection', async () => {
    await connect('withings');
    ctx.jobs.clear();
    const response = await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/withings',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'userid=777&appli=1&startdate=1760000000&enddate=1760000001',
    });
    expect(response.statusCode).toBe(200);
    expect(ctx.jobs.sent).toHaveLength(1);
    expect(ctx.jobs.sent[0]!.options).toMatchObject({ startAfterSeconds: 30 });
    await ctx.app.inject({
      method: 'POST',
      url: '/webhooks/withings',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'userid=12345&appli=1',
    });
    expect(ctx.jobs.sent).toHaveLength(1);
  });

  it('maps Withings auth status codes to re-auth', async () => {
    await connect('withings');
    routes.unshift((url) =>
      url.href === 'https://wbsapi.withings.net/measure' ? json({ status: 401, body: {} }) : undefined,
    );
    expect(await runQueuedSyncs()).toEqual([null]);
    const row = await ctx.db
      .selectFrom('integration_connections')
      .select(['status'])
      .executeTakeFirstOrThrow();
    expect(row.status).toBe('reauth_required');
  });
});

describe('Google Health API (Fitbit / Pixel)', () => {
  beforeEach(() => {
    routes = [
      (url, init) => {
        if (url.href !== 'https://oauth2.googleapis.com/token') return;
        const form = formOf(init);
        expect(form.get('code_verifier')).toBeTruthy();
        return json({ access_token: 'g-at', refresh_token: 'g-rt', expires_in: 3599, scope: 'googlehealth' });
      },
      (url, init) => {
        if (!url.pathname.endsWith(':dailyRollUp')) return;
        const body = JSON.parse(String(init.body)) as { windowSizeDays: number };
        expect(body.windowSizeDays).toBe(1);
        if (url.pathname.includes('/steps/')) {
          return json({
            rollupDataPoints: [
              { civilStartTime: { date: { year: 2026, month: 10, day: 12 } }, steps: { countSum: '9037' } },
            ],
          });
        }
        return json({
          rollupDataPoints: [
            {
              civilStartTime: { date: { year: 2026, month: 10, day: 12 } },
              distance: { millimetersSum: '6500000' },
            },
          ],
        });
      },
      (url) => {
        if (!url.pathname.endsWith('/weight/dataPoints')) return;
        expect(url.searchParams.get('filter')).toMatch(/^weight\.sample_time\.physical_time >= "/);
        return json({
          dataPoints: [
            {
              name: 'users/me/dataTypes/weight/dataPoints/123',
              dataSource: { device: { displayName: 'Aria Air' }, platform: 'FITBIT' },
              weight: {
                sampleTime: { physicalTime: '2026-10-12T06:00:00Z', utcOffset: '0s' },
                weightGrams: 75500,
              },
            },
          ],
        });
      },
      (url) => {
        if (!url.pathname.endsWith('/sleep/dataPoints')) return;
        return json({
          dataPoints: [
            {
              name: 'users/me/dataTypes/sleep/dataPoints/s1',
              dataSource: { platform: 'FITBIT' },
              sleep: {
                interval: { startTime: '2026-10-11T22:00:00Z', endTime: '2026-10-12T06:00:00Z' },
                summary: {
                  minutesAsleep: '420',
                  minutesInSleepPeriod: '480',
                  stagesSummary: [
                    { type: 'LIGHT', minutes: '240' },
                    { type: 'DEEP', minutes: '90' },
                    { type: 'REM', minutes: '90' },
                    { type: 'AWAKE', minutes: '60' },
                  ],
                },
              },
            },
          ],
        });
      },
      (url) => {
        if (!url.pathname.endsWith('/exercise/dataPoints')) return;
        return json({
          dataPoints: [
            {
              name: 'users/me/dataTypes/exercise/dataPoints/e1',
              dataSource: { platform: 'FITBIT', device: { displayName: 'Pixel Watch 4' } },
              exercise: {
                interval: { startTime: '2026-10-12T17:00:00Z', endTime: '2026-10-12T17:40:00Z' },
                exerciseType: 'OUTDOOR_RUN',
                displayName: 'Run',
                activeDuration: '2280s',
                metricsSummary: {
                  caloriesKcal: 410.5,
                  averageHeartRateBeatsPerMinute: '152',
                  distanceMillimeters: '6100000',
                },
              },
            },
          ],
        });
      },
      (url) => (url.hostname === 'health.googleapis.com' ? json({ dataPoints: [] }) : undefined),
    ];
  });

  it('uses PKCE, then imports daily totals, measurements, sleep and exercise', async () => {
    const { authorizeUrl, callback } = await connect('google_health');
    expect(authorizeUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorizeUrl.searchParams.get('access_type')).toBe('offline');
    expect(authorizeUrl.searchParams.get('scope')).toContain('googlehealth.sleep.readonly');
    expect(callback.headers.location).toContain('status=success');

    const [result] = await runQueuedSyncs();
    expect(result).toEqual({ samples: 8, workouts: 1 });

    const samples = await ctx.db
      .selectFrom('health_samples')
      .select(['type', 'value', 'source_device'])
      .orderBy('type')
      .execute();
    expect(samples.find((s) => s.type === 'steps')!.value).toBe(9037);
    expect(samples.find((s) => s.type === 'distance')!.value).toBe(6500);
    expect(samples.find((s) => s.type === 'weight')).toEqual({
      type: 'weight',
      value: 75.5,
      source_device: 'Aria Air',
    });
    expect(samples.filter((s) => s.type.startsWith('sleep_')).map((s) => [s.type, s.value])).toEqual([
      ['sleep_awake', 60],
      ['sleep_deep', 90],
      ['sleep_in_bed', 480],
      ['sleep_light', 240],
      ['sleep_rem', 90],
    ]);
    const workout = await ctx.db.selectFrom('workouts').selectAll().executeTakeFirstOrThrow();
    expect(workout).toMatchObject({
      activity_type: 'running',
      duration_seconds: 2280,
      distance_meters: 6100,
      energy_kcal: 410.5,
      avg_heart_rate: 152,
    });
  });
});
