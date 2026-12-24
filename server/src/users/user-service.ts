import type { DB } from '../db/database.js';
import type { User, UserIdentity, UserPreferences } from '../db/schema.js';
import type { IdentityProvider, VerifiedIdentity } from '../auth/id-token-verifier.js';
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

export interface FullName {
  givenName?: string | null;
  familyName?: string | null;
}

/** Profile data sent alongside an ID token because the token itself does not carry it. */
export interface SignInProfile {
  /** Apple shares the user's name only on the first authorization, and never in the ID token. */
  fullName?: FullName;
}

export class UserService {
  constructor(private readonly db: DB) {}

  /**
   * Returns the user owning this identity, creating a new account on first sign-in.
   * Accounts are never merged by email automatically: a Microsoft and a Google login
   * with the same address stay separate unless the user links them explicitly.
   */
  async findOrCreateForIdentity(
    identity: VerifiedIdentity,
    profile: SignInProfile = {},
  ): Promise<{ user: User; created: boolean }> {
    const fullName = formatFullName(profile.fullName);
    return this.db.transaction().execute(async (trx) => {
      const existing = await trx
        .selectFrom('user_identities')
        .select(['id', 'user_id'])
        .where('provider', '=', identity.provider)
        .where('subject', '=', identity.subject)
        .executeTakeFirst();

      if (existing) {
        // Apple may leave the email claim out of later tokens; keep the address it gave us before.
        const keepEmail = identity.provider === 'apple' && identity.email === null;
        await trx
          .updateTable('user_identities')
          .set({ last_login_at: new Date(), ...(keepEmail ? {} : { email: identity.email }) })
          .where('id', '=', existing.id)
          .execute();
        await fillMissingDisplayName(trx, existing.user_id, fullName);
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
          display_name: identity.name ?? fullName,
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

  async linkIdentity(userId: string, identity: VerifiedIdentity, profile: SignInProfile = {}): Promise<void> {
    const existing = await this.db
      .selectFrom('user_identities')
      .select(['user_id'])
      .where('provider', '=', identity.provider)
      .where('subject', '=', identity.subject)
      .executeTakeFirst();
    if (existing && existing.user_id !== userId) {
      throw conflict('This sign-in is already linked to a different account');
    }
    if (!existing) {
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
    await fillMissingDisplayName(this.db, userId, formatFullName(profile.fullName));
  }

  /** Removes a sign-in method and returns it, so the caller can revoke its provider token. */
  async unlinkIdentity(userId: string, identityId: string): Promise<UserIdentity> {
    return this.db.transaction().execute(async (trx) => {
      const identities = await trx
        .selectFrom('user_identities')
        .selectAll()
        .where('user_id', '=', userId)
        .forUpdate()
        .execute();
      const identity = identities.find((i) => i.id === identityId);
      if (!identity) throw notFound('Identity not found');
      if (identities.length <= 1) throw badRequest('You cannot remove your only sign-in method');
      await trx.deleteFrom('user_identities').where('id', '=', identityId).execute();
      return identity;
    });
  }

  async findIdentity(provider: IdentityProvider, subject: string): Promise<UserIdentity | undefined> {
    return this.db
      .selectFrom('user_identities')
      .selectAll()
      .where('provider', '=', provider)
      .where('subject', '=', subject)
      .executeTakeFirst();
  }

  async countIdentities(userId: string): Promise<number> {
    const row = await this.db
      .selectFrom('user_identities')
      .select((eb) => eb.fn.countAll().as('n'))
      .where('user_id', '=', userId)
      .executeTakeFirstOrThrow();
    return Number(row.n);
  }

  async deleteIdentity(identityId: string): Promise<void> {
    await this.db.deleteFrom('user_identities').where('id', '=', identityId).execute();
  }

  async updateIdentityEmail(identityId: string, email: string | null): Promise<void> {
    await this.db.updateTable('user_identities').set({ email }).where('id', '=', identityId).execute();
  }

  /** Stores an (already encrypted) provider refresh token on the identity it belongs to. */
  async setProviderRefreshToken(
    provider: IdentityProvider,
    subject: string,
    token: { refreshTokenEnc: string; clientId: string },
  ): Promise<void> {
    await this.db
      .updateTable('user_identities')
      .set({ provider_refresh_token_enc: token.refreshTokenEnc, provider_client_id: token.clientId })
      .where('provider', '=', provider)
      .where('subject', '=', subject)
      .execute();
  }

  async clearProviderRefreshToken(identityId: string): Promise<void> {
    await this.db
      .updateTable('user_identities')
      .set({ provider_refresh_token_enc: null, provider_client_id: null })
      .where('id', '=', identityId)
      .execute();
  }

  /** The user's identities for `provider` that hold a provider refresh token. */
  async identitiesWithProviderTokens(userId: string, provider: IdentityProvider): Promise<UserIdentity[]> {
    return this.db
      .selectFrom('user_identities')
      .selectAll()
      .where('user_id', '=', userId)
      .where('provider', '=', provider)
      .where('provider_refresh_token_enc', 'is not', null)
      .execute();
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

/** "Given Family", or null when neither part has any text. */
export function formatFullName(fullName: FullName | undefined): string | null {
  const name = [fullName?.givenName, fullName?.familyName]
    .map((part) => part?.trim() ?? '')
    .filter((part) => part.length > 0)
    .join(' ');
  return name.length > 0 ? name : null;
}

/** Sets the display name only if the user has none, so a name the user chose is never overwritten. */
async function fillMissingDisplayName(db: DB, userId: string, name: string | null): Promise<void> {
  if (!name) return;
  await db
    .updateTable('users')
    .set({ display_name: name, updated_at: new Date() })
    .where('id', '=', userId)
    .where('display_name', 'is', null)
    .execute();
}
