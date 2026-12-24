import { providerFetch, type FetchFn } from '../../lib/http.js';
import { addDays, localDate, zonedMidnight } from '../../lib/time.js';
import type { SampleInput } from '../../health/health-service.js';
import { fromEnumName } from '../../workouts/activity-types.js';
import type { WorkoutInput } from '../../workouts/workout-service.js';
import type {
  CloudProvider,
  ProviderConnectResult,
  ProviderTokens,
  SyncContext,
  SyncResult,
} from '../types.js';

/**
 * Google Health API v4 — the successor to the Fitbit Web API (turned off 2 Nov 2026)
 * and the Google Fit REST API. Covers Fitbit trackers, Pixel Watch and data synced
 * into the user's Google Health account.
 *
 * Request/response shapes follow https://developers.google.com/health/reference/rest/v4.
 * int64 values are JSON strings (protobuf encoding), so every numeric read goes
 * through `num()`. Fields that vary between data types are read defensively.
 */
const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';
const API = 'https://health.googleapis.com/v4';

export const GOOGLE_HEALTH_SCOPES = [
  'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
  'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly',
  'https://www.googleapis.com/auth/googlehealth.sleep.readonly',
];

const MAX_PAGES = 40;
/** dailyRollUp accepts at most 90 days per request for these types. */
const ROLLUP_CHUNK_DAYS = 90;

interface GoogleTokenResponse {
  access_token: string;
  expires_in: number;
  refresh_token?: string;
  scope?: string;
}

type Json = Record<string, unknown>;

interface DataPointsPage {
  dataPoints?: Json[];
  nextPageToken?: string;
}

interface RollupPage {
  rollupDataPoints?: Json[];
  nextPageToken?: string;
}

interface CivilDate {
  year: number;
  month: number;
  day: number;
}

/** Daily totals pulled with dailyRollUp (list returns intervals without values for these). */
const ROLLUPS: {
  dataType: string;
  key: string;
  metric: string;
  unit: string;
  field: string;
  scale: number;
}[] = [
  { dataType: 'steps', key: 'steps', metric: 'steps', unit: 'count', field: 'countSum', scale: 1 },
  {
    dataType: 'distance',
    key: 'distance',
    metric: 'distance',
    unit: 'm',
    field: 'millimetersSum',
    scale: 0.001,
  },
];

/** Sample-type data read with list. */
const SAMPLE_LISTS: {
  dataType: string;
  key: string;
  filterName: string;
  metric: string;
  unit: string;
  fields: string[];
  scale?: number;
}[] = [
  {
    dataType: 'weight',
    key: 'weight',
    filterName: 'weight',
    metric: 'weight',
    unit: 'kg',
    fields: ['weightGrams'],
    scale: 0.001,
  },
  {
    dataType: 'body-fat',
    key: 'bodyFat',
    filterName: 'body_fat',
    metric: 'body_fat_percentage',
    unit: '%',
    fields: ['percentage'],
  },
  {
    dataType: 'oxygen-saturation',
    key: 'oxygenSaturation',
    filterName: 'oxygen_saturation',
    metric: 'blood_oxygen',
    unit: '%',
    fields: ['percentage'],
  },
  {
    dataType: 'heart-rate-variability',
    key: 'heartRateVariability',
    filterName: 'heart_rate_variability',
    metric: 'hrv_rmssd',
    unit: 'ms',
    fields: ['rootMeanSquareOfSuccessiveDifferencesMilliseconds', 'rmssdMilliseconds', 'rmssd'],
  },
];

/** Daily-summary types (one point per civil date). */
const DAILY_LISTS: {
  dataType: string;
  key: string;
  filterName: string;
  metric: string;
  unit: string;
  fields: string[];
}[] = [
  {
    dataType: 'daily-resting-heart-rate',
    key: 'dailyRestingHeartRate',
    filterName: 'daily_resting_heart_rate',
    metric: 'resting_heart_rate',
    unit: 'bpm',
    fields: ['beatsPerMinute', 'restingHeartRateBeatsPerMinute'],
  },
  {
    dataType: 'daily-respiratory-rate',
    key: 'dailyRespiratoryRate',
    filterName: 'daily_respiratory_rate',
    metric: 'respiratory_rate',
    unit: 'breaths/min',
    fields: ['breathsPerMinute', 'respiratoryRateBreathsPerMinute'],
  },
];

const SLEEP_STAGE_TYPES: Record<string, string> = {
  AWAKE: 'sleep_awake',
  WAKE: 'sleep_awake',
  RESTLESS: 'sleep_awake',
  LIGHT: 'sleep_light',
  DEEP: 'sleep_deep',
  REM: 'sleep_rem',
  ASLEEP: 'sleep_asleep',
};

export class GoogleHealthProvider implements CloudProvider {
  readonly id = 'google_health' as const;
  readonly displayName = 'Fitbit & Google Health';
  readonly description =
    'Fitbit trackers, Pixel Watch and other data in your Google Health account (replaces the retired Fitbit Web API and Google Fit API).';
  readonly dataTypes = [
    'steps',
    'distance',
    'weight',
    'body fat',
    'resting heart rate',
    'HRV',
    'SpO2',
    'sleep',
    'workouts',
  ] as const;
  readonly usesPkce = true;

  constructor(
    private readonly options: { clientId?: string; clientSecret?: string },
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.options.clientId && this.options.clientSecret);
  }

  authorizeUrl({
    state,
    redirectUri,
    codeChallenge,
  }: {
    state: string;
    redirectUri: string;
    codeChallenge?: string;
  }): string {
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      client_id: this.options.clientId ?? '',
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: GOOGLE_HEALTH_SCOPES.join(' '),
      access_type: 'offline',
      prompt: 'consent',
      include_granted_scopes: 'true',
      state,
      ...(codeChallenge ? { code_challenge: codeChallenge, code_challenge_method: 'S256' } : {}),
    }).toString();
    return url.toString();
  }

  async exchangeCode({
    code,
    redirectUri,
    codeVerifier,
  }: {
    code: string;
    redirectUri: string;
    codeVerifier?: string;
  }): Promise<ProviderConnectResult> {
    const token = await providerFetch<GoogleTokenResponse>(this.fetchFn, {
      provider: this.id,
      url: TOKEN_URL,
      form: {
        code,
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: codeVerifier,
      },
    });
    return { ...toTokens(token), externalUserId: null };
  }

  async refreshTokens(refreshToken: string): Promise<ProviderTokens> {
    const token = await providerFetch<GoogleTokenResponse>(this.fetchFn, {
      provider: this.id,
      url: TOKEN_URL,
      form: {
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      },
    });
    return toTokens(token);
  }

  async revoke({
    accessToken,
    refreshToken,
  }: {
    accessToken: string;
    refreshToken: string | null;
  }): Promise<void> {
    await providerFetch(this.fetchFn, {
      provider: this.id,
      url: REVOKE_URL,
      form: { token: refreshToken ?? accessToken },
    });
  }

  async fetchData(ctx: SyncContext): Promise<SyncResult> {
    const samples: SampleInput[] = [];
    const startDate = localDate(ctx.since, ctx.timeZone);
    const endDate = localDate(ctx.until, ctx.timeZone);

    for (const rollup of ROLLUPS) {
      for (const [from, to] of dateChunks(startDate, endDate, ROLLUP_CHUNK_DAYS)) {
        const points = await this.dailyRollUp(ctx.accessToken, rollup.dataType, from, to);
        for (const point of points) {
          const date = civilDateString(dig(point, 'civilStartTime', 'date'));
          const value = num(dig(point, rollup.key, rollup.field));
          if (!date || value === null) continue;
          const start = zonedMidnight(date, ctx.timeZone);
          samples.push({
            type: rollup.metric,
            value: value * rollup.scale,
            unit: rollup.unit,
            startTime: start,
            endTime: new Date(addDays(start, 1).getTime() - 1),
            sourcePlatform: 'google_health',
            sourceApp: 'google_health',
            externalId: `rollup:${rollup.dataType}:${date}`,
            metadata: { dailyTotal: true },
          });
        }
      }
    }

    for (const spec of SAMPLE_LISTS) {
      const filter = `${spec.filterName}.sample_time.physical_time >= "${ctx.since.toISOString()}" AND ${spec.filterName}.sample_time.physical_time < "${ctx.until.toISOString()}"`;
      for (const point of await this.list(ctx.accessToken, spec.dataType, filter)) {
        const body = (point[spec.key] ?? findPayload(point)) as Json | undefined;
        const time = parseTime(dig(body, 'sampleTime', 'physicalTime'));
        const value = firstNumber(body, spec.fields);
        if (!body || !time || value === null) continue;
        samples.push({
          type: spec.metric,
          value: value * (spec.scale ?? 1),
          unit: spec.unit,
          startTime: time,
          endTime: time,
          sourcePlatform: 'google_health',
          sourceApp: sourceApp(point),
          sourceDevice: sourceDevice(point),
          externalId: pointId(point) ?? `${spec.dataType}:${time.toISOString()}`,
        });
      }
    }

    // The API's filters only support the >= and < comparators.
    const dayAfterEnd = addDays(new Date(`${endDate}T00:00:00Z`), 1)
      .toISOString()
      .slice(0, 10);
    for (const spec of DAILY_LISTS) {
      const filter = `${spec.filterName}.date >= "${startDate}" AND ${spec.filterName}.date < "${dayAfterEnd}"`;
      for (const point of await this.list(ctx.accessToken, spec.dataType, filter)) {
        const body = (point[spec.key] ?? findPayload(point)) as Json | undefined;
        const date = civilDateString(dig(body, 'date'));
        const value = firstNumber(body, spec.fields);
        if (!date || value === null) continue;
        const start = zonedMidnight(date, ctx.timeZone);
        samples.push({
          type: spec.metric,
          value,
          unit: spec.unit,
          startTime: start,
          endTime: start,
          sourcePlatform: 'google_health',
          sourceApp: sourceApp(point),
          sourceDevice: sourceDevice(point),
          externalId: pointId(point) ?? `${spec.dataType}:${date}`,
          metadata: { daily: true },
        });
      }
    }

    const civil = (d: Date) => localDateTime(d, ctx.timeZone);
    const sleepFilter = `sleep.interval.civil_end_time >= "${civil(ctx.since)}" AND sleep.interval.civil_end_time < "${civil(ctx.until)}"`;
    for (const point of await this.list(ctx.accessToken, 'sleep', sleepFilter)) {
      samples.push(...mapGoogleSleep(point));
    }

    const workouts: WorkoutInput[] = [];
    const exerciseFilter = `exercise.interval.civil_start_time >= "${civil(ctx.since)}" AND exercise.interval.civil_start_time < "${civil(ctx.until)}"`;
    for (const point of await this.list(ctx.accessToken, 'exercise', exerciseFilter)) {
      const workout = mapGoogleExercise(point);
      if (workout) workouts.push(workout);
    }

    return { samples, workouts };
  }

  private async list(accessToken: string, dataType: string, filter: string): Promise<Json[]> {
    const out: Json[] = [];
    let pageToken: string | undefined;
    const pageSize = dataType === 'sleep' || dataType === 'exercise' ? 25 : 1000;
    for (let page = 0; page < MAX_PAGES; page++) {
      const response = await providerFetch<DataPointsPage>(this.fetchFn, {
        provider: this.id,
        url: `${API}/users/me/dataTypes/${dataType}/dataPoints`,
        accessToken,
        query: { filter, pageSize, pageToken },
      });
      out.push(...(response.dataPoints ?? []));
      if (!response.nextPageToken) break;
      pageToken = response.nextPageToken;
    }
    return out;
  }

  private async dailyRollUp(
    accessToken: string,
    dataType: string,
    from: string,
    toInclusive: string,
  ): Promise<Json[]> {
    const out: Json[] = [];
    let pageToken: string | undefined;
    const end = new Date(`${toInclusive}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1); // range is closed-open
    for (let page = 0; page < MAX_PAGES; page++) {
      const response = await providerFetch<RollupPage>(this.fetchFn, {
        provider: this.id,
        url: `${API}/users/me/dataTypes/${dataType}/dataPoints:dailyRollUp`,
        accessToken,
        json: {
          range: {
            start: { date: toCivilDate(from) },
            end: { date: toCivilDate(end.toISOString().slice(0, 10)) },
          },
          windowSizeDays: 1,
          ...(pageToken ? { pageToken } : {}),
        },
      });
      out.push(...(response.rollupDataPoints ?? []));
      if (!response.nextPageToken) break;
      pageToken = response.nextPageToken;
    }
    return out;
  }
}

function toTokens(token: GoogleTokenResponse): ProviderTokens {
  return {
    accessToken: token.access_token,
    refreshToken: token.refresh_token ?? null,
    expiresAt: new Date(Date.now() + token.expires_in * 1000),
    scopes: token.scope ?? null,
  };
}

export function mapGoogleSleep(point: Json): SampleInput[] {
  const sleep = point.sleep as Json | undefined;
  const start = parseTime(dig(sleep, 'interval', 'startTime'));
  const end = parseTime(dig(sleep, 'interval', 'endTime'));
  if (!sleep || !start || !end) return [];
  const id = pointId(point) ?? `sleep:${start.toISOString()}`;
  const summary = (sleep.summary ?? {}) as Json;
  const minutes = new Map<string, number>();

  const stages = Array.isArray(summary.stagesSummary) ? (summary.stagesSummary as Json[]) : [];
  for (const stage of stages) {
    const type = SLEEP_STAGE_TYPES[String(stage.type ?? '').toUpperCase()];
    const value = num(stage.minutes);
    if (type && value !== null) minutes.set(type, (minutes.get(type) ?? 0) + value);
  }
  if (![...minutes.keys()].some((t) => t !== 'sleep_awake')) {
    const asleep = num(summary.minutesAsleep);
    if (asleep !== null) minutes.set('sleep_asleep', asleep);
  }
  const inBed = num(summary.minutesInSleepPeriod);
  if (inBed !== null) minutes.set('sleep_in_bed', inBed);

  return [...minutes.entries()]
    .filter(([, value]) => value > 0)
    .map(([type, value]) => ({
      type,
      value,
      unit: 'min',
      startTime: start,
      endTime: end,
      sourcePlatform: 'google_health',
      sourceApp: sourceApp(point),
      sourceDevice: sourceDevice(point),
      externalId: `${id}:${type}`,
      metadata: { sessionSummary: true },
    }));
}

export function mapGoogleExercise(point: Json): WorkoutInput | null {
  const exercise = point.exercise as Json | undefined;
  const start = parseTime(dig(exercise, 'interval', 'startTime'));
  const end = parseTime(dig(exercise, 'interval', 'endTime'));
  if (!exercise || !start || !end) return null;
  const metrics = (exercise.metricsSummary ?? {}) as Json;
  const type = typeof exercise.exerciseType === 'string' ? exercise.exerciseType : undefined;
  const distanceMm = num(metrics.distanceMillimeters);
  return {
    sourcePlatform: 'google_health',
    sourceApp: sourceApp(point),
    externalId: pointId(point) ?? `exercise:${start.toISOString()}`,
    activityType: fromEnumName(type),
    name: typeof exercise.displayName === 'string' ? exercise.displayName : null,
    startTime: start,
    endTime: end,
    durationSeconds:
      parseDuration(exercise.activeDuration) ?? Math.round((end.getTime() - start.getTime()) / 1000),
    distanceMeters: distanceMm !== null ? distanceMm / 1000 : null,
    energyKcal: num(metrics.caloriesKcal),
    avgHeartRate: num(metrics.averageHeartRateBeatsPerMinute),
    maxHeartRate: num(metrics.maxHeartRateBeatsPerMinute),
    elevationGainMeters: null,
    metadata: { exerciseType: type ?? null, device: sourceDevice(point) },
  };
}

// ---------------------------------------------------------------- helpers

function dig(value: unknown, ...path: string[]): unknown {
  let current = value;
  for (const key of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Json)[key];
  }
  return current;
}

/** Parses protobuf-JSON numbers, which arrive as numbers or (for int64) strings. */
export function num(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function firstNumber(body: Json | undefined, fields: string[]): number | null {
  if (!body) return null;
  for (const field of fields) {
    const value = num(body[field]);
    if (value !== null) return value;
  }
  return null;
}

function findPayload(point: Json): Json | undefined {
  for (const [key, value] of Object.entries(point)) {
    if (key !== 'name' && key !== 'dataSource' && value && typeof value === 'object') return value as Json;
  }
  return undefined;
}

function parseTime(value: unknown): Date | null {
  if (typeof value !== 'string') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseDuration(value: unknown): number | null {
  if (typeof value !== 'string' || !value.endsWith('s')) return null;
  return num(value.slice(0, -1));
}

function civilDateString(value: unknown): string | null {
  const d = value as Partial<CivilDate> | undefined;
  if (!d || !d.year || !d.month || !d.day) return null;
  return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
}

function toCivilDate(date: string): CivilDate {
  const [year, month, day] = date.split('-').map(Number);
  return { year: year!, month: month!, day: day! };
}

function pointId(point: Json): string | null {
  return typeof point.name === 'string' ? (point.name.split('/').at(-1) ?? null) : null;
}

function sourceDevice(point: Json): string | null {
  const name = dig(point, 'dataSource', 'device', 'displayName');
  return typeof name === 'string' ? name : null;
}

function sourceApp(point: Json): string {
  const pkg = dig(point, 'dataSource', 'application', 'packageName');
  if (typeof pkg === 'string' && pkg) return pkg;
  const platform = dig(point, 'dataSource', 'platform');
  return typeof platform === 'string' && platform ? platform.toLowerCase() : 'google_health';
}

function localDateTime(instant: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}:${get('second')}`;
}

/** Splits an inclusive date range into inclusive chunks of at most `size` days. */
export function dateChunks(from: string, to: string, size: number): [string, string][] {
  const chunks: [string, string][] = [];
  const cursor = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (cursor <= end) {
    const chunkEnd = new Date(Math.min(addDays(cursor, size - 1).getTime(), end.getTime()));
    chunks.push([cursor.toISOString().slice(0, 10), chunkEnd.toISOString().slice(0, 10)]);
    cursor.setTime(addDays(chunkEnd, 1).getTime());
  }
  return chunks;
}
