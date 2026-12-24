import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/format/formatters.dart';
import '../../health/application/sync_controller.dart';
import '../../health/data/device_health_reader.dart';
import '../../health/domain/health_models.dart';
import '../../health/domain/known_sources.dart';
import '../../../core/providers.dart';
import '../application/integrations_controller.dart';
import '../domain/cloud_integration.dart';

class ConnectionsScreen extends ConsumerWidget {
  const ConnectionsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final cloud = ref.watch(cloudIntegrationsProvider);
    final sources = ref.watch(recentSourcesProvider).value ?? const <SourceActivity>[];

    return Scaffold(
      appBar: AppBar(title: const Text('Connections')),
      body: RefreshIndicator(
        onRefresh: () async {
          ref.invalidate(cloudIntegrationsProvider);
          ref.invalidate(recentSourcesProvider);
          await ref.read(syncControllerProvider.notifier).refreshStatus();
        },
        child: ListView(
          padding: const EdgeInsets.fromLTRB(16, 0, 16, 32),
          children: [
            const _Heading(
              'On this phone',
              'Read directly from the phone. Most watches, scales and fitness apps write here.',
            ),
            const _DeviceStoreCard(),
            if (Platform.isAndroid) ...[
              const SizedBox(height: 12),
              _AppViaHealthConnectCard(
                name: 'Samsung Health',
                package: samsungHealthPackage,
                icon: Icons.watch,
                sources: sources,
                steps: const [
                  'Open Samsung Health → ☰ menu → Settings.',
                  'Tap "Health Connect" and turn on syncing.',
                  'Allow Samsung Health to write Steps, Heart rate, Sleep, Exercise, Weight and Body composition.',
                  'Back here, pull to refresh. Galaxy Watch and Galaxy Ring data arrive the same way.',
                ],
              ),
              const SizedBox(height: 12),
              _AppViaHealthConnectCard(
                name: 'Google Fit',
                package: googleFitPackage,
                icon: Icons.favorite_outline,
                sources: sources,
                steps: const [
                  'Open Google Fit → Profile → Settings → Manage connected apps.',
                  'Choose "Health Connect" and allow Google Fit to sync all data types.',
                  'Note: Google is retiring the Google Fit APIs; Health Connect is the supported way to share Fit data.',
                ],
              ),
            ],
            const SizedBox(height: 12),
            Card(
              child: ListTile(
                leading: const Icon(Icons.monitor_weight_outlined),
                title: const Text('Bluetooth smart scale'),
                subtitle: const Text(
                  'Weigh in directly from scales that use the standard Bluetooth Weight Scale profile.',
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => context.push('/scale'),
              ),
            ),
            const _Heading(
              'Cloud accounts',
              'Connected on our server, so data keeps flowing even when your phone is off.',
            ),
            ...cloud.when(
              data: (items) => [for (final item in items) _CloudCard(integration: item)],
              loading: () => const [
                Padding(
                  padding: EdgeInsets.all(24),
                  child: Center(child: CircularProgressIndicator()),
                ),
              ],
              error: (error, _) => [
                Card(
                  child: ListTile(leading: const Icon(Icons.cloud_off), title: Text(error.toString())),
                ),
              ],
            ),
            if (sources.isNotEmpty) ...[
              const _Heading('Data received (last 30 days)', null),
              Card(
                child: Column(
                  children: [
                    for (final source in sources)
                      ListTile(
                        dense: true,
                        title: Text(describeSource(source.source)),
                        subtitle: Text(
                          '${source.sampleCount} readings · latest ${formatRelative(source.lastSampleAt)}',
                        ),
                      ),
                  ],
                ),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _Heading extends StatelessWidget {
  const _Heading(this.title, this.subtitle);

  final String title;
  final String? subtitle;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 24, 4, 12),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: theme.textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w600)),
          if (subtitle != null)
            Text(subtitle!, style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant)),
        ],
      ),
    );
  }
}

class _DeviceStoreCard extends ConsumerWidget {
  const _DeviceStoreCard();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final sync = ref.watch(syncControllerProvider);
    final controller = ref.read(syncControllerProvider.notifier);
    final reader = ref.read(deviceHealthReaderProvider);
    final name = Platform.isIOS ? 'Apple Health' : 'Health Connect';
    final theme = Theme.of(context);

    Widget action;
    String status;
    switch (sync.storeStatus) {
      case null:
        status = 'Checking…';
        action = const SizedBox(width: 24, height: 24, child: CircularProgressIndicator(strokeWidth: 2));
      case DeviceHealthStatus.unsupported:
        status = 'Not available on this device';
        action = const SizedBox.shrink();
      case DeviceHealthStatus.notInstalled || DeviceHealthStatus.updateRequired:
        status = sync.storeStatus == DeviceHealthStatus.notInstalled
            ? 'Health Connect is not installed'
            : 'Health Connect needs an update';
        action = FilledButton(
          onPressed: () async {
            await reader.installHealthConnect();
            await controller.refreshStatus();
          },
          child: Text(sync.storeStatus == DeviceHealthStatus.notInstalled ? 'Install' : 'Update'),
        );
      case DeviceHealthStatus.available:
        if (!sync.connected) {
          status = 'Not connected';
          action = FilledButton(
            onPressed: () async {
              final granted = await controller.connectDeviceStore();
              if (!granted && context.mounted) {
                ScaffoldMessenger.of(context).showSnackBar(
                  SnackBar(content: Text('$name access was not granted. You can change this in $name settings.')),
                );
              }
            },
            child: const Text('Connect'),
          );
        } else {
          status = sync.running
              ? 'Syncing…'
              : sync.lastSync == null
              ? 'Connected'
              : 'Synced ${formatRelative(sync.lastSync!)}';
          action = IconButton.filledTonal(
            tooltip: 'Sync now',
            onPressed: sync.running ? null : controller.syncNow,
            icon: const Icon(Icons.sync),
          );
        }
    }

    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(Platform.isIOS ? Icons.favorite : Icons.health_and_safety, color: theme.colorScheme.primary),
                const SizedBox(width: 12),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(name, style: theme.textTheme.titleMedium),
                      Text(status, style: theme.textTheme.bodySmall),
                    ],
                  ),
                ),
                action,
              ],
            ),
            const SizedBox(height: 8),
            Text(
              Platform.isIOS
                  ? 'Steps, workouts, heart rate, sleep, body measurements and vitals from your iPhone, Apple Watch and any app that writes to Apple Health.'
                  : 'Steps, workouts, heart rate, sleep, body measurements and vitals from every app that shares with Health Connect.',
              style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
            ),
            if (sync.lastError != null && !sync.running)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text(
                  sync.lastError!,
                  style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.error),
                ),
              ),
          ],
        ),
      ),
    );
  }
}

/// Apps (Samsung Health, Google Fit) that reach us through Health Connect rather than an API of their own.
class _AppViaHealthConnectCard extends StatelessWidget {
  const _AppViaHealthConnectCard({
    required this.name,
    required this.package,
    required this.icon,
    required this.sources,
    required this.steps,
  });

  final String name;
  final String package;
  final IconData icon;
  final List<SourceActivity> sources;
  final List<String> steps;

  @override
  Widget build(BuildContext context) {
    final seen = sources.where((s) => s.sourceApp == package).toList();
    final last = seen.isEmpty ? null : seen.map((s) => s.lastSampleAt).reduce((a, b) => a.isAfter(b) ? a : b);
    final theme = Theme.of(context);
    return Card(
      child: ExpansionTile(
        shape: const Border(),
        leading: Icon(icon),
        title: Text(name),
        subtitle: Text(
          last == null
              ? 'No data received yet — tap for setup steps'
              : 'Receiving data via Health Connect · ${formatRelative(last)}',
        ),
        trailing: Icon(
          last == null ? Icons.info_outline : Icons.check_circle,
          color: last == null ? null : theme.colorScheme.primary,
        ),
        childrenPadding: const EdgeInsets.fromLTRB(20, 0, 20, 16),
        expandedCrossAxisAlignment: CrossAxisAlignment.start,
        children: [
          for (final (index, step) in steps.indexed)
            Padding(padding: const EdgeInsets.symmetric(vertical: 4), child: Text('${index + 1}. $step')),
        ],
      ),
    );
  }
}

class _CloudCard extends ConsumerStatefulWidget {
  const _CloudCard({required this.integration});

  final CloudIntegration integration;

  @override
  ConsumerState<_CloudCard> createState() => _CloudCardState();
}

class _CloudCardState extends ConsumerState<_CloudCard> {
  bool _busy = false;

  Future<void> _run(Future<void> Function() action) async {
    setState(() => _busy = true);
    try {
      await action();
    } catch (error) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(error.toString())));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _connect() => _run(() async {
    final (outcome, reason) = await ref.read(integrationActionsProvider).connect(widget.integration.id);
    if (!mounted) return;
    final message = switch (outcome) {
      ConnectOutcome.connected => '${widget.integration.displayName} connected. Importing your history…',
      ConnectOutcome.cancelled => null,
      ConnectOutcome.failed => 'Could not connect ${widget.integration.displayName}: $reason',
    };
    if (message != null) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(message)));
  });

  Future<void> _disconnect() async {
    final purge = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: Text('Disconnect ${widget.integration.displayName}?'),
        content: const Text('We will stop importing new data. Do you also want to delete the data already imported?'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('Keep data')),
          FilledButton(onPressed: () => Navigator.pop(context, true), child: const Text('Delete data')),
        ],
      ),
    );
    if (purge == null) return;
    await _run(() => ref.read(integrationActionsProvider).disconnect(widget.integration.id, purge: purge));
  }

  @override
  Widget build(BuildContext context) {
    final integration = widget.integration;
    final connection = integration.connection;
    final theme = Theme.of(context);
    final status = !integration.configured
        ? 'Not enabled on this server'
        : connection == null
        ? integration.dataTypes.join(', ')
        : connection.needsReconnect
        ? 'Access expired — reconnect to resume syncing'
        : connection.lastSyncAt == null
        ? 'Connected · first import in progress'
        : 'Connected · synced ${formatRelative(connection.lastSyncAt!)}';
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                children: [
                  Icon(_icon(integration.id), color: theme.colorScheme.primary),
                  const SizedBox(width: 12),
                  Expanded(child: Text(integration.displayName, style: theme.textTheme.titleMedium)),
                  if (_busy) const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2)),
                ],
              ),
              const SizedBox(height: 6),
              Text(
                integration.description,
                style: theme.textTheme.bodySmall?.copyWith(color: theme.colorScheme.onSurfaceVariant),
              ),
              const SizedBox(height: 6),
              Text(
                status,
                style: theme.textTheme.bodySmall?.copyWith(
                  color: connection?.needsReconnect == true ? theme.colorScheme.error : theme.colorScheme.onSurface,
                ),
              ),
              const SizedBox(height: 12),
              Wrap(
                spacing: 8,
                children: [
                  if (connection == null || connection.needsReconnect)
                    FilledButton(
                      onPressed: integration.configured && !_busy ? _connect : null,
                      child: Text(connection == null ? 'Connect' : 'Reconnect'),
                    ),
                  if (connection != null) ...[
                    OutlinedButton(
                      onPressed: _busy
                          ? null
                          : () {
                              final messenger = ScaffoldMessenger.of(context);
                              _run(() async {
                                await ref.read(integrationActionsProvider).syncNow(integration.id);
                                messenger.showSnackBar(const SnackBar(content: Text('Sync queued')));
                              });
                            },
                      child: const Text('Sync now'),
                    ),
                    TextButton(onPressed: _busy ? null : _disconnect, child: const Text('Disconnect')),
                  ],
                ],
              ),
            ],
          ),
        ),
      ),
    );
  }

  IconData _icon(String id) => switch (id) {
    'strava' => Icons.directions_bike,
    'withings' => Icons.monitor_weight,
    'google_health' => Icons.watch,
    _ => Icons.cloud,
  };
}
