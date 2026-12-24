import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';

import '../../../core/format/formatters.dart';
import '../../../core/providers.dart';
import '../../dashboard/application/dashboard_providers.dart';
import '../../health/application/sync_controller.dart';
import '../../health/domain/health_models.dart';
import '../../health/domain/known_sources.dart';
import '../../health/domain/metric.dart';
import 'trend_chart.dart';

enum TrendRange {
  week('7D', 7),
  month('30D', 30),
  quarter('90D', 90),
  year('1Y', 365);

  const TrendRange(this.label, this.days);

  final String label;
  final int days;
}

typedef _TrendKey = ({String type, TrendRange range});

final _trendProvider = FutureProvider.autoDispose.family<DailySummary, _TrendKey>((ref, key) {
  ref.watch(SyncController.dataVersion);
  final now = DateTime.now();
  return ref
      .watch(healthApiProvider)
      .dailySummary(
        from: isoDate(now.subtract(Duration(days: key.range.days - 1))),
        to: isoDate(now),
        types: [key.type],
      );
});

class MetricDetailScreen extends ConsumerStatefulWidget {
  const MetricDetailScreen({super.key, required this.type});

  final String type;

  @override
  ConsumerState<MetricDetailScreen> createState() => _MetricDetailScreenState();
}

class _MetricDetailScreenState extends ConsumerState<MetricDetailScreen> {
  TrendRange _range = TrendRange.month;

  @override
  Widget build(BuildContext context) {
    final metric = Metrics.byType(widget.type);
    if (metric == null) {
      return Scaffold(
        appBar: AppBar(),
        body: const Center(child: Text('Unknown metric')),
      );
    }
    final imperial = ref.watch(imperialUnitsProvider);
    final summary = ref.watch(_trendProvider((type: metric.type, range: _range)));
    final today = DateTime.now();
    final from = DateTime(today.year, today.month, today.day).subtract(Duration(days: _range.days - 1));

    return Scaffold(
      appBar: AppBar(title: Text(metric.label)),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
        children: [
          SegmentedButton<TrendRange>(
            segments: [for (final r in TrendRange.values) ButtonSegment(value: r, label: Text(r.label))],
            selected: {_range},
            onSelectionChanged: (selection) => setState(() => _range = selection.first),
          ),
          const SizedBox(height: 16),
          ...summary.when(
            loading: () => const [SizedBox(height: 240, child: Center(child: CircularProgressIndicator()))],
            error: (error, _) => [Padding(padding: const EdgeInsets.all(24), child: Text(error.toString()))],
            data: (data) {
              final series = data.series(metric.type);
              return [
                _Stats(metric: metric, series: series, imperial: imperial),
                const SizedBox(height: 16),
                SizedBox(
                  height: 240,
                  child: TrendChart(
                    metric: metric,
                    series: series,
                    from: from,
                    to: DateTime(today.year, today.month, today.day),
                    imperial: imperial,
                  ),
                ),
                const SizedBox(height: 16),
                if (series.isNotEmpty) Text('Daily values', style: Theme.of(context).textTheme.titleMedium),
                for (final day in series.reversed) _DayRow(metric: metric, day: day, imperial: imperial),
                const SizedBox(height: 16),
                Text(
                  metric.aggregation == Aggregation.sum
                      ? 'When several apps record the same ${metric.label.toLowerCase()}, the day shows one source '
                            '(your preferred one, otherwise the most complete) instead of adding them together.'
                      : 'Readings from all sources are combined.',
                  style: Theme.of(context).textTheme.bodySmall?.copyWith(color: Theme.of(context).colorScheme.outline),
                ),
              ];
            },
          ),
        ],
      ),
    );
  }
}

class _Stats extends StatelessWidget {
  const _Stats({required this.metric, required this.series, required this.imperial});

  final MetricDef metric;
  final List<DailyValue> series;
  final bool imperial;

  @override
  Widget build(BuildContext context) {
    if (series.isEmpty) return const SizedBox.shrink();
    final values = series.map((d) => d.value).toList();
    final average = values.reduce((a, b) => a + b) / values.length;
    final stats = <(String, String)>[
      (
        metric.aggregation == Aggregation.sum ? 'Daily average' : 'Average',
        formatMetricText(metric.type, average, imperial: imperial),
      ),
      if (metric.aggregation == Aggregation.sum)
        ('Total', formatMetricText(metric.type, values.reduce((a, b) => a + b), imperial: imperial))
      else ...[
        ('Low', formatMetricText(metric.type, values.reduce((a, b) => a < b ? a : b), imperial: imperial)),
        ('High', formatMetricText(metric.type, values.reduce((a, b) => a > b ? a : b), imperial: imperial)),
      ],
      ('Days with data', '${series.length}'),
    ];
    final theme = Theme.of(context);
    return Wrap(
      spacing: 24,
      runSpacing: 12,
      children: [
        for (final (label, value) in stats)
          Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(label, style: theme.textTheme.labelMedium?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
              Text(value, style: theme.textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w600)),
            ],
          ),
      ],
    );
  }
}

class _DayRow extends StatelessWidget {
  const _DayRow({required this.metric, required this.day, required this.imperial});

  final MetricDef metric;
  final DailyValue day;
  final bool imperial;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final date = DateFormat.MMMEd().format(DateTime.parse(day.date));
    final range = day.min != null && day.max != null && day.min != day.max && metric.aggregation == Aggregation.avg
        ? ' (${formatMetricText(metric.type, day.min!, imperial: imperial)} – ${formatMetricText(metric.type, day.max!, imperial: imperial)})'
        : '';
    final tile = ListTile(
      contentPadding: EdgeInsets.zero,
      title: Text(date),
      subtitle: Text(describeSource(day.source)),
      trailing: Text(
        '${formatMetricText(metric.type, day.value, imperial: imperial)}$range',
        style: theme.textTheme.titleSmall?.copyWith(fontWeight: FontWeight.w600),
      ),
    );
    if (day.sources.length < 2) return tile;
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      title: tile.title!,
      subtitle: Text('${day.sources.length} sources · showing ${describeSource(day.source)}'),
      trailing: tile.trailing,
      children: [
        for (final s in day.sources)
          ListTile(
            dense: true,
            leading: Icon(s.source == day.source ? Icons.check_circle : Icons.circle_outlined, size: 18),
            title: Text(describeSource(s.source)),
            trailing: Text(formatMetricText(metric.type, s.value, imperial: imperial)),
          ),
      ],
    );
  }
}
