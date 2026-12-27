import type { Aggregate, Storage } from '../db/types';

/**
 * 0.4.4: a solar power reading can hang.
 * The Zonneplan cloud left PV Installatie at 39 W for whole nights (05–07-11,
 * 10/11-12) and once at 283 W for six hours (21-10), while its energy meter
 * stood still; another night it went to 0 as it should. So the check runs
 * per quarter and per source, never once for a device:
 *  - dark: the sun is below the horizon at the panels (`lib/solar/sun.ts`):
 *    no solar power can be real then;
 *  - hanging: the power reading did not change for an hour (every quarter
 *    the same single value) while the source's energy meter (same device,
 *    `meter_power`) did not rise, although that power would have made it
 *    rise by at least 0.03 kWh (three steps of a 0.01 kWh meter; three
 *    steps of a coarser one). Real solar power always moves a little, and
 *    a real 39 W makes the meter rise; so neither a calm hour nor a meter
 *    that only counts now and then is taken for a hang.
 * A hanging or dark reading counts as 0 W. Without a recorded meter only
 * the first check applies.
 */

export const HANG_WINDOW_Q = 4; // quarters: one hour
export const HANG_MIN_KWH = 0.03;
const Q_S = 900;

/** The energy meter of a power source: same device, `meter_power`. */
export function meterKeyOf(powerKey: string): string {
  const i = powerKey.lastIndexOf('/');
  return `${i < 0 ? powerKey : powerKey.slice(0, i)}/meter_power`;
}

/**
 * The meter's resolution (kWh), from the decimals of its readings: 8000.03
 * → 0.01, 1961.545 → 0.001, 8001.1 alongside them → still 0.01 (the most
 * decimals seen); 0.01 when nothing is known. Not from its rises: a steady
 * sun makes every quarter rise by more than one step.
 */
export function resolutionOf(meter: readonly Aggregate[]): number {
  let most = -1;
  for (const m of meter) {
    for (const v of [m.first, m.last]) {
      if (v === null || !Number.isFinite(v)) continue;
      let d = 0;
      while (d < 3 && Math.abs(v * 10 ** d - Math.round(v * 10 ** d)) > 1e-5) {
        d += 1;
      }
      most = Math.max(most, d);
    }
  }
  // A stuck reading may be whole (8000.00): never coarser than 0.1 kWh.
  return most < 0 ? 0.01 : Math.min(0.1, 10 ** -most);
}

/**
 * Quarters (start, epoch s) in which the power reading hangs, from the
 * quarter summaries of one source's power and its energy meter.
 */
export function hangingQuarters(
  power: readonly Aggregate[],
  meter: readonly Aggregate[]
): Set<number> {
  const out = new Set<number>();
  const rise = new Map<number, number>();
  for (const m of meter) {
    if (m.n > 0 && m.rise !== null) rise.set(m.ts, m.rise);
  }
  if (rise.size === 0) return out;
  const need = Math.max(HANG_MIN_KWH, 3 * resolutionOf(meter));
  const flat = new Map<number, number>(); // quarters with one single value
  for (const a of power) {
    if (a.n > 0 && a.min !== null && a.max !== null && a.min === a.max) {
      flat.set(a.ts, a.min);
    }
  }
  for (const [ts, w] of flat) {
    if (w <= 0) continue;
    let risen = 0;
    let known = 0;
    let claimed = 0;
    let same = true;
    for (let k = 0; k < HANG_WINDOW_Q; k++) {
      const t = ts - k * Q_S;
      if (flat.get(t) !== w) {
        same = false;
        break;
      }
      claimed += (w * Q_S) / 3600 / 1000;
      const r = rise.get(t);
      if (r !== undefined) {
        known += 1;
        risen += Math.max(0, r);
      }
    }
    if (same && known >= 2 && risen <= 1e-9 && claimed >= need - 1e-12) {
      out.add(ts);
    }
  }
  return out;
}

/**
 * Per source, a test whether its power reading in the quarter starting at
 * t counts as 0: dark, or hanging (when its meter was recorded).
 */
export function pvGuard(
  hanging: ReadonlyArray<ReadonlySet<number>>,
  dark?: (startS: number, endS: number) => boolean
): (source: number, t: number) => boolean {
  return (source, t) =>
    (dark?.(t, t + Q_S) ?? false) || (hanging[source]?.has(t) ?? false);
}

/**
 * Solar energy (kWh) of some power sources over [fromS, toS), from their
 * quarter means; a quarter in the dark or one whose reading hangs counts
 * as 0. Null when none of the sources was recorded. For the forecast table
 * on tab Zon en weer (0.4.4) and the plan summary (0.4.6).
 */
export function measuredSolarKwh(
  storage: Storage,
  keys: readonly string[],
  fromS: number,
  toS: number,
  dark?: (startS: number, endS: number) => boolean
): number | null {
  let kwh = 0;
  const any = guardedQuarters(storage, keys, fromS, toS, dark, (_ts, w) => {
    kwh += (w * 0.25) / 1000;
  });
  return any ? Math.round(kwh * 100) / 100 : null;
}

/**
 * 0.5.0: the same readings per quarter (start in ms, all sources
 * together, whole W), for the chart Plan per kwartier. A quarter in the dark
 * or one whose reading hangs is left out. Null when none of the sources was
 * recorded.
 */
export function measuredSolarQuarters(
  storage: Storage,
  keys: readonly string[],
  fromS: number,
  toS: number,
  dark?: (startS: number, endS: number) => boolean
): Array<{ t: number; w: number }> | null {
  const sum = new Map<number, number>();
  const any = guardedQuarters(storage, keys, fromS, toS, dark, (ts, w) => {
    sum.set(ts, (sum.get(ts) ?? 0) + w);
  });
  if (!any) return null;
  return [...sum.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([ts, w]) => ({ t: ts * 1000, w: Math.round(w) }));
}

/**
 * Hands each quarter mean (W, at least 0) of the sources over [fromS, toS)
 * to `visit`, source by source, leaving out the dark and the hanging ones.
 * False when none of the sources was recorded.
 */
function guardedQuarters(
  storage: Storage,
  keys: readonly string[],
  fromS: number,
  toS: number,
  dark: ((startS: number, endS: number) => boolean) | undefined,
  visit: (ts: number, w: number) => void
): boolean {
  const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const pairs = keys
    .map(k => ({ id: byKey.get(k), meter: byKey.get(meterKeyOf(k)) }))
    .filter(
      (p): p is { id: number; meter: number | undefined } => p.id !== undefined
    );
  if (pairs.length === 0) return false;
  const meterIds = pairs
    .map(p => p.meter)
    .filter((x): x is number => x !== undefined);
  const rows = storage.readAggregatesFor(
    'quarter',
    [...pairs.map(p => p.id), ...meterIds],
    fromS - 3600,
    toS
  );
  const of = (id: number | undefined): Aggregate[] =>
    id === undefined ? [] : rows.filter(a => a.signalId === id);
  const zero = pvGuard(
    pairs.map(p => hangingQuarters(of(p.id), of(p.meter))),
    dark
  );
  pairs.forEach((p, i) => {
    for (const a of of(p.id)) {
      if (a.ts < fromS || a.n <= 0 || a.mean === null) continue;
      if (zero(i, a.ts)) continue;
      visit(a.ts, Math.max(0, a.mean));
    }
  });
  return true;
}
