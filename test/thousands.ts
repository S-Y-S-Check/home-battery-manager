/**
 * 0.7.0 (owner, 25-12-2026: "met een punt is beter en consistenter"): a
 * number of a thousand or more without its sign: "2286 W", "2 286 W" or
 * "€ 1277,50". "2.286" in Dutch and "2,286" in English are right; a year, a
 * model (S2400) and a port have no unit behind them.
 */
const UNIT = String.raw`(?:W|Wh|kWh|kW|kWp|MB|watts?)(?![\p{L}\d])`;
const SPACE = '[ \u00a0\u202f]';
const START = String.raw`(?<![\d.,:/#A-Za-z-])`;
const BARE = new RegExp(
  String.raw`${START}\d{4,}(?=(?:[.,]\d+)?${SPACE}?${UNIT})`,
  'gu'
);
const SPACED = new RegExp(
  String.raw`${START}[1-9]\d{0,2}(?:${SPACE}\d{3})+(?=(?:[.,]\d+)?${SPACE}?${UNIT})`,
  'gu'
);
const EUROS = /€[ \u00a0\u2060]?[−-]?\d{4,}/gu;
/** The sign of the other language. */
const WRONG = {
  nl: new RegExp(
    String.raw`${START}[1-9]\d{0,2}(?:,\d{3})+(?=${SPACE}?W${'(?![\\p{L}\\d])'})`,
    'gu'
  ),
  en: new RegExp(
    String.raw`${START}[1-9]\d{0,2}(?:\.\d{3})+(?=${SPACE}?W${'(?![\\p{L}\\d])'})`,
    'gu'
  ),
};

/** What is wrong in a text, with some words around it. */
export function looseNumbers(text: string, lang: 'nl' | 'en'): string[] {
  return [BARE, SPACED, EUROS, WRONG[lang]].flatMap(re =>
    [...text.matchAll(re)].map(m =>
      text
        .slice(Math.max(0, m.index - 30), m.index + m[0].length + 12)
        .replace(/\s+/g, ' ')
    )
  );
}

/** How many numbers a text has with a sign between the thousands. */
export const signedNumbers = (text: string): number =>
  [...text.matchAll(/(?<![\d.,])[1-9]\d{0,2}(?:[.,]\d{3})+(?!\d)/g)].length;
