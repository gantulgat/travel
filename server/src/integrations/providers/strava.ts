import { providerFetch, type FetchFn } from '../../lib/http.js';
import { toUnixSeconds } from '../../lib/time.js';
import { fromStravaSportType } from '../../workouts/activity-types.js';
import type { WorkoutInput } from '../../workouts/workout-service.js';
import type {
  CloudProvider,
  ProviderConnectResult,
  ProviderTokens,
  SyncContext,
  SyncResult,
} from '../types.js';

const AUTHORIZE_URL = 'https://www.strava.com/oauth/authorize';
const TOKEN_URL = 'https://www.strava.com/oauth/token';
const DEAUTHORIZE_URL = 'https://www.strava.com/oauth/deauthorize';
const API = 'https://www.strava.com/api/v3';
const PAGE_SIZE = 100;
/** Keeps one sync well under Strava's default 100 requests / 15 min read limit. */
const MAX_PAGES_PER_SYNC = 20;

interface StravaTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  athlete?: { id: number };
}

export interface StravaActivity {
  id: number;
  name?: string;
  type?: string;
  sport_type?: string;
  start_date: string;
  timezone?: string;
  elapsed_time: number;
  moving_time?: number;
  distance?: number;
  total_elevation_gain?: number;
  average_heartrate?: number;
  max_heartrate?: number;
  kilojoules?: number;
  calories?: number;
  average_speed?: number;
  max_speed?: number;
  average_watts?: number;
  trainer?: boolean;
  commute?: boolean;
  manual?: boolean;
  device_name?: string;
}

export class StravaProvider implements CloudProvider {
  readonly id = 'strava' as const;
  readonly displayName = 'Strava';
  readonly description = 'Runs, rides, swims and every other activity you record on Strava.';
  readonly dataTypes = ['workouts'] as const;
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
      client_id: this.options.clientId ?? '',
      redirect_uri: redirectUri,
      response_type: 'code',
      approval_prompt: 'auto',
      scope: 'read,activity:read_all',
      state,
    }).toString();
    return url.toString();
  }

  async exchangeCode({
    code,
    callbackParams,
  }: {
    code: string;
    callbackParams: Record<string, string | undefined>;
  }): Promise<ProviderConnectResult> {
    const token = await providerFetch<StravaTokenResponse>(this.fetchFn, {
      provider: this.id,
      url: TOKEN_URL,
      form: {
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        code,
        grant_type: 'authorization_code',
      },
    });
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: new Date(token.expires_at * 1000),
      // Strava reports the scopes the athlete actually approved on the redirect, not in the token response.
      scopes: callbackParams.scope ?? null,
      externalUserId: token.athlete ? String(token.athlete.id) : null,
    };
  }

  async refreshTokens(refreshToken: string): Promise<ProviderTokens> {
    const token = await providerFetch<StravaTokenResponse>(this.fetchFn, {
      provider: this.id,
      url: TOKEN_URL,
      form: {
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      },
    });
    return {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: new Date(token.expires_at * 1000),
      scopes: null,
    };
  }

  async revoke({ accessToken }: { accessToken: string }): Promise<void> {
    await providerFetch(this.fetchFn, {
      provider: this.id,
      url: DEAUTHORIZE_URL,
      form: { access_token: accessToken },
    });
  }

  async fetchData(ctx: SyncContext): Promise<SyncResult> {
    const workouts: WorkoutInput[] = [];
    for (let page = 1; page <= MAX_PAGES_PER_SYNC; page++) {
      const activities = await providerFetch<StravaActivity[]>(this.fetchFn, {
        provider: this.id,
        url: `${API}/athlete/activities`,
        accessToken: ctx.accessToken,
        query: {
          after: toUnixSeconds(ctx.since),
          before: toUnixSeconds(ctx.until),
          page,
          per_page: PAGE_SIZE,
        },
      });
      workouts.push(...activities.map(mapStravaActivity));
      if (activities.length < PAGE_SIZE) break;
    }
    return { samples: [], workouts };
  }

  async fetchActivity(accessToken: string, activityId: string): Promise<WorkoutInput> {
    const activity = await providerFetch<StravaActivity>(this.fetchFn, {
      provider: this.id,
      url: `${API}/activities/${encodeURIComponent(activityId)}`,
      accessToken,
    });
    return mapStravaActivity(activity);
  }
}

export function mapStravaActivity(activity: StravaActivity): WorkoutInput {
  const start = new Date(activity.start_date);
  const end = new Date(start.getTime() + activity.elapsed_time * 1000);
  // Detailed activities include calories; summaries only have mechanical work (kJ ≈ kcal burned for cycling).
  const energy = activity.calories ?? activity.kilojoules ?? null;
  return {
    sourcePlatform: 'strava',
    sourceApp: 'strava',
    externalId: String(activity.id),
    activityType: fromStravaSportType(activity.sport_type ?? activity.type),
    name: activity.name ?? null,
    startTime: start,
    endTime: end,
    durationSeconds: activity.elapsed_time,
    distanceMeters: activity.distance ?? null,
    energyKcal: energy,
    avgHeartRate: activity.average_heartrate ?? null,
    maxHeartRate: activity.max_heartrate ?? null,
    elevationGainMeters: activity.total_elevation_gain ?? null,
    metadata: {
      sportType: activity.sport_type ?? activity.type ?? null,
      movingTimeSeconds: activity.moving_time ?? null,
      averageSpeed: activity.average_speed ?? null,
      maxSpeed: activity.max_speed ?? null,
      averageWatts: activity.average_watts ?? null,
      trainer: activity.trainer ?? null,
      commute: activity.commute ?? null,
      manual: activity.manual ?? null,
      deviceName: activity.device_name ?? null,
      energyEstimatedFromKilojoules: activity.calories === undefined && activity.kilojoules !== undefined,
    },
  };
}
