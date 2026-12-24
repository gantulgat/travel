import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/format/formatters.dart';
import '../../../core/providers.dart';
import '../../auth/domain/user_profile.dart';
import '../../health/application/sync_controller.dart';
import '../../health/domain/health_models.dart';
import '../../workouts/domain/workout.dart';

/// Signed-in user's profile (units, linked sign-ins). Refetched after edits.
final profileProvider = FutureProvider<UserProfile>((ref) => ref.watch(accountApiProvider).profile());

/// Whether to show imperial units; defaults to metric while the profile loads.
final imperialUnitsProvider = Provider<bool>((ref) => ref.watch(profileProvider).value?.imperial ?? false);

class DashboardData {
  const DashboardData({
    required this.today,
    required this.week,
    required this.weightTrend,
    required this.latest,
    required this.recentWorkouts,
  });

  final String today;
  final DailySummary week;
  final DailySummary weightTrend;
  final List<LatestReading> latest;
  final List<Workout> recentWorkouts;

  DailyValue? todayValue(String type) => week.value(type, today);

  LatestReading? latestReading(String type) {
    for (final reading in latest) {
      if (reading.type == type) return reading;
    }
    return null;
  }
}

const weekTypes = [
  'steps',
  'distance',
  'active_energy',
  'exercise_minutes',
  'flights_climbed',
  'sleep_total',
  'sleep_deep',
  'sleep_light',
  'sleep_rem',
  'sleep_awake',
  'sleep_in_bed',
  'heart_rate',
  'resting_heart_rate',
  'hrv_sdnn',
  'hrv_rmssd',
  'water',
  'mindfulness',
];

const latestTypes = [
  'weight',
  'body_fat_percentage',
  'muscle_mass',
  'bmi',
  'blood_pressure_systolic',
  'blood_pressure_diastolic',
  'blood_oxygen',
  'blood_glucose',
  'body_temperature',
  'respiratory_rate',
  'vo2_max',
  'resting_heart_rate',
];

final dashboardProvider = FutureProvider.autoDispose<DashboardData>((ref) async {
  ref.watch(SyncController.dataVersion);
  final health = ref.watch(healthApiProvider);
  final now = DateTime.now();
  final today = isoDate(now);
  final results = await Future.wait([
    health.dailySummary(from: isoDate(now.subtract(const Duration(days: 6))), to: today, types: weekTypes),
    health.dailySummary(from: isoDate(now.subtract(const Duration(days: 89))), to: today, types: const ['weight']),
    health.latest(latestTypes),
    ref.watch(workoutsApiProvider).list(limit: 3),
  ]);
  return DashboardData(
    today: today,
    week: results[0] as DailySummary,
    weightTrend: results[1] as DailySummary,
    latest: results[2] as List<LatestReading>,
    recentWorkouts: (results[3] as WorkoutsPage).items,
  );
});
