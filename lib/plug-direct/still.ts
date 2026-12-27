// Values that stand still on the direct route. Measured on a real plug on
// 22-12-2026: its voltage moves by 0.1 or 0.2 V every few seconds, also when
// nothing is on and the power is 0 W. So when all the measured values, the
// voltage too, are exactly the same for ten minutes, the plug repeats an old
// measurement and must not be shown as live. Pure: no Homey, no clock.
//
// 0.6.9: all of that was measured with the plug on. Whether it still measures
// its voltage while it is off is not known, so off with (nearly) 0 W is no
// sign.

import { PLUG_FROZEN_MS } from '../homey/plug-state';
import type { PlugDirectReading } from './reading';

export const PLUG_STILL_MS = PLUG_FROZEN_MS;
/** Not read for this long: the same value may then come by chance. */
export const STILL_GAP_MS = 2 * 60_000;
/** Below this a plug that is off uses nothing: a meter may leave a rest. */
export const OFF_REST_W = 1;

export interface StillTrack {
  /** The measured values as sent, as one text to compare. */
  values: string;
  /** The first reading with exactly these values, and the last one. */
  sinceMs: number;
  seenMs: number;
  still: boolean;
}

/**
 * One reading against the ones before it. Null when it cannot tell: a plug
 * that gives no voltage at 0 W looks the same for hours while it is fine. One
 * that gives no voltage with a load is judged as through the battery
 * (plug-state.ts). Nor for a plug that is off at 0 W, which is what off looks
 * like: called stuck it would be unavailable, and Homey then blocks the button
 * to turn it on again.
 *
 * A switch that moves is no measurement and does not count: a plug can go on
 * switching while its meter hangs.
 */
export function checkStill(
  track: StillTrack | null,
  { measured, on }: Pick<PlugDirectReading, 'measured' | 'on'>,
  nowMs: number
): StillTrack | null {
  const { voltage, power } = measured;
  if (!power && !voltage) return null;
  if (on === false && Math.abs(power ?? 0) < OFF_REST_W) return null;
  const values = JSON.stringify(measured);
  const same =
    track !== null &&
    track.values === values &&
    nowMs >= track.seenMs &&
    // What was found to hang still does, however long the app was away.
    (track.still || nowMs - track.seenMs <= STILL_GAP_MS);
  if (!same) return { values, sinceMs: nowMs, seenMs: nowMs, still: false };
  return {
    ...track,
    seenMs: nowMs,
    still: track.still || nowMs - track.sinceMs >= PLUG_STILL_MS,
  };
}

/**
 * The track the device kept when its plug hung, so a restart does not show
 * the old values as live for another ten minutes. Anything else is none.
 */
export function parseStillTrack(stored: unknown): StillTrack | null {
  if (typeof stored !== 'object' || stored === null) return null;
  const { values, sinceMs, seenMs, still } = stored as Record<string, unknown>;
  return typeof values === 'string' &&
    Number.isFinite(sinceMs) &&
    Number.isFinite(seenMs) &&
    still === true
    ? { values, sinceMs: sinceMs as number, seenMs: seenMs as number, still }
    : null;
}
