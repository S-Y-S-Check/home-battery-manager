import type { TextLang } from './text-lang';

/**
 * 0.7.0 (owner, 25-12-2026: "met een punt is beter en consistenter"): from a
 * thousand on a sign between the thousands, in Dutch a point and in English a
 * comma. No Intl: built at each call it takes memory. Not for what is read
 * again (technical lines, files, values of a flow card).
 */
const grouped = (digits: string, lang: TextLang): string =>
  digits.replace(/\B(?=(\d{3})+$)/g, lang === 'en' ? ',' : '.');

/**
 * 0.6.9: a number and an amount in the texts of the app. English has a point
 * ("0.93 kWh"; until now a comma stood there as well), Dutch a comma. The
 * minus stands before the euro sign, as everywhere on the page: "−€ 0,04".
 *
 * Pure.
 */
export function decimalText(v: number, digits: number, lang: TextLang): string {
  const [whole, rest] = v.toFixed(digits).split('.') as [string, string?];
  const s = grouped(whole, lang);
  return rest === undefined ? s : `${s}${lang === 'en' ? '.' : ','}${rest}`;
}

/** A whole number: "2.286", in English "2,286". */
export const intText = (v: number, lang: TextLang): string =>
  decimalText(Math.round(v), 0, lang);

export function euroText(v: number, digits: number, lang: TextLang): string {
  const s = decimalText(Math.abs(v), digits, lang);
  // Never "−€ 0,00".
  return `${v < 0 && /[1-9]/.test(s) ? '−' : ''}€ ${s}`;
}
