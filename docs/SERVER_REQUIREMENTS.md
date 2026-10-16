# Server requirements

This page covers the infrastructure behind the **main data store**: the API server, the background worker and the PostgreSQL database that hold every user's health records.

## 1. Components

| Component | Software | Stateful? | Notes |
|---|---|---|---|
| Reverse proxy / TLS | Caddy 2 (bundled) or any load balancer | No | Terminates HTTPS. A public TLS endpoint is **mandatory**: OAuth callbacks and webhooks from Strava, Withings, Google and Apple only reach HTTPS URLs. |
| API server | Node.js 22 LTS (Docker image `server/Dockerfile`) | No | Stateless, so scale it horizontally. Serves the mobile app, OAuth callbacks and webhooks. |
| Worker | Same image, `node dist/worker.js` | No | Integration syncs, Strava webhook processing, cron schedules. Run 1+ replicas. |
| Database | **PostgreSQL 15–17** (17 recommended). **TimescaleDB 2.13+** extension recommended | **Yes** | Single source of truth. The job queue (pg-boss) also lives here, so **no Redis is needed**. |
| Backups | `pg_dump` (bundled) and/or pgBackRest / WAL-G / managed PITR | Yes | See [DEPLOYMENT.md](DEPLOYMENT.md#5-backups). |

Supported operating systems: any 64-bit Linux that runs Docker 24+ (Ubuntu 24.04 LTS, Debian 12, RHEL 9, Amazon Linux 2023). The API also runs without Docker on any OS with Node.js 22.12+.

## 2. Sizing tiers

The database dominates the cost. API and worker processes are light, at about 150–300 MB of RAM each.

| Tier | Users (active daily) | Topology | API / worker | Database | Disk (DB) |
|---|---|---|---|---|---|
| **Pilot** | up to 100 | One VM runs everything ([`deploy/docker-compose.prod.yml`](../deploy/docker-compose.prod.yml)) | in the same VM | in the same VM | **50 GB** SSD |
| | | **VM: 2 vCPU, 4 GB RAM** | | | |
| **Small** | up to 5,000 | 2 app VMs or containers + managed Postgres | 2 × (2 vCPU, 2 GB) API, 1 × (2 vCPU, 2 GB) worker | **4 vCPU, 16 GB RAM**, TimescaleDB, PITR backups | **500 GB – 1 TB** SSD (gp3 / pd-ssd / Premium SSD v2), ≥ 3,000 IOPS |
| **Large** | up to 50,000 | Kubernetes or ECS/Cloud Run + HA Postgres | 3–10 API pods (autoscale on CPU 60%), 2–6 workers | **16 vCPU, 64 GB RAM** primary + 1 read replica, HA standby | **4–8 TB** SSD, ≥ 10,000 IOPS |
| **Very large** | 50,000+ | as above | autoscaled | TimescaleDB multi-node / Citus, or shard by `user_id` | plan per measurement below |

Rules of thumb:

* **RAM**: give Postgres enough for the working set: indexes of the last ~30 days of samples plus `shared_buffers` = 25% of RAM.
* **CPU**: ingestion is write-heavy in bursts. Users open the app in the morning, which triggers a sync, and the worker runs every 3 hours (`SYNC_CRON`).
* **Connections**: each API or worker process opens up to `DATABASE_POOL_MAX` (default 10) connections, plus about 3 for pg-boss. Above 20 processes, put **PgBouncer** in transaction mode in front of Postgres.

## 3. Storage estimate

The `health_samples` table holds one row per reading. Measured on PostgreSQL 16 with 200,000 realistic Apple Watch rows: **256 bytes of table plus 280 bytes of indexes, about 540 bytes per sample** uncompressed.

Typical samples per user per day:

| Source | Samples/day |
|---|---|
| Apple Watch / Galaxy Watch (heart rate, energy, steps, distance) | 2,000 – 5,000 |
| Phone only (steps, distance, energy) | 300 – 800 |
| Sleep stages, workouts, weight, BP, etc. | 20 – 100 |
| Cloud integrations (Strava, Withings, Google Health) | 10 – 200 |

| Profile | Samples/day | Raw per year | With TimescaleDB compression (est. ~90%) |
|---|---|---|---|
| Phone-only user | ~800 | ~160 MB | ~16 MB |
| Watch wearer (typical) | ~3,000 | ~590 MB | ~60 MB |
| Heavy (multiple wearables) | ~6,000 | ~1.2 GB | ~120 MB |

Example: 5,000 users, half of them wearing a watch, keeping 2 years of history needs about **3.7 TB raw** or about **0.4 TB with compression**. Add 30% for WAL, bloat and headroom. The compression ratio is TimescaleDB's typical figure for this kind of data, not a measurement on this schema; check it on your own data after the first month (`SELECT * FROM hypertable_compression_stats('health_samples');`).

Compression is why **`ENABLE_TIMESCALE=true` is recommended beyond the pilot tier**. Migrations then turn `health_samples` into a hypertable (30-day chunks) and compress chunks older than 60 days, segmented by `(user_id, type)`. Plain PostgreSQL works as well; it just uses more disk.

Other tables (`workouts`, `users`, `integration_connections`, `audit_events`, pg-boss) are negligible, at under 5% of the total.

## 4. Network

**Inbound** (public):

| Port | Purpose |
|---|---|
| 443/tcp (+ 443/udp for HTTP/3) | API, OAuth callbacks (`/v1/integrations/*/callback`, `/v1/auth/apple/callback`), webhooks (`/webhooks/strava`, `/webhooks/withings`, `/webhooks/apple`) |
| 80/tcp | Let's Encrypt HTTP-01 challenge, then redirects to HTTPS |

The database port (5432) must **not** be exposed publicly. Allow it only from API and worker hosts (security group / private network).

**Outbound** (HTTPS 443) from API and worker:

| Host | Used for |
|---|---|
| `www.googleapis.com` | Google ID token signing keys (JWKS) |
| `login.microsoftonline.com` | Microsoft ID token signing keys (JWKS) |
| `appleid.apple.com` | Sign in with Apple: ID token and notification signing keys (JWKS), authorization-code exchange, token revocation |
| `www.strava.com` | Strava OAuth + API |
| `account.withings.com`, `wbsapi.withings.net` | Withings OAuth + API |
| `accounts.google.com`, `oauth2.googleapis.com`, `health.googleapis.com` | Google Health API (Fitbit / Pixel) |
| `acme-v02.api.letsencrypt.org` | TLS certificates (Caddy) |

**DNS**: one public hostname, e.g. `api.example.com`, must point at the server. The same URL goes into `PUBLIC_BASE_URL`, the mobile app's `API_BASE_URL`, and every provider's callback configuration.

## 5. Software versions

| Software | Minimum | Tested with |
|---|---|---|
| Node.js | 22.12 | 22.22 |
| PostgreSQL | 15 (needs `gen_random_uuid()`, `GENERATED … AS IDENTITY`) | 16.15 (tests), 17 (Docker images) |
| TimescaleDB | 2.13 (`by_range` hypertables) | `timescale/timescaledb:latest-pg17` |
| Docker / Compose | 24 / v2 | Compose v5 |
| Caddy | 2.7 | 2.10 |

## 6. Managed-service equivalents

| | AWS | Google Cloud | Azure |
|---|---|---|---|
| API + worker | ECS Fargate or App Runner | Cloud Run (worker: `--no-cpu-throttling`, min instances 1) | Container Apps |
| Database | RDS for PostgreSQL 17 (or Timescale Cloud) | Cloud SQL for PostgreSQL 17 (or Timescale Cloud) | Azure Database for PostgreSQL Flexible Server (TimescaleDB extension available) |
| TLS / LB | ALB + ACM | HTTPS Load Balancer | Front Door / App Gateway |
| Secrets | Secrets Manager | Secret Manager | Key Vault |

> RDS and Cloud SQL do **not** offer the TimescaleDB extension. Either keep `ENABLE_TIMESCALE=false` and budget the raw storage above, or use Timescale Cloud or Azure Flexible Server.

## 7. Availability and recovery targets

| Tier | Suggested RPO | Suggested RTO | How |
|---|---|---|---|
| Pilot | 24 h | 4 h | nightly `pg_dump` (bundled `backup` service) copied off-host |
| Small | 5 min | 1 h | managed Postgres with point-in-time recovery, 14–35 day retention |
| Large | ≤ 1 min | 15 min | synchronous HA standby + PITR + cross-region backup copy |

Losing the database loses data that cannot always be recovered: Apple Health and Health Connect can be re-synced from users' phones, but only for the history still on those phones.

## 8. Compliance-driven requirements

Health data is sensitive personal data in almost every jurisdiction. Before going live:

* **HIPAA (US)**: if you are a covered entity or business associate, host only on services covered by a **BAA**. AWS, Google Cloud and Azure all sign BAAs for the services listed above. Enable **encryption at rest** for database volumes and backups, and keep the `audit_events` table.
* **GDPR / UK GDPR (EU/UK)**: health data is a *special category* (Art. 9). You need explicit consent, a DPIA and a DPA with your host. Pick an EU/UK region for data residency. Export (`GET /v1/me/export`) and erasure (`DELETE /v1/me`) are built in.
* **Encryption**: TLS 1.2+ everywhere. Third-party OAuth tokens are additionally encrypted in the database with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`). Keep that key in a secret manager, never in the database or the repo.
* **App-store rules**: Apple HealthKit and Google Health Connect data must not be used for advertising or sold, and both stores require a privacy policy. See [SECURITY.md](SECURITY.md).

## 9. Checklist

- [ ] Public DNS name and TLS certificate (automatic with Caddy)
- [ ] PostgreSQL 17 (+ TimescaleDB) with encrypted storage sized from §3
- [ ] Automated backups tested by a restore (§7)
- [ ] Secrets generated: `JWT_SECRET` (48+ random bytes), `TOKEN_ENCRYPTION_KEY` (exactly 32 bytes, base64)
- [ ] Outbound firewall allows the hosts in §4
- [ ] Monitoring on `/healthz` and `/readyz`, disk usage alerts at 70%
- [ ] Compliance paperwork (BAA / DPA / DPIA) as applicable
