import { sumSplitKwh, type DiffSplit } from './evaluate';
import type { MissingDay } from './missing-days';
import { actualNet, completeDay, type DayLike } from './steering';
import { weekAt, type WeekStart } from '../week';

/**
 * 0.4.20 (owner, 13-12: "€ per dag; ook per week/maand/jaar?"): what
 * a kWh cost, per week, month or year instead of per day. Only real
 * totals of the days the app worked out (complete days with the house's
 * use known) — no "× 365": a winter month says nothing about a year.
 * Per kWh = the sum of the net costs ÷ the sum of the house's use; the
 * mean price weighted by the house's use.
 *
 * Pure: no Homey, no clock.
 */

export type CostKind = 'week' | 'month' | 'year';

export interface CostDay extends DayLike {
  houseKwh?: number;
  meanPrice?: number;
  /** 0.4.27: absent on days worked out before EVAL_VERSION 6. */
  split?: DiffSplit | null;
}

export interface CostPeriod {
  kind: CostKind;
  /** "2026-W50" ("2026-S50" from Sunday), "2026-12", "2026". */
  key: string;
  /**
   * 0.6.3: first and last date of the whole period; the page makes the name
   * from them (it was made here, in Dutch, for an English page as well).
   */
  from: string;
  to: string;
  days: number;
  houseKwh: number;
  /** Mean import price, weighted by the house's use (€/kWh). */
  avg: number | null;
  /** Net € over the period, per way; measured null when a day lacks it. */
  none: number;
  self: number;
  app: number;
  actual: number | null;
  measured: number | null;
}

/** The week, month or year that holds a date. */
export function periodOfDay(
  date: string,
  kind: CostKind,
  start: WeekStart
): Pick<CostPeriod, 'key' | 'from' | 'to'> {
  if (kind === 'week') {
    const { key, from, to } = weekAt(date, start);
    return { key, from, to };
  }
  const year = date.slice(0, 4);
  if (kind === 'year') {
    return { key: year, from: `${year}-01-01`, to: `${year}-12-31` };
  }
  const key = date.slice(0, 7);
  const last = new Date(Date.UTC(Number(year), Number(key.slice(5)), 0));
  return { key, from: `${key}-01`, to: last.toISOString().slice(0, 10) };
}

const r2 = (x: number): number => Math.round(x * 100) / 100;

/** A day that counts in a period: complete, with the house's use known. */
export const countedDay = (d: CostDay): boolean =>
  completeDay(d) && typeof d.houseKwh === 'number' && d.houseKwh > 0.1;

/** The periods of one kind, newest first. */
export function costPeriods(
  days: readonly CostDay[],
  kind: CostKind,
  /** 0.6.3: where a week begins. */
  start: WeekStart = 1
): CostPeriod[] {
  const groups = new Map<
    string,
    { at: ReturnType<typeof periodOfDay>; days: CostDay[] }
  >();
  for (const d of days) {
    if (!countedDay(d)) continue;
    const at = periodOfDay(d.date, kind, start);
    const g = groups.get(at.key) ?? { at, days: [] };
    g.days.push(d);
    groups.set(at.key, g);
  }
  const out: CostPeriod[] = [];
  for (const g of groups.values()) {
    const house = g.days.reduce((s, d) => s + d.houseKwh!, 0);
    const priced = g.days.filter(d => typeof d.meanPrice === 'number');
    const priceHouse = priced.reduce((s, d) => s + d.houseKwh!, 0);
    const sum = (f: (d: CostDay) => number): number =>
      r2(g.days.reduce((s, d) => s + f(d), 0));
    const allActual = g.days.every(d => actualNet(d) !== null);
    const allMeasured = g.days.every(d => d.measured !== null);
    out.push({
      kind,
      ...g.at,
      days: g.days.length,
      houseKwh: r2(house),
      avg:
        priceHouse > 0
          ? Math.round(
              (priced.reduce((s, d) => s + d.meanPrice! * d.houseKwh!, 0) /
                priceHouse) *
                10000
            ) / 10000
          : null,
      none: sum(d => d.none.cost),
      self: sum(d => d.self.net),
      app: sum(d => d.app.net),
      actual: allActual ? sum(d => actualNet(d)!) : null,
      measured: allMeasured ? sum(d => d.measured!.net) : null,
    });
  }
  return out.sort((a, b) => (a.key < b.key ? 1 : -1));
}

/**
 * 0.4.27 (owner, 13-12: "kost de accu mij geld of levert hij op?"): the
 * last 7 or 14 days together, for the card on Overzicht. One day says
 * little: a day with a large price difference earns, a flat one costs.
 */
export interface RecentCost {
  /** Calendar days looked back. */
  span: number;
  /** The complete, measured days in them. */
  days: number;
  /** 0.4.28: the first and last calendar day of the span, counted or not. */
  from: string;
  to: string;
  /** 0.4.28: the other days of the span, oldest first, and why. */
  missing: MissingDay[];
  houseKwh: number;
  /** Mean import price, weighted by the house's use (€/kWh). */
  avg: number | null;
  /** Net € over those days. */
  none: number;
  self: number;
  app: number;
  measured: number;
  /** Days the meter was cheaper or dearer than without a battery. */
  cheaper: number;
  dearer: number;
  /** Where the difference comes from; null when a day lacks it. */
  split: DiffSplit | null;
}

/** The date `n` calendar days before `date` (YYYY-MM-DD). */
export function daysBefore(date: string, n: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) - n * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Below this a day counts as neither cheaper nor dearer (€). */
const SAME_EUR = 0.005;

/**
 * 0.4.28: why a day is not in the sums, or null when it is: first the
 * measurements, then the plan (completeDay).
 */
export function whyNot(
  date: string,
  d: CostDay | undefined,
  of: number
): MissingDay | null {
  if (d === undefined) return { date, why: 'none' };
  if (d.quarters < 88) {
    return { date, why: 'quarters', quarters: d.quarters, of };
  }
  if (!completeDay(d)) return { date, why: 'plan' };
  if (d.measured === null) return { date, why: 'charge' };
  if (!((d.houseKwh ?? 0) > 0.1)) return { date, why: 'none' };
  return null;
}

/**
 * The last `span` days up to the newest one worked out, or null.
 * `quartersOf`: how many quarters a date has (the clock changes).
 */
export function recentCost(
  days: readonly CostDay[],
  span: 7 | 14,
  quartersOf: (date: string) => number = () => 96
): RecentCost | null {
  const newest = days.reduce((m, d) => (d.date > m ? d.date : m), '');
  if (newest === '') return null;
  const byDate = new Map(days.map(d => [d.date, d]));
  const used: CostDay[] = [];
  const missing: MissingDay[] = [];
  const from = daysBefore(newest, span - 1);
  for (let k = span - 1; k >= 0; k--) {
    const date = daysBefore(newest, k);
    const d = byDate.get(date);
    const not = whyNot(date, d, quartersOf(date));
    if (not === null) used.push(d!);
    else missing.push(not);
  }
  if (used.length === 0) return null;
  const sum = (f: (d: CostDay) => number): number =>
    r2(used.reduce((s, d) => s + f(d), 0));
  const diff = (d: CostDay): number => d.measured!.net - d.none.cost;
  const priced = used.filter(d => typeof d.meanPrice === 'number');
  const pricedKwh = priced.reduce((s, d) => s + d.houseKwh!, 0);
  const kwh = sumSplitKwh(used.map(d => d.split));
  return {
    span,
    days: used.length,
    from,
    to: newest,
    missing,
    houseKwh: sum(d => d.houseKwh!),
    avg:
      pricedKwh > 0
        ? Math.round(
            (priced.reduce((s, d) => s + d.meanPrice! * d.houseKwh!, 0) /
              pricedKwh) *
              10000
          ) / 10000
        : null,
    none: sum(d => d.none.cost),
    self: sum(d => d.self.net),
    app: sum(d => d.app.net),
    measured: sum(d => d.measured!.net),
    cheaper: used.filter(d => diff(d) < -SAME_EUR).length,
    dearer: used.filter(d => diff(d) > SAME_EUR).length,
    split: used.every(d => d.split)
      ? {
          standby: sum(d => d.split!.standby),
          loss: sum(d => d.split!.loss),
          shift: sum(d => d.split!.shift),
          sun: sum(d => d.split!.sun),
          ...(kwh === null ? {} : { kwh }),
        }
      : null,
  };
}
