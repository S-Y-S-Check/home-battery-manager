/**
 * 0.6.9: was the battery nearly full in this charge? One rule for the guard
 * (`guard.ts`), for the block "Laad vannacht" that goes on (`tonight.ts`) and
 * for the plan while the charge is not known (`live.ts`). Nearly full a
 * battery may take little or nothing: it balances its cells, or it is full.
 *
 * Pure: no Homey, no clock.
 */

/** From this charge (%) on. */
export const NEAR_FULL_SOC = 90;
/**
 * Seen there, the shown % may fall back to this while the app charges it or
 * lets it rest. Lower: the battery corrected itself, and it is not full.
 */
export const NEAR_FULL_LEAST = 80;
/** More than this (W) out of the battery: it is emptying. */
const GIVES_W = 100;

export interface NearFullLook {
  /** The shown charge (%); null, NaN or 0 (an empty tile): not known. */
  soc: number | null;
  /** The app charges it, or lets it rest (0 W). */
  rests: boolean;
  /** Its plug (W, + = charging) and its own panels, when known. */
  socketW?: number | null;
  pvW?: number | null;
}

/** `before`: it was, at the look before this one. */
export function nearFullNow(before: boolean, l: NearFullLook): boolean {
  if (l.soc === null || !(l.soc > 0)) {
    // Nothing went out: a battery that was full still is.
    return before && !((l.socketW ?? 0) + Math.max(0, l.pvW ?? 0) < -GIVES_W);
  }
  return (
    l.soc >= NEAR_FULL_SOC || (before && l.rests && l.soc >= NEAR_FULL_LEAST)
  );
}
