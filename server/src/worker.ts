import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { createDatabase } from './db/database.js';
import { createBoss, PgBossJobQueue } from './jobs/pg-boss-queue.js';
import { startWorkers } from './jobs/workers.js';

/**
 * Background worker: runs integration syncs, Strava webhook processing and the
 * periodic schedules. Scale horizontally by running more replicas.
 */
const config = loadConfig();
const db = createDatabase(config);
const boss = await createBoss(config.DATABASE_URL, 'worker');
// The Fastify instance is only used to assemble services and a logger; it does not listen.
const app = await buildApp({
  config: { ...config, ENABLE_API_DOCS: false },
  db,
  jobs: new PgBossJobQueue(boss),
});
await startWorkers(boss, app.services, config, app.log);
app.log.info('worker started');

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'worker shutting down');
  await boss.stop({ graceful: true, timeout: 60_000 });
  await app.close();
  await db.destroy();
  process.exit(0);
};
process.once('SIGINT', () => void shutdown('SIGINT'));
process.once('SIGTERM', () => void shutdown('SIGTERM'));
