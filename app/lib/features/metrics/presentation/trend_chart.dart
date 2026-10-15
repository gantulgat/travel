import 'dart:math' as math;

import 'package:fl_chart/fl_chart.dart';
import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../../core/format/formatters.dart';
import '../../../core/theme/app_theme.dart';
import '../../health/domain/health_models.dart';
import '../../health/domain/metric.dart';

/// Daily trend for one metric: bars for cumulative metrics (steps, sleep…),
/// a line for readings (weight, heart rate…). Missing days are gaps, not zeros.
class TrendChart extends StatelessWidget {
  const TrendChart({
    super.key,
    required this.metric,
    required this.series,
    required this.from,
    required this.to,
    this.imperial = false,
    this.compact = false,
  });

  final MetricDef metric;
  final List<DailyValue> series;
  final DateTime from;
  final DateTime to;
  final bool imperial;

  /// Hides axes (dashboard cards).
  final bool compact;

  int get _days => to.difference(from).inDays + 1;

  double? _valueOn(int index) {
    final date = isoDate(from.add(Duration(days: index)));
    for (final d in series) {
      if (d.date == date) return displayNumber(metric.type, d.value, imperial: imperial).value;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final color = AppTheme.categoryColor(metric.category, theme.brightness);
    final values = [for (var i = 0; i < _days; i++) _valueOn(i)];
    final present = values.whereType<double>().toList();
    if (present.isEmpty) {
      return Center(
        child: Text('No data in this period', style: TextStyle(color: theme.colorScheme.outline)),
      );
    }
    final titles = _titles(theme);
    return metric.aggregation == Aggregation.sum
        ? _bars(values, color, titles, theme)
        : _line(values, present, color, titles, theme);
  }

  FlTitlesData _titles(ThemeData theme) {
    if (compact) return const FlTitlesData(show: false);
    final labelStyle = theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant);
    final step = math.max(1, (_days / 6).ceil());
    return FlTitlesData(
      topTitles: const AxisTitles(),
      rightTitles: const AxisTitles(),
      leftTitles: AxisTitles(
        sideTitles: SideTitles(
          showTitles: true,
          reservedSize: 44,
          getTitlesWidget: (value, meta) => SideTitleWidget(
            meta: meta,
            child: Text(NumberFormat.compact().format(value), style: labelStyle),
          ),
        ),
      ),
      bottomTitles: AxisTitles(
        sideTitles: SideTitles(
          showTitles: true,
          reservedSize: 28,
          interval: 1,
          getTitlesWidget: (value, meta) {
            final index = value.round();
            if (index < 0 || index >= _days || (_days - 1 - index) % step != 0) return const SizedBox.shrink();
            final date = from.add(Duration(days: index));
            final label = _days <= 7 ? DateFormat.E().format(date) : DateFormat.Md().format(date);
            return SideTitleWidget(
              meta: meta,
              child: Text(label, style: labelStyle),
            );
          },
        ),
      ),
    );
  }

  Widget _bars(List<double?> values, Color color, FlTitlesData titles, ThemeData theme) {
    final width = math.max(2.0, math.min(18.0, 220 / values.length));
    return BarChart(
      BarChartData(
        titlesData: titles,
        borderData: FlBorderData(show: false),
        gridData: FlGridData(show: !compact, drawVerticalLine: false),
        barTouchData: BarTouchData(
          enabled: !compact,
          touchTooltipData: BarTouchTooltipData(
            getTooltipColor: (_) => theme.colorScheme.inverseSurface,
            getTooltipItem: (group, groupIndex, rod, rodIndex) => BarTooltipItem(
              '${DateFormat.MMMd().format(from.add(Duration(days: group.x)))}\n${_label(rod.toY)}',
              TextStyle(color: theme.colorScheme.onInverseSurface),
            ),
          ),
        ),
        barGroups: [
          for (var i = 0; i < values.length; i++)
            BarChartGroupData(
              x: i,
              barRods: [
                BarChartRodData(
                  toY: values[i] ?? 0,
                  color: values[i] == null ? Colors.transparent : color,
                  width: width,
                  borderRadius: BorderRadius.circular(width / 3),
                ),
              ],
            ),
        ],
      ),
    );
  }

  Widget _line(List<double?> values, List<double> present, Color color, FlTitlesData titles, ThemeData theme) {
    final minY = present.reduce(math.min);
    final maxY = present.reduce(math.max);
    final pad = math.max((maxY - minY) * 0.15, maxY.abs() * 0.02 + 0.5);
    return LineChart(
      LineChartData(
        minX: 0,
        maxX: (values.length - 1).toDouble(),
        minY: minY - pad,
        maxY: maxY + pad,
        titlesData: titles,
        borderData: FlBorderData(show: false),
        gridData: FlGridData(show: !compact, drawVerticalLine: false),
        lineTouchData: LineTouchData(
          enabled: !compact,
          touchTooltipData: LineTouchTooltipData(
            getTooltipColor: (_) => theme.colorScheme.inverseSurface,
            getTooltipItems: (spots) => [
              for (final spot in spots)
                LineTooltipItem(
                  '${DateFormat.MMMd().format(from.add(Duration(days: spot.x.round())))}\n${_label(spot.y)}',
                  TextStyle(color: theme.colorScheme.onInverseSurface),
                ),
            ],
          ),
        ),
        lineBarsData: [
          LineChartBarData(
            // FlSpot.nullSpot breaks the line where a day has no reading.
            spots: [
              for (var i = 0; i < values.length; i++)
                values[i] == null ? FlSpot.nullSpot : FlSpot(i.toDouble(), values[i]!),
            ],
            isCurved: true,
            preventCurveOverShooting: true,
            color: color,
            barWidth: 3,
            dotData: FlDotData(show: present.length < 40),
            belowBarData: BarAreaData(show: true, color: color.withValues(alpha: 0.12)),
          ),
        ],
      ),
    );
  }

  String _label(double displayValue) {
    final unit = displayNumber(metric.type, 1, imperial: imperial).unit;
    final formatted = displayValue >= 100 ? displayValue.toStringAsFixed(0) : displayValue.toStringAsFixed(1);
    return unit.isEmpty ? formatted : '$formatted $unit';
  }
}
