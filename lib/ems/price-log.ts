import type { ContextRow } from '../db/types';
import {
  importPrice,
  type EnergyDay,
  type Formula,
} from '../webapi/homey-energy';
import type { DapDevice } from '../webapi/pbth-api';

/**
 * Collecting what is needed to judge forecast prices (0.3.3):
 * once a day, in the morning, Power by the Hour's forecast for
 * tomorrow; once tomorrow's real prices are published, those from Homey
 * Energie. Both per quarter, import prices with the user's markup. After a
 * few weeks phase B sets them side by side: how far off, too high or too
 * low, and what the plan would have done with them. Reads only; one extra
 * GET a day.
 */

export const PRICE_SOURCE = 'ems:prices';
export const FORECAST_LOG_KEY = 'forecast';
export const ACTUAL_LOG_KEY = 'actual';
/** The morning snapshot: the plan made before ± 13:00 would have used it. */
export const FORECAST_LOG_FROM = '10:00';

const QUARTER_MS = 900_000;
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

export interface LoggedPrices {
  date: string;
  /** When the snapshot was taken (ms). */
  at: number;
  /** Import price per quarter of the local day, from 00:00; null = none. */
  prices: Array<number | null>;
  /**
   * 0.4.22: the market price per quarter (Homey Energie's
   * `[[price]]`, before the user's formula), for the feed-in formula after
   * net metering. Rows kept before 0.4.22 have none.
   */
  spots?: Array<number | null>;
  /** Quarters on a forecast price (Power by the Hour only). */
  forecast?: number;
  /**
   * 0.7.2: there was no cost formula yet, so these are the market prices as
   * they are. The first one that comes counts for this day too.
   */
  bare?: 1;
}

function perQuarter(
  slotAt: (t: number) => { price: number; forecast: boolean } | null,
  startMs: number,
  endMs: number
): { prices: Array<number | null>; forecast: number } {
  const prices: Array<number | null> = [];
  let forecast = 0;
  for (let t = startMs; t < endMs; t += QUARTER_MS) {
    const s = slotAt(t);
    prices.push(s === null ? null : r4(s.price));
    if (s?.forecast) forecast++;
  }
  return { prices, forecast };
}

/**
 * Power by the Hour's prices for the local day [startMs, endMs), as a row
 * to keep. Null when that day has no forecast price at all (then there is
 * nothing to judge: the real prices were known already).
 */
export function forecastRow(
  dev: DapDevice,
  date: string,
  startMs: number,
  endMs: number,
  nowMs: number
): ContextRow | null {
  const len = dev.intervalMin * 60_000;
  const q = perQuarter(
    t => {
      const s = dev.slots.find(x => x.t <= t && t < x.t + len);
      return s ? { price: s.price, forecast: s.forecast } : null;
    },
    startMs,
    endMs
  );
  if (q.forecast === 0) return null;
  const value: LoggedPrices = {
    date,
    at: nowMs,
    prices: q.prices,
    forecast: q.forecast,
  };
  return {
    ts: Math.floor(nowMs / 1000),
    source: PRICE_SOURCE,
    key: FORECAST_LOG_KEY,
    value: JSON.stringify(value),
  };
}

/** 0.6.9: how many quarters of its day a row knows the price of. */
export function knownIn(row: Pick<ContextRow, 'value'>): number {
  try {
    const v = JSON.parse(row.value ?? '') as LoggedPrices | null;
    return Array.isArray(v?.prices)
      ? v.prices.filter(p => typeof p === 'number').length
      : 0;
  } catch {
    return 0; // a damaged row
  }
}

/** Homey Energie's real prices of one local day, as a row to keep. */
export function actualRow(
  day: EnergyDay,
  formula: Formula | null,
  date: string,
  startMs: number,
  endMs: number,
  nowMs: number
): ContextRow {
  const slotAt = (t: number) =>
    day.slots.find(x => x.t <= t && t < x.t + x.lenMs);
  const q = perQuarter(
    t => {
      const s = slotAt(t);
      return s
        ? { price: importPrice(s.spot, formula), forecast: false }
        : null;
    },
    startMs,
    endMs
  );
  // 0.4.22: the market price of the same quarters.
  const spots = perQuarter(
    t => {
      const s = slotAt(t);
      return s ? { price: s.spot, forecast: false } : null;
    },
    startMs,
    endMs
  ).prices;
  const value: LoggedPrices = {
    date,
    at: nowMs,
    prices: q.prices,
    spots,
    ...(formula === null ? { bare: 1 } : {}),
  };
  return {
    ts: Math.floor(nowMs / 1000),
    source: PRICE_SOURCE,
    key: ACTUAL_LOG_KEY,
    value: JSON.stringify(value),
  };
}
