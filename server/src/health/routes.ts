import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { badRequest } from '../lib/errors.js';
import { addDays, isValidTimeZone, localDate } from '../lib/time.js';
import { DERIVED_METRICS, METRICS, SOURCE_PLATFORMS } from './metrics.js';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

const sampleSchema = z.object({
  type: z.string().min(1).max(64),
  value: z.number(),
  unit: z.string().min(1).max(32),
  startTime: z.coerce.date(),
  endTime: z.coerce.date(),
  sourcePlatform: z.enum(SOURCE_PLATFORMS),
  sourceApp: z.string().max(200).nullish(),
  sourceDevice: z.string().max(200).nullish(),
  externalId: z.string().max(200).nullish(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
});

export const healthRoutes: FastifyPluginAsyncZod = async (app) => {
  const { health, devices, users } = app.services;
  app.addHook('onRequest', app.authenticate);

  app.get(
    '/metrics',
    {
      schema: {
        tags: ['health'],
        summary: 'Catalogue of supported metric types and canonical units',
        security: [{ bearerAuth: [] }],
      },
    },
    async () => ({ metrics: METRICS, derived: Object.values(DERIVED_METRICS) }),
  );

  app.post(
    '/samples/batch',
    {
      schema: {
        tags: ['health'],
        summary: 'Upload samples read on the device (Apple Health, Health Connect, BLE scale, manual entry)',
        description:
          'Idempotent: samples are de-duplicated on (sourcePlatform, externalId, startTime), so re-uploading the same window is safe.',
        security: [{ bearerAuth: [] }],
        body: z.object({ deviceId: z.uuid().optional(), samples: z.array(sampleSchema).min(1).max(5000) }),
        response: {
          200: z.object({
            accepted: z.number(),
            rejected: z.array(z.object({ index: z.number(), reason: z.string() })),
          }),
        },
      },
    },
    async (request) => {
      const result = await health.ingestSamples(request.userId, request.body.samples);
      if (request.body.deviceId) await devices.markSynced(request.userId, request.body.deviceId);
      return result;
    },
  );

  app.get(
    '/samples',
    {
      schema: {
        tags: ['health'],
        summary: 'Raw samples for one metric, newest first (cursor paginated)',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          type: z.string(),
          from: z.coerce.date(),
          to: z.coerce.date(),
          limit: z.coerce.number().int().min(1).max(5000).default(500),
          cursor: z.string().optional(),
          sourcePlatform: z.string().optional(),
        }),
      },
    },
    async (request) => health.listSamples(request.userId, request.query),
  );

  app.get(
    '/summary/daily',
    {
      schema: {
        tags: ['health'],
        summary: 'Per-day values for each metric in the user time zone, with cross-source de-duplication',
        security: [{ bearerAuth: [] }],
        querystring: z.object({
          from: isoDate.optional(),
          to: isoDate.optional(),
          types: z.string().optional().describe('Comma separated metric types; default = all'),
          tz: z.string().optional().describe('IANA time zone; default = profile time zone or UTC'),
        }),
      },
    },
    async (request) => {
      const user = await users.getUser(request.userId);
      const timeZone = request.query.tz ?? user.preferences?.timezone ?? 'UTC';
      if (!isValidTimeZone(timeZone)) throw badRequest(`Unknown time zone "${timeZone}"`);
      const to = request.query.to ?? localDate(new Date(), timeZone);
      const from = request.query.from ?? localDate(addDays(new Date(`${to}T12:00:00Z`), -6), timeZone);
      if (from > to) throw badRequest('"from" must not be after "to"');
      const spanDays = (Date.parse(to) - Date.parse(from)) / 86_400_000;
      if (spanDays > 366) throw badRequest('Range is limited to 366 days');
      const types = request.query.types
        ?.split(',')
        .map((t) => t.trim())
        .filter(Boolean);
      const days = await health.dailySummary(request.userId, {
        from,
        to,
        types,
        timeZone,
        preferences: user.preferences,
      });
      return { from, to, timeZone, days };
    },
  );

  app.get(
    '/latest',
    {
      schema: {
        tags: ['health'],
        summary: 'Most recent reading per metric (weight, heart rate, blood pressure…)',
        security: [{ bearerAuth: [] }],
        querystring: z.object({ types: z.string().describe('Comma separated metric types') }),
      },
    },
    async (request) => ({
      items: await health.latest(
        request.userId,
        request.query.types
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
      ),
    }),
  );

  app.get(
    '/sources',
    {
      schema: {
        tags: ['health'],
        summary: 'Data sources that delivered samples recently (e.g. Samsung Health via Health Connect)',
        security: [{ bearerAuth: [] }],
        querystring: z.object({ days: z.coerce.number().int().min(1).max(365).default(30) }),
      },
    },
    async (request) => ({
      sources: await health.sources(request.userId, addDays(new Date(), -request.query.days)),
    }),
  );

  app.delete(
    '/samples',
    {
      schema: {
        tags: ['health'],
        summary: 'Delete every sample that came from one source platform',
        security: [{ bearerAuth: [] }],
        querystring: z.object({ sourcePlatform: z.enum(SOURCE_PLATFORMS) }),
      },
    },
    async (request) => ({
      deleted: await health.deleteBySource(request.userId, request.query.sourcePlatform),
    }),
  );
};
