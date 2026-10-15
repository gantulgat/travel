import 'dart:io';

import 'package:flutter_appauth/flutter_appauth.dart';
import 'package:google_sign_in/google_sign_in.dart';

import '../../../core/config/app_config.dart';

enum IdentityProvider { google, microsoft }

class SsoCancelledException implements Exception {
  const SsoCancelledException();
}

class SsoException implements Exception {
  const SsoException(this.message);

  final String message;

  @override
  String toString() => message;
}

/// Obtains an OpenID Connect ID token from Google or Microsoft. The server
/// verifies it and issues its own session tokens.
abstract class SsoClient {
  Future<String> obtainIdToken(IdentityProvider provider);
  Future<void> signOut();
}

class PlatformSsoClient implements SsoClient {
  PlatformSsoClient(this._config, {FlutterAppAuth? appAuth}) : _appAuth = appAuth ?? const FlutterAppAuth();

  final AppConfig _config;
  final FlutterAppAuth _appAuth;
  Future<void>? _googleInit;

  @override
  Future<String> obtainIdToken(IdentityProvider provider) => switch (provider) {
    IdentityProvider.google => _google(),
    IdentityProvider.microsoft => _microsoft(),
  };

  Future<String> _google() async {
    if (!_config.googleConfigured) throw const SsoException('Google sign-in is not configured for this build.');
    _googleInit ??= GoogleSignIn.instance.initialize(
      clientId: Platform.isIOS && _config.googleIosClientId.isNotEmpty ? _config.googleIosClientId : null,
      // Android only returns an ID token when a server (Web) client ID is supplied.
      serverClientId: _config.googleServerClientId,
    );
    await _googleInit;
    try {
      final account = await GoogleSignIn.instance.authenticate(scopeHint: const ['email', 'profile']);
      final idToken = account.authentication.idToken;
      if (idToken == null) {
        throw const SsoException('Google did not return an ID token. Check GOOGLE_SERVER_CLIENT_ID.');
      }
      return idToken;
    } on GoogleSignInException catch (error) {
      if (error.code == GoogleSignInExceptionCode.canceled || error.code == GoogleSignInExceptionCode.interrupted) {
        throw const SsoCancelledException();
      }
      throw SsoException(error.description ?? 'Google sign-in failed (${error.code.name}).');
    }
  }

  Future<String> _microsoft() async {
    if (!_config.microsoftConfigured) throw const SsoException('Microsoft sign-in is not configured for this build.');
    final authority = 'https://login.microsoftonline.com/${_config.microsoftTenant}/oauth2/v2.0';
    try {
      final result = await _appAuth.authorizeAndExchangeCode(
        AuthorizationTokenRequest(
          _config.microsoftClientId,
          _config.microsoftRedirectUri,
          // Explicit endpoints (rather than discovery) because the multi-tenant discovery
          // document advertises a templated "{tenantid}" issuer that AppAuth would reject.
          serviceConfiguration: AuthorizationServiceConfiguration(
            authorizationEndpoint: '$authority/authorize',
            tokenEndpoint: '$authority/token',
          ),
          scopes: const ['openid', 'profile', 'email', 'offline_access'],
          promptValues: const ['select_account'],
        ),
      );
      final idToken = result.idToken;
      if (idToken == null) throw const SsoException('Microsoft did not return an ID token.');
      return idToken;
    } on FlutterAppAuthUserCancelledException {
      throw const SsoCancelledException();
    } on FlutterAppAuthPlatformException catch (error) {
      throw SsoException(error.platformErrorDetails.errorDescription ?? error.message ?? 'Microsoft sign-in failed.');
    }
  }

  @override
  Future<void> signOut() async {
    if (_config.googleConfigured && _googleInit != null) {
      await GoogleSignIn.instance.signOut();
    }
  }
}
