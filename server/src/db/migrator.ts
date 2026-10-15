import { sql, type Kysely } from 'kysely';
import { Migrator } from 'kysely/migration';
import { migrations } from './migrations/index.js';

interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
}

export async function migrateToLatest(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: Kysely<any>,
  options: { enableTimescale: boolean; logger?: Logger },
): Promise<void> {
  const logger = options.logger ?? console;
  const migrator = new Migrator({ db, provider: { getMigrations: async () => migrations } });
  const { error, results } = await migrator.migrateToLatest();
  for (const result of results ?? []) {
    if (result.status === 'Success') logger.info(`migration "${result.migrationName}" applied`);
    if (result.status === 'Error') logger.warn(`migration "${result.migrationName}" failed`);
  }
  if (error) throw error instanceof Error ? error : new Error(String(error));
  if (options.enableTimescale) await ensureTimescale(db, logger);
}

/**
 * Converts health_samples into a TimescaleDB hypertable with compression.
 * Idempotent: safe to call on every deploy. Requires the timescaledb extension
 * to be installed on the server (e.g. the timescale/timescaledb Docker image).
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function ensureTimescale(db: Kysely<any>, logger: Logger): Promise<void> {
  const available = await sql<{ name: string }>`
    SELECT name FROM pg_available_extensions WHERE name = 'timescaledb'
  `.execute(db);
  if (available.rows.length === 0) {
    logger.warn(
      'ENABLE_TIMESCALE is set but the timescaledb extension is not available; using plain PostgreSQL',
    );
    return;
  }
  await sql`CREATE EXTENSION IF NOT EXISTS timescaledb`.execute(db);
  const existing = await sql`
    SELECT 1 FROM timescaledb_information.hypertables WHERE hypertable_name = 'health_samples'
  `.execute(db);
  if (existing.rows.length > 0) return;

  await sql`
    SELECT create_hypertable('health_samples', by_range('start_time', INTERVAL '30 days'), migrate_data => true)
  `.execute(db);
  await sql`
    ALTER TABLE health_samples SET (
      timescaledb.compress,
      timescaledb.compress_segmentby = 'user_id, type',
      timescaledb.compress_orderby = 'start_time DESC'
    )
  `.execute(db);
  await sql`SELECT add_compression_policy('health_samples', INTERVAL '60 days', if_not_exists => true)`.execute(
    db,
  );
  logger.info('health_samples converted to a TimescaleDB hypertable with compression');
}
