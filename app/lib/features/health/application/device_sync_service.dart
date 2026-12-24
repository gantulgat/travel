import 'dart:io';
import 'dart:math' as math;

import 'package:device_info_plus/device_info_plus.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../../../core/storage/app_preferences.dart';
import '../data/device_health_reader.dart';
import '../data/health_api.dart';
import '../data/health_mapping.dart';
import '../domain/health_models.dart';

class DeviceSyncResult {
  const DeviceSyncResult({required this.samples, required this.workouts, required this.from, required this.to});

  final int samples;
  final int workouts;
  final DateTime from;
  final DateTime to;
}

/// Identifies the phone to the server. Abstracted for tests.
abstract class DeviceIdentity {
  Future<({String platform, String? model, String? osVersion, String? appVersion})> describe();
}

class PlatformDeviceIdentity implements DeviceIdentity {
  @override
  Future<({String platform, String? model, String? osVersion, String? appVersion})> describe() async {
    final info = DeviceInfoPlugin();
    final package = await PackageInfo.fromPlatform();
    final appVersion = '${package.version}+${package.buildNumber}';
    if (Platform.isIOS) {
      final ios = await info.iosInfo;
      return (platform: 'ios', model: ios.utsname.machine, osVersion: ios.systemVersion, appVersion: appVersion);
    }
    final android = await info.androidInfo;
    return (
      platform: 'android',
      model: '${android.manufacturer} ${android.model}',
      osVersion: android.version.release,
      appVersion: appVersion,
    );
  }
}

/// Pulls new data out of Apple Health / Health Connect and uploads it.
///
/// Every run re-reads a few days of overlap because watches and third-party apps
/// often write data hours after it happened; the server de-duplicates by record
/// id, so overlap is cheap and safe.
class DeviceSyncService {
  DeviceSyncService({
    required this._api,
    required this._reader,
    required this._prefs,
    DeviceIdentity? identity,
    DateTime Function()? now,
  }) : _identity = identity ?? PlatformDeviceIdentity(),
       _now = now ?? DateTime.now;

  final HealthApi _api;
  final DeviceHealthReader _reader;
  final AppPreferences _prefs;
  final DeviceIdentity _identity;
  final DateTime Function() _now;

  /// Health Connect only exposes 30 days of history unless the history permission is granted.
  static const initialWindow = Duration(days: 30);
  static const overlap = Duration(days: 3);
  static const chunk = Duration(days: 7);

  Future<DeviceSyncResult> sync({Duration? history}) async {
    final now = _now();
    final last = history == null ? await _prefs.lastDeviceSync() : null;
    final from = last != null ? last.subtract(overlap) : now.subtract(history ?? initialWindow);
    await _prefs.setLastDeviceSyncAttempt(now);

    try {
      final deviceId = await _registerDevice();
      var samples = 0;
      var workouts = 0;
      var readAnything = false;
      for (var start = from; start.isBefore(now); start = start.add(chunk)) {
        final end = start.add(chunk).isAfter(now) ? now : start.add(chunk);
        final points = await _reader.read(start, end);
        readAnything = readAnything || points.isNotEmpty;
        final sampleUploads = points.expand(toSamples).toList();
        final workoutUploads = points.map(toWorkout).whereType<WorkoutUpload>().toList();
        for (var i = 0; i < sampleUploads.length; i += HealthApi.maxSamplesPerRequest) {
          final batch = sampleUploads.sublist(i, math.min(i + HealthApi.maxSamplesPerRequest, sampleUploads.length));
          samples += await _api.uploadSamples(batch, deviceId: deviceId);
        }
        for (var i = 0; i < workoutUploads.length; i += 1000) {
          workouts += await _api.uploadWorkouts(
            workoutUploads.sublist(i, math.min(i + 1000, workoutUploads.length)),
            deviceId: deviceId,
          );
        }
      }
      // The health stores don't reliably report missing read access: an unauthorized read just comes
      // back empty. Keep the cursor then, so the skipped window is imported once access is granted.
      if (readAnything) await _prefs.setLastDeviceSync(now);
      await _prefs.setLastSyncError(null);
      return DeviceSyncResult(samples: samples, workouts: workouts, from: from, to: now);
    } catch (error) {
      await _prefs.setLastSyncError(error.toString());
      rethrow;
    }
  }

  Future<String> _registerDevice() async {
    final description = await _identity.describe();
    final id = await _api.registerDevice(
      id: await _prefs.deviceId(),
      platform: description.platform,
      model: description.model,
      osVersion: description.osVersion,
      appVersion: description.appVersion,
    );
    await _prefs.setDeviceId(id);
    return id;
  }
}
