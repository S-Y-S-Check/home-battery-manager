/**
 * Homey Energie's dynamic electricity prices (0.3.0): the app's
 * own price source, without flows and without another app.
 *
 * Read with two GETs through the Web API (scope homey.energy.readonly,
 * method fetchDynamicElectricityPrices in Athom's homey-api):
 *  - `/api/manager/energy/price/electricity/dynamic?date=YYYY-MM-DD`: the
 *    market price per interval of one local day;
 *  - `…/dynamic/user-costs`: the user's own cost formula, e.g.
 *    `{{ (0.1081 + [[price]]) * 1.21 }}` (tariff and tax, as the owner set it).
 *
 * The answer's top-level keys were seen on the owner's Homey with the source
 * probe of 0.2.13 (zoneId … interval, pricesPerInterval with 96 entries for
 * a day of quarters). The key of the price inside each entry (`value`), that
 * it is the bare market price, the `…WithUserCosts` aggregates and that an
 * entry can appear twice come from the open-source app PELS (GPL-3.0; only
 * read, no code taken). Until the probe of 0.3.0 shows one entry in full
 * this stays ◐: the parser refuses an answer without a numeric `value` and
 * names the keys it found instead.
 *
 * The formula is evaluated by a small parser of its own (numbers, + - * /
 * ^, brackets, [[price]]); never with eval or Function.
 *
 * 0.6.7: what it refuses is said in both languages (`TextError`).
 */
import { TextError } from '../ems/text-lang';

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

const MINUTE_MS = 60 * 1000;
const QUARTER_MS = 15 * MINUTE_MS;
export const MAX_QUARTERS = 192; // two days

export interface EnergySlot {
  t: number; // start, ms
  lenMs: number;
  spot: number; // market price, as Homey gives it (per measureUnit)
}

export interface EnergyDay {
  intervalMin: number;
  slots: EnergySlot[];
  duplicates: number; // entries dropped because their start was seen before
  priceUnit: string | null;
  measureUnit: string | null;
  averageWithUserCosts: number | null;
  first: unknown; // the first entry as Homey sent it, for the probe
  zoneId?: string; // 0.6.9: the price zone, "10YNL----------L"
}

/** A number, or a string that is one; anything else is NaN. */
function num(x: unknown): number {
  if (typeof x === 'number') return x;
  if (typeof x === 'string' && x.trim() !== '') return Number(x);
  return NaN;
}

/** Prices of one day from Homey Energie. Throws when there are none. */
export function parseEnergyPrices(payload: unknown): EnergyDay {
  const doc = Array.isArray(payload) ? payload[0] : payload;
  if (!isObj(doc) || !Array.isArray(doc.pricesPerInterval)) {
    throw new TextError(
      'Homey Energie: geen lijst “pricesPerInterval”',
      'Homey Energy: no list “pricesPerInterval”'
    );
  }
  const list = doc.pricesPerInterval;
  let intervalMin = num(doc.interval);
  if (!(intervalMin > 0)) intervalMin = num(doc.priceInterval);
  const slots: EnergySlot[] = [];
  const seen = new Set<number>();
  let duplicates = 0;
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const t = Date.parse(String(raw.periodStart ?? ''));
    const spot = num(raw.value);
    if (!Number.isFinite(t) || !Number.isFinite(spot)) continue;
    if (seen.has(t)) {
      duplicates++;
      continue;
    }
    seen.add(t);
    const end = Date.parse(String(raw.periodEnd ?? ''));
    const lenMs =
      Number.isFinite(end) && end > t
        ? end - t
        : intervalMin > 0
          ? intervalMin * MINUTE_MS
          : NaN;
    slots.push({ t, lenMs, spot });
  }
  if (slots.length === 0) {
    const first = list.find(isObj);
    const fields = first ? Object.keys(first).join(', ') : '?';
    throw list.length === 0
      ? new TextError(
          'Homey Energie: nog geen prijzen voor deze dag',
          'Homey Energy: no prices for this day yet'
        )
      : new TextError(
          `Homey Energie: geen prijs per interval (velden: ${fields})`,
          `Homey Energy: no price per interval (fields: ${fields})`
        );
  }
  slots.sort((a, b) => a.t - b.t);
  if (!(intervalMin > 0)) intervalMin = slots[0]!.lenMs / MINUTE_MS;
  for (const s of slots) {
    if (!Number.isFinite(s.lenMs)) s.lenMs = intervalMin * MINUTE_MS;
  }
  if (intervalMin !== 15 && intervalMin !== 60) {
    throw new TextError(
      `Homey Energie: interval ${intervalMin} min onbekend`,
      `Homey Energy: interval of ${intervalMin} min unknown`
    );
  }
  const avg = num(doc.averagePriceWithUserCosts);
  return {
    intervalMin,
    slots,
    duplicates,
    priceUnit: typeof doc.priceUnit === 'string' ? doc.priceUnit : null,
    measureUnit: typeof doc.measureUnit === 'string' ? doc.measureUnit : null,
    averageWithUserCosts: Number.isFinite(avg) ? avg : null,
    first: list[0],
    ...(typeof doc.zoneId === 'string' ? { zoneId: doc.zoneId } : {}),
  };
}

// --- the cost formula -------------------------------------------------------

export type FormulaVars = Readonly<Record<string, number>>;

export interface Formula {
  text: string; // as Homey gave it, without {{ }}
  vars: readonly string[]; // the [[names]] it uses
  apply: (vars: FormulaVars) => number;
}

type Token =
  { k: 'num'; v: number } | { k: 'var'; v: string } | { k: 'op'; v: string };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') {
      i++;
      continue;
    }
    if (c === '[' && src[i + 1] === '[') {
      const end = src.indexOf(']]', i + 2);
      const name = end < 0 ? '' : src.slice(i + 2, end);
      if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
        throw new TextError(
          `onbekende waarde bij teken ${i + 1}`,
          `unknown value at character ${i + 1}`
        );
      }
      out.push({ k: 'var', v: name });
      i = end + 2;
      continue;
    }
    const m = /^(\d+(\.\d*)?|\.\d+)/.exec(src.slice(i));
    if (m) {
      out.push({ k: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    if ('+-*/^()'.includes(c)) {
      out.push({ k: 'op', v: c });
      i++;
      continue;
    }
    throw new TextError(
      `teken "${c}" niet ondersteund`,
      `character "${c}" not supported`
    );
  }
  return out;
}

type Node = (vars: FormulaVars) => number;

/**
 * Homey's cost formula as a function. Supports what the tariff and tax
 * fields produce and a little more: numbers, + - * / ^, brackets, unary
 * signs and [[name]] values. Anything else is refused with a reason.
 */
export function compileFormula(raw: string): Formula {
  const text = raw.trim().replace(/^\{\{/, '').replace(/\}\}$/, '').trim();
  if (text === '') throw new TextError('lege formule', 'empty formula');
  const tokens = tokenize(text);
  const vars = new Set<string>();
  let p = 0;
  const peek = (): Token | undefined => tokens[p];
  const isOp = (v: string): boolean => {
    const t = peek();
    return t !== undefined && t.k === 'op' && t.v === v;
  };
  const expr = (): Node => {
    let left = term();
    while (isOp('+') || isOp('-')) {
      const op = tokens[p++]!.v;
      const a = left;
      const b = term();
      left = op === '+' ? v => a(v) + b(v) : v => a(v) - b(v);
    }
    return left;
  };
  const term = (): Node => {
    let left = unary();
    while (isOp('*') || isOp('/')) {
      const op = tokens[p++]!.v;
      const a = left;
      const b = unary();
      left = op === '*' ? v => a(v) * b(v) : v => a(v) / b(v);
    }
    return left;
  };
  // As mathjs: -2^2 = -(2^2), 2^3^2 = 2^(3^2), 2^-1 allowed.
  const unary = (): Node => {
    if (isOp('-')) {
      p++;
      const a = unary();
      return v => -a(v);
    }
    if (isOp('+')) {
      p++;
      return unary();
    }
    return power();
  };
  const power = (): Node => {
    const base = primary();
    if (isOp('^')) {
      p++;
      const exp = unary();
      return v => Math.pow(base(v), exp(v));
    }
    return base;
  };
  const primary = (): Node => {
    const t = tokens[p++];
    if (t === undefined) {
      throw new TextError(
        'formule houdt te vroeg op',
        'the formula stops too early'
      );
    }
    if (t.k === 'num') {
      const n = t.v;
      return () => n;
    }
    if (t.k === 'var') {
      const name = t.v;
      vars.add(name);
      return v => {
        const x: unknown = Object.prototype.hasOwnProperty.call(v, name)
          ? v[name]
          : undefined;
        if (typeof x !== 'number') {
          throw new TextError(
            `[[${name}]] niet bekend`,
            `[[${name}]] not known`
          );
        }
        return x;
      };
    }
    if (t.v === '(') {
      const inner = expr();
      if (!isOp(')')) {
        throw new TextError(
          'haakje ")" ontbreekt',
          'the bracket ")" is missing'
        );
      }
      p++;
      return inner;
    }
    throw new TextError(`onverwacht "${t.v}"`, `unexpected "${t.v}"`);
  };
  const root = expr();
  if (p < tokens.length) {
    throw new TextError(
      'formule bevat te veel',
      'the formula contains too much'
    );
  }
  return { text, vars: [...vars], apply: root };
}

/** The import formula from `…/dynamic/user-costs`, or null when none is set. */
export function readUserCosts(payload: unknown): Formula | null {
  const expr = isObj(payload) ? payload.mathExpression : null;
  if (expr === null || expr === undefined) return null;
  if (typeof expr !== 'string') {
    throw new TextError(
      'Homey Energie: formule is geen tekst',
      'Homey Energy: the formula is not a text'
    );
  }
  if (expr.trim() === '') return null;
  const f = compileFormula(expr);
  const unknown = f.vars.filter(v => v !== 'price');
  if (unknown.length > 0) {
    const names = unknown.map(v => `[[${v}]]`).join(', ');
    throw new TextError(
      `Homey Energie: formule gebruikt ${names}`,
      `Homey Energy: the formula uses ${names}`
    );
  }
  const test = f.apply({ price: 0.1 });
  if (!Number.isFinite(test)) {
    throw new TextError(
      'Homey Energie: formule geeft geen getal',
      'Homey Energy: the formula gives no number'
    );
  }
  return f;
}

/** The import price of one market price: the formula, or the price itself. */
export function importPrice(spot: number, formula: Formula | null): number {
  return formula === null ? spot : formula.apply({ price: spot });
}

export interface EnergyQuarters {
  prices: number[]; // €/kWh per quarter from the current quarter (import)
  spot: number[]; // the market price of the same quarters
  intervalMin: number; // of the first slot
}

/**
 * Import price per quarter from the quarter of `nowMs`, over the days given
 * (today, tomorrow), as the planner wants it. Hourly prices count for each
 * of their four quarters. Stops at the first quarter without a price.
 */
export function energyQuarterPrices(
  days: readonly EnergyDay[],
  formula: Formula | null,
  nowMs: number
): EnergyQuarters {
  const slots = days
    .flatMap(d => d.slots)
    .sort((a, b) => a.t - b.t)
    .filter((s, i, a) => i === 0 || s.t !== a[i - 1]!.t);
  const t0 = nowMs - (nowMs % QUARTER_MS);
  const prices: number[] = [];
  const spot: number[] = [];
  let intervalMin = 0;
  let k = 0;
  for (let i = 0; i < MAX_QUARTERS; i++) {
    const t = t0 + i * QUARTER_MS;
    while (k < slots.length && slots[k]!.t + slots[k]!.lenMs <= t) k++;
    const s = slots[k];
    if (!s || s.t > t) break;
    if (i === 0) intervalMin = s.lenMs / MINUTE_MS;
    spot.push(s.spot);
    prices.push(importPrice(s.spot, formula));
  }
  return { prices, spot, intervalMin };
}
