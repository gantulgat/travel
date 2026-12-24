// Wire models shared by the device sync and the dashboard.

class SampleUpload {
  const SampleUpload({
    required this.type,
    required this.value,
    required this.unit,
    required this.startTime,
    required this.endTime,
    required this.sourcePlatform,
    this.sourceApp,
    this.sourceDevice,
    this.externalId,
    this.metadata,
  });

  final String type;
  final double value;
  final String unit;
  final DateTime startTime;
  final DateTime endTime;

  /// `apple_health`, `health_connect`, `ble_scale` or `manual`.
  final String sourcePlatform;
  final String? sourceApp;
  final String? sourceDevice;
  final String? externalId;
  final Map<String, Object?>? metadata;

  Map<String, Object?> toJson() => {
    'type': type,
    'value': value,
    'unit': unit,
    'startTime': startTime.toUtc().toIso8601String(),
    'endTime': endTime.toUtc().toIso8601String(),
    'sourcePlatform': sourcePlatform,
    if (sourceApp != null) 'sourceApp': sourceApp,
    if (sourceDevice != null) 'sourceDevice': sourceDevice,
    if (externalId != null) 'externalId': externalId,
    if (metadata != null) 'metadata': metadata,
  };
}

class WorkoutUpload {
  const WorkoutUpload({
    required this.sourcePlatform,
    required this.externalId,
    required this.activityType,
    required this.startTime,
    required this.endTime,
    this.sourceApp,
    this.name,
    this.distanceMeters,
    this.energyKcal,
    this.metadata,
  });

  final String sourcePlatform;
  final String? sourceApp;
  final String externalId;
  final String activityType;
  final String? name;
  final DateTime startTime;
  final DateTime endTime;
  final double? distanceMeters;
  final double? energyKcal;
  final Map<String, Object?>? metadata;

  Map<String, Object?> toJson() => {
    'sourcePlatform': sourcePlatform,
    if (sourceApp != null) 'sourceApp': sourceApp,
    'externalId': externalId,
    'activityType': activityType,
    if (name != null) 'name': name,
    'startTime': startTime.toUtc().toIso8601String(),
    'endTime': endTime.toUtc().toIso8601String(),
    if (distanceMeters != null) 'distanceMeters': distanceMeters,
    if (energyKcal != null) 'energyKcal': energyKcal,
    if (metadata != null) 'metadata': metadata,
  };
}

class SourceValue {
  const SourceValue(this.source, this.value);

  final String source;
  final double value;
}

class DailyValue {
  const DailyValue({
    required this.date,
    required this.type,
    required this.unit,
    required this.value,
    required this.count,
    required this.source,
    this.min,
    this.max,
    this.sources = const [],
  });

  factory DailyValue.fromJson(Map<String, dynamic> json) => DailyValue(
    date: json['date'] as String,
    type: json['type'] as String,
    unit: json['unit'] as String,
    value: (json['value'] as num).toDouble(),
    min: (json['min'] as num?)?.toDouble(),
    max: (json['max'] as num?)?.toDouble(),
    count: (json['count'] as num).toInt(),
    source: json['source'] as String,
    sources: [
      for (final s in (json['sources'] as List<dynamic>? ?? const []))
        SourceValue((s as Map<String, dynamic>)['source'] as String, (s['value'] as num).toDouble()),
    ],
  );

  /// YYYY-MM-DD in the user's time zone.
  final String date;
  final String type;
  final String unit;
  final double value;
  final double? min;
  final double? max;
  final int count;
  final String source;
  final List<SourceValue> sources;
}

class DailySummary {
  const DailySummary({required this.from, required this.to, required this.timeZone, required this.days});

  factory DailySummary.fromJson(Map<String, dynamic> json) => DailySummary(
    from: json['from'] as String,
    to: json['to'] as String,
    timeZone: json['timeZone'] as String,
    days: [for (final d in json['days'] as List<dynamic>) DailyValue.fromJson(d as Map<String, dynamic>)],
  );

  final String from;
  final String to;
  final String timeZone;
  final List<DailyValue> days;

  DailyValue? value(String type, String date) {
    for (final d in days) {
      if (d.type == type && d.date == date) return d;
    }
    return null;
  }

  /// Chronological values for one metric (days without data are absent, not zero).
  List<DailyValue> series(String type) =>
      days.where((d) => d.type == type).toList()..sort((a, b) => a.date.compareTo(b.date));
}

class LatestReading {
  const LatestReading({
    required this.type,
    required this.value,
    required this.unit,
    required this.time,
    required this.source,
  });

  factory LatestReading.fromJson(Map<String, dynamic> json) => LatestReading(
    type: json['type'] as String,
    value: (json['value'] as num).toDouble(),
    unit: json['unit'] as String,
    time: DateTime.parse(json['endTime'] as String),
    source: json['source'] as String,
  );

  final String type;
  final double value;
  final String unit;
  final DateTime time;
  final String source;
}

class SourceActivity {
  const SourceActivity({
    required this.source,
    required this.sourcePlatform,
    required this.sourceApp,
    required this.sampleCount,
    required this.lastSampleAt,
  });

  factory SourceActivity.fromJson(Map<String, dynamic> json) => SourceActivity(
    source: json['source'] as String,
    sourcePlatform: json['sourcePlatform'] as String,
    sourceApp: json['sourceApp'] as String?,
    sampleCount: (json['sampleCount'] as num).toInt(),
    lastSampleAt: DateTime.parse(json['lastSampleAt'] as String),
  );

  final String source;
  final String sourcePlatform;
  final String? sourceApp;
  final int sampleCount;
  final DateTime lastSampleAt;
}
