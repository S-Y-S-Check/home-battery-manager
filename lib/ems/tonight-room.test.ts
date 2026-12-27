import { describe, expect, it } from 'vitest';
import { PLAN_B_CONFIG, type PlannerInput } from './planner';
import { shaveRoom } from './peak-shave';
import { chargeRoom } from './tonight-room';

const Q = 900_000;
const T0 = Date.parse('2026-12-10T17:00:00Z'); // 18:00 local
const N = 100;
const input = (x: Partial<PlannerInput> = {}): PlannerInput => ({
  nowMs: T0 + 60_000,
  prices: Array<number>(N).fill(0.3),
  roofW: Array<number>(N).fill(0),
  dcW: Array<number>(N).fill(0),
  profile: {
    werkdag: Array.from({ length: 96 }, (_, i) => (i < 28 ? 300 : 900)),
    weekend: Array<number>(96).fill(500),
  },
  socPct: 40,
  socAgeMs: 0,
  houseNowW: null,
  devMinSocPct: 10,
  ...x,
});

describe('how much may be charged per quarter, for the estimate of tonight', () => {
  it('nothing holds it back: no limit', () => {
    const at = chargeRoom(input(), PLAN_B_CONFIG, null);
    expect(at(T0, 40)).toBe(Infinity);
    expect(at(T0 + 500 * Q, 40)).toBe(Infinity);
  });

  it('the group where a run goes on, and not after the plan', () => {
    const chargeCapW = Array.from({ length: N }, (_, i) =>
      i < 4 ? 900 : Infinity
    );
    const at = chargeRoom(input({ chargeCapW }), PLAN_B_CONFIG, null);
    expect(at(T0 + 3 * Q, 40)).toBe(900);
    expect(at(T0 + 4 * Q, 40)).toBe(Infinity);
    expect(at(T0 + (N + 3) * Q, 40)).toBe(Infinity);
  });

  it('the cold by the charge at that moment; after the plan as at its end', () => {
    const chg = Array.from({ length: N }, () =>
      Array.from({ length: 10 }, (_, k) => (k < 8 ? 1820 : 910))
    );
    const cold = {
      cell: Array<number>(N).fill(8),
      chg,
      dis: Array<null>(N).fill(null),
      own: Array<number>(N).fill(Infinity),
    };
    const at = chargeRoom(input(), PLAN_B_CONFIG, cold);
    expect(at(T0, 40)).toBeCloseTo(1820 / 0.91, 6);
    expect(at(T0, 85)).toBeCloseTo(910 / 0.91, 6);
    expect(at(T0, 100)).toBeCloseTo(910 / 0.91, 6);
    expect(at(T0 + (N + 20) * Q, 40)).toBeCloseTo(2000, 6);
    // The user's own lower limit counts too.
    const own = { ...cold, own: Array<number>(N).fill(1000) };
    expect(chargeRoom(input(), PLAN_B_CONFIG, own)(T0, 40)).toBeCloseTo(
      1000,
      6
    );
  });

  it('the own limit for the grid beside the house; after the plan that of a day earlier', () => {
    const at = chargeRoom(
      input({ shaveRoomW: w => shaveRoom(2500, w) }),
      PLAN_B_CONFIG,
      null
    );
    const evening = shaveRoom(2500, 900 + 37);
    const night = shaveRoom(2500, 300 + 37);
    expect(at(T0, 40)).toBe(evening);
    expect(at(T0 + 40 * Q, 40)).toBe(night); // 04:00
    expect(at(T0 + (40 + 96) * Q, 40)).toBe(night); // a night later
    expect(night).toBeGreaterThan(evening);
  });
});
