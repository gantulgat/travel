import type { FastifyBaseLogger } from 'fastify';
import type { UserIdentity } from '../db/schema.js';
import type { TokenCipher } from '../lib/crypto.js';
import type { UserService } from '../users/user-service.js';
import type { AppleAuthClient } from './apple-client.js';
import type { VerifiedIdentity } from './id-token-verifier.js';

interface Deps {
  client: AppleAuthClient;
  users: UserService;
  cipher: TokenCipher;
  logger: FastifyBaseLogger;
}

/**
 * Keeps the Sign in with Apple refresh token of each Apple identity (encrypted) so it
 * can be revoked when the user deletes their account or unlinks Apple, as App Store
 * Review Guideline 5.1.1(v) requires. Everything here is best effort: Apple being
 * unreachable or misconfigured must never block signing in, unlinking or deleting.
 */
export class AppleTokenService {
  constructor(private readonly deps: Deps) {}

  /** Redeems the authorization code the app received alongside the ID token and stores the refresh token. */
  async captureRefreshToken(
    identity: VerifiedIdentity,
    authorizationCode: string | undefined,
  ): Promise<void> {
    if (identity.provider !== 'apple' || !authorizationCode || !this.deps.client.isConfigured()) return;
    try {
      const { refreshToken } = await this.deps.client.exchangeCode(authorizationCode, identity.audience);
      if (!refreshToken) return;
      await this.deps.users.setProviderRefreshToken(identity.provider, identity.subject, {
        refreshTokenEnc: this.deps.cipher.encrypt(refreshToken),
        // Revocation must use the same client ID the token was issued to.
        clientId: identity.audience,
      });
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'Apple authorization code exchange failed');
    }
  }

  async revoke(
    identity: Pick<UserIdentity, 'provider' | 'provider_refresh_token_enc' | 'provider_client_id'>,
  ): Promise<void> {
    const { provider_refresh_token_enc: tokenEnc, provider_client_id: clientId } = identity;
    if (identity.provider !== 'apple' || !tokenEnc || !clientId) return;
    if (!this.deps.client.isConfigured()) {
      this.deps.logger.warn(
        'cannot revoke Apple token: APPLE_TEAM_ID / APPLE_KEY_ID / APPLE_PRIVATE_KEY not set',
      );
      return;
    }
    try {
      await this.deps.client.revoke(this.deps.cipher.decrypt(tokenEnc), clientId);
    } catch (error) {
      this.deps.logger.warn({ err: error }, 'Apple token revocation failed');
    }
  }

  async revokeAllForUser(userId: string): Promise<void> {
    for (const identity of await this.deps.users.identitiesWithProviderTokens(userId, 'apple')) {
      await this.revoke(identity);
    }
  }
}
