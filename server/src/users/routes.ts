import { Readable } from 'node:stream';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestContext, type AppServices } from '../app.js';
import { eraseAccount } from './account-erasure.js';

const preferences = z.object({
  timezone: z.string().max(64).optional(),
  units: z.enum(['metric', 'imperial']).optional(),
  sourcePriority: z.record(z.string(), z.array(z.string().max(200)).max(20)).optional(),
});

const profile = z.object({
  id: z.string(),
  email: z.string().nullable(),
  displayName: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  preferences,
  identities: z.array(
    z.object({ id: z.string(), provider: z.string(), email: z.string().nullable(), createdAt: z.string() }),
  ),
  createdAt: z.string(),
});

export const userRoutes: FastifyPluginAsyncZod = async (app) => {
  const services = app.services;
  app.addHook('onRequest', app.authenticate);

  app.get(
    '/',
    {
      schema: {
        tags: ['account'],
        summary: 'Current user profile',
        security: [{ bearerAuth: [] }],
        response: { 200: profile },
      },
    },
    async (request) => services.users.getProfile(request.userId),
  );

  app.patch(
    '/',
    {
      schema: {
        tags: ['account'],
        summary: 'Update profile and preferences',
        security: [{ bearerAuth: [] }],
        body: z.object({
          displayName: z.string().max(120).nullable().optional(),
          preferences: preferences.optional(),
        }),
        response: { 200: profile },
      },
    },
    async (request) => services.users.updateProfile(request.userId, request.body),
  );

  app.delete(
    '/identities/:identityId',
    {
      schema: {
        tags: ['account'],
        summary: 'Remove a linked sign-in method',
        security: [{ bearerAuth: [] }],
        params: z.object({ identityId: z.uuid() }),
      },
    },
    async (request, reply) => {
      const removed = await services.users.unlinkIdentity(request.userId, request.params.identityId);
      // Best effort: an unlinked Apple ID should also disappear from the user's Apple account settings.
      await services.appleTokens.revoke(removed);
      return reply.status(204).send();
    },
  );

  app.get(
    '/export',
    {
      schema: {
        tags: ['account'],
        summary: 'Download all of your data as newline-delimited JSON (GDPR data portability)',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request, reply) => {
      await services.audit.record(request.userId, 'account.export', requestContext(request));
      reply.header('content-type', 'application/x-ndjson');
      reply.header(
        'content-disposition',
        `attachment; filename="whole-health-export-${new Date().toISOString().slice(0, 10)}.ndjson"`,
      );
      return reply.send(Readable.from(exportLines(services, request.userId)));
    },
  );

  app.delete(
    '/',
    {
      schema: {
        tags: ['account'],
        summary: 'Permanently delete the account and all health data (GDPR erasure)',
        security: [{ bearerAuth: [] }],
        body: z.object({ confirm: z.literal('DELETE') }),
      },
    },
    async (request, reply) => {
      await eraseAccount(services, request.userId, { context: requestContext(request), logger: request.log });
      return reply.status(204).send();
    },
  );
};

async function* exportLines(services: AppServices, userId: string): AsyncGenerator<string> {
  const line = (kind: string, data: unknown) => `${JSON.stringify({ kind, data })}\n`;
  yield line('profile', await services.users.getProfile(userId));
  for (const device of await services.devices.list(userId)) yield line('device', device);
  for (const integration of await services.integrations.catalog(userId)) {
    if (integration.connection)
      yield line('integration', { provider: integration.id, ...integration.connection });
  }

  const db = services.db;
  let lastWorkout: { start: Date; id: string } | null = null;
  for (;;) {
    let q = db.selectFrom('workouts').selectAll().where('user_id', '=', userId);
    if (lastWorkout) {
      const cursor = lastWorkout;
      q = q.where((eb) =>
        eb.or([
          eb('start_time', '>', cursor.start),
          eb.and([eb('start_time', '=', cursor.start), eb('id', '>', cursor.id)]),
        ]),
      );
    }
    const rows = await q.orderBy('start_time').orderBy('id').limit(1000).execute();
    for (const row of rows) yield line('workout', { ...row, user_id: undefined });
    const last = rows.at(-1);
    if (!last || rows.length < 1000) break;
    lastWorkout = { start: last.start_time, id: last.id };
  }

  let lastSampleId: string | null = null;
  for (;;) {
    let q = db
      .selectFrom('health_samples')
      .select([
        'id',
        'type',
        'value',
        'unit',
        'start_time',
        'end_time',
        'source_platform',
        'source_app',
        'source_device',
        'external_id',
        'metadata',
      ])
      .where('user_id', '=', userId);
    if (lastSampleId) q = q.where('id', '>', lastSampleId as never);
    const rows = await q.orderBy('id').limit(5000).execute();
    for (const row of rows) yield line('sample', row);
    const last = rows.at(-1);
    if (!last || rows.length < 5000) break;
    lastSampleId = last.id;
  }
}
