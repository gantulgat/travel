import { sql } from 'kysely';
import type { DB } from '../db/database.js';
import type { Workout } from '../db/schema.js';
import { badRequest, notFound } from '../lib/errors.js';

export interface WorkoutInput {
  sourcePlatform: string;
  sourceApp?: string | null;
  externalId: string;
  activityType: string;
  name?: string | null;
  startTime: Date;
  endTime: Date;
  durationSeconds?: number | null;
  distanceMeters?: number | null;
  energyKcal?: number | null;
  avgHeartRate?: number | null;
  maxHeartRate?: number | null;
  elevationGainMeters?: number | null;
  metadata?: Record<string, unknown> | null;
}

export function serializeWorkout(row: Workout) {
  return {
    id: row.id,
    sourcePlatform: row.source_platform,
    sourceApp: row.source_app,
    externalId: row.external_id,
    activityType: row.activity_type,
    name: row.name,
    startTime: row.start_time.toISOString(),
    endTime: row.end_time.toISOString(),
    durationSeconds: row.duration_seconds,
    distanceMeters: row.distance_meters,
    energyKcal: row.energy_kcal,
    avgHeartRate: row.avg_heart_rate,
    maxHeartRate: row.max_heart_rate,
    elevationGainMeters: row.elevation_gain_meters,
    metadata: row.metadata,
  };
}

export class WorkoutService {
  constructor(private readonly db: DB) {}

  async ingest(userId: string, workouts: WorkoutInput[]): Promise<number> {
    const unique = new Map<string, WorkoutInput>();
    for (const workout of workouts) {
      if (workout.endTime < workout.startTime)
        throw badRequest(`Workout ${workout.externalId} ends before it starts`);
      unique.set(`${workout.sourcePlatform}|${workout.externalId}`, workout);
    }
    const rows = [...unique.values()].map((w) => ({
      user_id: userId,
      source_platform: w.sourcePlatform,
      source_app: w.sourceApp ?? null,
      external_id: w.externalId,
      activity_type: w.activityType,
      name: w.name ?? null,
      start_time: w.startTime,
      end_time: w.endTime,
      duration_seconds: Math.round(w.durationSeconds ?? (w.endTime.getTime() - w.startTime.getTime()) / 1000),
      distance_meters: w.distanceMeters ?? null,
      energy_kcal: w.energyKcal ?? null,
      avg_heart_rate: w.avgHeartRate ?? null,
      max_heart_rate: w.maxHeartRate ?? null,
      elevation_gain_meters: w.elevationGainMeters ?? null,
      metadata: w.metadata ? JSON.stringify(w.metadata) : null,
    }));
    for (let i = 0; i < rows.length; i += 500) {
      await this.db
        .insertInto('workouts')
        .values(rows.slice(i, i + 500))
        .onConflict((oc) =>
          oc.constraint('workouts_dedupe_key').doUpdateSet((eb) => ({
            source_app: eb.ref('excluded.source_app'),
            activity_type: eb.ref('excluded.activity_type'),
            name: eb.ref('excluded.name'),
            start_time: eb.ref('excluded.start_time'),
            end_time: eb.ref('excluded.end_time'),
            duration_seconds: eb.ref('excluded.duration_seconds'),
            distance_meters: eb.ref('excluded.distance_meters'),
            energy_kcal: eb.ref('excluded.energy_kcal'),
            avg_heart_rate: eb.ref('excluded.avg_heart_rate'),
            max_heart_rate: eb.ref('excluded.max_heart_rate'),
            elevation_gain_meters: eb.ref('excluded.elevation_gain_meters'),
            metadata: eb.ref('excluded.metadata'),
            updated_at: sql<Date>`now()`,
          })),
        )
        .execute();
    }
    return rows.length;
  }

  async list(
    userId: string,
    query: { from?: Date; to?: Date; limit: number; before?: Date; activityType?: string },
  ) {
    let q = this.db.selectFrom('workouts').selectAll().where('user_id', '=', userId);
    if (query.from) q = q.where('start_time', '>=', query.from);
    if (query.to) q = q.where('start_time', '<', query.to);
    if (query.before) q = q.where('start_time', '<', query.before);
    if (query.activityType) q = q.where('activity_type', '=', query.activityType);
    const rows = await q
      .orderBy('start_time', 'desc')
      .limit(query.limit + 1)
      .execute();
    const page = rows.slice(0, query.limit);
    return {
      items: page.map(serializeWorkout),
      nextBefore: rows.length > query.limit ? (page.at(-1)?.start_time.toISOString() ?? null) : null,
    };
  }

  async get(userId: string, id: string) {
    const row = await this.db
      .selectFrom('workouts')
      .selectAll()
      .where('user_id', '=', userId)
      .where('id', '=', id)
      .executeTakeFirst();
    if (!row) throw notFound('Workout not found');
    return serializeWorkout(row);
  }

  async deleteByExternalId(userId: string, sourcePlatform: string, externalId: string): Promise<void> {
    await this.db
      .deleteFrom('workouts')
      .where('user_id', '=', userId)
      .where('source_platform', '=', sourcePlatform)
      .where('external_id', '=', externalId)
      .execute();
  }

  async deleteBySource(userId: string, sourcePlatform: string): Promise<number> {
    const result = await this.db
      .deleteFrom('workouts')
      .where('user_id', '=', userId)
      .where('source_platform', '=', sourcePlatform)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }
}
