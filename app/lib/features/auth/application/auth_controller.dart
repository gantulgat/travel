import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_timezone/flutter_timezone.dart';

import '../../../core/providers.dart';
import '../../health/application/background_sync.dart';
import '../data/sso_client.dart';

enum AuthStatus { unknown, signedOut, signedIn }

class AuthState {
  const AuthState({required this.status, this.busyProvider, this.error});

  final AuthStatus status;

  /// Provider whose sign-in is in progress (drives the button spinner).
  final IdentityProvider? busyProvider;
  final String? error;

  bool get busy => busyProvider != null;
}

final authControllerProvider = NotifierProvider<AuthController, AuthState>(AuthController.new);

class AuthController extends Notifier<AuthState> {
  @override
  AuthState build() {
    Future.microtask(_restore);
    return const AuthState(status: AuthStatus.unknown);
  }

  Future<void> _restore() async {
    final signedIn = await ref.read(authRepositoryProvider).hasSession();
    state = AuthState(status: signedIn ? AuthStatus.signedIn : AuthStatus.signedOut);
    if (signedIn) unawaited(_onSignedIn());
  }

  Future<void> signIn(IdentityProvider provider) async {
    if (state.busy) return;
    state = AuthState(status: AuthStatus.signedOut, busyProvider: provider);
    try {
      await ref.read(authRepositoryProvider).signIn(provider);
      state = const AuthState(status: AuthStatus.signedIn);
      unawaited(_onSignedIn());
    } on SsoCancelledException {
      state = const AuthState(status: AuthStatus.signedOut);
    } catch (error) {
      state = AuthState(status: AuthStatus.signedOut, error: error.toString());
    }
  }

  Future<void> signOut() async {
    await BackgroundSync.cancel().catchError((Object _) {});
    await ref.read(authRepositoryProvider).signOut();
    state = const AuthState(status: AuthStatus.signedOut);
  }

  /// Called after the account was deleted on the server.
  Future<void> accountDeleted() async {
    await BackgroundSync.cancel().catchError((Object _) {});
    await ref.read(authRepositoryProvider).forgetSession();
    state = const AuthState(status: AuthStatus.signedOut);
  }

  /// The refresh token was rejected (expired, revoked or reused).
  void sessionExpired() {
    if (state.status == AuthStatus.signedIn) {
      state = const AuthState(status: AuthStatus.signedOut, error: 'Your session expired. Please sign in again.');
    }
  }

  void clearError() {
    if (state.error != null) state = AuthState(status: state.status);
  }

  /// Keeps the server's time zone (used to group data into days) in line with the phone,
  /// and (re)schedules background sync.
  Future<void> _onSignedIn() async {
    try {
      final tz = await FlutterTimezone.getLocalTimezone();
      final account = ref.read(accountApiProvider);
      final profile = await account.profile();
      if (profile.timezone != tz.identifier) await account.update(timezone: tz.identifier);
    } catch (error) {
      debugPrint('Could not update time zone: $error');
    }
    try {
      if (await ref.read(appPreferencesProvider).backgroundSyncEnabled()) await BackgroundSync.schedule();
    } catch (error) {
      debugPrint('Could not schedule background sync: $error');
    }
  }
}
