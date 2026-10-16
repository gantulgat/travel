import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { createRemoteJWKSet, type JWTVerifyGetKey } from 'jose';
import { sql } from 'kysely';
import type { Config } from './config.js';
import type { DB } from './db/database.js';
import { AuditLog } from './audit/audit-log.js';
import { AppleAuthClient, appleAudiences } from './auth/apple-client.js';
import { redactUrl } from './lib/log-redaction.js';
import { AppleNotificationHandler } from './auth/apple-notifications.js';
import { AppleTokenService } from './auth/apple-tokens.js';
import { APPLE_JWKS_URL, OidcIdTokenVerifier, type IdTokenVerifier } from './auth/id-token-verifier.js';
import { TokenService } from './auth/token-service.js';
import { DeviceService } from './devices/device-service.js';
import { HealthService } from './health/health-service.js';
import { IntegrationService } from './integrations/integration-service.js';
import { createProviderRegistry, type ProviderRegistry } from './integrations/registry.js';
import { InMemoryJobQueue, type JobQueue } from './jobs/job-queue.js';
import { TokenCipher } from './lib/crypto.js';
import { AppError, unauthorized } from './lib/errors.js';
import type { FetchFn } from './lib/http.js';
import { UserService } from './users/user-service.js';
import { WorkoutService } from './workouts/workout-service.js';
import { authRoutes } from './auth/routes.js';
import { deviceRoutes } from './devices/routes.js';
import { healthRoutes } from './health/routes.js';
import { integrationRoutes } from './integrations/routes.js';
import { webhookRoutes } from './integrations/webhook-routes.js';
import { userRoutes } from './users/routes.js';
import { workoutRoutes } from './workouts/routes.js';

export interface AppServices {
  config: Config;
  db: DB;
  tokens: TokenService;
  idTokens: IdTokenVerifier;
  appleTokens: AppleTokenService;
  appleNotifications: AppleNotificationHandler;
  users: UserService;
  health: HealthService;
  workouts: WorkoutService;
  devices: DeviceService;
  integrations: IntegrationService;
  audit: AuditLog;
  jobs: JobQueue;
}

export interface BuildAppOptions {
  config: Config;
  db: DB;
  jobs?: JobQueue;
  idTokenVerifier?: IdTokenVerifier;
  /** Overridable for tests; defaults to Apple's published JWKS (ID tokens and notifications). */
  appleJwks?: JWTVerifyGetKey;
  providers?: ProviderRegistry;
  fetch?: FetchFn;
  now?: () => Date;
}

declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
  }
  interface FastifyInstance {
    services: AppServices;
    authenticate: (request: FastifyRequest) => Promise<void>;
  }
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const { config, db } = options;
  const app = Fastify({
    logger:
      config.NODE_ENV === 'test'
        ? false
        : {
            level: config.LOG_LEVEL,
            redact: [
              'req.headers.authorization',
              'req.body.idToken',
              'req.body.refreshToken',
              'req.body.authorizationCode',
              'req.body.id_token',
              'req.body.code',
            ],
            serializers: {
              req: (request: FastifyRequest) => ({
                method: request.method,
                url: redactUrl(request.url),
                host: request.host,
                remoteAddress: request.ip,
              }),
            },
            ...(config.NODE_ENV === 'development' ? { transport: { target: 'pino-pretty' } } : {}),
          },
    trustProxy: config.TRUST_PROXY,
    bodyLimit: 10 * 1024 * 1024,
  }).withTypeProvider<ZodTypeProvider>();

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const audit = new AuditLog(db);
  const jobs = options.jobs ?? new InMemoryJobQueue();
  const health = new HealthService(db);
  const workouts = new WorkoutService(db);
  const cipher = new TokenCipher(config.TOKEN_ENCRYPTION_KEY);
  const users = new UserService(db);
  const tokens = new TokenService(db, {
    jwtSecret: config.JWT_SECRET,
    issuer: config.PUBLIC_BASE_URL,
    accessTokenTtlSeconds: config.ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlDays: config.REFRESH_TOKEN_TTL_DAYS,
    now: options.now,
  });
  const integrations = new IntegrationService({
    config,
    db,
    providers: options.providers ?? createProviderRegistry(config, options.fetch),
    cipher,
    jobs,
    health,
    workouts,
    audit,
    logger: app.log,
    now: options.now,
  });
  const appleJwks = options.appleJwks ?? createRemoteJWKSet(new URL(APPLE_JWKS_URL));
  const appleClient = new AppleAuthClient(
    {
      teamId: config.APPLE_TEAM_ID,
      keyId: config.APPLE_KEY_ID,
      privateKey: config.APPLE_PRIVATE_KEY,
      servicesId: config.APPLE_SERVICES_ID,
      redirectUri: new URL('/v1/auth/apple/callback', config.PUBLIC_BASE_URL).toString(),
      now: options.now,
    },
    options.fetch,
  );
  if (appleAudiences(config).length > 0 && !appleClient.isConfigured()) {
    // Sign-in still works, but App Store guideline 5.1.1(v) requires revoking Apple tokens on account deletion.
    app.log.warn(
      'Sign in with Apple is enabled but APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY are not all set: ' +
        'Apple tokens will not be stored or revoked',
    );
  }
  const appleTokens = new AppleTokenService({
    client: appleClient,
    users,
    cipher,
    logger: app.log,
  });
  const services: AppServices = {
    config,
    db,
    audit,
    jobs,
    health,
    workouts,
    users,
    tokens,
    integrations,
    appleTokens,
    devices: new DeviceService(db),
    idTokens:
      options.idTokenVerifier ??
      new OidcIdTokenVerifier({
        googleClientIds: config.GOOGLE_CLIENT_IDS,
        microsoftClientId: config.MICROSOFT_CLIENT_ID,
        microsoftAllowedTenants: config.MICROSOFT_ALLOWED_TENANTS,
        appleClientIds: appleAudiences(config),
        appleJwks,
      }),
    appleNotifications: new AppleNotificationHandler({
      jwks: appleJwks,
      audiences: appleAudiences(config),
      users,
      tokens,
      appleTokens,
      audit,
      integrations,
      logger: app.log,
    }),
  };
  app.decorate('services', services);
  app.decorateRequest('userId', '');
  app.decorate('authenticate', async (request: FastifyRequest) => {
    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw unauthorized();
    request.userId = await services.tokens.verifyAccessToken(header.slice(7));
  });

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cors, { origin: config.CORS_ORIGINS.length > 0 ? config.CORS_ORIGINS : false });
  await app.register(formbody);
  await app.register(rateLimit, {
    max: config.RATE_LIMIT_PER_MINUTE,
    timeWindow: '1 minute',
    allowList: (request) => request.url.startsWith('/healthz') || request.url.startsWith('/readyz'),
  });

  if (config.ENABLE_API_DOCS) {
    await app.register(swagger, {
      openapi: {
        info: {
          title: 'Whole Health API',
          version: '1.0.0',
          description:
            'Health data storage, SSO and third-party integrations for the Whole Health mobile app.',
        },
        servers: [{ url: config.PUBLIC_BASE_URL }],
        components: {
          securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
        },
      },
      transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: '/docs' });
  }

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof AppError) {
      return reply
        .status(error.statusCode)
        .send({ error: { code: error.code, message: error.message, details: error.details } });
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      return reply.status(400).send({
        error: { code: 'validation_error', message: 'Request validation failed', details: error.validation },
      });
    }
    const statusCode = (error as { statusCode?: number }).statusCode;
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      return reply.status(statusCode).send({
        error: {
          code: (error as { code?: string }).code ?? 'request_error',
          message: (error as Error).message,
        },
      });
    }
    request.log.error({ err: error }, 'unhandled error');
    return reply.status(500).send({ error: { code: 'internal_error', message: 'Something went wrong' } });
  });

  app.get('/healthz', { schema: { hide: true } }, async () => ({ status: 'ok' }));
  app.get('/readyz', { schema: { hide: true } }, async (_request, reply) => {
    try {
      await sql`select 1`.execute(db);
      return { status: 'ready' };
    } catch {
      return reply.status(503).send({ status: 'database_unavailable' });
    }
  });

  await app.register(authRoutes, { prefix: '/v1/auth' });
  await app.register(userRoutes, { prefix: '/v1/me' });
  await app.register(healthRoutes, { prefix: '/v1/health' });
  await app.register(workoutRoutes, { prefix: '/v1/workouts' });
  await app.register(deviceRoutes, { prefix: '/v1/devices' });
  await app.register(integrationRoutes, { prefix: '/v1/integrations' });
  await app.register(webhookRoutes, { prefix: '/webhooks' });

  return app;
}

export function requestContext(request: FastifyRequest) {
  return { ip: request.ip, userAgent: request.headers['user-agent'] };
}
