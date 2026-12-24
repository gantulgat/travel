import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_reactive_ble/flutter_reactive_ble.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/format/formatters.dart';
import '../../../core/providers.dart';
import '../../dashboard/application/dashboard_providers.dart';
import '../../health/application/sync_controller.dart';
import '../../health/domain/health_models.dart';
import '../data/ble_scale_service.dart';
import '../data/weight_scale_protocol.dart';

final bleScaleServiceProvider = Provider<BleScaleService>((ref) => BleScaleService());

/// Converts a scale reading into canonical samples for upload.
List<SampleUpload> scaleReadingToSamples(ScaleReading reading, {required ScaleDevice device, required DateTime time}) {
  SampleUpload sample(String type, double value, String unit) => SampleUpload(
    type: type,
    value: value,
    unit: unit,
    startTime: time,
    endTime: time,
    sourcePlatform: 'ble_scale',
    sourceApp: 'ble_scale',
    sourceDevice: device.name,
    externalId: '${device.id}:${time.millisecondsSinceEpoch}:$type',
  );
  return [
    if (reading.weightKg != null) sample('weight', reading.weightKg!, 'kg'),
    if (reading.bodyFatPercent != null) sample('body_fat_percentage', reading.bodyFatPercent!, '%'),
    if (reading.muscleMassKg != null) sample('muscle_mass', reading.muscleMassKg!, 'kg'),
    if (reading.fatFreeMassKg != null) sample('lean_body_mass', reading.fatFreeMassKg!, 'kg'),
    if (reading.bodyWaterMassKg != null) sample('body_water_mass', reading.bodyWaterMassKg!, 'kg'),
    if (reading.bmi != null) sample('bmi', reading.bmi!, 'kg/m2'),
    if (reading.basalMetabolismKcal != null) sample('basal_metabolic_rate', reading.basalMetabolismKcal!, 'kcal/day'),
  ];
}

enum _Phase { idle, scanning, connecting, connected, saved }

class ScaleScreen extends ConsumerStatefulWidget {
  const ScaleScreen({super.key});

  @override
  ConsumerState<ScaleScreen> createState() => _ScaleScreenState();
}

class _ScaleScreenState extends ConsumerState<ScaleScreen> {
  final _devices = <ScaleDevice>[];
  StreamSubscription<ScaleDevice>? _scan;
  StreamSubscription<ScaleReading>? _connection;
  _Phase _phase = _Phase.idle;
  ScaleDevice? _device;
  ScaleReading? _reading;
  DateTime? _readingAt;
  bool _alsoWriteToHealth = true;
  bool _saving = false;
  String? _error;

  @override
  void dispose() {
    _scan?.cancel();
    _connection?.cancel();
    super.dispose();
  }

  Future<void> _startScan() async {
    final service = ref.read(bleScaleServiceProvider);
    setState(() => _error = null);
    if (!await service.ensurePermissions()) {
      setState(() => _error = 'Bluetooth permission is required to find your scale.');
      return;
    }
    final status = await service.status
        .firstWhere((s) => s != BleStatus.unknown)
        .timeout(const Duration(seconds: 5), onTimeout: () => BleStatus.unknown);
    if (status != BleStatus.ready) {
      setState(
        () => _error = status == BleStatus.poweredOff
            ? 'Turn on Bluetooth and try again.'
            : 'Bluetooth is not available ($status).',
      );
      return;
    }
    _devices.clear();
    setState(() => _phase = _Phase.scanning);
    await _scan?.cancel();
    _scan = service.scan().listen(
      (device) => setState(() => _devices.add(device)),
      onError: (Object error) => setState(() {
        _error = error.toString();
        _phase = _Phase.idle;
      }),
    );
    Future.delayed(const Duration(seconds: 20), () {
      if (mounted && _phase == _Phase.scanning) {
        _scan?.cancel();
        setState(() => _phase = _Phase.idle);
      }
    });
  }

  Future<void> _connect(ScaleDevice device) async {
    await _scan?.cancel();
    setState(() {
      _device = device;
      _phase = _Phase.connecting;
      _reading = null;
      _error = null;
    });
    _connection = ref
        .read(bleScaleServiceProvider)
        .readings(device.id)
        .listen(
          (reading) => setState(() {
            _phase = _Phase.connected;
            _reading = reading;
            _readingAt = reading.timestamp ?? DateTime.now();
          }),
          onError: (Object error) => setState(() => _error = error.toString()),
        );
    // Some scales only connect once someone steps on them.
    Future.delayed(const Duration(seconds: 2), () {
      if (mounted && _phase == _Phase.connecting) setState(() => _phase = _Phase.connected);
    });
  }

  Future<void> _save() async {
    final reading = _reading;
    final device = _device;
    if (reading?.weightKg == null || device == null) return;
    setState(() => _saving = true);
    try {
      final time = _readingAt ?? DateTime.now();
      await ref.read(healthApiProvider).uploadSamples(scaleReadingToSamples(reading!, device: device, time: time));
      if (_alsoWriteToHealth) {
        final reader = ref.read(deviceHealthReaderProvider);
        if (await reader.requestWriteAccess()) {
          await reader.writeBodyComposition(
            time: time,
            weightKg: reading.weightKg!,
            bodyFatPercent: reading.bodyFatPercent,
          );
        }
      }
      ref.read(SyncController.dataVersion.notifier).bump();
      await _connection?.cancel();
      setState(() => _phase = _Phase.saved);
    } catch (error) {
      setState(() => _error = error.toString());
    } finally {
      if (mounted) setState(() => _saving = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final imperial = ref.watch(imperialUnitsProvider);
    return Scaffold(
      appBar: AppBar(title: const Text('Weigh in')),
      body: ListView(
        padding: const EdgeInsets.all(20),
        children: [
          if (_error != null)
            Card(
              color: theme.colorScheme.errorContainer,
              child: ListTile(leading: const Icon(Icons.error_outline), title: Text(_error!)),
            ),
          if (_phase == _Phase.idle || _phase == _Phase.scanning) ...[
            Text(
              'Wake your scale by tapping it with your foot, then search. Works with scales that use the standard '
              'Bluetooth Weight Scale or Body Composition profile. Other scales (Withings, Renpho, eufy, Xiaomi…) '
              'sync through their own app — connect that app to ${Theme.of(context).platform == TargetPlatform.iOS ? 'Apple Health' : 'Health Connect'} or Withings instead.',
              style: theme.textTheme.bodyMedium,
            ),
            const SizedBox(height: 16),
            FilledButton.icon(
              onPressed: _phase == _Phase.scanning ? null : _startScan,
              icon: _phase == _Phase.scanning
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Icon(Icons.bluetooth_searching),
              label: Text(_phase == _Phase.scanning ? 'Searching…' : 'Find my scale'),
            ),
            const SizedBox(height: 16),
            for (final device in _devices)
              Card(
                child: ListTile(
                  leading: const Icon(Icons.monitor_weight),
                  title: Text(device.name),
                  subtitle: Text('Signal ${device.rssi} dBm'),
                  trailing: const Icon(Icons.chevron_right),
                  onTap: () => _connect(device),
                ),
              ),
          ],
          if (_phase == _Phase.connecting || _phase == _Phase.connected) ...[
            Text(_device?.name ?? 'Scale', style: theme.textTheme.titleLarge),
            const SizedBox(height: 24),
            if (_reading?.weightKg == null)
              const Column(
                children: [
                  CircularProgressIndicator(),
                  SizedBox(height: 16),
                  Text('Step on the scale and stand still…', textAlign: TextAlign.center),
                ],
              )
            else
              _ReadingView(reading: _reading!, imperial: imperial),
            const SizedBox(height: 24),
            SwitchListTile(
              contentPadding: EdgeInsets.zero,
              value: _alsoWriteToHealth,
              onChanged: (value) => setState(() => _alsoWriteToHealth = value),
              title: Text('Also save to ${theme.platform == TargetPlatform.iOS ? 'Apple Health' : 'Health Connect'}'),
            ),
            FilledButton(
              onPressed: _reading?.weightKg == null || _saving ? null : _save,
              child: _saving
                  ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                  : const Text('Save'),
            ),
          ],
          if (_phase == _Phase.saved) ...[
            const Icon(Icons.check_circle, size: 64),
            const SizedBox(height: 12),
            Text('Saved', textAlign: TextAlign.center, style: theme.textTheme.headlineSmall),
            const SizedBox(height: 24),
            FilledButton(onPressed: () => Navigator.of(context).maybePop(), child: const Text('Done')),
          ],
        ],
      ),
    );
  }
}

class _ReadingView extends StatelessWidget {
  const _ReadingView({required this.reading, required this.imperial});

  final ScaleReading reading;
  final bool imperial;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final extras = <(String, String)>[
      if (reading.bodyFatPercent != null)
        ('Body fat', formatMetricText('body_fat_percentage', reading.bodyFatPercent!)),
      if (reading.muscleMassKg != null)
        ('Muscle', formatMetricText('muscle_mass', reading.muscleMassKg!, imperial: imperial)),
      if (reading.bodyWaterMassKg != null)
        ('Water', formatMetricText('body_water_mass', reading.bodyWaterMassKg!, imperial: imperial)),
      if (reading.bmi != null) ('BMI', reading.bmi!.toStringAsFixed(1)),
      if (reading.basalMetabolismKcal != null) ('BMR', '${reading.basalMetabolismKcal!.round()} kcal'),
    ];
    return Column(
      children: [
        Text(
          formatMetricText('weight', reading.weightKg!, imperial: imperial),
          style: theme.textTheme.displayMedium?.copyWith(fontWeight: FontWeight.w700),
        ),
        const SizedBox(height: 16),
        Wrap(
          spacing: 24,
          runSpacing: 12,
          alignment: WrapAlignment.center,
          children: [
            for (final (label, value) in extras)
              Column(
                children: [
                  Text(label, style: theme.textTheme.labelMedium),
                  Text(value, style: theme.textTheme.titleMedium),
                ],
              ),
          ],
        ),
      ],
    );
  }
}
