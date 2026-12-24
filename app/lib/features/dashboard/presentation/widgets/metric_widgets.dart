import 'package:flutter/material.dart';

import '../../../../core/format/formatters.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../health/domain/health_models.dart';
import '../../../health/domain/known_sources.dart';
import '../../../health/domain/metric.dart';

class SectionHeader extends StatelessWidget {
  const SectionHeader(this.title, {super.key, this.action});

  final String title;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 24, 4, 8),
      child: Row(
        children: [
          Expanded(
            child: Text(title, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
          ),
          ?action,
        ],
      ),
    );
  }
}

/// Card showing one metric's current value, with an optional 7-day mini chart.
class MetricTile extends StatelessWidget {
  const MetricTile({
    super.key,
    required this.metric,
    required this.value,
    this.caption,
    this.history = const [],
    this.goal,
    this.imperial = false,
    this.onTap,
  });

  final MetricDef metric;
  final double? value;
  final String? caption;

  /// Oldest → newest daily values; null = no data that day.
  final List<double?> history;
  final double? goal;
  final bool imperial;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final color = AppTheme.categoryColor(metric.category, theme.brightness);
    final display = value == null ? null : formatMetric(metric.type, value!, imperial: imperial);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(metric.icon, size: 18, color: color),
                  const SizedBox(width: 6),
                  Expanded(
                    child: Text(metric.label, style: theme.textTheme.labelLarge, overflow: TextOverflow.ellipsis),
                  ),
                ],
              ),
              const SizedBox(height: 10),
              if (display == null)
                Text('No data', style: theme.textTheme.titleLarge?.copyWith(color: theme.colorScheme.outline))
              else
                Text.rich(
                  TextSpan(
                    children: [
                      TextSpan(
                        text: display.value,
                        style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
                      ),
                      if (display.unit.isNotEmpty)
                        TextSpan(text: ' ${display.unit}', style: theme.textTheme.bodyMedium),
                    ],
                  ),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              if (goal != null && value != null) ...[
                const SizedBox(height: 8),
                ClipRRect(
                  borderRadius: BorderRadius.circular(4),
                  child: LinearProgressIndicator(
                    value: (value! / goal!).clamp(0, 1).toDouble(),
                    minHeight: 6,
                    color: color,
                    backgroundColor: color.withValues(alpha: 0.15),
                  ),
                ),
              ],
              if (history.any((v) => v != null)) ...[
                const SizedBox(height: 10),
                SizedBox(
                  height: 28,
                  child: MiniBars(values: history, color: color),
                ),
              ],
              if (caption != null) ...[
                const SizedBox(height: 6),
                Text(
                  caption!,
                  style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Tiny bar chart; the last bar (today) is drawn at full opacity.
class MiniBars extends StatelessWidget {
  const MiniBars({super.key, required this.values, required this.color});

  final List<double?> values;
  final Color color;

  @override
  Widget build(BuildContext context) => CustomPaint(painter: _MiniBarsPainter(values, color), size: Size.infinite);
}

class _MiniBarsPainter extends CustomPainter {
  _MiniBarsPainter(this.values, this.color);

  final List<double?> values;
  final Color color;

  @override
  void paint(Canvas canvas, Size size) {
    if (values.isEmpty) return;
    final max = values.whereType<double>().fold<double>(0, (a, b) => b > a ? b : a);
    if (max <= 0) return;
    final slot = size.width / values.length;
    final barWidth = slot * 0.6;
    for (var i = 0; i < values.length; i++) {
      final v = values[i];
      final height = v == null ? 2.0 : (v / max * size.height).clamp(2.0, size.height);
      final paint = Paint()
        ..color = v == null
            ? color.withValues(alpha: 0.12)
            : color.withValues(alpha: i == values.length - 1 ? 1 : 0.45);
      final rect = RRect.fromRectAndRadius(
        Rect.fromLTWH(i * slot + (slot - barWidth) / 2, size.height - height, barWidth, height),
        const Radius.circular(3),
      );
      canvas.drawRRect(rect, paint);
    }
  }

  @override
  bool shouldRepaint(_MiniBarsPainter oldDelegate) => oldDelegate.values != values || oldDelegate.color != color;
}

/// Last night's sleep with a proportional stage bar.
class SleepCard extends StatelessWidget {
  const SleepCard({super.key, required this.total, required this.stages, this.source, this.onTap});

  final double? total;

  /// Minutes per stage type (sleep_deep, sleep_light, sleep_rem, sleep_awake).
  final Map<String, double> stages;
  final String? source;
  final VoidCallback? onTap;

  static const _stageOrder = ['sleep_deep', 'sleep_light', 'sleep_rem', 'sleep_awake'];

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final base = AppTheme.categoryColor(MetricCategory.sleep, theme.brightness);
    final colors = {
      'sleep_deep': base,
      'sleep_light': base.withValues(alpha: 0.55),
      'sleep_rem': theme.colorScheme.tertiary,
      'sleep_awake': theme.colorScheme.outlineVariant,
    };
    final stageTotal = stages.values.fold<double>(0, (a, b) => a + b);
    return Card(
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(Icons.bedtime, size: 18, color: base),
                  const SizedBox(width: 6),
                  Text('Last night', style: theme.textTheme.labelLarge),
                  const Spacer(),
                  if (source != null)
                    Text(
                      describeSource(source!),
                      style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                    ),
                ],
              ),
              const SizedBox(height: 10),
              Text(
                total == null ? 'No sleep data' : formatMinutes(total!),
                style: theme.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700),
              ),
              if (stageTotal > 0) ...[
                const SizedBox(height: 12),
                ClipRRect(
                  borderRadius: BorderRadius.circular(6),
                  child: Row(
                    children: [
                      for (final stage in _stageOrder)
                        if ((stages[stage] ?? 0) > 0)
                          Expanded(
                            flex: (stages[stage]! * 10).round(),
                            child: Container(height: 12, color: colors[stage]),
                          ),
                    ],
                  ),
                ),
                const SizedBox(height: 8),
                Wrap(
                  spacing: 12,
                  runSpacing: 4,
                  children: [
                    for (final stage in _stageOrder)
                      if ((stages[stage] ?? 0) > 0)
                        Row(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Container(
                              width: 8,
                              height: 8,
                              decoration: BoxDecoration(color: colors[stage], shape: BoxShape.circle),
                            ),
                            const SizedBox(width: 4),
                            Text(
                              '${Metrics.byType(stage)!.label.replaceAll(' sleep', '')} ${formatMinutes(stages[stage]!)}',
                              style: theme.textTheme.bodySmall,
                            ),
                          ],
                        ),
                  ],
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// Compact row for readings like blood pressure or SpO2.
class ReadingRow extends StatelessWidget {
  const ReadingRow({super.key, required this.metric, required this.text, required this.time, this.onTap});

  final MetricDef metric;
  final String text;
  final DateTime time;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return ListTile(
      onTap: onTap,
      leading: Icon(metric.icon, color: AppTheme.categoryColor(metric.category, theme.brightness)),
      title: Text(metric.label),
      subtitle: Text(formatRelative(time)),
      trailing: Text(text, style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
    );
  }
}

/// Weekly history helper: values for the last [days] dates ending today.
List<double?> lastDays(DailySummary summary, String type, String today, {int days = 7}) {
  final end = DateTime.parse(today);
  return [for (var i = days - 1; i >= 0; i--) summary.value(type, isoDate(end.subtract(Duration(days: i))))?.value];
}
