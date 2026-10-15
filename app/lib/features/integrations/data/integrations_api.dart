import '../../../core/api/api_client.dart';
import '../domain/cloud_integration.dart';

class IntegrationsApi {
  IntegrationsApi(this._api);

  final ApiClient _api;

  Future<List<CloudIntegration>> list() async {
    final json = await _api.get<Map<String, dynamic>>('/v1/integrations');
    return [for (final item in json['items'] as List<dynamic>) CloudIntegration.fromJson(item as Map<String, dynamic>)];
  }

  Future<Uri> authorizeUrl(String provider, {required String appRedirectUri}) async {
    final json = await _api.post<Map<String, dynamic>>(
      '/v1/integrations/$provider/authorize',
      data: {'appRedirectUri': appRedirectUri},
    );
    return Uri.parse(json['authorizeUrl'] as String);
  }

  Future<void> sync(String provider) => _api.post<void>('/v1/integrations/$provider/sync');

  Future<void> disconnect(String provider, {bool purge = false}) =>
      _api.delete<void>('/v1/integrations/$provider', query: {'purge': purge.toString()});
}
