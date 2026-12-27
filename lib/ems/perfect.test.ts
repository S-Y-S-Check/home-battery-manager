import { describe, expect, it } from 'vitest';
import { perfectView, PERFECT_MIN_EUR } from './perfect';
import type { DayLike } from './steering';
import type { PerfectSource } from './strategies';

/** 0.5.6: "how close to perfect?": two kept lists joined by date. */

const evalDay = (
  date: string,
  over: Partial<{
    none: number;
    app: number;
    meter: number | null;
    quarters: number;
    planned: number;
  }> = {}
): DayLike => ({
  date,
  quarters: over.quarters ?? 96,
  planned: over.planned ?? over.quarters ?? 96,
  measured: over.meter === null ? null : { net: over.meter ?? 2.88 },
  app: { net: over.app ?? 2.69 },
  self: { net: 2.9 },
  none: { cost: over.none ?? 3 },
});
const kept = (
  date: string,
  best: number | null = 2.58,
  rules: number | null = 2.6,
  quarters = 96
): PerfectSource => ({ date, quarters, best, rules });

describe('perfectView', () => {
  it('0.6.9: worked out with other battery settings: shown, not counted', () => {
    const at = (key: string) =>
      perfectView(
        [{ ...evalDay('2026-12-18'), key }],
        [{ ...kept('2026-12-18'), model: '5|0.1|1|0.1' }],
        '2026-12-18'
      );
    expect(at('5|0.1|1|0.1').sum!.n).toBe(1);
    const other = at('5|0.1|1|0.3');
    expect(other.yesterday).toMatchObject({ counts: false, off: false });
    expect(other.sum).toBeNull();
  });

  it('the example: 0.42 saved at best, the plan 0.31 (74 %), the meter 0.12 (29 %)', () => {
    const v = perfectView(
      [evalDay('2026-12-18')],
      [kept('2026-12-18')],
      '2026-12-18'
    );
    expect(v.yesterday).toEqual({
      date: '2026-12-18',
      best: 0.42,
      app: 0.31,
      real: 0.12,
      appPct: 74,
      realPct: 29,
      counts: true,
      off: false,
    });
    expect(v.sum).toEqual({
      n: 1,
      best: 0.42,
      app: 0.31,
      real: 0.12,
      appPct: 74,
      realPct: 29,
    });
    expect(v.todo).toBe(0);
  });

  it('perfect is the lower of the plan without and with the plan rules', () => {
    const day = [evalDay('d')];
    expect(perfectView(day, [kept('d', 2.7, 2.58)], 'd').days[0]!.best).toBe(
      0.42
    );
    expect(perfectView(day, [kept('d', null, 2.58)], 'd').days[0]!.best).toBe(
      0.42
    );
    expect(perfectView(day, [kept('d', 2.58, null)], 'd').days[0]!.best).toBe(
      0.42
    );
    // Neither plan was made: the day is not listed.
    expect(perfectView(day, [kept('d', null, null)], 'd').days).toEqual([]);
  });

  it('no percentage when there was nothing to earn (under 2 cents)', () => {
    expect(PERFECT_MIN_EUR).toBe(0.02);
    const v = perfectView(
      [evalDay('d', { none: 2.59, app: 2.6, meter: 2.65 })],
      [kept('d')],
      'd'
    );
    expect(v.days[0]).toMatchObject({
      best: 0.01,
      app: -0.01,
      real: -0.06,
      appPct: null,
      realPct: null,
      counts: true,
    });
    expect(v.sum).toMatchObject({ n: 1, appPct: null, realPct: null });
    // Exactly 2 cents: a percentage.
    const two = perfectView(
      [evalDay('d', { none: 2.6, app: 2.59 })],
      [kept('d')],
      'd'
    );
    expect(two.days[0]!.appPct).toBe(50);
  });

  it('a day does not count: incomplete, other quarters, or the meter beat perfect', () => {
    const evals = [
      evalDay('2026-12-10'),
      evalDay('2026-12-11', { quarters: 80 }), // too little measured
      evalDay('2026-12-12', { planned: 40 }), // too little planned
      evalDay('2026-12-13'), // the other row has 92 quarters
      evalDay('2026-12-14', { meter: 2.56 }), // 2 cents under perfect
      evalDay('2026-12-15', { meter: 2.575 }), // half a cent: fine
      evalDay('2026-12-16', { meter: null }), // no state of charge
      evalDay('2026-12-17'), // not kept by the strategies
    ];
    const perfect = [
      kept('2026-12-10'),
      kept('2026-12-11', 2.58, 2.6, 80),
      kept('2026-12-12'),
      kept('2026-12-13', 2.58, 2.6, 92),
      kept('2026-12-14'),
      kept('2026-12-15'),
      kept('2026-12-16'),
      kept('2026-12-09'), // not in the day table
    ];
    const v = perfectView(evals, [...perfect].reverse(), '2026-12-17', 2);
    expect(v.days.map(d => [d.date.slice(8), d.counts, d.off])).toEqual([
      ['10', true, false],
      ['11', false, false],
      ['12', false, false],
      ['13', false, false],
      ['14', false, true],
      ['15', true, false],
      ['16', true, false],
    ]);
    // Yesterday is not worked out by both: no card for it yet.
    expect(v.yesterday).toBeNull();
    expect(v.todo).toBe(2);
    // The sums over the three days that count; the meter lacks one.
    expect(v.sum).toEqual({
      n: 3,
      best: 1.26,
      app: 0.93,
      real: null,
      appPct: 74,
      realPct: null,
    });
    // Yesterday is given also when it does not count (the page marks it).
    expect(perfectView(evals, perfect, '2026-12-14').yesterday).toMatchObject({
      counts: false,
      off: true,
    });
  });

  it('nothing kept: no days, no sum', () => {
    expect(perfectView([], undefined, 'd')).toEqual({
      days: [],
      yesterday: null,
      sum: null,
      todo: 0,
    });
    expect(perfectView([evalDay('d')], [], 'd', 14).todo).toBe(14);
  });
});
