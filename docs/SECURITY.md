# Security and privacy

Health data is among the most sensitive personal data there is. This page lists what the system already does, what you must do when deploying it, and the legal and app-store obligations to plan for.

## Built-in protections

### Identity and sessions

* **No passwords.** Users sign in with Google or Microsoft (OIDC). The server verifies the ID token's signature against the provider's JWKS, plus issuer, **audience** (only your client IDs), expiry (60 s clock tolerance) and, for Microsoft, that the issuer matches the token's tenant and that the tenant is allowed (`MICROSOFT_ALLOWED_TENANTS`).
* **No silent account merging.** Identities are keyed by provider + subject. An attacker who controls a Microsoft tenant can't take over a Google account by asserting the same email. Linking requires being signed in to both.
* **Short-lived access tokens** (HS256 JWT, 15 min, `aud=whole-health-api`, `iss=PUBLIC_BASE_URL`).
* **Rotating refresh tokens** (60 days). Only their SHA-256 hashes are stored. Reusing a rotated token outside a 30-second race window **revokes the whole session family**. Sign-out revokes the family.
* Rate limits: 300 req/min per IP, 30 req/min on auth endpoints.

### Data in transit and at rest

* TLS everywhere (Caddy, automatic certificates, HSTS). Release mobile builds only allow HTTPS.
* **Third-party OAuth tokens** (Strava, Withings, Google) are encrypted with **AES-256-GCM** (random IV, authenticated) using `TOKEN_ENCRYPTION_KEY`, which never touches the database.
* On the phone, API tokens are kept in the iOS Keychain / Android encrypted storage. Health data is never cached on the phone outside the OS health store.
* Database volumes and backups must be encrypted by your platform (see below).

### Authorization

* Every data query is scoped by the authenticated `user_id`; there is no endpoint that takes a user ID from the client. A test checks that one user cannot read another user's samples.
* OAuth `state` values are random, single-use, bound to the user, and expire after 10 minutes. PKCE is used where the provider supports it (Google).
* After an integration connects, the server only redirects to allow-listed app URIs (`APP_REDIRECT_URIS`), which prevents open redirects.
* Webhooks (Strava, Withings) are unsigned by their providers, so their payloads are never trusted as data. They only trigger a re-fetch from the provider using the user's stored token. They are rate-limited separately.

### Input handling

* Every request body and query is validated with zod schemas. Samples are checked against a metric catalogue with plausible ranges, and unknown types and units are rejected. Batches are capped at 5,000 samples and 10 MB.
* SQL goes through Kysely's parameterized builders or tagged `sql` templates; no string concatenation.

### Privacy by design

* **Data minimization**: only health metrics in the catalogue are stored; the app requests read access per type.
* **Portability**: `GET /v1/me/export` streams everything as NDJSON (*Settings → Export my data*).
* **Erasure**: `DELETE /v1/me` disconnects and revokes integrations, revokes sessions, and deletes all rows through foreign-key cascades. The audit trail keeps an anonymized `account.deleted` event with `user_id` set to NULL.
* **Audit log** (`audit_events`): sign-ups, sign-ins, identity links, exports, integration connect/disconnect, account deletion, with IP and user agent.
* Logs redact `authorization`, `idToken` and `refreshToken`, and never include request bodies.

## Your responsibilities when deploying

- [ ] Generate `JWT_SECRET` and `TOKEN_ENCRYPTION_KEY` with a CSPRNG and keep them in a secret manager; restrict who can read them.
- [ ] Enable **encryption at rest** for the database volume, snapshots and backup storage (cloud KMS).
- [ ] Never expose PostgreSQL publicly; use separate DB credentials per environment.
- [ ] Keep `ENABLE_API_DOCS=false` in production if you don't want the API surface published.
- [ ] Patch regularly: rebuild images monthly (`npm audit`, `flutter pub outdated`, base image updates).
- [ ] Monitor the audit log for unusual export or deletion volume.
- [ ] Write an incident response plan. Health-data breaches have short legal notification deadlines (GDPR: 72 hours; HIPAA: 60 days).
- [ ] Penetration-test before launch if you handle data at scale.

## Regulations

| Regime | Applies when | Key obligations |
|---|---|---|
| **HIPAA** (US) | You are a covered entity (provider, plan) or its business associate | BAA with every vendor handling PHI (cloud host, logging, email), encryption, access controls, audit logs, risk analysis. Consumer wellness apps outside a covered relationship are usually not HIPAA-covered, but the **FTC Health Breach Notification Rule** may apply. |
| **GDPR / UK GDPR** | Users in the EU/UK | Health data is Art. 9 special category data: **explicit consent**, DPIA, DPA with processors, data residency choice, data subject rights (export and erasure built in), records of processing. |
| **State laws** (e.g. Washington *My Health My Data*, CCPA/CPRA) | US users in those states | Separate consumer-health-data consent and privacy policy, no sale without consent, deletion rights. |
| **Medical device regulation** (FDA, EU MDR) | If you add diagnosis or treatment features | The current feature set is general wellness. Adding clinical claims can make the app a regulated medical device. |

## App-store and platform rules

* **Apple HealthKit**: data may not be used for advertising, sold, or disclosed to third parties without consent; no HealthKit data in iCloud; privacy policy required; usage strings must explain each purpose (already in `Info.plist`). Guideline 4.8 may require offering Sign in with Apple alongside Google/Microsoft for consumer apps.
* **Google Health Connect / Play**: complete the Health apps declaration and Health Connect permissions form; request only the data types you use; the privacy policy must cover health data; follow the Health Connect *limited use* requirements (no advertising or sale).
* **Google Health API**: restricted scopes require OAuth verification and an annual CASA security assessment; comply with Google API Services User Data Policy (Limited Use).
* **Strava API Agreement**: show athletes only their own data; no AI/ML training on Strava data; respect rate limits; attribute data to Strava.
* **Withings**: follow the Withings API terms; notification callbacks must be HTTPS.

## Reporting vulnerabilities

Add a `SECURITY.md` contact (email or bug bounty) at the root of your fork before publishing the app.
