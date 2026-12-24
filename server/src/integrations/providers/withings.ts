import { ProviderAuthError, ProviderRequestError } from '../../lib/errors.js';
import { providerFetch, type FetchFn } from '../../lib/http.js';
import { addDays, toUnixSeconds, ymd, zonedMidnight } from '../../lib/time.js';
import type { SampleInput } from '../../health/health-service.js';
import type {
  CloudProvider,
  ProviderConnectResult,
  ProviderTokens,
  SyncContext,
  SyncResult,
} from '../types.js';

const AUTHORIZE_URL = 'https://account.withings.com/oauth2_user/authorize2';
const API = 'https://wbsapi.withings.net';

/** Withings measure type -> canonical metric type. https://developer.withings.com/api-reference#tag/measure */
export const WITHINGS_MEASURE_TYPES: Record<number, string> = {
  1: 'weight',
  4: 'height',
  5: 'lean_body_mass',
  6: 'body_fat_percentage',
  9: 'blood_pressure_diastolic',
  10: 'blood_pressure_systolic',
  11: 'heart_rate',
  54: 'blood_oxygen',
  71: 'body_temperature',
  76: 'muscle_mass',
  77: 'body_water_mass',
  88: 'bone_mass',
  123: 'vo2_max',
  170: 'visceral_fat',
  226: 'basal_metabolic_rate',
};

const UNITS: Record<string, string> = {
  weight: 'kg',
  height: 'm',
  lean_body_mass: 'kg',
  body_fat_percentage: '%',
  blood_pressure_diastolic: 'mmHg',
  blood_pressure_systolic: 'mmHg',
  heart_rate: 'bpm',
  blood_oxygen: '%',
  body_temperature: 'degC',
  muscle_mass: 'kg',
  body_water_mass: 'kg',
  bone_mass: 'kg',
  vo2_max: 'mL/kg/min',
  visceral_fat: 'index',
  basal_metabolic_rate: 'kcal/day',
};

/** Notification categories: 1 weight/body comp, 4 BP/pulse/SpO2, 16 activity, 44 sleep. */
const NOTIFY_APPLIS = [1, 4, 16, 44];
const AUTH_ERROR_STATUSES = new Set([100, 101, 102, 200, 401]);
const MAX_PAGES = 50;

interface WithingsEnvelope<T> {
  status: number;
  body: T;
  error?: string;
}

interface WithingsTokenBody {
  userid: string | number;
  access_token: string;
  refresh_token: string;
  expires_in: number;
  scope?: string;
}

export interface WithingsMeasureGroup {
  grpid: number;
  attrib: number;
  date: number;
  category: number;
  deviceid?: string | null;
  model?: string | null;
  measures: { value: number; type: number; unit: number }[];
}

export interface WithingsActivity {
  date: string;
  timezone?: string;
  steps?: number;
  distance?: number;
  calories?: number;
  totalcalories?: number;
}

export interface WithingsSleepSeries {
  id: number;
  startdate: number;
  enddate: number;
  data: {
    total_timeinbed?: number;
    total_sleep_time?: number;
    lightsleepduration?: number;
    deepsleepduration?: number;
    remsleepduration?: number;
    wakeupduration?: number;
  };
}

export class WithingsProvider implements CloudProvider {
  readonly id = 'withings' as const;
  readonly displayName = 'Withings';
  readonly description =
    'Smart scales (Body+, Body Comp, Body Scan), blood pressure monitors, sleep analyzers and watches.';
  readonly dataTypes = [
    'weight',
    'body composition',
    'blood pressure',
    'heart rate',
    'SpO2',
    'steps',
    'sleep',
  ] as const;
  readonly usesPkce = false;

  constructor(
    private readonly options: { clientId?: string; clientSecret?: string },
    private readonly fetchFn: FetchFn = fetch,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.options.clientId && this.options.clientSecret);
  }

  authorizeUrl({ state, redirectUri }: { state: string; redirectUri: string }): string {
    const url = new URL(AUTHORIZE_URL);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.options.clientId ?? '',
      scope: 'user.info,user.metrics,user.activity',
      redirect_uri: redirectUri,
      state,
    }).toString();
    return url.toString();
  }

  async exchangeCode({
    code,
    redirectUri,
  }: {
    code: string;
    redirectUri: string;
  }): Promise<ProviderConnectResult> {
    // Withings authorization codes expire after ~30 seconds, so this runs inline in the callback.
    const body = await this.call<WithingsTokenBody>('/v2/oauth2', {
      action: 'requesttoken',
      grant_type: 'authorization_code',
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      code,
      redirect_uri: redirectUri,
    });
    return { ...toTokens(body), externalUserId: String(body.userid) };
  }

  async refreshTokens(refreshToken: string): Promise<ProviderTokens> {
    const body = await this.call<WithingsTokenBody>('/v2/oauth2', {
      action: 'requesttoken',
      grant_type: 'refresh_token',
      client_id: this.options.clientId,
      client_secret: this.options.clientSecret,
      refresh_token: refreshToken,
    });
    return toTokens(body);
  }

  async afterConnect({
    accessToken,
    webhookUrl,
  }: {
    accessToken: string;
    webhookUrl: string;
  }): Promise<void> {
    for (const appli of NOTIFY_APPLIS) {
      await this.call('/notify', { action: 'subscribe', callbackurl: webhookUrl, appli }, accessToken);
    }
  }

  async revoke({ accessToken }: { accessToken: string }): Promise<void> {
    // Withings has no token revocation endpoint; stop notifications so we no longer receive pings.
    for (const appli of NOTIFY_APPLIS) {
      await this.call('/notify', { action: 'list', appli }, accessToken)
        .then(async (body) => {
          const profiles = (body as { profiles?: { callbackurl: string }[] }).profiles ?? [];
          for (const profile of profiles) {
            await this.call(
              '/notify',
              { action: 'revoke', callbackurl: profile.callbackurl, appli },
              accessToken,
            );
          }
        })
        .catch(() => undefined);
    }
  }

  async fetchData(ctx: SyncContext): Promise<SyncResult> {
    const [measures, activities, sleep] = await Promise.all([
      this.fetchMeasures(ctx),
      this.fetchActivity(ctx),
      this.fetchSleep(ctx),
    ]);
    return {
      samples: [
        ...measures.flatMap(mapMeasureGroup),
        ...activities.flatMap((a) => mapActivity(a, ctx.timeZone)),
        ...sleep.flatMap(mapSleep),
      ],
      workouts: [],
    };
  }

  private async fetchMeasures(ctx: SyncContext): Promise<WithingsMeasureGroup[]> {
    const groups: WithingsMeasureGroup[] = [];
    let offset: number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.call<{ measuregrps: WithingsMeasureGroup[]; more?: number; offset?: number }>(
        '/measure',
        {
          action: 'getmeas',
          meastypes: Object.keys(WITHINGS_MEASURE_TYPES).join(','),
          category: 1,
          startdate: toUnixSeconds(ctx.since),
          enddate: toUnixSeconds(ctx.until),
          offset,
        },
        ctx.accessToken,
      );
      groups.push(...(body.measuregrps ?? []));
      if (!body.more || !body.offset) break;
      offset = body.offset;
    }
    return groups;
  }

  private async fetchActivity(ctx: SyncContext): Promise<WithingsActivity[]> {
    const activities: WithingsActivity[] = [];
    let offset: number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.call<{ activities: WithingsActivity[]; more?: boolean; offset?: number }>(
        '/v2/measure',
        {
          action: 'getactivity',
          startdateymd: ymd(addDays(ctx.since, -1)),
          enddateymd: ymd(addDays(ctx.until, 1)),
          data_fields: 'steps,distance,calories,totalcalories',
          offset,
        },
        ctx.accessToken,
      );
      activities.push(...(body.activities ?? []));
      if (!body.more || !body.offset) break;
      offset = body.offset;
    }
    return activities;
  }

  private async fetchSleep(ctx: SyncContext): Promise<WithingsSleepSeries[]> {
    const series: WithingsSleepSeries[] = [];
    let offset: number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.call<{ series: WithingsSleepSeries[]; more?: boolean; offset?: number }>(
        '/v2/sleep',
        {
          action: 'getsummary',
          startdateymd: ymd(addDays(ctx.since, -1)),
          enddateymd: ymd(addDays(ctx.until, 1)),
          data_fields:
            'total_timeinbed,total_sleep_time,lightsleepduration,deepsleepduration,remsleepduration,wakeupduration',
          offset,
        },
        ctx.accessToken,
      );
      series.push(...(body.series ?? []));
      if (!body.more || !body.offset) break;
      offset = body.offset;
    }
    return series;
  }

  /** Withings answers HTTP 200 with a status code in the body; non-zero means failure. */
  private async call<T>(
    path: string,
    form: Record<string, string | number | undefined>,
    accessToken?: string,
  ): Promise<T> {
    const envelope = await providerFetch<WithingsEnvelope<T>>(this.fetchFn, {
      provider: this.id,
      url: `${API}${path}`,
      form,
      accessToken,
    });
    if (envelope.status === 0) return envelope.body;
    const message = `Withings ${String(form.action)} failed with status ${envelope.status}${envelope.error ? `: ${envelope.error}` : ''}`;
    if (AUTH_ERROR_STATUSES.has(envelope.status)) throw new ProviderAuthError(this.id, message);
    throw new ProviderRequestError(
      this.id,
      envelope.status === 601 ? 429 : 502,
      message,
      envelope.status === 601 ? 60 : undefined,
    );
  }
}

function toTokens(body: WithingsTokenBody): ProviderTokens {
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresAt: new Date(Date.now() + body.expires_in * 1000),
    scopes: body.scope ?? null,
  };
}

export function mapMeasureGroup(group: WithingsMeasureGroup): SampleInput[] {
  const time = new Date(group.date * 1000);
  const samples: SampleInput[] = [];
  for (const measure of group.measures) {
    const type = WITHINGS_MEASURE_TYPES[measure.type];
    if (!type) continue;
    let value = measure.value * 10 ** measure.unit;
    if (type === 'height' && value > 3) value = value / 100; // defensive: centimetres reported as metres
    samples.push({
      type,
      value,
      unit: UNITS[type]!,
      startTime: time,
      endTime: time,
      sourcePlatform: 'withings',
      sourceApp: 'withings',
      sourceDevice: group.model ?? group.deviceid ?? null,
      externalId: `meas:${group.grpid}:${measure.type}`,
      // attrib 0 = measured by a device, 2 = entered manually, 4/7 = ambiguous/estimated.
      metadata: { attrib: group.attrib, category: group.category },
    });
  }
  return samples;
}

export function mapActivity(activity: WithingsActivity, fallbackTimeZone: string): SampleInput[] {
  const tz = activity.timezone || fallbackTimeZone;
  const start = zonedMidnight(activity.date, tz);
  const end = new Date(
    zonedMidnight(ymd(addDays(new Date(`${activity.date}T00:00:00Z`), 1)), tz).getTime() - 1,
  );
  const base = {
    startTime: start,
    endTime: end,
    sourcePlatform: 'withings',
    sourceApp: 'withings',
    metadata: { dailyTotal: true },
  };
  const samples: SampleInput[] = [];
  if (activity.steps !== undefined) {
    samples.push({
      ...base,
      type: 'steps',
      value: activity.steps,
      unit: 'count',
      externalId: `activity:${activity.date}:steps`,
    });
  }
  if (activity.distance !== undefined) {
    samples.push({
      ...base,
      type: 'distance',
      value: activity.distance,
      unit: 'm',
      externalId: `activity:${activity.date}:distance`,
    });
  }
  if (activity.calories !== undefined) {
    samples.push({
      ...base,
      type: 'active_energy',
      value: activity.calories,
      unit: 'kcal',
      externalId: `activity:${activity.date}:calories`,
    });
  }
  return samples;
}

export function mapSleep(series: WithingsSleepSeries): SampleInput[] {
  const start = new Date(series.startdate * 1000);
  const end = new Date(series.enddate * 1000);
  const stages: [string, number | undefined][] = [
    ['sleep_in_bed', series.data.total_timeinbed],
    ['sleep_light', series.data.lightsleepduration],
    ['sleep_deep', series.data.deepsleepduration],
    ['sleep_rem', series.data.remsleepduration],
    ['sleep_awake', series.data.wakeupduration],
  ];
  // Devices without stage detection only report a total.
  const hasStages = stages.slice(1, 4).some(([, seconds]) => (seconds ?? 0) > 0);
  if (!hasStages && series.data.total_sleep_time) stages.push(['sleep_asleep', series.data.total_sleep_time]);

  return stages
    .filter(([, seconds]) => seconds !== undefined && seconds > 0)
    .map(([type, seconds]) => ({
      type,
      value: seconds! / 60,
      unit: 'min',
      startTime: start,
      endTime: end,
      sourcePlatform: 'withings',
      sourceApp: 'withings',
      externalId: `sleep:${series.id}:${type}`,
      metadata: { sessionSummary: true },
    }));
}
