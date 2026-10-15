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

  String get integrationRedirectUri => '$integrationCallbackScheme://integrations/callback';

  bool get googleConfigured => googleServerClientId.isNotEmpty;
  bool get microsoftConfigured => microsoftClientId.isNotEmpty;
}
