import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:sign_in_with_apple_platform_interface/sign_in_with_apple_platform_interface.dart';

/// What the app asked Apple's web flow for.
typedef AppleWebFlowRequest = ({
  List<AppleIDAuthorizationScopes> scopes,
  WebAuthenticationOptions options,
  String? nonce,
});

/// Plays the Sign in with Apple plugin on Android: Apple's web flow in a Custom Tab, which ends
/// with the `signinwithapple://callback?...` deep link that the server's `/v1/auth/apple/callback`
/// redirects to.
///
/// The real plugin picks that flow with dart:io `Platform.isAndroid`, which neither
/// `debugDefaultTargetPlatformOverride` nor `TargetPlatformVariant` changes, so under
/// `flutter test` it always takes the iOS method-channel path. Tests of the Android-specific
/// arguments swap in this fake instead.
class FakeAppleWebFlow extends SignInWithApplePlatform {
  FakeAppleWebFlow._(this._callback);

  /// Uses the fake for the rest of the current test. [callback] returns the deep link's query
  /// parameters (`code`, `id_token`, `state`, `user`, `error`).
  static FakeAppleWebFlow install(FutureOr<Map<String, String>> Function() callback) {
    final original = SignInWithApplePlatform.instance;
    final fake = FakeAppleWebFlow._(callback);
    SignInWithApplePlatform.instance = fake;
    addTearDown(() => SignInWithApplePlatform.instance = original);
    return fake;
  }

  final FutureOr<Map<String, String>> Function() _callback;
  final requests = <AppleWebFlowRequest>[];

  @override
  Future<AuthorizationCredentialAppleID> getAppleIDCredential({
    required List<AppleIDAuthorizationScopes> scopes,
    WebAuthenticationOptions? webAuthenticationOptions,
    String? nonce,
    String? state,
  }) async {
    // Same check as the plugin's Android implementation.
    if (webAuthenticationOptions == null) {
      throw Exception('`webAuthenticationOptions` argument must be provided on Android.');
    }
    requests.add((scopes: scopes, options: webAuthenticationOptions, nonce: nonce));
    final deepLink = Uri(scheme: 'signinwithapple', host: 'callback', queryParameters: await _callback());
    return parseAuthorizationCredentialAppleIDFromDeeplink(deepLink);
  }
}
