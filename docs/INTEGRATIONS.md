# Integrations

Whole Health gets data in three ways:

| Path | Sources | Where it runs | Works when the phone is off? |
|---|---|---|---|
| **On-device stores** | Apple Health (iOS), Health Connect (Android), and through them Samsung Health, Google Fit, Google Health (formerly the Fitbit app), Garmin Connect, Oura, Withings Health Mate, Renpho, Polar, Huawei, Zepp… | Flutter app → `POST /v1/health/samples/batch` | No: foreground and periodic background sync on the phone |
| **Cloud APIs** | Strava, Withings, Fitbit / Pixel Watch (Google Health API) | Server worker, OAuth 2.0 | **Yes**: scheduled pulls and webhooks |
| **Bluetooth** | Smart scales with the standard Weight Scale / Body Composition profile | Flutter app | No |

## Data coverage

| Data | Apple Health | Health Connect | Strava | Withings | Google Health API | BLE scale |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| Steps, distance, floors | ✅ | ✅ | | ✅ (daily) | ✅ (daily) | |
| Active / resting energy | ✅ | ✅ | | ✅ | | |
| Workouts | ✅ | ✅ | ✅ | | ✅ | |
| Heart rate, resting HR | ✅ | ✅ | (per workout) | ✅ (pulse) | ✅ (resting) | |
| HRV | ✅ SDNN | ✅ RMSSD | | | ✅ RMSSD | |
| Sleep + stages | ✅ | ✅ | | ✅ | ✅ | |
| Weight, body fat, BMI | ✅ | ✅ | | ✅ | ✅ | ✅ |
| Muscle, bone, water mass, visceral fat | lean mass | lean mass, water | | ✅ | | ✅ |
| Blood pressure, SpO₂, glucose, temperature, respiratory rate | ✅ | ✅ | | BP, SpO₂, temp | SpO₂, resp. rate | |
| Nutrition, water, mindfulness | ✅ | ✅ (nutrition, water) | | | | |

When several sources report the same thing (for example, Samsung Health steps and Google Fit steps through Health Connect), the server shows **one** source per day for cumulative metrics instead of adding them up. See [ARCHITECTURE.md](ARCHITECTURE.md#de-duplication).

---

## Apple Health (iOS)

**Setup (once, in Xcode):**

1. Open `app/ios/Runner.xcworkspace` → *Runner* target → **Signing & Capabilities** → **+ Capability → HealthKit**. Tick **Background Delivery**. The repository already contains `Runner.entitlements` and the `Info.plist` usage strings; Xcode needs the capability to provision it.
2. Your Apple Developer account must have HealthKit enabled for the App ID (Xcode does this automatically with automatic signing).

**At runtime**, the user taps *Connections → Apple Health → Connect*. iOS shows the HealthKit permission sheet with every type the app reads. HealthKit **never reports** whether read access was denied, so the app simply finds no data for denied types.

**Limitations:**

* HealthKit has **no server API**. Data is read on the iPhone only, while the device is unlocked.
* Background sync uses `BGAppRefreshTask`. iOS decides when it runs (typically a few times a day, more often for frequently used apps). The app always syncs when opened and on pull-to-refresh.
* History: everything in Apple Health. The first sync reads 30 days, and *Settings → Import full history* reads 12 months.
* App Store review requires a privacy policy and forbids using HealthKit data for advertising or storing it in iCloud.

## Health Connect (Android)

Health Connect is Android's on-device health store. It is built into **Android 14+**. On **Android 9–13** it is an app from the Play Store, and the app offers to install it.

**At runtime**, *Connections → Health Connect → Connect* shows the Health Connect permission screen. The app also asks for:

* **Physical activity** (Activity Recognition): phone step counting;
* **History**: read more than the default 30 days, used by *Import full history*;
* **Background read**: lets the WorkManager job sync hourly while the app is closed.

**Before publishing on Google Play:**

1. Remove any `android.permission.health.READ_*` permission you don't need from `app/android/app/src/main/AndroidManifest.xml`.
2. Fill in **Play Console → App content → Health apps declaration** and the **Health Connect permissions declaration**, justifying every data type.
3. Make your privacy policy reachable. Health Connect links to the app through the `ViewPermissionUsageActivity` alias already in the manifest, and the in-app policy is at *Settings → Privacy*.

## Samsung Health (Android)

Samsung Health shares data with third-party apps through **Health Connect**. This is Samsung's supported path; the legacy Samsung Health SDK for Android is deprecated. The user turns it on once:

1. Samsung Health → ☰ → **Settings → Health Connect** → enable syncing and allow the data types.
2. Galaxy Watch and Galaxy Ring data reach Samsung Health, then Health Connect, then Whole Health.

The *Connections* screen shows a Samsung Health card. It turns green once data from `com.sec.android.app.shealth` arrives, and otherwise lists these steps. No server configuration is needed.

> Samsung's partner-only **Samsung Health Data SDK** can expose extra metrics (e.g. some Galaxy Watch sensor data) but requires a partnership agreement and a native Android integration. It isn't included; Health Connect covers the standard data types.

## Google Fit

Google is retiring the Google Fit APIs. They have been closed to new developers since 1 May 2024. Google originally said it would support them until the end of 2026; its [migration FAQ](https://developer.android.com/health-and-fitness/health-connect/migration/fit/faq) now promises advance notice instead of naming a date (checked December 2026). It also says that during 2027 Google Fit users will be able to migrate to the Google Health app. None of this affects Whole Health directly, because it never calls the Google Fit APIs. The supported route is **Google Fit → Health Connect**: Google Fit → Profile → Settings → *Manage connected apps → Health Connect*. The *Connections* screen detects Google Fit data (`com.google.android.apps.fitness`) and shows these steps. Users of Fitbit and Pixel Watch hardware should also connect **Fitbit & Google Health** below.

---

## Strava

1. Create an API application at <https://www.strava.com/settings/api>.
   * **Authorization Callback Domain**: your API host only, e.g. `api.example.com` (no scheme or path).
2. Server `.env`:

   ```dotenv
   STRAVA_CLIENT_ID=12345
   STRAVA_CLIENT_SECRET=...
   STRAVA_WEBHOOK_VERIFY_TOKEN=<any random string, e.g. openssl rand -hex 16>
   ```

3. Restart the API and worker, then **create the webhook subscription once** (the API must be publicly reachable):

   ```bash
   curl -X POST https://www.strava.com/api/v3/push_subscriptions \
     -F client_id=$STRAVA_CLIENT_ID \
     -F client_secret=$STRAVA_CLIENT_SECRET \
     -F callback_url=https://api.example.com/webhooks/strava \
     -F verify_token=$STRAVA_WEBHOOK_VERIFY_TOKEN
   # → {"id": 123456}   (one subscription per Strava app)
   ```

   Strava calls `GET /webhooks/strava` to verify the token, then `POST`s an event for every new, updated or deleted activity and for deauthorizations.

**Behavior**: on connect, the server imports `INITIAL_SYNC_DAYS` (default 90) of activities. Webhooks add new activities within seconds, and a 3-hourly pull (`SYNC_CRON`) catches anything missed. Requested scopes are `read,activity:read_all`; if the athlete unticks private activities, only public ones are imported.

**Terms**: Strava's API agreement allows showing athletes **their own** data, prohibits using it to train AI models, and enforces rate limits (default 200 requests / 15 min, 2,000 / day per app). One sync uses at most 20 requests. Strava may limit how many athletes can connect until your app passes its review; check your API settings page.

## Withings (smart scales, BP monitors, sleep analyzers, watches)

1. Create a developer account and an application (*Public API integration*) at <https://developer.withings.com/dashboard/>.
   * **Callback URL**: `https://api.example.com/v1/integrations/withings/callback`
   * Note the **Client ID** and **Consumer secret**.
2. Server `.env`:

   ```dotenv
   WITHINGS_CLIENT_ID=...
   WITHINGS_CLIENT_SECRET=...
   ```

**Behavior**: after connect, the server subscribes to Withings notifications for weight and body composition (`appli=1`), BP / heart rate / SpO₂ (`4`), activity (`16`) and sleep (`44`), pointing them at `https://<api>/webhooks/withings`. Withings checks that URL with a `HEAD` request, which the server answers. A notification carries no measurements: it queues a sync 30 seconds later, which fetches `getmeas`, `getactivity` and `sleep getsummary`. Values are converted from Withings' `value × 10^unit` encoding to kg, %, mmHg and so on.

Withings authorization codes expire after about 30 seconds, so they are exchanged immediately inside the callback.

## Fitbit & Pixel Watch: Google Health API

**The legacy Fitbit Web API was turned off on 2 November 2026** (first planned for 30 October); requests to it now return `410 Gone`. Its successor is the **Google Health API** (`health.googleapis.com/v4`), which uses Google accounts and Google OAuth.

> **Check access first**: Google's [overview page](https://developers.google.com/health/about) says it is not onboarding new projects to the Google Health API at this time, and that it is working to open access to more developers (as indexed in December 2026). Confirm that your project can enable the API before you do the setup below. Until it can, leave `GOOGLE_HEALTH_CLIENT_ID` empty, and the app shows this integration as *Not enabled on this server*.

1. In the **same or another Google Cloud project**: **APIs & Services → Library → "Google Health API" → Enable**.
2. **Google Auth Platform → Data access → Add scopes**:
   * `https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly`
   * `https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly`
   * `https://www.googleapis.com/auth/googlehealth.sleep.readonly`
3. **Clients → Create client → Web application** (*Whole Health – Google Health*):
   * **Authorized redirect URI**: `https://api.example.com/v1/integrations/google_health/callback`
4. Server `.env`:

   ```dotenv
   GOOGLE_HEALTH_CLIENT_ID=...apps.googleusercontent.com
   GOOGLE_HEALTH_CLIENT_SECRET=...
   ```

5. While the consent screen is in *Testing*, add your testers as **test users**.

> **Production access**: all Google Health API scopes are **restricted**. Before more than 100 users can connect, Google requires OAuth app verification and a yearly third-party security assessment (CASA). See Google's [app verification page](https://developers.google.com/health/app-verification).

**Behavior**: the server imports daily step and distance totals (`dailyRollUp`), weight, body fat, SpO₂ and HRV readings, daily resting heart rate and respiratory rate, sleep sessions with stages, and exercise sessions (`list`). PKCE is used and tokens are refreshed automatically. Google Health webhooks need project-level subscriber setup, so this provider relies on the periodic pull (`SYNC_CRON`, default every 3 hours).

> Android alternative without server setup or API access: the **Google Health app** (the Fitbit app was renamed in May 2026) can share data with **Health Connect**. Turn it on in the app's settings; the exact menu may differ between versions.

---

## Bluetooth smart scales

*Body → Weigh in* (or *Connections → Bluetooth smart scale*) scans for the Bluetooth SIG **Weight Scale Service (0x181D)** and **Body Composition Service (0x181B)**. Look for "Weight Scale Profile" or "Body Composition Service" in the scale's specifications. The app parses:

* Weight Measurement (0x2A9D): weight (kg or lb), timestamp, user ID, BMI, height;
* Body Composition Measurement (0x2A9C): body fat %, muscle %, muscle mass, fat-free mass, soft lean mass, body water, impedance, basal metabolism, weight, height.

Readings are uploaded with `sourcePlatform = ble_scale` and can also be written into Apple Health or Health Connect.

**Many popular scales use proprietary protocols**, including most Renpho, Xiaomi/Zepp, eufy and Withings models. For these, connect the manufacturer's app to Apple Health or Health Connect (or use the Withings cloud integration), and the data arrives automatically.

Permissions: Android 12+ asks for *Nearby devices* (`BLUETOOTH_SCAN` and `BLUETOOTH_CONNECT`, flagged `neverForLocation`); Android 11 and older need location for BLE scanning. iOS asks for Bluetooth.

The app uses `flutter_reactive_ble` (BSD-3 license). `flutter_blue_plus` was avoided because it now requires a paid licence for commercial use and sends build-time telemetry.

---

## Other devices and services

| Service | How to get its data in today |
|---|---|
| Garmin | Garmin Connect → Apple Health (iOS) or Health Connect (Android). The Garmin Health API requires a business application to Garmin. |
| Oura, WHOOP, Polar, Huawei, Zepp/Amazfit, Coros, Suunto | Their apps' Apple Health / Health Connect sync |
| MyFitnessPal, Cronometer, Lose It! | Nutrition through Apple Health / Health Connect |
| Dexcom / Libre CGMs | Glucose through Apple Health / Health Connect (where the vendor app supports it) |

Adding a new **cloud** provider is a single file that implements `CloudProvider` (`server/src/integrations/types.ts`); see [ARCHITECTURE.md](ARCHITECTURE.md#adding-a-cloud-provider).
