# Whole Health: Flutter app

iOS and Android client for the Whole Health platform. It reads Apple Health / Health Connect (and through them Samsung Health, Google Fit, Fitbit, Garmin…), connects Strava, Withings and Fitbit/Google Health through the server, and reads Bluetooth smart scales.

```bash
cp config/dev.example.json config/dev.json   # fill in API URL and SSO client IDs
flutter pub get
flutter run --dart-define-from-file=config/dev.json
flutter analyze && flutter test
```

Full guides:

* [Mobile app: configure, build, publish](../docs/MOBILE_APP.md)
* [Sign-in setup](../docs/AUTH_SETUP.md)
* [Integrations](../docs/INTEGRATIONS.md)
* [Local development](../docs/LOCAL_DEVELOPMENT.md)
