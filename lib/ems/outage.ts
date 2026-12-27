import type { PlanSettings } from './plan-settings';

/**
 * 0.7.2: how long the reserve lasts when the power fails, for the question
 * about the backup outlet and for the card of the reserve.
 *
 * What hangs on that outlet the app does not know. What it does know is what
 * this house always uses, also at night (`baseW` in usage.ts: the fridge, the
 * router, stand-by). As long as no night was measured it is an example, and
 * the page says so.
 *
 * With the loss of the battery and what it uses itself: next to a fridge that
 * is a good part of it. Reckoned, never tried with a real power failure.
 *
 * Pure: no Homey, no clock.
 */

/** The example (W): a fridge, the internet and a few lamps. */
export const OUTAGE_EXAMPLE_W = 100;
/** A house that uses less than this (W) at night was not measured well. */
const OUTAGE_LEAST_W = 20;

export interface Outage {
  /** What it is reckoned with (W). */
  w: number;
  /** Measured in this house; false: the example. */
  own: boolean;
  /** The hours one kWh in the battery lasts with that. */
  hPerKwh: number;
  capKwh: number;
  /** The lower limit (%) when the battery does not tell its own. */
  minPct: number;
}

/** `values`: of `readPlanSettings`. */
export function outageOf(values: PlanSettings, baseW: number | null): Outage {
  const own = baseW !== null && baseW >= OUTAGE_LEAST_W;
  const w = own ? Math.round(baseW) : OUTAGE_EXAMPLE_W;
  const drawn = w / (Number(values.etaDPct) / 100) + Number(values.ownW);
  return {
    w,
    own,
    hPerKwh: Math.round((1000 / drawn) * 100) / 100,
    capKwh: Number(values.capKwh),
    minPct: Number(values.minSocPct),
  };
}
