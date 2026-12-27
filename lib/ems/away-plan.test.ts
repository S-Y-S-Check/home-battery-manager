import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { firstPart, houseLoad } from './house-load';
import { PLAN_B_CONFIG, planB, type PlannerInput } from './planner';

/**
 * 0.5.6: the optional planner input `profileOverrideW` (nobody
 * home). Without it, or with nothing in it, the plan is the script's on
 * every case of its fixture; with it only those quarters change, and
 * `houseLoad` counts what the plan counts.
 */

const fixture = JSON.parse(
  readFileSync(join(__dirname, '../../test/fixtures/ems-plan-b.json'), 'utf8')
) as { cases: Array<{ name: string; input: PlannerInput }> };

const Q = 900_000;
/** Tuesday 15-12, 12:00 local. */
const NOON = Date.parse('2026-12-15T11:00:00Z');
const times = (from: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => from + i * Q);
const profile = {
  werkdag: Array.from({ length: 96 }, (_, s) => (s >= 72 ? 500 : 300)),
  weekend: Array<number>(96).fill(450),
};

describe('profileOverrideW off = the plan of the script', () => {
  for (const c of fixture.cases) {
    it(c.name, () => {
      const plain = planB(c.input);
      const n = c.input.prices.length;
      expect(
        planB({ ...c.input, profileOverrideW: Array<null>(n).fill(null) })
      ).toEqual(plain);
      expect(planB({ ...c.input, profileOverrideW: [] })).toEqual(plain);
      // Only a finite value of 0 or more counts.
      expect(
        planB({
          ...c.input,
          profileOverrideW: Array.from({ length: n }, (_, i) =>
            i % 3 === 0 ? NaN : i % 3 === 1 ? -5 : Infinity
          ),
        })
      ).toEqual(plain);
    });
  }
});

describe('profileOverrideW: the away load instead of the profile', () => {
  const n = 40;
  const base: PlannerInput = {
    nowMs: NOON,
    prices: Array<number>(n).fill(0.33),
    roofW: Array<number>(n).fill(0),
    dcW: Array<number>(n).fill(0),
    profile,
    // An empty battery: the house takes all from the grid.
    socPct: 10,
    socAgeMs: 0,
    houseNowW: null,
    devMinSocPct: null,
  };
  const config = {
    ...PLAN_B_CONFIG,
    noodSoc: 0,
    battery: { ...PLAN_B_CONFIG.battery, ownW: 0 },
  };
  const importOf = (input: PlannerInput): number =>
    planB(input, config).plan!.importKwh;
  /** Away from now for 10 quarters (until 14:30) at 180 W. */
  const away = Array.from({ length: n }, (_, i) => (i < 10 ? 180 : null));

  it('before the end the away value, from the end on the profile', () => {
    expect(houseLoad(base, config, times(NOON, 12))).toEqual(
      Array(12).fill(300)
    );
    const w = houseLoad(
      { ...base, profileOverrideW: away },
      config,
      times(NOON, n)
    );
    expect(w.slice(0, 10)).toEqual(Array(10).fill(180));
    expect(w.slice(10, 24)).toEqual(Array(14).fill(300));
    expect(w.slice(24)).toEqual(Array(16).fill(500));
    // 10 quarters × 120 W less.
    expect(
      importOf(base) - importOf({ ...base, profileOverrideW: away })
    ).toBeCloseTo((10 * 120 * 0.25) / 1000, 9);
  });

  it('the load of now stays mixed into the first hour, a run stays on top', () => {
    const w = houseLoad(
      {
        ...base,
        houseNowW: 1000,
        profileOverrideW: away,
        extraLoadW: [0, 0, 0, 0, 0, 2000],
      },
      config,
      times(NOON, 12)
    );
    // A half, three eighths, a quarter and an eighth of 1 000 W.
    expect(w.slice(0, 7)).toEqual([590, 487.5, 385, 282.5, 180, 2180, 180]);
    expect(w[10]).toBe(300);
    // 0 W is a value too.
    expect(
      houseLoad(
        { ...base, profileOverrideW: [0, null] },
        config,
        times(NOON, 2)
      )
    ).toEqual([0, 300]);
  });

  it('a period that begins later in the horizon', () => {
    const later = Array.from({ length: n }, (_, i) => (i >= 30 ? 200 : null));
    const w = houseLoad(
      { ...base, profileOverrideW: later },
      config,
      times(NOON, n)
    );
    expect(w.slice(0, 24)).toEqual(Array(24).fill(300));
    expect(w.slice(24, 30)).toEqual(Array(6).fill(500));
    expect(w.slice(30)).toEqual(Array(10).fill(200));
  });

  it('houseLoad is what planB counts, quarter by quarter', () => {
    const input: PlannerInput = {
      ...base,
      houseNowW: 1200,
      extraLoadW: times(0, n).map((_, i) => (i > 1 && i < 9 ? 700 : 0)),
      profileOverrideW: Array.from({ length: n }, (_, i) =>
        i < 6 || (i >= 20 && i < 30) ? 180 + i : null
      ),
    };
    const load = houseLoad(input, config, times(NOON, n));
    for (const min of [0, 10.5, 14.9]) {
      const nowMs = NOON + min * 60_000;
      const part = firstPart(nowMs);
      for (let k = config.minSlots; k <= n; k++) {
        const res = planB(
          { ...input, nowMs, prices: input.prices.slice(0, k) },
          config
        );
        const kwh = load
          .slice(0, k)
          .reduce((s, x, i) => s + (x / 1000) * 0.25 * (i ? 1 : part), 0);
        expect(res.plan!.importKwh).toBeCloseTo(kwh, 9);
      }
    }
  });
});
