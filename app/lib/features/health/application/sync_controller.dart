import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/providers.dart';
import '../data/device_health_reader.dart';
import 'device_sync_service.dart';

class SyncState {
  const SyncState({
    this.running = false,
    this.lastSync,
    this.lastError,
    this.storeStatus,
    this.connected = false,
    this.lastResult,
  });

  final bool running;
  final DateTime? lastSync;
  final String? lastError;

  /// Availability of Apple Health / Health Connect on this phone (null while loading).
  final DeviceHealthStatus? storeStatus;

  /// The user has granted (or been asked for) access to the on-device store.
  final bool connected;
  final DeviceSyncResult? lastResult;

  SyncState copyWith({
    bool? running,
    DateTime? lastSync,
    String? lastError,
    bool clearError = false,
    DeviceHealthStatus? storeStatus,
    bool? connected,
    DeviceSyncResult? lastResult,
  }) => SyncState(
    running: running ?? this.running,
    lastSync: lastSync ?? this.lastSync,
    lastError: clearError ? null : (lastError ?? this.lastError),
    storeStatus: storeStatus ?? this.storeStatus,
    connected: connected ?? this.connected,
    lastResult: lastResult ?? this.lastResult,
  );
}

final syncControllerProvider = NotifierProvider<SyncController, SyncState>(SyncController.new);

/// UI-facing state of the on-device (Apple Health / Health Connect) sync.
class SyncController extends Notifier<SyncState> {
  /// Bumped after each successful sync so screens can refetch.
  static final dataVersion = NotifierProvider<DataVersion, int>(DataVersion.new);

  @override
  SyncState build() {
    Future.microtask(refreshStatus);
    return const SyncState();
  }

  Future<void> refreshStatus() async {
    final prefs = ref.read(appPreferencesProvider);
    final reader = ref.read(deviceHealthReaderProvider);
    DeviceHealthStatus status;
    try {
      status = await reader.status();
    } catch (_) {
      status = DeviceHealthStatus.unsupported;
    }
    state = state.copyWith(
      storeStatus: status,
      connected: await prefs.healthPermissionsRequested(),
      lastSync: await prefs.lastDeviceSync(),
      lastError: await prefs.lastSyncError(),
    );
  }

  /// Asks for Apple Health / Health Connect read access, then runs a first sync.
  Future<bool> connectDeviceStore() async {
    final reader = ref.read(deviceHealthReaderProvider);
    final granted = await reader.requestAccess();
    await ref.read(appPreferencesProvider).setHealthPermissionsRequested(true);
    state = state.copyWith(connected: true);
    if (granted) await syncNow();
    return granted;
  }

  /// Uploads new on-device data. [history] forces a re-import of that much history.
  Future<DeviceSyncResult?> syncNow({Duration? history}) async {
    if (state.running || !state.connected) return null;
    state = state.copyWith(running: true, clearError: true);
    try {
      final result = await ref.read(deviceSyncServiceProvider).sync(history: history);
      state = state.copyWith(running: false, lastSync: result.to, lastResult: result);
      ref.read(dataVersion.notifier).bump();
      return result;
    } catch (error) {
      state = state.copyWith(running: false, lastError: error.toString());
      return null;
    }
  }
}

/// Monotonic counter; watching it re-runs queries after new data lands.
class DataVersion extends Notifier<int> {
  @override
  int build() => 0;

  void bump() => state++;
}
