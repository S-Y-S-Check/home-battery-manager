import { parsePlanes } from '../solar/planes';

/**
 * 0.6.9: from what power on a quarter is a wrong measurement, for this
 * house. The limits came from the owner's house (roof 2 500 W, house
 * 9 000 W). On a clear day a roof of 3 kWp is above that for hours, and so
 * is a car that charges with 11 kW: more than 6 such quarters and the day
 * does not count, so such a house never got a consumption profile, and
 * without a profile there is no plan.
 *
 * The roof: 1.3 × the peak power of the AC roof planes the user filled in,
 * and at least the old 2 500 W. Not known (no AC plane, or an AC solar meter
 * that no plane belongs to): 25 kW. The house: 25 kW (`learner.ts`), above
 * what a home connection of 3 × 35 A gives.
 */

export const ROOF_MIN_W = 2500;
export const UNKNOWN_ROOF_W = 25_000;
const OVER_PEAK = 1.3;

/**
 * The roof limit (W) from the setting `solarPlanes`. `pvAc` = the keys
 * ("device/capability") of the AC solar meters the house is measured with.
 */
export function roofMaxW(
  planesRaw: unknown,
  pvAc: readonly string[] = []
): number {
  const planes = parsePlanes(planesRaw).planes.filter(p => p.kind === 'ac');
  const kwp = planes.reduce((s, p) => s + p.kwp, 0);
  if (planes.length === 0) return UNKNOWN_ROOF_W;
  // A plane without a meter can be any of them: then all planes count as
  // the whole roof.
  const metered = planes.flatMap(p =>
    p.measured ? [`${p.measured.deviceId}/${p.measured.capability}`] : []
  );
  const whole =
    metered.length < planes.length || pvAc.every(k => metered.includes(k));
  return whole
    ? Math.max(ROOF_MIN_W, Math.round(kwp * 1000 * OVER_PEAK))
    : UNKNOWN_ROOF_W;
}
