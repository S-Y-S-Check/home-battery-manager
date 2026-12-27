import { DAY_S, localDate, nextLocalDayStart } from '../db/time';
import type { Aggregate, Storage } from '../db/types';

/**
 * 0.5.5 (the maker, 18-12): when the battery was last completely
 * full, for tab Accu. The maker: charging to 100 % regularly is not needed
 * for the charge reading; once full after a long time without full or
 * empty lets the battery (its BMS) set its charge reading right again. So
 * the page only tells how long ago, with that advice: no alarm, no limit.
 *
 * From what the recorder keeps anyway: the day summaries of the charge
 * (their highest value) and, for the days not summed up yet (today), its
 * quarters. Read when the page asks, never per plan run; one signal, at
 * most a few hundred rows.
 */

/** At or above this (%) the battery counts as full: it reports whole %. */
export const FULL_SEEN_PCT = 99;
/** Quarters read at most for the days not summed up yet. */
export const FULL_QUARTER_DAYS = 14;

export interface LastFull {
  /** The last local day it reached FULL_SEEN_PCT; null = not since `since`. */
  date: string | null;
  /** Whole days from that day to today: 0 = today, 1 = yesterday. */
  daysAgo: number | null;
  /** The first day with a recorded charge: how far back the app can see. */
  since: string;
}

/** Days from one YYYY-MM-DD to another (calendar days, never negative). */
export function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T12:00:00Z`);
  const b = Date.parse(`${to}T12:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  return Math.max(0, Math.round((b - a) / (DAY_S * 1000)));
}

/**
 * Pure: the last day the charge reached FULL_SEEN_PCT, from summaries of
 * the charge (day rows and quarter rows mixed; their `max`). Rows without
 * a measured minute do not count. Null when there is no charge at all.
 */
export function lastFullFrom(
  rows: ReadonlyArray<Pick<Aggregate, 'ts' | 'n' | 'max'>>,
  today: string,
  timeZone: string
): LastFull | null {
  let first: number | null = null;
  let last: number | null = null;
  for (const r of rows) {
    if (!(r.n > 0)) continue;
    if (first === null || r.ts < first) first = r.ts;
    if (
      typeof r.max === 'number' &&
      Number.isFinite(r.max) &&
      r.max >= FULL_SEEN_PCT &&
      (last === null || r.ts > last)
    ) {
      last = r.ts;
    }
  }
  if (first === null) return null;
  const date = last === null ? null : localDate(last, timeZone);
  return {
    date,
    daysAgo: date === null ? null : daysBetween(date, today),
    since: localDate(first, timeZone),
  };
}

/**
 * The last time the charge (`socKey`, e.g. "<battery>/measure_battery")
 * was full, looking back to `fromS`. Null without a recorded charge, or
 * when the database cannot be read (the rest of tab Accu goes on).
 */
export function readLastFull(
  storage: Storage,
  socKey: string,
  fromS: number,
  nowS: number,
  timeZone: string
): LastFull | null {
  try {
    const signal = storage.listSignals().find(s => s.key === socKey);
    if (signal === undefined) return null;
    const days = storage.readAggregatesFor('day', [signal.id], fromS, nowS);
    const lastDay = days.length > 0 ? days[days.length - 1]!.ts : null;
    // The days after the last day summary (today, or more when the
    // summaries lag): their quarters, at most FULL_QUARTER_DAYS.
    const qFrom = Math.max(
      lastDay === null ? fromS : nextLocalDayStart(lastDay, timeZone),
      nowS - FULL_QUARTER_DAYS * DAY_S
    );
    const quarters =
      qFrom < nowS + 60
        ? storage.readAggregatesFor('quarter', [signal.id], qFrom, nowS + 60)
        : [];
    return lastFullFrom(
      [...days, ...quarters],
      localDate(nowS, timeZone),
      timeZone
    );
  } catch {
    return null;
  }
}
