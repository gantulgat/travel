import { randomUUID } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import type { DB } from '../db/database.js';
import { AppError, unauthorized } from '../lib/errors.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { addDays } from '../lib/time.js';

const AUDIENCE = 'whole-health-api';
/**
 * A refresh token presented again within this window after being rotated is treated
 * as a benign race (e.g. the background sync isolate and the UI refreshing at the
 * same moment) rather than token theft.
 */
const ROTATION_GRACE_MS = 30_000;

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
}

export interface TokenServiceOptions {
  jwtSecret: string;
  issuer: string;
  accessTokenTtlSeconds: number;
  refreshTokenTtlDays: number;
  now?: () => Date;
}

export class TokenService {
  private readonly secret: Uint8Array;
  private readonly now: () => Date;

  constructor(
    private readonly db: DB,
    private readonly options: TokenServiceOptions,
  ) {
    this.secret = new TextEncoder().encode(options.jwtSecret);
    this.now = options.now ?? (() => new Date());
  }

  async issueTokens(userId: string, userAgent?: string): Promise<TokenPair> {
    const refreshToken = await this.createRefreshToken(userId, randomUUID(), userAgent);
    return this.pair(userId, refreshToken);
  }

  async verifyAccessToken(token: string): Promise<string> {
    try {
      const { payload } = await jwtVerify(token, this.secret, {
        issuer: this.options.issuer,
        audience: AUDIENCE,
        algorithms: ['HS256'],
        currentDate: this.now(),
      });
      if (!payload.sub) throw new Error('missing subject');
      return payload.sub;
    } catch {
      throw unauthorized('Invalid or expired access token');
    }
  }

  /** Exchanges a refresh token for a new pair, rotating the refresh token (one-time use). */
  async refresh(refreshToken: string, userAgent?: string): Promise<TokenPair> {
    const now = this.now();
    const result = await this.db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('refresh_tokens')
        .selectAll()
        .where('token_hash', '=', sha256(refreshToken))
        .forUpdate()
        .executeTakeFirst();
      if (!row) throw unauthorized('Unknown refresh token');

      if (row.revoked_at) {
        const rotatedRecently =
          row.replaced_by && now.getTime() - row.revoked_at.getTime() < ROTATION_GRACE_MS;
        if (rotatedRecently) {
          throw new AppError(
            401,
            'refresh_token_rotated',
            'Refresh token was already rotated; reload stored tokens',
          );
        }
        // Reuse of a rotated token outside the grace window: assume theft and kill the whole family.
        // Return instead of throwing so the revocation commits.
        await trx
          .updateTable('refresh_tokens')
          .set({ revoked_at: now })
          .where('family_id', '=', row.family_id)
          .where('revoked_at', 'is', null)
          .execute();
        return { reuseDetected: true as const };
      }
      if (row.expires_at.getTime() <= now.getTime()) throw unauthorized('Refresh token expired');

      const nextToken = randomToken();
      const inserted = await trx
        .insertInto('refresh_tokens')
        .values({
          user_id: row.user_id,
          family_id: row.family_id,
          token_hash: sha256(nextToken),
          expires_at: addDays(now, this.options.refreshTokenTtlDays),
          user_agent: userAgent ?? null,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      await trx
        .updateTable('refresh_tokens')
        .set({ revoked_at: now, replaced_by: inserted.id })
        .where('id', '=', row.id)
        .execute();
      return { reuseDetected: false as const, userId: row.user_id, refreshToken: nextToken };
    });
    if (result.reuseDetected) throw unauthorized('Refresh token reuse detected; please sign in again');
    return this.pair(result.userId, result.refreshToken);
  }

  async revoke(refreshToken: string): Promise<void> {
    const row = await this.db
      .selectFrom('refresh_tokens')
      .select(['family_id'])
      .where('token_hash', '=', sha256(refreshToken))
      .executeTakeFirst();
    if (!row) return;
    await this.db
      .updateTable('refresh_tokens')
      .set({ revoked_at: this.now() })
      .where('family_id', '=', row.family_id)
      .where('revoked_at', 'is', null)
      .execute();
  }

  async revokeAllForUser(userId: string): Promise<void> {
    await this.db
      .updateTable('refresh_tokens')
      .set({ revoked_at: this.now() })
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null)
      .execute();
  }

  async deleteExpired(): Promise<number> {
    const result = await this.db
      .deleteFrom('refresh_tokens')
      .where('expires_at', '<', addDays(this.now(), -7))
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }

  private async createRefreshToken(userId: string, familyId: string, userAgent?: string): Promise<string> {
    const token = randomToken();
    await this.db
      .insertInto('refresh_tokens')
      .values({
        user_id: userId,
        family_id: familyId,
        token_hash: sha256(token),
        expires_at: addDays(this.now(), this.options.refreshTokenTtlDays),
        user_agent: userAgent ?? null,
      })
      .execute();
    return token;
  }

  private async pair(userId: string, refreshToken: string): Promise<TokenPair> {
    const nowSeconds = Math.floor(this.now().getTime() / 1000);
    const accessToken = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(userId)
      .setIssuer(this.options.issuer)
      .setAudience(AUDIENCE)
      .setIssuedAt(nowSeconds)
      .setExpirationTime(nowSeconds + this.options.accessTokenTtlSeconds)
      .sign(this.secret);
    return {
      accessToken,
      refreshToken,
      tokenType: 'Bearer',
      expiresIn: this.options.accessTokenTtlSeconds,
    };
  }
}
