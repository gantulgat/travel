import '../../../core/api/api_client.dart';
import '../domain/workout.dart';

class WorkoutsApi {
  WorkoutsApi(this._api);

  final ApiClient _api;

  Future<WorkoutsPage> list({DateTime? before, DateTime? from, int limit = 30}) async {
    final json = await _api.get<Map<String, dynamic>>(
      '/v1/workouts',
      query: {'before': before, 'from': from, 'limit': limit},
    );
    final next = json['nextBefore'] as String?;
    return WorkoutsPage([
      for (final item in json['items'] as List<dynamic>) Workout.fromJson(item as Map<String, dynamic>),
    ], next == null ? null : DateTime.parse(next));
  }
}
