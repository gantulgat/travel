# Whole Health: API server

Node.js 22 + Fastify 5 + PostgreSQL (TimescaleDB optional). It provides:

- Google / Microsoft / Apple SSO (OIDC ID-token verification), JWT access tokens and rotating refresh tokens
- Health data storage with de-duplication and daily summaries in the user's time zone
- Strava, Withings and Google Health API (Fitbit / Pixel) integrations, with webhooks and a background worker (pg-boss)
- GDPR export and account deletion, plus an audit log

```bash
cp .env.example .env     # fill in secrets (see comments)
npm ci
npm run dev              # API on :8080 (migrates on start), Swagger UI at /docs
npm run dev:worker       # background jobs
npm test                 # needs PostgreSQL; see docs/LOCAL_DEVELOPMENT.md
```

Production: `docker build -t whole-health-server .` runs the API by default, `node dist/worker.js` runs the worker, and `node dist/migrate.js` applies migrations.

Docs: [Server requirements](../docs/SERVER_REQUIREMENTS.md) · [Deployment](../docs/DEPLOYMENT.md) · [Architecture](../docs/ARCHITECTURE.md) · [API](../docs/API.md) · [Security](../docs/SECURITY.md)
