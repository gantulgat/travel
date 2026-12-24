import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase } from './db/database.js';
import { migrateToLatest } from './db/migrator.js';
import { createBoss, PgBossJobQueue } from './jobs/pg-boss-queue.js';
import { startWorkers } from './jobs/workers.js';

const config = loadConfig();
const db = createDatabase(config);

if (config.NODE_ENV !== 'production') {
  // Convenience for local development; production runs `npm run migrate:prod` as a release step.
  await migrateToLatest(db, { enableTimescale: config.ENABLE_TIMESCALE });
}

const boss = await createBoss(config.DATABASE_URL, config.RUN_WORKER_IN_API ? 'worker' : 'producer');
const app = await buildApp({ config, db, jobs: new PgBossJobQueue(boss) });
if (config.RUN_WORKER_IN_API) await startWorkers(boss, app.services, config, app.log);

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await boss.stop({ graceful: true, timeout: 20_000 });
  await db.destroy();
  process.exit(0);
};
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));

await app.listen({ host: config.HOST, port: config.PORT });
