import { describe, expect, it } from 'vitest';
import type { PriceSummary } from '../ems/price-summary';
import {
  dayAverage,
  PRICE_DAY_MIN_DAYS,
  PRICE_DAY_WINDOW,
  PRICE_FLAT_EUR,
  priceDays,
  priceDayStep,
  priceStep,
  SYMBOL_WORDS,
} from './symbols';

/**
 * Owner, 17-12: "dat prijssymbool op de prijzen tab is ook een
 * goed idee": how dear a whole day is. Its average price against the
 * averages of the 28 days up to and including it, in fifths as the quarter
 * step; "average" when those days differ less than 3 cents; no step with
 * fewer than 7 days.
 */

/** The local date `k` days after 2026-12-01 (k may be negative). */
const day = (k: number): string =>
  new Date(Date.UTC(2026, 11, 1 + k)).toISOString().slice(0, 10);
/** Averages per date: `list[i]` on day(start + i); null = no day. */
const avgs = (list: Array<number | null>, start = 0): Map<string, number> => {
  const m = new Map<string, number>();
  list.forEach((v, i) => {
    // As dayAverage gives them: 4 decimals.
    if (v !== null) m.set(day(start + i), Math.round(v * 1e4) / 1e4);
  });
  return m;
};
const quarters = (n: number, p: number | null = 0.3): Array<number | null> =>
  Array<number | null>(n).fill(p);

describe('the average of a day', () => {
  it('a whole day of quarters, also with 92 or 100 of them (summer time)', () => {
    expect(dayAverage(quarters(96, 0.25))).toBe(0.25);
    expect(dayAverage([...quarters(48, 0.2), ...quarters(48, 0.4)])).toBe(0.3);
    // 23 and 25 hours: whole days.
    expect(dayAverage(quarters(92, 0.31))).toBe(0.31);
    expect(dayAverage(quarters(100, 0.29))).toBe(0.29);
    // Hours instead of quarters (Homey Energie may give hourly prices).
    expect(dayAverage(quarters(24, 0.33), 60)).toBe(0.33);
  });

  it('needs 90 % of 24 hours with a price: no evening peak missing', () => {
    // 87 quarters = 21:45 h: enough; 86 = 21:30 h: not.
    expect(dayAverage([...quarters(87), ...quarters(9, null)])).toBe(0.3);
    expect(dayAverage([...quarters(86), ...quarters(10, null)])).toBeNull();
    // A short list is no whole day either.
    expect(dayAverage(quarters(40))).toBeNull();
    expect(dayAverage(quarters(21, 0.3), 60)).toBeNull();
    expect(dayAverage(quarters(22, 0.3), 60)).toBe(0.3);
    // A summer-time day with 5 quarters missing: 87 left, enough.
    expect(dayAverage([...quarters(87), ...quarters(5, null)])).toBe(0.3);
  });

  it('negative prices count as they are', () => {
    expect(dayAverage([...quarters(48, -0.1), ...quarters(48, 0.3)])).toBe(0.1);
    expect(dayAverage(quarters(96, -0.05))).toBe(-0.05);
  });

  it('garbage gives null, garbage quarters do not count', () => {
    for (const x of [null, undefined, 'x', 3, {}, []]) {
      expect(dayAverage(x), String(x)).toBeNull();
    }
    const odd: unknown[] = [...quarters(90, 0.3), 'x', NaN, Infinity, null];
    expect(dayAverage(odd)).toBe(0.3);
    expect(dayAverage(quarters(96), 0)).toBeNull();
    expect(dayAverage(quarters(96), NaN)).toBeNull();
  });
});

describe('the step of a day', () => {
  it('in fifths of the 28 days up to it, as the quarter step', () => {
    // 28 days, each one cent dearer: 0,20 … 0,47.
    const m = avgs(Array.from({ length: 28 }, (_, i) => 0.2 + i / 100));
    const last = priceDayStep(day(27), m)!;
    expect(last).toEqual({
      date: day(27),
      step: 5,
      flat: false,
      avg: 0.47,
      days: 28,
      spread: 0.27,
    });
    // The cheapest of 28 days ending on that date.
    const low = avgs([...Array.from({ length: 27 }, () => 0.4), 0.1]);
    expect(priceDayStep(day(27), low)).toMatchObject({ step: 1, days: 28 });
    // The same rule as priceStep: rank 1 + days cheaper, in fifths.
    for (let r = 1; r <= 28; r++) {
      const list = Array.from({ length: 28 }, (_, i): number =>
        i < r - 1 ? 0.1 : 0.5
      );
      list[27] = 0.3; // the day itself, cheaper than all 0,50 days
      const got = priceDayStep(day(27), avgs(list))!;
      expect(got.step, String(r)).toBe(
        priceStep({ rank: r, of: 28 }, null)!.step
      );
    }
  });

  it('the steps of a month, cheapest to dearest', () => {
    // 10 days: two per fifth.
    const m = avgs([0.21, 0.22, 0.25, 0.26, 0.3, 0.31, 0.35, 0.36, 0.4, 0.41]);
    // The last day with the average of each day in turn.
    const steps = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map(k => {
      const w = new Map(m);
      w.set(day(9), m.get(day(k))!);
      return priceDayStep(day(9), w)?.step;
    });
    expect(steps).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
  });

  it('only the 28 days up to and including it; later days do not count', () => {
    // 40 days: the first 12 are very dear, then 28 cheap-ish days.
    const list = [
      ...Array.from({ length: 12 }, () => 0.9),
      ...Array.from({ length: 28 }, (_, i) => 0.2 + i / 100),
    ];
    const m = avgs(list);
    const s = priceDayStep(day(39), m)!;
    expect(s.days).toBe(PRICE_DAY_WINDOW);
    expect(s.step).toBe(5);
    // Day 11 (the last dear one): its window is days 0–11 only (12 days);
    // the cheap days after it do not count.
    expect(priceDayStep(day(11), m)).toMatchObject({
      days: 12,
      flat: true,
      step: 3,
    });
    // Day 12 (0,20): cheapest of days 0–12.
    expect(priceDayStep(day(12), m)).toMatchObject({ step: 1, days: 13 });
  });

  it('fewer than 7 days with a price: no step; missing days do not count', () => {
    const six = avgs([0.2, 0.3, 0.4, 0.5, 0.6, 0.7]);
    expect(priceDayStep(day(5), six)).toBeNull();
    const seven = avgs([0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8]);
    expect(priceDayStep(day(6), seven)).toMatchObject({
      step: 5,
      days: PRICE_DAY_MIN_DAYS,
    });
    // Seven days spread over four weeks, with gaps: still a step.
    const gaps = avgs([
      0.2,
      null,
      null,
      0.3,
      null,
      0.4,
      null,
      null,
      null,
      0.5,
      null,
      0.6,
      null,
      null,
      null,
      null,
      0.7,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      null,
      0.35,
    ]);
    expect(priceDayStep(day(27), gaps)).toMatchObject({ step: 2, days: 7 });
    // A day the app has no average of: nothing.
    expect(priceDayStep(day(26), gaps)).toBeNull();
  });

  it('"average" when the days differ less than 3 cents', () => {
    const flat = avgs(
      Array.from({ length: 28 }, (_, i) => 0.3 + (i % 3) / 100)
    );
    expect(priceDayStep(day(27), flat)).toMatchObject({
      step: 3,
      flat: true,
      spread: 0.02,
    });
    // Exactly 3 cents (and floating point around it): not flat.
    const edge = avgs([0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.33]);
    expect(priceDayStep(day(6), edge)).toMatchObject({
      step: 5,
      flat: false,
      spread: PRICE_FLAT_EUR,
    });
    const edge2 = avgs([0.27, 0.3, 0.3, 0.3, 0.3, 0.3, 0.27]);
    expect(priceDayStep(day(6), edge2)).toMatchObject({ flat: false, step: 1 });
    // All the same: average.
    expect(priceDayStep(day(6), avgs(Array(7).fill(0.3)))).toMatchObject({
      step: 3,
      flat: true,
      spread: 0,
    });
  });

  it('negative averages: the cheapest of all', () => {
    const m = avgs([0.3, 0.32, 0.25, 0.31, 0.29, 0.33, -0.02]);
    expect(priceDayStep(day(6), m)).toMatchObject({
      step: 1,
      avg: -0.02,
      spread: 0.35,
    });
  });

  it('ties: the place of the first of them, as for a quarter', () => {
    const m = avgs([0.3, 0.3, 0.3, 0.3, 0.3, 0.2, 0.3]);
    // One day cheaper: rank 2 of 7 → the first fifth.
    expect(priceDayStep(day(6), m)?.step).toBe(1);
    const m2 = avgs([0.2, 0.2, 0.2, 0.4, 0.4, 0.4, 0.4]);
    // Three days cheaper: rank 4 of 7 → (3/7)·5 = 2,1 → step 3.
    expect(priceDayStep(day(6), m2)?.step).toBe(3);
  });

  it('garbage: no step, no error', () => {
    const m = avgs(Array(10).fill(0.3));
    expect(priceDayStep('morgen', m)).toBeNull();
    expect(priceDayStep('', m)).toBeNull();
    const odd = new Map<string, number>([...m, ['x', 0.1], [day(9), NaN]]);
    expect(priceDayStep(day(9), odd)).toBeNull();
    // A key that is no date is never compared with.
    const keys = new Map<string, number>([...m, ['2026-12', 9]]);
    expect(priceDayStep(day(9), keys)).toMatchObject({ days: 10, flat: true });
  });
});

describe('the steps the page gets', () => {
  /** The prices of today and tomorrow, as tab Prijzen en kosten has them. */
  const summary = (
    days: Array<{ date: string; avg: number; q: number[] }>,
    intervalMin = 15
  ): PriceSummary => ({
    intervalMin,
    formula: null,
    line: null,
    exportFormula: null,
    now: null,
    days: days.map(d => ({
      date: d.date,
      n: d.q.length,
      avg: d.avg,
      min: Math.min(...d.q),
      minAt: '03:00',
      max: Math.max(...d.q),
      maxAt: '18:00',
      start: 0,
      q: d.q,
    })),
  });
  /** Kept rows: day(k) → its quarters at one price. */
  const kept = (list: Array<[number, Array<number | null>]>) =>
    new Map(list.map(([k, q]) => [day(k), q]));

  it('kept days and today and tomorrow together; from a date on; oldest first', () => {
    const k = kept(
      Array.from({ length: 20 }, (_, i) => [i, quarters(96, 0.2 + i / 100)])
    );
    const s = summary([
      // Today: as the table shows it (its own average wins).
      { date: day(20), avg: 0.1, q: quarters(96, 0.11) as number[] },
      { date: day(21), avg: 0.6, q: quarters(96, 0.6) as number[] },
    ]);
    const got = priceDays({ kept: k, prices: s, from: day(18) });
    expect(got.map(d => [d.date, d.step, d.avg, d.days])).toEqual([
      // Owner, 18-12: one shared window, the 4 weeks up to the newest
      // day (here all 22 days), for every listed day.
      [day(18), 5, 0.38, 22],
      [day(19), 5, 0.39, 22],
      [day(20), 1, 0.1, 22],
      [day(21), 5, 0.6, 22],
    ]);
    // Without `from`: every day gets a step, measured against that window.
    expect(priceDays({ kept: k, prices: s })).toHaveLength(22);
  });

  it('the price of today and tomorrow wins over a kept row of that date', () => {
    const k = kept([
      ...Array.from(
        { length: 10 },
        (_, i) => [i, quarters(96, 0.3)] as [number, Array<number | null>]
      ),
      // Kept yesterday afternoon for today, with an older formula.
      [10, quarters(96, 0.9)],
    ]);
    const s = summary([
      { date: day(10), avg: 0.2, q: quarters(96, 0.2) as number[] },
    ]);
    const today = priceDays({ kept: k, prices: s, from: day(10) });
    expect(today).toEqual([
      { date: day(10), step: 1, flat: false, avg: 0.2, days: 11, spread: 0.1 },
    ]);
  });

  it('a summary day that is no whole day is left out; hours count as well', () => {
    const k = kept(
      Array.from({ length: 10 }, (_, i) => [i, quarters(96, 0.3 + i / 100)])
    );
    // 22 quarters of today only: no whole day.
    const part = summary([
      { date: day(10), avg: 0.9, q: quarters(22, 0.9) as number[] },
    ]);
    expect(priceDays({ kept: k, prices: part, from: day(10) })).toEqual([]);
    // Hourly prices, a whole day.
    const hours = summary(
      [{ date: day(10), avg: 0.1, q: quarters(24, 0.1) as number[] }],
      60
    );
    expect(priceDays({ kept: k, prices: hours, from: day(10) })).toMatchObject([
      { date: day(10), step: 1 },
    ]);
  });

  it('days of summer time and a kept day with gaps', () => {
    const k = kept([
      [0, quarters(92, 0.2)],
      [1, quarters(100, 0.21)],
      [2, [...quarters(80, 0.9), ...quarters(16, null)]],
      [3, quarters(96, 0.22)],
      [4, quarters(96, 0.23)],
      [5, quarters(96, 0.24)],
      [6, quarters(96, 0.25)],
      [7, quarters(96, 0.26)],
    ]);
    const got = priceDays({ kept: k });
    // Day 2 has too few quarters: not a day of its own, not compared with.
    // The shared window holds the other 7 days, so each of them gets a step.
    expect(got.map(d => d.date)).toEqual([0, 1, 3, 4, 5, 6, 7].map(day));
    expect(got[got.length - 1]).toMatchObject({
      days: 7,
      step: 5,
      spread: 0.06,
    });
  });

  it('owner, 18-12: an equal average gets the same word, a dearer day never a milder one', () => {
    // A slow rise over 4 weeks, and two days with the same average far apart.
    const k = kept(
      Array.from(
        { length: 28 },
        (_, i) =>
          [i, quarters(96, i === 3 || i === 24 ? 0.34 : 0.2 + i / 100)] as [
            number,
            Array<number | null>,
          ]
      )
    );
    const got = priceDays({ kept: k });
    const by = new Map(got.map(d => [d.date, d]));
    expect(by.get(day(3))!.step).toBe(by.get(day(24))!.step);
    const sorted = [...got].sort((a, b) => a.avg - b.avg);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i]!.step).toBeGreaterThanOrEqual(sorted[i - 1]!.step);
    }
  });

  it('nothing known, an old app or garbage: no steps, no error', () => {
    expect(priceDays({})).toEqual([]);
    expect(priceDays({ kept: null, prices: null })).toEqual([]);
    expect(
      priceDays({
        kept: new Map<string, Array<number | null>>([
          ['x', quarters(96)],
          [day(1), 'q' as unknown as Array<number | null>],
        ]),
        prices: {
          days: [null, { date: 3 }, { date: day(1), q: 'x' }],
        } as never,
      })
    ).toEqual([]);
    expect(
      priceDays({ kept: 'x' as never, prices: 'y' as never, from: 7 as never })
    ).toEqual([]);
  });

  it('plain data over the line, and words for every step', () => {
    const k = kept(
      Array.from({ length: 8 }, (_, i) => [i, quarters(96, 0.2 + i / 50)])
    );
    const got = priceDays({ kept: k });
    expect(JSON.parse(JSON.stringify(got))).toEqual(got);
    for (const d of got) {
      expect(SYMBOL_WORDS.nl.price[d.step - 1]).toBeTruthy();
    }
  });
});
