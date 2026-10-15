export const JOBS = {
  /** Pull new data for one integration connection. data: { connectionId } */
  syncConnection: 'integration-sync',
  /** Process a Strava webhook event. data: StravaWebhookEvent */
  stravaEvent: 'strava-event',
  /** Scheduled: enqueue a sync for every active connection. */
  syncAll: 'integration-sync-all',
  /** Scheduled: purge expired OAuth states and refresh tokens. */
  maintenance: 'maintenance',
} as const;

export type JobName = (typeof JOBS)[keyof typeof JOBS];

export interface SendOptions {
  /** Collapses duplicate jobs (e.g. one pending sync per connection). */
  singletonKey?: string;
  startAfterSeconds?: number;
}

export interface JobQueue {
  send(name: JobName, data: object, options?: SendOptions): Promise<void>;
}

/** Records jobs instead of running them; used by tests and when no worker is configured. */
export class InMemoryJobQueue implements JobQueue {
  readonly sent: { name: JobName; data: object; options?: SendOptions }[] = [];

  async send(name: JobName, data: object, options?: SendOptions): Promise<void> {
    this.sent.push({ name, data, options });
  }

  clear(): void {
    this.sent.length = 0;
  }
}
