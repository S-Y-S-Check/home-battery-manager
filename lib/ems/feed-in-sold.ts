import type { Storage } from '../db/types';
import {
  localDate,
  localDateStart,
  localDayStart,
  nextLocalDayStart,
} from '../db/time';

/**
 * 0.4.27: how much was fed back to the grid this
 * calendar year, for a supplier whose extras stop above a yearly number of
 * kWh (Zonneplan 7 500, `feed-in.ts`). From the day totals of the grid
 * meter's "returned" counter: one signal, at most a year and a month of
 * rows, asked at most once a day by the shadow service.
 *
 * The app knows only what it recorded itself: started halfway through a
 * year, the count starts there (`fromS`).
 */

export interface SoldDay {
  /** Local midnight that starts the day (epoch s). */
  startS: number;
  kwh: number;
}

/**
 * The days from 1 January (also last year's, as long as a past day of the
 * last month can still be worked out) up to now, or null without the
 * counter in the database.
 */
export function readSoldDays(
  storage: Storage,
  counterKey: string | null,
  nowS: number,
  zone: string
): SoldDay[] | null {
  if (counterKey === null) return null;
  const signal = storage.listSignals().find(s => s.key === counterKey);
  if (signal === undefined) return null;
  const year = localDate(nowS - 31 * 86400, zone).slice(0, 4);
  const fromS = localDateStart(`${year}-01-01`, zone);
  if (fromS === null) return null;
  return storage
    .readAggregatesFor('day', [signal.id], fromS, nowS)
    .filter(a => a.delta !== null && Number.isFinite(a.delta))
    .map(a => ({ startS: a.ts, kwh: Math.max(0, a.delta!) }));
}

/**
 * kWh fed back in the calendar year of tMs, before the day of tMs. The
 * last day asked is remembered: the callers walk through quarters.
 */
export function soldLookup(
  days: readonly SoldDay[],
  zone: string
): (tMs: number) => number {
  let memo: { fromMs: number; toMs: number; kwh: number } | null = null;
  return tMs => {
    if (memo !== null && tMs >= memo.fromMs && tMs < memo.toMs) return memo.kwh;
    const dayS = localDayStart(Math.floor(tMs / 1000), zone);
    const year = localDate(dayS, zone).slice(0, 4);
    const yearS = localDateStart(`${year}-01-01`, zone) ?? dayS;
    const kwh = days.reduce(
      (s, d) => (d.startS >= yearS && d.startS < dayS ? s + d.kwh : s),
      0
    );
    memo = {
      fromMs: dayS * 1000,
      toMs: nextLocalDayStart(dayS, zone) * 1000,
      kwh,
    };
    return kwh;
  };
}
