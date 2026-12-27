// 0.6.9: a page that keeps giving the same telegram. Its values look live (the
// device writes them again every 9 s), while the smart meter went silent. The
// frame itself proves it: with its own power, its own counter must rise. Only
// that contradiction counts, never "the same for long" by itself: a house can
// draw a constant power, but then the counter moves.
//
// A false alarm takes the meter away from the plan and the fuse check, so
// every doubt here means "not still". Pure: no Homey, no clock, no I/O.

import type { P1Counters, P1Reading } from './reading';

/** Shorter than this the same frame is never called still. */
export const P1_STILL_MIN_MS = 2 * 60_000;
/** The energy the counter should have moved by, and did not (Wh). */
export const P1_STILL_MIN_WH = 20;
/**
 * Two reads further apart than this do not count together: the page was not
 * watched, or the clock was set (the slowest setting reads every 30 s).
 */
export const P1_STILL_GAP_MS = 45_000;

/** The counter this power goes to (kWh), or null when it cannot tell. */
function counterOf(powerW: number, c: P1Counters): number | null {
  const [total, t1, t2] =
    powerW > 0
      ? [c.consumed, c.consumedT1, c.consumedT2]
      : [c.returned, c.producedT1, c.producedT2];
  const kWh = total ?? (t1 !== null && t2 !== null ? t1 + t2 : null);
  // At 0 it may be a counter this meter does not keep.
  return kWh !== null && kWh > 0 ? kWh : null;
}

/** The smallest step the counters show (Wh): 1, or 10, 100, 1000. */
function stepWh(counters: P1Counters): number {
  let step = 1000;
  for (const kWh of Object.values(counters)) {
    if (kWh === null) continue;
    const wh = Math.round(kWh * 1000);
    while (step > 1 && wh % step !== 0) step /= 10;
  }
  return step;
}

export class P1StillWatch {
  private key: string | null = null;
  private seenMs = 0;
  private sameMs = 0;
  private still = false;

  /**
   * One frame the page gave; `key` stands for all its values (`frameKey`).
   * True while the page repeats an old telegram.
   */
  see(key: string, reading: P1Reading, nowMs: number): boolean {
    const gapMs = nowMs - this.seenMs;
    this.seenMs = nowMs;
    if (key !== this.key) {
      this.key = key;
      this.sameMs = 0;
      this.still = false;
      return false;
    }
    // Once proved it stays so until the page changes.
    if (this.still) return true;
    if (gapMs < 0 || gapMs > P1_STILL_GAP_MS) {
      this.sameMs = 0;
      return false;
    }
    this.sameMs += gapMs;
    if (
      this.sameMs < P1_STILL_MIN_MS ||
      counterOf(reading.powerW, reading.counters) === null
    ) {
      return false;
    }
    const missedWh = (Math.abs(reading.powerW) * this.sameMs) / 3_600_000;
    this.still =
      missedWh >= Math.max(P1_STILL_MIN_WH, 2 * stepWh(reading.counters));
    return this.still;
  }

  /** Another meter, or another address. */
  reset(): void {
    this.key = null;
    this.still = false;
  }
}
