import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/providers.dart';
import '../application/auth_controller.dart';
import '../data/sso_client.dart';

class SignInScreen extends ConsumerWidget {
  const SignInScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final auth = ref.watch(authControllerProvider);
    final config = ref.watch(appConfigProvider);
    final controller = ref.read(authControllerProvider.notifier);
    final theme = Theme.of(context);

    ref.listen(authControllerProvider.select((s) => s.error), (_, error) {
      if (error == null) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error)));
      controller.clearError();
    });

    return Scaffold(
      body: SafeArea(
        child: Center(
          // Scrolls on short screens, in landscape and with large accessibility text.
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 420),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Icon(Icons.favorite_rounded, size: 72, color: theme.colorScheme.primary),
                  const SizedBox(height: 16),
                  Text('Whole Health', textAlign: TextAlign.center, style: theme.textTheme.headlineMedium),
                  const SizedBox(height: 8),
                  Text(
                    'Steps, sleep, heart, body composition and workouts from every app and device — in one place.',
                    textAlign: TextAlign.center,
                    style: theme.textTheme.bodyLarge?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                  ),
                  const SizedBox(height: 40),
                  _ProviderButton(
                    key: const Key('google-sign-in'),
                    label: 'Continue with Google',
                    icon: Icons.g_mobiledata,
                    busy: auth.busyProvider == IdentityProvider.google,
                    onPressed: auth.busy || !config.googleConfigured
                        ? null
                        : () => controller.signIn(IdentityProvider.google),
                  ),
                  const SizedBox(height: 12),
                  _ProviderButton(
                    key: const Key('microsoft-sign-in'),
                    label: 'Continue with Microsoft',
                    icon: Icons.window,
                    busy: auth.busyProvider == IdentityProvider.microsoft,
                    onPressed: auth.busy || !config.microsoftConfigured
                        ? null
                        : () => controller.signIn(IdentityProvider.microsoft),
                  ),
                  if (!config.googleConfigured || !config.microsoftConfigured) ...[
                    const SizedBox(height: 12),
                    Text(
                      'Some sign-in options are not configured in this build (see docs/AUTH_SETUP.md).',
                      textAlign: TextAlign.center,
                      style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
                    ),
                  ],
                  const SizedBox(height: 32),
                  Text(
                    'Your health data is encrypted in transit, stored on your organisation\'s server, and never sold or used for advertising.',
                    textAlign: TextAlign.center,
                    style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
                  ),
                  TextButton(onPressed: () => context.push('/privacy'), child: const Text('Privacy')),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _ProviderButton extends StatelessWidget {
  const _ProviderButton({
    super.key,
    required this.label,
    required this.icon,
    required this.busy,
    required this.onPressed,
  });

  final String label;
  final IconData icon;
  final bool busy;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return FilledButton.tonalIcon(
      style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(52)),
      onPressed: onPressed,
      icon: busy
          ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2))
          : Icon(icon, size: 28),
      label: Text(label),
    );
  }
}
