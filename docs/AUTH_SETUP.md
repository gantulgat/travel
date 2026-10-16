# Sign-in setup: Google, Microsoft and Apple

Users sign in with **Google**, **Microsoft** (work, school or personal accounts) or **Apple**. Passwords are never stored.

```mermaid
sequenceDiagram
  participant App as Flutter app
  participant IdP as Google / Microsoft / Apple
  participant API as Whole Health API
  App->>IdP: Sign in (Google Sign-In SDK / AppAuth + PKCE / Sign in with Apple)
  IdP-->>App: OpenID Connect ID token (signed JWT)
  App->>API: POST /v1/auth/sign-in {provider, idToken} (+ nonce, authorizationCode, fullName for Apple)
  API->>IdP: fetch signing keys (JWKS, cached)
  API->>API: verify signature, issuer, audience, expiry (+ nonce for Apple)
  API-->>App: access token (15 min) + refresh token (60 days, rotating)
  App->>API: API calls with Authorization: Bearer <access token>
```

* The server accepts an ID token only if its audience is one of **your** client IDs. Tokens minted for other apps are rejected.
* Accounts are keyed by provider + subject (Google `sub`, Microsoft `tid:oid`, Apple `sub`). They are **never merged automatically by email**. A user can link a second provider while signed in (Settings → Sign-in methods), which calls `POST /v1/auth/link`.
* Refresh tokens rotate on every use. Reusing an old one revokes the whole session family (theft detection). A 30-second grace window covers the UI and the background-sync isolate refreshing at the same moment.
* Each provider is optional. The app disables the Google or Microsoft button when that provider has no client ID in the build, and shows the Apple button only where Sign in with Apple is available ([below](#where-the-apple-button-appears)). The server answers `503 provider_not_configured` for a provider it has no client IDs for.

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

## Apple (Sign in with Apple)

On **iOS** the app uses the native Sign in with Apple sheet, and the client ID is the app's bundle ID. **Android** has no native API, so the app runs Apple's web flow in a Custom Tab with a **Services ID**: Apple posts the result to the API server's return URL, and the server redirects it back into the app. Both flows end with the same `POST /v1/auth/sign-in`.

You need a paid **Apple Developer Program** membership (the same one publishing the iOS app needs). All portal steps below are in <https://developer.apple.com/account> → **Certificates, Identifiers & Profiles**.

```mermaid
sequenceDiagram
  participant App as Flutter app
  participant Apple as Apple ID
  participant API as Whole Health API
  App->>App: raw nonce = 32 random bytes (base64url)
  App->>Apple: authorize (scopes email + fullName, nonce = SHA-256(raw nonce))
  Note over App,API: Android only: Apple form-posts to /v1/auth/apple/callback,<br/>the server answers 303 intent://callback?… and the app picks up the result
  Apple-->>App: identityToken, authorizationCode, name (first authorization only)
  App->>API: POST /v1/auth/sign-in {provider: "apple", idToken, nonce, authorizationCode, fullName}
  API->>API: verify JWT (Apple JWKS, issuer, audience, expiry) and nonce claim = SHA-256(nonce)
  API->>Apple: POST /auth/token (code + ES256 client secret), best effort
  Apple-->>API: refresh token (stored encrypted, used only for revocation)
  API-->>App: access token + refresh token
```

### 1. App ID (required)

1. **Identifiers** → select the App ID `com.example.wholehealth` (your bundle ID). If it doesn't exist yet, create it: **+** → *App IDs* → *App* → explicit Bundle ID. Xcode's automatic signing also creates it the first time you build with your team.
2. Under **Capabilities**, tick **Sign in with Apple** and click **Edit**:
   * **Enable as a primary App ID**.
   * **Server-to-Server Notification Endpoint**: `https://api.example.com/webhooks/apple`. Apple posts signed events there when a user stops using Apple ID with your app, deletes their Apple Account, or changes email forwarding ([§5](#5-how-sign-in-with-apple-behaves)).
3. **Save**. Apple warns that existing provisioning profiles become invalid; Xcode's automatic signing regenerates them on the next build.

### 2. Services ID (Android only)

Skip this step if you offer Sign in with Apple on iPhone only.

1. **Identifiers** → **+** → *Services IDs* → Description *Whole Health sign-in*, Identifier `com.example.wholehealth.signin` → **Continue** → **Register**.
2. Open the new Services ID, tick **Sign in with Apple** and click **Configure**:
   * **Primary App ID**: `com.example.wholehealth`.
   * **Domains and Subdomains**: `api.example.com`.
   * **Return URLs**: `https://api.example.com/v1/auth/apple/callback`, i.e. `PUBLIC_BASE_URL` + `/v1/auth/apple/callback`, character for character.
3. **Next** → **Done** → **Continue** → **Save**.

Apple accepts only HTTPS return URLs on a real domain name (no `localhost`, no IP addresses). To test the Android flow on your machine, register your tunnel's host name instead ([LOCAL_DEVELOPMENT.md](LOCAL_DEVELOPMENT.md#4-testing-provider-oauth-and-webhooks-locally)).

The return URL is a relay, not a sign-in endpoint. Apple form-posts `code`, `id_token`, `state` and `user` (or `error`) to it. The server answers `303` with `intent://callback?<those fields>#Intent;package=com.example.wholehealth;scheme=signinwithapple;end`, which Chrome hands to the app's `SignInWithAppleCallback` activity. Only those five fields are forwarded, and nobody is signed in at this step: the app then posts the ID token and its nonce to `POST /v1/auth/sign-in` like on iOS.

### 3. Key (code exchange and revocation)

1. **Keys** → **+** → Key Name *Whole Health Sign in with Apple*, tick **Sign in with Apple** → **Configure** → Primary App ID `com.example.wholehealth` → **Save** → **Continue** → **Register**.
2. **Download** `AuthKey_<Key ID>.p8`. Apple lets you download it **only once**; put it in your secret manager straight away.
3. Note the **Key ID** (shown on the key's page) and your **Team ID** (top right of the developer account, or **Membership details**).

The server uses the key to sign short-lived client secrets for Apple's token and revocation endpoints. Why it needs them is explained under [Token revocation](#token-revocation). Without the key (any of `APPLE_TEAM_ID`, `APPLE_KEY_ID` or `APPLE_PRIVATE_KEY` unset), sign-in still works, but the server skips the code exchange: it stores no Apple token and so has nothing to revoke later. The server logs a warning once at start-up (`Sign in with Apple is enabled but APPLE_TEAM_ID, APPLE_KEY_ID and APPLE_PRIVATE_KEY are not all set`); set all three before you release.

### 4. Configure

Server (`server/.env`):

```dotenv
# iOS bundle IDs (native flow), comma separated
APPLE_CLIENT_IDS=com.example.wholehealth
# Services ID (Android web flow); leave empty to offer Apple on iOS only
APPLE_SERVICES_ID=com.example.wholehealth.signin
# Team ID + Sign in with Apple key: authorization-code exchange and token revocation
APPLE_TEAM_ID=ABCDE12345
APPLE_KEY_ID=XYZ987ABCD
APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg…\n-----END PRIVATE KEY-----"
# Android application ID the web-flow callback redirects into (this is the default)
APPLE_ANDROID_PACKAGE=com.example.wholehealth
```

* `APPLE_CLIENT_IDS` plus `APPLE_SERVICES_ID` are the accepted ID token audiences. If both are empty, Apple sign-in returns `503 provider_not_configured`.
* `APPLE_PRIVATE_KEY` is the content of the `.p8` file (a PKCS#8 PEM). Keep it on one line by writing each line break as a literal `\n`; the server turns them back into newlines. This prints the line from the downloaded file:

  ```bash
  echo "APPLE_PRIVATE_KEY=\"$(awk 'NF {printf "%s\\n", $0}' AuthKey_XYZ987ABCD.p8)\""
  ```

  A secret manager or Kubernetes secret can also hold the PEM with real newlines.
* `APPLE_ANDROID_PACKAGE` must be the Android `applicationId`, otherwise Chrome can't hand the web-flow result to the app.

App (`app/config/dev.json` or `--dart-define`):

```json
"APPLE_SERVICES_ID": "com.example.wholehealth.signin",
"APPLE_REDIRECT_URI": ""
```

* `APPLE_SERVICES_ID`: empty (the default) hides the Apple button on Android. iOS ignores it and always uses the bundle ID.
* `APPLE_REDIRECT_URI`: empty (the default) means `${API_BASE_URL}/v1/auth/apple/callback`. Set it only if the app reaches the API under a different URL than `PUBLIC_BASE_URL`. Either way the resulting URL must be exactly the return URL registered for the Services ID and `${PUBLIC_BASE_URL}/v1/auth/apple/callback`: the server repeats that URL when it redeems Android authorization codes, and Apple rejects a mismatch.

iOS (Xcode, once): *Runner* target → **Signing & Capabilities** → **+ Capability → Sign in with Apple**. The entitlement (`com.apple.developer.applesignin` = `Default`) is already in `app/ios/Runner/Runner.entitlements`; adding the capability in Xcode enables it on your App ID and provisioning profile.

Android needs nothing else: the `SignInWithAppleCallback` activity for `signinwithapple://callback` is already in `AndroidManifest.xml`.

### 5. How Sign in with Apple behaves

#### Where the Apple button appears

* **iOS**: always, as the first button (Apple's Human Interface Guidelines ask for it to be no less prominent than the other sign-in buttons).
* **Android**: only when the build has an `APPLE_SERVICES_ID`, below Google and Microsoft.
* Signed-in users can add Apple under Settings → Sign-in methods → *Link Apple ID* on the same platforms.

#### Nonce

For every attempt the app generates 32 random bytes (`Random.secure`) as a base64url *raw nonce*, gives Apple the lowercase hex SHA-256 of it, and sends the raw nonce to the server. Apple copies the hash into the ID token's `nonce` claim; the server hashes the raw value and compares. A token captured from another app or an earlier sign-in can't be replayed without the matching raw nonce. For `provider: "apple"` the nonce is required (`400` without it); a mismatch is `401`.

#### Name: first authorization only

Apple never puts the user's name in the ID token, and gives it to the app only the **first** time the user authorizes the app, and only if they choose to share it. The app forwards it as `fullName`. The server uses it as the display name when it creates the account, or fills in the display name of an existing account that has none.

If that first request fails, Apple won't send the name again until the user removes the app from their Apple Account's Sign in with Apple list (on iPhone: Settings → *your name* → Sign-In & Security → Sign in with Apple) and signs in again. Testers can use the same setting to repeat the first-sign-in flow.

#### Email and private relay

Users can share their real address or choose **Hide My Email**. In that case the token carries a relay address such as `abc123@privaterelay.appleid.com`, and the server stores that. Accounts are never matched by email, so a relay address doesn't affect sign-in or linking. Whole Health sends no email. If you add email later, register your sending domains under **Services → Sign in with Apple for Email Communication**, or Apple's relay drops the messages.

#### Token revocation

App Store Review Guideline 5.1.1(v) requires apps that let users create an account to let them delete it in the app, and apps that offer Sign in with Apple to revoke the user's Apple tokens through Apple's REST API when they do. That is why the server needs the key:

1. At every Apple sign-in or link, the app also sends the one-time `authorizationCode`. The server redeems it at `https://appleid.apple.com/auth/token` with a client secret it signs itself (an ES256 JWT, valid 5 minutes, whose subject is the client ID the ID token was issued to). It stores the returned refresh token encrypted with `TOKEN_ENCRYPTION_KEY` (AES-256-GCM), together with that client ID. Codes from the Android flow are redeemed with the Services ID and the return URL.
2. When the user deletes their account (`DELETE /v1/me`), removes Apple under Settings → Sign-in methods, or Apple sends a `consent-revoked` or `account-deleted` notification, the server calls `https://appleid.apple.com/auth/revoke` with that refresh token. The app then disappears from the user's Sign in with Apple list.

Both calls are best effort: if Apple is unreachable or the key is wrong, the server logs a warning (`Apple authorization code exchange failed` or `Apple token revocation failed`) and the sign-in, unlink or deletion still completes. Without the key, step 1 is skipped (the server warns once at start-up), so step 2 has no token to revoke. (If you remove the key after tokens were stored, each revocation logs `cannot revoke Apple token: …` instead.) Users who signed in before the key was configured have no stored token until their next Apple sign-in.

#### Server-to-server notifications

Apple posts `{ "payload": "<JWT>" }` to `/webhooks/apple`. The server verifies the JWT against Apple's JWKS (RS256, issuer `https://appleid.apple.com`, audience one of your Apple client IDs) and answers `400` without changing anything if it isn't genuine (`503 provider_not_configured` if no Apple client ID is configured). The event's `sub` is matched against stored Apple sign-ins; events for unknown users are acknowledged and ignored.

| Event | What the server does |
|---|---|
| `consent-revoked`: the user stopped using Apple ID with the app | Signs the user out on every device (revokes all API refresh tokens; access tokens already issued expire within 15 minutes), revokes and clears the stored Apple token, and audits `auth.apple_consent_revoked`. The Apple sign-in stays linked, so signing in with Apple again returns to the same account. |
| `account-deleted`: the user deleted their Apple Account | Signs the user out on every device and removes the Apple sign-in. If it was the account's **only** sign-in method, nobody can reach the account any more, so it is **erased** exactly like `DELETE /v1/me`: integrations disconnected, all data deleted, audit `account.deleted` with reason `apple_account_deleted`. Otherwise the account stays reachable through Google or Microsoft (audit `auth.apple_account_deleted`). |
| `email-enabled` | Updates the email stored for the Apple sign-in to the address in the event. |
| `email-disabled` | Recorded in the audit log only. |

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
| Xcode → Runner → Signing & Capabilities | **Sign in with Apple** capability on the new App ID (the `com.apple.developer.applesignin` entitlement in `Runner.entitlements` has no ID in it and stays as is) |
| Google Cloud | Android + iOS OAuth clients |
| Entra ID | redirect URI |
| Apple Developer | App ID with Sign in with Apple (primary App ID) and its notification endpoint; Services ID (e.g. `health.acme.app.signin`) with its domain and return URL `https://<api-host>/v1/auth/apple/callback`; the key's primary App ID |
| `server/.env` | `APPLE_CLIENT_IDS` (bundle ID), `APPLE_SERVICES_ID`, `APPLE_ANDROID_PACKAGE` (Android `applicationId`) |
| `app/config/*.json` | `MICROSOFT_REDIRECT_URI`, `APPLE_SERVICES_ID` (and `APPLE_REDIRECT_URI` if you set it) |
