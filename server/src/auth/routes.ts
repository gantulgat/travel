import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestContext } from '../app.js';

const provider = z.enum(['google', 'microsoft']);

const tokenResponse = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number(),
});

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { idTokens, users, tokens, audit, config } = app.services;
  const authRateLimit = { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } };

  app.post(
    '/sign-in',
    {
      config: authRateLimit,
      schema: {
        tags: ['auth'],
        summary: 'Exchange a Google or Microsoft ID token for API tokens',
        body: z.object({ provider, idToken: z.string().min(20) }),
        response: {
          200: tokenResponse.extend({
            user: z.object({
              id: z.string(),
              email: z.string().nullable(),
              displayName: z.string().nullable(),
            }),
            isNewUser: z.boolean(),
          }),
        },
      },
    },
    async (request) => {
      const identity = await idTokens.verify(request.body.provider, request.body.idToken);
      const { user, created } = await users.findOrCreateForIdentity(identity);
      const pair = await tokens.issueTokens(user.id, request.headers['user-agent']);
      await audit.record(user.id, created ? 'auth.sign_up' : 'auth.sign_in', requestContext(request), {
        provider: identity.provider,
      });
      return {
        ...pair,
        user: { id: user.id, email: user.email, displayName: user.display_name },
        isNewUser: created,
      };
    },
  );

  app.post(
    '/refresh',
    {
      config: authRateLimit,
      schema: {
        tags: ['auth'],
        summary: 'Rotate a refresh token and get a new access token',
        body: z.object({ refreshToken: z.string().min(10) }),
        response: { 200: tokenResponse },
      },
    },
    async (request) => tokens.refresh(request.body.refreshToken, request.headers['user-agent']),
  );

  app.post(
    '/sign-out',
    {
      schema: {
        tags: ['auth'],
        summary: 'Revoke a refresh token (and its rotation family)',
        body: z.object({ refreshToken: z.string().min(10) }),
      },
    },
    async (request, reply) => {
      await tokens.revoke(request.body.refreshToken);
      return reply.status(204).send();
    },
  );

  app.post(
    '/link',
    {
      onRequest: app.authenticate,
      config: authRateLimit,
      schema: {
        tags: ['auth'],
        summary: 'Link another Google/Microsoft sign-in to the current account',
        security: [{ bearerAuth: [] }],
        body: z.object({ provider, idToken: z.string().min(20) }),
      },
    },
    async (request, reply) => {
      const identity = await idTokens.verify(request.body.provider, request.body.idToken);
      await users.linkIdentity(request.userId, identity);
      await audit.record(request.userId, 'auth.identity_linked', requestContext(request), {
        provider: identity.provider,
      });
      return reply.status(204).send();
    },
  );
};
