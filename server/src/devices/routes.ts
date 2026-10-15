import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';

export const deviceRoutes: FastifyPluginAsyncZod = async (app) => {
  const { devices } = app.services;
  app.addHook('onRequest', app.authenticate);

  app.post(
    '/',
    {
      schema: {
        tags: ['devices'],
        summary: 'Register (or update) the phone that uploads on-device health data',
        security: [{ bearerAuth: [] }],
        body: z.object({
          id: z.uuid().optional(),
          platform: z.enum(['ios', 'android']),
          model: z.string().max(120).nullish(),
          osVersion: z.string().max(60).nullish(),
          appVersion: z.string().max(60).nullish(),
        }),
      },
    },
    async (request) => devices.register(request.userId, request.body),
  );

  app.get(
    '/',
    { schema: { tags: ['devices'], summary: 'Registered devices', security: [{ bearerAuth: [] }] } },
    async (request) => ({ items: await devices.list(request.userId) }),
  );

  app.delete(
    '/:id',
    {
      schema: {
        tags: ['devices'],
        summary: 'Forget a device',
        security: [{ bearerAuth: [] }],
        params: z.object({ id: z.uuid() }),
      },
    },
    async (request, reply) => {
      await devices.remove(request.userId, request.params.id);
      return reply.status(204).send();
    },
  );
};
