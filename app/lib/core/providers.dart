import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../features/auth/application/auth_controller.dart';
import '../features/auth/data/account_api.dart';
import '../features/auth/data/auth_repository.dart';
import '../features/auth/data/sso_client.dart';
import '../features/health/application/device_sync_service.dart';
import '../features/health/data/device_health_reader.dart';
import '../features/health/data/health_api.dart';
import '../features/integrations/data/integrations_api.dart';
import '../features/workouts/data/workouts_api.dart';
import 'api/api_client.dart';
import 'auth/token_store.dart';
import 'config/app_config.dart';
import 'storage/app_preferences.dart';

/// Dependency graph. Tests override the leaves (config, token store, SSO, reader).
final appConfigProvider = Provider<AppConfig>((ref) => AppConfig.fromEnvironment);
final tokenStoreProvider = Provider<TokenStore>((ref) => SecureTokenStore());
final appPreferencesProvider = Provider<AppPreferences>((ref) => AppPreferences());
final ssoClientProvider = Provider<SsoClient>((ref) => PlatformSsoClient(ref.watch(appConfigProvider)));
final deviceHealthReaderProvider = Provider<DeviceHealthReader>((ref) => DeviceHealthReader());

final apiClientProvider = Provider<ApiClient>((ref) {
  final client = ApiClient(baseUrl: ref.watch(appConfigProvider).apiBaseUrl, tokenStore: ref.watch(tokenStoreProvider));
  client.onSessionExpired = () => ref.read(authControllerProvider.notifier).sessionExpired();
  return client;
});

final authRepositoryProvider = Provider<AuthRepository>(
  (ref) => AuthRepository(
    api: ref.watch(apiClientProvider),
    tokens: ref.watch(tokenStoreProvider),
    sso: ref.watch(ssoClientProvider),
    prefs: ref.watch(appPreferencesProvider),
  ),
);

final accountApiProvider = Provider<AccountApi>((ref) => AccountApi(ref.watch(apiClientProvider)));
final healthApiProvider = Provider<HealthApi>((ref) => HealthApi(ref.watch(apiClientProvider)));
final workoutsApiProvider = Provider<WorkoutsApi>((ref) => WorkoutsApi(ref.watch(apiClientProvider)));
final integrationsApiProvider = Provider<IntegrationsApi>((ref) => IntegrationsApi(ref.watch(apiClientProvider)));

final deviceSyncServiceProvider = Provider<DeviceSyncService>(
  (ref) => DeviceSyncService(
    api: ref.watch(healthApiProvider),
    reader: ref.watch(deviceHealthReaderProvider),
    prefs: ref.watch(appPreferencesProvider),
  ),
);
