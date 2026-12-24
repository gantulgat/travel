import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../../core/format/formatters.dart';
import '../../health/application/sync_controller.dart';
import '../../health/data/device_health_reader.dart';
import '../../health/domain/known_sources.dart';
import '../../health/domain/metric.dart';
import '../../metrics/presentation/trend_chart.dart';
import '../../workouts/presentation/workout_tile.dart';
import '../application/dashboard_providers.dart';
import 'widgets/metric_widgets.dart';

class DashboardScreen extends ConsumerWidget {
  const DashboardScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final dashboard = ref.watch(dashboardProvider);
    final sync = ref.watch(syncControllerProvider);
    final imperial = ref.watch(imperialUnitsProvider);

    Future<void> refresh() async {
      await ref.read(syncControllerProvider.notifier).syncNow();
      ref.invalidate(dashboardProvider);
      await ref.read(dashboardProvider.future);
    }

    return Scaffold(
      body: RefreshIndicator(
        onRefresh: refresh,
        child: CustomScrollView(
          slivers: [
            SliverAppBar.large(
              title: const Text('Today'),
              actions: [
                IconButton(
                  tooltip: 'Sync now',
                  onPressed: sync.running ? null : refresh,
                  icon: sync.running
                      ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
                      : const Icon(Icons.sync),
                ),
              ],
            ),
            SliverPadding(
              padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
              sliver: SliverList.list(
                children: [
                  _SyncStatusLine(sync: sync),
                  if (!sync.connected && sync.storeStatus != DeviceHealthStatus.unsupported)
                    const _ConnectStoreBanner(),
                  ...dashboard.when(
                    data: (data) => _content(context, data, imperial),
                    loading: () => const [
                      Padding(
                        padding: EdgeInsets.all(48),
                        child: Center(child: CircularProgressIndicator()),
                      ),
                    ],
                    error: (error, _) => [
                      _ErrorCard(message: error.toString(), onRetry: () => ref.invalidate(dashboardProvider)),
                    ],
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  List<Widget> _content(BuildContext context, DashboardData data, bool imperial) {
    void open(String type) => context.push('/metric/$type');
    String? caption(String type) {
      final value = data.todayValue(type);
      return value == null ? null : describeSource(value.source);
    }

    final sleepDay = data.todayValue('sleep_total');
    // Resting HR is computed once a day; fall back to the most recent value.
    final restingHr = data.todayValue('resting_heart_rate')?.value ?? data.latestReading('resting_heart_rate')?.value;
    final hrv = data.todayValue('hrv_sdnn') ?? data.todayValue('hrv_rmssd');
    final weight = data.latestReading('weight');
    final bodyFat = data.latestReading('body_fat_percentage');
    final today = DateTime.parse(data.today);

    return [
      const SectionHeader('Activity'),
      _Grid(
        children: [
          MetricTile(
            metric: Metrics.steps,
            value: data.todayValue('steps')?.value,
            goal: 10000,
            history: lastDays(data.week, 'steps', data.today),
            caption: caption('steps'),
            onTap: () => open('steps'),
          ),
          MetricTile(
            metric: Metrics.activeEnergy,
            value: data.todayValue('active_energy')?.value,
            history: lastDays(data.week, 'active_energy', data.today),
            caption: caption('active_energy'),
            onTap: () => open('active_energy'),
          ),
          MetricTile(
            metric: Metrics.distance,
            value: data.todayValue('distance')?.value,
            imperial: imperial,
            history: lastDays(data.week, 'distance', data.today),
            caption: caption('distance'),
            onTap: () => open('distance'),
          ),
          MetricTile(
            metric: Metrics.exerciseMinutes,
            value: data.todayValue('exercise_minutes')?.value,
            goal: 30,
            history: lastDays(data.week, 'exercise_minutes', data.today),
            caption: caption('exercise_minutes'),
            onTap: () => open('exercise_minutes'),
          ),
        ],
      ),
      const SectionHeader('Sleep'),
      SleepCard(
        total: sleepDay?.value,
        source: sleepDay?.source,
        stages: {
          for (final stage in const ['sleep_deep', 'sleep_light', 'sleep_rem', 'sleep_awake'])
            if (data.todayValue(stage) != null) stage: data.todayValue(stage)!.value,
        },
        onTap: () => open('sleep_total'),
      ),
      const SectionHeader('Heart'),
      _Grid(
        children: [
          MetricTile(
            metric: Metrics.restingHeartRate,
            value: restingHr,
            history: lastDays(data.week, 'resting_heart_rate', data.today),
            onTap: () => open('resting_heart_rate'),
          ),
          MetricTile(
            metric: hrv?.type == 'hrv_rmssd' ? Metrics.hrvRmssd : Metrics.hrvSdnn,
            value: hrv?.value,
            history: lastDays(data.week, hrv?.type ?? 'hrv_sdnn', data.today),
            onTap: () => open(hrv?.type ?? 'hrv_sdnn'),
          ),
        ],
      ),
      SectionHeader(
        'Body',
        action: TextButton.icon(
          onPressed: () => context.push('/scale'),
          icon: const Icon(Icons.bluetooth, size: 18),
          label: const Text('Weigh in'),
        ),
      ),
      Card(
        clipBehavior: Clip.antiAlias,
        child: InkWell(
          onTap: () => open('weight'),
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.end,
                  children: [
                    Expanded(
                      child: _BigReading(
                        label: 'Weight',
                        value: weight == null ? null : formatMetricText('weight', weight.value, imperial: imperial),
                        caption: weight == null
                            ? null
                            : '${formatRelative(weight.time)} · ${describeSource(weight.source)}',
                      ),
                    ),
                    if (bodyFat != null)
                      _BigReading(
                        label: 'Body fat',
                        value: formatMetricText('body_fat_percentage', bodyFat.value),
                        alignEnd: true,
                      ),
                  ],
                ),
                if (data.weightTrend.series('weight').length > 1) ...[
                  const SizedBox(height: 12),
                  SizedBox(
                    height: 80,
                    child: TrendChart(
                      metric: Metrics.weight,
                      series: data.weightTrend.series('weight'),
                      from: today.subtract(const Duration(days: 89)),
                      to: today,
                      imperial: imperial,
                      compact: true,
                    ),
                  ),
                ],
              ],
            ),
          ),
        ),
      ),
      ..._vitals(context, data, imperial),
      SectionHeader(
        'Recent workouts',
        action: TextButton(onPressed: () => context.go('/workouts'), child: const Text('See all')),
      ),
      if (data.recentWorkouts.isEmpty)
        const Card(
          child: ListTile(leading: Icon(Icons.sports), title: Text('No workouts yet')),
        )
      else
        Card(
          child: Column(
            children: [for (final w in data.recentWorkouts) WorkoutTile(workout: w, imperial: imperial)],
          ),
        ),
      const SizedBox(height: 12),
      Text(
        'Updated ${DateFormat.jm().format(DateTime.now())} · values combine every connected source without double counting.',
        textAlign: TextAlign.center,
        style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Theme.of(context).colorScheme.outline),
      ),
    ];
  }

  List<Widget> _vitals(BuildContext context, DashboardData data, bool imperial) {
    final rows = <Widget>[];
    void open(String type) => context.push('/metric/$type');
    final sys = data.latestReading('blood_pressure_systolic');
    final dia = data.latestReading('blood_pressure_diastolic');
    if (sys != null && dia != null) {
      rows.add(
        ReadingRow(
          metric: Metrics.systolic.withLabel('Blood pressure'),
          text: '${sys.value.round()}/${dia.value.round()} mmHg',
          time: sys.time,
          onTap: () => open('blood_pressure_systolic'),
        ),
      );
    }
    for (final type in const ['blood_oxygen', 'blood_glucose', 'body_temperature', 'respiratory_rate', 'vo2_max']) {
      final reading = data.latestReading(type);
      if (reading == null) continue;
      rows.add(
        ReadingRow(
          metric: Metrics.byType(type)!,
          text: formatMetricText(type, reading.value, imperial: imperial),
          time: reading.time,
          onTap: () => open(type),
        ),
      );
    }
    if (rows.isEmpty) return const [];
    return [const SectionHeader('Vitals'), Card(child: Column(children: rows))];
  }
}

extension on MetricDef {
  MetricDef withLabel(String label) => MetricDef(type, label, unit, category, aggregation, icon);
}

class _Grid extends StatelessWidget {
  const _Grid({required this.children});

  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    final rows = <Widget>[];
    for (var i = 0; i < children.length; i += 2) {
      rows.add(
        IntrinsicHeight(
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Expanded(child: children[i]),
              const SizedBox(width: 12),
              Expanded(child: i + 1 < children.length ? children[i + 1] : const SizedBox.shrink()),
            ],
          ),
        ),
      );
      if (i + 2 < children.length) rows.add(const SizedBox(height: 12));
    }
    return Column(children: rows);
  }
}

class _BigReading extends StatelessWidget {
  const _BigReading({required this.label, required this.value, this.caption, this.alignEnd = false});

  final String label;
  final String? value;
  final String? caption;
  final bool alignEnd;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Column(
      crossAxisAlignment: alignEnd ? CrossAxisAlignment.end : CrossAxisAlignment.start,
      children: [
        Text(label, style: theme.textTheme.labelLarge),
        const SizedBox(height: 4),
        Text(value ?? '—', style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700)),
        if (caption != null)
          Text(caption!, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
      ],
    );
  }
}

class _SyncStatusLine extends StatelessWidget {
  const _SyncStatusLine({required this.sync});

  final SyncState sync;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final store = Platform.isIOS ? 'Apple Health' : 'Health Connect';
    final text = sync.running
        ? 'Syncing $store…'
        : sync.lastError != null
        ? 'Last sync failed: ${sync.lastError}'
        : sync.lastSync != null
        ? '$store synced ${formatRelative(sync.lastSync!)}'
        : null;
    if (text == null) return const SizedBox.shrink();
    return Padding(
      padding: const EdgeInsets.only(bottom: 4),
      child: Text(
        text,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: theme.textTheme.bodySmall?.copyWith(
          color: sync.lastError != null ? theme.colorScheme.error : theme.colorScheme.onSurfaceVariant,
        ),
      ),
    );
  }
}

class _ConnectStoreBanner extends ConsumerWidget {
  const _ConnectStoreBanner();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final store = Platform.isIOS ? 'Apple Health' : 'Health Connect';
    final sources = Platform.isIOS
        ? 'Apple Watch, iPhone and apps like Withings, Garmin, Oura or Renpho'
        : 'Samsung Health, Google Fit, Fitbit, Garmin, Withings and more';
    return Card(
      color: Theme.of(context).colorScheme.primaryContainer,
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text('Connect $store', style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 4),
            Text('Bring in data from $sources. Nothing is shared without your permission.'),
            const SizedBox(height: 12),
            FilledButton.icon(
              onPressed: () => context.go('/connections'),
              icon: const Icon(Icons.link),
              label: const Text('Set up connections'),
            ),
          ],
        ),
      ),
    );
  }
}

class _ErrorCard extends StatelessWidget {
  const _ErrorCard({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          children: [
            Icon(Icons.cloud_off, color: Theme.of(context).colorScheme.error),
            const SizedBox(height: 8),
            Text(message, textAlign: TextAlign.center),
            const SizedBox(height: 8),
            OutlinedButton(onPressed: onRetry, child: const Text('Retry')),
          ],
        ),
      ),
    );
  }
}
