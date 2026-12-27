import type { Aggregate } from '../db/types';

/**
 * 0.4.28: what went to the grid per quarter (kWh), from
 * the grid meter's own "returned" counter. The mean grid power of a quarter
 * loses short feed-in: taking and giving back within the same quarter
 * cancel out (14 days: 0,2 kWh, while the meter counted more than 1).
 *
 * The summaries keep per quarter what the counter rose since the quarter
 * before (`delta`). After a quarter without a reading they start again at
 * the first new reading, so what went back during such a hole is in no
 * delta; here it is spread evenly over the quarters of the hole.
 *
 * Null = the counter does not say: not recorded, a hole at the edge of the
 * rows, or a counter that went back or jumped (a reset, another meter). The
 * caller then takes the mean power.
 *
 * Pure: no Homey, no clock, no I/O.
 */

const QUARTER_S = 900;
/** 3 × 35 A during a quarter; more is a jump of the counter. */
const MAX_KWH = 6;

/**
 * Read this much more on both sides of a day: a hole around midnight then
 * still has its two ends (a day that counts misses at most 8 quarters).
 */
export const RETURNED_MARGIN_S = 9 * QUARTER_S;

export function returnedQuarters(
  rows: readonly Aggregate[],
  fromS: number,
  count: number
): Array<number | null> {
  const out = Array<number | null>(count).fill(null);
  const put = (ts: number, kwh: number): void => {
    const k = (ts - fromS) / QUARTER_S;
    if (k >= 0 && k < count) out[k] = kwh;
  };
  let before: { ts: number; last: number } | null = null;
  for (const r of [...rows].sort((a, b) => a.ts - b.ts)) {
    if (r.n === 0 || r.last === null || r.delta === null) continue;
    if (r.delta >= 0 && r.delta <= MAX_KWH) put(r.ts, r.delta);
    const hole = before === null ? 0 : (r.ts - before.ts) / QUARTER_S - 1;
    if (before !== null && hole > 0) {
      // What the counter rose since the last reading and no delta holds.
      const kwh = Math.round((r.last - before.last - r.delta) * 1e6) / 1e6;
      if (kwh >= 0 && kwh <= MAX_KWH * hole) {
        for (let t = before.ts + QUARTER_S; t < r.ts; t += QUARTER_S) {
          put(t, kwh / hole);
        }
      }
    }
    before = { ts: r.ts, last: r.last };
  }
  return out;
}

/** The counter at the start of a day and now (kWh, as the meter shows it). */
export interface MeterStand {
  start: number;
  end: number;
  /** Of when `start` is (epoch s), when it is not that of the day's start. */
  at?: number;
  /** Of when `end` is (epoch s): the end of its quarter. */
  to: number;
}

/**
 * 0.7.0: the readings themselves, for who wants to lay them beside the meter:
 * the last one before `fromS` (that is where the first `delta` counts from),
 * else the first one after it, and the last one. Null without two, or when the
 * counter went back (another meter). With the app off around midnight, or one
 * that began later, the first one is not of 00:00: then it says of when it is.
 */
export function meterStand(
  rows: readonly Aggregate[],
  fromS: number
): MeterStand | null {
  let start: number | null = null;
  let end: number | null = null;
  let at = fromS;
  let to = fromS;
  for (const r of [...rows].sort((a, b) => a.ts - b.ts)) {
    if (r.n === 0 || r.last === null) continue;
    if (r.ts < fromS) {
      start = r.last;
      at = r.ts + QUARTER_S; // the end of its quarter
      continue;
    }
    if (start === null) {
      start = r.first ?? r.last;
      at = r.ts;
    }
    if (r.last < (end ?? start)) return null;
    end = r.last;
    to = r.ts + QUARTER_S;
  }
  const r3 = (x: number): number => Math.round(x * 1000) / 1000;
  return start === null || end === null
    ? null
    : { start: r3(start), end: r3(end), ...(at === fromS ? {} : { at }), to };
}
