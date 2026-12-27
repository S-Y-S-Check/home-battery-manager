import { nextLocalDayStart, localDateStart } from '../db/time';
import type { ContextRow, Storage } from '../db/types';
import { addDays } from '../roles/battery-periods';
import {
  importPrice,
  type EnergyDay,
  type Formula,
} from '../webapi/homey-energy';
import { ENERGY_TAX_NL } from './energy-tax';
import {
  ACTUAL_LOG_KEY,
  actualRow,
  knownIn,
  PRICE_SOURCE,
  type LoggedPrices,
} from './price-log';
import { keptPrices } from './usage';

/**
 * 0.6.9: the prices the app kept for a day, when the formula in Homey
 * Energie changes after it kept them. They hold the market price per quarter
 * as well, so the price with the new formula can be worked out:
 *
 *  - today and tomorrow: always (Homey shows those days with the new formula
 *    too, and the plan counts with it);
 *  - days before today: only when the change is the energy tax of the new
 *    year and nothing else. That tax holds from 1 January, whenever the user
 *    changes the formula, so the days from 1 January up to today are done
 *    again. Any other change (another supplier, another markup) says nothing
 *    about the days before it;
 *  - 0.7.2: and the days that were kept without any formula (`bare`): somebody
 *    new fills it in after a day or two, and it held for those days as well.
 *
 * And the mean price of a day, that the charge of the battery is counted at
 * (`DayWorth` of evaluate.ts), with which kept days that is no longer right.
 */

/** The VAT on it. */
const VAT = 1.21;
/** The user may round a number of the formula (€/kWh). */
const TAX_ROUND = 0.0003;
/** Prices are kept with four decimals. */
const SAME = 0.00006;
/** Share of the quarters of a day that must have a price for its mean. */
const MEAN_SHARE = 0.9;

const num = (x: unknown): x is number =>
  typeof x === 'number' && Number.isFinite(x);

/** The new price − the kept one per quarter with both; null without any. */
function differences(v: LoggedPrices, formula: Formula | null): number[] {
  const out: number[] = [];
  v.prices.forEach((p, k) => {
    const spot = v.spots?.[k];
    if (num(p) && num(spot)) out.push(importPrice(spot, formula) - p);
  });
  return out;
}

/** Whether the change is the energy tax of `year` against the year before. */
export function isTaxChange(diff: readonly number[], year: number): boolean {
  const now = ENERGY_TAX_NL[year];
  const before = ENERGY_TAX_NL[year - 1];
  if (diff.length === 0 || now === undefined || before === undefined) {
    return false;
  }
  // The formula of the calculator has the VAT over it.
  const want = (now - before) * VAT;
  return diff.every(d => Math.abs(d - want) <= TAX_ROUND);
}

/**
 * The kept rows that hold a price of an older formula, worked out again, one
 * per date (the newest row of a date counts). Each stands one second after
 * the row it replaces, so everything that reads the newest row of a date
 * finds it in the same place.
 */
export function reworkedPrices(
  rows: readonly ContextRow[],
  formula: Formula | null,
  today: string
): Array<{ date: string; row: ContextRow }> {
  const newest = new Map<string, { ts: number; v: LoggedPrices }>();
  for (const r of rows) {
    try {
      const v = JSON.parse(r.value ?? '') as LoggedPrices;
      if (typeof v?.date !== 'string' || !Array.isArray(v.prices)) continue;
      const known = newest.get(v.date);
      if (known === undefined || r.ts >= known.ts) {
        newest.set(v.date, { ts: r.ts, v });
      }
    } catch {
      // a damaged row stays as it is
    }
  }
  const jan1 = `${today.slice(0, 4)}-01-01`;
  const out: Array<{ date: string; row: ContextRow }> = [];
  for (const [date, { ts, v }] of newest) {
    if (date < jan1 || !Array.isArray(v.spots)) continue;
    const diff = differences(v, formula);
    if (!diff.some(d => Math.abs(d) > SAME)) continue;
    // The tax of next year, filled in early, does not hold for this day yet.
    const year = Number(date.slice(0, 4));
    if (isTaxChange(diff, year + 1)) continue;
    const first = v.bare === 1 && formula !== null;
    if (date < today && !first && !isTaxChange(diff, year)) continue;
    const prices = v.prices.map((p, k) => {
      const spot = v.spots![k];
      return num(spot) ? Math.round(importPrice(spot, formula) * 1e4) / 1e4 : p;
    });
    const { bare: _was, ...rest } = v;
    const value: LoggedPrices = {
      ...rest,
      prices,
      ...(formula === null ? { bare: 1 } : {}),
    };
    out.push({
      date,
      row: {
        ts: ts + 1,
        source: PRICE_SOURCE,
        key: ACTUAL_LOG_KEY,
        value: JSON.stringify(value),
      },
    });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/**
 * After a plan run that read Homey Energie: keeps today's prices when the
 * app missed them yesterday (it was off when they came), and works kept
 * prices out again after a change of the formula. The dates before today
 * that changed, oldest first.
 */
export function refreshPrices(
  storage: Storage,
  energy: { days: readonly EnergyDay[]; formula: Formula | null },
  today: string,
  nowMs: number,
  timeZone: string
): string[] {
  const fromS = localDateStart(`${today.slice(0, 4)}-01-01`, timeZone);
  const startS = localDateStart(today, timeZone);
  if (fromS === null || startS === null) return [];
  const endS = nextLocalDayStart(startS, timeZone);
  // The formula seldom changes: first only the rows of today and tomorrow.
  const read = (from: number): ContextRow[] =>
    storage.readContextFor(
      [PRICE_SOURCE],
      from - 3 * 86400,
      endS + 86400,
      ACTUAL_LOG_KEY
    );
  const recent = read(startS);
  const rows: ContextRow[] = [];
  const kept = recent.findLast(r => {
    try {
      return (JSON.parse(r.value ?? '') as LoggedPrices)?.date === today;
    } catch {
      return false;
    }
  });
  const day = energy.days.find(d => {
    const t = d.slots[0]?.t;
    return t !== undefined && t >= startS * 1000 && t < endS * 1000;
  });
  if (day !== undefined) {
    const row = actualRow(
      day,
      energy.formula,
      today,
      startS * 1000,
      endS * 1000,
      nowMs
    );
    // Not a day with a hole: costs and the guess of prices read whole days.
    // One that was kept with a hole gives way to it.
    const { prices } = JSON.parse(row.value ?? '{}') as LoggedPrices;
    if (
      !prices.includes(null) &&
      (kept === undefined || knownIn(kept) < prices.length)
    ) {
      rows.push(row);
    }
  }
  // On 31 December tomorrow is another year; before today only this one.
  const near = reworkedPrices(recent, energy.formula, today);
  const all =
    near.length === 0
      ? near
      : reworkedPrices(read(fromS), energy.formula, today);
  storage.writeContext([...rows, ...all.map(x => x.row)]);
  return all.map(x => x.date).filter(d => d < today);
}

/** The mean of a day's prices (€/kWh); null when too few are known. */
export function meanDayPrice(
  prices: ReadonlyArray<number | null>
): number | null {
  const known = prices.filter(num);
  if (known.length === 0 || known.length < MEAN_SHARE * prices.length) {
    return null;
  }
  return known.reduce((s, p) => s + p, 0) / known.length;
}

/** The mean price per date of the kept days from `firstS` to `lastS`. */
export function keptMeans(
  storage: Storage,
  firstS: number,
  lastS: number
): Map<string, number> {
  const out = new Map<string, number>();
  for (const [date, list] of keptPrices(storage, firstS, lastS)) {
    const mean = meanDayPrice(list);
    if (mean !== null) out.set(date, mean);
  }
  return out;
}

/**
 * Whether a day that was worked out counted its charge at another price than
 * the app knows now: the next day's prices were not known yet, or a kept
 * price was worked out again. Such a day is done again.
 */
export function chargePriceStale(
  d: { date: string; dayP?: number; nextP?: number | null },
  means: ReadonlyMap<string, number>
): boolean {
  const off = (kept: number | null | undefined, at: number | undefined) =>
    at !== undefined && (!num(kept) || Math.abs(kept - at) > 2e-6);
  return (
    off(d.dayP, means.get(d.date)) ||
    off(d.nextP, means.get(addDays(d.date, 1)))
  );
}
