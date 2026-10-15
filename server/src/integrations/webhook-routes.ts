import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { JOBS } from '../jobs/job-queue.js';

/**
 * Inbound provider webhooks. Neither Strava nor Withings sign their payloads, so
 * a webhook never carries data we trust: it only tells us to re-fetch from the
 * provider's API using the stored, user-authorized token.
 */
export const webhookRoutes: FastifyPluginAsyncZod = async (app) => {
  const { integrations, jobs, config } = app.services;
  // Providers deliver from a small set of IPs, so allow far more than the per-user default.
  const webhookRateLimit = { rateLimit: { max: 5000, timeWindow: '1 minute' } };

  // Strava subscription validation handshake (https://developers.strava.com/docs/webhooks/).
  app.get(
    '/strava',
    {
      schema: {
        hide: true,
        querystring: z.object({
          'hub.mode': z.string(),
          'hub.challenge': z.string(),
          'hub.verify_token': z.string(),
        }),
      },
    },
    async (request, reply) => {
      const expected = config.STRAVA_WEBHOOK_VERIFY_TOKEN;
      if (
        !expected ||
        request.query['hub.verify_token'] !== expected ||
        request.query['hub.mode'] !== 'subscribe'
      ) {
        return reply.status(403).send({ error: { code: 'forbidden', message: 'verify token mismatch' } });
      }
      return { 'hub.challenge': request.query['hub.challenge'] };
    },
  );

  app.post(
    '/strava',
    {
      config: webhookRateLimit,
      schema: {
        hide: true,
        body: z.object({
          object_type: z.enum(['activity', 'athlete']),
          object_id: z.number(),
          aspect_type: z.enum(['create', 'update', 'delete']),
          owner_id: z.number(),
          subscription_id: z.number().optional(),
          event_time: z.number().optional(),
          updates: z.record(z.string(), z.string()).optional(),
        }),
      },
    },
    async (request, reply) => {
      // Strava expects a 200 within 2 seconds, so processing happens in the worker.
      await jobs.send(JOBS.stravaEvent, request.body);
      return reply.status(200).send({ received: true });
    },
  );

  // Withings validates the callback URL with HEAD/GET before subscribing.
  app.head('/withings', { schema: { hide: true } }, async (_request, reply) => reply.status(200).send());
  app.get('/withings', { schema: { hide: true } }, async () => ({ ok: true }));

  app.post(
    '/withings',
    {
      config: webhookRateLimit,
      schema: {
        hide: true,
        body: z.object({
          userid: z.coerce.string(),
          appli: z.coerce.number().optional(),
          startdate: z.coerce.number().optional(),
          enddate: z.coerce.number().optional(),
        }),
      },
    },
    async (request) => {
      await integrations.handleWithingsNotification(request.body.userid);
      return { received: true };
    },
  );
};
