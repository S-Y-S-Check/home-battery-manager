import { localDateStart, nextLocalDayStart } from '../db/time';
import type { Storage } from '../db/types';
import {
  compileFormula,
  importPrice,
  type EnergyDay,
  type Formula,
} from '../webapi/homey-energy';
import { FORMULA_SEEN_META, readFormulaSeen } from './energy-tax';
import { localTime } from './planner';
import { ACTUAL_LOG_KEY, PRICE_SOURCE, type LoggedPrices } from './price-log';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.9: the real prices the app kept (`price-log.ts`), for a plan while
 * Homey Energie does not answer, or answers with less than it gave before.
 * They are as real as the ones Homey gives, so they go before any guess
 * (`price-guess.ts`) and no message is needed. Only days that were kept
 * whole, with their market price: the import price is worked out with the
 * formula of now. Nothing of this is ever written back.
 */

const Q = 900_000;
/** Two prices rounded to four decimals, one of them with VAT over it. */
const SAME = 0.00013;

const num = (x: unknown): x is number =>
  typeof x === 'number' && Number.isFinite(x);

/** The rows of kept real prices written between two moments (s), in order. */
export function keptRows(
  storage: Storage,
  fromS: number,
  toS: number
): LoggedPrices[] {
  const out: LoggedPrices[] = [];
  for (const r of storage.readContextFor(
    [PRICE_SOURCE],
    fromS,
    toS,
    ACTUAL_LOG_KEY
  )) {
    try {
      const v = JSON.parse(r.value ?? '') as LoggedPrices | null;
      if (typeof v?.date === 'string' && Array.isArray(v.prices)) out.push(v);
    } catch {
      // a broken row is skipped
    }
  }
  return out;
}

export interface KeptEnergy {
  days: EnergyDay[];
  formula: Formula | null;
}

/**
 * The formula the kept prices of these days were made with, after a restart
 * (nothing was read yet): the last one the app saw, or none. Undefined when
 * neither gives those prices.
 */
function formulaOf(
  storage: Storage,
  rows: readonly LoggedPrices[]
): Formula | null | undefined {
  const fits = (f: Formula | null): boolean =>
    rows.every(r =>
      r.prices.every(
        (p, i) => Math.abs(importPrice(r.spots![i]!, f) - p!) <= SAME
      )
    );
  const seen = readFormulaSeen(storage.getMeta(FORMULA_SEEN_META));
  if (seen !== null) {
    try {
      const f = compileFormula(seen.text);
      if (fits(f)) return f;
    } catch {
      // not one the app can read
    }
  }
  return fits(null) ? null : undefined;
}

/**
 * Today and tomorrow out of the kept prices, as Homey Energie gives them, or
 * null without a whole day. `formula`: the one that was read last; undefined
 * when none was read since the start.
 */
export function keptEnergy(
  storage: Storage,
  nowMs: number,
  zone: string,
  formula: Formula | null | undefined
): KeptEnergy | null {
  const a = localDateStart(localTime(nowMs, zone).date, zone);
  if (a === null) return null;
  const b = nextLocalDayStart(a, zone);
  // A row is written the day before its date, or on the day itself; one that
  // was worked out again stands right behind the one it replaces.
  const rows = keptRows(storage, a - 3 * 86_400, nowMs / 1000 + 60);
  const whole: Array<{ startS: number; row: LoggedPrices }> = [];
  for (const [from, to] of [
    [a, b],
    [b, nextLocalDayStart(b, zone)],
  ] as const) {
    const { date } = localTime(from * 1000, zone);
    const row = rows.findLast(r => r.date === date);
    const n = Math.round(((to - from) * 1000) / Q);
    if (
      row !== undefined &&
      row.prices.length === n &&
      row.prices.every(num) &&
      row.spots?.length === n &&
      row.spots.every(num)
    ) {
      whole.push({ startS: from, row });
    }
  }
  if (whole.length === 0) return null;
  const f =
    formula === undefined
      ? formulaOf(
          storage,
          whole.map(x => x.row)
        )
      : formula;
  if (f === undefined) return null;
  return {
    formula: f,
    days: whole.map(({ startS, row }) => ({
      intervalMin: 15,
      slots: row.spots!.map((spot, i) => ({
        t: startS * 1000 + i * Q,
        lenMs: Q,
        spot: spot!,
      })),
      duplicates: 0,
      priceUnit: null,
      measureUnit: null,
      averageWithUserCosts: null,
      first: null,
    })),
  };
}

/**
 * The days Homey gave, and the kept one for a day it did not give (or gave
 * with a hole). `used`: the first moments of the days that were kept.
 */
export function withKept(
  read: readonly EnergyDay[],
  kept: readonly EnergyDay[]
): { days: EnergyDay[]; used: number[] } {
  const lengthOf = (d: EnergyDay): number =>
    d.slots.reduce((s, x) => s + x.lenMs, 0);
  const out = [...read];
  const used: number[] = [];
  for (const k of kept) {
    const from = k.slots[0]!.t;
    const to = from + k.slots.length * Q;
    const i = out.findIndex(d => {
      const t = d.slots[0]?.t;
      return t !== undefined && t >= from && t < to;
    });
    if (i >= 0 && lengthOf(out[i]!) >= to - from) continue;
    out.splice(i < 0 ? out.length : i, i < 0 ? 0 : 1, k);
    used.push(from);
  }
  return {
    days: out.sort((x, y) => (x.slots[0]?.t ?? 0) - (y.slots[0]?.t ?? 0)),
    used,
  };
}

/** Where the prices of a run come from: `used` as `withKept` gives it. */
export function keptRoute(
  used: readonly number[],
  zone: string,
  lang: TextLang
): string {
  const days = used
    .map(t => {
      const { date } = localTime(t, zone);
      return `${date.slice(8, 10)}-${date.slice(5, 7)}`;
    })
    .join(pick(lang, ' en ', ' and '));
  return pick(
    lang,
    `Homey Energie, eerder gelezen (${days})`,
    `Homey Energy, read earlier (${days})`
  );
}
