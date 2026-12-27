import { meterCost, type QuarterData } from './evaluate';

/**
 * 0.5.4: a past day in a few moments, for the card "Gisteren" on
 * tab Plan. Per quarter, from the same numbers as the day evaluation
 * (`collectDay`): what the meter took more (+) or less (−) than it would
 * have without a battery (`costWithoutBattery`), in kWh and in euros. The
 * quarters in which the battery charged from the grid, stored sun or gave
 * to the house make stretches; the stretches that moved the most money are
 * the moments. Together with "the rest of the day" they add up to the day
 * by the meter minus the day without a battery.
 *
 * Pure: no Homey, no clock.
 */

export type MomentKind = 'charge' | 'sun' | 'give';

export interface DayMoment {
  kind: MomentKind;
  /** The first quarter (epoch s) and the end of the last one. */
  from: number;
  to: number;
  /** kWh the meter took more (charge, sun) or less (give), ≥ 0. */
  kwh: number;
  /** The mean price of those quarters, weighted by those kWh (€/kWh). */
  price: number;
  /** € the meter cost more (+) or less (−) than without a battery then. */
  eur: number;
}

/** At most this many moments. */
export const MOMENTS_MAX = 3;
/** Less than this per quarter (kWh, ± 100 W) is quiet: stand-by, noise. */
const MIN_KWH = 0.025;
/** Quiet quarters between two of the same kind that still make one stretch. */
const GAP_Q = 4;
const QUARTER_S = 900;
const H = 0.25;

const r2 = (x: number): number => Math.round(x * 100) / 100 + 0;
const r4 = (x: number): number => Math.round(x * 10000) / 10000;

/** The grid in a quarter without a battery, as `costWithoutBattery` (kWh). */
function gridWithout(q: QuarterData): number {
  return (
    ((Math.max(0, q.houseW) -
      Math.max(0, q.roofW) -
      Math.max(0, q.dcW) * 0.96) *
      H) /
    1000
  );
}

const costOf = (g: number, q: QuarterData): number =>
  g > 0 ? g * q.price : g * q.exportPrice;

interface Quarter {
  t: number;
  kind: MomentKind | null;
  kwh: number;
  price: number;
  eur: number;
}

/** One quarter: what the battery did to the meter, and what that cost. */
export function quarterMoment(q: QuarterData): Quarter {
  const g0 = gridWithout(q);
  const moved = q.gridKwh - g0;
  let kind: MomentKind | null = null;
  if (moved >= MIN_KWH) {
    // From the grid: the meter took more than the house needed, and the
    // battery charged on its AC side (sun on its own panels is no charge
    // from the grid, even when the house then takes more).
    const fromGrid = Math.max(0, q.gridKwh) - Math.max(0, g0);
    const acKwh =
      q.batW === undefined ? fromGrid : (Math.max(0, q.batW) * H) / 1000;
    kind = Math.min(fromGrid, acKwh) >= MIN_KWH ? 'charge' : 'sun';
  } else if (moved <= -MIN_KWH) {
    kind = 'give';
  }
  return {
    t: q.t,
    kind,
    kwh: Math.abs(moved),
    price: q.price,
    eur: meterCost(q) - costOf(g0, q),
  };
}

/**
 * The moments of a day, at most MOMENTS_MAX, in the order of the day: the
 * stretches with the most euros (more or less), each at least € 0,01 and
 * 0,1 kWh. Quiet quarters of up to an hour inside a stretch count with it.
 */
export function dayMoments(qs: readonly QuarterData[]): DayMoment[] {
  const list = [...qs].sort((a, b) => a.t - b.t).map(quarterMoment);
  interface Stretch {
    kind: MomentKind;
    a: number;
    z: number;
    kwh: number;
    pk: number;
    eur: number;
  }
  const out: Stretch[] = [];
  let cur: Stretch | null = null;
  let quiet: Quarter[] = [];
  for (let k = 0; k < list.length; k++) {
    const x = list[k]!;
    if (x.kind === null) {
      if (cur !== null) quiet.push(x);
      continue;
    }
    if (
      cur !== null &&
      cur.kind === x.kind &&
      x.t - list[cur.z]!.t <= (GAP_Q + 1) * QUARTER_S
    ) {
      for (const g of quiet) cur.eur += g.eur;
      cur.z = k;
      cur.kwh += x.kwh;
      cur.pk += x.kwh * x.price;
      cur.eur += x.eur;
    } else {
      cur = {
        kind: x.kind,
        a: k,
        z: k,
        kwh: x.kwh,
        pk: x.kwh * x.price,
        eur: x.eur,
      };
      out.push(cur);
    }
    quiet = [];
  }
  return out
    .filter(s => Math.abs(r2(s.eur)) >= 0.01 && s.kwh >= 0.1)
    .sort((a, b) => Math.abs(b.eur) - Math.abs(a.eur))
    .slice(0, MOMENTS_MAX)
    .sort((a, b) => a.a - b.a)
    .map(s => ({
      kind: s.kind,
      from: list[s.a]!.t,
      to: list[s.z]!.t + QUARTER_S,
      kwh: r2(s.kwh),
      price: r4(s.pk / s.kwh),
      eur: r2(s.eur),
    }));
}
