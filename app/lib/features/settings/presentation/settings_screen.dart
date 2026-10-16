import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:package_info_plus/package_info_plus.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

import '../../../core/format/formatters.dart';
import '../../../core/providers.dart';
import '../../auth/application/auth_controller.dart';
import '../../auth/data/sso_client.dart';
import '../../auth/domain/user_profile.dart';
import '../../dashboard/application/dashboard_providers.dart';
import '../../health/application/background_sync.dart';
import '../../health/application/sync_controller.dart';

final _backgroundSyncProvider = FutureProvider.autoDispose<bool>(
  (ref) => ref.watch(appPreferencesProvider).backgroundSyncEnabled(),
);
final _packageInfoProvider = FutureProvider<PackageInfo>((ref) => PackageInfo.fromPlatform());

class SettingsScreen extends ConsumerWidget {
  const SettingsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final profile = ref.watch(profileProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Settings')),
      body: profile.when(
        loading: () => const Center(child: CircularProgressIndicator()),
        error: (error, _) => Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(error.toString(), textAlign: TextAlign.center),
              TextButton(onPressed: () => ref.invalidate(profileProvider), child: const Text('Retry')),
              TextButton(
                onPressed: () => ref.read(authControllerProvider.notifier).signOut(),
                child: const Text('Sign out'),
              ),
            ],
          ),
        ),
        data: (user) => _SettingsBody(user: user),
      ),
    );
  }
}

class _SettingsBody extends ConsumerWidget {
  const _SettingsBody({required this.user});

  final UserProfile user;

  void _toast(BuildContext context, String message) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final theme = Theme.of(context);
    final sync = ref.watch(syncControllerProvider);
    final background = ref.watch(_backgroundSyncProvider).value ?? true;
    final linked = user.identities.map((i) => i.provider).toSet();
    final config = ref.watch(appConfigProvider);

    Future<void> setUnits(String units) async {
      try {
        await ref.read(accountApiProvider).update(units: units);
        ref.invalidate(profileProvider);
      } catch (error) {
        if (context.mounted) _toast(context, error.toString());
      }
    }

    Future<void> link(IdentityProvider provider) async {
      try {
        await ref.read(authRepositoryProvider).link(provider);
        ref.invalidate(profileProvider);
        if (context.mounted) _toast(context, '${provider.label} linked');
      } on SsoCancelledException {
        return;
      } catch (error) {
        if (context.mounted) _toast(context, error.toString());
      }
    }

    Future<void> unlink(LinkedIdentity identity) async {
      try {
        await ref.read(accountApiProvider).unlinkIdentity(identity.id);
        ref.invalidate(profileProvider);
      } catch (error) {
        if (context.mounted) _toast(context, error.toString());
      }
    }

    Future<void> exportData() async {
      _toast(context, 'Preparing your export…');
      try {
        final body = await ref.read(accountApiProvider).export();
        final dir = await getTemporaryDirectory();
        final file = File('${dir.path}/whole-health-export-${isoDate(DateTime.now())}.ndjson');
        await file.writeAsString(body);
        await SharePlus.instance.share(ShareParams(files: [XFile(file.path)], subject: 'Whole Health data export'));
      } catch (error) {
        if (context.mounted) _toast(context, 'Export failed: $error');
      }
    }

    Future<void> deleteAccount() async {
      final controller = TextEditingController();
      final confirmed = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: const Text('Delete account?'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const Text(
                'This permanently deletes your account and every health record stored on our server, and disconnects '
                'all integrations. Data in Apple Health / Health Connect on your phone is not touched.',
              ),
              const SizedBox(height: 12),
              TextField(
                controller: controller,
                decoration: const InputDecoration(labelText: 'Type DELETE to confirm'),
              ),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Cancel')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: Theme.of(context).colorScheme.error),
              onPressed: () => Navigator.pop(context, controller.text.trim() == 'DELETE'),
              child: const Text('Delete forever'),
            ),
          ],
        ),
      );
      controller.dispose();
      if (confirmed != true) return;
      try {
        await ref.read(accountApiProvider).deleteAccount();
        await ref.read(authControllerProvider.notifier).accountDeleted();
      } catch (error) {
        if (context.mounted) _toast(context, error.toString());
      }
    }

    return ListView(
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        ListTile(
          leading: CircleAvatar(
            backgroundImage: user.avatarUrl == null ? null : NetworkImage(user.avatarUrl!),
            child: user.avatarUrl == null
                ? Text((user.displayName ?? user.email ?? '?').characters.first.toUpperCase())
                : null,
          ),
          title: Text(user.displayName ?? 'Your account'),
          subtitle: Text(user.email ?? ''),
        ),
        const _Header('Display'),
        ListTile(
          title: const Text('Units'),
          trailing: SegmentedButton<String>(
            segments: const [
              ButtonSegment(value: 'metric', label: Text('Metric')),
              ButtonSegment(value: 'imperial', label: Text('Imperial')),
            ],
            selected: {user.units},
            onSelectionChanged: (s) => setUnits(s.first),
          ),
        ),
        ListTile(
          title: const Text('Time zone'),
          subtitle: const Text('Used to group your data into days. Updated automatically from your phone.'),
          trailing: Text(user.timezone ?? 'UTC'),
        ),
        const _Header('Sign-in methods'),
        for (final identity in user.identities)
          ListTile(
            leading: Icon(switch (identity.provider) {
              'google' => Icons.g_mobiledata,
              'microsoft' => Icons.window,
              'apple' => Icons.apple,
              _ => Icons.login,
            }),
            title: Text(IdentityProvider.values.asNameMap()[identity.provider]?.label ?? identity.provider),
            subtitle: Text(identity.email ?? ''),
            trailing: user.identities.length > 1
                ? TextButton(onPressed: () => unlink(identity), child: const Text('Remove'))
                : null,
          ),
        if (!linked.contains('google') && config.googleConfigured)
          ListTile(
            leading: const Icon(Icons.add),
            title: const Text('Link Google account'),
            onTap: () => link(IdentityProvider.google),
          ),
        if (!linked.contains('microsoft') && config.microsoftConfigured)
          ListTile(
            leading: const Icon(Icons.add),
            title: const Text('Link Microsoft account'),
            onTap: () => link(IdentityProvider.microsoft),
          ),
        if (!linked.contains('apple') && config.appleAvailable)
          ListTile(
            leading: const Icon(Icons.add),
            title: const Text('Link Apple ID'),
            onTap: () => link(IdentityProvider.apple),
          ),
        const _Header('Sync'),
        SwitchListTile(
          title: const Text('Background sync'),
          subtitle: Text(
            'Upload new ${Platform.isIOS ? 'Apple Health' : 'Health Connect'} data periodically, even when the app is closed.',
          ),
          value: background,
          onChanged: (value) async {
            await ref.read(appPreferencesProvider).setBackgroundSyncEnabled(value);
            value ? await BackgroundSync.schedule() : await BackgroundSync.cancel();
            ref.invalidate(_backgroundSyncProvider);
          },
        ),
        ListTile(
          leading: const Icon(Icons.history),
          title: const Text('Import full history'),
          subtitle: const Text('Re-read the last 12 months from your phone. Can take a few minutes.'),
          enabled: sync.connected && !sync.running,
          onTap: () async {
            final reader = ref.read(deviceHealthReaderProvider);
            if (!await reader.hasHistoryAccess()) await reader.requestAccess();
            final result = await ref.read(syncControllerProvider.notifier).syncNow(history: const Duration(days: 365));
            if (context.mounted && result != null) {
              _toast(context, 'Imported ${result.samples} readings and ${result.workouts} workouts');
            }
          },
        ),
        const _Header('Your data'),
        ListTile(
          leading: const Icon(Icons.download),
          title: const Text('Export my data'),
          subtitle: const Text('Everything we store about you, as a JSON file.'),
          onTap: exportData,
        ),
        ListTile(
          leading: const Icon(Icons.privacy_tip_outlined),
          title: const Text('Privacy'),
          onTap: () => context.push('/privacy'),
        ),
        ListTile(
          leading: Icon(Icons.delete_forever, color: theme.colorScheme.error),
          title: Text('Delete account', style: TextStyle(color: theme.colorScheme.error)),
          onTap: deleteAccount,
        ),
        const SizedBox(height: 16),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 16),
          child: OutlinedButton.icon(
            onPressed: () => ref.read(authControllerProvider.notifier).signOut(),
            icon: const Icon(Icons.logout),
            label: const Text('Sign out'),
          ),
        ),
        const SizedBox(height: 24),
        Center(
          child: Text(
            'Whole Health ${ref.watch(_packageInfoProvider).value?.version ?? ''} · ${config.apiBaseUrl}',
            style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.outline),
          ),
        ),
      ],
    );
  }
}

class _Header extends StatelessWidget {
  const _Header(this.title);

  final String title;

  @override
  Widget build(BuildContext context) => Padding(
    padding: const EdgeInsets.fromLTRB(20, 24, 20, 4),
    child: Text(
      title,
      style: Theme.of(context).textTheme.titleSmall?.copyWith(color: Theme.of(context).colorScheme.primary),
    ),
  );
}
