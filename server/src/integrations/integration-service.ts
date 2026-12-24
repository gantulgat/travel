import type { FastifyBaseLogger } from 'fastify';
import type { Config } from '../config.js';
import type { DB } from '../db/database.js';
import type { IntegrationConnection } from '../db/schema.js';
import type { AuditLog } from '../audit/audit-log.js';
import type { HealthService } from '../health/health-service.js';
import type { WorkoutService } from '../workouts/workout-service.js';
import { AppError, badRequest, notFound, ProviderAuthError } from '../lib/errors.js';
import { pkceChallenge, randomToken, type TokenCipher } from '../lib/crypto.js';
import { addDays } from '../lib/time.js';
import { JOBS, type JobQueue } from '../jobs/job-queue.js';
import type { ProviderRegistry } from './registry.js';
import { StravaProvider } from './providers/strava.js';
import { PROVIDER_IDS, type CloudProvider, type ProviderId, type ProviderTokens } from './types.js';

const STATE_TTL_MS = 10 * 60 * 1000;
/** Re-read this much history on every sync so late-arriving / edited data is picked up. */
const SYNC_OVERLAP_DAYS = 2;
/** Refresh access tokens that expire within this window. */
const REFRESH_SKEW_MS = 2 * 60 * 1000;

export interface StravaWebhookEvent {
  object_type: 'activity' | 'athlete';
  object_id: number;
  aspect_type: 'create' | 'update' | 'delete';
  owner_id: number;
  subscription_id?: number;
  updates?: Record<string, string>;
}

export type CallbackOutcome =
  { kind: 'redirect'; location: string } | { kind: 'error_page'; message: string };

interface Deps {
  config: Config;
  db: DB;
  providers: ProviderRegistry;
  cipher: TokenCipher;
  jobs: JobQueue;
  health: HealthService;
  workouts: WorkoutService;
  audit: AuditLog;
  logger: FastifyBaseLogger;
  now?: () => Date;
}

export class IntegrationService {
  private readonly now: () => Date;

  constructor(private readonly deps: Deps) {
    this.now = deps.now ?? (() => new Date());
  }

  provider(id: string): CloudProvider {
    if (!(PROVIDER_IDS as readonly string[]).includes(id)) throw notFound(`Unknown integration "${id}"`);
    const provider = this.deps.providers.get(id as ProviderId);
    if (!provider) throw notFound(`Unknown integration "${id}"`);
    return provider;
  }

  callbackUrl(providerId: string): string {
    return new URL(`/v1/integrations/${providerId}/callback`, this.deps.config.PUBLIC_BASE_URL).toString();
  }

  async catalog(userId: string) {
    const connections = await this.deps.db
      .selectFrom('integration_connections')
      .selectAll()
      .where('user_id', '=', userId)
      .execute();
    return [...this.deps.providers.values()].map((provider) => {
      const connection = connections.find((c) => c.provider === provider.id);
      return {
        id: provider.id,
        displayName: provider.displayName,
        description: provider.description,
        dataTypes: [...provider.dataTypes],
        configured: provider.isConfigured(),
        connection: connection ? serializeConnection(connection) : null,
      };
    });
  }

  async startAuthorization(
    userId: string,
    providerId: string,
    appRedirectUri: string,
  ): Promise<{ authorizeUrl: string }> {
    const provider = this.provider(providerId);
    if (!provider.isConfigured()) {
      throw new AppError(
        503,
        'provider_not_configured',
        `${provider.displayName} is not configured on this server`,
      );
    }
    if (!this.deps.config.APP_REDIRECT_URIS.includes(appRedirectUri)) {
      throw badRequest('appRedirectUri is not in the server allow-list (APP_REDIRECT_URIS)');
    }
    const state = randomToken();
    const codeVerifier = provider.usesPkce ? randomToken(48) : null;
    await this.deps.db
      .insertInto('oauth_states')
      .values({
        state,
        user_id: userId,
        provider: provider.id,
        code_verifier: codeVerifier,
        app_redirect_uri: appRedirectUri,
        expires_at: new Date(this.now().getTime() + STATE_TTL_MS),
      })
      .execute();
    return {
      authorizeUrl: provider.authorizeUrl({
        state,
        redirectUri: this.callbackUrl(provider.id),
        codeChallenge: codeVerifier ? pkceChallenge(codeVerifier) : undefined,
      }),
    };
  }

  /** Handles the provider's redirect back to the server, then bounces the browser to the app. */
  async handleCallback(
    providerId: string,
    query: Record<string, string | undefined>,
    context: { ip?: string; userAgent?: string },
  ): Promise<CallbackOutcome> {
    const provider = this.provider(providerId);
    if (!query.state) return { kind: 'error_page', message: 'Missing state parameter.' };

    const stored = await this.deps.db
      .deleteFrom('oauth_states')
      .where('state', '=', query.state)
      .where('provider', '=', provider.id)
      .returningAll()
      .executeTakeFirst();
    if (!stored || stored.expires_at.getTime() < this.now().getTime()) {
      return {
        kind: 'error_page',
        message: 'This sign-in link has expired. Please return to the app and try again.',
      };
    }
    const back = (status: 'success' | 'error', reason?: string) => {
      const url = new URL(stored.app_redirect_uri);
      url.searchParams.set('provider', provider.id);
      url.searchParams.set('status', status);
      if (reason) url.searchParams.set('reason', reason);
      return { kind: 'redirect' as const, location: url.toString() };
    };

    if (query.error || !query.code) return back('error', query.error ?? 'missing_code');

    try {
      const result = await provider.exchangeCode({
        code: query.code,
        redirectUri: this.callbackUrl(provider.id),
        codeVerifier: stored.code_verifier ?? undefined,
        callbackParams: query,
      });
      const existing = await this.deps.db
        .selectFrom('integration_connections')
        .select(['external_user_id'])
        .where('user_id', '=', stored.user_id)
        .where('provider', '=', provider.id)
        .executeTakeFirst();
      const sameAccount = existing && existing.external_user_id === result.externalUserId;

      const connection = await this.deps.db
        .insertInto('integration_connections')
        .values({
          user_id: stored.user_id,
          provider: provider.id,
          external_user_id: result.externalUserId,
          access_token_enc: this.deps.cipher.encrypt(result.accessToken),
          refresh_token_enc: result.refreshToken ? this.deps.cipher.encrypt(result.refreshToken) : null,
          token_expires_at: result.expiresAt,
          scopes: result.scopes,
          status: 'active',
        })
        .onConflict((oc) =>
          oc.constraint('integration_connections_user_provider_key').doUpdateSet({
            external_user_id: result.externalUserId,
            access_token_enc: this.deps.cipher.encrypt(result.accessToken),
            refresh_token_enc: result.refreshToken ? this.deps.cipher.encrypt(result.refreshToken) : null,
            token_expires_at: result.expiresAt,
            scopes: result.scopes,
            status: 'active',
            last_error: null,
            // A different provider account means the stored cursor no longer applies.
            ...(sameAccount ? {} : { last_sync_cursor: null }),
            updated_at: this.now(),
          }),
        )
        .returning(['id'])
        .executeTakeFirstOrThrow();

      if (provider.afterConnect) {
        await provider
          .afterConnect({
            accessToken: result.accessToken,
            externalUserId: result.externalUserId,
            webhookUrl: new URL(`/webhooks/${provider.id}`, this.deps.config.PUBLIC_BASE_URL).toString(),
          })
          .catch((error: unknown) =>
            this.deps.logger.warn(
              { err: error, provider: provider.id },
              'post-connect hook failed (webhooks not registered)',
            ),
          );
      }
      await this.deps.jobs.send(
        JOBS.syncConnection,
        { connectionId: connection.id },
        { singletonKey: connection.id },
      );
      await this.deps.audit.record(stored.user_id, 'integration.connected', context, {
        provider: provider.id,
      });
      return back('success');
    } catch (error) {
      this.deps.logger.error({ err: error, provider: provider.id }, 'OAuth code exchange failed');
      return back('error', 'exchange_failed');
    }
  }

  async disconnect(
    userId: string,
    providerId: string,
    options: { purge: boolean; ip?: string; userAgent?: string },
  ) {
    const provider = this.provider(providerId);
    const connection = await this.findConnection(userId, provider.id);
    if (!connection) throw notFound(`${provider.displayName} is not connected`);
    if (provider.revoke) {
      await provider
        .revoke({
          accessToken: this.deps.cipher.decrypt(connection.access_token_enc),
          refreshToken: connection.refresh_token_enc
            ? this.deps.cipher.decrypt(connection.refresh_token_enc)
            : null,
        })
        .catch((error: unknown) =>
          this.deps.logger.warn({ err: error, provider: provider.id }, 'token revocation failed'),
        );
    }
    await this.deps.db.deleteFrom('integration_connections').where('id', '=', connection.id).execute();
    let deletedSamples = 0;
    let deletedWorkouts = 0;
    if (options.purge) {
      deletedSamples = await this.deps.health.deleteBySource(userId, provider.id);
      deletedWorkouts = await this.deps.workouts.deleteBySource(userId, provider.id);
    }
    await this.deps.audit.record(userId, 'integration.disconnected', options, {
      provider: provider.id,
      purge: options.purge,
    });
    return { deletedSamples, deletedWorkouts };
  }

  async requestSync(userId: string, providerId: string): Promise<void> {
    const provider = this.provider(providerId);
    const connection = await this.findConnection(userId, provider.id);
    if (!connection) throw notFound(`${provider.displayName} is not connected`);
    await this.deps.jobs.send(
      JOBS.syncConnection,
      { connectionId: connection.id },
      { singletonKey: connection.id },
    );
  }

  async enqueueAllActive(): Promise<number> {
    const rows = await this.deps.db
      .selectFrom('integration_connections')
      .select(['id'])
      .where('status', '!=', 'reauth_required')
      .execute();
    for (const row of rows) {
      await this.deps.jobs.send(JOBS.syncConnection, { connectionId: row.id }, { singletonKey: row.id });
    }
    return rows.length;
  }

  /** Worker entry point: pull new data for one connection and store it. */
  async syncConnection(connectionId: string): Promise<{ samples: number; workouts: number } | null> {
    const connection = await this.deps.db
      .selectFrom('integration_connections')
      .selectAll()
      .where('id', '=', connectionId)
      .executeTakeFirst();
    if (!connection || connection.status === 'reauth_required') return null;
    const provider = this.provider(connection.provider);
    const user = await this.deps.db
      .selectFrom('users')
      .select(['preferences'])
      .where('id', '=', connection.user_id)
      .executeTakeFirstOrThrow();

    const until = this.now();
    const earliest = addDays(until, -this.deps.config.INITIAL_SYNC_DAYS);
    const since = connection.last_sync_cursor
      ? new Date(
          Math.max(addDays(connection.last_sync_cursor, -SYNC_OVERLAP_DAYS).getTime(), earliest.getTime()),
        )
      : earliest;

    try {
      const accessToken = await this.validAccessToken(connection, provider);
      const result = await provider.fetchData({
        accessToken,
        externalUserId: connection.external_user_id,
        since,
        until,
        timeZone: user.preferences?.timezone ?? 'UTC',
      });
      const ingest = await this.deps.health.ingestSamples(connection.user_id, result.samples);
      if (ingest.rejected.length > 0) {
        this.deps.logger.warn(
          { provider: provider.id, rejected: ingest.rejected.slice(0, 10), total: ingest.rejected.length },
          'provider samples rejected',
        );
      }
      const workouts = await this.deps.workouts.ingest(connection.user_id, result.workouts);
      await this.deps.db
        .updateTable('integration_connections')
        .set({
          last_sync_at: this.now(),
          last_sync_cursor: until,
          status: 'active',
          last_error: null,
          updated_at: this.now(),
        })
        .where('id', '=', connection.id)
        .execute();
      return { samples: ingest.accepted, workouts };
    } catch (error) {
      const auth = error instanceof ProviderAuthError;
      await this.deps.db
        .updateTable('integration_connections')
        .set({
          status: auth ? 'reauth_required' : 'error',
          last_error: (error as Error).message.slice(0, 500),
          updated_at: this.now(),
        })
        .where('id', '=', connection.id)
        .execute();
      if (auth) return null; // retrying will not help until the user reconnects
      throw error;
    }
  }

  async handleStravaEvent(event: StravaWebhookEvent): Promise<void> {
    const connection = await this.deps.db
      .selectFrom('integration_connections')
      .selectAll()
      .where('provider', '=', 'strava')
      .where('external_user_id', '=', String(event.owner_id))
      .executeTakeFirst();
    if (!connection) return;

    if (event.object_type === 'athlete') {
      if (event.updates?.authorized === 'false') {
        await this.deps.db.deleteFrom('integration_connections').where('id', '=', connection.id).execute();
        await this.deps.audit.record(
          connection.user_id,
          'integration.revoked_by_provider',
          {},
          { provider: 'strava' },
        );
      }
      return;
    }
    if (event.aspect_type === 'delete') {
      await this.deps.workouts.deleteByExternalId(connection.user_id, 'strava', String(event.object_id));
      return;
    }
    const provider = this.provider('strava');
    if (!(provider instanceof StravaProvider)) return;
    try {
      const accessToken = await this.validAccessToken(connection, provider);
      const workout = await provider.fetchActivity(accessToken, String(event.object_id));
      await this.deps.workouts.ingest(connection.user_id, [workout]);
    } catch (error) {
      if (error instanceof ProviderAuthError) {
        await this.deps.db
          .updateTable('integration_connections')
          .set({ status: 'reauth_required', last_error: error.message, updated_at: this.now() })
          .where('id', '=', connection.id)
          .execute();
        return;
      }
      throw error;
    }
  }

  async handleWithingsNotification(withingsUserId: string): Promise<void> {
    const connection = await this.deps.db
      .selectFrom('integration_connections')
      .select(['id'])
      .where('provider', '=', 'withings')
      .where('external_user_id', '=', withingsUserId)
      .executeTakeFirst();
    if (connection) {
      // Small delay lets Withings finish processing the measurement before we read it.
      await this.deps.jobs.send(
        JOBS.syncConnection,
        { connectionId: connection.id },
        { singletonKey: connection.id, startAfterSeconds: 30 },
      );
    }
  }

  async purgeExpiredStates(): Promise<number> {
    const result = await this.deps.db
      .deleteFrom('oauth_states')
      .where('expires_at', '<', this.now())
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  private async findConnection(userId: string, providerId: string) {
    return this.deps.db
      .selectFrom('integration_connections')
      .selectAll()
      .where('user_id', '=', userId)
      .where('provider', '=', providerId)
      .executeTakeFirst();
  }

  /** Returns a usable access token, refreshing (under a row lock) when it is about to expire. */
  private async validAccessToken(
    connection: IntegrationConnection,
    provider: CloudProvider,
  ): Promise<string> {
    if (!needsRefresh(connection, this.now())) return this.deps.cipher.decrypt(connection.access_token_enc);

    return this.deps.db.transaction().execute(async (trx) => {
      const locked = await trx
        .selectFrom('integration_connections')
        .selectAll()
        .where('id', '=', connection.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      // Another worker may have refreshed while we waited for the lock.
      if (!needsRefresh(locked, this.now())) return this.deps.cipher.decrypt(locked.access_token_enc);
      if (!locked.refresh_token_enc)
        throw new ProviderAuthError(provider.id, 'Access token expired and no refresh token');

      const tokens: ProviderTokens = await provider.refreshTokens(
        this.deps.cipher.decrypt(locked.refresh_token_enc),
      );
      await trx
        .updateTable('integration_connections')
        .set({
          access_token_enc: this.deps.cipher.encrypt(tokens.accessToken),
          ...(tokens.refreshToken
            ? { refresh_token_enc: this.deps.cipher.encrypt(tokens.refreshToken) }
            : {}),
          token_expires_at: tokens.expiresAt,
          ...(tokens.scopes ? { scopes: tokens.scopes } : {}),
          updated_at: this.now(),
        })
        .where('id', '=', locked.id)
        .execute();
      return tokens.accessToken;
    });
  }
}

function needsRefresh(connection: Pick<IntegrationConnection, 'token_expires_at'>, now: Date): boolean {
  return (
    connection.token_expires_at !== null &&
    connection.token_expires_at.getTime() - now.getTime() < REFRESH_SKEW_MS
  );
}

function serializeConnection(connection: IntegrationConnection) {
  return {
    status: connection.status,
    externalUserId: connection.external_user_id,
    scopes: connection.scopes,
    connectedAt: connection.created_at.toISOString(),
    lastSyncAt: connection.last_sync_at?.toISOString() ?? null,
    lastError: connection.last_error,
  };
}
