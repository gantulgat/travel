import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { SOURCE_PLATFORMS } from '../health/metrics.js';
import { ACTIVITY_TYPES } from './activity-types.js';

const workoutInput = z.object({
  sourcePlatform: z.enum(SOURCE_PLATFORMS),
  sourceApp: z.string().max(200).nullish(),
  externalId: z.string().min(1).max(200),
  activityType: z.enum(ACTIVITY_TYPES),
  name: z.string().max(200).nullish(),
  startTime: z.coerce.date(),
  endTime: z.coerce.date(),
  durationSeconds: z.number().int().min(0).nullish(),
  distanceMeters: z.number().min(0).nullish(),
  energyKcal: z.number().min(0).nullish(),
  avgHeartRate: z.number().min(0).max(300).nullish(),
  maxHeartRate: z.number().min(0).max(300).nullish(),
  elevationGainMeters: z.number().nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
});

export const workoutRoutes: FastifyPluginAsyncZod = async (app) => {
  const { workouts, devices } = app.services;
  app.addHook('onRequest', app.authenticate);

  app.post(
    '/batch',
    {
      schema: {
        tags: ['workouts'],
        summary: 'Upload workouts read on the device (idempotent on sourcePlatform + externalId)',
        security: [{ bearerAuth: [] }],
        body: z.object({ deviceId: z.uuid().optional(), workouts: z.array(workoutInput).min(1).max(1000) }),
        response: { 200: z.object({ accepted: z.number() }) },
      },
    },
    async (request) => {
      const accepted = await workouts.ingest(request.userId, request.body.workouts);
      if (request.body.deviceId) await devices.markSynced(request.userId, request.body.deviceId);
      return { accepted };
    },
  );

  app.get(
    '/',
    {
      schema: {
        tags: ['workouts'],
        summary: 'Workouts from every source, newest first',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          from: z.coerce.date().optional(),
          to: z.coerce.date().optional(),
          before: z.coerce.date().optional().describe('Pagination: pass nextBefore from the previous page'),
          activityType: z.enum(ACTIVITY_TYPES).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
    },
    async (request) => workouts.list(request.userId, request.query),
  );

  app.get(
    '/:id',
    {
      schema: {
        tags: ['workouts'],
        summary: 'One workout',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: z.uuid() }),
      },
    },
    async (request) => workouts.get(request.userId, request.params.id),
  );
};
