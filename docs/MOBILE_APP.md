# Mobile app (Flutter): configure, build, publish

The app lives in [`app/`](../app). One Dart codebase targets **Android 8.0+ (API 26)** and **iOS 15+**.

## Project structure

```
app/lib/
├── main.dart, app.dart, router.dart     entry point, theme, routes (go_router)
├── core/
│   ├── api/api_client.dart              Dio client: auth header, single-flight token refresh
│   ├── auth/token_store.dart            tokens in Keychain / Android Keystore (flutter_secure_storage)
│   ├── config/app_config.dart           --dart-define configuration
│   ├── storage/app_preferences.dart     sync cursors, settings (shared_preferences)
│   ├── format/formatters.dart           metric ↔ imperial, durations
│   └── providers.dart                   Riverpod dependency graph
└── features/
    ├── auth/          Google Sign-In, Microsoft (AppAuth/PKCE), Sign in with Apple (+ nonce), sign-in screen
    ├── health/        Apple Health / Health Connect reader, mapping, sync service, background sync
    ├── dashboard/     "Today" screen
    ├── metrics/       per-metric trends (fl_chart)
    ├── workouts/      workout list and details
    ├── integrations/  Connections screen, Strava / Withings / Google Health OAuth via the server
    ├── scale/         Bluetooth weight/body-composition scale protocol and screen
    ├── settings/      units, linked sign-ins, background sync, export, delete account
    └── legal/         privacy summary
```

## 1. Configure

All runtime configuration is passed at build time with `--dart-define` (no secrets: client IDs are public identifiers).

```bash
cd app
cp config/dev.example.json config/dev.json      # config/*.json is git-ignored
```

| Key | Example | Notes |
|---|---|---|
| `API_BASE_URL` | `https://api.example.com` | Your server (`PUBLIC_BASE_URL`) |
| `GOOGLE_SERVER_CLIENT_ID` | `…-web.apps.googleusercontent.com` | Google **Web** client ([AUTH_SETUP.md](AUTH_SETUP.md)) |
| `GOOGLE_IOS_CLIENT_ID` | `…-ios.apps.googleusercontent.com` | Google **iOS** client |
| `MICROSOFT_CLIENT_ID` | GUID | Entra application ID |
| `MICROSOFT_TENANT` | `common` | or `organizations` / `consumers` / a tenant ID |
| `MICROSOFT_REDIRECT_URI` | `com.example.wholehealth://oauthredirect` | Must match Entra + native config |
| `INTEGRATION_CALLBACK_SCHEME` | `wholehealth` | Must match the server's `APP_REDIRECT_URIS` (`wholehealth://integrations/callback`) and the Android `CallbackActivity` scheme |
| `APPLE_SERVICES_ID` | `com.example.wholehealth.signin` | Apple **Services ID** for the web flow on Android ([AUTH_SETUP.md](AUTH_SETUP.md#2-services-id-android-only)). Empty (default) = no Apple button on Android. iOS ignores it and always signs in natively with the bundle ID. |
| `APPLE_REDIRECT_URI` | *(empty)* | Empty (default) = `${API_BASE_URL}/v1/auth/apple/callback`. Must equal the return URL registered for the Services ID. |

iOS-only values that Info.plist needs at compile time live in `ios/Flutter/AppConfig.xcconfig` (`GOOGLE_REVERSED_CLIENT_ID`, `MICROSOFT_REDIRECT_SCHEME`).

Before publishing, replace `com.example.wholehealth` with your own identifier everywhere; the list is in [AUTH_SETUP.md](AUTH_SETUP.md#changing-the-app-identifier).

## 2. Run

```bash
flutter pub get
flutter devices
flutter run --dart-define-from-file=config/dev.json            # debug
flutter run --release --dart-define-from-file=config/prod.json # release build on a device
```

Checks (also run in CI):

```bash
dart format --output=none --set-exit-if-changed lib test
flutter analyze
flutter test
```

## 3. Android

**Already configured in the repo:**

* `MainActivity` extends `FlutterFragmentActivity` (required for the Health Connect permission contract).
* `minSdk 26`. Health Connect read permissions (`READ_*`), history and background permissions, write permissions for weight and body fat (scale readings), Bluetooth permissions, and `ACTIVITY_RECOGNITION` in `AndroidManifest.xml`.
* `<queries>` for Health Connect, the permissions-rationale intent filter, and the `ViewPermissionUsageActivity` alias (privacy policy link inside Health Connect).
* `CallbackActivity` for the `wholehealth://` integration callback, and `appAuthRedirectScheme` for Microsoft sign-in.
* `SignInWithAppleCallback` activity (exported, `signinwithapple://callback`) that receives the result of Sign in with Apple's web flow after the server's `/v1/auth/apple/callback` redirects back into the app.
* Cleartext HTTP allowed in **debug** builds only (`src/debug/AndroidManifest.xml`).

**Release signing:**

```bash
keytool -genkey -v -keystore ~/whole-health-upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias upload
```

Create `app/android/key.properties` (git-ignored):

```properties
storePassword=...
keyPassword=...
keyAlias=upload
storeFile=/absolute/path/to/whole-health-upload.jks
```

Build:

```bash
flutter build appbundle --release --dart-define-from-file=config/prod.json
# → build/app/outputs/bundle/release/app-release.aab
```

**Google Play checklist:**

- [ ] Add the **upload key** and **Play App Signing key** SHA-1s as Android OAuth clients in Google Cloud.
- [ ] If you offer Sign in with Apple on Android: the Services ID's return URL points at your production API, and `APPLE_ANDROID_PACKAGE` on the server equals your `applicationId`.
- [ ] **App content → Health apps** declaration, and the **Health Connect** data type declaration (justify each `READ_*` permission; remove unused ones from the manifest first).
- [ ] **Data safety** form: health and fitness data collected, encrypted in transit, deletable on request, not sold or shared.
- [ ] Privacy policy URL (must also cover Health Connect data).
- [ ] Target the current required API level (Flutter's default `targetSdk` tracks this).

## 4. iOS

**Already configured in the repo:**

* `Runner.entitlements` with HealthKit, HealthKit background delivery and Sign in with Apple (`com.apple.developer.applesignin` = `Default`), referenced from all build configurations.
* `Info.plist`: HealthKit and Bluetooth usage strings, URL schemes for Google and Microsoft sign-in, `UIBackgroundModes` (fetch, processing), `BGTaskSchedulerPermittedIdentifiers`, and `NSAllowsLocalNetworking` for local development.
* `AppDelegate.swift` registers the background sync task with WorkManager.
* Bundle ID `com.example.wholehealth`, deployment target iOS 15. Dependencies use Swift Package Manager (Flutter 3.44+); no CocoaPods needed.

**In Xcode (once):**

1. `open app/ios/Runner.xcworkspace`
2. *Runner* target → **Signing & Capabilities** → select your **Team**, set your **Bundle Identifier**.
3. **+ Capability → HealthKit** (tick *Background Delivery*). This provisions the entitlement on your App ID.
4. **+ Capability → Background Modes**: *Background fetch* and *Background processing* (matches Info.plist).
5. **+ Capability → Sign in with Apple**. This enables Sign in with Apple on your App ID and adds it to the provisioning profile; the App ID, notification endpoint and key setup is in [AUTH_SETUP.md](AUTH_SETUP.md#apple-sign-in-with-apple).

Build and upload:

```bash
flutter build ipa --release --dart-define-from-file=config/prod.json
# then upload build/ios/ipa/*.ipa with Transporter or `xcrun altool`, or Xcode → Product → Archive
```

**App Store checklist:**

- [ ] Privacy policy URL; **App Privacy** labels: Health & Fitness data linked to the user, not used for tracking.
- [ ] HealthKit review notes: explain why each data type is read, and state that the data is not used for advertising.
- [ ] Sign in with Apple (guideline 4.8) is built in: check the button shows on the sign-in screen of the release build, and that the **Sign in with Apple** capability is enabled on the App ID.
- [ ] Account deletion (guideline 5.1.1(v)): the server has `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY`, so deleting an account revokes the user's Apple tokens. In the review notes, say where deletion is: Settings → Delete account.
- [ ] The Server-to-Server Notification Endpoint (`https://<api-host>/webhooks/apple`) is registered on the App ID.

## 5. How device sync works

* **Foreground**: opening the app, pull-to-refresh, and *Sync now* run `DeviceSyncService.sync()`.
* **Background**: `workmanager` registers a periodic task (`com.example.wholehealth.devicesync`):
  * Android: about hourly with network (WorkManager). Needs the Health Connect *background read* permission.
  * iOS: `BGAppRefreshTask`, scheduled by iOS (typically a few times a day). Only runs after the device has been unlocked once since boot.
* **Window**: the first sync reads 30 days. After that, each sync reads from the last successful sync **minus 3 days**, because watches and apps often write data late. The server de-duplicates, so the overlap is free.
* **Batches**: up to 5,000 samples per request, read in 7-day chunks to bound memory.
* **Cross-isolate tokens**: the UI and the background isolate share tokens through secure storage. If both refresh at once, the server's 30-second grace window plus the client's "re-read tokens on `refresh_token_rotated`" logic keeps the user signed in.

## 6. Troubleshooting

| Problem | Cause / fix |
|---|---|
| Google sign-in: *canceled* immediately (Android) | Missing Android OAuth client for this package + SHA-1, or wrong `GOOGLE_SERVER_CLIENT_ID` (must be the **Web** client). |
| Google sign-in crash on iOS | `GOOGLE_REVERSED_CLIENT_ID` URL scheme missing or wrong in `AppConfig.xcconfig`. |
| Microsoft: *redirect URI mismatch* | Entra redirect URI ≠ `MICROSOFT_REDIRECT_URI` ≠ native scheme config. |
| Sign in with Apple fails at once on iOS (error 1000 / `unknown`) | The **Sign in with Apple** capability isn't on the App ID or provisioning profile (Xcode → Signing & Capabilities), or the simulator/device isn't signed in to an Apple Account. |
| No Apple button on Android | `APPLE_SERVICES_ID` is empty in the build's config. |
| Apple web page shows `invalid_client` (Android) | `APPLE_SERVICES_ID` isn't a Services ID with Sign in with Apple enabled (an App ID or a typo won't work). |
| Apple web page shows *Invalid redirect_uri* (Android) | The Services ID's return URL isn't exactly `APPLE_REDIRECT_URI`, or `${API_BASE_URL}/v1/auth/apple/callback` when that is empty. |
| Android returns to the browser instead of the app after Apple sign-in | Server `APPLE_ANDROID_PACKAGE` ≠ the app's `applicationId`, or the `SignInWithAppleCallback` activity was removed from the manifest. |
| Strava/Withings connect never returns to the app | Server `APP_REDIRECT_URIS` doesn't contain `wholehealth://integrations/callback`, or the Android `CallbackActivity` scheme differs. |
| *Health Connect is not installed* | Android ≤ 13: tap *Install*. On emulators use an image with Google Play. |
| No Samsung Health data | Samsung Health → Settings → Health Connect sync must be on, and Whole Health must have read access in Health Connect. |
| iOS shows no data | Check Settings → Health → Data Access & Devices → Whole Health. HealthKit hides read denials from apps. |
