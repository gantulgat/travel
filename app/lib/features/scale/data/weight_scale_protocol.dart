import 'dart:typed_data';

/// Bluetooth SIG GATT definitions for standard smart scales.
/// Weight Scale Service 0x181D / Weight Measurement 0x2A9D and
/// Body Composition Service 0x181B / Body Composition Measurement 0x2A9C.
class ScaleUuids {
  static const weightScaleService = '181d';
  static const weightMeasurement = '2a9d';
  static const bodyCompositionService = '181b';
  static const bodyCompositionMeasurement = '2a9c';
}

/// One reading from a scale, in SI units.
class ScaleReading {
  const ScaleReading({
    this.weightKg,
    this.timestamp,
    this.userId,
    this.bmi,
    this.heightM,
    this.bodyFatPercent,
    this.basalMetabolismKcal,
    this.musclePercent,
    this.muscleMassKg,
    this.fatFreeMassKg,
    this.softLeanMassKg,
    this.bodyWaterMassKg,
    this.impedanceOhm,
  });

  final double? weightKg;
  final DateTime? timestamp;
  final int? userId;
  final double? bmi;
  final double? heightM;
  final double? bodyFatPercent;
  final double? basalMetabolismKcal;
  final double? musclePercent;
  final double? muscleMassKg;
  final double? fatFreeMassKg;
  final double? softLeanMassKg;
  final double? bodyWaterMassKg;
  final double? impedanceOhm;

  /// Combines a weight packet with a body-composition packet from the same weigh-in.
  ScaleReading merge(ScaleReading other) => ScaleReading(
    weightKg: other.weightKg ?? weightKg,
    timestamp: other.timestamp ?? timestamp,
    userId: other.userId ?? userId,
    bmi: other.bmi ?? bmi,
    heightM: other.heightM ?? heightM,
    bodyFatPercent: other.bodyFatPercent ?? bodyFatPercent,
    basalMetabolismKcal: other.basalMetabolismKcal ?? basalMetabolismKcal,
    musclePercent: other.musclePercent ?? musclePercent,
    muscleMassKg: other.muscleMassKg ?? muscleMassKg,
    fatFreeMassKg: other.fatFreeMassKg ?? fatFreeMassKg,
    softLeanMassKg: other.softLeanMassKg ?? softLeanMassKg,
    bodyWaterMassKg: other.bodyWaterMassKg ?? bodyWaterMassKg,
    impedanceOhm: other.impedanceOhm ?? impedanceOhm,
  );
}

class ScaleProtocolException implements Exception {
  const ScaleProtocolException(this.message);

  final String message;

  @override
  String toString() => 'ScaleProtocolException: $message';
}

const _lbToKg = 0.45359237;
const _inchToM = 0.0254;
const _unsuccessful = 0xFFFF;

class _Reader {
  _Reader(List<int> bytes) : _data = ByteData.sublistView(Uint8List.fromList(bytes));

  final ByteData _data;
  int _offset = 0;

  int u8() => _take(1, () => _data.getUint8(_offset));
  int u16() => _take(2, () => _data.getUint16(_offset, Endian.little));

  int _take(int size, int Function() read) {
    if (_offset + size > _data.lengthInBytes) throw const ScaleProtocolException('packet too short');
    final value = read();
    _offset += size;
    return value;
  }

  DateTime dateTime() {
    final year = u16();
    final month = u8();
    final day = u8();
    final hours = u8();
    final minutes = u8();
    final seconds = u8();
    // Scales report wall-clock time without a zone; interpret it in the phone's zone.
    return DateTime(year, month == 0 ? 1 : month, day == 0 ? 1 : day, hours, minutes, seconds);
  }
}

/// Parses a Weight Measurement (0x2A9D) value. Returns null weight for an
/// unsuccessful measurement (0xFFFF), as the spec requires.
ScaleReading parseWeightMeasurement(List<int> bytes) {
  final r = _Reader(bytes);
  final flags = r.u8();
  final imperial = flags & 0x01 != 0;
  final rawWeight = r.u16();
  final timestamp = flags & 0x02 != 0 ? r.dateTime() : null;
  final userId = flags & 0x04 != 0 ? r.u8() : null;
  double? bmi;
  double? height;
  if (flags & 0x08 != 0) {
    bmi = r.u16() * 0.1;
    final rawHeight = r.u16();
    height = imperial ? rawHeight * 0.1 * _inchToM : rawHeight * 0.001;
  }
  final weight = rawWeight == _unsuccessful ? null : (imperial ? rawWeight * 0.01 * _lbToKg : rawWeight * 0.005);
  return ScaleReading(
    weightKg: weight,
    timestamp: timestamp,
    userId: userId == 0xFF ? null : userId,
    bmi: bmi,
    heightM: height,
  );
}

/// Parses a Body Composition Measurement (0x2A9C) value.
ScaleReading parseBodyCompositionMeasurement(List<int> bytes) {
  final r = _Reader(bytes);
  final flags = r.u16();
  final imperial = flags & 0x0001 != 0;
  double mass(int raw) => imperial ? raw * 0.01 * _lbToKg : raw * 0.005;

  final rawFat = r.u16();
  final timestamp = flags & 0x0002 != 0 ? r.dateTime() : null;
  final userId = flags & 0x0004 != 0 ? r.u8() : null;
  final basalKj = flags & 0x0008 != 0 ? r.u16() : null;
  final musclePercent = flags & 0x0010 != 0 ? r.u16() * 0.1 : null;
  final muscleMass = flags & 0x0020 != 0 ? mass(r.u16()) : null;
  final fatFree = flags & 0x0040 != 0 ? mass(r.u16()) : null;
  final softLean = flags & 0x0080 != 0 ? mass(r.u16()) : null;
  final water = flags & 0x0100 != 0 ? mass(r.u16()) : null;
  final impedance = flags & 0x0200 != 0 ? r.u16() * 0.1 : null;
  final weight = flags & 0x0400 != 0 ? mass(r.u16()) : null;
  double? height;
  if (flags & 0x0800 != 0) {
    final raw = r.u16();
    height = imperial ? raw * 0.1 * _inchToM : raw * 0.001;
  }

  return ScaleReading(
    bodyFatPercent: rawFat == _unsuccessful ? null : rawFat * 0.1,
    timestamp: timestamp,
    userId: userId == 0xFF ? null : userId,
    basalMetabolismKcal: basalKj == null ? null : basalKj / 4.184,
    musclePercent: musclePercent,
    muscleMassKg: muscleMass,
    fatFreeMassKg: fatFree,
    softLeanMassKg: softLean,
    bodyWaterMassKg: water,
    impedanceOhm: impedance,
    weightKg: weight,
    heightM: height,
  );
}
