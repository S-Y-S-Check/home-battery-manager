import { describe, expect, it } from 'vitest';
import { expectedGainPerDay } from './plan-gain';
import { planB, PLAN_B_CONFIG, type PlanResult } from './planner';

/** 0.5.6: what a plan is expected to earn per 24 h. */

const totals = (netEur: number) => ({
  importKwh: 0,
  exportKwh: 0,
  gridChargeKwh: 0,
  costEur: netEur,
  socEndPct: 50,
  endKwh: 3,
  endValueEur: 0,
  netEur,
});
const result = (over: Partial<PlanResult>): PlanResult => ({
  safe: false,
  reason: null,
  start: 0,
  n: 96,
  rows: [],
  blocks: [],
  plan: totals(1),
  ref: totals(1.5),
  inp: { soc: 50, socAgeS: 0, houseNow: null },
  ...over,
});

describe('expectedGainPerDay', () => {
  it('only self-consumption less the plan, both net, per 96 quarters', () => {
    expect(expectedGainPerDay(result({}))).toBeCloseTo(0.5, 12);
    // A plan of 36 hours: the same gain counts for less per day.
    expect(expectedGainPerDay(result({ n: 144 }))).toBeCloseTo(1 / 3, 12);
    expect(expectedGainPerDay(result({ n: 48 }))).toBeCloseTo(1, 12);
  });

  it('against self-consumption that keeps the reserve, when the plan gives it', () => {
    expect(expectedGainPerDay(result({ refRes: totals(1.2) }))).toBeCloseTo(
      0.2,
      12
    );
    expect(expectedGainPerDay(result({ refRes: null }))).toBeCloseTo(0.5, 12);
  });

  it('null without totals', () => {
    expect(expectedGainPerDay(result({ plan: null }))).toBeNull();
    expect(expectedGainPerDay(result({ ref: null }))).toBeNull();
    expect(expectedGainPerDay(result({ n: 0 }))).toBeNull();
  });

  it('a real plan never expects to lose against self-consumption', () => {
    const prices = Array.from({ length: 96 }, (_, i) => (i < 24 ? 0.1 : 0.4));
    const plan = planB(
      {
        nowMs: Date.parse('2026-12-07T23:00:00Z'),
        prices,
        roofW: prices.map(() => 0),
        dcW: prices.map(() => 0),
        profile: {
          werkdag: Array<number>(96).fill(400),
          weekend: Array<number>(96).fill(400),
        },
        socPct: 30,
        socAgeMs: 0,
        houseNowW: null,
        devMinSocPct: 10,
      },
      PLAN_B_CONFIG
    );
    expect(expectedGainPerDay(plan)!).toBeGreaterThan(0.1);
  });
});
