import 'package:flutter/material.dart';

enum MetricCategory { activity, heart, body, vitals, sleep, nutrition, mindfulness }

enum Aggregation { sum, avg, last }

/// Client-side mirror of the server's metric catalogue (server/src/health/metrics.ts).
class MetricDef {
  const MetricDef(this.type, this.label, this.unit, this.category, this.aggregation, this.icon);

  final String type;
  final String label;

  /// Canonical unit used on the wire.
  final String unit;
  final MetricCategory category;
  final Aggregation aggregation;
  final IconData icon;
}

class Metrics {
  static const steps = MetricDef(
    'steps',
    'Steps',
    'count',
    MetricCategory.activity,
    Aggregation.sum,
    Icons.directions_walk,
  );
  static const distance = MetricDef('distance', 'Distance', 'm', MetricCategory.activity, Aggregation.sum, Icons.route);
  static const activeEnergy = MetricDef(
    'active_energy',
    'Active energy',
    'kcal',
    MetricCategory.activity,
    Aggregation.sum,
    Icons.local_fire_department,
  );
  static const basalEnergy = MetricDef(
    'basal_energy',
    'Resting energy',
    'kcal',
    MetricCategory.activity,
    Aggregation.sum,
    Icons.bolt,
  );
  static const flightsClimbed = MetricDef(
    'flights_climbed',
    'Floors climbed',
    'count',
    MetricCategory.activity,
    Aggregation.sum,
    Icons.stairs,
  );
  static const exerciseMinutes = MetricDef(
    'exercise_minutes',
    'Exercise',
    'min',
    MetricCategory.activity,
    Aggregation.sum,
    Icons.timer,
  );

  static const heartRate = MetricDef(
    'heart_rate',
    'Heart rate',
    'bpm',
    MetricCategory.heart,
    Aggregation.avg,
    Icons.favorite,
  );
  static const restingHeartRate = MetricDef(
    'resting_heart_rate',
    'Resting heart rate',
    'bpm',
    MetricCategory.heart,
    Aggregation.avg,
    Icons.favorite_border,
  );
  static const hrvSdnn = MetricDef(
    'hrv_sdnn',
    'HRV (SDNN)',
    'ms',
    MetricCategory.heart,
    Aggregation.avg,
    Icons.monitor_heart,
  );
  static const hrvRmssd = MetricDef(
    'hrv_rmssd',
    'HRV (RMSSD)',
    'ms',
    MetricCategory.heart,
    Aggregation.avg,
    Icons.monitor_heart,
  );

  static const weight = MetricDef(
    'weight',
    'Weight',
    'kg',
    MetricCategory.body,
    Aggregation.last,
    Icons.monitor_weight,
  );
  static const bodyFat = MetricDef(
    'body_fat_percentage',
    'Body fat',
    '%',
    MetricCategory.body,
    Aggregation.last,
    Icons.pie_chart_outline,
  );
  static const leanBodyMass = MetricDef(
    'lean_body_mass',
    'Lean body mass',
    'kg',
    MetricCategory.body,
    Aggregation.last,
    Icons.accessibility_new,
  );
  static const muscleMass = MetricDef(
    'muscle_mass',
    'Muscle mass',
    'kg',
    MetricCategory.body,
    Aggregation.last,
    Icons.fitness_center,
  );
  static const boneMass = MetricDef(
    'bone_mass',
    'Bone mass',
    'kg',
    MetricCategory.body,
    Aggregation.last,
    Icons.straighten,
  );
  static const bodyWater = MetricDef(
    'body_water_mass',
    'Body water',
    'kg',
    MetricCategory.body,
    Aggregation.last,
    Icons.water_drop,
  );
  static const visceralFat = MetricDef(
    'visceral_fat',
    'Visceral fat',
    'index',
    MetricCategory.body,
    Aggregation.last,
    Icons.donut_small,
  );
  static const bmi = MetricDef('bmi', 'BMI', 'kg/m2', MetricCategory.body, Aggregation.last, Icons.calculate);
  static const height = MetricDef('height', 'Height', 'm', MetricCategory.body, Aggregation.last, Icons.height);
  static const basalMetabolicRate = MetricDef(
    'basal_metabolic_rate',
    'Basal metabolic rate',
    'kcal/day',
    MetricCategory.body,
    Aggregation.last,
    Icons.speed,
  );

  static const systolic = MetricDef(
    'blood_pressure_systolic',
    'Systolic BP',
    'mmHg',
    MetricCategory.vitals,
    Aggregation.avg,
    Icons.bloodtype,
  );
  static const diastolic = MetricDef(
    'blood_pressure_diastolic',
    'Diastolic BP',
    'mmHg',
    MetricCategory.vitals,
    Aggregation.avg,
    Icons.bloodtype,
  );
  static const bloodOxygen = MetricDef(
    'blood_oxygen',
    'Blood oxygen',
    '%',
    MetricCategory.vitals,
    Aggregation.avg,
    Icons.air,
  );
  static const respiratoryRate = MetricDef(
    'respiratory_rate',
    'Respiratory rate',
    'breaths/min',
    MetricCategory.vitals,
    Aggregation.avg,
    Icons.air,
  );
  static const bodyTemperature = MetricDef(
    'body_temperature',
    'Body temperature',
    'degC',
    MetricCategory.vitals,
    Aggregation.avg,
    Icons.thermostat,
  );
  static const bloodGlucose = MetricDef(
    'blood_glucose',
    'Blood glucose',
    'mmol/L',
    MetricCategory.vitals,
    Aggregation.avg,
    Icons.water_drop_outlined,
  );
  static const vo2Max = MetricDef(
    'vo2_max',
    'VO₂ max',
    'mL/kg/min',
    MetricCategory.vitals,
    Aggregation.last,
    Icons.directions_run,
  );

  static const sleepInBed = MetricDef(
    'sleep_in_bed',
    'In bed',
    'min',
    MetricCategory.sleep,
    Aggregation.sum,
    Icons.bed,
  );
  static const sleepAsleep = MetricDef(
    'sleep_asleep',
    'Asleep',
    'min',
    MetricCategory.sleep,
    Aggregation.sum,
    Icons.bedtime,
  );
  static const sleepLight = MetricDef(
    'sleep_light',
    'Light sleep',
    'min',
    MetricCategory.sleep,
    Aggregation.sum,
    Icons.bedtime,
  );
  static const sleepDeep = MetricDef(
    'sleep_deep',
    'Deep sleep',
    'min',
    MetricCategory.sleep,
    Aggregation.sum,
    Icons.bedtime,
  );
  static const sleepRem = MetricDef(
    'sleep_rem',
    'REM sleep',
    'min',
    MetricCategory.sleep,
    Aggregation.sum,
    Icons.bedtime,
  );
  static const sleepAwake = MetricDef(
    'sleep_awake',
    'Awake',
    'min',
    MetricCategory.sleep,
    Aggregation.sum,
    Icons.visibility,
  );

  /// Derived on the server: asleep + light + deep + REM.
  static const sleepTotal = MetricDef(
    'sleep_total',
    'Sleep',
    'min',
    MetricCategory.sleep,
    Aggregation.sum,
    Icons.bedtime,
  );

  static const water = MetricDef('water', 'Water', 'L', MetricCategory.nutrition, Aggregation.sum, Icons.local_drink);
  static const dietaryEnergy = MetricDef(
    'dietary_energy',
    'Calories eaten',
    'kcal',
    MetricCategory.nutrition,
    Aggregation.sum,
    Icons.restaurant,
  );
  static const protein = MetricDef('protein', 'Protein', 'g', MetricCategory.nutrition, Aggregation.sum, Icons.egg);
  static const carbohydrates = MetricDef(
    'carbohydrates',
    'Carbohydrates',
    'g',
    MetricCategory.nutrition,
    Aggregation.sum,
    Icons.bakery_dining,
  );
  static const fat = MetricDef('fat', 'Fat', 'g', MetricCategory.nutrition, Aggregation.sum, Icons.opacity);

  static const mindfulness = MetricDef(
    'mindfulness',
    'Mindful minutes',
    'min',
    MetricCategory.mindfulness,
    Aggregation.sum,
    Icons.self_improvement,
  );

  static const all = <MetricDef>[
    steps, distance, activeEnergy, basalEnergy, flightsClimbed, exerciseMinutes, //
    heartRate, restingHeartRate, hrvSdnn, hrvRmssd, //
    weight, bodyFat, leanBodyMass, muscleMass, boneMass, bodyWater, visceralFat, bmi, height, basalMetabolicRate, //
    systolic, diastolic, bloodOxygen, respiratoryRate, bodyTemperature, bloodGlucose, vo2Max, //
    sleepTotal, sleepInBed, sleepAsleep, sleepLight, sleepDeep, sleepRem, sleepAwake, //
    water, dietaryEnergy, protein, carbohydrates, fat, //
    mindfulness,
  ];

  static final Map<String, MetricDef> _byType = {for (final metric in all) metric.type: metric};

  static MetricDef? byType(String type) => _byType[type];
}
