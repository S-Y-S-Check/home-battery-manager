// 0.6.9: the kWh total of a Smart Socket, before it goes to Homey. The total
// of a plug only rises. One that is lower for a moment (0 between two good
// answers) would be booked by Homey as a loss, and as use again once it is
// back. The same for one that is higher than the plug can have used since the
// last one. So such a total is only believed when it stays, as with the P1
// meter (lib/p1meter/reading.ts). Pure: no Homey, no clock.

import {
  P1_COUNTER_SLACK_KWH,
  P1_COUNTER_TOLERANCE_KWH,
  P1_REBASE_AFTER_FRAMES,
  P1_REBASE_AFTER_MS,
} from '../p1meter/reading';
import { PLUG_POWER_LIMIT_W } from '../protocol/plugs';

export interface CounterTrack {
  /** The last total that was believed; null = none yet. */
  kWh: number | null;
  /** When that was; null = before this start of the app. */
  atMs: number | null;
  /** The odd totals since then that agree with each other. */
  odd: { kWh: number; atMs: number; sinceMs: number; count: number } | null;
}

/** `shown`: what Homey has on the tile, also from before a restart. */
export function startCounter(shown: unknown): CounterTrack {
  return {
    kWh: typeof shown === 'number' && Number.isFinite(shown) ? shown : null,
    atMs: null,
    odd: null,
  };
}

/** The most a plug can add to its total between two moments. */
const mostUsed = (fromMs: number, toMs: number): number =>
  ((PLUG_POWER_LIMIT_W / 1000) * Math.max(0, toMs - fromMs)) / 3_600_000;

/**
 * One reading of the total. The track after it has the total to show in
 * `kWh`. An odd one (lower, or higher than can be) is taken over after 30
 * readings in a row that agree, over five minutes: then the plug really
 * started again. Never at exactly 0, which is also what a plug says that lost
 * touch with its own meter; the first use after a real start is more than 0.
 */
export function nextCounter(
  track: CounterTrack,
  kWh: number,
  nowMs: number
): CounterTrack {
  const { kWh: last, atMs, odd } = track;
  if (
    last === null ||
    (kWh >= last &&
      (atMs === null ||
        kWh - last <= mostUsed(atMs, nowMs) + P1_COUNTER_SLACK_KWH))
  ) {
    return { kWh, atMs: nowMs, odd: null };
  }
  // Rounding: the tile waits until the total is past it again.
  if (kWh < last && kWh >= last - P1_COUNTER_TOLERANCE_KWH) {
    return { ...track, odd: null };
  }

  const agrees =
    odd !== null &&
    nowMs >= odd.atMs &&
    kWh >= odd.kWh - P1_COUNTER_TOLERANCE_KWH &&
    kWh - odd.kWh <= mostUsed(odd.atMs, nowMs) + P1_COUNTER_TOLERANCE_KWH;
  const next = {
    kWh,
    atMs: nowMs,
    sinceMs: agrees ? odd.sinceMs : nowMs,
    count: agrees ? odd.count + 1 : 1,
  };
  return kWh > 0 &&
    next.count >= P1_REBASE_AFTER_FRAMES &&
    nowMs - next.sinceMs >= P1_REBASE_AFTER_MS
    ? { kWh, atMs: nowMs, odd: null }
    : { ...track, odd: next };
}
