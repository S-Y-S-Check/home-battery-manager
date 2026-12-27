/**
 * 0.6.9: when may a sum of days be a verdict? One day says little: a day
 * with a large price difference earns, a flat one costs the stand-by. So
 * tab Prijzen en kosten gave a green "€ 0,29 goedkoper" after one day, and
 * a green "€ 0,01 goedkoper" over three. These are the only numbers for it:
 *  - the app against the steering of that day: 5 full days, the same as the
 *    check "Genoeg dagen" (lib/ems/steering.ts) and the step on Overzicht
 *    (start-steps.ts);
 *  - every other sum (against no battery, against the grid, "perfect"): 3;
 *  - a strategy (worked out afterwards): 3, and at least € 0,02 per day,
 *    else it is as good as the same.
 * Before that the page and the widget give the facts in a neutral colour,
 * with "Nog te vroeg". A single day (the rows per day, "Gisteren") is a
 * measured fact, no verdict: it keeps its colour without a minimum.
 *
 * The settings page has the same function in its own script (`verdictOf`;
 * plain ES5, no build step): test/settings/verdict-page.test.ts sets them
 * beside each other. Pure: no Homey, no clock.
 */

export type VerdictKind = 'steering' | 'sum' | 'strategy';

/** This many full days before the sum is a verdict. */
export const VERDICT_DAYS: Readonly<Record<VerdictKind, number>> = {
  steering: 5,
  sum: 3,
  strategy: 3,
};
/** A strategy that differs less than this per day (€) is "as good as same". */
export const VERDICT_DAY_EUR = 0.02;
/** Within half a cent the amounts read the same. */
export const VERDICT_SAME_EUR = 0.005;

export interface Verdict {
  /** Too few days: the facts, no colour. */
  early: boolean;
  /** 'near': only for a strategy, less than € 0,02 per day. */
  word: 'cheaper' | 'dearer' | 'same' | 'near';
  /** Green, red, or no colour. */
  cls: 'ok' | 'bad' | null;
}

/** `diff` = € against what it is compared with, below 0 = cheaper. */
export function verdictOf(
  kind: VerdictKind,
  diff: number,
  days: number
): Verdict {
  const early = !(days >= VERDICT_DAYS[kind]);
  const word =
    diff < -VERDICT_SAME_EUR
      ? 'cheaper'
      : diff > VERDICT_SAME_EUR
        ? 'dearer'
        : 'same';
  if (early || word === 'same') return { early, word, cls: null };
  if (kind === 'strategy' && Math.abs(diff) / days < VERDICT_DAY_EUR - 1e-9) {
    return { early, word: 'near', cls: null };
  }
  return { early, word, cls: word === 'cheaper' ? 'ok' : 'bad' };
}
