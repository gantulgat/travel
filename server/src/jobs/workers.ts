import type { FastifyBaseLogger } from 'fastify';
import type { PgBoss } from 'pg-boss';
import type { AppServices } from '../app.js';
import type { Config } from '../config.js';
import type { StravaWebhookEvent } from '../integrations/integration-service.js';
import { JOBS } from './job-queue.js';

export async function startWorkers(
  boss: PgBoss,
  services: AppServices,
  config: Config,
  log: FastifyBaseLogger,
) {
  await boss.work<{ connectionId: string }>(
    JOBS.syncConnection,
    { batchSize: 1, localConcurrency: 4 },
    async ([job]) => {
      if (!job) return;
      const result = await services.integrations.syncConnection(job.data.connectionId);
      log.info({ connectionId: job.data.connectionId, result }, 'integration sync finished');
    },
  );

  await boss.work<StravaWebhookEvent>(
    JOBS.stravaEvent,
    { batchSize: 1, localConcurrency: 2 },
    async ([job]) => {
      if (job) await services.integrations.handleStravaEvent(job.data);
    },
  );

  await boss.work(JOBS.syncAll, async () => {
    const count = await services.integrations.enqueueAllActive();
    log.info({ count }, 'queued periodic integration syncs');
  });

  await boss.work(JOBS.maintenance, async () => {
    const states = await services.integrations.purgeExpiredStates();
    const tokens = await services.tokens.deleteExpired();
    log.info({ states, tokens }, 'maintenance finished');
  });

  await boss.schedule(JOBS.syncAll, config.SYNC_CRON);
  await boss.schedule(JOBS.maintenance, '23 3 * * *');
}
