import { describe, expect, it } from 'vitest';
import type { Aggregate } from '../db/types';
import { summarizeQuarter } from '../recorder/summarize';
import { meterStand, returnedQuarters } from './returned';

const T0 = 1797030000;
const row = (
  k: number,
  first: number,
  last: number,
  delta: number | null,
  n = 15
): Aggregate => ({
  signalId: 9,
  ts: T0 + k * 900,
  n,
  mean: last,
  min: first,
  max: last,
  first,
  last,
  delta,
  rise: delta,
});
const total = (x: ReadonlyArray<number | null>): number =>
  x.reduce<number>((s, v) => s + (v ?? 0), 0);

describe('what went to the grid, from the meter’s counter (0.4.28)', () => {
  it('takes the rise of the counter per quarter', () => {
    const rows = [
      row(1, 10.004, 10.01, 0.01), // counted on from 10,000
      row(0, 9.99, 10, 0.02),
      row(2, 10.01, 10.01, 0),
    ];
    expect(returnedQuarters(rows, T0, 3)).toEqual([0.02, 0.01, 0]);
  });

  it('spreads what went back during a hole over its quarters, once', () => {
    // Quarters 1–4 without the app; the counter went from 10,0 to 10,4.
    const rows = [row(0, 10, 10, 0), row(5, 10.4, 10.5, 0.1)];
    const back = returnedQuarters(rows, T0, 6);
    expect(back.map(v => Math.round(v! * 1000) / 1000)).toEqual([
      0, 0.1, 0.1, 0.1, 0.1, 0.1,
    ]);
    expect(total(back)).toBeCloseTo(10.5 - 10, 9);
    // The same with rows that know nothing (the meter was offline).
    const unknown = [1, 2, 3, 4].map(k => ({
      ...row(k, 0, 0, null, 0),
      first: null,
      last: null,
    }));
    expect(returnedQuarters([...rows, ...unknown], T0, 6)).toEqual(back);
    // A delta that does cover the hole is not added again.
    const covered = returnedQuarters(
      [row(0, 10, 10, 0), row(5, 10.4, 10.5, 0.5)],
      T0,
      6
    );
    expect(total(covered)).toBeCloseTo(0.5, 9);
  });

  it('adds up to the meter as the app keeps its summaries', () => {
    // A reading per minute; minutes 20 to 69 the app was off.
    const reading = (m: number): number =>
      Math.round((4498.558 + m * 0.0021) * 1000) / 1000;
    const rows: Aggregate[] = [];
    let previous: Aggregate[] = [];
    for (let k = 0; k < 8; k++) {
      const minutes = Array.from({ length: 15 }, (_, i) => k * 15 + i).filter(
        m => m < 20 || m >= 70
      );
      const made =
        minutes.length === 0
          ? []
          : summarizeQuarter({
              ts: T0 + k * 900,
              minutes: minutes.map(m => T0 + m * 60),
              raw: minutes.map(m => ({
                ts: T0 + m * 60,
                signalId: 9,
                value: reading(m),
              })),
              kinds: new Map([[9, 'counter']]),
              previous: new Map(previous.map(a => [a.signalId, a.last])),
            });
      rows.push(...made);
      previous = made;
    }
    const meter = reading(119) - reading(0);
    const deltas = rows.reduce((s, r) => s + r.delta!, 0);
    expect(meter - deltas).toBeGreaterThan(0.1); // lost in the summaries
    expect(total(returnedQuarters(rows, T0, 8))).toBeCloseTo(meter, 6);
  });

  it('a hole around midnight: each day gets its own quarters', () => {
    // Read with two quarters more on both sides; the hole: −1, 0 and 1.
    const rows = [row(-2, 10, 10, 0), row(2, 10.3, 10.3, 0)];
    expect(returnedQuarters(rows, T0, 3)).toEqual([
      expect.closeTo(0.1, 9),
      expect.closeTo(0.1, 9),
      0,
    ]);
    const before = returnedQuarters(rows, T0 - 3 * 900, 3);
    expect(before).toEqual([null, 0, expect.closeTo(0.1, 9)]);
  });

  it('says nothing when the counter went back or jumped', () => {
    // A glitch: 4 499 → 0 → 4 499, then another meter, then normal again.
    const rows = [
      row(0, 4499, 4499, 0),
      row(1, 0, 0, -4499),
      row(2, 4499, 4499.1, 4499.1),
      row(3, 12, 12, -4487.1),
      row(4, 12, 12.05, 0.05),
      row(7, 900, 900, 0), // a hole with a jump in it
    ];
    expect(returnedQuarters(rows, T0, 8)).toEqual([
      0,
      null,
      null,
      null,
      0.05,
      null,
      null,
      0,
    ]);
    expect(returnedQuarters([], T0, 2)).toEqual([null, null]);
  });
});

describe('the readings themselves (0.7.0)', () => {
  it('the last one before midnight and the last one of today', () => {
    const rows = [
      row(-2, 9.9, 9.95, 0.05),
      row(1, 10.02, 10.2, 0.18),
      row(-1, 9.95, 10, 0.05),
      row(0, 10, 10.02, 0.02),
    ];
    const s = meterStand(rows, T0)!;
    expect(s).toEqual({ start: 10, end: 10.2, to: T0 + 2 * 900 });
    // Between them lies what the quarters add up to.
    expect(s.end - s.start).toBeCloseTo(
      total(returnedQuarters(rows, T0, 2)),
      9
    );
  });

  it('began to measure today: from its first reading, with its time', () => {
    expect(meterStand([row(5, 10.1, 10.3, 0.2)], T0)).toEqual({
      start: 10.1,
      end: 10.3,
      at: T0 + 5 * 900,
      to: T0 + 6 * 900,
    });
    // In the first quarter of the day it is that of 00:00.
    expect(meterStand([row(0, 10.1, 10.3, 0.2)], T0)).toEqual({
      start: 10.1,
      end: 10.3,
      to: T0 + 900,
    });
  });

  it('off around midnight: the last reading before it, with its time', () => {
    // Off from 22:30 (the quarter of 22:15 was the last one) to 01:30.
    const rows = [row(-7, 9.8, 10, 0.2), row(6, 10.6, 10.7, 0.7)];
    expect(meterStand(rows, T0)).toEqual({
      start: 10,
      end: 10.7,
      at: T0 - 6 * 900,
      to: T0 + 7 * 900,
    });
  });

  it('a meter that has been silent since: of when the last reading is', () => {
    // Rows without a reading after it do not count.
    const rows = [row(-1, 9.9, 10, 0.1), row(8, 11, 11.4, 1.4)];
    const none = { ...row(20, 0, 0, null, 0), first: null, last: null };
    expect(meterStand([...rows, none], T0)).toMatchObject({
      end: 11.4,
      to: T0 + 9 * 900,
    });
  });

  it('nothing today, or a counter that went back: no readings', () => {
    expect(meterStand([], T0)).toBeNull();
    expect(meterStand([row(-1, 9, 10, 1)], T0)).toBeNull();
    expect(
      meterStand([row(-1, 9, 10, 1), row(0, 0, 0.2, null)], T0)
    ).toBeNull();
    expect(meterStand([row(-1, 9, 10, 1), row(0, 0, 0, 0, 0)], T0)).toBeNull();
  });
});
