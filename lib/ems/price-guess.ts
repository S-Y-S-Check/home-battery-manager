import { localDateStart } from '../db/time';
import { importPrice, type Formula } from '../webapi/homey-energy';
import { holidayOn } from './holidays';
import { localTime } from './planner';
import type { LoggedPrices } from './price-log';

/**
 * 0.6.9: what the prices of a day will probably be, while the real ones are
 * not there yet. Normally tomorrow's come between 13:00 and 14:00. When they
 * stay away, a plan that ends at midnight empties the battery this evening
 * because it does not know that tomorrow is dear; and in the last two hours
 * of the day it had no plan at all.
 *
 * The guess is half the last real day at the same clock time, and half the
 * usual pattern on the level of that day: its mean plus the median, over the
 * days of the same kind in the last 28 days, of the price less the mean of
 * its day. Kinds: working day, Saturday, Sunday (a public holiday is a
 * Sunday). Fewer than 2 days of that kind: every day of the last 14; fewer
 * than 3 days: the last real day alone. All by clock time, so right on the
 * days of 92 and 100 quarters.
 *
 * Only for the day right after the last real one, never a guess on a guess.
 * A day with a hole keeps the prices that are known (`withKnown`): only the
 * hole is guessed, on the level of the hours beside it.
 * It counts in the plan and in "Laad vannacht" and nowhere else: it is not
 * kept, and the price tab, the widgets, the evaluations and the advice for a
 * washing machine know real prices only.
 *
 * Measured with the real planner on all of 2026 (hourly market prices, a
 * 7.2 kWh battery): `werk/069/bouw-069-nacht-price.txt`.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** Tomorrow is guessed from here on; before it, its prices may just come. */
export const GUESS_FROM = '15:00';
/** Days to read: of the pattern, and one for the day of today. */
export const GUESS_DAYS = 29;

const KIND_DAYS = 28;
const ANY_DAYS = 14;
const LEAST_KIND = 2;
const LEAST_ANY = 3;

const DAY_MS = 86_400_000;
const Q = 900_000;
const SLOTS = 96;
/** A day with fewer quarters than this is no day to go by (23 h has 92). */
const LEAST_SLOTS = 88;

/** The real prices of one day (`LoggedPrices`, the rows of `price-log.ts`). */
export type PriceDayReal = Pick<LoggedPrices, 'date' | 'prices' | 'spots'>;

export interface PriceGuess {
  /** The day it is about. */
  date: string;
  startMs: number;
  endMs: number;
  /** Import price per quarter from `startMs`. */
  prices: number[];
  /** The market price of the same quarters; null when that is not kept. */
  spots: number[] | null;
  /** The last real day. */
  last: string;
  /** It is made from this many days back, up to and with `last`. */
  days: number;
  /** Per quarter: true = a real price, in a day with a hole. */
  real?: boolean[];
}

type Kind = 'work' | 'sat' | 'sun';

const noon = (date: string): number => Date.parse(`${date}T12:00:00Z`);
const plusDays = (date: string, n: number): string =>
  new Date(noon(date) + n * DAY_MS).toISOString().slice(0, 10);

function kindOf(date: string, zone: string): Kind {
  const wd = new Date(noon(date)).getUTCDay();
  if (wd === 0 || holidayOn(date, zone) !== null) return 'sun';
  return wd === 6 ? 'sat' : 'work';
}

const isNum = (x: unknown): x is number =>
  typeof x === 'number' && Number.isFinite(x);
const mean = (a: readonly number[]): number =>
  a.reduce((s, x) => s + x, 0) / a.length;
function median(a: number[]): number {
  a.sort((x, y) => x - y);
  const k = a.length >> 1;
  return a.length % 2 === 1 ? a[k]! : (a[k - 1]! + a[k]!) / 2;
}

const knownOf = (r: PriceDayReal): number => r.prices.filter(isNum).length;

/** The start and end (ms) of a local day, or null. */
function dayOf(date: string, zone: string): [number, number] | null {
  const a = localDateStart(date, zone);
  const b = localDateStart(plusDays(date, 1), zone);
  return a === null || b === null ? null : [a * 1000, b * 1000];
}

/**
 * A day by clock time: one price per quarter of 24 hours. An hour that came
 * twice counts with its mean; one that never was gets that of its neighbour.
 * Null when too much of the day is missing.
 */
function byClock(
  date: string,
  list: ReadonlyArray<number | null>,
  zone: string
): number[] | null {
  const span = dayOf(date, zone);
  if (span === null) return null;
  const sum = Array<number>(SLOTS).fill(0);
  const n = Array<number>(SLOTS).fill(0);
  for (let i = 0; i < list.length && span[0] + i * Q < span[1]; i++) {
    const p = list[i];
    if (!isNum(p)) continue;
    const { slot } = localTime(span[0] + i * Q, zone);
    sum[slot]! += p;
    n[slot]!++;
  }
  if (n.filter(x => x > 0).length < LEAST_SLOTS) return null;
  const out = sum.map((s, k) => (n[k]! > 0 ? s / n[k]! : NaN));
  for (let k = 1; k < SLOTS; k++) if (isNaN(out[k]!)) out[k] = out[k - 1]!;
  for (let k = SLOTS - 2; k >= 0; k--) if (isNaN(out[k]!)) out[k] = out[k + 1]!;
  return out;
}

/** The guess by clock time out of days by clock time; `last` is one of them. */
function blend(
  last: readonly number[],
  pattern: ReadonlyArray<readonly number[]>
): number[] {
  if (pattern.length === 0) return [...last];
  const level = mean(last);
  const means = pattern.map(mean);
  return last.map(
    (p, k) => (p + level + median(pattern.map((d, j) => d[k]! - means[j]!))) / 2
  );
}

/**
 * The guess for `date`, or null when the day before it is not known (a new
 * user, or prices that stay away for longer than a day). `formula`: the
 * user's cost formula of now; days kept with their market price are counted
 * with it, so a changed tax or fee is right at once.
 */
export function guessPrices(
  rows: readonly PriceDayReal[],
  date: string,
  zone: string,
  formula: Formula | null = null
): PriceGuess | null {
  const span = dayOf(date, zone);
  if (span === null) return null;
  const last = plusDays(date, -1);
  const from = plusDays(date, -KIND_DAYS);
  // The last row of a date counts, as everywhere (`pricesFor`). 0.7.0: but
  // one with a hole does not go before one that knows more of the day.
  const kept = new Map<string, PriceDayReal>();
  for (const r of rows) {
    if (r.date < from || r.date > last || !Array.isArray(r.prices)) continue;
    const had = kept.get(r.date);
    if (had === undefined || knownOf(r) >= knownOf(had)) kept.set(r.date, r);
  }
  const spotDays = new Map<string, number[]>();
  const days = new Map<string, number[]>();
  for (const [d, r] of kept) {
    const spots = Array.isArray(r.spots) ? byClock(d, r.spots, zone) : null;
    if (spots !== null) spotDays.set(d, spots);
    const day =
      spots !== null && formula !== null
        ? spots.map(s => importPrice(s, formula))
        : byClock(d, r.prices, zone);
    if (day !== null && day.every(isNum)) days.set(d, day);
  }
  const lastDay = days.get(last);
  if (lastDay === undefined) return null;
  const kind = kindOf(date, zone);
  const pick = (of: ReadonlyMap<string, number[]>): string[] => {
    const same = [...of.keys()].filter(d => kindOf(d, zone) === kind);
    if (same.length >= LEAST_KIND) return same;
    const near = plusDays(date, -ANY_DAYS);
    const any = [...of.keys()].filter(d => d >= near);
    return any.length >= LEAST_ANY ? any : [];
  };
  const make = (of: ReadonlyMap<string, number[]>, use: string[]): number[] =>
    blend(
      of.get(last)!,
      use.map(d => of.get(d)!)
    );
  const used = pick(days);
  const clock = make(days, used);
  const spots = spotDays.has(last) ? make(spotDays, pick(spotDays)) : null;
  const n = Math.round((span[1] - span[0]) / Q);
  const slots = Array.from(
    { length: n },
    (_, i) => localTime(span[0] + i * Q, zone).slot
  );
  const first = [last, ...used].reduce((a, b) => (a < b ? a : b));
  return {
    date,
    startMs: span[0],
    endMs: span[1],
    prices: slots.map(s => clock[s]!),
    spots: spots === null ? null : slots.map(s => spots[s]!),
    last,
    days: Math.round((noon(last) - noon(first)) / DAY_MS) + 1,
  };
}

/** Known for every quarter of its day? */
export function isWhole(r: PriceDayReal, zone: string): boolean {
  const span = dayOf(r.date, zone);
  const n = span === null ? NaN : Math.round((span[1] - span[0]) / Q);
  return r.prices.length === n && r.prices.every(isNum);
}

/** So many known quarters beside a hole say how dear that part of the day is. */
const BESIDE = 4;

/**
 * 0.7.0: a hole follows the known hours beside it: the guess (`g`), plus what
 * those differ from it, going over from the one side to the other. Without
 * this an hour of a day that is dear all round was guessed at the price of an
 * ordinary day, and the battery charged in it. On all of 2026 (hourly market
 * prices) a missing hour is then 0.9 ct off on average, instead of 3.9.
 */
function onLevel(
  g: readonly number[],
  prices: number[],
  real: readonly boolean[]
): void {
  const off = (from: number, step: 1 | -1): number | null => {
    const list: number[] = [];
    for (let k = from; real[k] === true && list.length < BESIDE; k += step) {
      list.push(prices[k]! - g[k]!);
    }
    return list.length === 0 ? null : mean(list);
  };
  for (let a = 0; a < prices.length; a++) {
    let b = a;
    while (real[b] === false) b++;
    if (b === a) continue;
    const before = off(a - 1, -1);
    const behind = off(b, 1);
    const from = before ?? behind ?? 0;
    const to = behind ?? before ?? 0;
    for (let k = a; k < b; k++) {
      prices[k] = g[k]! + from + ((to - from) * (k - a + 0.5)) / (b - a);
    }
    a = b;
  }
}

/**
 * The real prices of a day with a hole, in its guess. `rows`: of any day; the
 * last one that knows a quarter counts, at the price of the formula of now.
 */
export function withKnown(
  g: PriceGuess,
  rows: readonly PriceDayReal[],
  formula: Formula | null
): PriceGuess {
  const prices = [...g.prices];
  const spots = g.spots === null ? null : [...g.spots];
  const real = prices.map(() => false);
  for (const r of rows) {
    if (r.date !== g.date) continue;
    prices.forEach((_p, k) => {
      const spot = r.spots?.[k];
      const p =
        isNum(spot) && formula !== null
          ? importPrice(spot, formula)
          : r.prices[k];
      if (!isNum(p)) return;
      prices[k] = p;
      real[k] = true;
      if (spots !== null && isNum(spot)) spots[k] = spot;
    });
  }
  if (!real.includes(true)) return g;
  onLevel(g.prices, prices, real);
  if (spots !== null) onLevel(g.spots!, spots, real);
  return { ...g, prices, spots, real };
}

/**
 * The day to guess now, or null. `known`: how many quarters of real prices
 * there are from the current one. Today, when they do not reach its end;
 * tomorrow, from 15:00 on, when they do not reach that of tomorrow.
 */
export function guessDate(
  nowMs: number,
  zone: string,
  known: number
): string | null {
  const L = localTime(nowMs, zone);
  const next = plusDays(L.date, 1);
  const today = dayOf(L.date, zone);
  const tomorrow = dayOf(next, zone);
  const end = nowMs - (nowMs % Q) + known * Q;
  if (known === 0 || (today !== null && end < today[1])) return L.date;
  return tomorrow !== null && L.hm >= GUESS_FROM && end < tomorrow[1]
    ? next
    : null;
}

/** The part of a guess from quarter `fromMs` on. */
export function guessFrom(
  g: PriceGuess,
  fromMs: number
): { prices: number[]; spots: Array<number | null> } {
  const k = Math.max(0, Math.round((fromMs - g.startMs) / Q));
  const prices = g.prices.slice(k);
  return {
    prices,
    spots: g.spots?.slice(k) ?? prices.map(() => null),
  };
}
