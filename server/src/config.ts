import { z } from 'zod';

const csv = z
  .string()
  .optional()
  .transform((value) =>
    (value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item.length > 0),
  );

const bool = (defaultValue: boolean) =>
  z
    .string()
    .optional()
    .transform((value) =>
      value === undefined || value === '' ? defaultValue : ['1', 'true', 'yes'].includes(value.toLowerCase()),
    );

const optionalString = z
  .string()
  .optional()
  .transform((value) => (value && value.trim().length > 0 ? value.trim() : undefined));

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().positive().default(8080),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  /** Public HTTPS origin of this API, used to build OAuth redirect and webhook URLs. */
  PUBLIC_BASE_URL: z.url().default('http://localhost:8080'),
  TRUST_PROXY: bool(false),
  CORS_ORIGINS: csv,
  ENABLE_API_DOCS: bool(true),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(300),
  AUTH_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(30),

  DATABASE_URL: z.string().min(1).default('postgres://postgres:postgres@localhost:5432/wholehealth'),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  DATABASE_SSL: bool(false),
  ENABLE_TIMESCALE: bool(false),

  /** HMAC secret for API access tokens (>= 32 chars). */
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(60),
  /** base64-encoded 32-byte key used to encrypt third-party OAuth tokens at rest. */
  TOKEN_ENCRYPTION_KEY: z
    .string()
    .refine(
      (value) => Buffer.from(value, 'base64').length === 32,
      'TOKEN_ENCRYPTION_KEY must be 32 bytes, base64 encoded',
    ),

  /** OAuth client IDs whose Google ID tokens are accepted (web/server, iOS, Android). */
  GOOGLE_CLIENT_IDS: csv,
  /** Entra ID (Azure AD) application (client) ID used by the mobile app. */
  MICROSOFT_CLIENT_ID: optionalString,
  /** Restrict Microsoft sign-in to these tenant IDs. Empty = any tenant + personal accounts. */
  MICROSOFT_ALLOWED_TENANTS: csv,

  /** iOS bundle IDs whose Sign in with Apple ID tokens are accepted (native flow). */
  APPLE_CLIENT_IDS: csv,
  /** Services ID used for the web flow on Android; also accepted as an ID token audience. */
  APPLE_SERVICES_ID: optionalString,
  /** Team ID plus a Sign in with Apple key, used to sign client secrets for the code exchange and revocation. */
  APPLE_TEAM_ID: optionalString,
  APPLE_KEY_ID: optionalString,
  /** PKCS#8 PEM (.p8 contents). Literal "\n" sequences are turned into newlines so it fits on one line. */
  APPLE_PRIVATE_KEY: optionalString.transform((value) => value?.replace(/\\n/g, '\n')),
  /** Android application ID that the web-flow callback hands the result back to. */
  APPLE_ANDROID_PACKAGE: optionalString
    .transform((value) => value ?? 'com.example.wholehealth')
    .refine(
      (value) => /^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(value),
      'APPLE_ANDROID_PACKAGE must be an Android application ID',
    ),

  /** Deep links the server may redirect to after a provider OAuth flow completes. */
  APP_REDIRECT_URIS: csv.transform((uris) =>
    uris.length > 0 ? uris : ['wholehealth://integrations/callback'],
  ),

  STRAVA_CLIENT_ID: optionalString,
  STRAVA_CLIENT_SECRET: optionalString,
  STRAVA_WEBHOOK_VERIFY_TOKEN: optionalString,

  WITHINGS_CLIENT_ID: optionalString,
  WITHINGS_CLIENT_SECRET: optionalString,

  GOOGLE_HEALTH_CLIENT_ID: optionalString,
  GOOGLE_HEALTH_CLIENT_SECRET: optionalString,

  /** cron for the periodic pull of every active cloud connection. */
  SYNC_CRON: z.string().default('17 */3 * * *'),
  INITIAL_SYNC_DAYS: z.coerce.number().int().positive().max(3650).default(90),
  /** Run job workers inside the API process (handy for single-node installs). */
  RUN_WORKER_IN_API: bool(false),
});

export type Config = z.infer<typeof envSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');
    throw new Error(`Invalid server configuration:\n${issues}`);
  }
  const config = parsed.data;
  if (config.NODE_ENV === 'production' && !config.PUBLIC_BASE_URL.startsWith('https://')) {
    throw new Error('PUBLIC_BASE_URL must use https:// in production');
  }
  return config;
}
