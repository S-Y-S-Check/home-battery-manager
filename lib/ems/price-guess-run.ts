import { localDateStart } from '../db/time';
import type { Storage } from '../db/types';
import { addDays } from '../roles/battery-periods';
import {
  energyQuarterPrices,
  type EnergyDay,
  type Formula,
} from '../webapi/homey-energy';
import {
  localTime,
  type PlanBlock,
  type PlanResult,
  type PlanRow,
} from './planner';
import {
  GUESS_DAYS,
  guessDate,
  guessFrom,
  guessPrices,
  isWhole,
  withKnown,
  type PriceDayReal,
  type PriceGuess,
} from './price-guess';
import { keptRows } from './price-kept';
import { actualRow } from './price-log';
import type { PlanNotes } from './reasons';
import type { BlockAction } from './schedule';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.9: the guessed prices (`price-guess.ts`) in a plan run of `shadow.ts`:
 * reads the kept days, and marks in the plan what leans on a guess, so that
 * nobody takes it for a real price.
 */

const DAY_S = 86_400;

/** What Homey Energie gave in this run. */
export interface EnergyRead {
  days: readonly EnergyDay[];
  formula: Formula | null;
}

/** For the page and "Laad vannacht": the guess in use, its whole day. */
export interface GuessView {
  date: string;
  /** The start of that day (ms); a price per quarter from there. */
  start: number;
  q: number[];
  /** From this many days back, up to and with the last real one (`last`). */
  days: number;
  last: string;
  /** From here on the plan counts with it (ms). */
  from: number;
  /** 1: some prices of that day are known; only the others are guessed. */
  part?: 1;
}

/** The real prices kept per day, of the days a guess for `date` looks at. */
function keptDays(storage: Storage, date: string): PriceDayReal[] {
  const end = Date.parse(`${date}T12:00:00Z`) / 1000;
  // A row is written the day before its date, or on the day itself.
  return keptRows(storage, end - (GUESS_DAYS + 2) * DAY_S, end + DAY_S);
}

/** The days Homey Energie gave now, as rows of `price-log.ts`. */
function readDays(
  e: EnergyRead | null,
  zone: string,
  nowMs: number
): PriceDayReal[] {
  return (e?.days ?? []).flatMap(day => {
    const t = day.slots[0]?.t;
    if (t === undefined) return [];
    const { date } = localTime(t, zone);
    const a = localDateStart(date, zone);
    const b = localDateStart(addDays(date, 1), zone);
    if (a === null || b === null) return [];
    const row = actualRow(day, e!.formula, date, a * 1000, b * 1000, nowMs);
    return [JSON.parse(row.value!) as PriceDayReal];
  });
}

/** The prices a plan counts with, per quarter from now (`GuessRun.fill`). */
export interface PlanPrices {
  prices: number[];
  /** The market price of a guessed quarter, at its own place. */
  spots: Array<number | null>;
  /** The guesses in it, in order, and from where each one counts (ms). */
  guesses: Array<{ guess: PriceGuess; fromMs: number }>;
}

export class GuessRun {
  /**
   * The last one made, until the real prices of its day were seen. 0.7.0: and
   * beside it one with real prices in it (a day with a hole): with Homey
   * silent those may be known nowhere else. `old`: Homey gave that day since.
   */
  private kept: Array<{ key: string; guess: PriceGuess; old?: true }> = [];
  /** The cost formula as last read. */
  private formula: Formula | null = null;

  /**
   * The real prices from now on, and behind them a guess where one is needed
   * and possible. 0.7.0: first for what today misses, then for tomorrow, by
   * the same rules as always: an hour that Homey leaves out of today takes
   * nothing away from what is known, or guessed, of tomorrow. `e`: what Homey
   * gave in this run; `plan`: that and the days the app kept.
   */
  fill(
    storage: Storage,
    nowMs: number,
    zone: string,
    real: readonly number[],
    e: EnergyRead | null,
    plan: EnergyRead | null
  ): PlanPrices {
    const out: PlanPrices = { prices: [...real], spots: [], guesses: [] };
    this.look(e, zone);
    for (let k = 0; k < 2; k++) {
      const known = out.prices.length;
      const guess = this.forPlan(storage, nowMs, zone, known, e);
      if (guess === null) break;
      const more = withGuess(out.prices, guess, nowMs, plan);
      more.spots.forEach((s, i) => (out.spots[known + i] = s));
      out.prices = more.prices;
      out.guesses.push({ guess, fromMs: more.fromMs });
    }
    return out;
  }

  /**
   * The guess a plan run needs now, or null: none needed, or none possible.
   * `known`: the quarters of real prices from now on.
   */
  private forPlan(
    storage: Storage,
    nowMs: number,
    zone: string,
    known: number,
    e: EnergyRead | null
  ): PriceGuess | null {
    const date = guessDate(nowMs, zone, known);
    try {
      return date === null ? null : this.of(storage, date, zone, e, nowMs);
    } catch {
      return null; // the plan on the real prices goes on
    }
  }

  /** The guess for tomorrow at any hour, for "Laad vannacht". */
  forTonight(
    storage: Storage,
    nowMs: number,
    zone: string,
    e: EnergyRead | null
  ): PriceGuess | null {
    const today = localTime(nowMs, zone).date;
    return this.of(storage, addDays(today, 1), zone, e, nowMs);
  }

  /** What this read says: the formula, and days that need no guess now. */
  private look(e: EnergyRead | null, zone: string): void {
    if (e === null) return;
    this.formula = e.formula;
    for (const d of e.days) {
      const t = d.slots[0]?.t;
      if (t === undefined) continue;
      const { date } = localTime(t, zone);
      for (const k of this.kept) if (k.guess.date === date) k.old = true;
    }
  }

  private of(
    storage: Storage,
    date: string,
    zone: string,
    e: EnergyRead | null,
    nowMs: number
  ): PriceGuess | null {
    const key = `${date}|${this.formula?.text ?? ''}`;
    const had = this.kept.find(k => k.key === key);
    if (had !== undefined && had.old !== true) return had.guess;
    const rows = [...keptDays(storage, date), ...readDays(e, zone, nowMs)];
    // Its real prices were kept: those go before a guess (`price-kept.ts`).
    if (rows.some(r => r.date === date && isWhole(r, zone))) return null;
    // Of the day before too little may be kept to guess it anew: what was
    // guessed of a day with a hole then stands, with the prices of now in it.
    const all =
      guessPrices(rows, date, zone, this.formula) ??
      (rows.some(r => r.date === date) ? had?.guess : null) ??
      null;
    const guess = all && withKnown(all, rows, this.formula);
    if (guess !== null) {
      const beside = this.kept.findLast(
        k => k.guess.real !== undefined && k.guess.date !== date
      );
      this.kept = [...(beside === undefined ? [] : [beside]), { key, guess }];
    }
    return guess;
  }
}

/**
 * Prices and market prices of a plan: the real ones, then the guess. `e`: a
 * hole in today, while tomorrow is known: those prices stand behind it.
 */
export function withGuess(
  real: readonly number[],
  guess: PriceGuess | null,
  nowMs: number,
  e: EnergyRead | null = null
): { prices: number[]; fromMs: number; spots: Array<number | null> } {
  const fromMs = nowMs - (nowMs % 900_000) + real.length * 900_000;
  if (guess === null) return { prices: [...real], fromMs, spots: [] };
  const rest = guessFrom(guess, fromMs);
  const next =
    e === null
      ? []
      : energyQuarterPrices(e.days, e.formula, guess.endMs).prices;
  return {
    prices: [...real, ...rest.prices, ...next],
    fromMs,
    spots: rest.spots,
  };
}

export function guessView(g: PriceGuess, fromMs: number): GuessView {
  return {
    date: g.date,
    start: g.startMs,
    q: g.prices.map(p => Math.round(p * 1e4) / 1e4),
    days: g.days,
    last: g.last,
    from: fromMs,
    ...(g.real === undefined ? {} : { part: 1 as const }),
  };
}

/**
 * Marks the quarters of a plan (and its blocks) on a guessed price: from
 * `fromMs` on, less what is known of a day with a hole and the day after it.
 */
export function markGuessed(
  plan: PlanResult,
  fromMs: number,
  guess: PriceGuess | null = null
): void {
  const sure = (t: number): boolean =>
    guess !== null &&
    (t >= guess.endMs ||
      guess.real?.[Math.round((t - guess.startMs) / 900_000)] === true);
  for (const r of plan.rows) if (r.t >= fromMs && !sure(r.t)) r.g = 1;
  let at = 0;
  for (const b of plan.blocks) {
    const n = plan.rows.slice(at, at + b.n).filter(r => r.g === 1).length;
    if (n > 0) b.g = n;
    at += b.n;
  }
}

/** Is a sale to the grid allowed anywhere (strategy "trade")? */
export const mayTrade = (
  constraints: ReadonlyArray<BlockAction | null> | undefined
): boolean =>
  constraints?.some(c => c?.kind === 'strategy' && c.strategy === 'trade') ===
  true;

/**
 * Nothing is sold on a guess: a sale is allowed only where a plan on the
 * real prices alone (`sure`, null = none possible) sells too.
 */
export function onlySureSales(
  constraints: ReadonlyArray<BlockAction | null>,
  sure: PlanResult | null
): Array<BlockAction | null> {
  return constraints.map((c, i) =>
    c?.kind === 'strategy' && c.strategy === 'trade' && sure?.rows[i]?.tr !== 1
      ? { kind: 'strategy', strategy: 'ems' }
      : c
  );
}

/**
 * The reasons that lean on a guessed price say so: a block on such a price
 * itself, or a charge or hold for hours that have one. Only where the reason
 * names an amount: "the battery is empty" leans on nothing. 0.6.10: `plain`:
 * the same reasons in the plain tone, where that is looked up: a playful one
 * may leave the amount out.
 */
export function guessReasons(
  reasons: readonly string[],
  plan: {
    rows: readonly PlanRow[];
    blocks: ReadonlyArray<Pick<PlanBlock, 'a' | 'n' | 'g' | 'full'>>;
  },
  lang: TextLang,
  plain: readonly string[] = reasons
): string[] {
  const { rows, blocks } = plan;
  const ends: number[] = [];
  blocks.forEach((b, k) => ends.push((ends[k - 1] ?? 0) + b.n));
  const charge = (a: string): boolean => /^G\d/.test(a);
  return reasons.map((text, k) => {
    const b = blocks[k];
    if (b === undefined || !(plain[k] ?? text).includes('€')) return text;
    let leans = (b.g ?? 0) > 0;
    if (!leans && (charge(b.a) || b.a === 'HOLD')) {
      let j = k + 1;
      // A full battery takes nothing: such hours are no next charge.
      while (
        j < blocks.length &&
        (!charge(blocks[j]!.a) || blocks[j]!.full === true)
      )
        j++;
      leans = rows
        .slice(ends[k], ends[j - 1])
        .some(r => r.g === 1 && r.a === 'SELF');
    }
    return leans
      ? `${text} ${pick(
          lang,
          'De prijzen zijn nog een schatting.',
          'The prices are still an estimate.',
          'Wel met een slag om de arm, want de prijzen zijn nog een schatting.',
          'Take that with a pinch of salt, as the prices are still an estimate.'
        )}`
      : text;
  });
}

/** The notes on the plan charts: `g` on one with a guessed price in it. */
export function guessNotes(
  notes: PlanNotes | null,
  rows: readonly PlanRow[]
): PlanNotes | null {
  if (notes === null) return null;
  const from = rows.find(r => r.g === 1)?.t ?? Infinity;
  const { trade, hold } = notes;
  return {
    trade:
      trade !== null && Math.max(trade.charge.to, trade.use.to) > from
        ? { ...trade, g: 1 }
        : trade,
    hold: hold !== null && hold.dear.to > from ? { ...hold, g: 1 } : hold,
  };
}

/** Where the prices of a run come from, when some are guessed. */
export function guessRoute(
  g: PriceGuess,
  real: string | null,
  lang: TextLang
): string {
  const d = `${g.date.slice(8, 10)}-${g.date.slice(5, 7)}`;
  const part = g.real !== undefined;
  const text = pick(
    lang,
    `${d} ${part ? 'deels ' : ''}geschat uit de prijzen van ${span(g, 'nl')}`,
    `${d} ${part ? 'partly ' : ''}estimated from the prices of ${span(g, 'en')}`
  );
  return real === null ? text : `${real}; ${text}`;
}

const span = (g: PriceGuess, lang: TextLang): string => {
  const dm = (x: string): string => `${x.slice(8, 10)}-${x.slice(5, 7)}`;
  let first = g.last;
  for (let i = 1; i < g.days; i++) first = addDays(first, -1);
  return g.days === 1
    ? dm(g.last)
    : `${dm(first)} ${pick(lang, 'tot en met', 'to')} ${dm(g.last)}`;
};
