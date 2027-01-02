import {
  importPrice,
  type EnergyDay,
  type Formula,
} from '../webapi/homey-energy';
import { localTime } from './planner';

/**
 * The prices of today and tomorrow in a few numbers, for the Prices tab
 * (0.3.2): average, cheapest and dearest quarter with the time,
 * and the rank of the current quarter ("55 of 96", as Power by the Hour
 * shows it). All import prices: Homey Energie's market price with the
 * user's formula.
 */

export interface PriceDay {
  date: string;
  n: number;
  avg: number;
  min: number;
  minAt: string;
  max: number;
  maxAt: string;
  /**
   * 0.4.3: the price of every slot of the day from `start`
   * (ms), for the chart of the whole day on tab Overzicht.
   */
  start: number;
  q: number[];
  /**
   * 0.6.9: only of a day with a hole: which slot of the day each of `q` is,
   * from `start`. Without it they follow each other.
   */
  at?: number[];
}

export interface PriceSummary {
  intervalMin: number;
  /** 0.6.9: 1: Homey gives today per hour; `intervalMin` says how it is here. */
  hourly?: 1;
  formula: string | null;
  /**
   * 0.7.7: what that formula does, however it is written: (market price +
   * `fix`) × `times`. Null when it is not of that kind. The page compared the
   * text, and told an owner with "([[price]]+ 0.1045) * 1.21" to change what
   * was right (01-01-2027).
   */
  line: { fix: number; times: number } | null;
  /** Homey Energie's feed-in formula as text, when it has one. */
  exportFormula: string | null;
  /** The current quarter: its price and rank (1 = cheapest of the day). */
  now: { price: number; rank: number; of: number } | null;
  days: PriceDay[];
}

const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;
const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;

/**
 * 0.6.9: Homey gave one day per hour and the app kept the other per quarter
 * (`price-kept.ts`): all per quarter, for there is one interval for all days.
 */
function sameInterval(days: readonly EnergyDay[]): readonly EnergyDay[] {
  const min = Math.min(...days.map(d => d.intervalMin));
  if (days.every(d => d.intervalMin === min)) return days;
  const len = min * 60_000;
  return days.map(d => ({
    ...d,
    intervalMin: min,
    slots: d.slots.flatMap(s =>
      Array.from(
        { length: Math.max(1, Math.round(s.lenMs / len)) },
        (_, i) => ({
          t: s.t + i * len,
          lenMs: Math.min(s.lenMs, len),
          spot: s.spot,
        })
      )
    ),
  }));
}

/** The slot of the day of the price that holds at `ms`; -1: none known. */
export function priceIndex(
  d: Pick<PriceDay, 'start' | 'q' | 'at'>,
  ms: number,
  lenMs: number
): number {
  const slot = Math.floor((ms - d.start) / lenMs);
  if (d.at !== undefined) return d.at.indexOf(slot);
  return slot >= 0 && slot < d.q.length ? slot : -1;
}

/**
 * 0.7.0: the prices of a day slot by slot from `start`, null where none is
 * known: for what looks at hours in a row.
 */
export function slotPrices(
  d: Pick<PriceDay, 'q' | 'at'>
): Array<number | null> {
  if (!Array.isArray(d.at) || !Array.isArray(d.q)) return d.q;
  const out = Array<number | null>((d.at.at(-1) ?? -1) + 1).fill(null);
  d.at.forEach((k, i) => (out[k] = d.q[i] ?? null));
  return out;
}

/** A formula as (market price + `fix`) × `times`; null when it is no such line. */
export function formulaLine(
  formula: Formula | null
): { fix: number; times: number } | null {
  if (formula === null) return null;
  const at = (spot: number): number => importPrice(spot, formula);
  const times = at(1) - at(0);
  const fix = at(0) / times;
  // Straight, below zero and above it: no allowance that stops somewhere.
  const straight = [-0.5, 0.1, 0.37, 2].every(
    x => Math.abs(at(x) - (x + fix) * times) < 1e-9
  );
  return straight && Number.isFinite(fix) && times > 0
    ? { fix: r6(fix), times: r6(times) }
    : null;
}

export function priceSummary(
  given: readonly EnergyDay[],
  formula: Formula | null,
  nowMs: number,
  timeZone: string,
  exportFormula: string | null = null
): PriceSummary {
  const days = sameInterval(given);
  let now: PriceSummary['now'] = null;
  const out: PriceDay[] = [];
  for (const day of days) {
    if (day.slots.length === 0) continue;
    const prices = day.slots.map(s => importPrice(s.spot, formula));
    let lo = 0;
    let hi = 0;
    prices.forEach((p, i) => {
      if (p < prices[lo]!) lo = i;
      if (p > prices[hi]!) hi = i;
    });
    out.push({
      date: localTime(day.slots[0]!.t, timeZone).date,
      n: prices.length,
      avg: r4(prices.reduce((s, p) => s + p, 0) / prices.length),
      min: r4(prices[lo]!),
      minAt: localTime(day.slots[lo]!.t, timeZone).hm,
      max: r4(prices[hi]!),
      maxAt: localTime(day.slots[hi]!.t, timeZone).hm,
      start: day.slots[0]!.t,
      q: prices.map(r4),
      ...holes(day),
    });
    const k = day.slots.findIndex(s => s.t <= nowMs && nowMs < s.t + s.lenMs);
    if (k >= 0) {
      const p = prices[k]!;
      now = {
        price: r4(p),
        rank: 1 + prices.filter(x => x < p).length,
        of: prices.length,
      };
    }
  }
  return {
    intervalMin: days[0]?.intervalMin ?? 0,
    ...(days !== given && given[0]?.intervalMin === 60
      ? { hourly: 1 as const }
      : {}),
    formula: formula?.text ?? null,
    line: formulaLine(formula),
    exportFormula,
    now,
    days: out,
  };
}

/** `at` of a day with a hole between its first and last price. */
function holes(day: EnergyDay): Pick<PriceDay, 'at'> {
  const len = day.intervalMin * 60_000;
  const at = day.slots.map(s => Math.round((s.t - day.slots[0]!.t) / len));
  return at.every((k, i) => k === i) ? {} : { at };
}

/**
 * 0.6.9: the summary as it is at this moment: the quarter that runs now with
 * its rank, and only the days that are not over. It used to stand still from
 * one plan run to the next: after midnight with yesterday as "tomorrow", and
 * for good while the app is off. Null without a day that is left; what it
 * got is not changed. 0.7.0: with the time zone of the Homey a day is over at
 * its midnight; without it when its last price is, and then today was gone in
 * a last hour that Homey gave no price for.
 */
export function pricesAt(
  p: PriceSummary | null | undefined,
  nowMs: number,
  timeZone?: string
): PriceSummary | null {
  if (!p || !Array.isArray(p.days)) return null;
  const len = (p.intervalMin || 15) * 60_000;
  const today = timeZone === undefined ? null : localTime(nowMs, timeZone).date;
  const days = p.days.filter(
    d =>
      Array.isArray(d?.q) &&
      (today === null || typeof d.date !== 'string'
        ? nowMs < d.start + ((d.at?.at(-1) ?? d.q.length - 1) + 1) * len
        : d.date >= today)
  );
  if (days.length === 0) return null;
  let now: PriceSummary['now'] = null;
  for (const d of days) {
    const price = d.q[priceIndex(d, nowMs, len)];
    if (price === undefined) continue;
    now = {
      price,
      rank: 1 + d.q.filter(x => x < price).length,
      of: d.q.length,
    };
  }
  return { ...p, now, days };
}

/** The text of a formula answer (`{"mathExpression":"{{…}}"}`), or null. */
export function formulaText(payload: unknown): string | null {
  const expr =
    typeof payload === 'object' && payload !== null
      ? (payload as Record<string, unknown>).mathExpression
      : null;
  if (typeof expr !== 'string' || expr.trim() === '') return null;
  return expr.trim().replace(/^\{\{/, '').replace(/\}\}$/, '').trim();
}
