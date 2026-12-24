import 'dart:ui';

import 'package:flutter/widgets.dart';
import 'package:workmanager/workmanager.dart';

import '../../../core/api/api_client.dart';
import '../../../core/auth/token_store.dart';
import '../../../core/config/app_config.dart';
import '../../../core/storage/app_preferences.dart';
import '../data/device_health_reader.dart';
import '../data/health_api.dart';
import 'device_sync_service.dart';

/// Must match `BGTaskSchedulerPermittedIdentifiers` in ios/Runner/Info.plist and the
/// registration in ios/Runner/AppDelegate.swift.
const backgroundSyncTask = 'com.example.wholehealth.devicesync';

/// Entry point for the background isolate (Android WorkManager / iOS BGTaskScheduler).
@pragma('vm:entry-point')
void backgroundSyncDispatcher() {
  Workmanager().executeTask((task, inputData) async {
    WidgetsFlutterBinding.ensureInitialized();
    DartPluginRegistrant.ensureInitialized();
    final prefs = AppPreferences();
    final tokens = SecureTokenStore();
    if (await tokens.read() == null || !await prefs.backgroundSyncEnabled()) return true;
    // Scheduled at sign-in, which can be before the user connects Apple Health / Health Connect.
    if (!await prefs.healthPermissionsRequested()) return true;

    final api = ApiClient(baseUrl: AppConfig.fromEnvironment.apiBaseUrl, tokenStore: tokens);
    final service = DeviceSyncService(api: HealthApi(api), reader: DeviceHealthReader(), prefs: prefs);
    try {
      final result = await service.sync();
      debugPrint('Background sync uploaded ${result.samples} samples, ${result.workouts} workouts');
      return true;
    } catch (error) {
      debugPrint('Background sync failed: $error');
      return false; // ask the OS to retry with backoff
    }
  });
}

class BackgroundSync {
  static Future<void> initialize() => Workmanager().initialize(backgroundSyncDispatcher);

  /// Android runs this roughly hourly when online; iOS decides when (typically a few times a day).
  static Future<void> schedule() => Workmanager().registerPeriodicTask(
    backgroundSyncTask,
    backgroundSyncTask,
    frequency: const Duration(hours: 1),
    constraints: Constraints(networkType: NetworkType.connected),
    existingWorkPolicy: ExistingPeriodicWorkPolicy.update,
  );

  static Future<void> cancel() => Workmanager().cancelByUniqueName(backgroundSyncTask);
}
