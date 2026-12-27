import { describe, expect, it } from 'vitest';
import { emptyAt } from '../view/now-match';
import {
  HIGH_PCT,
  IDLE_MS,
  MAX_DRIFT_PCT,
  socTrack,
  type SocTrack,
  type SocTrackResult,
} from './soc-track';

/**
 * P20 (question A): the charge counted from the energy meters. The curves
 * are measured (from exports): every 5 minutes at most [local time, shown
 * charge %, meter_power.discharged kWh, meter_power.charged kWh]; capacity
 * 7,2 kWh. On 20-12 and 21-12 about 70 Wh per %; on 15-12 and 18-12, after
 * a charge to 92 %, about twice that below 25 %.
 */
type Point = [string, number, number, number];

// 21-12, Live self-consumption: delivering from 16:47, empty at 18:54.
const DAY_21: Point[] = [
  ['16:30', 26, 52.238, 61.677],
  ['16:45', 26, 52.238, 61.677],
  ['16:50', 26, 52.261, 61.677],
  ['16:55', 25, 52.293, 61.677],
  ['17:00', 25, 52.332, 61.677],
  ['17:05', 24, 52.375, 61.677],
  ['17:10', 24, 52.427, 61.677],
  ['17:15', 23, 52.471, 61.677],
  ['17:30', 22, 52.586, 61.677],
  ['17:45', 22, 52.698, 61.677],
  ['18:00', 22, 52.803, 61.677],
  ['18:05', 21, 52.841, 61.677],
  ['18:15', 21, 52.926, 61.677],
  ['18:25', 21, 53.054, 61.677],
  ['18:30', 20, 53.115, 61.677],
  ['18:35', 20, 53.166, 61.677],
  ['18:40', 19, 53.22, 61.677],
  ['18:45', 17, 53.274, 61.677],
  ['18:50', 13, 53.325, 61.677],
  ['18:55', 10, 53.362, 61.677],
  ['19:00', 10, 53.362, 61.677],
];

// 20-12: charging 01:00–02:00, then delivering until 10 % at 07:35.
const DAY_20: Point[] = [
  ['01:00', 11, 49.159, 56.675],
  ['01:10', 14, 49.159, 57.058],
  ['01:20', 20, 49.159, 57.456],
  ['01:30', 25, 49.159, 57.855],
  ['01:40', 30, 49.159, 58.253],
  ['01:50', 35, 49.159, 58.658],
  ['02:00', 40, 49.159, 59.056],
  ['02:15', 39, 49.223, 59.063],
  ['02:35', 38, 49.313, 59.063],
  ['02:50', 37, 49.376, 59.063],
  ['03:00', 36, 49.42, 59.063],
  ['03:20', 35, 49.506, 59.063],
  ['03:40', 34, 49.59, 59.063],
  ['03:55', 33, 49.655, 59.063],
  ['04:05', 32, 49.697, 59.063],
  ['04:20', 31, 49.77, 59.063],
  ['04:35', 30, 49.836, 59.063],
  ['04:50', 29, 49.906, 59.063],
  ['05:05', 28, 50.038, 59.063],
  ['05:10', 26, 50.131, 59.063],
  ['05:15', 25, 50.22, 59.063],
  ['05:20', 24, 50.313, 59.063],
  ['05:30', 23, 50.475, 59.063],
  ['05:35', 22, 50.521, 59.063],
  ['06:00', 22, 50.7, 59.063],
  ['06:15', 21, 50.79, 59.063],
  ['06:30', 21, 50.875, 59.063],
  ['07:00', 20, 51.046, 59.063],
  ['07:10', 18, 51.104, 59.063],
  ['07:20', 15, 51.16, 59.063],
  ['07:30', 11, 51.217, 59.063],
  ['07:35', 10, 51.221, 59.063],
];

// 15-12: from 92 % in the night down to the limit at 19:00, then charging.
const DAY_15: Point[] = [
  ['02:00', 92, 16.895, 26.029],
  ['05:05', 81, 17.456, 26.042],
  ['05:25', 80, 17.514, 26.042],
  ['08:05', 70, 18.239, 26.042],
  ['09:30', 60, 18.896, 26.042],
  ['10:50', 50, 19.609, 26.042],
  ['12:25', 40, 20.262, 26.042],
  ['13:50', 30, 20.943, 26.042],
  ['14:45', 26, 21.186, 26.042],
  ['15:15', 25, 21.329, 26.042],
  ['15:45', 24, 21.464, 26.042],
  ['15:55', 23, 21.517, 26.042],
  ['16:25', 22, 21.709, 26.042],
  ['16:50', 21, 21.866, 26.042],
  ['17:30', 20, 22.202, 26.042],
  ['17:55', 19, 22.484, 26.042],
  ['18:20', 18, 22.797, 26.042],
  ['18:40', 17, 23.044, 26.042],
  ['18:50', 15, 23.187, 26.042],
  ['18:55', 13, 23.243, 26.042],
  ['19:00', 10, 23.296, 26.042],
  ['23:05', 12, 23.297, 26.23],
];

// 18-12: charging to 92 % in the night, at the limit at 19:20.
const DAY_18: Point[] = [
  ['03:30', 88, 36.635, 48.355],
  ['04:00', 92, 36.635, 49.484],
  ['06:20', 81, 37.276, 49.498],
  ['06:25', 80, 37.317, 49.498],
  ['08:10', 70, 37.979, 49.498],
  ['10:00', 60, 38.705, 49.498],
  ['12:05', 50, 39.334, 49.498],
  ['13:50', 40, 39.997, 49.498],
  ['15:15', 30, 40.652, 49.498],
  ['16:00', 26, 40.962, 49.498],
  ['16:05', 25, 41.004, 49.498],
  ['16:20', 24, 41.131, 49.498],
  ['16:35', 23, 41.298, 49.498],
  ['16:40', 22, 41.347, 49.498],
  ['17:05', 21, 41.639, 49.498],
  ['17:30', 20, 41.921, 49.498],
  ['17:55', 19, 42.182, 49.498],
  ['18:25', 18, 42.533, 49.498],
  ['18:55', 17, 42.846, 49.498],
  ['19:05', 16, 42.953, 49.498],
  ['19:15', 13, 43.055, 49.498],
  ['19:20', 10, 43.087, 49.498],
];

const ms = (day: string, hm: string): number =>
  Date.parse(`2026-12-${day}T${hm}:00+01:00`);

function run(
  day: string,
  pts: Point[],
  before: SocTrack | null = null
): Map<string, SocTrackResult> {
  const out = new Map<string, SocTrackResult>();
  let track = before;
  for (const [hm, soc, dis, chg] of pts) {
    const r = socTrack(track, {
      at: ms(day, hm),
      socPct: soc,
      dischargedKwh: dis,
      chargedKwh: chg,
      capKwh: 7.2,
      floorPct: 10,
      etaC: 0.9,
    });
    track = r.track;
    out.set(hm, r);
  }
  return out;
}

describe('socTrack on the curves of 20-12 and 21-12', () => {
  it('21-12: 18:30 shows 20 %, the meters say about 14 %', () => {
    const r = run('21', DAY_21);
    expect(r.get('16:30')!.socEst).toBe(26);
    // 16:55: the shown charge steps 26 → 25, the anchor is 25,5 %.
    expect(r.get('16:55')!.socEst).toBe(25.5);
    const at1830 = r.get('18:30')!.socEst!;
    expect(at1830).toBeGreaterThan(13);
    expect(at1830).toBeLessThan(15);
    // 18:00: shown 22 %, really about 18 %.
    expect(r.get('18:00')!.socEst!).toBeCloseTo(18.2, 0);
    // 18:50: shown 13 %, really just above the limit.
    expect(r.get('18:50')!.socEst!).toBeLessThan(11.5);
    // 18:55: at the limit the shown charge is right again.
    expect(r.get('18:55')!.socEst).toBe(10);
    expect(r.get('19:00')!.socEst).toBe(10);
  });

  it('21-12: never more than half a % above the shown charge', () => {
    for (const [hm, soc] of DAY_21) {
      const est = run('21', DAY_21).get(hm)!.socEst!;
      expect(est - soc, hm).toBeLessThanOrEqual(0.5);
    }
  });

  it('20-12: from the limit at 01:00 (11 %), then the same lag', () => {
    const r = run('20', DAY_20);
    // 0.6.3: 11 % is at the limit (1 % above it, as "Leeg" counts): the
    // count starts there and stays within 1 % while it charges.
    expect(r.get('01:00')!.socEst).toBe(11);
    expect(Math.abs(r.get('01:20')!.socEst! - 20)).toBeLessThan(1);
    expect(r.get('01:30')!.socEst).toBe(24.5);
    // 07:00: shown 20 %, counted about 13,7 %; empty at 07:35.
    const at0700 = r.get('07:00')!.socEst!;
    expect(at0700).toBeGreaterThan(12.5);
    expect(at0700).toBeLessThan(15);
    expect(r.get('07:30')!.socEst!).toBeLessThan(12.5);
    expect(r.get('07:35')!.socEst).toBe(10);
  });
});

describe('0.6.3: the count for "leeg om" only after an empty moment', () => {
  const last = (r: Map<string, SocTrackResult>): SocTrack =>
    [...r.values()].at(-1)!.track!;
  /** "Leeg om" at `hm`, with 700 W to the house (2,5 % per quarter). */
  const empty = (
    r: Map<string, SocTrackResult>,
    day: string,
    hm: string,
    highSinceEmpty: boolean | null = null
  ) => {
    const t0 = ms(day, hm);
    const soc = r.get(hm)!.track!.shown;
    return emptyAt({
      rows: Array.from({ length: 12 }, (_, k) => ({
        t: t0 + k * 900_000,
        a: 'SELF',
        soc: Math.max(10, soc - 2.5 * (k + 1)),
      })),
      nowMs: t0,
      socPct: soc,
      socEst: r.get(hm)!.emptyFrom,
      highSinceEmpty,
      minPct: 10,
    });
  };

  it('15-12, after 92 %: the shown charge, the count is far too low', () => {
    const r = run('15', DAY_15);
    for (const hm of ['15:15', '16:25', '17:30', '18:20', '18:50']) {
      expect(r.get(hm)!.emptyFrom, hm).toBeNull();
    }
    // 17:30: shown 20 %, 1,09 kWh still came out (about 26 %); the count
    // says 13 % or less. "Leeg om" keeps to the shown charge: no shift.
    expect(r.get('17:30')!.socEst!).toBeLessThan(14);
    expect(empty(r, '15', '17:30', true)).toEqual({
      at: ms('15', '18:30'),
      shift: 0,
      // 0.6.7: "niet eerder dan ±": it was really empty at 19:00.
      notBefore: true,
    });
    // At the limit the count is good again.
    expect(r.get('19:00')!.emptyFrom).toBe(10);
    expect(r.get('23:05')!.emptyFrom).toBeGreaterThan(11.5);
  });

  it('18-12: empty on 15-12, but above 80 % since: the shown charge', () => {
    const before = last(run('15', DAY_15));
    expect(before.fromFloor).toBe(true);
    const r = run('18', DAY_18, before);
    for (const hm of ['04:00', '06:25', '16:05', '17:30', '18:25', '19:05']) {
      expect(r.get(hm)!.emptyFrom, hm).toBeNull();
    }
    expect(r.get('17:30')!.socEst!).toBeLessThan(14);
    expect(empty(r, '18', '17:30')!.shift).toBe(0);
    expect(r.get('19:20')!.emptyFrom).toBe(10);
  });

  it('20-12 and 21-12, from the limit to 40 % and back: the count', () => {
    const r20 = run('20', DAY_20);
    // 07:00: shown 20 %, empty at 07:35.
    expect(r20.get('07:00')!.emptyFrom).toBe(r20.get('07:00')!.socEst);
    expect(empty(r20, '20', '07:00')).toMatchObject({ at: ms('20', '07:30') });
    const r21 = run('21', DAY_21, last(r20));
    for (const [hm] of DAY_21) {
      expect(r21.get(hm)!.emptyFrom, hm).toBe(r21.get(hm)!.socEst);
    }
    // 18:30: shown 20 %, empty at 18:54; from the shown charge 19:30.
    expect(empty(r21, '21', '18:30')).toMatchObject({ at: ms('21', '19:00') });
  });

  it('21-12 after a restart of the app: not known, so the shown charge', () => {
    const r = run('21', DAY_21);
    expect(r.get('18:30')!.emptyFrom).toBeNull();
    // 0.6.7: it was really empty at 18:54, so never "niet eerder dan".
    for (const high of [false, null])
      expect(empty(r, '21', '18:30', high)).toEqual({
        at: ms('21', '19:30'),
        shift: 0,
        notBefore: false,
      });
    expect(r.get('18:55')!.emptyFrom).toBe(10);
  });

  it('above 80 % is noted without the meters too, at 80 % not yet', () => {
    const at80 = last(
      run('20', [
        ['01:00', 10, 1, 1],
        ['06:00', HIGH_PCT, 1, 7],
      ])
    );
    expect(at80.fromFloor).toBe(true);
    const r = socTrack(at80, {
      at: ms('20', '06:10'),
      socPct: HIGH_PCT + 1,
      dischargedKwh: null,
      chargedKwh: null,
      capKwh: 7.2,
      floorPct: 10,
    });
    expect(r.emptyFrom).toBeNull();
    expect(r.track!.fromFloor).toBe(false);
  });
});

describe('socTrack rules', () => {
  const base = {
    at: 0,
    socPct: 30,
    dischargedKwh: 10,
    chargedKwh: 20,
    capKwh: 7.2,
    floorPct: 10,
  };

  it('keeps the track and gives nothing without a usable reading', () => {
    const first = socTrack(null, base);
    expect(first.socEst).toBe(30);
    for (const bad of [
      { socPct: null },
      { dischargedKwh: null },
      { chargedKwh: Number.NaN },
      { capKwh: 0 },
    ]) {
      const r = socTrack(first.track, { ...base, at: 60_000, ...bad });
      expect(r.socEst).toBeNull();
      expect(r.track).toBe(first.track);
    }
  });

  it('a meter that goes back starts again from the shown charge', () => {
    const a = socTrack(null, base).track;
    const b = socTrack(a, {
      ...base,
      at: 60_000,
      socPct: 24,
      dischargedKwh: 10.5,
    }).track;
    const r = socTrack(b, {
      ...base,
      at: 120_000,
      socPct: 23,
      dischargedKwh: 0.1,
    });
    expect(r.socEst).toBe(23);
  });

  it('stays within the drift cap of the shown charge', () => {
    const a = socTrack(null, base).track;
    // 2 kWh out without the shown charge moving below 25 %: counted
    // 30 − 27,8 = 2,2 %, but at most 10 % below the shown 24 %.
    const b = socTrack(a, {
      ...base,
      at: 60_000,
      socPct: 24,
      dischargedKwh: 12,
    });
    expect(b.socEst).toBe(24 - MAX_DRIFT_PCT);
  });

  it('after a long stand-still trusts the shown charge again', () => {
    const a = socTrack(null, base).track;
    const b = socTrack(a, {
      ...base,
      at: 60_000,
      socPct: 22,
      dischargedKwh: 10.6,
    });
    expect(b.socEst!).toBeLessThan(22);
    const still = socTrack(b.track, {
      ...base,
      at: 60_000 + IDLE_MS,
      socPct: 22,
      dischargedKwh: 10.6,
    });
    expect(still.socEst).toBe(22);
  });

  it('charging counts with the efficiency', () => {
    const a = socTrack(null, { ...base, socPct: 10 }).track;
    const r = socTrack(a, {
      ...base,
      at: 60_000,
      socPct: 14,
      chargedKwh: 20.8,
      etaC: 0.9,
    });
    // 0,8 kWh × 0,9 / 7,2 kWh = 10 %.
    expect(r.socEst).toBe(20);
  });
});
