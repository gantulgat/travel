import 'package:flutter_test/flutter_test.dart';
import 'package:health/health.dart';
import 'package:whole_health/features/health/data/health_mapping.dart';

HealthDataPoint point(
  HealthDataType type,
  HealthValue value, {
  HealthPlatformType platform = HealthPlatformType.appleHealth,
  DateTime? from,
  DateTime? to,
  String uuid = 'uuid-1',
  String sourceId = 'com.apple.health.ABC',
  HealthDataUnit? unit,
  RecordingMethod recordingMethod = RecordingMethod.automatic,
}) {
  final start = from ?? DateTime.utc(2026, 10, 10, 8);
  return HealthDataPoint(
    uuid: uuid,
    value: value,
    type: type,
    unit: unit ?? dataTypeToUnit[type]!,
    dateFrom: start,
    dateTo: to ?? start,
    sourcePlatform: platform,
    sourceDeviceId: 'device',
    sourceId: sourceId,
    sourceName: 'iPhone',
    recordingMethod: recordingMethod,
  );
}

void main() {
  group('toSamples', () {
    test('maps steps with a type-qualified external id', () {
      final samples = toSamples(
        point(HealthDataType.STEPS, NumericHealthValue(numericValue: 1234), to: DateTime.utc(2026, 10, 10, 9)),
      );
      expect(samples, hasLength(1));
      final json = samples.single.toJson();
      expect(json['type'], 'steps');
      expect(json['value'], 1234);
      expect(json['unit'], 'count');
      expect(json['sourcePlatform'], 'apple_health');
      expect(json['sourceApp'], 'com.apple.health.ABC');
      expect(json['externalId'], 'STEPS:uuid-1');
      expect(json['startTime'], '2026-10-10T08:00:00.000Z');
    });

    test('converts HealthKit percent fractions to percentages', () {
      final ios = toSamples(point(HealthDataType.BODY_FAT_PERCENTAGE, NumericHealthValue(numericValue: 0.215))).single;
      expect(ios.value, closeTo(21.5, 1e-9));
      final android = toSamples(
        point(
          HealthDataType.BLOOD_OXYGEN,
          NumericHealthValue(numericValue: 97),
          platform: HealthPlatformType.googleHealthConnect,
        ),
      ).single;
      expect(android.value, 97);
      expect(android.sourcePlatform, 'health_connect');
    });

    test('treats Android BASAL_ENERGY_BURNED as a metabolic rate', () {
      final ios = toSamples(point(HealthDataType.BASAL_ENERGY_BURNED, NumericHealthValue(numericValue: 60))).single;
      expect((ios.type, ios.unit), ('basal_energy', 'kcal'));
      final android = toSamples(
        point(
          HealthDataType.BASAL_ENERGY_BURNED,
          NumericHealthValue(numericValue: 1650),
          platform: HealthPlatformType.googleHealthConnect,
        ),
      ).single;
      expect((android.type, android.unit), ('basal_metabolic_rate', 'kcal/day'));
    });

    test('derives sleep minutes from the segment duration', () {
      final start = DateTime.utc(2026, 10, 10, 1);
      final sample = toSamples(
        point(
          HealthDataType.SLEEP_DEEP,
          NumericHealthValue(numericValue: 0),
          from: start,
          to: start.add(const Duration(minutes: 95)),
          platform: HealthPlatformType.googleHealthConnect,
          sourceId: 'com.sec.android.app.shealth',
        ),
      ).single;
      expect(sample.type, 'sleep_deep');
      expect(sample.value, 95);
      expect(sample.unit, 'min');
      expect(sample.sourceApp, 'com.sec.android.app.shealth');
    });

    test('maps Health Connect sleep sessions to time in bed', () {
      final start = DateTime.utc(2026, 10, 9, 22);
      final sample = toSamples(
        point(
          HealthDataType.SLEEP_SESSION,
          NumericHealthValue(numericValue: 480),
          from: start,
          to: start.add(const Duration(hours: 8)),
          platform: HealthPlatformType.googleHealthConnect,
        ),
      ).single;
      expect((sample.type, sample.value), ('sleep_in_bed', 480));
    });

    test('keeps blood glucose in its reported unit for server-side conversion', () {
      final sample = toSamples(point(HealthDataType.BLOOD_GLUCOSE, NumericHealthValue(numericValue: 95))).single;
      expect(sample.unit, 'mg/dL');
    });

    test('expands Health Connect nutrition records', () {
      final samples = toSamples(
        point(
          HealthDataType.NUTRITION,
          NutritionHealthValue(calories: 650, protein: 32, carbs: 70, fat: 0),
          platform: HealthPlatformType.googleHealthConnect,
        ),
      );
      expect(samples.map((s) => s.type), ['dietary_energy', 'protein', 'carbohydrates']);
      expect(samples.map((s) => s.externalId).toSet(), hasLength(3));
    });

    test('flags manual entries and drops unmapped types', () {
      final manual = toSamples(
        point(HealthDataType.WEIGHT, NumericHealthValue(numericValue: 70.2), recordingMethod: RecordingMethod.manual),
      ).single;
      expect(manual.metadata, {'recordingMethod': 'manual'});
      expect(toSamples(point(HealthDataType.UV_INDEX, NumericHealthValue(numericValue: 3))), isEmpty);
    });

    test('omits the external id when the platform provides none', () {
      final sample = toSamples(point(HealthDataType.HEART_RATE, NumericHealthValue(numericValue: 61), uuid: '')).single;
      expect(sample.externalId, isNull);
    });
  });

  group('toWorkout', () {
    test('maps activity type, distance and energy', () {
      final start = DateTime.utc(2026, 10, 10, 6);
      final workout = toWorkout(
        point(
          HealthDataType.WORKOUT,
          WorkoutHealthValue(
            workoutActivityType: HealthWorkoutActivityType.RUNNING_TREADMILL,
            totalDistance: 8000,
            totalEnergyBurned: 520,
          ),
          from: start,
          to: start.add(const Duration(minutes: 45)),
        ),
      )!;
      expect(workout.activityType, 'running');
      expect(workout.distanceMeters, 8000);
      expect(workout.energyKcal, 520);
      expect(workout.toJson()['externalId'], 'uuid-1');
    });

    test('maps workout enums onto canonical activity types', () {
      expect(activityTypeFor(HealthWorkoutActivityType.BIKING_STATIONARY), 'cycling');
      expect(activityTypeFor(HealthWorkoutActivityType.TRADITIONAL_STRENGTH_TRAINING), 'strength_training');
      expect(activityTypeFor(HealthWorkoutActivityType.WHEELCHAIR_RUN_PACE), 'wheelchair');
      expect(activityTypeFor(HealthWorkoutActivityType.HIGH_INTENSITY_INTERVAL_TRAINING), 'hiit');
      expect(activityTypeFor(HealthWorkoutActivityType.FISHING), 'other');
    });
  });

  test('readable types respect each platform', () {
    final ios = readableTypes(HealthPlatformType.appleHealth);
    final android = readableTypes(HealthPlatformType.googleHealthConnect);
    expect(
      ios,
      containsAll([HealthDataType.STEPS, HealthDataType.HEART_RATE_VARIABILITY_SDNN, HealthDataType.WORKOUT]),
    );
    expect(ios, isNot(contains(HealthDataType.DISTANCE_DELTA)));
    expect(
      android,
      containsAll([HealthDataType.DISTANCE_DELTA, HealthDataType.SLEEP_SESSION, HealthDataType.NUTRITION]),
    );
    expect(android, isNot(contains(HealthDataType.HEART_RATE_VARIABILITY_SDNN)));
    for (final type in ios) {
      expect(dataTypeKeysIOS, contains(type));
    }
    for (final type in android) {
      expect(dataTypeKeysAndroid, contains(type));
    }
  });
}
