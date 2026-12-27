import { describe, expect, it } from 'vitest';
import { firstPart, houseLoad, profilePartW } from './house-load';
import { PLAN_B_CONFIG, planB, type PlannerInput } from './planner';

const Q = 900_000;
/** Tuesday 15-12, 12:00 local. */
const NOON = Date.parse('2026-12-15T11:00:00Z');
const times = (from: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => from + i * Q);
/** 300 W on a workday (500 W from 18:00), nothing known at 12:30; 450 W. */
const profile = {
  werkdag: Array.from({ length: 96 }, (_, s) =>
    s === 50 ? null : s >= 72 ? 500 : 300
  ),
  weekend: [450],
};

describe('the house load the plan uses (0.4.28)', () => {
  it('the profile of the day, its mean where a quarter is not known', () => {
    const w = houseLoad(
      { profile, houseNowW: null },
      PLAN_B_CONFIG,
      times(NOON, 25)
    );
    expect([w[0], w[1], w[23], w[24]]).toEqual([300, 300, 300, 500]);
    expect(w[2]).toBeCloseTo((71 * 300 + 24 * 500) / 95, 9);
    // Saturday: one value known, its mean for the other quarters.
    expect(
      houseLoad({ profile, houseNowW: null }, PLAN_B_CONFIG, [
        Date.parse('2026-12-19T11:00:00Z'),
      ])
    ).toEqual([450]);
  });

  it('runs on top, and the load of this moment in the first hour', () => {
    const at = (over: Partial<PlannerInput>): number[] =>
      houseLoad(
        { profile, houseNowW: null, ...over },
        PLAN_B_CONFIG,
        times(NOON + 4 * Q, 5)
      );
    expect(at({ extraLoadW: [2000, NaN, -50, 100] })).toEqual([
      2300, 300, 300, 400, 300,
    ]);
    // A half, three eighths, a quarter and an eighth of 2 300 W.
    expect(at({ houseNowW: 2300 })).toEqual([1300, 1050, 800, 550, 300]);
    // The load of this moment has the run already: only the rest of it.
    expect(at({ houseNowW: 2300, extraLoadW: [2000, 2000] })).toEqual([
      2300, 2300, 800, 550, 300,
    ]);
  });

  it('is what planB counts, quarter by quarter', () => {
    const n = 24;
    const input: PlannerInput = {
      nowMs: NOON,
      prices: Array<number>(n).fill(0.33),
      roofW: Array<number>(n).fill(0),
      dcW: Array<number>(n).fill(0),
      profile,
      extraLoadW: times(0, n).map((_, i) => (i > 1 && i < 9 ? 700 : 0)),
      // An empty battery: the house takes all from the grid.
      socPct: 10,
      socAgeMs: 0,
      houseNowW: 1200,
      devMinSocPct: null,
    };
    const config = {
      ...PLAN_B_CONFIG,
      noodSoc: 0,
      battery: { ...PLAN_B_CONFIG.battery, ownW: 0 },
    };
    const load = houseLoad(input, config, times(NOON, n));
    // At 12:00 sharp, at 12:10:30 and just before the next quarter.
    for (const min of [0, 10.5, 14.9]) {
      const nowMs = NOON + min * 60_000;
      const part = firstPart(nowMs);
      for (let k = config.minSlots; k <= n; k++) {
        const prices = input.prices.slice(0, k);
        const res = planB({ ...input, nowMs, prices }, config);
        const kwh = load
          .slice(0, k)
          .reduce((s, w, i) => s + (w / 1000) * 0.25 * (i ? 1 : part), 0);
        expect(res.plan!.importKwh).toBeCloseTo(kwh, 9);
      }
    }
    expect(firstPart(NOON)).toBe(1);
    expect(firstPart(NOON + 14.9 * 60_000)).toBe(0.05);
  });

  it('profilePartW: the away load, then the temperature, never below 0 (0.5.6)', () => {
    // Nothing given: the profile's own value.
    expect(profilePartW({}, 0, 300)).toBe(300);
    const input = {
      profileOverrideW: [150, null, 150, NaN, -5],
      loadAdjW: [0, 180, 180, -900, NaN],
    };
    expect([0, 1, 2, 3, 4, 5].map(i => profilePartW(input, i, 300))).toEqual([
      150, 480, 330, 0, 300, 300,
    ]);
    // The same sum as houseLoad without a run and without the load of now.
    expect(
      houseLoad(
        { profile, houseNowW: null, ...input },
        PLAN_B_CONFIG,
        times(NOON, 5)
      )
    ).toEqual([150, 480, 330, 0, 300]);
  });

  it('counts the share of the outside temperature as planB does (0.5.6)', () => {
    const n = 24;
    const input: PlannerInput = {
      nowMs: NOON,
      prices: Array<number>(n).fill(0.33),
      roofW: Array<number>(n).fill(0),
      dcW: Array<number>(n).fill(0),
      profile,
      extraLoadW: times(0, n).map((_, i) => (i > 1 && i < 9 ? 700 : 0)),
      // Colder than usual (more), one warm hour that takes more than there
      // is (never below zero), and a value that is no number (left out).
      loadAdjW: times(0, n).map((_, i) =>
        i === 12 ? Number.NaN : i >= 16 && i < 20 ? -900 : 168
      ),
      socPct: 10,
      socAgeMs: 0,
      houseNowW: 1200,
      devMinSocPct: null,
    };
    const config = {
      ...PLAN_B_CONFIG,
      noodSoc: 0,
      battery: { ...PLAN_B_CONFIG.battery, ownW: 0 },
    };
    const load = houseLoad(input, config, times(NOON, n));
    const { loadAdjW: _adj, ...bare } = input;
    const plain = houseLoad(bare, config, times(NOON, n));
    // Past the hour in which the load of this moment is mixed in.
    expect(load[10]! - plain[10]!).toBeCloseTo(168, 9);
    expect(load[12]).toBe(plain[12]);
    expect(load[17]).toBe(0);
    for (let k = config.minSlots; k <= n; k++) {
      const res = planB({ ...input, prices: input.prices.slice(0, k) }, config);
      const kwh = load.slice(0, k).reduce((s, w) => s + (w / 1000) * 0.25, 0);
      expect(res.plan!.importKwh).toBeCloseTo(kwh, 9);
    }
  });
});
