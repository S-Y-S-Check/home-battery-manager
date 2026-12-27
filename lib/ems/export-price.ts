import {
  compileFormula,
  type EnergyDay,
  type Formula,
} from '../webapi/homey-energy';
import { errorIn, pick, type TextLang } from './text-lang';

/**
 * 0.4.21 (before 01-01-2027): what a kWh fed back is worth
 * after the end of net metering, per quarter, from Homey Energie's own
 * feed-in formula (Energie → stroomprijs → teruglevering), instead of one
 * fixed amount. Zonneplan from 2027: the market price + € 0,02 and a 10 %
 * sun bonus. 0.4.26 (zonneplan.nl/energie/zonnebonus, 30-11-2026): the sun
 * bonus is the purchase fee € 0.0165/kWh (without VAT) plus 10 % over market
 * price and fee, daytime only, up to 7 500 kWh a year: by day
 * `{{ ([[price]] + 0.0165) * 1.1 }}`, at night the market price. VAT on top
 * is stated nowhere. 0.4.27: with the supplier chosen in the app,
 * `feed-in.ts` goes first; this formula and the fixed price come after it.
 *
 * Until the end of net metering a kWh back is worth its import price (by
 * law), whatever the formula says. After it:
 *  - a formula on the market price ([[price]], no [[importPrice]]) → used;
 *  - a formula on the import price ([[importPrice]] + 0 = net metering, as
 *    Homey is set for 2026) → not used: it would keep valuing feed-in as
 *    import; the fixed price of tab Instellingen instead, with a note;
 *  - none, or one the app cannot read → the fixed price.
 *
 * Pure: no Homey, no clock.
 */

export interface ExportRule {
  formula: Formula | null;
  /** The formula as Homey has it, or null. */
  text: string | null;
  /** Whether the app values feed-in with it after net metering. */
  usable: boolean;
  /** Why not, in words for the page (null when usable or none). */
  note: string | null;
}

const plain = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** The rule of this formula; 0.6.7: the note in the language of Homey. */
export function exportRule(
  text: string | null,
  lang: TextLang = 'nl'
): ExportRule {
  if (text === null || text.trim() === '') {
    return { formula: null, text: null, usable: false, note: null };
  }
  let formula: Formula;
  try {
    formula = compileFormula(text);
  } catch (error) {
    return {
      formula: null,
      text,
      usable: false,
      note: pick(
        lang,
        `de app kan de terugleverformule niet lezen (${errorIn(error, 'nl', plain)})`,
        `the app cannot read the feed-in formula (${errorIn(error, 'en', plain)})`
      ),
    };
  }
  if (formula.vars.includes('importPrice')) {
    return {
      formula,
      text,
      usable: false,
      note: pick(
        lang,
        'de terugleverformule rekent met de inkoopprijs (saldering); na het einde van de saldering rekent de app met de vaste terugleverprijs tot je de formule in Homey Energie aanpast',
        'the feed-in formula uses the import price (net metering); after net metering ends the app uses the fixed feed-in price until you change the formula in Homey Energy'
      ),
    };
  }
  if (formula.vars.some(v => v !== 'price')) {
    return {
      formula,
      text,
      usable: false,
      note: pick(
        lang,
        `de terugleverformule gebruikt onbekende waarden (${formula.vars.join(', ')})`,
        `the feed-in formula uses unknown values (${formula.vars.join(', ')})`
      ),
    };
  }
  return { formula, text, usable: true, note: null };
}

/** The worth of a kWh fed back after net metering (€/kWh). */
export function exportAfter(
  rule: ExportRule,
  spot: number | null,
  fixed: number
): number {
  if (!rule.usable || rule.formula === null || spot === null) return fixed;
  const v = rule.formula.apply({ price: spot });
  return Number.isFinite(v) ? v : fixed;
}

/**
 * 0.4.22: which feed-in value the app uses after net
 * metering, as one key: the formula's text when it is used, null for the
 * fixed price. A worked-out day keeps it, so the day is done again when
 * the user changes the formula in Homey Energie.
 */
export function exportKey(rule: ExportRule): string | null {
  return rule.usable && rule.formula !== null ? rule.text : null;
}

/**
 * The worth of a kWh fed back per quarter, from the market prices (null =
 * unknown: the fixed price), or null when the rule is not used at all.
 */
export function exportValues(
  rule: ExportRule,
  spots: ReadonlyArray<number | null> | null,
  fixed: number
): number[] | null {
  if (exportKey(rule) === null || spots === null) return null;
  return spots.map(s => exportAfter(rule, s, fixed));
}

/**
 * Per planner quarter (from t0, ms) the market price of that quarter from
 * Homey Energie's days, or null when unknown.
 */
export function spotsFrom(
  days: readonly EnergyDay[],
  t0: number,
  n: number
): Array<number | null> {
  const byT = new Map<number, number>();
  for (const d of days) {
    for (const s of d.slots) {
      // An hourly price covers its four quarters.
      for (let t = s.t; t < s.t + s.lenMs; t += 900_000) byT.set(t, s.spot);
    }
  }
  return Array.from({ length: n }, (_, k) => byT.get(t0 + k * 900_000) ?? null);
}
