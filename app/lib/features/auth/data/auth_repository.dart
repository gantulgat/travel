import '../../../core/api/api_client.dart';
import '../../../core/auth/token_store.dart';
import '../../../core/storage/app_preferences.dart';
import 'sso_client.dart';

class AuthRepository {
  AuthRepository({required this._api, required this._tokens, required this._sso, required this._prefs});

  final ApiClient _api;
  final TokenStore _tokens;
  final SsoClient _sso;
  final AppPreferences _prefs;

  Future<bool> hasSession() async => await _tokens.read() != null;

  /// Signs in (or signs up) with Google/Microsoft. Returns true for a brand-new account.
  Future<bool> signIn(IdentityProvider provider) async {
    final idToken = await _sso.obtainIdToken(provider);
    final json = await _api.post<Map<String, dynamic>>(
      '/v1/auth/sign-in',
      data: {'provider': provider.name, 'idToken': idToken},
      authenticated: false,
    );
    await _tokens.write(AuthTokens.fromResponse(json));
    return json['isNewUser'] == true;
  }

  /// Adds another sign-in method to the current account.
  Future<void> link(IdentityProvider provider) async {
    final idToken = await _sso.obtainIdToken(provider);
    await _api.post<void>('/v1/auth/link', data: {'provider': provider.name, 'idToken': idToken});
  }

  Future<void> signOut() async {
    final tokens = await _tokens.read();
    if (tokens != null) {
      try {
        await _api.post<void>('/v1/auth/sign-out', data: {'refreshToken': tokens.refreshToken}, authenticated: false);
      } catch (_) {
        // Signing out locally must never fail because the server is unreachable.
      }
    }
    await _tokens.clear();
    await _prefs.clearAccountState();
    try {
      await _sso.signOut();
    } catch (_) {}
  }

  /// Local cleanup after the account was deleted server-side.
  Future<void> forgetSession() async {
    await _tokens.clear();
    await _prefs.clearAccountState();
  }
}
