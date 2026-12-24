import 'dart:convert';
import 'dart:math';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:sign_in_with_apple/sign_in_with_apple.dart';
import 'package:whole_health/core/config/app_config.dart';
import 'package:whole_health/features/auth/data/apple_nonce.dart';
import 'package:whole_health/features/auth/data/sso_client.dart';

import 'support/fake_apple_web_flow.dart';

AppConfig _config({String appleServicesId = '', String appleRedirectUri = ''}) => AppConfig(
  apiBaseUrl: 'https://api.example.com',
  googleServerClientId: '',
  googleIosClientId: '',
  microsoftClientId: '',
  microsoftTenant: 'common',
  microsoftRedirectUri: 'com.example.wholehealth://oauthredirect',
  integrationCallbackScheme: 'wholehealth',
  appleServicesId: appleServicesId,
  appleRedirectUri: appleRedirectUri,
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('AppleNonce', () {
    test('hashes the raw nonce as lowercase hex SHA-256', () {
      expect(sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
      expect(AppleNonce('abc').hashed, sha256Hex('abc'));
    });

    test('generates 32 random bytes as unpadded base64url', () {
      final nonce = AppleNonce.generate();
      expect(nonce.raw, matches(RegExp(r'^[A-Za-z0-9_-]{43}$')));
      expect(nonce.hashed, matches(RegExp(r'^[0-9a-f]{64}$')));
      expect(nonce.hashed, sha256Hex(nonce.raw));
    });

    test('is different every time', () {
      final raws = {for (var i = 0; i < 100; i++) AppleNonce.generate().raw};
      expect(raws, hasLength(100));
    });

    test('draws its bytes from the given random source', () {
      expect(AppleNonce.generate(Random(7)).raw, AppleNonce.generate(Random(7)).raw);
      expect(AppleNonce.generate(Random(7)).raw, isNot(AppleNonce.generate(Random(8)).raw));
    });
  });

  group('SsoCredential.toRequestBody', () {
    test('sends only the ID token for Google and Microsoft', () {
      expect(const SsoCredential(idToken: 'token').toRequestBody(IdentityProvider.microsoft), {
        'provider': 'microsoft',
        'idToken': 'token',
      });
    });

    test('sends the Apple nonce, authorization code and name', () {
      const credential = SsoCredential(
        idToken: 'token',
        nonce: 'raw',
        authorizationCode: 'code',
        givenName: 'Ada',
        familyName: 'Lovelace',
      );
      expect(credential.toRequestBody(IdentityProvider.apple), {
        'provider': 'apple',
        'idToken': 'token',
        'nonce': 'raw',
        'authorizationCode': 'code',
        'fullName': {'givenName': 'Ada', 'familyName': 'Lovelace'},
      });
    });

    test('leaves out the name when Apple did not share it', () {
      const credential = SsoCredential(idToken: 'token', nonce: 'raw', authorizationCode: 'code');
      expect(credential.toRequestBody(IdentityProvider.apple).containsKey('fullName'), isFalse);
    });
  });

  group('AppConfig', () {
    test('derives the Apple redirect URI from the API base URL unless overridden', () {
      expect(_config().appleRedirectUri, 'https://api.example.com/v1/auth/apple/callback');
      expect(
        _config(appleRedirectUri: 'https://tunnel.example.com/v1/auth/apple/callback').appleRedirectUri,
        'https://tunnel.example.com/v1/auth/apple/callback',
      );
    });

    test('offers Apple on iOS always and on Android only with a Services ID', () {
      try {
        debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
        expect(_config().appleAvailable, isTrue);
        debugDefaultTargetPlatformOverride = TargetPlatform.android;
        expect(_config().appleAvailable, isFalse);
        expect(_config(appleServicesId: 'com.example.wholehealth.signin').appleAvailable, isTrue);
      } finally {
        debugDefaultTargetPlatformOverride = null;
      }
    });
  });

  group('PlatformSsoClient (Apple, iOS native flow)', () {
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    // iOS builds have no Services ID: the native sheet signs in with the bundle ID.
    final client = PlatformSsoClient(_config());

    setUp(() {
      debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
      addTearDown(() => debugDefaultTargetPlatformOverride = null);
    });

    void respond(Future<Object?> Function(MethodCall call) handler) {
      messenger.setMockMethodCallHandler(SignInWithApple.channel, handler);
      addTearDown(() => messenger.setMockMethodCallHandler(SignInWithApple.channel, null));
    }

    test('returns the raw nonce whose hash Apple received', () async {
      Map<Object?, Object?>? request;
      respond((call) async {
        request = (call.arguments as List<Object?>).single! as Map<Object?, Object?>;
        return {'type': 'appleid', 'identityToken': 'token', 'authorizationCode': 'code', 'givenName': ' '};
      });

      final credential = await client.obtainCredential(IdentityProvider.apple);

      expect(request!['scopes'], ['email', 'fullName']);
      expect(credential.idToken, 'token');
      expect(credential.authorizationCode, 'code');
      expect(request!['nonce'], sha256Hex(credential.nonce!));
      // Blank names (the user cleared them on Apple's sheet) are not sent.
      expect(credential.givenName, isNull);
      expect(credential.familyName, isNull);
    });

    test('maps cancellation to SsoCancelledException', () async {
      respond((call) async => throw PlatformException(code: 'authorization-error/canceled'));
      await expectLater(client.obtainCredential(IdentityProvider.apple), throwsA(isA<SsoCancelledException>()));
    });

    test('reports other Apple errors', () async {
      respond((call) async => throw PlatformException(code: 'authorization-error/failed', message: 'nope'));
      await expectLater(client.obtainCredential(IdentityProvider.apple), throwsA(isA<SsoException>()));
    });

    test('rejects a credential without an identity token', () async {
      respond((call) async => {'type': 'appleid', 'authorizationCode': 'code'});
      await expectLater(
        client.obtainCredential(IdentityProvider.apple),
        throwsA(isA<SsoException>().having((e) => e.message, 'message', contains('ID token'))),
      );
    });
  });

  group('PlatformSsoClient (Apple, Android web flow)', () {
    setUp(() {
      debugDefaultTargetPlatformOverride = TargetPlatform.android;
      addTearDown(() => debugDefaultTargetPlatformOverride = null);
    });

    // Apple's form_post fields as the server's callback forwards them. `user` is only sent on the
    // first authorization.
    Map<String, String> firstAuthorization() => {
      'code': 'code',
      'id_token': 'token',
      'user': jsonEncode({
        'name': {'firstName': 'Ada', 'lastName': 'Lovelace'},
        'email': 'ada@privaterelay.appleid.com',
      }),
    };

    test('runs the web flow with the Services ID and the server callback', () async {
      final apple = FakeAppleWebFlow.install(firstAuthorization);

      final credential = await PlatformSsoClient(_config(appleServicesId: 'com.example.wholehealth.signin'))
          .obtainCredential(IdentityProvider.apple);

      final request = apple.requests.single;
      expect(request.options.clientId, 'com.example.wholehealth.signin');
      expect(request.options.redirectUri.toString(), 'https://api.example.com/v1/auth/apple/callback');
      expect(request.scopes, [AppleIDAuthorizationScopes.email, AppleIDAuthorizationScopes.fullName]);
      expect(request.nonce, sha256Hex(credential.nonce!));
      expect(credential.idToken, 'token');
      expect(credential.authorizationCode, 'code');
      expect(credential.givenName, 'Ada');
      expect(credential.familyName, 'Lovelace');
    });

    test('uses APPLE_REDIRECT_URI as the return URL when set', () async {
      final apple = FakeAppleWebFlow.install(firstAuthorization);

      await PlatformSsoClient(
        _config(
          appleServicesId: 'com.example.wholehealth.signin',
          appleRedirectUri: 'https://tunnel.example.com/v1/auth/apple/callback',
        ),
      ).obtainCredential(IdentityProvider.apple);

      final options = apple.requests.single.options;
      expect(options.clientId, 'com.example.wholehealth.signin');
      expect(options.redirectUri.toString(), 'https://tunnel.example.com/v1/auth/apple/callback');
    });

    test('sends no name on later authorizations', () async {
      FakeAppleWebFlow.install(() => {'code': 'code', 'id_token': 'token'});

      final credential = await PlatformSsoClient(_config(appleServicesId: 'com.example.wholehealth.signin'))
          .obtainCredential(IdentityProvider.apple);

      expect(credential.toRequestBody(IdentityProvider.apple).containsKey('fullName'), isFalse);
    });

    test("maps Cancel on Apple's page to SsoCancelledException", () async {
      FakeAppleWebFlow.install(() => {'error': 'user_cancelled_authorize'});
      await expectLater(
        PlatformSsoClient(_config(appleServicesId: 'com.example.wholehealth.signin'))
            .obtainCredential(IdentityProvider.apple),
        throwsA(isA<SsoCancelledException>()),
      );
    });

    test('refuses without a Services ID', () async {
      final apple = FakeAppleWebFlow.install(firstAuthorization);
      await expectLater(
        PlatformSsoClient(_config()).obtainCredential(IdentityProvider.apple),
        throwsA(isA<SsoException>()),
      );
      expect(apple.requests, isEmpty);
    });
  });
}
