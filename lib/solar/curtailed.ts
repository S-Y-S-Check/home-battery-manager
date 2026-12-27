import { DAY_S, HOUR_S, localDateStart, QUARTER_S } from '../db/time';
import type { Storage } from '../db/types';
import { keptSpots } from '../ems/usage';

/**
 * 0.4.27: hours in which the panels may have been
 * held back, so the solar forecast does not learn from them:
 *  - panels on the battery (DC): the battery was full (its charge at the
 *    upper limit, less 1 %);
 *  - panels on an own inverter (AC): the market price was zero or lower,
 *    when some inverters are switched off.
 *
 * By state only, never because less was measured than expected: leaving
 * those hours out would push the factor up on every cloudy day. Such an
 * hour is left out of the measured and of the expected side alike, so
 * nothing is lost but a little to learn from when the panels were not held
 * back after all (❓ not seen yet on the owner's Homey; there was no such hour in
 * December).
 */

/** The battery's charge as recorded, and the limit it charges to (%). */
export interface SolarBattery {
  socKey: string;
  maxSocPct: number;
}

/** Quarter starts (epoch s) that do not count, per kind of plane. */
export interface Curtailed {
  dc: Set<number>;
  ac: Set<number>;
}

export function curtailedQuarters(
  storage: Storage,
  battery: SolarBattery | null,
  fromS: number,
  toS: number,
  timeZone: string
): Curtailed {
  const out: Curtailed = { dc: new Set(), ac: new Set() };
  const soc =
    battery === null
      ? undefined
      : storage.listSignals().find(s => s.key === battery.socKey);
  if (battery !== null && soc !== undefined) {
    // A day at a time: five weeks at once raised the app's memory peak.
    for (let t = fromS; t < toS; t += DAY_S) {
      for (const a of storage.readAggregatesFor(
        'quarter',
        [soc.id],
        t,
        Math.min(t + DAY_S, toS)
      )) {
        if (a.n > 0 && a.mean !== null && a.mean >= battery.maxSocPct - 1) {
          out.dc.add(a.ts);
        }
      }
    }
  }
  for (const [date, spots] of keptSpots(storage, fromS, toS)) {
    if (!spots.some(x => x !== null && x <= 0)) continue;
    const start = localDateStart(date, timeZone);
    if (start === null) continue;
    spots.forEach((x, i) => {
      const t = start + i * QUARTER_S;
      if (x !== null && x <= 0 && t >= fromS && t < toS) out.ac.add(t);
    });
  }
  return out;
}

/** The hours (start, epoch s) with at least one such quarter. */
export function hoursOf(quarters: ReadonlySet<number>): Set<number> {
  const out = new Set<number>();
  for (const t of quarters) out.add(t - (t % HOUR_S));
  return out;
}
