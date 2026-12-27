import { messageHead } from '../app-name';
import { intText } from './amount';
import { localTime } from './planner';
import { pick, textLang, type TextLang } from './text-lang';
import { longDay, spellOut } from './words';

/**
 * 0.5.6: the sentences of "Niet thuis" the app itself makes (the
 * messages of kind 'away', the tags of the flow cards and the line on the
 * page), in Dutch and English. Pure: no Homey, no clock.
 */

// 0.5.8: the same two languages as every message (text-lang.ts).
export type AwayLang = TextLang;

/** Homey's language as one of the two the app writes. */
export const awayLang = textLang;

const WD_NL: Record<string, string> = {
  Mon: 'ma',
  Tue: 'di',
  Wed: 'wo',
  Thu: 'do',
  Fri: 'vr',
  Sat: 'za',
  Sun: 'zo',
};

const wd = (short: string, lang: AwayLang): string =>
  lang === 'nl' ? (WD_NL[short] ?? short) : short;

/** "zo 27-12 20:00" / "Sun 27-12 20:00", in the time zone of the Homey. */
export function awayWhen(ms: number, timeZone: string, lang: AwayLang): string {
  const L = localTime(ms, timeZone);
  return `${wd(L.wd, lang)} ${L.date.slice(8, 10)}-${L.date.slice(5, 7)} ${L.hm}`;
}

/** "za 19-12" / "Sat 19-12" from "2026-12-19". */
export function awayDay(date: string, lang: AwayLang): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const day = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).getUTCDay();
  return `${wd(names[day]!, lang)} ${m[3]}-${m[2]}`;
}

const watt = (w: number, lang: AwayLang): string => `${intText(w, lang)} W`;

/** "tot zondag 27-12 om 20:00"; `untilText` as `awayWhen` gives it. */
const untilWords = (untilText: string, lang: AwayLang): string =>
  `${pick(lang, 'tot', 'until')} ${spellOut(untilText, lang)}`;

/**
 * The line on Overzicht and above the plan: on now ("Niet thuis tot zo
 * 27-12 20:00"), or a period that has not begun yet.
 */
export function awayStatusText(
  d: { on: boolean; fromText: string; untilText: string | null },
  lang: AwayLang
): string {
  if (lang === 'nl') {
    if (!d.on) {
      return d.untilText === null
        ? `Niet thuis vanaf ${d.fromText}`
        : `Niet thuis van ${d.fromText} tot ${d.untilText}`;
    }
    return d.untilText === null
      ? 'Niet thuis (tot je het uitzet)'
      : `Niet thuis tot ${d.untilText}`;
  }
  if (!d.on) {
    return d.untilText === null
      ? `Not at home from ${d.fromText}`
      : `Not at home from ${d.fromText} until ${d.untilText}`;
  }
  return d.untilText === null
    ? 'Not at home (until you switch it off)'
    : `Not at home until ${d.untilText}`;
}

/** Switched on by a flow or at the planned time. */
export function awayStartedText(
  d: { untilText: string | null; w: number | null },
  lang: AwayLang
): string {
  const until =
    d.untilText === null
      ? pick(lang, 'tot je het uitzet', 'until you switch it off')
      : untilWords(d.untilText, lang);
  const w = d.w === null ? null : watt(d.w, lang);
  return `${messageHead(null, lang)}${pick(
    lang,
    `Niet thuis staat aan ${until}.${w === null ? '' : ` De app rekent zolang met een verbruik van ${w}.`}`,
    `Not at home is on ${until}.${w === null ? '' : ` Until then the app assumes the house uses ${w}.`}`,
    `Tot gauw! Niet thuis staat aan ${until}. De app houdt het plan in de gaten${w === null ? '' : ` en rekent zolang met een verbruik van ${w}`}. 🧳`,
    `See you soon! Not at home is on ${until}. The app keeps an eye on the plan${w === null ? '' : ` and assumes the house uses ${w} until then`}. 🧳`
  )}`;
}

/** Switched off by a flow or at the agreed time. */
export function awayEndedText(_d: object, lang: AwayLang): string {
  return `${messageHead(null, lang)}${pick(
    lang,
    'Niet thuis staat uit. De app rekent weer met je gewone verbruik.',
    'Not at home is off. The app assumes your usual consumption again.',
    'Welkom thuis! Niet thuis staat uit en de app rekent weer met je gewone verbruik. 🏠',
    'Welcome home! Not at home is off and the app assumes your usual consumption again. 🏠'
  )}`;
}

/** A finished day that looked like always-on use only. */
export function emptyHintText(
  d: { date: string; meanW: number; yesterday: boolean },
  lang: AwayLang
): string {
  const day = longDay(d.date, lang);
  const w = watt(d.meanW, lang);
  const [nl, en] = d.yesterday
    ? [`Gisteren (${day})`, `Yesterday (${day})`]
    : [`Op ${day}`, `On ${day}`];
  const nlFun = d.yesterday ? `gisteren (${day})` : `op ${day}`;
  return `${messageHead(null, lang)}${pick(
    lang,
    `${nl} leek er niemand thuis: het huis bleef de hele dag rond ${w}. Was je weg? Geef het aan op tab Sturing, dan leert de app niet van die dag.`,
    `${en} nobody seemed to be home: the house stayed around ${w} all day. Were you away? Say so on the Steering tab, then the app does not learn from that day.`,
    `Het was ${nlFun} muisstil in huis: de hele dag rond ${w}. Was je weg? Geef het aan op tab Sturing, dan denkt de app niet dat je altijd zo zuinig bent. 🏠`,
    `${en} the house was as quiet as a mouse: around ${w} all day. Were you away? Say so on the Steering tab, or the app will think you are always this thrifty. 🏠`
  )}`;
}

/** 0.7.2: a finished day on which the house used nothing at all. */
export function deadMeterText(
  d: { date: string; meanW: number; yesterday: boolean },
  lang: AwayLang
): string {
  const day = longDay(d.date, lang);
  const w = watt(d.meanW, lang);
  const [nl, en] = d.yesterday
    ? [`gisteren (${day})`, `yesterday (${day})`]
    : [`op ${day}`, `on ${day}`];
  return `${messageHead(null, lang)}${pick(
    lang,
    `Volgens je meters gebruikte het huis ${nl} niets: de hele dag rond ${w}. Waarschijnlijk meet je netmeter niets, en dan klopt het plan niet. Kies bij Instellen, Meters en zon een meter die het hele huis meet, zoals een P1-meter.`,
    `According to your meters the house used nothing ${en}: around ${w} all day. Your grid meter probably measures nothing, and then the plan is not right. Under Set up, Meters and sun choose a meter that measures the whole house, such as a P1 meter.`
  )}`;
}

/** Someone seems home while Not at home is still on. */
export function backHomeText(
  d: { houseW: number; untilText: string | null },
  lang: AwayLang
): string {
  const w = watt(d.houseW, lang);
  const until = d.untilText === null ? null : untilWords(d.untilText, lang);
  return `${messageHead(null, lang)}${pick(
    lang,
    `Ben je weer thuis? Het huis gebruikt al een uur ± ${w}, maar Niet thuis staat ${until === null ? 'nog aan' : `aan ${until}`}. Ben je terug, zet het dan uit op tab Sturing.`,
    `Are you home again? The house has been using ± ${w} for an hour, but Not at home is ${until === null ? 'still on' : `on ${until}`}. If you are back, switch it off on the Steering tab.`,
    `Hé, ben je er weer? Het huis gebruikt al een uur ± ${w}, terwijl Niet thuis nog aanstaat${until === null ? '' : ` ${until}`}. Ben je terug, zet het dan uit op tab Sturing. 🏠`,
    `Hey, is that you? The house has been using ± ${w} for an hour, while Not at home is still on${until === null ? '' : ` ${until}`}. If you are back, switch it off on the Steering tab. 🏠`
  )}`;
}
