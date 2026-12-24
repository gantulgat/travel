import type { DB } from '../db/database.js';

export interface AuditContext {
  ip?: string | null;
  userAgent?: string | null;
}

/** Append-only security/audit trail (sign-ins, data exports, deletions, integration changes). */
export class AuditLog {
  constructor(private readonly db: DB) {}

  async record(
    userId: string | null,
    action: string,
    context: AuditContext = {},
    details?: Record<string, unknown>,
  ): Promise<void> {
    await this.db
      .insertInto('audit_events')
      .values({
        user_id: userId,
        action,
        ip: context.ip ?? null,
        user_agent: context.userAgent?.slice(0, 512) ?? null,
        details: details ? JSON.stringify(details) : null,
      })
      .execute();
  }
}
