import 'dart:io';

import 'package:flutter_appauth/flutter_appauth.dart';
import 'package:google_sign_in/google_sign_in.dart';
import 'package:sign_in_with_apple/sign_in_with_apple.dart';

import '../../../core/config/app_config.dart';
import 'apple_nonce.dart';

enum IdentityProvider {
  google('Google'),
  microsoft('Microsoft'),
  apple('Apple');

  const IdentityProvider(this.label);

  final String label;
}

class SsoCancelledException implements Exception {
  const SsoCancelledException();
}

class SsoException implements Exception {
  const SsoException(this.message);

  final String message;

  @override
  String toString() => message;
}

/// What a provider handed back, in the shape `/v1/auth/sign-in` and `/v1/auth/link` expect.
class SsoCredential {
  const SsoCredential({required this.idToken, this.nonce, this.authorizationCode, this.givenName, this.familyName});

  final String idToken;

  /// Apple only: the raw nonce whose SHA-256 is in the ID token.
  final String? nonce;

  /// Apple only: lets the server obtain a refresh token, which it needs to revoke the
  /// authorization when the account is deleted.
  final String? authorizationCode;

  /// Apple only shares the user's name on the first authorization, and never in the ID token.
  final String? givenName;
  final String? familyName;

  Map<String, Object?> toRequestBody(IdentityProvider provider) => {
    'provider': provider.name,
    'idToken': idToken,
    'nonce': ?nonce,
    'authorizationCode': ?authorizationCode,
    if (givenName != null || familyName != null) 'fullName': {'givenName': givenName, 'familyName': familyName},
  };
}

/// Obtains an OpenID Connect ID token from Google, Microsoft or Apple. The server
/// verifies it and issues its own session tokens.
abstract class SsoClient {
  Future<SsoCredential> obtainCredential(IdentityProvider provider);
  Future<void> signOut();
}

class PlatformSsoClient implements SsoClient {
  PlatformSsoClient(this._config, {FlutterAppAuth? appAuth}) : _appAuth = appAuth ?? const FlutterAppAuth();

  final AppConfig _config;
  final FlutterAppAuth _appAuth;
  Future<void>? _googleInit;

  @override
  Future<SsoCredential> obtainCredential(IdentityProvider provider) async => switch (provider) {
    IdentityProvider.google => SsoCredential(idToken: await _google()),
    IdentityProvider.microsoft => SsoCredential(idToken: await _microsoft()),
    IdentityProvider.apple => await _apple(),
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

  Future<SsoCredential> _apple() async {
    if (!_config.appleAvailable) throw const SsoException('Sign in with Apple is not configured for this build.');
    final nonce = AppleNonce.generate();
    try {
      final credential = await SignInWithApple.getAppleIDCredential(
        scopes: const [AppleIDAuthorizationScopes.email, AppleIDAuthorizationScopes.fullName],
        nonce: nonce.hashed,
        // iOS uses the native sheet and ignores this. Android runs Apple's web flow in a Custom Tab:
        // Apple posts the result to the server, which redirects back into the app.
        webAuthenticationOptions: _config.appleServicesId.isEmpty
            ? null
            : WebAuthenticationOptions(
                clientId: _config.appleServicesId,
                redirectUri: Uri.parse(_config.appleRedirectUri),
              ),
      );
      final idToken = credential.identityToken;
      if (idToken == null) throw const SsoException('Apple did not return an ID token.');
      return SsoCredential(
        idToken: idToken,
        nonce: nonce.raw,
        authorizationCode: credential.authorizationCode,
        givenName: _nonEmpty(credential.givenName),
        familyName: _nonEmpty(credential.familyName),
      );
    } on SignInWithAppleAuthorizationException catch (error) {
      if (error.code == AuthorizationErrorCode.canceled) throw const SsoCancelledException();
      throw SsoException('Sign in with Apple failed (${error.code.name}): ${error.message}');
    } on SignInWithAppleException catch (error) {
      throw SsoException('Sign in with Apple failed: $error');
    }
  }

  static String? _nonEmpty(String? value) => value == null || value.trim().isEmpty ? null : value.trim();

  @override
  Future<void> signOut() async {
    if (_config.googleConfigured && _googleInit != null) {
      await GoogleSignIn.instance.signOut();
    }
  }
}
