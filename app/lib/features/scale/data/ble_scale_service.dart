import 'dart:async';
import 'dart:io';

import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter_reactive_ble/flutter_reactive_ble.dart';
import 'package:permission_handler/permission_handler.dart';

import 'weight_scale_protocol.dart';

class ScaleDevice {
  const ScaleDevice({required this.id, required this.name, required this.rssi});

  final String id;
  final String name;
  final int rssi;
}

/// Talks to smart scales that implement the Bluetooth SIG Weight Scale and/or
/// Body Composition services. Proprietary scales (most Renpho, Xiaomi, eufy
/// models) should instead sync through their own app into Apple Health /
/// Health Connect, which the app already reads.
class BleScaleService {
  BleScaleService([FlutterReactiveBle? ble]) : _ble = ble ?? FlutterReactiveBle();

  final FlutterReactiveBle _ble;

  static final _weightService = Uuid.parse(ScaleUuids.weightScaleService);
  static final _weightChar = Uuid.parse(ScaleUuids.weightMeasurement);
  static final _bodyService = Uuid.parse(ScaleUuids.bodyCompositionService);
  static final _bodyChar = Uuid.parse(ScaleUuids.bodyCompositionMeasurement);

  Stream<BleStatus> get status => _ble.statusStream;

  Future<bool> ensurePermissions() async {
    if (Platform.isIOS) return (await Permission.bluetooth.request()).isGranted;
    final sdk = (await DeviceInfoPlugin().androidInfo).version.sdkInt;
    final permissions = sdk >= 31
        ? [Permission.bluetoothScan, Permission.bluetoothConnect]
        : [Permission.locationWhenInUse]; // BLE scanning needed location before Android 12
    final results = await permissions.request();
    return results.values.every((status) => status.isGranted);
  }

  /// Scales advertising either standard service, de-duplicated by device id.
  Stream<ScaleDevice> scan() {
    final seen = <String>{};
    return _ble
        .scanForDevices(
          withServices: [_weightService, _bodyService],
          scanMode: ScanMode.lowLatency,
          requireLocationServicesEnabled: false,
        )
        .where((device) => seen.add(device.id))
        .map(
          (device) =>
              ScaleDevice(id: device.id, name: device.name.isEmpty ? 'Smart scale' : device.name, rssi: device.rssi),
        );
  }

  /// Connects and emits readings as the user weighs in. Cancel the subscription to disconnect.
  Stream<ScaleReading> readings(String deviceId) {
    late final StreamController<ScaleReading> controller;
    final subscriptions = <StreamSubscription<Object?>>[];
    ScaleReading? current;
    DateTime? currentAt;

    void emit(ScaleReading reading) {
      final now = DateTime.now();
      // Weight and body composition arrive as separate packets for the same weigh-in.
      final sameWeighIn =
          current != null && currentAt != null && now.difference(currentAt!) < const Duration(seconds: 10);
      current = sameWeighIn ? current!.merge(reading) : reading;
      currentAt = now;
      controller.add(current!);
    }

    void subscribe(Uuid service, Uuid characteristic, ScaleReading Function(List<int>) parse) {
      final qualified = QualifiedCharacteristic(
        serviceId: service,
        characteristicId: characteristic,
        deviceId: deviceId,
      );
      subscriptions.add(
        _ble
            .subscribeToCharacteristic(qualified)
            .listen(
              (bytes) {
                try {
                  emit(parse(bytes));
                } on ScaleProtocolException catch (error) {
                  controller.addError(error);
                }
              },
              // Weight-only scales have no body composition characteristic; ignore that failure.
              onError: (Object error) {
                if (characteristic == _weightChar) controller.addError(error);
              },
            ),
      );
    }

    controller = StreamController<ScaleReading>(
      onListen: () {
        subscriptions.add(
          _ble
              .connectToDevice(
                id: deviceId,
                servicesWithCharacteristicsToDiscover: {
                  _weightService: [_weightChar],
                  _bodyService: [_bodyChar],
                },
                connectionTimeout: const Duration(seconds: 20),
              )
              .listen((update) {
                if (update.connectionState == DeviceConnectionState.connected) {
                  subscribe(_weightService, _weightChar, parseWeightMeasurement);
                  subscribe(_bodyService, _bodyChar, parseBodyCompositionMeasurement);
                }
              }, onError: controller.addError),
        );
      },
      onCancel: () async {
        for (final subscription in subscriptions) {
          await subscription.cancel();
        }
      },
    );
    return controller.stream;
  }
}
