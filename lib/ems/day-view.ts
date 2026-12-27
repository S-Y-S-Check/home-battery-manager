import type { Storage } from '../db/types';

/**
 * 0.4.3: what the battery did so far today, per quarter, for
 * the chart of the whole day on tab Overzicht (before "now" measured, after
 * it the plan): the state of charge at the end of the quarter and the mean
 * power (W, + = charging), from the quarter summaries of the battery's own
 * values. Only these two signals are read, never the whole table (memory).
 */

export interface DayQuarter {
  /** Start of the quarter (ms). */
  t: number;
  soc: number | null;
  w: number | null;
}

export function dayMeasured(
  storage: Storage,
  batteryId: string,
  fromS: number,
  toS: number
): DayQuarter[] {
  const kinds = new Map<number, 'soc' | 'w'>();
  for (const s of storage.listSignals()) {
    if (s.key === `${batteryId}/measure_battery`) kinds.set(s.id, 'soc');
    else if (s.key === `${batteryId}/measure_power`) kinds.set(s.id, 'w');
  }
  if (kinds.size === 0) return [];
  const byTs = new Map<number, DayQuarter>();
  for (const a of storage.readAggregatesFor(
    'quarter',
    [...kinds.keys()],
    fromS,
    toS
  )) {
    const kind = kinds.get(a.signalId);
    if (kind === undefined) continue;
    const q = byTs.get(a.ts) ?? { t: a.ts * 1000, soc: null, w: null };
    if (kind === 'soc') {
      const v = a.last ?? a.mean;
      q.soc = v === null ? null : Math.round(v * 10) / 10;
    } else {
      q.w = a.mean === null ? null : Math.round(a.mean);
    }
    byTs.set(a.ts, q);
  }
  return [...byTs.values()].sort((x, y) => x.t - y.t);
}
