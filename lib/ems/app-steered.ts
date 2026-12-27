import { EXEC_RUN_KEY, EXEC_SOURCE } from './exec-paper';
import { APP_LABEL, DEFAULT_LABEL } from './steering';
import type { ContextRow, Storage } from '../db/types';

/**
 * 0.7.0: who steered on a day that nobody named. "Wie stuurde de accu?" goes
 * by the periods the user names; a day without one was "andere sturing",
 * also when the app itself steered it (Live). That much the app knows: every
 * run is kept (`ems:exec`), with `lv` when it was a run of Live. Who else
 * steers a battery it cannot see, so a day that was named keeps its name.
 */

/**
 * With this share of the day in runs of Live the app steered all of it, and
 * below the other none of it: a restart, or a battery that was away for a
 * while, is no other steerer.
 */
const ALL = 0.9;
const NONE = 0.1;

/** A run every 5 minutes; on Uit there is none, so the time counts. */
const RUN_S = 300;

/**
 * The name of the day `range` ([start, end) in epoch s) from its own runs:
 * "de app (Live)", or both names in the order of the day when it was switched
 * on or off then; null when the app did not steer, or kept no runs.
 */
export function runsLabel(
  rows: readonly ContextRow[],
  range: readonly [number, number]
): string | null {
  const slots = Math.round((range[1] - range[0]) / RUN_S);
  const live = new Set<number>();
  for (const row of rows) {
    if (row.value === null) continue;
    try {
      const run = JSON.parse(row.value) as { lv?: unknown } | null;
      if (run?.lv === 1) live.add(Math.floor((row.ts - range[0]) / RUN_S));
    } catch {
      // a broken row says nothing
    }
  }
  if (live.size / slots <= NONE) return null;
  if (live.size / slots >= ALL) return APP_LABEL;
  // Live in the later half, on average: then it was switched on that day.
  const mean = [...live].reduce((s, i) => s + i + 0.5, 0) / live.size;
  return (
    mean > slots / 2 ? [DEFAULT_LABEL, APP_LABEL] : [APP_LABEL, DEFAULT_LABEL]
  ).join(' → ');
}

/**
 * The days that were asked for, per storage: a day that is over does not
 * change any more, and the report is made at every plan run.
 */
const known = new WeakMap<Storage, Map<string, string | null>>();
const KEEP = 40;

/** The name of the day from `range` ([start, end) in epoch s), read once. */
export function ownLabel(
  storage: Storage,
  range: readonly [number, number]
): string | null {
  const days = known.get(storage) ?? new Map<string, string | null>();
  known.set(storage, days);
  const key = range.join('-');
  const had = days.get(key);
  if (had !== undefined) return had;
  if (days.size >= KEEP) days.clear();
  const label = runsLabel(
    storage.readContextFor([EXEC_SOURCE], range[0], range[1] - 1, EXEC_RUN_KEY),
    range
  );
  days.set(key, label);
  return label;
}
