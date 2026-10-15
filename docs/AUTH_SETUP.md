# Sign-in setup: Google and Microsoft SSO

Users sign in with **Google** or **Microsoft** (work, school or personal accounts). Passwords are never stored.

```mermaid
sequenceDiagram
  participant App as Flutter app
  participant IdP as Google / Microsoft
  participant API as Whole Health API
  App->>IdP: Sign in (Google Sign-In SDK / AppAuth + PKCE)
  IdP-->>App: OpenID Connect ID token (signed JWT)
  App->>API: POST /v1/auth/sign-in {provider, idToken}
  API->>IdP: fetch signing keys (JWKS, cached)
  API->>API: verify signature, issuer, audience, expiry
  API-->>App: access token (15 min) + refresh token (60 days, rotating)
  App->>API: API calls with Authorization: Bearer <access token>
```

* The server accepts an ID token only if its audience is one of **your** client IDs. Tokens minted for other apps are rejected.
* Accounts are keyed by provider + subject (Google `sub`, Microsoft `tid:oid`). They are **never merged automatically by email**. A user can link a second provider while signed in (Settings → Sign-in methods), which calls `POST /v1/auth/link`.
* Refresh tokens rotate on every use. Reusing an old one revokes the whole session family (theft detection). A 30-second grace window covers the UI and the background-sync isolate refreshing at the same moment.

---

## Google

You need **one Google Cloud project** with three OAuth clients.

### 1. OAuth consent screen

1. Open <https://console.cloud.google.com/> and create or select a project (e.g. *Whole Health*).
2. **Google Auth Platform → Branding**: app name, support email, logo, **authorized domain** (the domain of your API, e.g. `example.com`), privacy policy URL.
3. **Audience**: *External*. While testing, add test users; then **Publish app**. Sign-in uses only `openid`, `email` and `profile`, which are non-sensitive, so no verification review is needed for sign-in itself.

### 2. OAuth clients (Google Auth Platform → Clients → Create client)

| Client type | Settings | Where the ID goes |
|---|---|---|
| **Web application** (name: *Whole Health server*) | No redirect URIs needed for sign-in | App: `GOOGLE_SERVER_CLIENT_ID`. Server: `GOOGLE_CLIENT_IDS` |
| **Android** | Package name `com.example.wholehealth` (your `applicationId`) + **SHA-1** of each signing certificate (debug, upload, Play App Signing) | Not used in code; Google matches the app by package + SHA-1 |
| **iOS** | Bundle ID `com.example.wholehealth` (your bundle ID) | App: `GOOGLE_IOS_CLIENT_ID`. Server: `GOOGLE_CLIENT_IDS`. Reversed form → `ios/Flutter/AppConfig.xcconfig` `GOOGLE_REVERSED_CLIENT_ID` |

Get SHA-1 fingerprints:

```bash
# Debug keystore (local development)
keytool -list -v -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android -keypass android | grep SHA1
# Release: Play Console → your app → Test and release → App integrity → App signing key certificate (SHA-1)
```

> Android needs a separate *Android* client for **every** signing key: debug, your upload key, and Google Play's app-signing key. A missing SHA-1 shows up as `GoogleSignInException: canceled` or "developer console is not set up correctly".

### 3. Configure

Server (`server/.env`):

```dotenv
# Comma separated: Web client ID first, then the iOS client ID.
GOOGLE_CLIENT_IDS=1234567890-web.apps.googleusercontent.com,1234567890-ios.apps.googleusercontent.com
```

App (`app/config/dev.json` or `--dart-define`):

```json
"GOOGLE_SERVER_CLIENT_ID": "1234567890-web.apps.googleusercontent.com",
"GOOGLE_IOS_CLIENT_ID": "1234567890-ios.apps.googleusercontent.com"
```

iOS (`app/ios/Flutter/AppConfig.xcconfig`):

```
GOOGLE_REVERSED_CLIENT_ID = com.googleusercontent.apps.1234567890-ios
```

---

## Microsoft (Entra ID)

### 1. Register the app

1. <https://entra.microsoft.com> → **Identity → Applications → App registrations → New registration**.
2. **Name**: *Whole Health*.
3. **Supported account types**, pick one:
   * *Accounts in any organizational directory and personal Microsoft accounts*: anyone with Outlook.com, Xbox, Microsoft 365 work or school accounts (use tenant `common`);
   * *Accounts in this organizational directory only*: only your company (use your tenant ID).
4. **Redirect URI**: platform **Public client/native (mobile & desktop)**, URI `com.example.wholehealth://oauthredirect`.
5. Register, then copy the **Application (client) ID** and the **Directory (tenant) ID**.

### 2. Settings

* **Authentication**: confirm the redirect URI above is listed under *Mobile and desktop applications*. No client secret is needed: the app is a public client using PKCE.
* **API permissions**: Microsoft Graph, delegated: `openid`, `profile`, `email`, `offline_access` (`User.Read` can stay). Grant admin consent if your tenant requires it.
* **Token configuration → Add optional claim → ID → `email`**, so work accounts include their email address.
* **Branding & properties → Publisher verification**: strongly recommended for multi-tenant apps. Unverified apps show a warning, and many organizations block them.

### 3. Configure

Server:

```dotenv
MICROSOFT_CLIENT_ID=00000000-0000-0000-0000-000000000000
# Optional allow-list; empty = any tenant (and personal accounts if the app registration allows them)
MICROSOFT_ALLOWED_TENANTS=
```

App:

```json
"MICROSOFT_CLIENT_ID": "00000000-0000-0000-0000-000000000000",
"MICROSOFT_TENANT": "common",
"MICROSOFT_REDIRECT_URI": "com.example.wholehealth://oauthredirect"
```

The redirect scheme must also match:

* Android: `manifestPlaceholders["appAuthRedirectScheme"]` in `app/android/app/build.gradle.kts`;
* iOS: `MICROSOFT_REDIRECT_SCHEME` in `app/ios/Flutter/AppConfig.xcconfig`.

> **Why explicit endpoints?** The multi-tenant discovery document advertises a templated issuer (`https://login.microsoftonline.com/{tenantid}/v2.0`). AppAuth would reject the real issuer against it, so the app configures the authorize/token endpoints directly. The **server** then checks that the token's issuer matches its own `tid`, and that `tid` is allowed.

---

## Changing the app identifier

Every example uses `com.example.wholehealth`. Before publishing, pick your own ID (e.g. `health.acme.app`) and change it in:

| File | Setting |
|---|---|
| `app/android/app/build.gradle.kts` | `namespace`, `applicationId`, `appAuthRedirectScheme` |
| `app/android/app/src/main/kotlin/.../MainActivity.kt` | package path and `package` line |
| `app/ios/Runner.xcodeproj` (Xcode → Runner → Signing) | Bundle Identifier |
| `app/ios/Flutter/AppConfig.xcconfig` | `MICROSOFT_REDIRECT_SCHEME` |
| `app/ios/Runner/Info.plist`, `app/ios/Runner/AppDelegate.swift`, `app/lib/features/health/application/background_sync.dart` | background task identifier `…devicesync` |
| Google Cloud | Android + iOS OAuth clients |
| Entra ID | redirect URI |
| `app/config/*.json` | `MICROSOFT_REDIRECT_URI` |
