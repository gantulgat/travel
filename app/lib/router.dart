import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'features/auth/application/auth_controller.dart';
import 'features/auth/presentation/sign_in_screen.dart';
import 'features/dashboard/presentation/dashboard_screen.dart';
import 'features/integrations/presentation/connections_screen.dart';
import 'features/legal/privacy_screen.dart';
import 'features/metrics/presentation/metric_detail_screen.dart';
import 'features/scale/presentation/scale_screen.dart';
import 'features/settings/presentation/settings_screen.dart';
import 'features/shell/home_shell.dart';
import 'features/workouts/presentation/workouts_screen.dart';

final routerProvider = Provider<GoRouter>((ref) {
  // Re-evaluate redirects whenever the auth status changes.
  final authStatus = ValueNotifier<AuthStatus>(ref.read(authControllerProvider).status);
  ref.listen(authControllerProvider.select((s) => s.status), (_, status) => authStatus.value = status);
  ref.onDispose(authStatus.dispose);

  return GoRouter(
    initialLocation: '/today',
    refreshListenable: authStatus,
    redirect: (context, state) {
      final location = state.matchedLocation;
      return switch (authStatus.value) {
        AuthStatus.unknown => location == '/splash' ? null : '/splash',
        AuthStatus.signedOut => location == '/sign-in' || location == '/privacy' ? null : '/sign-in',
        AuthStatus.signedIn => location == '/sign-in' || location == '/splash' ? '/today' : null,
      };
    },
    routes: [
      GoRoute(
        path: '/splash',
        builder: (_, _) => const Scaffold(body: Center(child: CircularProgressIndicator())),
      ),
      GoRoute(path: '/sign-in', builder: (_, _) => const SignInScreen()),
      GoRoute(path: '/privacy', builder: (_, _) => const PrivacyScreen()),
      GoRoute(
        path: '/metric/:type',
        builder: (_, state) => MetricDetailScreen(type: state.pathParameters['type']!),
      ),
      GoRoute(path: '/scale', builder: (_, _) => const ScaleScreen()),
      StatefulShellRoute.indexedStack(
        builder: (_, _, shell) => HomeShell(shell: shell),
        branches: [
          StatefulShellBranch(
            routes: [GoRoute(path: '/today', builder: (_, _) => const DashboardScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/workouts', builder: (_, _) => const WorkoutsScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/connections', builder: (_, _) => const ConnectionsScreen())],
          ),
          StatefulShellBranch(
            routes: [GoRoute(path: '/settings', builder: (_, _) => const SettingsScreen())],
          ),
        ],
      ),
    ],
  );
});
