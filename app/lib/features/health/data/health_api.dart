import '../../../core/api/api_client.dart';
import '../domain/health_models.dart';

class HealthApi {
  HealthApi(this._api);

  final ApiClient _api;

  static const maxSamplesPerRequest = 5000;

  Future<String> registerDevice({
    String? id,
    required String platform,
    String? model,
    String? osVersion,
    String? appVersion,
  }) async {
    final json = await _api.post<Map<String, dynamic>>(
      '/v1/devices',
      data: {'id': ?id, 'platform': platform, 'model': model, 'osVersion': osVersion, 'appVersion': appVersion},
    );
    return json['id'] as String;
  }

  /// Returns the number of samples the server accepted.
  Future<int> uploadSamples(List<SampleUpload> samples, {String? deviceId}) async {
    if (samples.isEmpty) return 0;
    final json = await _api.post<Map<String, dynamic>>(
      '/v1/health/samples/batch',
      data: {
        'deviceId': ?deviceId,
        'samples': [for (final s in samples) s.toJson()],
      },
    );
    return (json['accepted'] as num).toInt();
  }

  Future<int> uploadWorkouts(List<WorkoutUpload> workouts, {String? deviceId}) async {
    if (workouts.isEmpty) return 0;
    final json = await _api.post<Map<String, dynamic>>(
      '/v1/workouts/batch',
      data: {
        'deviceId': ?deviceId,
        'workouts': [for (final w in workouts) w.toJson()],
      },
    );
    return (json['accepted'] as num).toInt();
  }

  Future<DailySummary> dailySummary({
    required String from,
    required String to,
    List<String>? types,
    String? timeZone,
  }) async {
    final json = await _api.get<Map<String, dynamic>>(
      '/v1/health/summary/daily',
      query: {'from': from, 'to': to, 'types': types?.join(','), 'tz': timeZone},
    );
    return DailySummary.fromJson(json);
  }

  Future<List<LatestReading>> latest(List<String> types) async {
    final json = await _api.get<Map<String, dynamic>>('/v1/health/latest', query: {'types': types.join(',')});
    return [for (final item in json['items'] as List<dynamic>) LatestReading.fromJson(item as Map<String, dynamic>)];
  }

  Future<List<SourceActivity>> sources({int days = 30}) async {
    final json = await _api.get<Map<String, dynamic>>('/v1/health/sources', query: {'days': days});
    return [for (final item in json['sources'] as List<dynamic>) SourceActivity.fromJson(item as Map<String, dynamic>)];
  }

  Future<int> deleteSamplesFromSource(String sourcePlatform) async {
    final json = await _api.delete<Map<String, dynamic>>(
      '/v1/health/samples',
      query: {'sourcePlatform': sourcePlatform},
    );
    return (json['deleted'] as num).toInt();
  }
}
