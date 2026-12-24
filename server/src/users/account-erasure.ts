import type { FastifyBaseLogger } from 'fastify';
import type { AppServices } from '../app.js';

export interface ErasureOptions {
  context: { ip?: string; userAgent?: string };
  logger: FastifyBaseLogger;
  /** Recorded in the audit event when the deletion was not requested by the user directly. */
  reason?: string;
}

/**
 * Permanently deletes an account (GDPR erasure). Shared by DELETE /v1/me and Apple's
 * account-deleted notification. Third-party grants are revoked first, best effort,
 * while the tokens are still on file; the user row delete then cascades to all data.
 */
export async function eraseAccount(
  services: Pick<AppServices, 'integrations' | 'appleTokens' | 'tokens' | 'users' | 'audit'>,
  userId: string,
  options: ErasureOptions,
): Promise<void> {
  const catalog = await services.integrations.catalog(userId);
  for (const entry of catalog.filter((c) => c.connection)) {
    await services.integrations
      .disconnect(userId, entry.id, { purge: false, ...options.context })
      .catch((error: unknown) =>
        options.logger.warn({ err: error }, 'disconnect during account deletion failed'),
      );
  }
  await services.appleTokens.revokeAllForUser(userId);
  await services.tokens.revokeAllForUser(userId);
  await services.users.deleteUser(userId);
  await services.audit.record(
    null,
    'account.deleted',
    options.context,
    options.reason ? { reason: options.reason } : undefined,
  );
}
