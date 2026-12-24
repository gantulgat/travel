import 'package:health/health.dart';

import '../domain/health_models.dart';

/// Converts Apple Health / Health Connect data points (via the `health` plugin)
/// into the server's canonical metrics. Pure functions — unit tested.

/// Which metric each plugin type feeds, per platform.
///
/// Note the platform-specific cases:
/// * `BASAL_ENERGY_BURNED` is energy burned (kcal) on iOS but Health Connect's
///   BasalMetabolicRateRecord (a rate in kcal/day) on Android.
/// * Health Connect sessions (`SLEEP_SESSION`) are time in bed; stages arrive as
///   separate types.
Map<HealthDataType, String> metricMapFor(HealthPlatformType platform) => {
  HealthDataType.STEPS: 'steps',
  HealthDataType.DISTANCE_WALKING_RUNNING: 'distance',
  HealthDataType.DISTANCE_CYCLING: 'distance',
  HealthDataType.DISTANCE_SWIMMING: 'distance',
  HealthDataType.DISTANCE_DELTA: 'distance',
  HealthDataType.ACTIVE_ENERGY_BURNED: 'active_energy',
  HealthDataType.BASAL_ENERGY_BURNED: platform == HealthPlatformType.appleHealth
      ? 'basal_energy'
      : 'basal_metabolic_rate',
  HealthDataType.FLIGHTS_CLIMBED: 'flights_climbed',
  HealthDataType.EXERCISE_TIME: 'exercise_minutes',
  HealthDataType.HEART_RATE: 'heart_rate',
  HealthDataType.RESTING_HEART_RATE: 'resting_heart_rate',
  HealthDataType.HEART_RATE_VARIABILITY_SDNN: 'hrv_sdnn',
  HealthDataType.HEART_RATE_VARIABILITY_RMSSD: 'hrv_rmssd',
  HealthDataType.WEIGHT: 'weight',
  HealthDataType.BODY_FAT_PERCENTAGE: 'body_fat_percentage',
  HealthDataType.LEAN_BODY_MASS: 'lean_body_mass',
  HealthDataType.BODY_MASS_INDEX: 'bmi',
  HealthDataType.HEIGHT: 'height',
  HealthDataType.BODY_WATER_MASS: 'body_water_mass',
  HealthDataType.BLOOD_PRESSURE_SYSTOLIC: 'blood_pressure_systolic',
  HealthDataType.BLOOD_PRESSURE_DIASTOLIC: 'blood_pressure_diastolic',
  HealthDataType.BLOOD_OXYGEN: 'blood_oxygen',
  HealthDataType.RESPIRATORY_RATE: 'respiratory_rate',
  HealthDataType.BODY_TEMPERATURE: 'body_temperature',
  HealthDataType.BLOOD_GLUCOSE: 'blood_glucose',
  HealthDataType.SLEEP_IN_BED: 'sleep_in_bed',
  HealthDataType.SLEEP_SESSION: 'sleep_in_bed',
  HealthDataType.SLEEP_ASLEEP: 'sleep_asleep',
  HealthDataType.SLEEP_LIGHT: 'sleep_light',
  HealthDataType.SLEEP_DEEP: 'sleep_deep',
  HealthDataType.SLEEP_REM: 'sleep_rem',
  HealthDataType.SLEEP_AWAKE: 'sleep_awake',
  HealthDataType.SLEEP_AWAKE_IN_BED: 'sleep_awake',
  HealthDataType.WATER: 'water',
  HealthDataType.DIETARY_ENERGY_CONSUMED: 'dietary_energy',
  HealthDataType.DIETARY_PROTEIN_CONSUMED: 'protein',
  HealthDataType.DIETARY_CARBS_CONSUMED: 'carbohydrates',
  HealthDataType.DIETARY_FATS_CONSUMED: 'fat',
  HealthDataType.MINDFULNESS: 'mindfulness',
};

/// Every plugin type the app reads on this platform (metrics + workouts + nutrition).
List<HealthDataType> readableTypes(HealthPlatformType platform) {
  final supported = platform == HealthPlatformType.appleHealth ? dataTypeKeysIOS : dataTypeKeysAndroid;
  return [
    ...metricMapFor(platform).keys.where(supported.contains),
    HealthDataType.WORKOUT,
    if (platform == HealthPlatformType.googleHealthConnect) HealthDataType.NUTRITION,
  ];
}

String sourcePlatformName(HealthPlatformType platform) =>
    platform == HealthPlatformType.appleHealth ? 'apple_health' : 'health_connect';

/// Maps one data point to zero or more samples (nutrition records expand into several).
List<SampleUpload> toSamples(HealthDataPoint point) {
  if (point.type == HealthDataType.WORKOUT) return const [];
  final platform = sourcePlatformName(point.sourcePlatform);
  final sourceApp = point.sourceId.isNotEmpty
      ? point.sourceId
      : (point.sourceName.isNotEmpty ? point.sourceName : null);
  final device = point.deviceModel ?? (point.sourceName.isNotEmpty ? point.sourceName : null);
  final idBase = point.uuid.isNotEmpty ? point.uuid : null;
  final metadata = point.recordingMethod == RecordingMethod.manual ? {'recordingMethod': 'manual'} : null;

  SampleUpload make(String type, double value, String unit, {String? idSuffix}) => SampleUpload(
    type: type,
    value: value,
    unit: unit,
    startTime: point.dateFrom,
    endTime: point.dateTo.isBefore(point.dateFrom) ? point.dateFrom : point.dateTo,
    sourcePlatform: platform,
    sourceApp: sourceApp,
    sourceDevice: device,
    // One native record can surface as several plugin types (e.g. sleep stages of a
    // session share its id), so the type is part of the idempotency key.
    externalId: idBase == null ? null : '${idSuffix ?? point.type.name}:$idBase',
    metadata: metadata,
  );

  final value = point.value;
  if (point.type == HealthDataType.NUTRITION && value is NutritionHealthValue) {
    return [
      if (value.calories != null && value.calories! > 0)
        make('dietary_energy', value.calories!, 'kcal', idSuffix: 'nutrition.energy'),
      if (value.protein != null && value.protein! > 0)
        make('protein', value.protein!, 'g', idSuffix: 'nutrition.protein'),
      if (value.carbs != null && value.carbs! > 0)
        make('carbohydrates', value.carbs!, 'g', idSuffix: 'nutrition.carbs'),
      if (value.fat != null && value.fat! > 0) make('fat', value.fat!, 'g', idSuffix: 'nutrition.fat'),
    ];
  }

  final metric = metricMapFor(point.sourcePlatform)[point.type];
  if (metric == null || value is! NumericHealthValue) return const [];
  final converted = _convert(metric, point, value.numericValue.toDouble());
  if (converted == null) return const [];
  return [make(metric, converted.$1, converted.$2)];
}

/// Returns (value, unit) in the server's canonical unit, or null to drop the point.
(double, String)? _convert(String metric, HealthDataPoint point, double raw) {
  if (!raw.isFinite) return null;
  switch (metric) {
    case 'body_fat_percentage':
    case 'blood_oxygen':
      // HealthKit reports HKUnit.percent() as a fraction (0.21); Health Connect as 21.
      return (raw <= 1.0 ? raw * 100 : raw, '%');
    case 'blood_glucose':
      return (raw, point.unit == HealthDataUnit.MILLIMOLES_PER_LITER ? 'mmol/L' : 'mg/dL');
    case 'sleep_in_bed':
    case 'sleep_asleep':
    case 'sleep_light':
    case 'sleep_deep':
    case 'sleep_rem':
    case 'sleep_awake':
    case 'mindfulness':
      final minutes = point.dateTo.difference(point.dateFrom).inSeconds / 60;
      return minutes > 0 ? (minutes, 'min') : null;
    case 'exercise_minutes':
      return (raw, 'min');
    case 'steps':
    case 'flights_climbed':
      return (raw, 'count');
    case 'distance':
    case 'height':
      return (raw, 'm');
    case 'active_energy':
    case 'basal_energy':
      return (raw, 'kcal');
    case 'basal_metabolic_rate':
      return (raw, 'kcal/day');
    case 'heart_rate':
    case 'resting_heart_rate':
      return (raw, 'bpm');
    case 'hrv_sdnn':
    case 'hrv_rmssd':
      return (raw, 'ms');
    case 'weight':
    case 'lean_body_mass':
    case 'body_water_mass':
      return (raw, 'kg');
    case 'bmi':
      return (raw, 'kg/m2');
    case 'blood_pressure_systolic':
    case 'blood_pressure_diastolic':
      return (raw, 'mmHg');
    case 'respiratory_rate':
      return (raw, 'breaths/min');
    case 'body_temperature':
      return (raw, 'degC');
    case 'water':
      return (raw, 'L');
    case 'dietary_energy':
      return (raw, 'kcal');
    case 'protein':
    case 'carbohydrates':
    case 'fat':
      return (raw, 'g');
  }
  return null;
}

WorkoutUpload? toWorkout(HealthDataPoint point) {
  final value = point.value;
  if (point.type != HealthDataType.WORKOUT || value is! WorkoutHealthValue || point.uuid.isEmpty) return null;
  final distance = point.workoutSummary?.totalDistance ?? value.totalDistance;
  final energy = point.workoutSummary?.totalEnergyBurned ?? value.totalEnergyBurned;
  return WorkoutUpload(
    sourcePlatform: sourcePlatformName(point.sourcePlatform),
    sourceApp: point.sourceId.isNotEmpty ? point.sourceId : null,
    externalId: point.uuid,
    activityType: activityTypeFor(value.workoutActivityType),
    startTime: point.dateFrom,
    endTime: point.dateTo,
    distanceMeters: distance != null && distance > 0 ? distance.toDouble() : null,
    energyKcal: energy != null && energy > 0 ? energy.toDouble() : null,
    metadata: {
      'workoutType': value.workoutActivityType.name,
      if (value.totalSteps != null) 'steps': value.totalSteps,
      if (point.sourceName.isNotEmpty) 'sourceName': point.sourceName,
    },
  );
}

/// Maps the plugin's workout enum onto the server's canonical activity types.
String activityTypeFor(HealthWorkoutActivityType type) {
  final name = type.name;
  const rules = <(Pattern, String)>[
    ('WHEELCHAIR', 'wheelchair'),
    ('RUNNING', 'running'),
    ('WALKING', 'walking'),
    ('HIKING', 'hiking'),
    ('SNOWSHOEING', 'hiking'),
    ('BIKING', 'cycling'),
    ('CYCLING', 'cycling'),
    ('SWIMMING', 'swimming'),
    ('ROWING', 'rowing'),
    ('ELLIPTICAL', 'elliptical'),
    ('STAIR', 'stair_climbing'),
    ('STEP_TRAINING', 'stair_climbing'),
    ('STRENGTH', 'strength_training'),
    ('WEIGHTLIFTING', 'strength_training'),
    ('CALISTHENICS', 'strength_training'),
    ('CORE_TRAINING', 'strength_training'),
    ('HIGH_INTENSITY', 'hiit'),
    ('CROSS_TRAINING', 'hiit'),
    ('MIXED_CARDIO', 'hiit'),
    ('JUMP_ROPE', 'hiit'),
    ('YOGA', 'yoga'),
    ('PILATES', 'pilates'),
    ('BARRE', 'pilates'),
    ('SKIING', 'skiing'),
    ('SNOWBOARDING', 'snowboarding'),
    ('SKATING', 'skating'),
    ('PADDLE', 'paddling'),
    ('SURFING', 'surfing'),
    ('CLIMBING', 'climbing'),
    ('TENNIS', 'racquet_sports'),
    ('BADMINTON', 'racquet_sports'),
    ('SQUASH', 'racquet_sports'),
    ('RACQUETBALL', 'racquet_sports'),
    ('PICKLEBALL', 'racquet_sports'),
    ('SOCCER', 'team_sports'),
    ('FOOTBALL', 'team_sports'),
    ('BASKETBALL', 'team_sports'),
    ('VOLLEYBALL', 'team_sports'),
    ('HOCKEY', 'team_sports'),
    ('RUGBY', 'team_sports'),
    ('BASEBALL', 'team_sports'),
    ('SOFTBALL', 'team_sports'),
    ('CRICKET', 'team_sports'),
    ('HANDBALL', 'team_sports'),
    ('LACROSSE', 'team_sports'),
    ('WATER_POLO', 'team_sports'),
    ('GOLF', 'golf'),
    ('DANC', 'dance'),
    ('MARTIAL', 'martial_arts'),
    ('BOXING', 'martial_arts'),
    ('KICKBOXING', 'martial_arts'),
    ('WRESTLING', 'martial_arts'),
    ('TAI_CHI', 'martial_arts'),
    ('FENCING', 'martial_arts'),
  ];
  for (final (pattern, activity) in rules) {
    if (name.contains(pattern)) return activity;
  }
  return 'other';
}
