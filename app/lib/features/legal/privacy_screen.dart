import 'package:flutter/material.dart';

/// In-app privacy summary. Health Connect's permission screen links here, and
/// Apple/Google review expects it. Replace with your organisation's policy text.
class PrivacyScreen extends StatelessWidget {
  const PrivacyScreen({super.key});

  static const _sections = <(String, String)>[
    (
      'What we collect',
      'Health data you choose to share from Apple Health, Health Connect, connected accounts (Strava, Withings, '
          'Fitbit/Google Health) and Bluetooth scales: activity, workouts, heart rate, sleep, body measurements, '
          'vitals and nutrition. We also store your name and email from your Google, Microsoft or Apple sign-in.',
    ),
    (
      'How we use it',
      'Only to show you your own health information and trends. We do not sell your data, use it for advertising, '
          'or share it with third parties. Health data from Apple HealthKit and Health Connect is never used for '
          'marketing or data mining.',
    ),
    (
      'Where it is stored',
      'On the Whole Health server operated by your organisation, encrypted in transit (TLS) and, for third-party '
          'access tokens, encrypted at rest.',
    ),
    (
      'Your controls',
      'Revoke access at any time in Apple Health / Health Connect settings or by disconnecting an account in '
          'Connections. Settings → Export my data downloads everything we hold. Settings → Delete account '
          'permanently erases it.',
    ),
  ];

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Scaffold(
      appBar: AppBar(title: const Text('Privacy')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          for (final (title, body) in _sections) ...[
            Text(title, style: theme.textTheme.titleMedium),
            const SizedBox(height: 6),
            Text(body, style: theme.textTheme.bodyMedium),
            const SizedBox(height: 20),
          ],
        ],
      ),
    );
  }
}
