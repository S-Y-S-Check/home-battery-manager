/**
 * Where the sun is (0.4.4): its height above the horizon at a place
 * and moment, with the approximate algorithm of the U.S. Naval Observatory
 * ("Approximate Solar Coordinates"; good to about a minute of arc over
 * two centuries around 2000) and Greenwich mean sidereal time. No
 * refraction: near the horizon the sun is seen ± 0.5° higher than this.
 *
 * Used to tell when solar power cannot be real: a reading that hangs at
 * night (the Zonneplan cloud at 39 W) counts as 0.
 */

const RAD = Math.PI / 180;

/**
 * 0.4.27: where the sun stands at time tS (epoch s), in degrees: its
 * compass bearing (az: 0 = north, 90 = east, 180 = south) and its height
 * above the horizon (el). The bearing is for the correction per sun
 * position (`position.ts`).
 */
export function sunPosition(
  lat: number,
  lon: number,
  tS: number
): { az: number; el: number } {
  const d = tS / 86400 + 2440587.5 - 2451545.0; // days since J2000.0
  const g = (357.529 + 0.98560028 * d) * RAD; // mean anomaly
  const q = 280.459 + 0.98564736 * d; // mean longitude (deg)
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * RAD;
  const e = (23.439 - 0.00000036 * d) * RAD; // obliquity of the ecliptic
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const gmstH = 18.697374558 + 24.06570982441908 * d;
  const lst = (gmstH * 15 + lon) * RAD; // local sidereal time
  const h = lst - ra; // hour angle
  const phi = lat * RAD;
  const s =
    Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(h);
  const el = Math.asin(Math.max(-1, Math.min(1, s))) / RAD;
  const az =
    Math.atan2(
      -Math.sin(h),
      Math.tan(dec) * Math.cos(phi) - Math.sin(phi) * Math.cos(h)
    ) / RAD;
  return { az: (az + 360) % 360, el };
}

/** Height of the sun above the horizon (degrees) at time tS (epoch s). */
export function sunElevation(lat: number, lon: number, tS: number): number {
  return sunPosition(lat, lon, tS).el;
}

/** Below this height (degrees) panels give nothing; refraction included. */
export const DARK_BELOW_DEG = -1;

/**
 * True when the sun stays below the horizon during [startS, endS): checked
 * at the start, the middle and the end (a quarter or an hour; the sun
 * rises less than 15° in an hour here, so it cannot slip past unseen).
 */
export function darkBetween(
  lat: number,
  lon: number,
  startS: number,
  endS: number
): boolean {
  const end = Math.max(startS, endS);
  return [startS, (startS + end) / 2, end].every(
    t => sunElevation(lat, lon, t) < DARK_BELOW_DEG
  );
}
