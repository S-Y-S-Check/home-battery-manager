import { describe, expect, it } from 'vitest';
import { costPeriods, recentCost, type CostDay } from './cost-periods';

function day(
  date: string,
  house: number,
  measured: number | null,
  over: Partial<CostDay> = {}
): CostDay {
  return {
    date,
    quarters: 96,
    planned: 96,
    measured: measured === null ? null : { net: measured },
    actual: { net: 3 },
    app: { net: 2.9 },
    self: { net: 3.3 },
    none: { cost: 2.8 },
    houseKwh: house,
    meanPrice: 0.35,
    ...over,
  };
}

describe('what a kWh cost per week, month and year (0.4.20)', () => {
  it('sums the complete days per week, newest first, with weighted price', () => {
    const days = [
      day('2026-12-07', 8, 3.7),
      day('2026-12-08', 8, 3.5, { meanPrice: 0.45 }),
      day('2026-12-13', 9, 3.3),
      day('2026-12-14', 10, 3.0),
      day('2026-12-15', 10, 3.1, { quarters: 60 }), // incomplete
      day('2026-12-16', 0, 3.1), // no house use known
    ];
    const w = costPeriods(days, 'week');
    expect(w.map(p => [p.key, p.from, p.to, p.days])).toEqual([
      ['2026-W51', '2026-12-14', '2026-12-20', 1],
      ['2026-W50', '2026-12-07', '2026-12-13', 3],
    ]);
    // 0.6.3: from Sunday the 13th is in the next week; the sum is the same.
    const s = costPeriods(days, 'week', 0);
    expect(s.map(p => [p.key, p.from, p.to, p.days])).toEqual([
      ['2026-S51', '2026-12-13', '2026-12-19', 2],
      ['2026-S50', '2026-12-06', '2026-12-12', 2],
    ]);
    expect(s[0]!.houseKwh + s[1]!.houseKwh).toBe(35);
    expect(w[1]).toMatchObject({
      houseKwh: 25,
      measured: 10.5,
      none: 8.4,
      app: 8.7,
      actual: 9,
    });
    // (8 × 0,35 + 8 × 0,45 + 9 × 0,35) ÷ 25
    expect(w[1]!.avg).toBe(0.382);
  });

  it('months and years, and leaves measured out when a day lacks it', () => {
    const days = [
      day('2026-11-30', 9, 3),
      day('2026-12-01', 9, null),
      day('2026-12-02', 9, 3),
    ];
    const m = costPeriods(days, 'month');
    expect(m.map(p => [p.key, p.from, p.to])).toEqual([
      ['2026-12', '2026-12-01', '2026-12-31'],
      ['2026-11', '2026-11-01', '2026-11-30'],
    ]);
    // Where a week begins says nothing about a month.
    expect(costPeriods(days, 'month', 0)).toEqual(m);
    expect(m[0]!.measured).toBeNull();
    expect(m[1]!.measured).toBe(3);
    expect(costPeriods(days, 'year')).toMatchObject([
      { key: '2026', from: '2026-01-01', to: '2026-12-31', days: 3 },
    ]);
    // A week across two months.
    expect(costPeriods(days, 'week')[0]).toMatchObject({
      key: '2026-W49',
      from: '2026-11-30',
      to: '2026-12-06',
      days: 3,
    });
  });
});

describe('the last 7 or 14 days against no battery (0.4.27)', () => {
  // The owner, 07–12 December: measured, without a battery, stand-by, loss, shift.
  const SIX: CostDay[] = (
    [
      ['2026-12-07', 3.74, 4.2, 0.46, 0.3, 1.22],
      ['2026-12-08', 3.47, 3.77, 0.38, 0.35, 1.03],
      ['2026-12-09', 2.98, 2.57, 0.31, 0.11, 0.01],
      ['2026-12-10', 3.67, 3.21, 0.3, 0.17, 0.01],
      ['2026-12-11', 3.59, 3.31, 0.3, 0.17, 0.19],
      ['2026-12-12', 4.08, 3.64, 0.31, 0.13, 0],
    ] as const
  ).map(([date, me, none, standby, loss, shift]) =>
    day(date, 9, me, {
      none: { cost: none },
      split: { standby, loss, shift, sun: 0 },
    })
  );

  it('adds up the days, counts the cheaper ones, and splits the difference', () => {
    const r = recentCost([...SIX].reverse(), 7)!;
    expect(r).toMatchObject({
      span: 7,
      days: 6,
      from: '2026-12-06', // the first of the seven, not worked out
      to: '2026-12-12',
      houseKwh: 54,
      avg: 0.35,
      none: 20.7,
      measured: 21.53,
      cheaper: 2,
      dearer: 4,
    });
    expect(r.split).toEqual({ standby: 2.06, loss: 1.23, shift: 2.46, sun: 0 });
    const s = r.split!;
    expect(s.standby + s.loss - s.shift - s.sun).toBeCloseTo(
      r.measured - r.none,
      9
    );
  });

  it('leaves out days that are incomplete or without a meter', () => {
    const r = recentCost(
      [
        ...SIX,
        day('2026-12-13', 9, 9, { quarters: 60 }),
        day('2026-12-14', 9, null),
      ],
      7
    )!;
    // The week now runs from 08-12 to 14-12.
    expect([r.days, r.from, r.to]).toEqual([5, '2026-12-08', '2026-12-14']);
    expect(recentCost([], 7)).toBeNull();
    expect(recentCost([day('2026-12-14', 9, null)], 14)).toBeNull();
  });

  it('0.4.28: names every other day of the span, with the reason', () => {
    // The owner: Sunday 13-12 had 83 of its 96 quarters.
    const week = [
      ...SIX.slice(1),
      day('2026-12-13', 9, 3.4, { quarters: 83, planned: 83 }),
      day('2026-12-14', 9, 3),
    ];
    expect(recentCost(week, 7)).toMatchObject({
      span: 7,
      days: 6,
      from: '2026-12-08',
      to: '2026-12-14',
      missing: [{ date: '2026-12-13', why: 'quarters', quarters: 83, of: 96 }],
    });
    expect(recentCost(SIX.slice(0, 6), 7)!.missing).toEqual([
      { date: '2026-12-06', why: 'none' }, // never worked out
    ]);
    const more = recentCost(
      [
        day('2027-03-28', 9, 3, { quarters: 80 }),
        day('2027-03-27', 9, 3, { planned: 40 }),
        day('2027-03-26', 9, null),
        day('2027-03-29', 9, 3),
      ],
      7,
      date => (date === '2027-03-28' ? 92 : 96)
    )!;
    expect(more.missing.map(m => [m.date.slice(8), m.why, m.of])).toEqual([
      ['23', 'none', undefined],
      ['24', 'none', undefined],
      ['25', 'none', undefined],
      ['26', 'charge', undefined],
      ['27', 'plan', undefined],
      ['28', 'quarters', 92],
    ]);
    expect(more.days + more.missing.length).toBe(7);
  });

  it('no split as long as one day has none; 14 days look further back', () => {
    const old = day('2026-12-01', 9, 3);
    expect(recentCost([old, ...SIX], 7)!.split).not.toBeNull();
    const r = recentCost([old, ...SIX], 14)!;
    expect(r.days).toBe(7);
    // 0.4.28: the 14 days that the count and the missing ones are about.
    expect([r.from, r.to]).toEqual(['2026-11-29', '2026-12-12']);
    expect(r.split).toBeNull();
  });

  it('the same cost is neither cheaper nor dearer', () => {
    const r = recentCost([day('2026-12-07', 9, 2.8)], 7)!;
    expect([r.cheaper, r.dearer]).toEqual([0, 0]);
  });
});
