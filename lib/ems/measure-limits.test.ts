import { describe, expect, it } from 'vitest';
import type { Aggregate, Storage } from '../db/types';
import { META } from '../recorder/summarizer';
import { LEARN_B_CONFIG, learnProfile, type LearnKeys } from './learner';
import { ROOF_MIN_W, roofMaxW, UNKNOWN_ROOF_W } from './measure-limits';
import { quartersToday } from './profile-wait';
import { usageToday } from './usage-today';

const AMS = 'Europe/Amsterdam';
const DAY = Date.parse('2026-06-15T22:00:00Z') / 1000; // Tue 16-06 00:00
const KEYS: LearnKeys = {
  gridPower: 'p1/measure_power',
  consumed: null,
  returned: null,
  pvAc: ['roof/measure_power'],
  batteryAc: ['sock/measure_power'],
};
const plane = (kwp: number, over: object = {}) => ({
  name: 'Dak',
  kwp,
  tilt: 35,
  compass: 180,
  kind: 'ac',
  measured: { deviceId: 'roof', capability: 'measure_power' },
  ...over,
});

/** `days` days: the roof on a clear day (kWp), a car at night (hours). */
function house(kwp: number, carHours: number, days: number): Storage {
  const row = (signalId: number, ts: number, mean: number): Aggregate => ({
    signalId,
    ts,
    n: 15,
    mean,
    min: mean - 5,
    max: mean + 5,
    first: mean,
    last: mean,
    delta: null,
    rise: null,
  });
  const rows: Aggregate[] = [];
  for (let ts = DAY; ts < DAY + days * 86400; ts += 900) {
    const h = ((ts - DAY) % 86400) / 3600;
    const sun = h > 6 && h < 20 ? Math.sin(((h - 6) / 14) * Math.PI) : 0;
    const roof = kwp * 850 * sun;
    const load = 300 + (h < carHours ? 11_000 : 0);
    rows.push(row(1, ts, load - roof), row(2, ts, roof), row(3, ts, 0));
  }
  return {
    listSignals: () =>
      ['p1', 'roof', 'sock'].map((d, i) => ({
        key: `${d}/measure_power`,
        id: i + 1,
      })),
    readAggregatesFor: (
      _l: string,
      ids: readonly number[],
      from: number,
      to: number
    ) =>
      rows.filter(r => ids.includes(r.signalId) && r.ts >= from && r.ts < to),
    readInsightsFor: () => [],
    readContextFor: () => [],
    getMeta: (k: string) =>
      k === META.quarterNext ? String(DAY + days * 86400) : null,
  } as unknown as Storage;
}

const learned = (s: Storage, limit: number): number =>
  learnProfile(s, KEYS, DAY + 4 * 86400 + 60, {
    ...LEARN_B_CONFIG,
    timeZone: AMS,
    roofMaxW: limit,
  }).used.length;

describe('from what power on a quarter is a wrong measurement (0.6.9)', () => {
  it('the roof: 1.3 × the kWp of the AC planes, at least 2 500 W', () => {
    expect(roofMaxW([plane(1.5)], KEYS.pvAc)).toBe(ROOF_MIN_W);
    expect(roofMaxW([plane(2.22)], KEYS.pvAc)).toBe(2886);
    expect(roofMaxW([plane(5), plane(3, { compass: 90 })], KEYS.pvAc)).toBe(
      10_400
    );
    // The panels on the battery are not in the roof meter.
    expect(
      roofMaxW([plane(4), plane(9, { kind: 'dc', measured: null })], KEYS.pvAc)
    ).toBe(5200);
    expect(roofMaxW(JSON.stringify([plane(4)]), KEYS.pvAc)).toBe(5200);
  });

  it('not known what the roof is: 25 kW', () => {
    for (const none of [null, undefined, [], 'x', [plane(3, { kind: 'dc' })]]) {
      expect(roofMaxW(none, KEYS.pvAc)).toBe(UNKNOWN_ROOF_W);
    }
    // A second inverter without a plane of its own.
    const two = [...KEYS.pvAc, 'shed/measure_power'];
    expect(roofMaxW([plane(3)], two)).toBe(UNKNOWN_ROOF_W);
    // A plane without a meter may be that second one.
    expect(roofMaxW([plane(3), plane(2, { measured: null })], two)).toBe(6500);
  });

  it('a roof of 3 to 12 kWp on clear days gives a profile', () => {
    for (const kwp of [3, 5, 12]) {
      const s = house(kwp, 0, 4);
      expect(learned(s, roofMaxW([plane(kwp)], KEYS.pvAc)), `${kwp}`).toBe(4);
      expect(learned(s, roofMaxW([], KEYS.pvAc)), `${kwp}`).toBe(4);
      // The limit of before: no day at all, so no plan.
      expect(learned(s, 2500), `${kwp}`).toBe(0);
    }
  });

  it('a car that charges 3 hours with 11 kW gives a profile, of the car too', () => {
    const s = house(2, 3, 4);
    expect(learned(s, 2600)).toBe(4);
    const r = learnProfile(s, KEYS, DAY + 4 * 86400 + 60, {
      ...LEARN_B_CONFIG,
      timeZone: AMS,
    });
    expect(r.profile.werkdag[4]).toBe(11_300);
    // What no home connection gives is still a wrong measurement.
    expect(LEARN_B_CONFIG.houseMaxW).toBe(25_000);
  });

  it('“today so far” and the wait for the first plan count the same quarters', () => {
    const s = house(5, 0, 1);
    const now = DAY + 86400 - 60;
    const limit = roofMaxW([plane(5)], KEYS.pvAc);
    const gaps = (w?: number): number =>
      usageToday(s, KEYS, [], [], AMS, now, undefined, w)!.gaps;
    expect(gaps(limit)).toBe(0);
    expect(gaps(2500)).toBeGreaterThan(20);
    expect(quartersToday(s, KEYS, now, AMS, limit)).toBe(96);
    // Refused quarters are not promised as measured ones.
    expect(quartersToday(s, KEYS, now, AMS, 2500)).toBe(96 - gaps(2500));
  });
});
