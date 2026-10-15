import 'package:intl/intl.dart';

/// A value split into the big number and its unit label, e.g. ("72.4", "kg").
typedef DisplayValue = ({String value, String unit});

final _integer = NumberFormat.decimalPattern();
final _oneDecimal = NumberFormat('#,##0.0');
final _twoDecimals = NumberFormat('#,##0.00');

/// Formats a canonical metric value (server units) for display in the user's unit system.
DisplayValue formatMetric(String type, double value, {bool imperial = false}) {
  switch (type) {
    case 'steps':
    case 'flights_climbed':
      return (value: _integer.format(value.round()), unit: type == 'steps' ? 'steps' : 'floors');
    case 'distance':
      return imperial
          ? (value: _twoDecimals.format(value / 1609.344), unit: 'mi')
          : (
              value: value >= 1000 ? _twoDecimals.format(value / 1000) : _integer.format(value.round()),
              unit: value >= 1000 ? 'km' : 'm',
            );
    case 'active_energy':
    case 'basal_energy':
    case 'dietary_energy':
      return (value: _integer.format(value.round()), unit: 'kcal');
    case 'basal_metabolic_rate':
      return (value: _integer.format(value.round()), unit: 'kcal/day');
    case 'heart_rate':
    case 'resting_heart_rate':
      return (value: _integer.format(value.round()), unit: 'bpm');
    case 'hrv_sdnn':
    case 'hrv_rmssd':
      return (value: _integer.format(value.round()), unit: 'ms');
    case 'weight':
    case 'lean_body_mass':
    case 'muscle_mass':
    case 'bone_mass':
    case 'body_water_mass':
      return imperial
          ? (value: _oneDecimal.format(value / 0.45359237), unit: 'lb')
          : (value: _oneDecimal.format(value), unit: 'kg');
    case 'body_fat_percentage':
    case 'blood_oxygen':
      return (value: _oneDecimal.format(value), unit: '%');
    case 'bmi':
      return (value: _oneDecimal.format(value), unit: 'BMI');
    case 'visceral_fat':
      return (value: _oneDecimal.format(value), unit: '');
    case 'height':
      if (imperial) {
        final inches = (value / 0.0254).round();
        return (value: '${inches ~/ 12}′ ${inches % 12}″', unit: '');
      }
      return (value: _twoDecimals.format(value), unit: 'm');
    case 'blood_pressure_systolic':
    case 'blood_pressure_diastolic':
      return (value: _integer.format(value.round()), unit: 'mmHg');
    case 'respiratory_rate':
      return (value: _oneDecimal.format(value), unit: 'br/min');
    case 'body_temperature':
      return imperial
          ? (value: _oneDecimal.format(value * 9 / 5 + 32), unit: '°F')
          : (value: _oneDecimal.format(value), unit: '°C');
    case 'blood_glucose':
      return imperial
          ? (value: _integer.format((value * 18.0182).round()), unit: 'mg/dL')
          : (value: _oneDecimal.format(value), unit: 'mmol/L');
    case 'vo2_max':
      return (value: _oneDecimal.format(value), unit: 'mL/kg/min');
    case 'water':
      return imperial
          ? (value: _integer.format((value / 0.0295735).round()), unit: 'fl oz')
          : (value: _twoDecimals.format(value), unit: 'L');
    case 'protein':
    case 'carbohydrates':
    case 'fat':
      return (value: _integer.format(value.round()), unit: 'g');
    case 'sleep_total':
    case 'sleep_in_bed':
    case 'sleep_asleep':
    case 'sleep_light':
    case 'sleep_deep':
    case 'sleep_rem':
    case 'sleep_awake':
      return (value: formatMinutes(value), unit: '');
    case 'exercise_minutes':
    case 'mindfulness':
      return (value: _integer.format(value.round()), unit: 'min');
  }
  return (value: _oneDecimal.format(value), unit: '');
}

String formatMetricText(String type, double value, {bool imperial = false}) {
  final display = formatMetric(type, value, imperial: imperial);
  return display.unit.isEmpty ? display.value : '${display.value} ${display.unit}';
}

/// 432 → "7 h 12 m"; 45 → "45 m".
String formatMinutes(double minutes) {
  final total = minutes.round();
  final hours = total ~/ 60;
  final rest = total % 60;
  if (hours == 0) return '$rest m';
  return '$hours h ${rest.toString().padLeft(2, '0')} m';
}

String formatDuration(int seconds) {
  final hours = seconds ~/ 3600;
  final minutes = (seconds % 3600) ~/ 60;
  final secs = seconds % 60;
  if (hours > 0) return '$hours:${minutes.toString().padLeft(2, '0')}:${secs.toString().padLeft(2, '0')}';
  return '$minutes:${secs.toString().padLeft(2, '0')}';
}

String formatPace(double meters, int seconds, {bool imperial = false}) {
  if (meters <= 0 || seconds <= 0) return '–';
  final perUnit = seconds / (meters / (imperial ? 1609.344 : 1000));
  final m = perUnit ~/ 60;
  final s = (perUnit % 60).round();
  return "$m:${s.toString().padLeft(2, '0')} /${imperial ? 'mi' : 'km'}";
}

/// "just now", "5 min ago", "3 h ago", "yesterday", "12 Oct".
String formatRelative(DateTime time, {DateTime? now}) {
  final reference = now ?? DateTime.now();
  final diff = reference.difference(time);
  if (diff.inMinutes < 1) return 'just now';
  if (diff.inMinutes < 60) return '${diff.inMinutes} min ago';
  if (diff.inHours < 24 && reference.day == time.toLocal().day) return '${diff.inHours} h ago';
  final today = DateTime(reference.year, reference.month, reference.day);
  final day = DateTime(time.toLocal().year, time.toLocal().month, time.toLocal().day);
  final days = today.difference(day).inDays;
  if (days == 1) return 'yesterday';
  if (days < 7) return DateFormat.EEEE().format(time.toLocal());
  return DateFormat.MMMd().format(time.toLocal());
}

/// Local calendar date as the API expects it (YYYY-MM-DD).
String isoDate(DateTime date) => DateFormat('yyyy-MM-dd').format(date);

/// Numeric value in display units (for chart axes), with its unit label.
({double value, String unit}) displayNumber(String type, double value, {bool imperial = false}) {
  switch (type) {
    case 'distance':
      return imperial ? (value: value / 1609.344, unit: 'mi') : (value: value / 1000, unit: 'km');
    case 'weight':
    case 'lean_body_mass':
    case 'muscle_mass':
    case 'bone_mass':
    case 'body_water_mass':
      return imperial ? (value: value / 0.45359237, unit: 'lb') : (value: value, unit: 'kg');
    case 'body_temperature':
      return imperial ? (value: value * 9 / 5 + 32, unit: '°F') : (value: value, unit: '°C');
    case 'blood_glucose':
      return imperial ? (value: value * 18.0182, unit: 'mg/dL') : (value: value, unit: 'mmol/L');
    case 'water':
      return imperial ? (value: value / 0.0295735, unit: 'fl oz') : (value: value, unit: 'L');
    case 'sleep_total':
    case 'sleep_in_bed':
    case 'sleep_asleep':
    case 'sleep_light':
    case 'sleep_deep':
    case 'sleep_rem':
    case 'sleep_awake':
      return (value: value / 60, unit: 'h');
  }
  return (value: value, unit: formatMetric(type, value, imperial: imperial).unit);
}
