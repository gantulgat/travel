import 'package:shared_preferences/shared_preferences.dart';

/// Non-secret local state. Uses [SharedPreferencesAsync] (no in-memory cache)
/// so the UI and the background-sync isolate always see the same values.
class AppPreferences {
  AppPreferences([SharedPreferencesAsync? prefs]) : _prefs = prefs ?? SharedPreferencesAsync();

  final SharedPreferencesAsync _prefs;

  static const _deviceId = 'device.id';
  static const _lastDeviceSync = 'sync.device.lastSuccess';
  static const _lastDeviceSyncAttempt = 'sync.device.lastAttempt';
  static const _lastSyncError = 'sync.device.lastError';
  static const _backgroundSync = 'sync.background.enabled';
  static const _healthPermissionsRequested = 'health.permissionsRequested';
  static const _units = 'display.units';

  Future<String?> deviceId() => _prefs.getString(_deviceId);
  Future<void> setDeviceId(String id) => _prefs.setString(_deviceId, id);

  Future<DateTime?> lastDeviceSync() async => _date(await _prefs.getString(_lastDeviceSync));
  Future<void> setLastDeviceSync(DateTime value) => _prefs.setString(_lastDeviceSync, value.toUtc().toIso8601String());

  Future<DateTime?> lastDeviceSyncAttempt() async => _date(await _prefs.getString(_lastDeviceSyncAttempt));
  Future<void> setLastDeviceSyncAttempt(DateTime value) =>
      _prefs.setString(_lastDeviceSyncAttempt, value.toUtc().toIso8601String());

  Future<String?> lastSyncError() => _prefs.getString(_lastSyncError);
  Future<void> setLastSyncError(String? message) =>
      message == null ? _prefs.remove(_lastSyncError) : _prefs.setString(_lastSyncError, message);

  Future<bool> backgroundSyncEnabled() async => await _prefs.getBool(_backgroundSync) ?? true;
  Future<void> setBackgroundSyncEnabled(bool value) => _prefs.setBool(_backgroundSync, value);

  Future<bool> healthPermissionsRequested() async => await _prefs.getBool(_healthPermissionsRequested) ?? false;
  Future<void> setHealthPermissionsRequested(bool value) => _prefs.setBool(_healthPermissionsRequested, value);

  Future<String> units() async => await _prefs.getString(_units) ?? 'metric';
  Future<void> setUnits(String value) => _prefs.setString(_units, value);

  /// Clears everything tied to the signed-in account.
  Future<void> clearAccountState() async {
    for (final key in [_lastDeviceSync, _lastDeviceSyncAttempt, _lastSyncError, _deviceId]) {
      await _prefs.remove(key);
    }
  }

  static DateTime? _date(String? value) => value == null ? null : DateTime.tryParse(value);
}
