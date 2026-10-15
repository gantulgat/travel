/**
 * Canonical metric catalogue. Every sample stored on the server uses one of these
 * types and its canonical unit; clients and provider adapters convert on the way in.
 */

export type Aggregation = 'sum' | 'avg' | 'last';
export type MetricCategory = 'activity' | 'heart' | 'body' | 'vitals' | 'sleep' | 'nutrition' | 'mindfulness';

export interface MetricDefinition {
  type: string;
  label: string;
  unit: string;
  category: MetricCategory;
  /** How samples combine into a daily value. */
  aggregation: Aggregation;
  /** Attribute samples to the day they end (sleep) instead of the day they start. */
  attributeToEndDay?: boolean;
  /** Plausible range; values outside are rejected as corrupt. */
  min: number;
  max: number;
}

const m = (def: MetricDefinition): MetricDefinition => def;

export const METRICS: readonly MetricDefinition[] = [
  // Activity
  m({
    type: 'steps',
    label: 'Steps',
    unit: 'count',
    category: 'activity',
    aggregation: 'sum',
    min: 0,
    max: 200_000,
  }),
  m({
    type: 'distance',
    label: 'Distance',
    unit: 'm',
    category: 'activity',
    aggregation: 'sum',
    min: 0,
    max: 1_000_000,
  }),
  m({
    type: 'active_energy',
    label: 'Active energy',
    unit: 'kcal',
    category: 'activity',
    aggregation: 'sum',
    min: 0,
    max: 20_000,
  }),
  m({
    type: 'basal_energy',
    label: 'Resting energy',
    unit: 'kcal',
    category: 'activity',
    aggregation: 'sum',
    min: 0,
    max: 10_000,
  }),
  m({
    type: 'flights_climbed',
    label: 'Floors climbed',
    unit: 'count',
    category: 'activity',
    aggregation: 'sum',
    min: 0,
    max: 5_000,
  }),
  m({
    type: 'exercise_minutes',
    label: 'Exercise minutes',
    unit: 'min',
    category: 'activity',
    aggregation: 'sum',
    min: 0,
    max: 1_440,
  }),
  // Heart
  m({
    type: 'heart_rate',
    label: 'Heart rate',
    unit: 'bpm',
    category: 'heart',
    aggregation: 'avg',
    min: 20,
    max: 260,
  }),
  m({
    type: 'resting_heart_rate',
    label: 'Resting heart rate',
    unit: 'bpm',
    category: 'heart',
    aggregation: 'avg',
    min: 20,
    max: 200,
  }),
  m({
    type: 'hrv_sdnn',
    label: 'HRV (SDNN)',
    unit: 'ms',
    category: 'heart',
    aggregation: 'avg',
    min: 0,
    max: 500,
  }),
  m({
    type: 'hrv_rmssd',
    label: 'HRV (RMSSD)',
    unit: 'ms',
    category: 'heart',
    aggregation: 'avg',
    min: 0,
    max: 500,
  }),
  // Body composition (smart scales)
  m({ type: 'weight', label: 'Weight', unit: 'kg', category: 'body', aggregation: 'last', min: 1, max: 650 }),
  m({
    type: 'body_fat_percentage',
    label: 'Body fat',
    unit: '%',
    category: 'body',
    aggregation: 'last',
    min: 1,
    max: 80,
  }),
  m({
    type: 'lean_body_mass',
    label: 'Lean body mass',
    unit: 'kg',
    category: 'body',
    aggregation: 'last',
    min: 1,
    max: 300,
  }),
  m({
    type: 'muscle_mass',
    label: 'Muscle mass',
    unit: 'kg',
    category: 'body',
    aggregation: 'last',
    min: 1,
    max: 300,
  }),
  m({
    type: 'bone_mass',
    label: 'Bone mass',
    unit: 'kg',
    category: 'body',
    aggregation: 'last',
    min: 0.1,
    max: 20,
  }),
  m({
    type: 'body_water_mass',
    label: 'Body water',
    unit: 'kg',
    category: 'body',
    aggregation: 'last',
    min: 1,
    max: 300,
  }),
  m({
    type: 'visceral_fat',
    label: 'Visceral fat',
    unit: 'index',
    category: 'body',
    aggregation: 'last',
    min: 0,
    max: 60,
  }),
  m({ type: 'bmi', label: 'BMI', unit: 'kg/m2', category: 'body', aggregation: 'last', min: 5, max: 150 }),
  m({
    type: 'height',
    label: 'Height',
    unit: 'm',
    category: 'body',
    aggregation: 'last',
    min: 0.3,
    max: 2.8,
  }),
  m({
    type: 'basal_metabolic_rate',
    label: 'Basal metabolic rate',
    unit: 'kcal/day',
    category: 'body',
    aggregation: 'last',
    min: 300,
    max: 10_000,
  }),
  // Vitals
  m({
    type: 'blood_pressure_systolic',
    label: 'Systolic BP',
    unit: 'mmHg',
    category: 'vitals',
    aggregation: 'avg',
    min: 40,
    max: 300,
  }),
  m({
    type: 'blood_pressure_diastolic',
    label: 'Diastolic BP',
    unit: 'mmHg',
    category: 'vitals',
    aggregation: 'avg',
    min: 20,
    max: 200,
  }),
  m({
    type: 'blood_oxygen',
    label: 'Blood oxygen',
    unit: '%',
    category: 'vitals',
    aggregation: 'avg',
    min: 50,
    max: 100,
  }),
  m({
    type: 'respiratory_rate',
    label: 'Respiratory rate',
    unit: 'breaths/min',
    category: 'vitals',
    aggregation: 'avg',
    min: 1,
    max: 80,
  }),
  m({
    type: 'body_temperature',
    label: 'Body temperature',
    unit: 'degC',
    category: 'vitals',
    aggregation: 'avg',
    min: 25,
    max: 45,
  }),
  m({
    type: 'blood_glucose',
    label: 'Blood glucose',
    unit: 'mmol/L',
    category: 'vitals',
    aggregation: 'avg',
    min: 0.5,
    max: 50,
  }),
  m({
    type: 'vo2_max',
    label: 'VO2 max',
    unit: 'mL/kg/min',
    category: 'vitals',
    aggregation: 'last',
    min: 5,
    max: 100,
  }),
  // Sleep: one sample per stage segment, value = minutes.
  m({
    type: 'sleep_in_bed',
    label: 'In bed',
    unit: 'min',
    category: 'sleep',
    aggregation: 'sum',
    attributeToEndDay: true,
    min: 0,
    max: 1_440,
  }),
  m({
    type: 'sleep_asleep',
    label: 'Asleep (unspecified stage)',
    unit: 'min',
    category: 'sleep',
    aggregation: 'sum',
    attributeToEndDay: true,
    min: 0,
    max: 1_440,
  }),
  m({
    type: 'sleep_light',
    label: 'Light sleep',
    unit: 'min',
    category: 'sleep',
    aggregation: 'sum',
    attributeToEndDay: true,
    min: 0,
    max: 1_440,
  }),
  m({
    type: 'sleep_deep',
    label: 'Deep sleep',
    unit: 'min',
    category: 'sleep',
    aggregation: 'sum',
    attributeToEndDay: true,
    min: 0,
    max: 1_440,
  }),
  m({
    type: 'sleep_rem',
    label: 'REM sleep',
    unit: 'min',
    category: 'sleep',
    aggregation: 'sum',
    attributeToEndDay: true,
    min: 0,
    max: 1_440,
  }),
  m({
    type: 'sleep_awake',
    label: 'Awake in bed',
    unit: 'min',
    category: 'sleep',
    aggregation: 'sum',
    attributeToEndDay: true,
    min: 0,
    max: 1_440,
  }),
  // Nutrition & hydration
  m({ type: 'water', label: 'Water', unit: 'L', category: 'nutrition', aggregation: 'sum', min: 0, max: 20 }),
  m({
    type: 'dietary_energy',
    label: 'Calories eaten',
    unit: 'kcal',
    category: 'nutrition',
    aggregation: 'sum',
    min: 0,
    max: 20_000,
  }),
  m({
    type: 'protein',
    label: 'Protein',
    unit: 'g',
    category: 'nutrition',
    aggregation: 'sum',
    min: 0,
    max: 2_000,
  }),
  m({
    type: 'carbohydrates',
    label: 'Carbohydrates',
    unit: 'g',
    category: 'nutrition',
    aggregation: 'sum',
    min: 0,
    max: 5_000,
  }),
  m({ type: 'fat', label: 'Fat', unit: 'g', category: 'nutrition', aggregation: 'sum', min: 0, max: 2_000 }),
  // Mindfulness
  m({
    type: 'mindfulness',
    label: 'Mindful minutes',
    unit: 'min',
    category: 'mindfulness',
    aggregation: 'sum',
    min: 0,
    max: 1_440,
  }),
];

/** Metrics computed from other metrics in daily summaries. */
export const DERIVED_METRICS = {
  sleep_total: {
    type: 'sleep_total',
    label: 'Total sleep',
    unit: 'min',
    category: 'sleep' as const,
    aggregation: 'sum' as const,
    components: ['sleep_asleep', 'sleep_light', 'sleep_deep', 'sleep_rem'],
  },
} as const;

export const METRIC_BY_TYPE: ReadonlyMap<string, MetricDefinition> = new Map(
  METRICS.map((metric) => [metric.type, metric]),
);

export const SOURCE_PLATFORMS = [
  'apple_health',
  'health_connect',
  'strava',
  'withings',
  'google_health',
  'ble_scale',
  'manual',
] as const;
export type SourcePlatform = (typeof SOURCE_PLATFORMS)[number];

type Converter = (value: number) => number;

/** Accepted alternative units, converted to the canonical unit on ingest. */
const CONVERSIONS: Record<string, Record<string, Converter>> = {
  kg: { lb: (v) => v * 0.45359237, g: (v) => v / 1000 },
  m: { km: (v) => v * 1000, mi: (v) => v * 1609.344, ft: (v) => v * 0.3048, cm: (v) => v / 100 },
  kcal: { kJ: (v) => v / 4.184, cal: (v) => v / 1000 },
  degC: { degF: (v) => ((v - 32) * 5) / 9 },
  'mmol/L': { 'mg/dL': (v) => v / 18.0182 },
  min: { s: (v) => v / 60, h: (v) => v * 60 },
  L: { mL: (v) => v / 1000, fl_oz_us: (v) => v * 0.0295735 },
  '%': { fraction: (v) => v * 100 },
};

export function toCanonicalUnit(metric: MetricDefinition, value: number, unit: string): number | null {
  if (unit === metric.unit) return value;
  const convert = CONVERSIONS[metric.unit]?.[unit];
  return convert ? convert(value) : null;
}
