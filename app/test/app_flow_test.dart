import 'dart:async';
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:sign_in_with_apple/sign_in_with_apple.dart';
import 'package:whole_health/app.dart';
import 'package:whole_health/core/api/api_client.dart';
import 'package:whole_health/core/auth/token_store.dart';
import 'package:whole_health/core/config/app_config.dart';
import 'package:whole_health/core/providers.dart';
import 'package:whole_health/core/storage/app_preferences.dart';
import 'package:whole_health/features/auth/data/apple_nonce.dart';
import 'package:whole_health/features/auth/data/sso_client.dart';
import 'package:whole_health/features/health/data/device_health_reader.dart';

import 'support/fake_apple_web_flow.dart';

class FakeSso implements SsoClient {
  IdentityProvider? requested;
  Object? failure;

  @override
  Future<SsoCredential> obtainCredential(IdentityProvider provider) async {
    requested = provider;
    if (failure != null) throw failure!;
    return SsoCredential(idToken: 'fake-id-token-for-${provider.name}');
  }

  @override
  Future<void> signOut() async {}
}

class MockReader extends Mock implements DeviceHealthReader {}

class MockPrefs extends Mock implements AppPreferences {}

class FakeServer implements HttpClientAdapter {
  final requests = <RequestOptions>[];

  @override
  Future<ResponseBody> fetch(
    RequestOptions options,
    Stream<Uint8List>? requestStream,
    Future<void>? cancelFuture,
  ) async {
    requests.add(options);
    final (status, body) = _route(options);
    return ResponseBody.fromString(
      jsonEncode(body),
      status,
      headers: {
        Headers.contentTypeHeader: [Headers.jsonContentType],
      },
    );
  }

  (int, Object?) _route(RequestOptions o) {
    final today = DateTime.now();
    String day(int offset) => DateTime(today.year, today.month, today.day - offset).toIso8601String().substring(0, 10);
    Map<String, Object?> value(
      String type,
      double v,
      String unit, {
      int offset = 0,
      String source = 'health_connect:com.sec.android.app.shealth',
    }) => {
      'date': day(offset),
      'type': type,
      'unit': unit,
      'aggregation': 'sum',
      'value': v,
      'count': 3,
      'source': source,
      'sources': [],
    };
    switch (o.path) {
      case '/v1/auth/sign-in':
        return (
          200,
          {
            'accessToken': 'access',
            'refreshToken': 'refresh',
            'tokenType': 'Bearer',
            'expiresIn': 900,
            'user': {'id': 'u1', 'email': 'ada@example.com', 'displayName': 'Ada'},
            'isNewUser': true,
          },
        );
      case '/v1/me':
        return (
          200,
          {
            'id': 'u1',
            'email': 'ada@example.com',
            'displayName': 'Ada',
            'avatarUrl': null,
            'preferences': {'timezone': 'UTC', 'units': 'metric'},
            'identities': [
              {'id': 'i1', 'provider': 'google', 'email': 'ada@example.com', 'createdAt': '2026-10-01T00:00:00Z'},
            ],
            'createdAt': '2026-10-01T00:00:00Z',
          },
        );
      case '/v1/health/summary/daily':
        final types = (o.queryParameters['types'] as String?) ?? '';
        if (types == 'weight') return (200, {'from': day(89), 'to': day(0), 'timeZone': 'UTC', 'days': []});
        return (
          200,
          {
            'from': day(6),
            'to': day(0),
            'timeZone': 'UTC',
            'days': [
              value('steps', 8123, 'count'),
              value('steps', 10400, 'count', offset: 1),
              value('sleep_total', 420, 'min'),
              value('sleep_deep', 90, 'min'),
              value('sleep_light', 240, 'min'),
              value('sleep_rem', 90, 'min'),
            ],
          },
        );
      case '/v1/health/latest':
        return (
          200,
          {
            'items': [
              {
                'type': 'weight',
                'value': 72.36,
                'unit': 'kg',
                'startTime': today.toUtc().toIso8601String(),
                'endTime': today.toUtc().toIso8601String(),
                'source': 'withings:withings',
              },
            ],
          },
        );
      case '/v1/workouts':
        return (
          200,
          {
            'items': [
              {
                'id': 'w1',
                'sourcePlatform': 'strava',
                'sourceApp': 'strava',
                'externalId': '9001',
                'activityType': 'running',
                'name': 'Morning Run',
                'startTime': today.toUtc().toIso8601String(),
                'endTime': today.toUtc().toIso8601String(),
                'durationSeconds': 3600,
                'distanceMeters': 10000,
                'energyKcal': 650,
              },
            ],
            'nextBefore': null,
          },
        );
      default:
        return (
          404,
          {
            'error': {'code': 'not_found', 'message': 'no fake for ${o.path}'},
          },
        );
    }
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  late FakeSso sso;
  late FakeServer server;
  late InMemoryTokenStore tokens;
  late MockReader reader;
  late MockPrefs prefs;

  setUp(() {
    sso = FakeSso();
    server = FakeServer();
    tokens = InMemoryTokenStore();
    reader = MockReader();
    prefs = MockPrefs();
    when(() => reader.status()).thenAnswer((_) async => DeviceHealthStatus.available);
    when(() => prefs.healthPermissionsRequested()).thenAnswer((_) async => true);
    when(() => prefs.lastDeviceSync()).thenAnswer((_) async => null);
    when(() => prefs.lastSyncError()).thenAnswer((_) async => null);
    when(() => prefs.backgroundSyncEnabled()).thenAnswer((_) async => false);
  });

  /// [appleServicesId] enables Sign in with Apple on Android (the default test platform).
  /// [platformSso] uses the real SSO client; the test fakes the Apple plugin underneath it.
  Widget app({String appleServicesId = '', bool platformSso = false}) {
    final config = AppConfig(
      apiBaseUrl: 'https://api.test',
      googleServerClientId: 'web-client',
      googleIosClientId: 'ios-client',
      microsoftClientId: 'ms-client',
      microsoftTenant: 'common',
      microsoftRedirectUri: 'com.example.wholehealth://oauthredirect',
      integrationCallbackScheme: 'wholehealth',
      appleServicesId: appleServicesId,
      appleRedirectUri: '',
    );
    return ProviderScope(
      retry: (_, _) => null,
      overrides: [
        appConfigProvider.overrideWithValue(config),
        tokenStoreProvider.overrideWithValue(tokens),
        ssoClientProvider.overrideWithValue(platformSso ? PlatformSsoClient(config) : sso),
        appPreferencesProvider.overrideWithValue(prefs),
        deviceHealthReaderProvider.overrideWithValue(reader),
        apiClientProvider.overrideWith((ref) {
          final dio = Dio()..httpClientAdapter = server;
          return ApiClient(baseUrl: config.apiBaseUrl, tokenStore: ref.watch(tokenStoreProvider), dio: dio);
        }),
      ],
      child: const WholeHealthApp(),
    );
  }

  testWidgets('signs in with Google and shows the dashboard', (tester) async {
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();

    expect(find.text('Continue with Google'), findsOneWidget);
    expect(find.text('Continue with Microsoft'), findsOneWidget);
    // Android without an Apple Services ID cannot run Apple's web flow.
    expect(find.byKey(const Key('apple-sign-in')), findsNothing);

    await tester.tap(find.byKey(const Key('google-sign-in')));
    await tester.pumpAndSettle();

    expect(sso.requested, IdentityProvider.google);
    final signIn = server.requests.firstWhere((r) => r.path == '/v1/auth/sign-in');
    expect(signIn.data, {'provider': 'google', 'idToken': 'fake-id-token-for-google'});
    expect((await tokens.read())!.accessToken, 'access');

    expect(find.text('Today'), findsWidgets);
    expect(find.text('8,123 steps', findRichText: true), findsOneWidget);
    await tester.scrollUntilVisible(find.text('7 h 00 m'), 300);
    expect(find.text('7 h 00 m'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('72.4 kg'), 300);
    expect(find.text('72.4 kg'), findsOneWidget);
    await tester.scrollUntilVisible(find.text('Morning Run'), 300);
    expect(find.text('Morning Run'), findsOneWidget);
    expect(
      server.requests.where((r) => r.path == '/v1/health/summary/daily').first.headers['authorization'],
      'Bearer access',
    );
  });

  testWidgets('shows sign-in errors and stays on the sign-in screen', (tester) async {
    sso.failure = const SsoException('Microsoft sign-in failed.');
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('microsoft-sign-in')));
    await tester.pumpAndSettle();

    expect(find.text('Microsoft sign-in failed.'), findsOneWidget);
    expect(find.text('Continue with Microsoft'), findsOneWidget);
    expect(await tokens.read(), isNull);
  });

  testWidgets('a cancelled sign-in is silent', (tester) async {
    sso.failure = const SsoCancelledException();
    await tester.pumpWidget(app());
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('google-sign-in')));
    await tester.pumpAndSettle();
    expect(find.byType(SnackBar), findsNothing);
  });

  testWidgets('signs in with Apple through the web flow on Android', (tester) async {
    // Apple's form_post fields as the server's callback forwards them into the app.
    final apple = FakeAppleWebFlow.install(
      () => {
        'code': 'apple-authorization-code',
        'id_token': 'apple-identity-token',
        'user': jsonEncode({
          'name': {'firstName': 'Ada', 'lastName': 'Lovelace'},
          'email': 'ada@privaterelay.appleid.com',
        }),
      },
    );

    await tester.pumpWidget(app(appleServicesId: 'com.example.wholehealth.signin', platformSso: true));
    await tester.pumpAndSettle();

    final button = find.byKey(const Key('apple-sign-in'));
    expect(find.text('Continue with Apple'), findsOneWidget);
    // Android lists Apple after the other providers.
    expect(tester.getTopLeft(button).dy, greaterThan(tester.getTopLeft(find.byKey(const Key('google-sign-in'))).dy));
    await tester.ensureVisible(button);
    await tester.tap(button);
    await tester.pumpAndSettle();

    final request = apple.requests.single;
    expect(request.options.clientId, 'com.example.wholehealth.signin');
    expect(request.options.redirectUri.toString(), 'https://api.test/v1/auth/apple/callback');
    expect(request.scopes, [AppleIDAuthorizationScopes.email, AppleIDAuthorizationScopes.fullName]);
    final signIn = server.requests.firstWhere((r) => r.path == '/v1/auth/sign-in');
    final body = signIn.data as Map<String, Object?>;
    expect(body, {
      'provider': 'apple',
      'idToken': 'apple-identity-token',
      'nonce': isA<String>(),
      'authorizationCode': 'apple-authorization-code',
      'fullName': {'givenName': 'Ada', 'familyName': 'Lovelace'},
    });
    // Apple gets the hash; the server gets the raw value to hash and compare with the token.
    expect(request.nonce, sha256Hex(body['nonce']! as String));
    expect((await tokens.read())!.accessToken, 'access');
    expect(find.text('Today'), findsWidgets);
  });

  testWidgets('offers Apple first on iOS and signs in natively without a Services ID', (tester) async {
    final channelCalls = <MethodCall>[];
    final messenger = tester.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(SignInWithApple.channel, (call) async {
      channelCalls.add(call);
      return {
        'type': 'appleid',
        'userIdentifier': '001234.abcdef',
        'identityToken': 'apple-identity-token',
        'authorizationCode': 'apple-authorization-code',
        'givenName': 'Ada',
        'familyName': 'Lovelace',
        'email': 'ada@privaterelay.appleid.com',
      };
    });
    addTearDown(() => messenger.setMockMethodCallHandler(SignInWithApple.channel, null));

    await tester.pumpWidget(app(platformSso: true));
    await tester.pumpAndSettle();

    final apple = find.byKey(const Key('apple-sign-in'));
    expect(apple, findsOneWidget);
    expect(tester.getTopLeft(apple).dy, lessThan(tester.getTopLeft(find.byKey(const Key('google-sign-in'))).dy));
    expect(tester.widget<SignInWithAppleButton>(apple).style, SignInWithAppleButtonStyle.black);
    await tester.tap(apple);
    await tester.pumpAndSettle();

    final request = (channelCalls.single.arguments as List<Object?>).single! as Map<Object?, Object?>;
    expect(request['scopes'], ['email', 'fullName']);
    final body = server.requests.firstWhere((r) => r.path == '/v1/auth/sign-in').data as Map<String, Object?>;
    expect(body, {
      'provider': 'apple',
      'idToken': 'apple-identity-token',
      'nonce': isA<String>(),
      'authorizationCode': 'apple-authorization-code',
      'fullName': {'givenName': 'Ada', 'familyName': 'Lovelace'},
    });
    expect(request['nonce'], sha256Hex(body['nonce']! as String));
    expect(find.text('Today'), findsWidgets);
  }, variant: TargetPlatformVariant.only(TargetPlatform.iOS));

  testWidgets('shows progress while Apple is open, and a cancel is silent', (tester) async {
    final userDecision = Completer<void>();
    // The user taps Cancel on Apple's page.
    FakeAppleWebFlow.install(() async {
      await userDecision.future;
      return {'error': 'user_cancelled_authorize'};
    });

    await tester.pumpWidget(app(appleServicesId: 'com.example.wholehealth.signin', platformSso: true));
    await tester.pumpAndSettle();
    final apple = find.byKey(const Key('apple-sign-in'));
    FilledButton google() => tester.widget<FilledButton>(
      find.descendant(of: find.byKey(const Key('google-sign-in')), matching: find.byType(FilledButton)),
    );
    await tester.ensureVisible(apple);
    await tester.tap(apple);
    await tester.pump();

    expect(find.byType(CircularProgressIndicator), findsOneWidget);
    expect(google().onPressed, isNull);
    expect(apple.hitTestable(), findsNothing);

    userDecision.complete();
    await tester.pumpAndSettle();

    expect(find.byType(SnackBar), findsNothing);
    expect(find.byType(CircularProgressIndicator), findsNothing);
    expect(server.requests.where((r) => r.path == '/v1/auth/sign-in'), isEmpty);
    expect(google().onPressed, isNotNull);
    expect(apple.hitTestable(), findsOneWidget);
  });
}
