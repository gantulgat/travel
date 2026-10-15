import type { Config } from '../config.js';
import type { FetchFn } from '../lib/http.js';
import { GoogleHealthProvider } from './providers/google-health.js';
import { StravaProvider } from './providers/strava.js';
import { WithingsProvider } from './providers/withings.js';
import type { CloudProvider, ProviderId } from './types.js';

export type ProviderRegistry = ReadonlyMap<ProviderId, CloudProvider>;

export function createProviderRegistry(config: Config, fetchFn: FetchFn = fetch): ProviderRegistry {
  const providers: CloudProvider[] = [
    new StravaProvider(
      { clientId: config.STRAVA_CLIENT_ID, clientSecret: config.STRAVA_CLIENT_SECRET },
      fetchFn,
    ),
    new WithingsProvider(
      { clientId: config.WITHINGS_CLIENT_ID, clientSecret: config.WITHINGS_CLIENT_SECRET },
      fetchFn,
    ),
    new GoogleHealthProvider(
      { clientId: config.GOOGLE_HEALTH_CLIENT_ID, clientSecret: config.GOOGLE_HEALTH_CLIENT_SECRET },
      fetchFn,
    ),
  ];
  return new Map(providers.map((provider) => [provider.id, provider]));
}
