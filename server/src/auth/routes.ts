import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { requestContext } from '../app.js';

const provider = z.enum(['google', 'microsoft', 'apple']);

/** nonce, authorizationCode and fullName are only used for Apple and ignored for other providers. */
const identityToken = z.object({
  provider,
  idToken: z.string().min(20),
  /** Raw nonce whose SHA-256 the app passed to Apple; required for Apple. */
  nonce: z.string().max(256).optional(),
  /** One-time code redeemed for an Apple refresh token, so it can be revoked on account deletion. */
  authorizationCode: z.string().max(2048).optional(),
  /** Apple shares the name only on the first authorization. */
  fullName: z
    .object({
      givenName: z.string().max(100).nullable().optional(),
      familyName: z.string().max(100).nullable().optional(),
    })
    .optional(),
});

/** Fields of Apple's form_post that are handed on to the Android app; anything else is dropped. */
const APPLE_CALLBACK_FIELDS = ['code', 'id_token', 'state', 'user', 'error'] as const;

const tokenResponse = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  tokenType: z.literal('Bearer'),
  expiresIn: z.number(),
});

export const authRoutes: FastifyPluginAsyncZod = async (app) => {
  const { idTokens, users, tokens, appleTokens, audit, config } = app.services;
  const authRateLimit = { rateLimit: { max: config.AUTH_RATE_LIMIT_PER_MINUTE, timeWindow: '1 minute' } };

  app.post(
    '/sign-in',
    {
      config: authRateLimit,
      schema: {
        tags: ['auth'],
        summary: 'Exchange a Google, Microsoft or Apple ID token for API tokens',
        body: identityToken,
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
      const { provider, idToken, nonce, authorizationCode, fullName } = request.body;
      const identity = await idTokens.verify(provider, idToken, { nonce });
      const isApple = identity.provider === 'apple';
      const { user, created } = await users.findOrCreateForIdentity(identity, {
        fullName: isApple ? fullName : undefined,
      });
      if (isApple) await appleTokens.captureRefreshToken(identity, authorizationCode);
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
        summary: 'Link another Google/Microsoft/Apple sign-in to the current account',
        security: [{ bearerAuth: [] }],
        body: identityToken,
      },
    },
    async (request, reply) => {
      const { provider, idToken, nonce, authorizationCode, fullName } = request.body;
      const identity = await idTokens.verify(provider, idToken, { nonce });
      const isApple = identity.provider === 'apple';
      await users.linkIdentity(request.userId, identity, { fullName: isApple ? fullName : undefined });
      if (isApple) await appleTokens.captureRefreshToken(identity, authorizationCode);
      await audit.record(request.userId, 'auth.identity_linked', requestContext(request), {
        provider: identity.provider,
      });
      return reply.status(204).send();
    },
  );

  // Public: Apple's form_post target for the web flow used on Android (Services ID). It
  // authenticates nobody; it hands the result to the app's SignInWithAppleCallback
  // activity, and the app then posts the id_token with its nonce to /sign-in.
  const appleCallback = {
    tags: ['auth'],
    summary: 'Sign in with Apple return URL (Android web flow); redirects into the app',
  };
  const toApp = (params: Record<string, string>) => appleAppRedirect(params, config.APPLE_ANDROID_PACKAGE);

  app.post(
    '/apple/callback',
    { config: authRateLimit, schema: { ...appleCallback, body: z.record(z.string(), z.string()) } },
    async (request, reply) => reply.redirect(toApp(request.body), 303),
  );

  app.get(
    '/apple/callback',
    { config: authRateLimit, schema: { ...appleCallback, querystring: z.record(z.string(), z.string()) } },
    async (request, reply) => reply.redirect(toApp(request.query), 303),
  );
};

/** intent:// URL that Chrome hands to the sign_in_with_apple plugin's callback activity. */
export function appleAppRedirect(params: Record<string, string | undefined>, androidPackage: string): string {
  const forwarded = new URLSearchParams();
  for (const field of APPLE_CALLBACK_FIELDS) {
    const value = params[field];
    if (value !== undefined) forwarded.set(field, value);
  }
  return `intent://callback?${forwarded.toString()}#Intent;package=${androidPackage};scheme=signinwithapple;end`;
}
