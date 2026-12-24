import type { DB } from '../db/database.js';
import { notFound } from '../lib/errors.js';

export interface DeviceInput {
  id?: string;
  platform: string;
  model?: string | null;
  osVersion?: string | null;
  appVersion?: string | null;
}

/** Phones/tablets that upload on-device health data (Apple Health / Health Connect). */
export class DeviceService {
  constructor(private readonly db: DB) {}

  async register(userId: string, input: DeviceInput) {
    if (input.id) {
      const updated = await this.db
        .updateTable('devices')
        .set({
          platform: input.platform,
          model: input.model ?? null,
          os_version: input.osVersion ?? null,
          app_version: input.appVersion ?? null,
          last_seen_at: new Date(),
        })
        .where('id', '=', input.id)
        .where('user_id', '=', userId)
        .returningAll()
        .executeTakeFirst();
      if (updated) return serialize(updated);
    }
    const created = await this.db
      .insertInto('devices')
      .values({
        user_id: userId,
        platform: input.platform,
        model: input.model ?? null,
        os_version: input.osVersion ?? null,
        app_version: input.appVersion ?? null,
      })
      .returningAll()
      .executeTakeFirstOrThrow();
    return serialize(created);
  }

  async markSynced(userId: string, deviceId: string): Promise<void> {
    const result = await this.db
      .updateTable('devices')
      .set({ last_sync_at: new Date(), last_seen_at: new Date() })
      .where('id', '=', deviceId)
      .where('user_id', '=', userId)
      .executeTakeFirst();
    if (Number(result.numUpdatedRows) === 0) throw notFound('Device not registered');
  }

  async list(userId: string) {
    const rows = await this.db
      .selectFrom('devices')
      .selectAll()
      .where('user_id', '=', userId)
      .orderBy('last_seen_at', 'desc')
      .execute();
    return rows.map(serialize);
  }

  async remove(userId: string, deviceId: string): Promise<void> {
    await this.db.deleteFrom('devices').where('id', '=', deviceId).where('user_id', '=', userId).execute();
  }
}

function serialize(row: {
  id: string;
  platform: string;
  model: string | null;
  os_version: string | null;
  app_version: string | null;
  created_at: Date;
  last_seen_at: Date;
  last_sync_at: Date | null;
}) {
  return {
    id: row.id,
    platform: row.platform,
    model: row.model,
    osVersion: row.os_version,
    appVersion: row.app_version,
    createdAt: row.created_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
    lastSyncAt: row.last_sync_at?.toISOString() ?? null,
  };
}
