import 'package:flutter_test/flutter_test.dart';
import 'package:health/health.dart';
import 'package:mocktail/mocktail.dart';
import 'package:whole_health/core/storage/app_preferences.dart';
import 'package:whole_health/features/health/application/device_sync_service.dart';
import 'package:whole_health/features/health/data/device_health_reader.dart';
import 'package:whole_health/features/health/data/health_api.dart';
import 'package:whole_health/features/health/domain/health_models.dart';

class MockReader extends Mock implements DeviceHealthReader {}

class MockApi extends Mock implements HealthApi {}

class MockPrefs extends Mock implements AppPreferences {}

class FakeIdentity implements DeviceIdentity {
  @override
  Future<({String platform, String? model, String? osVersion, String? appVersion})> describe() async =>
      (platform: 'android', model: 'Pixel 10', osVersion: '17', appVersion: '1.0.0+1');
}

HealthDataPoint steps(DateTime at, int value) => HealthDataPoint(
  uuid: 'u-${at.millisecondsSinceEpoch}',
  value: NumericHealthValue(numericValue: value),
  type: HealthDataType.STEPS,
  unit: HealthDataUnit.COUNT,
  dateFrom: at,
  dateTo: at.add(const Duration(minutes: 10)),
  sourcePlatform: HealthPlatformType.googleHealthConnect,
  sourceDeviceId: 'd',
  sourceId: 'com.sec.android.app.shealth',
  sourceName: 'Samsung Health',
);

void main() {
  late MockReader reader;
  late MockApi api;
  late MockPrefs prefs;
  final now = DateTime.utc(2026, 10, 15, 12);

  setUpAll(() => registerFallbackValue(<SampleUpload>[]));

  setUp(() {
    reader = MockReader();
    api = MockApi();
    prefs = MockPrefs();
    when(() => prefs.deviceId()).thenAnswer((_) async => null);
    when(() => prefs.setDeviceId(any())).thenAnswer((_) async {});
    when(() => prefs.setLastDeviceSync(any())).thenAnswer((_) async {});
    when(() => prefs.setLastDeviceSyncAttempt(any())).thenAnswer((_) async {});
    when(() => prefs.setLastSyncError(any())).thenAnswer((_) async {});
    when(
      () => api.registerDevice(
        id: any(named: 'id'),
        platform: any(named: 'platform'),
        model: any(named: 'model'),
        osVersion: any(named: 'osVersion'),
        appVersion: any(named: 'appVersion'),
      ),
    ).thenAnswer((_) async => 'device-1');
    when(() => api.uploadSamples(any(), deviceId: any(named: 'deviceId')))
        .thenAnswer((inv) async => (inv.positionalArguments.first as List).length);
    when(() => api.uploadWorkouts(any(), deviceId: any(named: 'deviceId'))).thenAnswer((_) async => 0);
  });

  DeviceSyncService service() =>
      DeviceSyncService(api: api, reader: reader, prefs: prefs, identity: FakeIdentity(), now: () => now);

  test('first sync reads the initial window in weekly chunks and records success', () async {
    when(() => prefs.lastDeviceSync()).thenAnswer((_) async => null);
    when(() => reader.read(any(), any()))
        .thenAnswer((inv) async => [steps(inv.positionalArguments.first as DateTime, 100)]);

    final result = await service().sync();

    expect(result.from, now.subtract(const Duration(days: 30)));
    // 30 days in 7-day chunks = 5 reads, each returning one sample.
    verify(() => reader.read(any(), any())).called(5);
    expect(result.samples, 5);
    verify(() => prefs.setDeviceId('device-1')).called(1);
    verify(() => prefs.setLastDeviceSync(now)).called(1);
    verify(() => prefs.setLastSyncError(null)).called(1);
  });

  test('incremental sync re-reads a three day overlap', () async {
    final last = now.subtract(const Duration(hours: 5));
    when(() => prefs.lastDeviceSync()).thenAnswer((_) async => last);
    when(() => reader.read(any(), any())).thenAnswer((_) async => []);

    final result = await service().sync();

    expect(result.from, last.subtract(const Duration(days: 3)));
    verify(() => reader.read(last.subtract(const Duration(days: 3)), now)).called(1);
    verifyNever(() => api.uploadSamples(any(), deviceId: any(named: 'deviceId')));
  });

  test('a sync that reads nothing leaves the cursor so the window is imported later', () async {
    // What a run looks like before the user has granted Apple Health / Health Connect access.
    DateTime? cursor;
    when(() => prefs.lastDeviceSync()).thenAnswer((_) async => cursor);
    when(() => prefs.setLastDeviceSync(any())).thenAnswer((inv) async {
      cursor = inv.positionalArguments.first as DateTime;
    });
    when(() => reader.read(any(), any())).thenAnswer((_) async => []);
    await service().sync();
    expect(cursor, isNull);

    // Access granted: the full initial window is still read.
    when(() => reader.read(any(), any())).thenAnswer((_) async => [steps(now, 1)]);
    final result = await service().sync();
    expect(result.from, now.subtract(DeviceSyncService.initialWindow));
    expect(cursor, now);
  });

  test('a failed upload keeps the cursor and records the error', () async {
    when(() => prefs.lastDeviceSync()).thenAnswer((_) async => now.subtract(const Duration(days: 1)));
    when(() => reader.read(any(), any())).thenAnswer((_) async => [steps(now, 1)]);
    when(() => api.uploadSamples(any(), deviceId: any(named: 'deviceId'))).thenThrow(Exception('offline'));

    await expectLater(service().sync(), throwsException);
    verifyNever(() => prefs.setLastDeviceSync(any()));
    verify(() => prefs.setLastSyncError(any(that: contains('offline')))).called(1);
  });
}
