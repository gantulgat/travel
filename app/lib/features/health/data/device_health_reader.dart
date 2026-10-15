import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:health/health.dart';
import 'package:permission_handler/permission_handler.dart';

import 'health_mapping.dart';

enum DeviceHealthStatus { available, notInstalled, updateRequired, unsupported }

/// Reads on-device health stores: Apple Health (HealthKit) on iOS and Health
/// Connect on Android. Samsung Health, Google Fit, Fitbit, Garmin, Withings,
/// Oura, Renpho, … all publish into these stores, so this one reader covers them.
class DeviceHealthReader {
  DeviceHealthReader([Health? health]) : _health = health ?? Health();

  final Health _health;
  bool _configured = false;

  HealthPlatformType get platform =>
      Platform.isIOS ? HealthPlatformType.appleHealth : HealthPlatformType.googleHealthConnect;

  String get storeName => Platform.isIOS ? 'Apple Health' : 'Health Connect';

  List<HealthDataType> get types => readableTypes(platform);

  Future<void> _configure() async {
    if (_configured) return;
    await _health.configure();
    _configured = true;
  }

  Future<DeviceHealthStatus> status() async {
    if (!Platform.isAndroid && !Platform.isIOS) return DeviceHealthStatus.unsupported;
    if (Platform.isIOS) return DeviceHealthStatus.available;
    await _configure();
    final status = await _health.getHealthConnectSdkStatus();
    return switch (status) {
      HealthConnectSdkStatus.sdkAvailable => DeviceHealthStatus.available,
      HealthConnectSdkStatus.sdkUnavailableProviderUpdateRequired => DeviceHealthStatus.updateRequired,
      HealthConnectSdkStatus.sdkUnavailable => DeviceHealthStatus.notInstalled,
      _ => DeviceHealthStatus.notInstalled,
    };
  }

  /// Opens the Play Store page for Health Connect (Android 13 and below).
  Future<void> installHealthConnect() async {
    await _configure();
    await _health.installHealthConnect();
  }

  /// HealthKit never reveals whether *read* access was granted (privacy), so on
  /// iOS this returns null and callers should simply try reading.
  Future<bool?> hasAccess() async {
    await _configure();
    return _health.hasPermissions(types, permissions: List.filled(types.length, HealthDataAccess.READ));
  }

  /// Shows the system permission sheet. Returns false if the user declined.
  Future<bool> requestAccess() async {
    await _configure();
    if (Platform.isAndroid) {
      // Step counts from the phone's own sensor need Activity Recognition.
      await Permission.activityRecognition.request();
    }
    final granted = await _health.requestAuthorization(
      types,
      permissions: List.filled(types.length, HealthDataAccess.READ),
    );
    if (Platform.isAndroid && granted) {
      // Optional extras: >30 days of history and reads while the app is in the background.
      try {
        if (await _health.isHealthDataHistoryAvailable() && !await _health.isHealthDataHistoryAuthorized()) {
          await _health.requestHealthDataHistoryAuthorization();
        }
        if (await _health.isHealthDataInBackgroundAvailable() && !await _health.isHealthDataInBackgroundAuthorized()) {
          await _health.requestHealthDataInBackgroundAuthorization();
        }
      } catch (error) {
        debugPrint('Optional Health Connect permissions unavailable: $error');
      }
    }
    return granted;
  }

  Future<bool> hasHistoryAccess() async {
    if (!Platform.isAndroid) return true;
    await _configure();
    return _health.isHealthDataHistoryAuthorized();
  }

  /// Reads every supported type in [from, to). Types the user did not grant are
  /// skipped instead of failing the whole read.
  Future<List<HealthDataPoint>> read(DateTime from, DateTime to) async {
    await _configure();
    final points = <HealthDataPoint>[];
    for (final type in types) {
      try {
        points.addAll(await _health.getHealthDataFromTypes(types: [type], startTime: from, endTime: to));
      } catch (error) {
        debugPrint('Skipping ${type.name}: $error');
      }
    }
    return points;
  }

  /// Writes a scale reading back to Apple Health / Health Connect so other apps see it.
  Future<void> writeBodyComposition({required DateTime time, required double weightKg, double? bodyFatPercent}) async {
    await _configure();
    await _health.writeHealthData(value: weightKg, type: HealthDataType.WEIGHT, startTime: time, endTime: time);
    if (bodyFatPercent != null) {
      await _health.writeHealthData(
        value: Platform.isIOS ? bodyFatPercent / 100 : bodyFatPercent,
        type: HealthDataType.BODY_FAT_PERCENTAGE,
        startTime: time,
        endTime: time,
      );
    }
  }

  Future<bool> requestWriteAccess() async {
    await _configure();
    const writeTypes = [HealthDataType.WEIGHT, HealthDataType.BODY_FAT_PERCENTAGE];
    return _health.requestAuthorization(
      writeTypes,
      permissions: const [HealthDataAccess.READ_WRITE, HealthDataAccess.READ_WRITE],
    );
  }
}
