import type { SampleInput } from '../health/health-service.js';
import type { WorkoutInput } from '../workouts/workout-service.js';

export const PROVIDER_IDS = ['strava', 'withings', 'google_health'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export interface ProviderTokens {
  accessToken: string;
  /** null when the provider did not issue/rotate one (keep the stored token). */
  refreshToken: string | null;
  expiresAt: Date | null;
  scopes: string | null;
}

export interface ProviderConnectResult extends ProviderTokens {
  externalUserId: string | null;
}

export interface SyncContext {
  accessToken: string;
  externalUserId: string | null;
  since: Date;
  until: Date;
  /** User's IANA time zone, used to anchor providers that report civil (local) dates. */
  timeZone: string;
}

export interface SyncResult {
  samples: SampleInput[];
  workouts: WorkoutInput[];
}

/**
 * A cloud health service the server talks to directly with OAuth 2.0.
 * (Apple Health, Health Connect, Samsung Health and Bluetooth scales are read
 * on the phone by the mobile app and uploaded through /v1/health/samples.)
 */
export interface CloudProvider {
  readonly id: ProviderId;
  readonly displayName: string;
  readonly description: string;
  readonly dataTypes: readonly string[];
  readonly usesPkce: boolean;
  isConfigured(): boolean;
  authorizeUrl(params: { state: string; redirectUri: string; codeChallenge?: string }): string;
  exchangeCode(params: {
    code: string;
    redirectUri: string;
    codeVerifier?: string;
    callbackParams: Record<string, string | undefined>;
  }): Promise<ProviderConnectResult>;
  refreshTokens(refreshToken: string): Promise<ProviderTokens>;
  revoke?(tokens: { accessToken: string; refreshToken: string | null }): Promise<void>;
  fetchData(ctx: SyncContext): Promise<SyncResult>;
  /** Optional post-connect hook (e.g. register webhooks). Failures are logged, not fatal. */
  afterConnect?(ctx: {
    accessToken: string;
    externalUserId: string | null;
    webhookUrl: string;
  }): Promise<void>;
}
