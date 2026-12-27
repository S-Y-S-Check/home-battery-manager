import type { Storage } from '../db/types';

/**
 * 0.7.2: does the grid meter the app uses really measure the house?
 *
 * A battery without a meter of its own can give 0 W for the grid, all day. The
 * app then made a plan, with a house that uses nothing, and Live could be
 * switched on. The check for the main fuse, every minute, saw 0 W as well: with
 * 6 kW in the house the battery charged on for 24 of 32 minutes (replayed on
 * the whole app). Such a number is not told by being old or away
 * (`grid-failover.ts` lets exactly 0 W stand on purpose), only by never moving.
 *
 * So: it moves when it went up or down by at least MOVES_W in the last three
 * hours, by what the app recorded of it (the summary per quarter, and the
 * values of the last twenty minutes, that are not summed up yet) or read
 * itself. In a house that is lived in every real meter does: over 344 hours of
 * a P1 meter, nights and a battery that evens it out with them, it was never
 * less than 35 W in three hours (28 W in one). For who has just begun a kettle
 * is enough. Not longer than that: a meter that stopped this morning is none.
 *
 * Reads only. Pure, except for what it remembers of the last look.
 */

/** From the lowest to the highest reading, at least (W). */
export const MOVES_W = 20;
/** How far back it looks. */
export const MOVES_LOOK_S = 3 * 3_600;
/** The values that may not be in a summary yet. */
const RAW_LOOK_S = 1_200;
/** Seen for less than this in that time: it may still come. */
export const MOVES_NEW_MS = 3_600_000;
/** What was found holds for so long: it is not read again at every look. */
const KEEP_MOVES_MS = 900_000;
const KEEP_STILL_MS = 20_000;
/** A plan run every five minutes, and some in between. */
const OWN_MAX = 80;

export type GridState =
  /** No grid meter is chosen. */
  | 'none'
  /** Not seen to move, and measured for less than an hour. */
  | 'new'
  /** It stands still. */
  | 'still'
  /** Nothing comes in, by the last plan run (`grid-failover.ts`). */
  | 'gone'
  /** So too, and Homey says why: the user does not share it with this app. */
  | 'hidden'
  | 'moves';

export interface GridSeen {
  state: GridState;
  /** What it reads all the time (W); null: nothing, or not known. */
  w: number | null;
  /** Not one watt of difference: no meter does that, a battery at work neither. */
  flat?: true;
}

/** What the recorder keeps of one signal; `Storage` has it. */
export type GridStore = Pick<
  Storage,
  'listSignals' | 'readAggregatesFor' | 'readRaw'
>;

export class GridWatch {
  private last: { key: string; atMs: number; seen: GridSeen } | null = null;
  /** What the plan runs themselves read, the oldest first. */
  private own: { key: string; at: Array<{ ms: number; w: number }> } = {
    key: '',
    at: [],
  };

  /** A plan run read the meter in use. */
  saw(key: string, w: number | null, nowMs: number): void {
    if (w === null || !Number.isFinite(w)) return;
    const before = this.own.key === key ? this.own.at : [];
    this.own = {
      key,
      at: [
        ...before.filter(
          x => x.ms <= nowMs && nowMs - x.ms <= MOVES_LOOK_S * 1000
        ),
        { ms: nowMs, w },
      ].slice(-OWN_MAX),
    };
  }

  /** `key`: "<device>/<capability>" of the meter in use, null without one. */
  look(key: string | null, store: GridStore | null, nowMs: number): GridSeen {
    if (key === null) return { state: 'none', w: null };
    const l = this.last;
    const keep = l?.seen.state === 'moves' ? KEEP_MOVES_MS : KEEP_STILL_MS;
    if (l?.key === key && nowMs >= l.atMs && nowMs - l.atMs < keep) {
      return l.seen;
    }
    const seen = this.read(key, store, nowMs);
    this.last = { key, atMs: nowMs, seen };
    return seen;
  }

  private read(key: string, store: GridStore | null, nowMs: number): GridSeen {
    let min = Infinity;
    let max = -Infinity;
    let w: number | null = null;
    const add = (v: number | null): void => {
      if (v === null || !Number.isFinite(v)) return;
      min = Math.min(min, v);
      max = Math.max(max, v);
    };
    const from = nowMs - MOVES_LOOK_S * 1000;
    // Since when it is seen, as far back as it looks.
    let sinceMs = nowMs;
    const own = this.own.key === key ? this.own.at : [];
    for (const x of own) {
      if (x.ms < from || x.ms > nowMs) continue;
      add(x.w);
      w = x.w;
      sinceMs = Math.min(sinceMs, x.ms);
    }
    const nowS = Math.floor(nowMs / 1000);
    const signal = store?.listSignals().find(s => s.key === key);
    if (store && signal) {
      for (const a of store.readAggregatesFor(
        'quarter',
        [signal.id],
        Math.floor(from / 1000),
        nowS + 1
      )) {
        add(a.min);
        add(a.max);
        w = a.last ?? w;
        sinceMs = Math.min(sinceMs, a.ts * 1000);
      }
      if (!(max - min >= MOVES_W)) {
        for (const r of store.readRaw(nowS - RAW_LOOK_S, nowS + 60)) {
          if (r.signalId !== signal.id) continue;
          add(r.value);
          w = r.value ?? w;
        }
      }
    }
    if (max - min >= MOVES_W) return { state: 'moves', w: null };
    return {
      state: nowMs - sinceMs < MOVES_NEW_MS ? 'new' : 'still',
      w: w === null ? null : Math.round(w),
      ...(max === min ? { flat: true as const } : {}),
    };
  }
}
