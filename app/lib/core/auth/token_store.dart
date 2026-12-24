import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class AuthTokens {
  const AuthTokens({required this.accessToken, required this.refreshToken, required this.expiresAt});

  factory AuthTokens.fromResponse(Map<String, dynamic> json, {DateTime? now}) {
    final issued = now ?? DateTime.now();
    return AuthTokens(
      accessToken: json['accessToken'] as String,
      refreshToken: json['refreshToken'] as String,
      expiresAt: issued.add(Duration(seconds: (json['expiresIn'] as num).toInt())),
    );
  }

  final String accessToken;
  final String refreshToken;
  final DateTime expiresAt;
}

/// Persists API tokens. Implementations must be safe to use from the
/// background-sync isolate as well as the UI isolate.
abstract class TokenStore {
  Future<AuthTokens?> read();
  Future<void> write(AuthTokens tokens);
  Future<void> clear();
}

class SecureTokenStore implements TokenStore {
  SecureTokenStore([FlutterSecureStorage? storage])
    : _storage =
          storage ??
          const FlutterSecureStorage(
            // Readable after first unlock so background sync can run while the phone is locked.
            iOptions: IOSOptions(accessibility: KeychainAccessibility.first_unlock_this_device),
          );

  final FlutterSecureStorage _storage;

  static const _access = 'auth.accessToken';
  static const _refresh = 'auth.refreshToken';
  static const _expires = 'auth.expiresAt';

  @override
  Future<AuthTokens?> read() async {
    final values = await Future.wait([
      _storage.read(key: _access),
      _storage.read(key: _refresh),
      _storage.read(key: _expires),
    ]);
    final access = values[0];
    final refresh = values[1];
    final expires = values[2];
    if (access == null || refresh == null) return null;
    return AuthTokens(
      accessToken: access,
      refreshToken: refresh,
      expiresAt: DateTime.tryParse(expires ?? '') ?? DateTime.fromMillisecondsSinceEpoch(0),
    );
  }

  @override
  Future<void> write(AuthTokens tokens) async {
    await _storage.write(key: _access, value: tokens.accessToken);
    await _storage.write(key: _refresh, value: tokens.refreshToken);
    await _storage.write(key: _expires, value: tokens.expiresAt.toIso8601String());
  }

  @override
  Future<void> clear() async {
    await _storage.delete(key: _access);
    await _storage.delete(key: _refresh);
    await _storage.delete(key: _expires);
  }
}

class InMemoryTokenStore implements TokenStore {
  InMemoryTokenStore([this._tokens]);

  AuthTokens? _tokens;

  @override
  Future<AuthTokens?> read() async => _tokens;

  @override
  Future<void> write(AuthTokens tokens) async => _tokens = tokens;

  @override
  Future<void> clear() async => _tokens = null;
}
