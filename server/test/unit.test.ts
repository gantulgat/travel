import { describe, expect, it } from 'vitest';
import { TokenCipher, pkceChallenge } from '../src/lib/crypto.js';
import { localDate, zonedMidnight } from '../src/lib/time.js';
import { METRIC_BY_TYPE, toCanonicalUnit } from '../src/health/metrics.js';
import { dateChunks, num } from '../src/integrations/providers/google-health.js';
import { fromEnumName, fromStravaSportType } from '../src/workouts/activity-types.js';

describe('TokenCipher', () => {
  const cipher = new TokenCipher(Buffer.alloc(32, 1).toString('base64'));

  it('round-trips and uses a fresh IV each time', () => {
    const a = cipher.encrypt('secret-token');
    const b = cipher.encrypt('secret-token');
    expect(a).not.toBe(b);
    expect(cipher.decrypt(a)).toBe('secret-token');
  });

  it('detects tampering', () => {
    const parts = cipher.encrypt('secret-token').split('.');
    parts[3] = Buffer.from('forged').toString('base64url');
    expect(() => cipher.decrypt(parts.join('.'))).toThrow();
  });

  it('rejects keys of the wrong size', () => {
    expect(() => new TokenCipher(Buffer.alloc(16).toString('base64'))).toThrow();
  });
});

describe('time helpers', () => {
  it('finds local midnight, including across DST changes', () => {
    expect(zonedMidnight('2026-10-11', 'Europe/Paris').toISOString()).toBe('2026-10-10T22:00:00.000Z');
    expect(zonedMidnight('2026-10-25', 'Europe/Paris').toISOString()).toBe('2026-10-24T22:00:00.000Z');
    expect(zonedMidnight('2026-10-26', 'Europe/Paris').toISOString()).toBe('2026-10-25T23:00:00.000Z');
    expect(zonedMidnight('2026-10-11', 'America/Los_Angeles').toISOString()).toBe('2026-10-11T07:00:00.000Z');
    expect(zonedMidnight('2026-10-11', 'Asia/Ulaanbaatar').toISOString()).toBe('2026-10-10T16:00:00.000Z');
  });

  it('formats local dates', () => {
    expect(localDate(new Date('2026-10-10T20:00:00Z'), 'Asia/Ulaanbaatar')).toBe('2026-10-11');
    expect(localDate(new Date('2026-10-10T20:00:00Z'), 'UTC')).toBe('2026-10-10');
  });

  it('splits date ranges into API-sized chunks', () => {
    expect(dateChunks('2026-01-01', '2026-01-10', 4)).toEqual([
      ['2026-01-01', '2026-01-04'],
      ['2026-01-05', '2026-01-08'],
      ['2026-01-09', '2026-01-10'],
    ]);
  });
});

describe('units & mappings', () => {
  it('converts to canonical units', () => {
    const glucose = METRIC_BY_TYPE.get('blood_glucose')!;
    expect(toCanonicalUnit(glucose, 90, 'mg/dL')).toBeCloseTo(4.995, 2);
    const temp = METRIC_BY_TYPE.get('body_temperature')!;
    expect(toCanonicalUnit(temp, 98.6, 'degF')).toBeCloseTo(37, 1);
    expect(toCanonicalUnit(temp, 37, 'K')).toBeNull();
  });

  it('parses protobuf JSON numbers', () => {
    expect(num('9037')).toBe(9037);
    expect(num(75.5)).toBe(75.5);
    expect(num('')).toBeNull();
    expect(num(undefined)).toBeNull();
  });

  it('maps provider activity names to canonical types', () => {
    expect(fromStravaSportType('GravelRide')).toBe('cycling');
    expect(fromStravaSportType('Unknown')).toBe('other');
    expect(fromEnumName('OUTDOOR_RUN')).toBe('running');
    expect(fromEnumName('WEIGHTLIFTING')).toBe('strength_training');
  });

  it('computes RFC 7636 PKCE challenges', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe(
      'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
    );
  });
});

describe('log redaction', () => {
  it('redacts credentials in query strings and leaves other URLs alone', async () => {
    const { redactUrl } = await import('../src/lib/log-redaction.js');
    expect(redactUrl('/v1/auth/apple/callback?code=c1&id_token=eyJ.x.y&state=s&user=%7B%7D')).toBe(
      '/v1/auth/apple/callback?code=REDACTED&id_token=REDACTED&state=REDACTED&user=REDACTED',
    );
    expect(redactUrl('/v1/integrations/strava/callback?code=abc&state=xyz&scope=read')).toBe(
      '/v1/integrations/strava/callback?code=REDACTED&state=REDACTED&scope=read',
    );
    expect(redactUrl('/webhooks/strava?hub.mode=subscribe&hub.verify_token=secret&hub.challenge=c')).toBe(
      '/webhooks/strava?hub.mode=subscribe&hub.verify_token=REDACTED&hub.challenge=c',
    );
    expect(redactUrl('/v1/health/summary/daily?types=steps&tz=UTC')).toBe(
      '/v1/health/summary/daily?types=steps&tz=UTC',
    );
    expect(redactUrl('/healthz')).toBe('/healthz');
  });
});
