import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_web_auth_2/flutter_web_auth_2.dart';

import '../../../core/providers.dart';
import '../../health/application/sync_controller.dart';
import '../../health/domain/health_models.dart';
import '../domain/cloud_integration.dart';

final cloudIntegrationsProvider = FutureProvider.autoDispose<List<CloudIntegration>>(
  (ref) => ref.watch(integrationsApiProvider).list(),
);

/// Apps that delivered data recently (lets us show "Samsung Health ✓").
final recentSourcesProvider = FutureProvider.autoDispose<List<SourceActivity>>((ref) {
  ref.watch(SyncController.dataVersion);
  return ref.watch(healthApiProvider).sources(days: 30);
});

enum ConnectOutcome { connected, cancelled, failed }

class IntegrationActions {
  IntegrationActions(this._ref);

  final Ref _ref;

  /// Runs the provider's OAuth flow in a secure browser tab. The server holds the
  /// client secret and tokens; the app only sees the final redirect.
  Future<(ConnectOutcome, String?)> connect(String provider) async {
    final config = _ref.read(appConfigProvider);
    final api = _ref.read(integrationsApiProvider);
    try {
      final url = await api.authorizeUrl(provider, appRedirectUri: config.integrationRedirectUri);
      final result = await FlutterWebAuth2.authenticate(
        url: url.toString(),
        callbackUrlScheme: config.integrationCallbackScheme,
      );
      final params = Uri.parse(result).queryParameters;
      _ref.invalidate(cloudIntegrationsProvider);
      return params['status'] == 'success'
          ? (ConnectOutcome.connected, null)
          : (ConnectOutcome.failed, params['reason'] ?? 'unknown error');
    } on PlatformException catch (error) {
      if (error.code == 'CANCELED') return (ConnectOutcome.cancelled, null);
      return (ConnectOutcome.failed, error.message);
    } catch (error) {
      return (ConnectOutcome.failed, error.toString());
    }
  }

  Future<void> disconnect(String provider, {required bool purge}) async {
    await _ref.read(integrationsApiProvider).disconnect(provider, purge: purge);
    _ref.invalidate(cloudIntegrationsProvider);
    if (purge) _ref.read(SyncController.dataVersion.notifier).bump();
  }

  Future<void> syncNow(String provider) async {
    await _ref.read(integrationsApiProvider).sync(provider);
  }
}

final integrationActionsProvider = Provider<IntegrationActions>(IntegrationActions.new);
