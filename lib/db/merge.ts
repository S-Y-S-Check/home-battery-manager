import type { Aggregate, SignalRow } from './types';

/**
 * Merging one recorded signal into another (0.2.2, the owner's choice, 03-12):
 * the rows of the old signal get the new signal's id for good, and the old
 * signal is gone afterwards. Used when a capability is renamed
 * (aecc_min_soc → battery_min_soc) and when a device is replaced by a new
 * one (the AECC S2400 by the S2400 of this app).
 *
 * Where both signals have a row for the same moment, these rules decide:
 *  - raw: a known value wins over an unknown one (null); when both are
 *    known, the target keeps its own. In practice the old device wrote a
 *    null at each quarter after it went away, while the new one already
 *    wrote real values at the same minute.
 *  - summaries: combined as if one signal had recorded both parts, see
 *    combineAggregates.
 *
 * 0.6.4: that is right for a capability that was renamed, but not for a
 * device that was replaced: a plug that froze at 800 W and the new one at
 * 10 W became 405 W, and two plugs that both measured counted twice. Then
 * the rows of the old one first go wherever the new one counts (`Span`,
 * `recorder/merge-devices.ts`), and nothing is combined any more.
 *
 * Of a replaced device (`cuts`) the signal that was recorded first keeps its
 * id and takes the new key; only the rows of the other one move
 * (`keepsOldId`). The tables are ordered by time, so moving a year of rows of
 * the old plug rewrote nearly the whole table, once per value: 20 s on a pc in
 * which nothing guards the battery. Moving the few hours of the new one takes
 * a fraction of a second. Nobody may keep a signal id over a merge: the
 * recorder forgets it, and the rows per day of the report follow
 * `report/alias.ts`.
 */

/** Where a signal goes: the key and the device it belongs to from now on. */
export interface MergeTarget {
  key: string;
  deviceId: string;
  capability: string;
  deviceName: string;
}

export interface MergeCounts {
  // 'renamed': there was no target signal yet, the old one took its key.
  // 'merged': the rows moved into an existing target signal.
  mode: 'renamed' | 'merged';
  // Rows that go on under the new key. 0.6.4: null = not counted, for a
  // replaced device: counting reads every table as a whole.
  raw: number | null;
  quarter: number | null;
  hour: number | null;
  day: number | null;
  context: number;
  // Insights blocks moved (0.2.4).
  insights: number | null;
  // Moments where both had a row and the rules above decided.
  overlaps: number;
}

/** From (inclusive) and to (exclusive), epoch seconds. */
export type Span = readonly [number, number];

/**
 * 0.6.4: of a replaced device, whether the old signal keeps its id and the
 * rows of the new one move: when the old one was recorded first.
 */
export const keepsOldId = (
  from: Pick<SignalRow, 'firstSeen'>,
  target: Pick<SignalRow, 'firstSeen'>
): boolean => from.firstSeen < target.firstSeen;

/** How long before a signal was first seen its first row can begin (s). */
const ROW_S = { raw: 900, quarter: 900, hour: 3600, day: 2 * 86_400 } as const;

/** No row of a signal is older than this (epoch s). Insights blocks are. */
export const firstRowS = (
  signal: Pick<SignalRow, 'firstSeen'>,
  table: keyof typeof ROW_S
): number => signal.firstSeen - ROW_S[table];

/** 0.6.4: rows removed by `cutSignal`, per table. */
export interface CutCounts {
  raw: number;
  quarter: number;
  hour: number;
  day: number;
  insights: number;
}

/**
 * 0.6.4: the highest id of a signal that was merged away (meta). A new signal
 * never gets that id again: the rows per day of the report keep the id of a
 * device, and would then count for another one.
 */
export const SIGNAL_TOP_META = 'signal_id_top';

/** The id of the next new signal. */
export function nextSignalId(
  ids: Iterable<number>,
  top: string | null
): number {
  let max = Number(top ?? 0);
  if (!Number.isFinite(max) || max < 0) max = 0;
  for (const id of ids) if (id > max) max = id;
  return max + 1;
}

/** The raw value to keep where both signals have one for the same minute. */
export function preferKnown(
  target: number | null,
  source: number | null
): number | null {
  return target === null ? source : target;
}

function sumKnown(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return a + b;
}

function pick(
  a: number | null,
  b: number | null,
  choose: (x: number, y: number) => number
): number | null {
  if (a === null) return b;
  if (b === null) return a;
  return choose(a, b);
}

/**
 * One summary for a period in which two signals both have a row.
 *
 * `older` is the part recorded first (the replaced device), `newer` the part
 * recorded after it. A part without known minutes (n = 0) adds nothing.
 * Counters: delta and rise add up, so the energy of both parts counts and
 * the jump between two meters (358 kWh → 0 kWh) does not.
 */
export function combineAggregates(
  older: Aggregate,
  newer: Aggregate,
  signalId: number
): Aggregate {
  if (older.n === 0 && newer.n === 0) {
    return { ...newer, signalId };
  }
  if (older.n === 0) return { ...newer, signalId };
  if (newer.n === 0) return { ...older, ts: newer.ts, signalId };
  const n = older.n + newer.n;
  const mean =
    older.mean === null || newer.mean === null
      ? (older.mean ?? newer.mean)
      : (older.mean * older.n + newer.mean * newer.n) / n;
  return {
    signalId,
    ts: newer.ts,
    n,
    mean,
    min: pick(older.min, newer.min, Math.min),
    max: pick(older.max, newer.max, Math.max),
    first: older.first ?? newer.first,
    last: newer.last ?? older.last,
    delta: sumKnown(older.delta, newer.delta),
    rise: sumKnown(older.rise, newer.rise),
  };
}

/** A new key for a capability on a device: "<deviceId>/<capability>". */
export function signalKey(deviceId: string, capability: string): string {
  return `${deviceId}/${capability}`;
}
