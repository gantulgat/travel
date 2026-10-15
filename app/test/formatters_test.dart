import 'package:flutter_test/flutter_test.dart';
import 'package:whole_health/core/format/formatters.dart';

void main() {
  test('formats metrics in metric and imperial units', () {
    expect(formatMetricText('steps', 8123), '8,123 steps');
    expect(formatMetricText('distance', 6100), '6.10 km');
    expect(formatMetricText('distance', 6100, imperial: true), '3.79 mi');
    expect(formatMetricText('weight', 72.36), '72.4 kg');
    expect(formatMetricText('weight', 72.36, imperial: true), '159.5 lb');
    expect(formatMetricText('body_temperature', 37, imperial: true), '98.6 °F');
    expect(formatMetricText('blood_glucose', 5.5, imperial: true), '99 mg/dL');
    expect(formatMetricText('sleep_total', 432), '7 h 12 m');
    expect(formatMetricText('height', 1.8, imperial: true), '5′ 11″');
  });

  test('formats durations, paces and relative times', () {
    expect(formatDuration(3725), '1:02:05');
    expect(formatDuration(305), '5:05');
    expect(formatPace(10000, 3000), '5:00 /km');
    expect(formatMinutes(45), '45 m');
    final now = DateTime(2026, 10, 15, 12);
    expect(formatRelative(now.subtract(const Duration(seconds: 20)), now: now), 'just now');
    expect(formatRelative(now.subtract(const Duration(minutes: 5)), now: now), '5 min ago');
    expect(formatRelative(now.subtract(const Duration(hours: 3)), now: now), '3 h ago');
    expect(formatRelative(DateTime(2026, 10, 14, 20), now: now), 'yesterday');
  });

  test('converts chart values to display units', () {
    expect(displayNumber('sleep_total', 90).value, 1.5);
    expect(displayNumber('distance', 5000).unit, 'km');
    expect(displayNumber('weight', 100, imperial: true).value, closeTo(220.46, 0.01));
  });
}
