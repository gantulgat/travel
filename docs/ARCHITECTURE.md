# Architecture

## Overview

```mermaid
flowchart TB
  subgraph Device["Phone"]
    direction TB
    UI["Flutter UI<br/>(Riverpod, go_router, fl_chart)"]
    Reader["DeviceHealthReader<br/>health plugin"]
    Sync["DeviceSyncService<br/>(foreground + WorkManager / BGTask)"]
    Scale["BleScaleService<br/>flutter_reactive_ble"]
    Store[("Keychain / Keystore<br/>tokens")]
    HK["Apple HealthKit"]:::os
    HC["Health Connect"]:::os
    HK --> Reader
    HC --> Reader
    Reader --> Sync
  end

  subgraph Server["API server (Node.js 22, Fastify 5)"]
    direction TB
    Auth["auth: OIDC ID-token verification<br/>(Google, Microsoft, Apple),<br/>JWT access + rotating refresh tokens"]
    Health["health: ingest, de-dup, daily summaries"]
    Integr["integrations: OAuth connect,<br/>token refresh, provider adapters"]
    Hooks["webhooks: Strava, Withings,<br/>Apple sign-in notifications"]
  end
  Worker["Worker (pg-boss)<br/>syncs, webhooks, cron"]
  DB[("PostgreSQL 17 + TimescaleDB<br/>health_samples hypertable, workouts,<br/>users, connections, audit, pgboss.*")]

  Sync -- "HTTPS JSON batches" --> Health
  UI --> Auth
  UI --> Integr
  Auth & Health & Integr & Hooks --> DB
  Hooks -- enqueue --> DB
  Worker -- "poll jobs" --> DB
  Worker --> Strava["Strava API"] & Withings["Withings API"] & GH["Google Health API"]

  classDef os fill:#eef,stroke:#88a
```

* **One codebase per tier.** The Flutter app targets iOS and Android. The server is one Docker image that runs as the API, the worker or the migration job.
* **PostgreSQL is the only stateful dependency.** The job queue (pg-boss) lives in the `pgboss` schema, so there is no Redis.
* **Two ingestion paths, one data model.** Device data (HealthKit, Health Connect, BLE) is pushed by the app. Cloud data (Strava, Withings, Google Health) is pulled by the worker. Both end up as rows in `health_samples` and `workouts`, tagged with their `source_platform` and `source_app`.

## Server modules (`server/src`)

| Module | Responsibility |
|---|---|
| `config.ts` | Validates every environment variable with zod at start-up; production refuses non-HTTPS `PUBLIC_BASE_URL`. |
| `db/` | Kysely database types, migrations, optional TimescaleDB conversion (`ensureTimescale`). |
| `auth/` | `OidcIdTokenVerifier` (Google, Microsoft and Apple JWKS, issuer/audience/tenant checks, Apple nonce), `TokenService` (HS256 access JWTs, hashed rotating refresh tokens with reuse detection), Sign in with Apple support (`apple-client.ts`: ES256 client secrets, code exchange and revocation; `apple-tokens.ts`: encrypted Apple refresh tokens; `apple-notifications.ts`: server-to-server notifications), routes including the Android `/v1/auth/apple/callback` relay. |
| `users/` | Profile, preferences (time zone, units, source priority), identity linking, NDJSON export, account deletion (`account-erasure.ts`, shared by `DELETE /v1/me` and Apple's `account-deleted` notification). |
| `health/` | Metric catalogue and unit conversion (`metrics.ts`), ingestion and queries (`health-service.ts`). |
| `workouts/`, `devices/` | Workout storage and listing; registered phones and their last sync. |
| `integrations/` | `CloudProvider` interface, provider registry, `IntegrationService` (OAuth state + PKCE, callback, encrypted tokens, refresh under row lock, sync orchestration), webhook routes, providers `strava.ts`, `withings.ts`, `google-health.ts`. |
| `jobs/` | Queue abstraction, pg-boss implementation, worker handlers and schedules. |
| `lib/` | AES-256-GCM token cipher, error types, provider HTTP wrapper, time-zone helpers. |

## Data model

```mermaid
erDiagram
  users ||--o{ user_identities : "signs in with"
  users ||--o{ refresh_tokens : has
  users ||--o{ devices : owns
  users ||--o{ health_samples : records
  users ||--o{ workouts : records
  users ||--o{ integration_connections : connects
  users ||--o{ oauth_states : "pending connect"
  users |o--o{ audit_events : "acted (nullable after deletion)"

  users { uuid id PK
    text email
    text display_name
    jsonb preferences "timezone, units, sourcePriority" }
  user_identities { uuid id PK
    text provider "google | microsoft | apple"
    text subject "UNIQUE(provider, subject)"
    text provider_refresh_token_enc "AES-256-GCM, Apple only"
    text provider_client_id "client ID the token was issued to" }
  refresh_tokens { uuid id PK
    uuid family_id
    text token_hash "SHA-256, never the token"
    timestamptz revoked_at
    uuid replaced_by }
  health_samples { bigint id
    text type "steps, heart_rate, weight…"
    float8 value "canonical unit"
    timestamptz start_time "partition key"
    timestamptz end_time
    text source_platform "apple_health, health_connect, strava…"
    text source_app "com.sec.android.app.shealth…"
    text external_id "UNIQUE(user, platform, external_id, start_time)" }
  workouts { uuid id PK
    text activity_type
    timestamptz start_time
    int duration_seconds
    float8 distance_meters
    text external_id "UNIQUE(user, platform, external_id)" }
  integration_connections { uuid id PK
    text provider "UNIQUE(user, provider)"
    text access_token_enc "AES-256-GCM"
    text refresh_token_enc
    text status "active | reauth_required | error"
    timestamptz last_sync_cursor }
```

**Canonical metrics.** Every sample uses one of the types in `server/src/health/metrics.ts` (mirrored in `app/lib/features/health/domain/metric.dart`), in a fixed unit: kg, m, kcal, bpm, ms, %, mmHg, degC, mmol/L, min, L, g. The server converts common alternatives on ingest (lb, km, mi, kJ, °F, mg/dL, s, mL…) and rejects values outside physiologically plausible ranges.

**Idempotency.** Every ingest is an upsert on `(user_id, source_platform, external_id, start_time)`. External IDs come from the source: HealthKit UUIDs and Health Connect record IDs prefixed with the plugin type, `meas:<grpid>:<type>` for Withings, activity IDs for Strava, data-point names for Google Health. When a source has none, the server derives a SHA-256 of the sample's content. Re-uploading a window is therefore always safe, which is what makes the overlapping sync windows work.

**TimescaleDB.** With `ENABLE_TIMESCALE=true`, `health_samples` becomes a hypertable partitioned by `start_time` in 30-day chunks, and chunks older than 60 days are compressed (segment by `user_id, type`). Both the primary key and the unique key include `start_time`, as hypertables require.

## Sign-in and account lifecycle

* **Identity providers**: Google, Microsoft (Entra ID) and Apple. The app obtains an OpenID Connect ID token from the provider and exchanges it at `POST /v1/auth/sign-in` for the server's own access and refresh tokens. A `user_identities` row (provider + subject) points at the user; one user can link several. Setup and the full flows are in [AUTH_SETUP.md](AUTH_SETUP.md).
* **Apple specifics**: the ID token must carry the SHA-256 of a nonce the app sends alongside it. On iOS the app signs in natively with its bundle ID; on Android it runs Apple's web flow with a Services ID, and `/v1/auth/apple/callback` only relays Apple's form post back into the app.
* **Revocation**: at Apple sign-in the server redeems the authorization code for an Apple refresh token, stored encrypted only so it can be revoked at Apple when the account is deleted, Apple is unlinked, or Apple reports that the user withdrew consent or deleted their Apple Account (App Store guideline 5.1.1(v)). These calls are best effort and never block sign-in, unlinking or deletion.
* **Notifications**: Apple posts signed JWTs to `/webhooks/apple`. Unlike the Strava and Withings webhooks, their content is trusted once the signature checks out: `consent-revoked` signs the user out everywhere, `account-deleted` removes the Apple sign-in and erases the account if it was the only sign-in method, `email-enabled` updates the stored email.

## Sync flows

### Device data (Apple Health / Health Connect)

```mermaid
sequenceDiagram
  participant OS as HealthKit / Health Connect
  participant App as DeviceSyncService
  participant API
  App->>API: POST /v1/devices (register/refresh device)
  loop 7-day chunks from (last success − 3 days) to now
    App->>OS: read every granted type
    OS-->>App: data points (+ source app, device, record id)
    App->>App: map to canonical samples & workouts
    App->>API: POST /v1/health/samples/batch (≤5,000) and /v1/workouts/batch
  end
  App->>App: store new cursor = sync start time
```

The cursor only moves forward after every chunk has uploaded successfully, so a failure retries the whole window next time. It also stays put when a run reads nothing at all, because the health stores return empty results when read access hasn't been granted; the skipped window is then imported once it is.

### Cloud integrations (Strava, Withings, Google Health)

```mermaid
sequenceDiagram
  participant App
  participant API
  participant Browser as Secure browser tab
  participant P as Provider
  participant W as Worker
  App->>API: POST /v1/integrations/strava/authorize {appRedirectUri}
  API-->>App: authorizeUrl (state, PKCE challenge if supported)
  App->>Browser: open authorizeUrl (flutter_web_auth_2)
  Browser->>P: user approves
  P->>API: GET /v1/integrations/strava/callback?code&state
  API->>P: exchange code (client secret stays on server)
  API->>API: store tokens encrypted, enqueue sync
  API-->>Browser: 302 wholehealth://integrations/callback?status=success
  Browser-->>App: callback captured
  W->>P: fetch data since cursor − 2 days (refresh token if needed)
  W->>API: upsert samples / workouts
  P-->>API: webhook (new activity / measurement)
  API->>W: enqueue job
```

* The `state` value is random, single-use, expires after 10 minutes and is bound to the user, which stops CSRF and replay. The app redirect URI must be in `APP_REDIRECT_URIS`, which stops open redirects.
* Access tokens are refreshed when they are within 2 minutes of expiry, inside a `SELECT … FOR UPDATE` transaction, so concurrent workers never use a refresh token twice. This matters for Withings, whose refresh tokens are single-use.
* A 401/403 from a provider marks the connection `reauth_required` and stops retries. The app then shows *Reconnect*. Other errors are retried by pg-boss with exponential back-off.
* Jobs go into a pg-boss `stately` queue keyed by connection ID: at most one queued and one running sync per account.

## De-duplication

The same steps often arrive several times: iPhone and Apple Watch, Samsung Health and Google Fit through Health Connect, Withings and Health Connect. Raw rows are all kept, for provenance and so a user can switch sources later. `GET /v1/health/summary/daily` resolves overlaps per day and per metric:

| Aggregation | Metrics | Rule |
|---|---|---|
| `sum` | steps, distance, energy, floors, exercise minutes, sleep stages, water, nutrition | Pick **one source** for the day: the first match in the user's `preferences.sourcePriority[type or category]`, otherwise the source with the **largest total**. Never add sources together. |
| `avg` | heart rate, HRV, BP, SpO₂, glucose, temperature, respiratory rate | Weighted mean across all sources (by sample count); min/max across all. A preferred source, if set, is used alone. |
| `last` | weight, body composition, height, VO₂ max | Latest reading of the day from any source (or the preferred source). |

The response lists every source's value (`sources[]`), so the app can show "Samsung Health 9,000 · Google Fit 8,500" and explain which one was used.

**Days** are computed in the user's IANA time zone (from the phone, saved in `preferences.timezone`, overridable with `?tz=`). Sleep is attributed to the day you **wake up**. Total sleep (`sleep_total`) is derived per source as unspecified asleep + light + deep + REM, before a source is picked.

## Mobile app architecture

* **State**: Riverpod 3 (`Provider`, `Notifier`, `FutureProvider`) with automatic retry disabled; errors surface in the UI with a Retry action.
* **Navigation**: go_router with an auth redirect (`unknown → splash`, `signedOut → sign-in`) and a `StatefulShellRoute` for the four tabs.
* **Networking**: Dio with an interceptor that refreshes tokens once for any number of parallel 401s. On `refresh_token_rotated` it re-reads tokens written by the other isolate.
* **Secure storage**: tokens in the iOS Keychain (`first_unlock_this_device`, so background sync works while locked) and Android encrypted storage. Non-secret state lives in `SharedPreferencesAsync`, which has no cache, so both isolates see the same values.
* **Testability**: SSO, token store, preferences, health reader and API client are injected through providers; the widget tests override them.

## Adding a cloud provider

1. Create `server/src/integrations/providers/<name>.ts` implementing `CloudProvider`: `authorizeUrl`, `exchangeCode`, `refreshTokens`, `fetchData` (map to `SampleInput` and `WorkoutInput` in canonical units with stable `externalId`s), and optionally `revoke` and `afterConnect`.
2. Add its ID to `PROVIDER_IDS` (`types.ts`), its credentials to `config.ts` and `.env.example`, and register it in `registry.ts`. Add `'<name>'` to `SOURCE_PLATFORMS` in `health/metrics.ts`.
3. If it has webhooks, add a route in `webhook-routes.ts` that only **enqueues** work; never trust webhook payload data.
4. Write tests in the style of `test/integrations.test.ts` with faked HTTP.
5. The app picks it up automatically: the Connections screen lists whatever `GET /v1/integrations` returns. Optionally add an icon in `connections_screen.dart` and a name in `known_sources.dart`.
