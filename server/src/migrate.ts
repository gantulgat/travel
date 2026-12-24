import { loadConfig } from './config.js';
import { createDatabase } from './db/database.js';
import { migrateToLatest } from './db/migrator.js';

const config = loadConfig();
const db = createDatabase(config);
try {
  await migrateToLatest(db, { enableTimescale: config.ENABLE_TIMESCALE });
  console.info('database is up to date');
} catch (error) {
  console.error('migration failed', error);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
