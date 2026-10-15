import '../../../core/api/api_client.dart';
import '../domain/user_profile.dart';

class AccountApi {
  AccountApi(this._api);

  final ApiClient _api;

  Future<UserProfile> profile() async => UserProfile.fromJson(await _api.get<Map<String, dynamic>>('/v1/me'));

  Future<UserProfile> update({String? displayName, String? timezone, String? units}) async {
    final json = await _api.patch<Map<String, dynamic>>(
      '/v1/me',
      data: {
        'displayName': ?displayName,
        'preferences': {'timezone': ?timezone, 'units': ?units},
      },
    );
    return UserProfile.fromJson(json);
  }

  Future<void> unlinkIdentity(String identityId) => _api.delete<void>('/v1/me/identities/$identityId');

  /// Newline-delimited JSON with every record the server holds for this account.
  Future<String> export() => _api.getText('/v1/me/export');

  Future<void> deleteAccount() => _api.delete<void>('/v1/me', data: {'confirm': 'DELETE'});
}
