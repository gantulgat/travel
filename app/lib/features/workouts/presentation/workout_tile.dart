import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../../core/format/formatters.dart';
import '../../health/domain/known_sources.dart';
import '../domain/workout.dart';

class WorkoutTile extends StatelessWidget {
  const WorkoutTile({super.key, required this.workout, this.imperial = false});

  final Workout workout;
  final bool imperial;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final stats = <String>[
      formatDuration(workout.durationSeconds),
      if (workout.distanceMeters != null) formatMetricText('distance', workout.distanceMeters!, imperial: imperial),
      if (workout.energyKcal != null) '${workout.energyKcal!.round()} kcal',
    ];
    return ListTile(
      onTap: () => showModalBottomSheet<void>(
        context: context,
        showDragHandle: true,
        builder: (_) => WorkoutDetailSheet(workout: workout, imperial: imperial),
      ),
      leading: CircleAvatar(
        backgroundColor: theme.colorScheme.secondaryContainer,
        child: Icon(workout.icon, color: theme.colorScheme.onSecondaryContainer),
      ),
      title: Text(workout.title, maxLines: 1, overflow: TextOverflow.ellipsis),
      subtitle: Text('${DateFormat.MMMEd().add_jm().format(workout.startTime.toLocal())}\n${stats.join(' · ')}'),
      isThreeLine: true,
      trailing: Text(
        describeSource(
          workout.sourceApp == null ? workout.sourcePlatform : '${workout.sourcePlatform}:${workout.sourceApp}',
        ),
        style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
      ),
    );
  }
}

class WorkoutDetailSheet extends StatelessWidget {
  const WorkoutDetailSheet({super.key, required this.workout, this.imperial = false});

  final Workout workout;
  final bool imperial;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final rows = <(String, String)>[
      ('Activity', activityLabel(workout.activityType)),
      ('Start', DateFormat.yMMMEd().add_jm().format(workout.startTime.toLocal())),
      ('Duration', formatDuration(workout.durationSeconds)),
      if (workout.distanceMeters != null)
        ('Distance', formatMetricText('distance', workout.distanceMeters!, imperial: imperial)),
      if (workout.distanceMeters != null && workout.distanceMeters! > 0)
        ('Pace', formatPace(workout.distanceMeters!, workout.durationSeconds, imperial: imperial)),
      if (workout.energyKcal != null) ('Energy', '${workout.energyKcal!.round()} kcal'),
      if (workout.avgHeartRate != null) ('Avg heart rate', '${workout.avgHeartRate!.round()} bpm'),
      if (workout.maxHeartRate != null) ('Max heart rate', '${workout.maxHeartRate!.round()} bpm'),
      if (workout.elevationGainMeters != null)
        (
          'Elevation gain',
          imperial
              ? '${(workout.elevationGainMeters! / 0.3048).round()} ft'
              : '${workout.elevationGainMeters!.round()} m',
        ),
      (
        'Source',
        describeSource(
          workout.sourceApp == null ? workout.sourcePlatform : '${workout.sourcePlatform}:${workout.sourceApp}',
        ),
      ),
    ];
    return SafeArea(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(24, 0, 24, 24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(workout.icon, size: 32, color: theme.colorScheme.primary),
                const SizedBox(width: 12),
                Expanded(child: Text(workout.title, style: theme.textTheme.headlineSmall)),
              ],
            ),
            const SizedBox(height: 16),
            for (final (label, value) in rows)
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 6),
                child: Row(
                  children: [
                    Expanded(
                      child: Text(
                        label,
                        style: theme.textTheme.bodyMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                      ),
                    ),
                    Text(value, style: theme.textTheme.bodyLarge?.copyWith(fontWeight: FontWeight.w600)),
                  ],
                ),
              ),
          ],
        ),
      ),
    );
  }
}
