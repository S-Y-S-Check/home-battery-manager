import { describe, expect, it } from 'vitest';
import { compileFormula } from '../webapi/homey-energy';
import {
  guessDate,
  guessFrom,
  guessPrices,
  withKnown,
  type PriceDayReal,
} from './price-guess';
import { localDateStart } from '../db/time';

/** 0.6.9: the prices of a day that are not there yet. */

const Z = 'Europe/Amsterdam';
const F = compileFormula('1.21 * [[price]] + 0.13');
const add = (d: string, n: number): string =>
  new Date(Date.parse(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const quarters = (d: string): number =>
  (localDateStart(add(d, 1), Z)! - localDateStart(d, Z)!) / 900;
/** A day whose market price at clock hour h is f(h). */
function day(date: string, f: (h: number) => number): PriceDayReal {
  const t0 = localDateStart(date, Z)! * 1000;
  const spots = Array.from({ length: quarters(date) }, (_, i) => {
    const hm = new Date(t0 + i * 9e5).toLocaleTimeString('sv-SE', {
      timeZone: Z,
    });
    return f(Number(hm.slice(0, 2)));
  });
  return { date, spots, prices: spots.map(p => F.apply({ price: p })) };
}
const peak = (level: number, hour: number) => (h: number) =>
  level + (h === hour ? 0.2 : 0);
const at = (g: { prices: number[] }, h: number): number =>
  Math.round(g.prices[h * 4]! * 1e4) / 1e4;
const imp = (spot: number): number =>
  Math.round(F.apply({ price: spot }) * 1e4) / 1e4;
const days = (
  last: string,
  n: number,
  f: (date: string) => (h: number) => number
): PriceDayReal[] =>
  Array.from({ length: n }, (_, i) => add(last, i - n + 1)).map(d =>
    day(d, f(d))
  );

describe('the guess', () => {
  it('is half the last real day and half the usual shape on its level', () => {
    // Wednesday 9 December; every day before has its peak at 08:00 on level
    // 0.10, the last one (Tuesday) at 18:00 on level 0.30.
    const rows = days('2026-12-08', 28, d =>
      d === '2026-12-08' ? peak(0.3, 18) : peak(0.1, 8)
    );
    const g = guessPrices(rows, '2026-12-09', Z, F)!;
    const mean = 0.3 + 0.2 / 24;
    expect(g.prices).toHaveLength(96);
    // Usual shape at 08:00: 0.2 − 0.2/24 over the mean; else −0.2/24.
    expect(at(g, 3)).toBe(imp((0.3 + 0.3) / 2));
    expect(at(g, 8)).toBe(imp((0.3 + mean + 0.2 - 0.2 / 24) / 2));
    expect(at(g, 18)).toBe(imp((0.5 + 0.3) / 2));
    expect(g.spots![32]! * 1.21 + 0.13).toBeCloseTo(g.prices[32]!, 9);
    // Working days only: 28 days back is Wednesday 11 November.
    expect(g).toMatchObject({ last: '2026-12-08', days: 28 });
  });

  it('looks at days of the same kind: a holiday is a Sunday', () => {
    const kind = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
    const f = (d: string) => peak(0.1, [20, 8, 8, 8, 8, 8, 12][kind(d)]!);
    const rows = days('2026-12-24', 28, f);
    // First Christmas day is a Friday.
    const xmas = guessPrices(rows, '2026-12-25', Z, F)!;
    expect(at(xmas, 20)).toBeGreaterThan(imp(0.19));
    expect(at(xmas, 12)).toBeLessThan(imp(0.11));
    const sat = guessPrices(days('2026-12-18', 28, f), '2026-12-19', Z, F)!;
    expect(at(sat, 12)).toBeGreaterThan(imp(0.19));
    expect(at(sat, 20)).toBeLessThan(imp(0.11));
  });

  it('a new user: 0, 1, 2, 3 days', () => {
    const f = (d: string) => peak(0.1, Number(d.slice(8)) % 24);
    const g = (n: number) =>
      guessPrices(days('2026-12-08', n, f), '2026-12-09', Z, F);
    expect(g(0)).toBeNull();
    // One day (Tuesday, peak at 08:00): that day alone.
    expect(g(1)).toMatchObject({ days: 1, last: '2026-12-08' });
    expect(at(g(1)!, 8)).toBe(imp(0.3));
    // Two working days count as a kind already.
    expect(g(2)!.days).toBe(2);
    // Sunday after three days of which one is a Sunday… none: the last 14.
    const three = guessPrices(days('2026-12-12', 3, f), '2026-12-13', Z, F)!;
    expect(three.days).toBe(3);
    // Two days of other kinds are too few for a shape: the last day alone.
    const two = guessPrices(days('2026-12-12', 2, f), '2026-12-13', Z, F)!;
    expect(two.days).toBe(1);
    expect(at(two, 12)).toBe(imp(0.3));
  });

  it('never more than one day after the last real one', () => {
    const rows = days('2026-12-08', 28, () => peak(0.1, 8));
    expect(guessPrices(rows, '2026-12-10', Z, F)).toBeNull();
    // A gap further back does no harm.
    expect(
      guessPrices(
        rows.filter(r => r.date !== '2026-12-07'),
        '2026-12-09',
        Z,
        F
      )
    ).not.toBeNull();
    // The last day is there for less than 22 hours: no day to go by.
    const cut = rows.map(r =>
      r.date === '2026-12-08'
        ? { ...r, prices: r.prices.slice(0, 80), spots: r.spots!.slice(0, 80) }
        : r
    );
    expect(guessPrices(cut, '2026-12-09', Z, F)).toBeNull();
  });

  it('is right by the clock on the days of 92 and 100 quarters', () => {
    const f = () => peak(0.1, 8);
    for (const [sunday, n] of [
      ['2026-03-29', 92],
      ['2026-10-25', 100],
    ] as const) {
      const before = guessPrices(days(add(sunday, -1), 27, f), sunday, Z, F)!;
      expect(before.prices).toHaveLength(n);
      const eight = 32 + (n - 96);
      expect(before.prices.indexOf(Math.max(...before.prices))).toBe(eight);
      expect(before.endMs - before.startMs).toBe(n * 9e5);
      // And the other way: made out of that Sunday.
      const after = guessPrices(days(sunday, 27, f), add(sunday, 1), Z, F)!;
      expect(after.prices).toHaveLength(96);
      expect(after.prices.indexOf(Math.max(...after.prices))).toBe(32);
      expect(after.prices.every(Number.isFinite)).toBe(true);
    }
  });

  it('counts kept market prices with the cost formula of now', () => {
    const rows = days('2026-12-08', 10, () => () => 0.1);
    const dearer = compileFormula('1.21 * [[price]] + 0.2');
    expect(guessPrices(rows, '2026-12-09', Z, dearer)!.prices[0]).toBeCloseTo(
      0.321,
      9
    );
    // Rows from before 0.4.22 have no market price: as they were kept.
    const old = rows.map(({ date, prices }) => ({ date, prices }));
    const g = guessPrices(old, '2026-12-09', Z, dearer)!;
    expect(g.prices[0]).toBeCloseTo(0.251, 9);
    expect(g.spots).toBeNull();
  });

  it('keeps prices below zero, and one odd day does not bend the shape', () => {
    const rows = days(
      '2026-06-10',
      28,
      d => h =>
        d === '2026-06-03' ? (h === 3 ? 4 : -0.5) : h === 13 ? -0.2 : 0.05
    );
    const g = guessPrices(rows, '2026-06-11', Z, F)!;
    expect(at(g, 13)).toBeLessThan(0);
    expect(at(g, 3)).toBe(imp(0.05));
  });
});

describe('a hole in a day that is known otherwise', () => {
  // The days before it: dear in the evening, each as the other.
  const usual = (h: number): number => (h >= 17 && h < 21 ? 0.3 : 0.1);
  const rows = days('2026-12-08', 28, () => usual);
  const D = '2026-12-09';
  const g = guessPrices(rows, D, Z, F)!;
  /** That day with these hours left out, filled. */
  const filled = (f: (h: number) => number, ...holes: number[]) => {
    const real = day(D, f);
    const cut = (list: ReadonlyArray<number | null>) =>
      list.map((p, k) => (holes.includes(Math.floor(k / 4)) ? null : p));
    const got = withKnown(
      g,
      [...rows, { ...real, prices: cut(real.prices), spots: cut(real.spots!) }],
      F
    );
    return { ...got, off: (h: number): number => at(got, h) - imp(f(h)) };
  };

  it('0.7.0: follows the hours beside it, with the shape of the guess', () => {
    // A day that is dear all round, and one that is cheap.
    for (const more of [0.5, -0.12]) {
      const f = (h: number): number => usual(h) + more;
      for (const holes of [[20], [21], [16, 17], [0], [23], [15, 16, 17, 18]]) {
        const got = filled(f, ...holes);
        for (const h of holes) expect(got.off(h)).toBeCloseTo(0, 3);
        expect(got.real!.filter(x => !x)).toHaveLength(holes.length * 4);
        // The market price as well, for the feed-in after net metering.
        expect(got.spots![holes[0]! * 4]).toBeCloseTo(f(holes[0]!), 4);
      }
    }
  });

  it('goes over from the one side to the other', () => {
    // Dearer than usual before it, as usual behind it.
    const got = filled(h => usual(h) + (h < 12 ? 0.4 : 0), 12);
    const more = got.prices.slice(48, 52).map((p, k) => p - g.prices[48 + k]!);
    expect(more.map(x => Math.round((x / 1.21) * 1e3) / 1e3)).toEqual([
      0.35, 0.25, 0.15, 0.05,
    ]);
  });

  it('0.7.0: what is known of the day before is not lost to a list with holes', () => {
    // Kept whole the day before; now Homey leaves three hours out of it.
    const whole = day(D, usual);
    const cut = (list: ReadonlyArray<number | null>) =>
      list.map((p, k) => ([14, 16, 17].includes(k >> 2) ? null : p));
    const hole = {
      ...whole,
      prices: cut(whole.prices),
      spots: cut(whole.spots!),
    };
    const next = add(D, 1);
    const real = guessPrices([...rows, whole], next, Z, F);
    expect(guessPrices([...rows, whole, hole], next, Z, F)).toEqual(real);
    expect(guessPrices([...rows, hole, whole], next, Z, F)).toEqual(real);
    // Of two that know as much the last one counts, as before.
    const other = day(D, () => 0.4);
    expect(guessPrices([...rows, whole, other], next, Z, F)).toEqual(
      guessPrices([...rows, other], next, Z, F)
    );
  });

  it('a day without any price keeps the guess as it was', () => {
    expect(withKnown(g, rows, F)).toBe(g);
    expect(withKnown(g, [], null)).toBe(g);
  });
});

describe('when', () => {
  const ms = (s: string): number => Date.parse(s);
  it('tomorrow from 15:00 on, when the prices do not reach its end', () => {
    // 15:00 in December: 36 quarters left of today.
    expect(guessDate(ms('2026-12-08T14:00:20Z'), Z, 36)).toBe('2026-12-09');
    expect(guessDate(ms('2026-12-08T13:59:20Z'), Z, 37)).toBeNull();
    expect(guessDate(ms('2026-12-08T14:00:20Z'), Z, 132)).toBeNull();
    // A hole in tomorrow, or in today: that day.
    expect(guessDate(ms('2026-12-08T14:00:20Z'), Z, 40)).toBe('2026-12-09');
    expect(guessDate(ms('2026-12-08T13:59:20Z'), Z, 41)).toBeNull();
    expect(guessDate(ms('2026-12-08T14:00:20Z'), Z, 131)).toBe('2026-12-09');
    expect(guessDate(ms('2026-12-08T14:00:20Z'), Z, 20)).toBe('2026-12-08');
    expect(guessDate(ms('2026-12-08T09:00:20Z'), Z, 20)).toBe('2026-12-08');
    // The whole of a day of 92 and of 100 quarters is known.
    expect(guessDate(ms('2027-03-27T14:00:20Z'), Z, 36 + 92)).toBeNull();
    expect(guessDate(ms('2027-10-30T13:00:20Z'), Z, 36 + 100)).toBeNull();
    expect(guessDate(ms('2027-10-30T13:00:20Z'), Z, 36 + 96)).toBe(
      '2027-10-31'
    );
    // 23:55: the last quarter of the day.
    expect(guessDate(ms('2026-12-08T22:55:20Z'), Z, 1)).toBe('2026-12-09');
    expect(guessDate(ms('2026-12-31T22:55:20Z'), Z, 1)).toBe('2027-01-01');
  });
  it('the day itself without any price', () => {
    expect(guessDate(ms('2026-12-08T23:00:20Z'), Z, 0)).toBe('2026-12-09');
    expect(guessDate(ms('2026-12-09T09:00:20Z'), Z, 0)).toBe('2026-12-09');
  });
  it('gives the part from a quarter on', () => {
    const g = guessPrices(
      days('2026-12-08', 5, () => h => h / 100),
      '2026-12-09',
      Z,
      F
    )!;
    const part = guessFrom(g, g.startMs + 90 * 9e5);
    expect(part.prices).toEqual(g.prices.slice(90));
    expect(part.spots).toEqual(g.spots!.slice(90));
    expect(guessFrom({ ...g, spots: null }, g.startMs).spots).toEqual(
      Array(96).fill(null)
    );
  });
});
