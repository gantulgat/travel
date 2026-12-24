import type { FastifyBaseLogger } from 'fastify';
import { jwtVerify, type JWTPayload, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';
import type { AppServices } from '../app.js';
import { AppError, badRequest } from '../lib/errors.js';
import { eraseAccount } from '../users/account-erasure.js';
import { APPLE_ISSUER } from './id-token-verifier.js';

const appleEvent = z.object({
  type: z.string(),
  sub: z.string().min(1),
  email: z.string().optional(),
  is_private_email: z.union([z.boolean(), z.string()]).optional(),
  event_time: z.number().optional(),
});

export type AppleNotificationEvent = z.infer<typeof appleEvent>;

type Deps = Pick<AppServices, 'users' | 'tokens' | 'appleTokens' | 'audit' | 'integrations'> & {
  jwks: JWTVerifyGetKey;
  /** Accepted audiences: the bundle IDs and Services ID notifications are sent for. */
  audiences: string[];
  logger: FastifyBaseLogger;
  clockToleranceSeconds?: number;
};

/**
 * Sign in with Apple server-to-server notifications. Apple POSTs { payload: <JWT> }
 * signed with its JWKS whenever a user changes email forwarding, stops using Apple ID
 * with the app, or deletes their Apple account.
 */
export class AppleNotificationHandler {
  constructor(private readonly deps: Deps) {}

  /** Verifies and applies one notification. Throws before any side effect if it is not genuine. */
  async handle(payload: string, context: { ip?: string; userAgent?: string }): Promise<void> {
    const event = await this.verify(payload);
    const identity = await this.deps.users.findIdentity('apple', event.sub);
    // Apple also notifies about people who never finished signing up or have already left.
    if (!identity) return;
    const userId = identity.user_id;

    switch (event.type) {
      case 'consent-revoked':
        // The user stopped using Apple ID with the app: sign them out everywhere, but keep the
        // identity so signing in with Apple again lands in the same account.
        await this.deps.appleTokens.revoke(identity);
        await this.deps.users.clearProviderRefreshToken(identity.id);
        await this.deps.tokens.revokeAllForUser(userId);
        await this.deps.audit.record(userId, 'auth.apple_consent_revoked', context);
        return;

      case 'account-deleted': {
        if ((await this.deps.users.countIdentities(userId)) <= 1) {
          // Apple was the only way into this account, so nobody can ever reach it again.
          await eraseAccount(this.deps, userId, {
            context,
            logger: this.deps.logger,
            reason: 'apple_account_deleted',
          });
          return;
        }
        await this.deps.appleTokens.revoke(identity);
        await this.deps.tokens.revokeAllForUser(userId);
        await this.deps.users.deleteIdentity(identity.id);
        await this.deps.audit.record(userId, 'auth.apple_account_deleted', context);
        return;
      }

      case 'email-enabled':
        if (event.email) await this.deps.users.updateIdentityEmail(identity.id, event.email);
        await this.deps.audit.record(userId, 'auth.apple_email_enabled', context);
        return;

      case 'email-disabled':
        await this.deps.audit.record(userId, 'auth.apple_email_disabled', context);
        return;

      default:
        this.deps.logger.info({ type: event.type }, 'ignoring unknown Apple notification type');
    }
  }

  async verify(payload: string): Promise<AppleNotificationEvent> {
    if (this.deps.audiences.length === 0) {
      throw new AppError(
        503,
        'provider_not_configured',
        'Sign in with Apple is not configured on this server',
      );
    }
    let claims: JWTPayload;
    try {
      ({ payload: claims } = await jwtVerify(payload, this.deps.jwks, {
        issuer: APPLE_ISSUER,
        audience: this.deps.audiences,
        algorithms: ['RS256'],
        clockTolerance: this.deps.clockToleranceSeconds ?? 60,
      }));
    } catch (error) {
      throw badRequest(`Invalid Apple notification: ${(error as Error).message}`);
    }
    // Apple sends `events` as a JSON-encoded string; accept an object as well.
    let events: unknown = claims.events;
    if (typeof events === 'string') {
      try {
        events = JSON.parse(events);
      } catch {
        throw badRequest('Apple notification events claim is not valid JSON');
      }
    }
    const parsed = appleEvent.safeParse(events);
    if (!parsed.success) throw badRequest('Apple notification has no usable events claim');
    return parsed.data;
  }
}
