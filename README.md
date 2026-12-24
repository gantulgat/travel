# Whole Health

A Flutter app (iOS + Android) and a self-hosted API server that bring **all of a person's health data into one place**: activity, workouts, heart, sleep, body composition, vitals and nutrition, from every phone, watch, scale and fitness service they use.

* **Sign in with Google, Microsoft or Apple** (OpenID Connect; Entra ID work, school and personal accounts; Sign in with Apple natively on iPhone and through Apple's web flow on Android).
* **Reads data on the phone** from **Apple Health** (iPhone) and **Health Connect** (Android). Samsung Health, Google Fit, Fitbit, Garmin, Oura, Withings, Renpho and most other apps already write into these stores.
* **Connects cloud accounts on the server**: **Strava**, **Withings** (smart scales, BP monitors, sleep mats), and **Fitbit / Pixel Watch via the Google Health API**. They keep syncing even when the phone is off.
* **Bluetooth smart scales** that use the standard Weight Scale and Body Composition profiles can be read directly from the app.
* **Your server stores everything** in PostgreSQL (TimescaleDB optional). Duplicates from different sources are removed, data can be exported (GDPR portability), and an account can be fully deleted.

```mermaid
flowchart LR
  subgraph Phone["📱 Flutter app"]
    HK[Apple Health / HealthKit]
    HC[Health Connect<br/>Samsung Health · Google Fit · Fitbit app…]
    BLE[Bluetooth scale]
    UI[Dashboard · Trends · Workouts]
  end
  subgraph Server["☁️ Whole Health API (Node.js)"]
    API[REST API + OpenAPI]
    W[Background worker]
    DB[(PostgreSQL / TimescaleDB)]
  end
  IdP[Google / Microsoft / Apple sign-in]
  Strava[Strava API]
  Withings[Withings API]
  GH[Google Health API<br/>Fitbit · Pixel Watch]

  Phone -- ID token --> IdP
  Phone -- HTTPS + JWT --> API
  HK & HC & BLE --> Phone
  API --> DB
  W --> DB
  W -- OAuth 2.0 --> Strava & Withings & GH
  Strava & Withings -- webhooks --> API
  IdP -. Apple account notifications .-> API
```

## Repository layout

| Path | What it is |
|---|---|
| [`app/`](app) | Flutter app (Dart, Riverpod, go_router). Android + iOS. |
| [`server/`](server) | API server and background worker (TypeScript, Fastify 5, Kysely, pg-boss). |
| [`deploy/`](deploy) | Production Docker Compose stack: Caddy (automatic HTTPS), API ×2, worker, TimescaleDB, nightly backups. |
| [`docker-compose.yml`](docker-compose.yml) | Local development database (and an optional full stack). |
| [`docs/`](docs) | All documentation (see below). |
| [`.github/workflows/ci.yml`](.github/workflows/ci.yml) | CI: server lint/typecheck/tests against Postgres, Flutter analyze/tests, Android build. |

## Documentation

| Guide | Read it when you want to… |
|---|---|
| [Server requirements](docs/SERVER_REQUIREMENTS.md) | size and buy the infrastructure for the main data store (CPU, RAM, storage per user, network, compliance). |
| [Local development](docs/LOCAL_DEVELOPMENT.md) | run the server and app on your machine in ~15 minutes. |
| [Sign-in setup (Google, Microsoft & Apple)](docs/AUTH_SETUP.md) | create the OAuth clients, app registrations and Apple identifiers and key that sign-in needs. |
| [Integrations](docs/INTEGRATIONS.md) | enable Apple Health, Health Connect, Samsung Health, Google Fit, Strava, Withings, Fitbit/Google Health and Bluetooth scales. |
| [Mobile app](docs/MOBILE_APP.md) | configure, build, sign and publish the iOS and Android apps. |
| [Deployment](docs/DEPLOYMENT.md) | run in production: Docker Compose, TLS, migrations, backups, monitoring, scaling. |
| [Architecture](docs/ARCHITECTURE.md) | understand the data model, sync and de-duplication design. |
| [API reference](docs/API.md) | call the REST API (live OpenAPI UI at `/docs`). |
| [Security & privacy](docs/SECURITY.md) | review the threat model and HIPAA/GDPR/app-store obligations. |

## Quick start (local)

Prerequisites: Docker, Node.js 22+, Flutter 3.47+, and an Android emulator or iOS simulator. For full details see [LOCAL_DEVELOPMENT.md](docs/LOCAL_DEVELOPMENT.md).

```bash
# 1. Database
docker compose up -d db

# 2. API server
cd server
cp .env.example .env
#   set DATABASE_URL=postgres://wholehealth:wholehealth@localhost:5432/wholehealth
#   set JWT_SECRET=$(openssl rand -base64 48) and TOKEN_ENCRYPTION_KEY=$(openssl rand -base64 32)
#   set GOOGLE_CLIENT_IDS / MICROSOFT_CLIENT_ID / APPLE_CLIENT_IDS (docs/AUTH_SETUP.md)
npm ci
npm run dev            # http://localhost:8080 , Swagger UI at http://localhost:8080/docs
npm run dev:worker     # second terminal: integration syncs + schedules

# 3. Mobile app
cd ../app
cp config/dev.example.json config/dev.json   # fill in client IDs
flutter pub get
flutter run --dart-define-from-file=config/dev.json
```

## What is verified, and what is not

* **Server**: the automated test suite runs against a real PostgreSQL database. It covers SSO token verification (Google, Microsoft and Apple, including the Apple nonce), refresh-token rotation and reuse detection, ingestion and de-duplication, daily summaries across time zones, OAuth connect flows, token refresh, webhooks and data mapping for Strava, Withings and the Google Health API (provider HTTP is mocked), Sign in with Apple's code exchange, token revocation, server-to-server notifications and Android callback (Apple's endpoints are faked and its keys generated locally), and account export and deletion. Typecheck, lint and format checks are clean, and the server process plus pg-boss scheduler were smoke-tested.
* **App**: `flutter analyze` is clean, and the unit and widget test suite passes. It covers health-data mapping, the Bluetooth scale protocol parser, the API client's token refresh, the sync service, the Apple nonce and sign-in request, and a sign-in → dashboard flow.
* **Not run here**: native Android and iOS builds, real device sync, and live calls to Strava, Withings, Google and Apple (including a real Sign in with Apple). These need the Android SDK or Xcode and real developer credentials. The CI workflow includes an Android build job. Follow [MOBILE_APP.md](docs/MOBILE_APP.md) for the first device run.

## Important platform notes (December 2026)

* **The Fitbit Web API was turned off on 2 Nov 2026.** Fitbit and Pixel Watch cloud data come through the **Google Health API** instead. Google's documentation says it is not currently onboarding new projects to that API, so check that you can get access before relying on it ([details](docs/INTEGRATIONS.md#fitbit--pixel-watch-google-health-api)). It also uses *restricted* OAuth scopes, so you need Google's verification before going public. On Android, Health Connect sync from the Google Health app (the Fitbit app's new name since May 2026) needs no server setup.
* **The Google Fit APIs are being retired** and have been closed to new developers since May 2024. This project doesn't use them: Google Fit data reaches the app through **Health Connect** on Android. During 2027 Google plans to move Google Fit users to the Google Health app.
* **Samsung Health** shares data through **Health Connect**, which is Samsung's supported path for third-party apps. The app detects Samsung Health data and walks the user through enabling the sync.
* **Apple Health has no server API.** Data can only be read on the iPhone, so the app uploads it, both in the foreground and with periodic background sync.
