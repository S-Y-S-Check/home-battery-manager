/**
 * 0.6.0: how the app words a number of quarters and the place of a price
 * in the day, in one place. The owner could not read "35 kwartieren vast"
 * or "plek 76 van 96": the first is a duration, the second a rank that
 * does not say which way it counts.
 *  - A duration is said in hours and minutes ("8 u 45 min"), never as a
 *    number of quarters.
 *  - The place of a price is said as what it means: how many of the
 *    quarters of today are cheaper ("75 van de 96 kwartieren vandaag zijn
 *    goedkoper"). Rank 1 = the cheapest, an equal price shares its rank
 *    (price-summary.ts), so rank − 1 is exactly the number of cheaper ones.
 * The settings page cannot load a module: `quartersDur` and `rankWords`
 * there are copies, with the words from the locale (settings.span and
 * settings.prices.rank_*); test/settings/quarter-text-page.test.ts keeps
 * them equal to this file. Pure: no Homey, no clock.
 */

import type { TextLang } from '../ems/text-lang';

const whole = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;

/** "45 min", "2 u", "8 u 45 min" (English: "2 h", "8 h 45 min"). */
export function durText(minutes: number, lang: TextLang = 'nl'): string {
  const min = Math.max(0, whole(minutes) ?? 0);
  const h = Math.floor(min / 60);
  const m = min % 60;
  const u = lang === 'en' ? 'h' : 'u';
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} ${u}` : `${h} ${u} ${m} min`;
}

/** A number of quarters as a duration: 35 → "8 u 45 min". */
export function quartersDur(quarters: number, lang: TextLang = 'nl'): string {
  return durText(Math.max(0, whole(quarters) ?? 0) * 15, lang);
}

/**
 * Prices per hour give 23 to 25 prices a day, prices per quarter 92 to
 * 100: the word follows the number of prices of the day.
 */
export const RANK_HOURS_MAX = 25;

const UNIT: Record<TextLang, Record<'q' | 'h', [string, string]>> = {
  nl: { q: ['kwartier', 'kwartieren'], h: ['uur', 'uren'] },
  en: { q: ['quarter-hour', 'quarter-hours'], h: ['hour', 'hours'] },
};

/**
 * The place of the price now within today, in words. `rank` 1 = the
 * cheapest of `of` prices. 'full' is a clause for a sentence, 'short' fits
 * under a number (a tile, a widget). Null without a usable rank.
 */
export function rankWords(
  rank: unknown,
  of: unknown,
  lang: TextLang = 'nl',
  form: 'full' | 'short' = 'full'
): string | null {
  const r = whole(rank);
  const n = whole(of);
  if (r === null || n === null || n < 1 || r < 1 || r > n) return null;
  const cheaper = r - 1;
  const [one, many] = UNIT[lang][n <= RANK_HOURS_MAX ? 'h' : 'q'];
  if (form === 'short') {
    if (cheaper === 0)
      return lang === 'en'
        ? 'the cheapest of today'
        : 'het goedkoopste van vandaag';
    if (cheaper === n - 1)
      return lang === 'en'
        ? 'the most expensive of today'
        : 'het duurste van vandaag';
    return lang === 'en'
      ? `${cheaper} of ${n} ${many} cheaper`
      : `${cheaper} van ${n} ${many} goedkoper`;
  }
  if (cheaper === 0)
    return lang === 'en'
      ? `no ${one} today is cheaper`
      : `geen ${one} vandaag is goedkoper`;
  if (cheaper === n - 1)
    return lang === 'en'
      ? `all other ${many} today are cheaper`
      : `alle andere ${many} vandaag zijn goedkoper`;
  if (cheaper === 1)
    return lang === 'en'
      ? `1 of today's ${n} ${many} is cheaper`
      : `1 van de ${n} ${many} vandaag is goedkoper`;
  return lang === 'en'
    ? `${cheaper} of today's ${n} ${many} are cheaper`
    : `${cheaper} van de ${n} ${many} vandaag zijn goedkoper`;
}
