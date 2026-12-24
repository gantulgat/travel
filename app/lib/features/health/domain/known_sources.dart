/// Friendly names for apps that write into Apple Health / Health Connect.
const Map<String, String> knownSourceApps = {
  'com.sec.android.app.shealth': 'Samsung Health',
  'com.google.android.apps.fitness': 'Google Fit',
  'com.google.android.apps.healthdata': 'Health Connect',
  'com.fitbit.FitbitMobile': 'Fitbit',
  'com.garmin.android.apps.connectmobile': 'Garmin Connect',
  'com.garmin.connect.mobile': 'Garmin Connect',
  'com.withings.wiscale2': 'Withings',
  'com.withings.wiscale': 'Withings',
  'com.strava': 'Strava',
  'com.strava.stravaride': 'Strava',
  'com.huawei.health': 'Huawei Health',
  'com.xiaomi.hm.health': 'Zepp Life',
  'com.mi.health': 'Mi Fitness',
  'com.ouraring.oura': 'Oura',
  'com.polar.polarflow': 'Polar Flow',
  'com.renpho.health': 'Renpho',
  'com.eufylife.smarthome': 'eufy Life',
  'com.myfitnesspal.android': 'MyFitnessPal',
  'com.whoop.android': 'WHOOP',
};

const Map<String, String> sourcePlatformNames = {
  'apple_health': 'Apple Health',
  'health_connect': 'Health Connect',
  'strava': 'Strava',
  'withings': 'Withings',
  'google_health': 'Fitbit & Google Health',
  'ble_scale': 'Bluetooth scale',
  'manual': 'Manual entry',
  'combined': 'Multiple sources',
};

const samsungHealthPackage = 'com.sec.android.app.shealth';
const googleFitPackage = 'com.google.android.apps.fitness';

/// Turns a server source key (`platform` or `platform:app`) into a display label,
/// e.g. `health_connect:com.sec.android.app.shealth` → "Samsung Health · Health Connect".
String describeSource(String sourceKey) {
  final separator = sourceKey.indexOf(':');
  final platform = separator == -1 ? sourceKey : sourceKey.substring(0, separator);
  final app = separator == -1 ? null : sourceKey.substring(separator + 1);
  final platformName = sourcePlatformNames[platform] ?? platform;
  if (app == null || app.isEmpty || app == platform) return platformName;
  if (platform == 'apple_health' && app.startsWith('com.apple.health')) return 'Apple Health';
  final appName = knownSourceApps[app] ?? (app.startsWith('com.apple.') ? 'Apple' : app);
  if (appName == platformName) return platformName;
  return '$appName · $platformName';
}
