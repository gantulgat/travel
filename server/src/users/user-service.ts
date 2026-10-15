import type { DB } from '../db/database.js';
import type { User, UserPreferences } from '../db/schema.js';
import type { VerifiedIdentity } from '../auth/id-token-verifier.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { isValidTimeZone } from '../lib/time.js';

export interface UserProfile {
  id: string;
  email: string | null;
  displayName: string | null;
  avatarUrl: string | null;
  preferences: UserPreferences;
  identities: { id: string; provider: string; email: string | null; createdAt: string }[];
  createdAt: string;
}

export class UserService {
  constructor(private readonly db: DB) {}

  /**
   * Returns the user owning this identity, creating a new account on first sign-in.
   * Accounts are never merged by email automatically: a Microsoft and a Google login
   * with the same address stay separate unless the user links them explicitly.
   */
  async findOrCreateForIdentity(identity: VerifiedIdentity): Promise<{ user: User; created: boolean }> {
    return this.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('user_identities')
        .select(['id', 'user_id'])
        .where('provider', '=', identity.provider)
        .where('subject', '=', identity.subject)
        .executeTakeFirst();

      if (existing) {
        await trx
          .updateTable('user_identities')
          .set({ last_login_at: new Date(), email: identity.email })
          .where('id', '=', existing.id)
          .execute();
        const user = await trx
          .selectFrom('users')
          .selectAll()
          .where('id', '=', existing.user_id)
          .executeTakeFirstOrThrow();
        return { user, created: false };
      }

      const user = await trx
        .insertInto('users')
        .values({
          email: identity.email,
          display_name: identity.name,
          avatar_url: identity.picture,
          preferences: JSON.stringify({}),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      await trx
        .insertInto('user_identities')
        .values({
          user_id: user.id,
          provider: identity.provider,
          subject: identity.subject,
          email: identity.email,
        })
        .execute();
      return { user, created: true };
    });
  }

  async linkIdentity(userId: string, identity: VerifiedIdentity): Promise<void> {
    const existing = await this.db
      .selectFrom('user_identities')
      .select(['user_id'])
      .where('provider', '=', identity.provider)
      .where('subject', '=', identity.subject)
      .executeTakeFirst();
    if (existing) {
      if (existing.user_id === userId) return;
      throw conflict('This sign-in is already linked to a different account');
    }
    await this.db
      .insertInto('user_identities')
      .values({
        user_id: userId,
        provider: identity.provider,
        subject: identity.subject,
        email: identity.email,
      })
      .execute();
  }

  async unlinkIdentity(userId: string, identityId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const identities = await trx
        .selectFrom('user_identities')
        .select(['id'])
        .where('user_id', '=', userId)
        .forUpdate()
        .execute();
      if (!identities.some((i) => i.id === identityId)) throw notFound('Identity not found');
      if (identities.length <= 1) throw badRequest('You cannot remove your only sign-in method');
      await trx.deleteFrom('user_identities').where('id', '=', identityId).execute();
    });
  }

  async getUser(userId: string): Promise<User> {
    const user = await this.db.selectFrom('users').selectAll().where('id', '=', userId).executeTakeFirst();
    if (!user) throw notFound('User not found');
    return user;
  }

  async getProfile(userId: string): Promise<UserProfile> {
    const user = await this.getUser(userId);
    const identities = await this.db
      .selectFrom('user_identities')
      .select(['id', 'provider', 'email', 'created_at'])
      .where('user_id', '=', userId)
      .orderBy('created_at')
      .execute();
    return {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      avatarUrl: user.avatar_url,
      preferences: user.preferences ?? {},
      identities: identities.map((i) => ({
        id: i.id,
        provider: i.provider,
        email: i.email,
        createdAt: i.created_at.toISOString(),
      })),
      createdAt: user.created_at.toISOString(),
    };
  }

  async updateProfile(
    userId: string,
    update: { displayName?: string | null; preferences?: Partial<UserPreferences> },
  ): Promise<UserProfile> {
    const user = await this.getUser(userId);
    const preferences: UserPreferences = { ...(user.preferences ?? {}), ...(update.preferences ?? {}) };
    if (preferences.timezone && !isValidTimeZone(preferences.timezone)) {
      throw badRequest(`Unknown time zone "${preferences.timezone}"`);
    }
    await this.db
      .updateTable('users')
      .set({
        ...(update.displayName !== undefined ? { display_name: update.displayName } : {}),
        preferences: JSON.stringify(preferences),
        updated_at: new Date(),
      })
      .where('id', '=', userId)
      .execute();
    return this.getProfile(userId);
  }

  /** Permanently deletes the account; all health data cascades via foreign keys. */
  async deleteUser(userId: string): Promise<void> {
    await this.db.deleteFrom('users').where('id', '=', userId).execute();
  }
}
