import 'package:flutter/material.dart';

import '../../features/health/domain/metric.dart';

class AppTheme {
  static const seed = Color(0xFF0E8A7E);

  static ThemeData light() => _base(ColorScheme.fromSeed(seedColor: seed));

  static ThemeData dark() => _base(ColorScheme.fromSeed(seedColor: seed, brightness: Brightness.dark));

  static ThemeData _base(ColorScheme scheme) => ThemeData(
    colorScheme: scheme,
    useMaterial3: true,
    cardTheme: CardThemeData(
      elevation: 0,
      color: scheme.surfaceContainerLow,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(20)),
      margin: EdgeInsets.zero,
    ),
    appBarTheme: const AppBarTheme(centerTitle: false),
    listTileTheme: const ListTileThemeData(contentPadding: EdgeInsets.symmetric(horizontal: 20)),
  );

  /// One accent per metric category, used for icons and charts.
  static Color categoryColor(MetricCategory category, Brightness brightness) {
    final dark = brightness == Brightness.dark;
    return switch (category) {
      MetricCategory.activity => dark ? const Color(0xFF7BD88F) : const Color(0xFF1E8E3E),
      MetricCategory.heart => dark ? const Color(0xFFFF8A80) : const Color(0xFFD93025),
      MetricCategory.body => dark ? const Color(0xFF8AB4F8) : const Color(0xFF1A73E8),
      MetricCategory.vitals => dark ? const Color(0xFFFDD663) : const Color(0xFFE37400),
      MetricCategory.sleep => dark ? const Color(0xFFC58AF9) : const Color(0xFF7B1FA2),
      MetricCategory.nutrition => dark ? const Color(0xFFFCAD70) : const Color(0xFFB35A00),
      MetricCategory.mindfulness => dark ? const Color(0xFF78D9EC) : const Color(0xFF00838F),
    };
  }
}
