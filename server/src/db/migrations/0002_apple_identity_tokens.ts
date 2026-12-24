import type { Kysely } from 'kysely';

// See 0001_initial.ts for why migrations use Kysely<any>.
/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Sign in with Apple: keep the provider refresh token (encrypted with TokenCipher)
 * and the client ID it was issued to, so it can be revoked when the user deletes
 * their account or unlinks Apple.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('user_identities')
    .addColumn('provider_refresh_token_enc', 'text')
    .addColumn('provider_client_id', 'text')
    .execute();
}

export async function down(db: Kysely<any>): Promise<void> {
  await db.schema
    .alterTable('user_identities')
    .dropColumn('provider_refresh_token_enc')
    .dropColumn('provider_client_id')
    .execute();
}
