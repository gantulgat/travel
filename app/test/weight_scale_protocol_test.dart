import 'package:flutter_test/flutter_test.dart';
import 'package:whole_health/features/scale/data/weight_scale_protocol.dart';

List<int> u16(int v) => [v & 0xFF, (v >> 8) & 0xFF];

void main() {
  group('Weight Measurement (0x2A9D)', () {
    test('SI weight only', () {
      // flags 0x00, weight 14470 * 0.005 = 72.35 kg
      final reading = parseWeightMeasurement([0x00, ...u16(14470)]);
      expect(reading.weightKg, closeTo(72.35, 1e-9));
      expect(reading.timestamp, isNull);
    });

    test('imperial with timestamp, user and BMI/height', () {
      final bytes = [
        0x0F, // imperial | timestamp | user id | BMI+height
        ...u16(15950), // 159.50 lb
        ...u16(2026), 10, 15, 7, 30, 5, // 2026-10-15 07:30:05
        3, // user 3
        ...u16(224), // BMI 22.4
        ...u16(709), // 70.9 in
      ];
      final reading = parseWeightMeasurement(bytes);
      expect(reading.weightKg, closeTo(159.5 * 0.45359237, 1e-6));
      expect(reading.timestamp, DateTime(2026, 10, 15, 7, 30, 5));
      expect(reading.userId, 3);
      expect(reading.bmi, closeTo(22.4, 1e-9));
      expect(reading.heightM, closeTo(70.9 * 0.0254, 1e-6));
    });

    test('unsuccessful measurement has no weight', () {
      expect(parseWeightMeasurement([0x00, 0xFF, 0xFF]).weightKg, isNull);
    });

    test('truncated packets throw', () {
      expect(() => parseWeightMeasurement([0x02, ...u16(100)]), throwsA(isA<ScaleProtocolException>()));
    });
  });

  group('Body Composition Measurement (0x2A9C)', () {
    test('parses optional fields in spec order', () {
      // muscle %, muscle mass, body water, impedance, weight
      const flags = 0x0010 | 0x0020 | 0x0100 | 0x0200 | 0x0400;
      final bytes = [
        ...u16(flags),
        ...u16(182), // 18.2 % fat
        ...u16(395), // 39.5 % muscle
        ...u16(11200), // 56.0 kg muscle
        ...u16(8000), // 40.0 kg water
        ...u16(5123), // 512.3 ohm
        ...u16(14470), // 72.35 kg
      ];
      final reading = parseBodyCompositionMeasurement(bytes);
      expect(reading.bodyFatPercent, closeTo(18.2, 1e-9));
      expect(reading.musclePercent, closeTo(39.5, 1e-9));
      expect(reading.muscleMassKg, closeTo(56.0, 1e-9));
      expect(reading.bodyWaterMassKg, closeTo(40.0, 1e-9));
      expect(reading.impedanceOhm, closeTo(512.3, 1e-9));
      expect(reading.weightKg, closeTo(72.35, 1e-9));
    });

    test('converts basal metabolism from kJ to kcal and merges with a weight packet', () {
      final body = parseBodyCompositionMeasurement([...u16(0x0008), ...u16(200), ...u16(7000)]);
      expect(body.basalMetabolismKcal, closeTo(7000 / 4.184, 1e-6));
      final merged = parseWeightMeasurement([0x00, ...u16(14470)]).merge(body);
      expect(merged.weightKg, closeTo(72.35, 1e-9));
      expect(merged.bodyFatPercent, closeTo(20.0, 1e-9));
    });
  });
}
