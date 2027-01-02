import { compileFormula } from '../webapi/homey-energy';
import { decimalText, euroText } from './amount';
import { FEED_IN_PRESETS } from './feed-in';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.9: on 1 January the Dutch energy tax on electricity changes, and with
 * it the purchase formula the user typed into Homey Energie. Homey does not
 * change it and nobody was told: from 1 January 2027 every kWh would count
 * 0.43 cent too dear (about € 15 a year), in the plan's prices and in the
 * costs. This module finds the old tax in the user's own formula and writes
 * the formula with the new one, for one message and a note on tab Prices.
 *
 * Mostly the tax stands in one number together with the supplier's markup
 * (0.1081 = 0.09161 + € 0.02 with VAT), so whether it is the old tax is
 * worked out from, in this order: the tax alone in the formula, the markup of
 * the chosen supplier, when the app first saw the formula, and which of the
 * two markups is an amount a supplier uses. In doubt: nothing is said.
 *
 * Pure: no Homey, no clock.
 */

/**
 * €/kWh without VAT, use up to 10 000 kWh (as EB_YEAR on the page). 2026 and
 * 2027 checked in the table of the tax office on 01-01-2027; the reduction there
 * is € 519.58 without VAT in 2027 (€ 628.69 with).
 */
export const ENERGY_TAX_NL: Readonly<Record<number, number>> = {
  2026: 0.09161,
  2027: 0.08802,
};

/** What `energyTaxChange` says: the formula to change and into what. */
export interface EnergyTaxChange {
  year: number;
  /** The tax in the formula and the tax of this year, without VAT. */
  from: number;
  to: number;
  /** The user's formula now and with the new tax, as Homey writes them. */
  formula: string;
  next: string;
  /** How much too dear a kWh counts until then (€). */
  extraEur: number;
  /** 0.6.10: after the first week of January: no New Year wishes any more. */
  late?: true;
}

/** When the app first saw the formula it reads now (meta `importFormula`). */
export interface FormulaSeen {
  text: string;
  /** Local date. */
  since: string;
  /** The formula before it; absent: this is the first one the app saw. */
  prev?: string;
}

export const FORMULA_SEEN_META = 'importFormula';

export function readFormulaSeen(raw: string | null): FormulaSeen | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<FormulaSeen> | null;
    return typeof v?.text === 'string' &&
      typeof v.since === 'string' &&
      (v.prev === undefined || typeof v.prev === 'string')
      ? (v as FormulaSeen)
      : null;
  } catch {
    return null;
  }
}

/** The formula of this look: the same object while it did not change. */
export function seeFormula(
  seen: FormulaSeen | null,
  text: string,
  date: string
): FormulaSeen {
  if (seen === null) return { text, since: date };
  if (seen.text === text) return seen;
  return { text, since: date, prev: seen.text };
}

const VAT = 1.21;
const near = (a: number, b: number, d: number): boolean => Math.abs(a - b) <= d;

/** A number of the formula that adds to the price, without VAT. */
interface Added {
  at: number;
  text: string;
  /** €/kWh without VAT. */
  ex: number;
  /** What one more in this number makes of the price (1 or 1.21). */
  sens: number;
}

/** The added numbers of a formula "price plus something, with VAT". */
function addedIn(
  text: string
): { added: Added[]; vat: number; at: (f: string) => number } | null {
  const at = (f: string, price = 0.1): number =>
    compileFormula(f).apply({ price });
  try {
    const slope = (at(text, 0.3) - at(text, 0.1)) / 0.2;
    const vat = near(slope, VAT, 1e-6) ? VAT : near(slope, 1, 1e-6) ? 1 : null;
    if (vat === null) return null;
    const added: Added[] = [];
    for (const m of text.matchAll(/\[\[[^\]]*\]\]|\d+(?:\.\d*)?|\.\d+/g)) {
      if (m[0].startsWith('[')) continue;
      const v = Number(m[0]);
      const end = m.index + m[0].length;
      const up = `${text.slice(0, m.index)}${(v + 0.01).toFixed(8)}${text.slice(end)}`;
      const sens = (at(up) - at(text)) / 0.01;
      if (!near(sens, 1, 1e-6) && !near(sens, vat, 1e-6)) continue;
      added.push({ at: m.index, text: m[0], ex: (v * sens) / vat, sens });
    }
    return { added, vat, at };
  } catch {
    return null; // a formula the app cannot read is told elsewhere
  }
}

/** Markups (with VAT) of the suppliers the app knows. */
const MARKUPS = FEED_IN_PRESETS.flatMap(p => [
  ...(p.buyIncl === null ? [] : [p.buyIncl]),
  ...(p.buyIncl2027 === undefined ? [] : [p.buyIncl2027]),
]);
/** The highest markup (with VAT) still taken for one. */
const MARKUP_MAX = 0.06;
/** Four decimals without VAT leave this much with VAT. */
const ROUND = 0.0001;
/** An amount a supplier uses: one of the list, or whole tenths of a cent. */
const usual = (m: number): boolean =>
  m > -ROUND &&
  (near(m, Math.round(m * 1000) / 1000, ROUND) ||
    MARKUPS.some(x => near(m, x, ROUND)));

export interface EnergyTaxInput {
  /** Homey Energie's purchase formula without {{ }}, or null. */
  formula: string | null;
  /** Local date. */
  date: string;
  /** Price zone of Homey Energie ("10YNL----------L"), when it says one. */
  priceZone?: string | null;
  timeZone: string;
  seen?: FormulaSeen | null;
  /** The supplier chosen in the app (`feedIn`). */
  supplier?: string | null;
}

/** The Netherlands: by the zone of the prices, else by the clock. */
const dutch = (i: EnergyTaxInput): boolean =>
  i.priceZone && /^10Y/.test(i.priceZone)
    ? i.priceZone.startsWith('10YNL')
    : i.timeZone === 'Europe/Amsterdam';

/**
 * The change to make, or null: not the Netherlands, no formula, no other tax
 * this year, or no old tax (any more) in the formula.
 */
export function energyTaxChange(i: EnergyTaxInput): EnergyTaxChange | null {
  const year = Number(i.date.slice(0, 4));
  const from = ENERGY_TAX_NL[year - 1];
  const to = ENERGY_TAX_NL[year];
  if (from === undefined || to === undefined || from === to) return null;
  if (i.formula === null || !dutch(i)) return null;
  const text = i.formula;
  const f = addedIn(text);
  if (f === null) return null;
  const over = (x: Added, tax: number): number => (x.ex - tax) * VAT;
  // The tax on its own: no doubt.
  let hit = f.added.find(x => near(over(x, from), 0, ROUND));
  if (!hit) {
    if (f.added.some(x => near(over(x, to), 0, ROUND))) return null;
    const both = f.added.filter(
      x => over(x, from) > -ROUND && over(x, from) <= MARKUP_MAX
    );
    if (both.length !== 1) return null;
    if (!oldTax(both[0]!, i, year, from, to)) return null;
    hit = both[0]!;
  }
  const step = ((from - to) * f.vat) / hit.sens;
  const digits = Math.max(4, (hit.text.split('.')[1] ?? '').length);
  const next =
    text.slice(0, hit.at) +
    (Number(hit.text) - step).toFixed(digits) +
    text.slice(hit.at + hit.text.length);
  return {
    year,
    from,
    to,
    formula: `{{ ${text} }}`,
    next: `{{ ${next} }}`,
    extraEur: Math.round((f.at(text) - f.at(next)) * 1e5) / 1e5,
    ...(i.date.slice(5) > '01-07' ? { late: true } : {}),
  };
}

/** Tax and markup in one number: is it the old tax? */
function oldTax(
  x: Added,
  i: EnergyTaxInput,
  year: number,
  from: number,
  to: number
): boolean {
  const asOld = (x.ex - from) * VAT;
  const asNew = (x.ex - to) * VAT;
  const p = FEED_IN_PRESETS.find(s => s.id === i.supplier);
  for (const m of [p?.buyIncl, p?.buyIncl2027]) {
    if (m === null || m === undefined) continue;
    if (near(asOld, m, ROUND)) return true;
    if (near(asNew, m, ROUND)) return false;
  }
  const seen = i.seen?.text === i.formula ? i.seen : null;
  const first = `${year}-01-01`;
  if (seen?.prev !== undefined) {
    // Changed this year: done, whatever it became.
    if (seen.since >= first) return false;
    // Changed ahead of time, in December, by exactly the new tax.
    const was = addedIn(seen.prev)?.added ?? [];
    if (was.some(w => near(w.ex - x.ex, from - to, ROUND))) return false;
  }
  // First seen this year: only when the old tax leaves an amount that suppliers
  // use and the new one does not. Last year: when the old one does. When
  // neither does, only if the app knew it before December: later the new tax
  // may have been filled in ahead of time, and in doubt nothing is said.
  if (seen === null || seen.since >= first)
    return usual(asOld) && !usual(asNew);
  return usual(asOld) || (!usual(asNew) && seen.since < `${year - 1}-12-01`);
}

/**
 * The message, in plain words, without the head. `after`: as the second part
 * of the reminder of the feed-in formula, which has already said where to go
 * in the Homey app and has the emoji of the whole message.
 */
export function energyTaxText(
  c: EnergyTaxChange,
  lang: TextLang = 'nl',
  after = false
): string {
  const tax = pick(
    lang,
    `${euroText(c.to, 5, lang)} per kWh (was ${euroText(c.from, 5, lang)}, zonder btw)`,
    `${euroText(c.to, 5, lang)} per kWh (was ${euroText(c.from, 5, lang)}, excluding VAT)`
  );
  const cent = decimalText(c.extraEur * 100, 2, lang);
  const wrong = pick(
    lang,
    `Tot dan rekent de app elke kWh ${cent} cent te duur.`,
    `Until then the app overstates every kWh by ${cent} cents.`
  );
  const day = pick(lang, `1 januari ${c.year}`, `1 January ${c.year}`);
  if (after) {
    return pick(
      lang,
      `Ook de inkoop verandert: per ${day} is de energiebelasting ${tax}. Zet op dezelfde plek de inkoop op ${c.next}. ${wrong}`,
      `The purchase price changes too: from ${day} the energy tax is ${tax}. In the same place, set the purchase price to ${c.next}. ${wrong}`,
      `En nu je er toch bent, een meevallertje: per ${day} zakt de energiebelasting naar ${tax}. Zet op dezelfde plek de inkoop op ${c.next}. ${wrong}`,
      `And while you’re there, a little windfall: from ${day} the energy tax drops to ${tax}. In the same place, set the purchase price to ${c.next}. ${wrong}`
    );
  }
  const set = pick(
    lang,
    `zet in de Homey-app bij Energie → stroomprijs de inkoop op ${c.next}. ${wrong}`,
    `under Energy → electricity price, set the purchase price to ${c.next}. ${wrong}`
  );
  const late = c.late === true;
  return pick(
    lang,
    `${late ? 'Sinds' : 'Per'} ${day} is de energiebelasting lager: ${tax}. Z${set.slice(1)}`,
    `${late ? 'Since' : 'From'} ${day} the energy tax is lower: ${tax}. In the Homey app ${set}`,
    late
      ? `Er ligt nog een cadeautje op je te wachten: sinds ${day} is de energiebelasting gezakt naar ${tax}. Uitpakken doe je zelf: ${set} 💶`
      : `Gelukkig nieuwjaar, met een klein cadeautje: per ${day} zakt de energiebelasting naar ${tax}. Uitpakken doe je zelf: ${set} 🎉`,
    late
      ? `There’s still a little present waiting for you: since ${day} the energy tax has dropped to ${tax}. You do have to unwrap it yourself: in the Homey app ${set} 💶`
      : `Happy New Year, and here’s a little present: from ${day} the energy tax drops to ${tax}. You do have to unwrap it yourself: in the Homey app ${set} 🎉`
  );
}
