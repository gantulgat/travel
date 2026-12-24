import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { DB } from '../db/database.js';
import type { UserPreferences } from '../db/schema.js';
import { badRequest } from '../lib/errors.js';
import { DERIVED_METRICS, METRIC_BY_TYPE, toCanonicalUnit, type Aggregation } from './metrics.js';

export interface SampleInput {
  type: string;
  value: number;
  unit: string;
  startTime: Date;
  endTime: Date;
  sourcePlatform: string;
  sourceApp?: string | null;
  sourceDevice?: string | null;
  /** Stable ID from the source (HealthKit UUID, Health Connect record id, provider id). */
  externalId?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface IngestResult {
  accepted: number;
  rejected: { index: number; reason: string }[];
}

export interface DailySummaryEntry {
  date: string;
  type: string;
  unit: string;
  aggregation: Aggregation;
  value: number;
  min?: number;
  max?: number;
  count: number;
  /** Source key the value was taken from, or "combined" when several sources were merged. */
  source: string;
  sources: { source: string; value: number }[];
}

interface Bucket {
  day: string;
  type: string;
  source: string;
  sum: number;
  avg: number;
  min: number;
  max: number;
  count: number;
  last: number;
  lastTime: Date;
}

const INSERT_CHUNK = 500;

export function sourceKey(platform: string, app: string | null | undefined): string {
  return app ? `${platform}:${app}` : platform;
}

/** Deterministic id for samples whose source does not provide one, so re-uploads stay idempotent. */
export function fallbackExternalId(sample: SampleInput): string {
  return createHash('sha256')
    .update(
      [
        sample.type,
        sample.startTime.toISOString(),
        sample.endTime.toISOString(),
        sample.value,
        sample.sourceApp ?? '',
        sample.sourceDevice ?? '',
      ].join('|'),
    )
    .digest('hex')
    .slice(0, 40);
}

export class HealthService {
  constructor(private readonly db: DB) {}

  async ingestSamples(userId: string, samples: SampleInput[]): Promise<IngestResult> {
    const rejected: IngestResult['rejected'] = [];
    const rows = new Map<string, ReturnType<typeof toRow>>();

    samples.forEach((sample, index) => {
      const metric = METRIC_BY_TYPE.get(sample.type);
      if (!metric) return rejected.push({ index, reason: `unknown type "${sample.type}"` });
      const value = toCanonicalUnit(metric, sample.value, sample.unit);
      if (value === null) {
        return rejected.push({
          index,
          reason: `unit "${sample.unit}" not accepted for ${metric.type} (use ${metric.unit})`,
        });
      }
      if (!Number.isFinite(value) || value < metric.min || value > metric.max) {
        return rejected.push({ index, reason: `value ${sample.value} out of range for ${metric.type}` });
      }
      if (sample.endTime.getTime() < sample.startTime.getTime()) {
        return rejected.push({ index, reason: 'endTime is before startTime' });
      }
      const externalId = sample.externalId?.trim() || fallbackExternalId(sample);
      const row = toRow(userId, { ...sample, value, unit: metric.unit, externalId });
      // A single INSERT ... ON CONFLICT cannot touch the same key twice: keep the last occurrence.
      rows.set(`${row.source_platform}|${row.external_id}|${row.start_time.toISOString()}`, row);
    });

    const values = [...rows.values()];
    for (let i = 0; i < values.length; i += INSERT_CHUNK) {
      await this.db
        .insertInto('health_samples')
        .values(values.slice(i, i + INSERT_CHUNK))
        .onConflict((oc) =>
          oc.constraint('health_samples_dedupe_key').doUpdateSet((eb) => ({
            value: eb.ref('excluded.value'),
            unit: eb.ref('excluded.unit'),
            end_time: eb.ref('excluded.end_time'),
            source_app: eb.ref('excluded.source_app'),
            source_device: eb.ref('excluded.source_device'),
            metadata: eb.ref('excluded.metadata'),
            updated_at: sql<Date>`now()`,
          })),
        )
        .execute();
    }
    return { accepted: values.length, rejected };
  }

  async listSamples(
    userId: string,
    query: { type: string; from: Date; to: Date; limit: number; cursor?: string; sourcePlatform?: string },
  ) {
    let q = this.db
      .selectFrom('health_samples')
      .select([
        'id',
        'type',
        'value',
        'unit',
        'start_time',
        'end_time',
        'source_platform',
        'source_app',
        'source_device',
        'external_id',
        'metadata',
      ])
      .where('user_id', '=', userId)
      .where('type', '=', query.type)
      .where('start_time', '>=', query.from)
      .where('start_time', '<', query.to);
    if (query.sourcePlatform) q = q.where('source_platform', '=', query.sourcePlatform);
    if (query.cursor) {
      const cursor = decodeCursor(query.cursor);
      q = q.where((eb) =>
        eb.or([
          eb('start_time', '<', cursor.t),
          eb.and([eb('start_time', '=', cursor.t), eb('id', '<', cursor.id as never)]),
        ]),
      );
    }
    const rows = await q
      .orderBy('start_time', 'desc')
      .orderBy('id', 'desc')
      .limit(query.limit + 1)
      .execute();
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        type: row.type,
        value: row.value,
        unit: row.unit,
        startTime: row.start_time.toISOString(),
        endTime: row.end_time.toISOString(),
        sourcePlatform: row.source_platform,
        sourceApp: row.source_app,
        sourceDevice: row.source_device,
        externalId: row.external_id,
        metadata: row.metadata,
      })),
      nextCursor: rows.length > query.limit && last ? encodeCursor(last.start_time, last.id) : null,
    };
  }

  /**
   * Daily values per metric in the user's time zone.
   *
   * The same activity is often reported by several sources (phone + watch through
   * Apple Health, Samsung Health and Google Fit through Health Connect, Strava…).
   * Summing them would double count, so for cumulative metrics we pick ONE source
   * per day: the user's preferred source if configured, otherwise the source with
   * the largest total. Averaged metrics are merged across sources (weighted by
   * sample count) and "last" metrics take the most recent reading from any source.
   */
  async dailySummary(
    userId: string,
    query: { from: string; to: string; types?: string[]; timeZone: string; preferences?: UserPreferences },
  ): Promise<DailySummaryEntry[]> {
    const requested =
      query.types && query.types.length > 0 ? query.types : [...METRIC_BY_TYPE.keys(), 'sleep_total'];
    const storedTypes = new Set<string>();
    for (const type of requested) {
      if (type === DERIVED_METRICS.sleep_total.type) {
        DERIVED_METRICS.sleep_total.components.forEach((component) => storedTypes.add(component));
      } else if (METRIC_BY_TYPE.has(type)) {
        storedTypes.add(type);
      } else {
        throw badRequest(`Unknown metric type "${type}"`);
      }
    }
    const endDayTypes = [...storedTypes].filter((type) => METRIC_BY_TYPE.get(type)?.attributeToEndDay);
    // Pad the scan window so samples near midnight in any time zone are considered.
    const rangeStart = new Date(`${query.from}T00:00:00Z`);
    rangeStart.setUTCDate(rangeStart.getUTCDate() - 2);
    const rangeEnd = new Date(`${query.to}T00:00:00Z`);
    rangeEnd.setUTCDate(rangeEnd.getUTCDate() + 2);

    const result = await sql<{
      day: string;
      type: string;
      source_platform: string;
      source_app: string;
      sum: number;
      avg: number;
      min: number;
      max: number;
      count: number;
      last: number;
      last_time: Date;
    }>`
      WITH s AS (
        SELECT type, value, start_time, source_platform, coalesce(source_app, '') AS source_app,
               to_char(
                 (CASE WHEN type = ANY(${endDayTypes}::text[]) THEN end_time ELSE start_time END) AT TIME ZONE ${query.timeZone},
                 'YYYY-MM-DD'
               ) AS day
        FROM health_samples
        WHERE user_id = ${userId}
          AND type = ANY(${[...storedTypes]}::text[])
          AND start_time >= ${rangeStart}
          AND start_time < ${rangeEnd}
      )
      SELECT day, type, source_platform, source_app,
             sum(value)::float8 AS sum,
             avg(value)::float8 AS avg,
             min(value)::float8 AS min,
             max(value)::float8 AS max,
             count(*)::int AS count,
             (array_agg(value ORDER BY start_time DESC))[1]::float8 AS last,
             max(start_time) AS last_time
      FROM s
      WHERE day >= ${query.from} AND day <= ${query.to}
      GROUP BY day, type, source_platform, source_app
    `.execute(this.db);

    const buckets: Bucket[] = result.rows.map((row) => ({
      day: row.day,
      type: row.type,
      source: sourceKey(row.source_platform, row.source_app || null),
      sum: row.sum,
      avg: row.avg,
      min: row.min,
      max: row.max,
      count: row.count,
      last: row.last,
      lastTime: row.last_time,
    }));

    if (requested.includes(DERIVED_METRICS.sleep_total.type)) {
      buckets.push(...deriveSleepTotal(buckets));
    }

    const grouped = new Map<string, Bucket[]>();
    for (const bucket of buckets) {
      if (!requested.includes(bucket.type)) continue;
      const key = `${bucket.day}|${bucket.type}`;
      const list = grouped.get(key) ?? [];
      list.push(bucket);
      grouped.set(key, list);
    }

    const entries: DailySummaryEntry[] = [];
    for (const list of grouped.values()) {
      entries.push(combine(list, query.preferences));
    }
    return entries.sort((a, b) =>
      a.date === b.date ? a.type.localeCompare(b.type) : a.date.localeCompare(b.date),
    );
  }

  async latest(userId: string, types: string[]) {
    for (const type of types) {
      if (!METRIC_BY_TYPE.has(type)) throw badRequest(`Unknown metric type "${type}"`);
    }
    if (types.length === 0) return [];
    const result = await sql<{
      type: string;
      value: number;
      unit: string;
      start_time: Date;
      end_time: Date;
      source_platform: string;
      source_app: string | null;
    }>`
      SELECT t.type, s.value, s.unit, s.start_time, s.end_time, s.source_platform, s.source_app
      FROM unnest(${types}::text[]) AS t(type)
      CROSS JOIN LATERAL (
        SELECT value, unit, start_time, end_time, source_platform, source_app
        FROM health_samples
        WHERE user_id = ${userId} AND type = t.type
        ORDER BY start_time DESC
        LIMIT 1
      ) s
    `.execute(this.db);
    return result.rows.map((row) => ({
      type: row.type,
      value: row.value,
      unit: row.unit,
      startTime: row.start_time.toISOString(),
      endTime: row.end_time.toISOString(),
      source: sourceKey(row.source_platform, row.source_app),
    }));
  }

  /** Which sources delivered data recently — lets the app show "Samsung Health ✓ via Health Connect". */
  async sources(userId: string, since: Date) {
    const result = await sql<{
      source_platform: string;
      source_app: string | null;
      sample_count: number;
      last_sample_at: Date;
    }>`
      SELECT source_platform, source_app, count(*)::int AS sample_count, max(end_time) AS last_sample_at
      FROM health_samples
      WHERE user_id = ${userId} AND start_time >= ${since}
      GROUP BY source_platform, source_app
      ORDER BY max(end_time) DESC
    `.execute(this.db);
    return result.rows.map((row) => ({
      source: sourceKey(row.source_platform, row.source_app),
      sourcePlatform: row.source_platform,
      sourceApp: row.source_app,
      sampleCount: row.sample_count,
      lastSampleAt: row.last_sample_at.toISOString(),
    }));
  }

  async deleteBySource(userId: string, sourcePlatform: string): Promise<number> {
    const result = await this.db
      .deleteFrom('health_samples')
      .where('user_id', '=', userId)
      .where('source_platform', '=', sourcePlatform)
      .executeTakeFirst();
    return Number(result.numDeletedRows);
  }
}

function toRow(userId: string, sample: SampleInput & { externalId: string }) {
  return {
    user_id: userId,
    type: sample.type,
    value: sample.value,
    unit: sample.unit,
    start_time: sample.startTime,
    end_time: sample.endTime,
    source_platform: sample.sourcePlatform,
    source_app: sample.sourceApp ?? null,
    source_device: sample.sourceDevice ?? null,
    external_id: sample.externalId,
    metadata: sample.metadata ? JSON.stringify(sample.metadata) : null,
  };
}

function deriveSleepTotal(buckets: Bucket[]): Bucket[] {
  const components = new Set<string>(DERIVED_METRICS.sleep_total.components);
  const totals = new Map<string, Bucket>();
  for (const bucket of buckets) {
    if (!components.has(bucket.type)) continue;
    const key = `${bucket.day}|${bucket.source}`;
    const existing = totals.get(key);
    if (existing) {
      existing.sum += bucket.sum;
      existing.count += bucket.count;
      if (bucket.lastTime > existing.lastTime) existing.lastTime = bucket.lastTime;
    } else {
      totals.set(key, { ...bucket, type: DERIVED_METRICS.sleep_total.type });
    }
  }
  return [...totals.values()].map((b) => ({ ...b, avg: b.sum, min: b.sum, max: b.sum, last: b.sum }));
}

function metricInfo(type: string): { unit: string; aggregation: Aggregation; category: string } {
  if (type === DERIVED_METRICS.sleep_total.type) {
    const d = DERIVED_METRICS.sleep_total;
    return { unit: d.unit, aggregation: d.aggregation, category: d.category };
  }
  const metric = METRIC_BY_TYPE.get(type);
  if (!metric) throw new Error(`unknown metric ${type}`);
  return metric;
}

function pickPreferred(
  list: Bucket[],
  type: string,
  category: string,
  preferences?: UserPreferences,
): Bucket | undefined {
  const priority = preferences?.sourcePriority?.[type] ?? preferences?.sourcePriority?.[category] ?? [];
  for (const preferred of priority) {
    const match = list.find((b) => b.source === preferred || b.source.startsWith(`${preferred}:`));
    if (match) return match;
  }
  return undefined;
}

function combine(list: Bucket[], preferences?: UserPreferences): DailySummaryEntry {
  const first = list[0]!;
  const info = metricInfo(first.type);
  const preferred = pickPreferred(list, first.type, info.category, preferences);
  const base = { date: first.day, type: first.type, unit: info.unit, aggregation: info.aggregation };

  if (info.aggregation === 'sum') {
    const chosen = preferred ?? list.reduce((best, b) => (b.sum > best.sum ? b : best));
    return {
      ...base,
      value: round(chosen.sum),
      count: chosen.count,
      source: chosen.source,
      sources: list.map((b) => ({ source: b.source, value: round(b.sum) })),
    };
  }

  if (info.aggregation === 'last') {
    const chosen = preferred ?? list.reduce((latest, b) => (b.lastTime > latest.lastTime ? b : latest));
    return {
      ...base,
      value: round(chosen.last),
      min: round(Math.min(...list.map((b) => b.min))),
      max: round(Math.max(...list.map((b) => b.max))),
      count: list.reduce((n, b) => n + b.count, 0),
      source: chosen.source,
      sources: list.map((b) => ({ source: b.source, value: round(b.last) })),
    };
  }

  // avg
  const sources = list.map((b) => ({ source: b.source, value: round(b.avg) }));
  if (preferred) {
    return {
      ...base,
      value: round(preferred.avg),
      min: preferred.min,
      max: preferred.max,
      count: preferred.count,
      source: preferred.source,
      sources,
    };
  }
  const count = list.reduce((n, b) => n + b.count, 0);
  const weighted = list.reduce((acc, b) => acc + b.avg * b.count, 0) / count;
  return {
    ...base,
    value: round(weighted),
    min: round(Math.min(...list.map((b) => b.min))),
    max: round(Math.max(...list.map((b) => b.max))),
    count,
    source: list.length === 1 ? first.source : 'combined',
    sources,
  };
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function encodeCursor(time: Date, id: string): string {
  return Buffer.from(JSON.stringify({ t: time.toISOString(), id })).toString('base64url');
}

function decodeCursor(cursor: string): { t: Date; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as { t: string; id: string };
    const t = new Date(parsed.t);
    if (Number.isNaN(t.getTime()) || !/^\d+$/.test(String(parsed.id))) throw new Error('bad cursor');
    return { t, id: String(parsed.id) };
  } catch {
    throw badRequest('Invalid cursor');
  }
}
