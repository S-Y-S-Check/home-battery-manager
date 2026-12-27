import { intText } from './amount';
import { localTime } from './planner';
import type { TextLang } from './text-lang';

/**
 * 0.6.10: small words the messages share: names after each other, and a day
 * and a time written out. Pure: no Homey, no clock.
 */

/** "Airco", "Airco en Boiler", "Airco, Boiler en Oven" ("and" in English). */
export function listText(names: readonly string[], lang: TextLang): string {
  if (names.length < 2) return names.join('');
  const last = names[names.length - 1]!;
  return `${names.slice(0, -1).join(', ')} ${lang === 'en' ? 'and' : 'en'} ${last}`;
}

const DAYS: Record<TextLang, readonly string[]> = {
  nl: [
    'zondag',
    'maandag',
    'dinsdag',
    'woensdag',
    'donderdag',
    'vrijdag',
    'zaterdag',
  ],
  en: [
    'Sunday',
    'Monday',
    'Tuesday',
    'Wednesday',
    'Thursday',
    'Friday',
    'Saturday',
  ],
};
const SHORT: Record<TextLang, readonly string[]> = {
  nl: ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'],
  en: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
};

/** "zondag 27-12" / "Sunday 27-12" from "2026-12-27". */
export function longDay(date: string, lang: TextLang): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  // Noon of that date in UTC: `localTime` names the day.
  const { wd } = localTime(Date.parse(`${date}T12:00:00Z`), 'UTC');
  return `${DAYS[lang][SHORT.en.indexOf(wd)] ?? wd} ${m[3]}-${m[2]}`;
}

/** "zondag 27-12 om 20:00" / "Sunday 27-12 at 20:00", in the time zone. */
export function longWhen(ms: number, zone: string, lang: TextLang): string {
  const L = localTime(ms, zone);
  return `${longDay(L.date, lang)} ${lang === 'en' ? 'at' : 'om'} ${L.hm}`;
}

/**
 * The short form of the page and the flow cards ("zo 27-12 20:00", `awayWhen`)
 * as a sentence wants it: "zondag 27-12 om 20:00". Anything else as it is.
 */
export function spellOut(short: string, lang: TextLang): string {
  const m = /^(\S+) (\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(short);
  const wd = m === null ? -1 : SHORT[lang].indexOf(m[1]!);
  return m === null || wd < 0
    ? short
    : `${DAYS[lang][wd]!} ${m[2]} ${lang === 'en' ? 'at' : 'om'} ${m[3]}`;
}

/** Watts with a real minus: "780 W", "−300 W". */
export const wattText = (w: number, lang: TextLang): string =>
  `${intText(w, lang)} W`.replace('-', '−');
