import { PgBoss } from 'pg-boss';
import type { JobName, JobQueue, SendOptions } from './job-queue.js';
import { JOBS } from './job-queue.js';

/** Queue definitions shared by the API (producer) and the worker (consumer). */
export const QUEUE_SETTINGS: Record<JobName, Parameters<PgBoss['createQueue']>[1]> = {
  // "stately": at most one queued + one active job per singletonKey (= per connection).
  [JOBS.syncConnection]: {
    policy: 'stately',
    retryLimit: 3,
    retryDelay: 120,
    retryBackoff: true,
    expireInSeconds: 900,
  },
  [JOBS.stravaEvent]: {
    policy: 'standard',
    retryLimit: 5,
    retryDelay: 60,
    retryBackoff: true,
    expireInSeconds: 300,
  },
  [JOBS.syncAll]: { policy: 'singleton', retryLimit: 1, expireInSeconds: 300 },
  [JOBS.maintenance]: { policy: 'singleton', retryLimit: 1, expireInSeconds: 600 },
};

export async function createBoss(connectionString: string, role: 'producer' | 'worker'): Promise<PgBoss> {
  const boss = new PgBoss({
    connectionString,
    // Only workers run maintenance and the cron scheduler; API instances just enqueue.
    supervise: role === 'worker',
    schedule: role === 'worker',
  });
  boss.on('error', (error) => console.error('[pg-boss]', error));
  await boss.start();
  for (const [name, settings] of Object.entries(QUEUE_SETTINGS)) {
    if (!(await boss.getQueue(name))) await boss.createQueue(name, settings);
  }
  return boss;
}

export class PgBossJobQueue implements JobQueue {
  constructor(private readonly boss: PgBoss) {}

  async send(name: JobName, data: object, options?: SendOptions): Promise<void> {
    await this.boss.send(name, data, {
      singletonKey: options?.singletonKey,
      startAfter: options?.startAfterSeconds,
    });
  }
}
