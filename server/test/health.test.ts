import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestContext, signIn, truncateAll, type TestContext } from './helpers.js';

let ctx: TestContext;
let session: Awaited<ReturnType<typeof signIn>>;

beforeAll(async () => {
  ctx = await createTestContext();
});
afterAll(async () => {
  await ctx.app.close();
  await ctx.db.destroy();
});
beforeEach(async () => {
  await truncateAll(ctx.db);
  session = await signIn(ctx, 'health-user');
});

type Sample = Record<string, unknown>;
const upload = (samples: Sample[], deviceId?: string) =>
  ctx.app.inject({
    method: 'POST',
    url: '/v1/health/samples/batch',
    headers: session.headers,
    payload: { samples, deviceId },
  });

const steps = (
  start: string,
  value: number,
  sourcePlatform: string,
  sourceApp: string,
  externalId?: string,
): Sample => ({
  type: 'steps',
  value,
  unit: 'count',
  startTime: start,
  endTime: new Date(Date.parse(start) + 60 * 60 * 1000).toISOString(),
  sourcePlatform,
  sourceApp,
  externalId,
});

const summary = async (query: string) => {
  const response = await ctx.app.inject({
    method: 'GET',
    url: `/v1/health/summary/daily?${query}`,
    headers: session.headers,
  });
  expect(response.statusCode).toBe(200);
  return response.json() as {
    days: {
      date: string;
      type: string;
      value: number;
      source: string;
      sources: { source: string; value: number }[];
    }[];
  };
};

describe('ingestion', () => {
  it('is idempotent on (source, externalId, startTime)', async () => {
    const sample = steps('2026-10-10T08:00:00Z', 1200, 'apple_health', 'com.apple.health', 'hk-uuid-1');
    expect((await upload([sample])).json()).toEqual({ accepted: 1, rejected: [] });
    // Re-upload with a corrected value updates in place.
    await upload([{ ...sample, value: 1300 }]);
    const rows = await ctx.db.selectFrom('health_samples').select(['value']).execute();
    expect(rows).toEqual([{ value: 1300 }]);
  });

  it('derives a stable id when the source has none', async () => {
    const sample = steps('2026-10-10T09:00:00Z', 500, 'manual', 'manual');
    await upload([sample]);
    await upload([sample]);
    const rows = await ctx.db.selectFrom('health_samples').select(['external_id']).execute();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.external_id).toMatch(/^[0-9a-f]{40}$/);
  });

  it('converts accepted alternative units and rejects bad input', async () => {
    const result = await upload([
      {
        type: 'weight',
        value: 154.32,
        unit: 'lb',
        startTime: '2026-10-10T07:00:00Z',
        endTime: '2026-10-10T07:00:00Z',
        sourcePlatform: 'ble_scale',
      },
      {
        type: 'weight',
        value: 70,
        unit: 'stone',
        startTime: '2026-10-10T07:00:00Z',
        endTime: '2026-10-10T07:00:00Z',
        sourcePlatform: 'manual',
      },
      {
        type: 'heart_rate',
        value: 900,
        unit: 'bpm',
        startTime: '2026-10-10T07:00:00Z',
        endTime: '2026-10-10T07:00:00Z',
        sourcePlatform: 'manual',
      },
      {
        type: 'telepathy',
        value: 1,
        unit: 'x',
        startTime: '2026-10-10T07:00:00Z',
        endTime: '2026-10-10T07:00:00Z',
        sourcePlatform: 'manual',
      },
      {
        type: 'steps',
        value: 1,
        unit: 'count',
        startTime: '2026-10-10T08:00:00Z',
        endTime: '2026-10-10T07:00:00Z',
        sourcePlatform: 'manual',
      },
    ]);
    const body = result.json();
    expect(body.accepted).toBe(1);
    expect(body.rejected.map((r: { index: number }) => r.index)).toEqual([1, 2, 3, 4]);
    const weight = await ctx.db
      .selectFrom('health_samples')
      .select(['value', 'unit'])
      .executeTakeFirstOrThrow();
    expect(weight.unit).toBe('kg');
    expect(weight.value).toBeCloseTo(70, 1);
  });

  it('validates the request shape', async () => {
    const response = await upload([{ type: 'steps', value: 'lots', unit: 'count', sourcePlatform: 'nope' }]);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('validation_error');
  });

  it('marks the uploading device as synced', async () => {
    const device = await ctx.app.inject({
      method: 'POST',
      url: '/v1/devices',
      headers: session.headers,
      payload: { platform: 'android', model: 'Galaxy S25', osVersion: '16', appVersion: '1.0.0' },
    });
    const deviceId = device.json().id as string;
    await upload(
      [steps('2026-10-10T08:00:00Z', 100, 'health_connect', 'com.sec.android.app.shealth')],
      deviceId,
    );
    const list = await ctx.app.inject({ method: 'GET', url: '/v1/devices', headers: session.headers });
    expect(list.json().items[0].lastSyncAt).not.toBeNull();
  });
});

describe('daily summary', () => {
  it('picks one source per day for cumulative metrics instead of double counting', async () => {
    await upload([
      // Samsung Health (via Health Connect) and Google Fit both counted the same walk.
      steps('2026-10-10T08:00:00Z', 4000, 'health_connect', 'com.sec.android.app.shealth', 'a'),
      steps('2026-10-10T12:00:00Z', 5000, 'health_connect', 'com.sec.android.app.shealth', 'b'),
      steps('2026-10-10T08:00:00Z', 8500, 'health_connect', 'com.google.android.apps.fitness', 'c'),
    ]);
    const { days } = await summary('from=2026-10-10&to=2026-10-10&types=steps&tz=UTC');
    expect(days).toHaveLength(1);
    expect(days[0]).toMatchObject({
      date: '2026-10-10',
      value: 9000,
      source: 'health_connect:com.sec.android.app.shealth',
    });
    expect(days[0]!.sources).toHaveLength(2);
  });

  it('honours the user source priority', async () => {
    await upload([
      steps('2026-10-10T08:00:00Z', 9000, 'health_connect', 'com.sec.android.app.shealth', 'a'),
      steps('2026-10-10T08:00:00Z', 8500, 'health_connect', 'com.google.android.apps.fitness', 'c'),
    ]);
    await ctx.app.inject({
      method: 'PATCH',
      url: '/v1/me',
      headers: session.headers,
      payload: {
        preferences: { sourcePriority: { steps: ['health_connect:com.google.android.apps.fitness'] } },
      },
    });
    const { days } = await summary('from=2026-10-10&to=2026-10-10&types=steps&tz=UTC');
    expect(days[0]).toMatchObject({ value: 8500, source: 'health_connect:com.google.android.apps.fitness' });
  });

  it('buckets by the requested time zone', async () => {
    // 20:00 UTC on the 10th is already the 11th in Ulaanbaatar (UTC+8).
    await upload([steps('2026-10-10T20:00:00Z', 777, 'apple_health', 'com.apple.health', 'tz')]);
    const utc = await summary('from=2026-10-10&to=2026-10-11&types=steps&tz=UTC');
    const ub = await summary('from=2026-10-10&to=2026-10-11&types=steps&tz=Asia/Ulaanbaatar');
    expect(utc.days.map((d) => d.date)).toEqual(['2026-10-10']);
    expect(ub.days.map((d) => d.date)).toEqual(['2026-10-11']);
  });

  it('averages heart rate across sources and takes the latest weight', async () => {
    const at = (iso: string) => ({ startTime: iso, endTime: iso });
    await upload([
      {
        type: 'heart_rate',
        value: 60,
        unit: 'bpm',
        ...at('2026-10-10T08:00:00Z'),
        sourcePlatform: 'apple_health',
        sourceApp: 'watch',
      },
      {
        type: 'heart_rate',
        value: 80,
        unit: 'bpm',
        ...at('2026-10-10T09:00:00Z'),
        sourcePlatform: 'apple_health',
        sourceApp: 'watch',
      },
      {
        type: 'heart_rate',
        value: 100,
        unit: 'bpm',
        ...at('2026-10-10T10:00:00Z'),
        sourcePlatform: 'withings',
        sourceApp: 'withings',
      },
      {
        type: 'weight',
        value: 80,
        unit: 'kg',
        ...at('2026-10-10T07:00:00Z'),
        sourcePlatform: 'withings',
        sourceApp: 'withings',
      },
      {
        type: 'weight',
        value: 79.5,
        unit: 'kg',
        ...at('2026-10-10T21:00:00Z'),
        sourcePlatform: 'ble_scale',
        sourceApp: 'scale',
      },
    ]);
    const { days } = await summary('from=2026-10-10&to=2026-10-10&types=heart_rate,weight&tz=UTC');
    const hr = days.find((d) => d.type === 'heart_rate')!;
    const weight = days.find((d) => d.type === 'weight')!;
    expect(hr).toMatchObject({ value: 80, min: 60, max: 100, source: 'combined' });
    expect(weight).toMatchObject({ value: 79.5, source: 'ble_scale:scale' });
  });

  it('attributes sleep to the wake-up day and derives total sleep', async () => {
    const segment = (type: string, start: string, end: string, minutes: number) => ({
      type,
      value: minutes,
      unit: 'min',
      startTime: start,
      endTime: end,
      sourcePlatform: 'apple_health',
      sourceApp: 'com.apple.health',
    });
    await upload([
      segment('sleep_light', '2026-10-09T22:30:00Z', '2026-10-10T01:30:00Z', 180),
      segment('sleep_deep', '2026-10-10T01:30:00Z', '2026-10-10T03:00:00Z', 90),
      segment('sleep_rem', '2026-10-10T03:00:00Z', '2026-10-10T04:30:00Z', 90),
      segment('sleep_awake', '2026-10-10T04:30:00Z', '2026-10-10T04:45:00Z', 15),
    ]);
    const { days } = await summary('from=2026-10-09&to=2026-10-10&types=sleep_total,sleep_awake&tz=UTC');
    expect(days).toEqual([
      expect.objectContaining({ date: '2026-10-10', type: 'sleep_awake', value: 15 }),
      expect.objectContaining({ date: '2026-10-10', type: 'sleep_total', value: 360 }),
    ]);
  });

  it('rejects unknown metrics and bad ranges', async () => {
    const unknown = await ctx.app.inject({
      method: 'GET',
      url: '/v1/health/summary/daily?types=mana',
      headers: session.headers,
    });
    expect(unknown.statusCode).toBe(400);
    const reversed = await ctx.app.inject({
      method: 'GET',
      url: '/v1/health/summary/daily?from=2026-10-10&to=2026-10-01',
      headers: session.headers,
    });
    expect(reversed.statusCode).toBe(400);
  });
});

describe('queries', () => {
  it('pages through raw samples newest first', async () => {
    await upload(
      Array.from({ length: 5 }, (_, i) =>
        steps(`2026-10-10T0${i}:00:00Z`, 100 + i, 'apple_health', 'hk', `s${i}`),
      ),
    );
    const first = await ctx.app.inject({
      method: 'GET',
      url: '/v1/health/samples?type=steps&from=2026-10-01T00:00:00Z&to=2026-10-11T00:00:00Z&limit=3',
      headers: session.headers,
    });
    const page1 = first.json();
    expect(page1.items.map((i: { value: number }) => i.value)).toEqual([104, 103, 102]);
    const second = await ctx.app.inject({
      method: 'GET',
      url: `/v1/health/samples?type=steps&from=2026-10-01T00:00:00Z&to=2026-10-11T00:00:00Z&limit=3&cursor=${page1.nextCursor}`,
      headers: session.headers,
    });
    expect(second.json().items.map((i: { value: number }) => i.value)).toEqual([101, 100]);
    expect(second.json().nextCursor).toBeNull();
  });

  it('returns the latest reading per metric and the active sources', async () => {
    const now = Date.now();
    const at = (offsetMin: number) => new Date(now - offsetMin * 60_000).toISOString();
    await upload([
      {
        type: 'weight',
        value: 72,
        unit: 'kg',
        startTime: at(120),
        endTime: at(120),
        sourcePlatform: 'withings',
        sourceApp: 'withings',
      },
      {
        type: 'weight',
        value: 71.4,
        unit: 'kg',
        startTime: at(10),
        endTime: at(10),
        sourcePlatform: 'ble_scale',
        sourceApp: 'scale',
      },
      steps(at(30), 300, 'health_connect', 'com.sec.android.app.shealth', 'x'),
    ]);
    const latest = await ctx.app.inject({
      method: 'GET',
      url: '/v1/health/latest?types=weight,heart_rate',
      headers: session.headers,
    });
    expect(latest.json().items).toEqual([
      expect.objectContaining({ type: 'weight', value: 71.4, source: 'ble_scale:scale' }),
    ]);

    const sources = await ctx.app.inject({
      method: 'GET',
      url: '/v1/health/sources',
      headers: session.headers,
    });
    expect(
      sources
        .json()
        .sources.map((s: { source: string }) => s.source)
        .sort(),
    ).toEqual(['ble_scale:scale', 'health_connect:com.sec.android.app.shealth', 'withings:withings']);
  });

  it('isolates users from each other', async () => {
    await upload([steps('2026-10-10T08:00:00Z', 1000, 'apple_health', 'hk', 'mine')]);
    const other = await signIn(ctx, 'someone-else');
    const response = await ctx.app.inject({
      method: 'GET',
      url: '/v1/health/samples?type=steps&from=2026-10-01T00:00:00Z&to=2026-10-11T00:00:00Z',
      headers: other.headers,
    });
    expect(response.json().items).toEqual([]);
  });
});

describe('workouts', () => {
  it('upserts device workouts and lists them', async () => {
    const workout = {
      sourcePlatform: 'apple_health',
      sourceApp: 'com.apple.health',
      externalId: 'hk-workout-1',
      activityType: 'running',
      startTime: '2026-10-10T06:00:00Z',
      endTime: '2026-10-10T06:45:00Z',
      distanceMeters: 8000,
      energyKcal: 520,
    };
    const post = (w: object) =>
      ctx.app.inject({
        method: 'POST',
        url: '/v1/workouts/batch',
        headers: session.headers,
        payload: { workouts: [w] },
      });
    expect((await post(workout)).json()).toEqual({ accepted: 1 });
    await post({ ...workout, distanceMeters: 8100 });
    const list = await ctx.app.inject({ method: 'GET', url: '/v1/workouts', headers: session.headers });
    expect(list.json().items).toEqual([
      expect.objectContaining({ activityType: 'running', distanceMeters: 8100, durationSeconds: 2700 }),
    ]);
    const id = list.json().items[0].id as string;
    const one = await ctx.app.inject({ method: 'GET', url: `/v1/workouts/${id}`, headers: session.headers });
    expect(one.json().externalId).toBe('hk-workout-1');
  });
});
