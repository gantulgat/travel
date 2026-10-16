# Local development

Run the whole system on one machine: database, API server, worker and the Flutter app on an emulator or a real phone.

## Prerequisites

| Tool | Version | Check |
|---|---|---|
| Docker + Compose | 24+ / v2 | `docker compose version` |
| Node.js | 22.12+ | `node --version` |
| Flutter | 3.47+ (Dart 3.13) | `flutter --version` |
| Android Studio (Android SDK 36, emulator) | latest | `flutter doctor` |
| Xcode (for iOS, macOS only) | 26+ | `xcodebuild -version` |

Google Sign-In and Microsoft Sign-In need OAuth client IDs even for local testing. Create them first with [AUTH_SETUP.md](AUTH_SETUP.md) (10 minutes). Sign in with Apple is optional locally and needs an Apple Developer Program membership. Strava, Withings and Google Health are optional; see [INTEGRATIONS.md](INTEGRATIONS.md).

## 1. Database

```bash
docker compose up -d db
docker compose ps          # wait until db is "healthy"
```

This starts PostgreSQL 17 with TimescaleDB on `localhost:5432` (user, password and database are all `wholehealth`). Data lives in the `db-data` Docker volume; `docker compose down -v` wipes it.

> Already have PostgreSQL 15+ installed? Create a database and point `DATABASE_URL` at it instead. TimescaleDB is optional.

## 2. API server and worker

```bash
cd server
cp .env.example .env
```

Edit `.env`. The minimum to start is:

```dotenv
DATABASE_URL=postgres://wholehealth:wholehealth@localhost:5432/wholehealth
JWT_SECRET=<output of: openssl rand -base64 48>
TOKEN_ENCRYPTION_KEY=<output of: openssl rand -base64 32>
GOOGLE_CLIENT_IDS=<web client id>,<ios client id>
MICROSOFT_CLIENT_ID=<entra application id>
# Optional: Sign in with Apple (AUTH_SETUP.md). The bundle ID is enough for iOS sign-in.
APPLE_CLIENT_IDS=com.example.wholehealth
```

Then:

```bash
npm ci
npm run dev          # terminal 1: API on http://localhost:8080 (applies migrations on start)
npm run dev:worker   # terminal 2: background jobs (integration syncs, schedules)
```

Check it:

```bash
curl http://localhost:8080/healthz      # {"status":"ok"}
curl http://localhost:8080/readyz       # {"status":"ready"}
open http://localhost:8080/docs         # interactive OpenAPI (Swagger UI)
```

Tip: for a single process, set `RUN_WORKER_IN_API=true` and skip `dev:worker`.

### Server tests

The tests need a PostgreSQL database they are allowed to **wipe**:

```bash
createdb -h localhost -U wholehealth wholehealth_test   # or: docker compose exec db createdb -U wholehealth wholehealth_test
export TEST_DATABASE_URL=postgres://wholehealth:wholehealth@localhost:5432/wholehealth_test
npm test               # auth (incl. Sign in with Apple), ingestion, summaries, integrations, webhooks…
npm run typecheck && npm run lint
```

Without `TEST_DATABASE_URL` the tests use `postgres://postgres@localhost:5432/wholehealth_test`.

## 3. Mobile app

```bash
cd app
cp config/dev.example.json config/dev.json
flutter pub get
```

Fill in `config/dev.json`:

| Key | Value |
|---|---|
| `API_BASE_URL` | Android emulator: `http://10.0.2.2:8080`. iOS simulator: `http://localhost:8080`. Real phone: `http://<your computer's LAN IP>:8080` or a tunnel (below). |
| `GOOGLE_SERVER_CLIENT_ID` | Google **Web** client ID |
| `GOOGLE_IOS_CLIENT_ID` | Google **iOS** client ID (iOS only) |
| `MICROSOFT_CLIENT_ID` | Entra application (client) ID |
| `MICROSOFT_TENANT` | `common` (any account), `organizations`, `consumers` or a tenant ID |
| `MICROSOFT_REDIRECT_URI` | `com.example.wholehealth://oauthredirect` (must match the Entra registration) |
| `APPLE_SERVICES_ID` | Android only: your Apple **Services ID** (e.g. `com.example.wholehealth.signin`). Leave empty to hide the Apple button on Android. iOS doesn't use it. |
| `APPLE_REDIRECT_URI` | Usually empty, which means `${API_BASE_URL}/v1/auth/apple/callback`. Must equal the Services ID's return URL. |

For iOS, also put your reversed iOS client ID into `ios/Flutter/AppConfig.xcconfig` (`GOOGLE_REVERSED_CLIENT_ID`).

**Sign in with Apple locally:**

* **iOS**: needs the **Sign in with Apple** capability (Xcode → Runner → Signing & Capabilities, with your team selected) and a real iPhone or a simulator signed in to an Apple Account (Settings app → *Sign in to your iPhone*). The token goes straight from the app to your server, so `http://localhost:8080` works in the simulator. Set `APPLE_CLIENT_IDS` to your bundle ID on the server.
* **Android**: Apple posts the result to the Services ID's return URL, which must be public HTTPS on a domain name. Use a tunnel (section 4), register its host name and `https://<tunnel-host>/v1/auth/apple/callback` on the Services ID, and set `APPLE_SERVICES_ID` on both the server and the app. Quick tunnels get a new host name on every start, so a named tunnel or a reserved ngrok domain saves re-registering.
* The server needs outbound access to `appleid.apple.com` to fetch Apple's signing keys. `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY` are optional locally; without them sign-in still works, but the server skips the code exchange (it logs a warning at start-up), so it stores no Apple token to revoke later.

Run:

```bash
flutter run --dart-define-from-file=config/dev.json
```

Plain-HTTP note: release builds only talk HTTPS. Android **debug** builds allow `http://` (see `android/app/src/debug/AndroidManifest.xml`). On iOS, `NSAllowsLocalNetworking` in `Info.plist` allows `http://localhost` in the simulator; for a real iPhone use an HTTPS tunnel (section 4).

### App checks

```bash
flutter analyze
flutter test           # unit + widget tests
```

### Health data on emulators

* **Android emulator**: install **Health Connect** from the Play Store (emulator image with Google Play, API 34+ has it built in). Add test data with the *Health Connect Toolbox* app, or by recording steps with Google Fit.
* **iOS simulator**: open the Health app in the simulator and add data manually (Browse → a category → Add Data). Background sync does not run on simulators.
* Bluetooth scales need a **real device**.

## 4. Testing provider OAuth and webhooks locally

Strava, Withings and Google redirect to `PUBLIC_BASE_URL`, Apple posts the Android sign-in result and its notifications there, and the webhooks must reach your machine, so you need a public HTTPS URL. Use a tunnel:

```bash
cloudflared tunnel --url http://localhost:8080      # or: ngrok http 8080
```

Then set, in `server/.env`:

```dotenv
PUBLIC_BASE_URL=https://<your-tunnel>.trycloudflare.com
```

and use the same URL as `API_BASE_URL` in the app and as the callback domain in each provider's developer console ([INTEGRATIONS.md](INTEGRATIONS.md)).

## 5. Useful commands

```bash
make help                 # all shortcuts
make check                # every server + app check
docker compose --profile full up --build   # API + worker + DB all in containers (needs server/.env)
psql postgres://wholehealth:wholehealth@localhost:5432/wholehealth
```

Inspect data:

```sql
SELECT source_platform, source_app, type, count(*) FROM health_samples GROUP BY 1,2,3 ORDER BY 4 DESC;
SELECT name, state, count(*) FROM pgboss.job GROUP BY 1,2;   -- background jobs
```

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Invalid server configuration: TOKEN_ENCRYPTION_KEY must be 32 bytes` | Generate with `openssl rand -base64 32` (not 48). |
| Sign-in fails with `Invalid ID token: unexpected "aud" claim value` | The client ID used by the app is missing from `GOOGLE_CLIENT_IDS` / `MICROSOFT_CLIENT_ID`. For Apple (audience mismatch): on iOS the app's bundle ID must be in `APPLE_CLIENT_IDS`; on Android the app's `APPLE_SERVICES_ID` must equal the server's. |
| Apple sign-in returns `503 provider_not_configured` | Both `APPLE_CLIENT_IDS` and `APPLE_SERVICES_ID` are empty on the server. |
| Apple sign-in returns `401 Apple ID token nonce does not match` (or `400 nonce is required for Sign in with Apple`) | The request's `nonce` must be the **raw** value whose lowercase hex SHA-256 the app gave Apple in the same attempt. A client that gives Apple the raw nonce instead of its hash, sends a nonce from another attempt, or is an old build that sends no nonce fails this check. |
| Server log: `Apple authorization code exchange failed` or `Apple token revocation failed`, with `invalid_client` | The client secret was rejected: wrong `APPLE_TEAM_ID` or `APPLE_KEY_ID`, a key without Sign in with Apple or tied to another primary App ID, or a mangled `APPLE_PRIVATE_KEY` (check the `\n` line breaks). Sign-in still succeeds, but the Apple token can't be revoked later. |
| Server log: `Apple authorization code exchange failed` with `invalid_grant` | The code was already used or expired (codes are single-use and short-lived), or, for Android, the Services ID's return URL ≠ `${PUBLIC_BASE_URL}/v1/auth/apple/callback`. |
| Google Sign-In on Android returns no ID token | `GOOGLE_SERVER_CLIENT_ID` must be the **Web** client ID, and an **Android** client with your debug SHA-1 must exist in the same Google Cloud project. |
| App can't reach the server from the Android emulator | Use `http://10.0.2.2:8080`, not `localhost`. |
| `appRedirectUri is not in the server allow-list` | Add the app's callback (`wholehealth://integrations/callback`) to `APP_REDIRECT_URIS`. |
| Health Connect shows no data | Open Health Connect → App permissions → Whole Health and enable the data types, and check the source app (Samsung Health, Fit…) is allowed to *write*. |
