import { describe, expect, it } from 'vitest';
import {
  dayBalance,
  MAKER_STEP_EFF,
  makerLossKwh,
  MIN_FLOW_KWH,
  withFlow,
  type BalanceDay,
  type FlowInput,
} from './battery-balance';
import { sumPeriods } from './battery-periods';

/**
 * 0.5.4: per day on tab Accu where the power went, erin =
 * eruit. The days of the owner's S2400 (7,2 kWh, stand-by 35,6 W) of 10 to 14
 * December, from the sketch of the idea.
 */

const CAP = 7.2;
/** 35,6 W the whole day. */
const STANDBY = (35.6 * 24) / 1000;

const input = (over: Partial<FlowInput>): FlowInput => ({
  inKwh: 0,
  outKwh: 0,
  pvKwh: 0,
  soc0: 50,
  soc1: 50,
  standbyKwh: STANDBY,
  ...over,
});

describe('dayBalance: erin = eruit (0.5.4)', () => {
  it('do 10-12: "2 %" is no bad battery, most of it is still in', () => {
    const f = dayBalance(
      input({ inKwh: 2.15, pvKwh: 0.2, outKwh: 0.04, soc0: 30, soc1: 46 }),
      CAP
    )!;
    expect(f.into).toEqual([
      { k: 'grid', kwh: 2.15 },
      { k: 'sun', kwh: 0.2 },
    ]);
    expect(f.out).toEqual([
      { k: 'house', kwh: 0.04 },
      { k: 'store', kwh: 1.15 },
      { k: 'standby', kwh: 0.85 },
      { k: 'heat', kwh: 0.3 },
    ]);
    expect([f.inKwh, f.outKwh]).toEqual([2.35, 2.35]);
    expect(f).toMatchObject({
      note: 'kept',
      housePct: 2,
      socKnown: true,
      soc0: 30,
      soc1: 46,
      overKwh: 0,
      standbyPlan: false,
    });
  });

  it('zo 13-12: "189 %" came out of its store', () => {
    const f = dayBalance(
      input({ inKwh: 0.74, pvKwh: 0.2, outKwh: 1.4, soc0: 46, soc1: 20 }),
      CAP
    )!;
    expect(f.into).toEqual([
      { k: 'grid', kwh: 0.74 },
      { k: 'sun', kwh: 0.2 },
      { k: 'store', kwh: 1.87 },
    ]);
    expect(f.out).toEqual([
      { k: 'house', kwh: 1.4 },
      { k: 'standby', kwh: 0.85 },
      { k: 'heat', kwh: 0.56 },
    ]);
    expect([f.inKwh, f.outKwh]).toEqual([2.81, 2.81]);
    expect(f.note).toBe('drawn');
    expect(f.housePct).toBe(149);
  });

  it('ma 14-12: a rest smaller than the stand-by is one piece', () => {
    const f = dayBalance(
      input({ inKwh: 5.6, pvKwh: 0.2, outKwh: 3.4, soc0: 20, soc1: 44 }),
      CAP
    )!;
    expect(f.out).toEqual([
      { k: 'house', kwh: 3.4 },
      { k: 'store', kwh: 1.73 },
      { k: 'both', kwh: 0.67 },
    ]);
    expect(f.out.map(p => p.k)).not.toContain('standby');
    expect([f.inKwh, f.outKwh]).toEqual([5.8, 5.8]);
    expect(f.note).toBeNull();
  });

  it('a negative rest: more out than in, beyond one step of the charge', () => {
    const f = dayBalance(input({ inKwh: 1, outKwh: 1.5 }), CAP)!;
    expect(f.out).toEqual([{ k: 'house', kwh: 1.5 }]);
    expect([f.inKwh, f.outKwh, f.overKwh]).toEqual([1, 1.5, 0.5]);
    expect(f.note).toBe('over');
    // Within one step (1 % of 7,2 kWh = 0,072): the reading, not odd.
    const small = dayBalance(input({ inKwh: 1, outKwh: 1.04 }), CAP)!;
    expect([small.overKwh, small.note, small.outKwh]).toEqual([0, null, 1.04]);
    expect(small.out).toEqual([{ k: 'house', kwh: 1.04 }]);
  });

  it('without a charge at both ends: one piece, or at least from its store', () => {
    const left = dayBalance(input({ inKwh: 2, outKwh: 1, soc0: null }), CAP)!;
    expect(left.socKnown).toBe(false);
    expect(left.out).toEqual([
      { k: 'house', kwh: 1 },
      { k: 'left', kwh: 1 },
    ]);
    expect([left.inKwh, left.outKwh, left.note]).toEqual([2, 2, null]);
    const drew = dayBalance(
      input({ inKwh: 0.5, outKwh: 1.2, soc1: null }),
      CAP
    )!;
    expect(drew.into).toEqual([
      { k: 'grid', kwh: 0.5 },
      { k: 'store', kwh: 0.7 },
    ]);
    expect([drew.inKwh, drew.outKwh, drew.overKwh]).toEqual([1.2, 1.2, 0]);
    // Without a capacity the charge says nothing in kWh either.
    expect(dayBalance(input({ inKwh: 2, outKwh: 1 }), null)!.socKnown).toBe(
      false
    );
    expect(dayBalance(input({ inKwh: 2, outKwh: 1 }), 0)!.out[1]!.k).toBe(
      'left'
    );
  });

  it('more to stand-by than into its store: "mostly stand-by"', () => {
    // za 12-12: 1,10 grid, 0,10 sun, 0,10 to the house, 44 → 46 %.
    const f = dayBalance(
      input({ inKwh: 1.1, pvKwh: 0.1, outKwh: 0.1, soc0: 44, soc1: 46 }),
      CAP
    )!;
    expect(f.out.map(p => p.k)).toEqual(['house', 'store', 'standby', 'heat']);
    expect(f.note).toBe('standby');
  });

  it('a quiet day is mostly stand-by; an unknown stand-by stays one piece', () => {
    const quiet = dayBalance(input({ inKwh: 1, outKwh: 0.1 }), CAP)!;
    expect(quiet.out).toEqual([
      { k: 'house', kwh: 0.1 },
      { k: 'standby', kwh: 0.85 },
      { k: 'heat', kwh: 0.05 },
    ]);
    expect(quiet.note).toBe('standby');
    const unknown = dayBalance(
      input({ inKwh: 1, outKwh: 0.5, standbyKwh: null }),
      CAP
    )!;
    expect(unknown.out).toEqual([
      { k: 'house', kwh: 0.5 },
      { k: 'both', kwh: 0.5 },
    ]);
    expect(unknown.standbyPlan).toBe(false);
  });

  it('nothing through the battery, or no numbers: no bars', () => {
    expect(dayBalance(input({ inKwh: 0.01, outKwh: 0.01 }), CAP)).toBeNull();
    expect(MIN_FLOW_KWH).toBe(0.05);
    expect(
      dayBalance(
        input({ inKwh: Number.NaN, outKwh: -2, pvKwh: undefined as never }),
        CAP
      )
    ).toBeNull();
  });
});

describe('withFlow: a day or a period with its balance (0.5.4)', () => {
  const day = (over: Partial<BalanceDay>): BalanceDay => ({
    date: '2026-12-10',
    quarters: 96,
    meterInKwh: 2.15,
    meterOutKwh: 0.04,
    batteryInKwh: 1.9,
    batteryOutKwh: 0.05,
    pvDcKwh: 0.2,
    standbyW: 35.6,
    socStart: 30,
    socEnd: 46,
    efficiency: 0.51,
    ...over,
  });

  it('the stand-by of the day over its measured hours', () => {
    const d = withFlow(day({}), CAP, 36);
    expect(d.date).toBe('2026-12-10');
    expect(d.flow!.out[2]).toEqual({ k: 'standby', kwh: 0.85 });
    expect(d.flow!.standbyPlan).toBe(false);
  });

  it('without a measured stand-by: the setting, marked', () => {
    const d = withFlow(day({ standbyW: null, quarters: 48 }), CAP, 36);
    // 36 W × 12 hours.
    expect(d.flow!.out).toContainEqual({ k: 'standby', kwh: 0.43 });
    expect(d.flow!.standbyPlan).toBe(true);
    expect(withFlow(day({ standbyW: null }), CAP, 0).flow!.standbyPlan).toBe(
      false
    );
  });

  it('a period: its quarters, else 24 hours per day', () => {
    const week = {
      meterInKwh: 20,
      meterOutKwh: 13,
      pvDcKwh: 1.5,
      standbyW: 36,
      socStart: 40,
      socEnd: 40,
      days: 7,
    };
    // 36 W × 168 hours = 6,05 kWh.
    expect(withFlow(week, CAP, 36).flow!.out).toContainEqual({
      k: 'standby',
      kwh: 6.05,
    });
    expect(
      withFlow({ ...week, quarters: 96 * 3 }, CAP, 36).flow!.out
    ).toContainEqual({ k: 'standby', kwh: 2.59 });
  });

  it('sumPeriods adds up the quarters of its days', () => {
    const p = sumPeriods(
      [day({ date: '2026-12-14' }), day({ date: '2026-12-15', quarters: 50 })],
      '2026-12-15',
      CAP
    );
    expect(p[0]).toMatchObject({ kind: 'week', quarters: 146 });
  });
});

describe('the rest against the maker (0.5.5, 18-12)', () => {
  it('94 % per step: ≈ 6 % of grid, house and sun', () => {
    expect(MAKER_STEP_EFF).toBe(0.94);
    // do 10-12: 6 % × (2,15 + 0,04 + 0,20) = 0,1434.
    expect(makerLossKwh(2.15, 0.04, 0.2)).toBe(0.14);
    // zo 13-12: 6 % × (0,74 + 1,4 + 0,2).
    expect(makerLossKwh(0.74, 1.4, 0.2)).toBe(0.14);
    expect(makerLossKwh(5, 4.5, 0.7)).toBe(0.61);
    // Nothing measured, or nonsense: no loss.
    expect(makerLossKwh(0, 0, 0)).toBe(0);
    expect(makerLossKwh(-1, Number.NaN, 2)).toBe(0.12);
  });

  it('each day carries the expected loss and one step of the charge', () => {
    const f = dayBalance(
      input({ inKwh: 2.15, pvKwh: 0.2, outKwh: 0.04, soc0: 30, soc1: 46 }),
      CAP
    )!;
    // The rest 0,30 kWh against ± 0,14 kWh expected.
    expect(f.out[3]).toEqual({ k: 'heat', kwh: 0.3 });
    expect(f.makerKwh).toBe(0.14);
    // 1 % of 7,2 kWh.
    expect(f.stepKwh).toBe(0.072);
    // Without a capacity: no step, the expected loss still.
    const n = dayBalance(input({ inKwh: 2, outKwh: 1 }), null)!;
    expect(n.stepKwh).toBeNull();
    expect(n.makerKwh).toBe(0.18);
  });
});
