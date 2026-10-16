import 'package:flutter/foundation.dart';

/// Build-time configuration, supplied with `--dart-define` or
/// `--dart-define-from-file=config/dev.json` (see config/dev.example.json).
class AppConfig {
  const AppConfig({
    required this.apiBaseUrl,
    required this.googleServerClientId,
    required this.googleIosClientId,
    required this.microsoftClientId,
    required this.microsoftTenant,
    required this.microsoftRedirectUri,
    required this.integrationCallbackScheme,
    required this.appleServicesId,
    required this._appleRedirectUri,
  });

  static const AppConfig fromEnvironment = AppConfig(
    // 10.0.2.2 is the host machine as seen from the Android emulator.
    apiBaseUrl: String.fromEnvironment('API_BASE_URL', defaultValue: 'http://10.0.2.2:8080'),
    googleServerClientId: String.fromEnvironment('GOOGLE_SERVER_CLIENT_ID'),
    googleIosClientId: String.fromEnvironment('GOOGLE_IOS_CLIENT_ID'),
    microsoftClientId: String.fromEnvironment('MICROSOFT_CLIENT_ID'),
    microsoftTenant: String.fromEnvironment('MICROSOFT_TENANT', defaultValue: 'common'),
    microsoftRedirectUri: String.fromEnvironment(
      'MICROSOFT_REDIRECT_URI',
      defaultValue: 'com.example.wholehealth://oauthredirect',
    ),
    integrationCallbackScheme: String.fromEnvironment('INTEGRATION_CALLBACK_SCHEME', defaultValue: 'wholehealth'),
    appleServicesId: String.fromEnvironment('APPLE_SERVICES_ID'),
    appleRedirectUri: String.fromEnvironment('APPLE_REDIRECT_URI'),
  );

  /// Base URL of the Whole Health API server, e.g. https://api.example.com
  final String apiBaseUrl;

  /// OAuth "Web application" client ID. Android needs it to obtain an ID token
  /// whose audience the server accepts.
  final String googleServerClientId;

  /// OAuth "iOS" client ID (also configure its reversed form as a URL scheme).
  final String googleIosClientId;

  /// Entra ID application (client) ID.
  final String microsoftClientId;

  /// `common`, `organizations`, `consumers` or a tenant ID.
  final String microsoftTenant;

  /// Custom-scheme redirect registered for the Entra ID app ("Mobile and desktop").
  final String microsoftRedirectUri;

  /// Scheme the server redirects to after a Strava/Withings/Google Health OAuth flow.
  final String integrationCallbackScheme;

  /// Apple Services ID used for the web flow on Android. iOS signs in natively with the bundle ID.
  final String appleServicesId;

  final String _appleRedirectUri;

  String get integrationRedirectUri => '$integrationCallbackScheme://integrations/callback';

  /// Return URL registered for [appleServicesId]. Apple posts the result of the Android web flow
  /// here and the server redirects back into the app. Defaults to the API server's callback.
  String get appleRedirectUri =>
      _appleRedirectUri.isNotEmpty ? _appleRedirectUri : '$apiBaseUrl/v1/auth/apple/callback';

  bool get googleConfigured => googleServerClientId.isNotEmpty;
  bool get microsoftConfigured => microsoftClientId.isNotEmpty;

  /// Sign in with Apple is built into iOS; Android needs a Services ID for the web flow.
  bool get appleAvailable => switch (defaultTargetPlatform) {
    TargetPlatform.iOS => true,
    TargetPlatform.android => appleServicesId.isNotEmpty,
    _ => false,
  };
}
