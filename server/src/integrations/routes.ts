import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestContext } from '../app.js';

export const integrationRoutes: FastifyPluginAsyncZod = async (app) => {
  const { integrations } = app.services;
  const providerParams = z.object({ provider: z.string().min(1).max(40) });

  app.get(
    '/',
    {
      onRequest: app.authenticate,
      schema: {
        tags: ['integrations'],
        summary: 'Cloud integrations with their configuration and connection status',
        security: [{ bearerAuth: [] }],
      },
    },
    async (request) => ({ items: await integrations.catalog(request.userId) }),
  );

  app.post(
    '/:provider/authorize',
    {
      onRequest: app.authenticate,
      schema: {
        tags: ['integrations'],
        summary: 'Start the OAuth flow; open the returned URL in a browser tab',
        security: [{ bearerAuth: [] }],
        params: providerParams,
        body: z.object({ appRedirectUri: z.string().min(1).max(300) }),
        response: { 200: z.object({ authorizeUrl: z.string() }) },
      },
    },
    async (request) =>
      integrations.startAuthorization(request.userId, request.params.provider, request.body.appRedirectUri),
  );

  // Public: the provider redirects the user's browser here. Authenticated via the one-time `state`.
  app.get(
    '/:provider/callback',
    {
      schema: {
        tags: ['integrations'],
        summary: 'OAuth redirect target registered with the provider',
        params: providerParams,
        querystring: z.record(z.string(), z.string()),
      },
    },
    async (request, reply) => {
      const outcome = await integrations.handleCallback(
        request.params.provider,
        request.query,
        requestContext(request),
      );
      if (outcome.kind === 'redirect') return reply.redirect(outcome.location, 302);
      return reply
        .status(400)
        .type('text/html; charset=utf-8')
        .send(
          `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><title>Whole Health</title></head>` +
            `<body style="font-family:system-ui;padding:2rem"><h1>Connection failed</h1><p>${escapeHtml(outcome.message)}</p></body></html>`,
        );
    },
  );

  app.post(
    '/:provider/sync',
    {
      onRequest: app.authenticate,
      schema: {
        tags: ['integrations'],
        summary: 'Queue an immediate sync',
        security: [{ bearerAuth: [] }],
        params: providerParams,
      },
    },
    async (request, reply) => {
      await integrations.requestSync(request.userId, request.params.provider);
      return reply.status(202).send({ queued: true });
    },
  );

  app.delete(
    '/:provider',
    {
      onRequest: app.authenticate,
      schema: {
        tags: ['integrations'],
        summary: 'Disconnect; optionally delete the data it imported',
        security: [{ bearerAuth: [] }],
        params: providerParams,
        querystring: z.object({ purge: z.enum(['true', 'false']).default('false') }),
      },
    },
    async (request) =>
      integrations.disconnect(request.userId, request.params.provider, {
        purge: request.query.purge === 'true',
        ip: request.ip,
        userAgent: request.headers['user-agent'],
      }),
  );
};

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
}
