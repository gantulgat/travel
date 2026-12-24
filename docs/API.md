# API reference

The server publishes a live OpenAPI 3 description and Swagger UI:

* UI: `https://<api-host>/docs`
* JSON: `https://<api-host>/docs/json`

(Disable both with `ENABLE_API_DOCS=false`.)

All endpoints use JSON. Authenticated endpoints need `Authorization: Bearer <accessToken>`. Errors share one envelope:

```json
{ "error": { "code": "validation_error", "message": "Request validation failed", "details": [ ... ] } }
```

Common codes: `unauthorized` (401), `refresh_token_rotated` (401, retry with the stored tokens), `forbidden` (403), `not_found` (404), `conflict` (409), `validation_error` / `bad_request` (400), `provider_not_configured` (503), `internal_error` (500). Rate limits: 300 req/min per IP overall, 30 req/min on `/v1/auth/*` (configurable); limited calls return 429.

## Auth

| Method | Path | Body | Notes |
|---|---|---|---|
| POST | `/v1/auth/sign-in` | `{ provider: "google" \| "microsoft" \| "apple", idToken, nonce?, authorizationCode?, fullName? }` | Creates the account on first sign-in. Returns `{ accessToken, refreshToken, tokenType, expiresIn, user, isNewUser }`. |
| POST | `/v1/auth/refresh` | `{ refreshToken }` | Rotates the refresh token. Store both new tokens. |
| POST | `/v1/auth/sign-out` | `{ refreshToken }` | Revokes the session family. 204. |
| POST | `/v1/auth/link` 🔒 | same body as `sign-in` | Adds another sign-in method. 409 if it belongs to another account. 204. |
| POST | `/v1/auth/apple/callback` | form (`application/x-www-form-urlencoded`) | Sign in with Apple return URL for the Android web flow (public). Answers `303` to the app; see below. |
| GET | `/v1/auth/apple/callback` | query parameters | Same as the POST, for a result delivered as query parameters. |

Sign-in and link body fields:

| Field | Type | Notes |
|---|---|---|
| `provider` | `"google"` \| `"microsoft"` \| `"apple"` | |
| `idToken` | string (≥ 20 chars) | OpenID Connect ID token from the provider. Its audience must be one of the server's client IDs (`GOOGLE_CLIENT_IDS`, `MICROSOFT_CLIENT_ID`, `APPLE_CLIENT_IDS` / `APPLE_SERVICES_ID`). |
| `nonce` | string (≤ 256) | **Required for Apple** (400 without it): the raw nonce whose lowercase hex SHA-256 the app passed to Apple. The token's `nonce` claim must equal that hash, otherwise 401. |
| `authorizationCode` | string (≤ 2048) | Apple only, optional. One-time code the server redeems for an Apple refresh token so it can revoke it later. A failed exchange never fails the request. |
| `fullName` | `{ givenName?: string \| null, familyName?: string \| null }` (each ≤ 100) | Apple only, optional. Apple shares the name only on the first authorization; it becomes the display name of a new account, or fills in an empty one. |

`nonce`, `authorizationCode` and `fullName` are ignored for Google and Microsoft. Example Apple sign-in:

```json
{
  "provider": "apple",
  "idToken": "eyJraWQiOiJXNldjT0tCIiwiYWxnIjoiUlMyNTYifQ…",
  "nonce": "oF3x0n7Qm2yP5Zr8T1aVbKc4dEgHiJkLmNoPqRsTuVw",
  "authorizationCode": "c1a2b3…",
  "fullName": { "givenName": "Ada", "familyName": "Lovelace" }
}
```

**Apple callback (Android).** Apple form-posts the web-flow result to `/v1/auth/apple/callback`, the return URL registered for the Services ID. The server signs nobody in here. It answers `303` with `Location: intent://callback?<fields>#Intent;package=<APPLE_ANDROID_PACKAGE>;scheme=signinwithapple;end`, where `<fields>` are only `code`, `id_token`, `state`, `user` and `error` (whichever are present), URL-encoded. The app then calls `POST /v1/auth/sign-in` with the ID token and its nonce. Details in [AUTH_SETUP.md](AUTH_SETUP.md#2-services-id-android-only).

## Account

| Method | Path | Notes |
|---|---|---|
| GET | `/v1/me` 🔒 | Profile, preferences, linked identities |
| PATCH | `/v1/me` 🔒 | `{ displayName?, preferences?: { timezone?, units?: "metric" \| "imperial", sourcePriority?: { [metricOrCategory]: string[] } } }` |
| DELETE | `/v1/me/identities/{id}` 🔒 | Unlink a sign-in method (not the last one). For Apple, also revokes the stored Apple token (best effort). |
| GET | `/v1/me/export` 🔒 | All data as NDJSON: lines `{ kind: profile \| device \| integration \| workout \| sample, data }` |
| DELETE | `/v1/me` 🔒 | `{ "confirm": "DELETE" }`. Disconnects integrations, revokes Apple sign-in tokens (best effort) and erases everything. 204. |

## Health data

| Method | Path | Notes |
|---|---|---|
| GET | `/v1/health/metrics` 🔒 | Metric catalogue: type, label, canonical unit, category, aggregation, valid range |
| POST | `/v1/health/samples/batch` 🔒 | `{ deviceId?, samples: [...] }`, at most 5,000. Returns `{ accepted, rejected: [{ index, reason }] }`. Idempotent. |
| GET | `/v1/health/samples` 🔒 | `?type=&from=&to=&limit=&cursor=&sourcePlatform=`, newest first, cursor pagination |
| GET | `/v1/health/summary/daily` 🔒 | `?from=YYYY-MM-DD&to=YYYY-MM-DD&types=steps,weight&tz=Europe/Paris`. Default: the last 7 days, all metrics. Max 366 days. |
| GET | `/v1/health/latest` 🔒 | `?types=weight,blood_pressure_systolic`: most recent reading per type |
| GET | `/v1/health/sources` 🔒 | `?days=30`: which sources delivered data, with counts and last-seen time |
| DELETE | `/v1/health/samples` 🔒 | `?sourcePlatform=health_connect`: delete everything from one source |

Sample object:

```json
{
  "type": "heart_rate",
  "value": 62,
  "unit": "bpm",
  "startTime": "2026-10-15T06:10:00Z",
  "endTime": "2026-10-15T06:10:00Z",
  "sourcePlatform": "health_connect",
  "sourceApp": "com.sec.android.app.shealth",
  "sourceDevice": "Galaxy Watch8",
  "externalId": "HEART_RATE:4f9c…",
  "metadata": { "recordingMethod": "automatic" }
}
```

`sourcePlatform` is one of `apple_health`, `health_connect`, `strava`, `withings`, `google_health`, `ble_scale`, `manual`.

Daily summary entry:

```json
{
  "date": "2026-10-14", "type": "steps", "unit": "count", "aggregation": "sum",
  "value": 9000, "count": 412,
  "source": "health_connect:com.sec.android.app.shealth",
  "sources": [
    { "source": "health_connect:com.sec.android.app.shealth", "value": 9000 },
    { "source": "health_connect:com.google.android.apps.fitness", "value": 8500 }
  ]
}
```

## Workouts and devices

| Method | Path | Notes |
|---|---|---|
| POST | `/v1/workouts/batch` 🔒 | `{ deviceId?, workouts: [{ sourcePlatform, externalId, activityType, startTime, endTime, distanceMeters?, energyKcal?, … }] }` |
| GET | `/v1/workouts` 🔒 | `?from=&to=&before=&activityType=&limit=` (paginate with `nextBefore`) |
| GET | `/v1/workouts/{id}` 🔒 | |
| POST | `/v1/devices` 🔒 | `{ id?, platform: ios \| android, model?, osVersion?, appVersion? }`: register or update |
| GET | `/v1/devices` 🔒 | |
| DELETE | `/v1/devices/{id}` 🔒 | |

Activity types: `running, walking, hiking, cycling, swimming, rowing, elliptical, stair_climbing, strength_training, hiit, yoga, pilates, skiing, snowboarding, skating, paddling, surfing, climbing, racquet_sports, team_sports, golf, dance, martial_arts, wheelchair, other`.

## Integrations

| Method | Path | Notes |
|---|---|---|
| GET | `/v1/integrations` 🔒 | `[{ id, displayName, description, dataTypes, configured, connection: { status, connectedAt, lastSyncAt, lastError } \| null }]` |
| POST | `/v1/integrations/{provider}/authorize` 🔒 | `{ appRedirectUri }` → `{ authorizeUrl }`. Open it in a browser tab. |
| GET | `/v1/integrations/{provider}/callback` | Provider redirect target (public; protected by single-use `state`) |
| POST | `/v1/integrations/{provider}/sync` 🔒 | Queue an immediate sync. 202. |
| DELETE | `/v1/integrations/{provider}?purge=true` 🔒 | Disconnect (revoke at the provider), optionally delete imported data |

Providers: `strava`, `withings`, `google_health`.

## Webhooks (called by providers)

| Method | Path | Notes |
|---|---|---|
| GET | `/webhooks/strava` | Subscription handshake (`hub.challenge` / `hub.verify_token`) |
| POST | `/webhooks/strava` | Activity create/update/delete and deauthorization events |
| HEAD/GET/POST | `/webhooks/withings` | URL validation and notifications (`userid`, `appli`, form-encoded) |
| POST | `/webhooks/apple` | Sign in with Apple server-to-server notifications: `{ "payload": "<JWT>" }` |

`/webhooks/apple` is the only signed webhook. `payload` must be a JWT signed with Apple's keys (RS256, issuer `https://appleid.apple.com`, audience one of the Apple client IDs); its `events` claim (an object or a JSON-encoded string) carries `type` and `sub`. A valid notification returns `200 { "received": true }`, including for users the server doesn't know. Anything else returns `400` and changes nothing, or `503 provider_not_configured` if no Apple client ID (`APPLE_CLIENT_IDS` / `APPLE_SERVICES_ID`) is configured on the server. Event handling (`consent-revoked`, `account-deleted`, `email-enabled`, `email-disabled`) is described in [AUTH_SETUP.md](AUTH_SETUP.md#server-to-server-notifications).

## Operations

| Method | Path | Notes |
|---|---|---|
| GET | `/healthz` | Process is up |
| GET | `/readyz` | Database reachable (503 otherwise) |

## Example session

```bash
API=https://api.example.com
TOKENS=$(curl -s -X POST $API/v1/auth/sign-in -H 'content-type: application/json' \
  -d "{\"provider\":\"google\",\"idToken\":\"$GOOGLE_ID_TOKEN\"}")
ACCESS=$(echo "$TOKENS" | jq -r .accessToken)

curl -s -X POST $API/v1/health/samples/batch -H "authorization: Bearer $ACCESS" -H 'content-type: application/json' -d '{
  "samples": [{ "type": "weight", "value": 72.4, "unit": "kg",
                "startTime": "2026-10-15T07:00:00Z", "endTime": "2026-10-15T07:00:00Z",
                "sourcePlatform": "manual" }]
}'

curl -s "$API/v1/health/summary/daily?types=steps,weight,sleep_total" -H "authorization: Bearer $ACCESS" | jq
```
