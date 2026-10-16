# Deployment

This guide deploys the API, worker and database to production. Size the machines first with [SERVER_REQUIREMENTS.md](SERVER_REQUIREMENTS.md).

There are two supported shapes:

* **Single host with Docker Compose** ([`deploy/docker-compose.prod.yml`](../deploy/docker-compose.prod.yml)): Caddy (automatic HTTPS) + 2 API replicas + worker + TimescaleDB + nightly backups. Good up to the *Small* tier if the VM is large enough.
* **Managed / container platform**: run the same Docker image on Kubernetes, ECS, Cloud Run or Container Apps against a managed PostgreSQL ([§6](#6-kubernetes--managed-platforms)).

## 1. Prepare

1. A Linux VM (Ubuntu 24.04 LTS recommended) with Docker Engine 24+ and the Compose plugin.
2. A DNS **A/AAAA record** for your API host, e.g. `api.example.com`, pointing to the VM.
3. Firewall: allow inbound **80/tcp, 443/tcp, 443/udp**; deny everything else (SSH from your admin IPs only).
4. Clone the repository on the server.

## 2. Configure secrets

```bash
cd deploy
cp ../server/.env.example .env
chmod 600 .env
```

Edit `deploy/.env`. In production you must set:

```dotenv
NODE_ENV=production
JWT_SECRET=<openssl rand -base64 48>
TOKEN_ENCRYPTION_KEY=<openssl rand -base64 32>
GOOGLE_CLIENT_IDS=<web client id>,<ios client id>
MICROSOFT_CLIENT_ID=<entra app id>
# Sign in with Apple (docs/AUTH_SETUP.md): bundle ID, optional Services ID, and the key
APPLE_CLIENT_IDS=com.example.wholehealth
APPLE_SERVICES_ID=com.example.wholehealth.signin
APPLE_TEAM_ID=<team id>
APPLE_KEY_ID=<key id>
APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----"
APP_REDIRECT_URIS=wholehealth://integrations/callback
ENABLE_API_DOCS=false          # optional: hide Swagger UI in production
# Strava / Withings / Google Health credentials as needed (docs/INTEGRATIONS.md)
```

`PUBLIC_BASE_URL`, `DATABASE_URL`, `TRUST_PROXY` and `ENABLE_TIMESCALE` are set by the compose file from the variables below. Export them, or put them in a second env file you pass with `--env-file`:

```bash
export DOMAIN=api.example.com
export ACME_EMAIL=ops@example.com
export POSTGRES_PASSWORD=$(openssl rand -hex 24)   # store this in your password manager
export BACKUP_DIR=/var/backups/wholehealth          # optional, default ./backups
```

> **Keep `TOKEN_ENCRYPTION_KEY` safe.** If it is lost, stored Strava/Withings/Google tokens can't be decrypted and every user must reconnect those integrations. Stored Apple refresh tokens can't be revoked either until each user signs in with Apple again. If it leaks, rotate it: deploy a new key, then users reconnect. Health data itself is unaffected.

## 3. Start

```bash
docker compose -f docker-compose.prod.yml up -d --build
docker compose -f docker-compose.prod.yml ps
docker compose -f docker-compose.prod.yml logs -f api worker
```

Start-up order: `db` becomes healthy → `migrate` runs schema migrations (and creates the TimescaleDB hypertable and compression policy) and exits → `api` ×2 and `worker` start → `caddy` gets a Let's Encrypt certificate.

Verify:

```bash
curl https://api.example.com/healthz    # {"status":"ok"}
curl https://api.example.com/readyz     # {"status":"ready"}  (checks the database)
```

Then configure the providers' callback URLs and the Strava webhook ([INTEGRATIONS.md](INTEGRATIONS.md)), the Sign in with Apple notification endpoint and Services ID return URL ([AUTH_SETUP.md](AUTH_SETUP.md#apple-sign-in-with-apple)), and build the mobile app with `API_BASE_URL=https://api.example.com` ([MOBILE_APP.md](MOBILE_APP.md)).

## 4. Upgrades

```bash
git pull
docker compose -f docker-compose.prod.yml up -d --build
```

`migrate` runs again before the new API and worker containers start. Migrations are forward-only and must stay backward compatible with the previous release (add columns, don't rename them in place), so old and new API replicas can overlap briefly during a rollout.

## 5. Backups

### What the bundled `backup` service does

Every 24 hours it runs `pg_dump --format=custom` into `$BACKUP_DIR` and deletes dumps older than `BACKUP_RETENTION_DAYS` (default 14). **Copy that directory off the host**, for example nightly with `rclone` or `restic` to S3, GCS or Azure Blob with object lock.

Restore test (do this before go-live and quarterly):

```bash
docker compose -f docker-compose.prod.yml exec db createdb -U wholehealth restore_test
docker compose -f docker-compose.prod.yml exec -T db pg_restore -U wholehealth -d restore_test --no-owner < backups/wholehealth-<stamp>.dump
docker compose -f docker-compose.prod.yml exec db psql -U wholehealth -d restore_test -c "select count(*) from health_samples"
```

> TimescaleDB restores need `SELECT timescaledb_pre_restore();` before and `SELECT timescaledb_post_restore();` after `pg_restore` into an existing database. See the TimescaleDB backup docs.

### Point-in-time recovery (recommended from the *Small* tier)

Logical dumps give a 24-hour RPO. For minutes, either use a **managed PostgreSQL with PITR** (RDS, Cloud SQL, Azure Flexible Server, Timescale Cloud), or run **pgBackRest** or **WAL-G** with continuous WAL archiving to object storage.

## 6. Kubernetes / managed platforms

Build and push the image (CI already builds it):

```bash
docker build -t registry.example.com/whole-health-server:1.0.0 server
docker push registry.example.com/whole-health-server:1.0.0
```

Run three workloads from the same image:

| Workload | Command | Replicas | Probes |
|---|---|---|---|
| `migrate` (Job / pre-deploy hook) | `node dist/migrate.js` | 1, run-to-completion before each rollout | – |
| `api` (Deployment + Service + Ingress) | default (`node dist/index.js`) | 2+ (HPA on CPU 60%) | liveness `GET /healthz`, readiness `GET /readyz`, port 8080 |
| `worker` (Deployment) | `node dist/worker.js` | 1+ | – (process exits on fatal errors) |

Environment: everything from `.env.example`, with `PUBLIC_BASE_URL=https://<your host>`, `TRUST_PROXY=true`, `NODE_ENV=production`, and `DATABASE_URL` pointing at the managed database (`DATABASE_SSL=true`). Mount secrets from your secret manager. Resource requests: API `250m` CPU / `256Mi`; limits `1` CPU / `512Mi`. The worker is the same.

Ingress must allow request bodies of **12 MB** (sample batches) and forward `X-Forwarded-For` / `X-Forwarded-Proto`.

When more than about 20 pods connect to the database, add **PgBouncer** (transaction pooling) and lower `DATABASE_POOL_MAX`.

## 7. Monitoring and operations

| Signal | Where | Alert when |
|---|---|---|
| Liveness / readiness | `GET /healthz`, `GET /readyz` | non-200 for 2 min |
| Request logs | stdout JSON (pino), with `authorization`, `idToken` and `refreshToken` redacted | 5xx rate > 1% |
| Background jobs | `pgboss.job` table: `SELECT name, state, count(*) FROM pgboss.job GROUP BY 1,2;` | `failed` jobs growing |
| Integration health | `SELECT provider, status, count(*) FROM integration_connections GROUP BY 1,2;` | many `error` / `reauth_required` |
| Database | disk usage, connections, replication lag | disk > 70%, connections > 80% of max |
| Certificates | Caddy logs | renewal failures |

Ship logs to your platform (CloudWatch, Cloud Logging, Loki, Datadog…). Never log request bodies: they contain health data.

Routine tasks are scheduled automatically by the worker:

* `integration-sync-all`: queues a sync for every connected integration (`SYNC_CRON`, default `17 */3 * * *`);
* `maintenance`: removes expired OAuth states and stale refresh tokens (daily 03:23 UTC).

## 8. Scaling notes

* API and worker are stateless; add replicas freely. Sync jobs are de-duplicated per connection (pg-boss `stately` queue with a singleton key per connection), so extra workers never sync the same account twice at the same time.
* Daily summary queries use the `(user_id, type, start_time DESC)` index and scan at most one year per request.
* For very large installations, move old raw samples to cheaper storage (Timescale tiered storage) or add continuous aggregates for daily values.
