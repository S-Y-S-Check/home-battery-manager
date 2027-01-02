import { messageHead } from '../app-name';
import { decimalText } from './amount';
import { wText } from './group-guard';
import type { PlanSummaryInput } from './messages';
import {
  minutesOf,
  type Rest,
  type ShortDay,
  type ShortDays,
  type Stretch,
} from './plan-short';
import { pick, type TextLang } from './text-lang';

/**
 * The words of a plan in stretches (`plan-short.ts`): whole sentences for a
 * busy plan in the plain and the playful tone (`busyPlanText`), and the whole
 * plan message of the short tone (`shortPlanText`), whose words are fixed.
 *
 * Pure: no Homey, no state, no clock.
 */

const two = (n: number): string => String(n).padStart(2, '0');
const clock = (min: number): string =>
  `${two(Math.floor(min / 60))}:${two(min % 60)}`;
const pctText = (soc: number): string => `${Math.round(soc)} %`;
const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** From when to when; `began`: it does so already. */
function whenText(s: Stretch, began: boolean, lang: TextLang): string {
  const from = clock(s.from);
  const to = clock(s.to);
  if (s.from === 0 && s.to === 1440 && s.does !== 'charge')
    return pick(lang, 'de hele dag', 'all day');
  if (began) return pick(lang, `tot ${to}`, `until ${to}`);
  return s.does === 'charge' && s.times > 1
    ? pick(lang, `tussen ${from} en ${to}`, `between ${from} and ${to}`)
    : pick(lang, `van ${from} tot ${to}`, `from ${from} to ${to}`);
}

/** "45 minuten", "3,5 uur", "3 uur en 15 minuten". */
function longText(minutes: number, lang: TextLang): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  const mins = pick(lang, `${m} minuten`, `${m} minutes`);
  if (h === 0) return mins;
  const hours = (n: string): string =>
    pick(lang, `${n} uur`, `${n} ${n === '1' ? 'hour' : 'hours'}`);
  if (m === 0) return hours(String(h));
  if (m === 30) return hours(decimalText(h + 0.5, 1, lang));
  return `${hours(String(h))} ${pick(lang, 'en', 'and')} ${mins}`;
}

/**
 * The night the clock may change (always from the 25th on, at 02:00 or
 * 03:00): the length of what goes over it is not known from its times.
 */
const clockMayChange = (day: string, s: Stretch): boolean =>
  /^(2[5-9]|3[01])-(03|10)$/.test(day) && s.from < 180 && s.to > 120;

const pauseText = (s: Stretch, lang: TextLang): string => {
  const n = s.times - 1;
  if (n === 0) return '';
  return n === 1
    ? pick(lang, ', met een pauze', ', with a pause')
    : pick(lang, `, met ${n} pauzes`, `, with ${n} pauses`);
};

/** The words of one stretch, in the order of either language. */
interface Said {
  /** Dutch: "helpt"; English: "helps the house". */
  verb: string;
  /** Behind it, and behind the time when that comes first. */
  rest: string;
}

function saidOf(s: Stretch, day: string, first: boolean, lang: TextLang): Said {
  const pct = s.soc === null ? null : pctText(s.soc);
  const upTo = pct === null ? '' : pick(lang, `, tot ${pct}`, `, up to ${pct}`);
  const pause = pauseText(s, lang);
  switch (s.does) {
    case 'charge': {
      const often = s.times > 1;
      const long =
        often && !clockMayChange(day, s)
          ? ` (${pick(lang, `samen ${longText(s.minutes, lang)}`, `${longText(s.minutes, lang)} in all`)})`
          : '';
      return {
        verb: pick(
          lang,
          'laadt',
          `charges from the grid${often ? ` ${s.times} times` : ''}`,
          'tankt',
          `fills up from the grid${often ? ` ${s.times} times` : ''}`
        ),
        rest: pick(
          lang,
          ` ${often ? `in ${s.times} keer ` : ''}uit het net${long}${upTo}`,
          `${long}${upTo}`
        ),
      };
    }
    case 'supply': {
      const w = s.w === null ? null : wText(s.w, lang);
      const nl = w === null ? 'een vast vermogen' : `een vaste ${w}`;
      const en = w === null ? 'at a fixed power' : `a steady ${w}`;
      const down =
        pct === null ? '' : pick(lang, `, tot ${pct}`, `, down to ${pct}`);
      return {
        verb: pick(
          lang,
          'levert',
          `supplies ${en}`,
          'schiet',
          w === null ? 'comes to the rescue' : `comes to the rescue with ${en}`
        ),
        rest: pick(
          lang,
          ` ${nl}${pause}${down}`,
          `${pause}${down}`,
          ` te hulp met ${nl}${pause}${down}`
        ),
      };
    }
    case 'sun':
      return {
        verb: pick(
          lang,
          'levert',
          'supplies nothing',
          'houdt',
          'keeps its energy in its pocket'
        ),
        rest: pick(
          lang,
          ` niets; de zon laadt hem bij tot ${pct}`,
          `; the sun tops it up to ${pct}`,
          ` z’n energie op zak; de zon laadt hem bij tot ${pct}`
        ),
      };
    default: {
      const near = first
        ? pick(lang, ' (NOM)', ', keeping the meter near zero', '')
        : '';
      const ends =
        pct === null
          ? ''
          : `${pause === '' && near === '' ? '' : ','} and ends at ${pct}`;
      return {
        verb: pick(
          lang,
          'helpt',
          'helps the house',
          'springt',
          'chips in around the house'
        ),
        rest: pick(
          lang,
          ` het huis${near}${pause}${upTo}`,
          `${near}${pause}${ends}`,
          ` het huis bij waar nodig${pause}${upTo}`
        ),
      };
    }
  }
}

const levelText = (soc: number | null): string =>
  soc === null ? '' : ` (${pctText(soc)})`;

/** A day in which it does nothing at all. */
function idleText(rest: Rest, word: string, lang: TextLang): string {
  const at = levelText(rest.soc);
  return rest.empty
    ? pick(
        lang,
        `${word} levert hij niets: hij staat op zijn minimum${at}.`,
        `${word} it supplies nothing: it is at its minimum${at}.`,
        `${word} doet hij een dutje op zijn minimum${at}.`,
        `${word} it takes a nap at its minimum${at}.`
      )
    : pick(
        lang,
        `${word} bewaart hij zijn lading${at}.`,
        `${word} it holds its charge${at}.`,
        `${word} houdt hij z’n energie op zak${at}.`,
        `${word} it keeps its energy in its pocket${at}.`
      );
}

/** What it does after the last stretch of the day. */
function afterText(rest: Rest, lang: TextLang): string {
  const at = levelText(rest.soc);
  return rest.empty
    ? pick(
        lang,
        'Daarna levert hij niets meer.',
        'After that it supplies nothing more.',
        'Daarna is de koek op en doet hij een dutje.',
        'After that the cupboard is bare and it takes a nap.'
      )
    : pick(
        lang,
        `Daarna bewaart hij zijn lading${at}.`,
        `After that it holds its charge${at}.`,
        `Daarna houdt hij z’n energie op zak${at}.`,
        `After that it keeps its energy in its pocket${at}.`
      );
}

/** Today and tomorrow with their names, as far as they are told. */
const daysOf = (
  days: ShortDays,
  lang: TextLang
): Array<{ word: string; day: ShortDay; now: boolean }> => [
  ...(days.today === null
    ? []
    : [{ word: pick(lang, 'Vandaag', 'Today'), day: days.today, now: true }]),
  ...(days.tomorrow === null
    ? []
    : [
        {
          word: pick(lang, 'Morgen', 'Tomorrow'),
          day: days.tomorrow,
          now: false,
        },
      ]),
];

/** A busy plan in whole sentences; a day without a plan is left out. */
export function busyPlanText(
  days: ShortDays,
  hm: string,
  lang: TextLang
): string {
  const told = daysOf(days, lang);
  // Self-consumption is explained once.
  const self = told.flatMap(d => d.day.stretches).find(s => s.does === 'self');
  return told
    .flatMap(({ word, day, now }) => {
      const does = day.stretches.map((s, k) => {
        const began = now && k === 0 && s.from <= minutesOf(hm);
        const when = whenText(s, began, lang);
        const { verb, rest } = saidOf(s, day.day, s === self, lang);
        return k > 0
          ? pick(
              lang,
              `${capital(when)} ${verb} hij${rest}.`,
              `${capital(when)} it ${verb}${rest}.`
            )
          : pick(
              lang,
              `${word} ${verb} hij ${when}${rest}.`,
              `${word} it ${verb} ${when}${rest}.`
            );
      });
      if (day.rest === null) return does;
      return does.length === 0
        ? [idleText(day.rest, word, lang)]
        : [...does, afterText(day.rest, lang)];
    })
    .join(' ');
}

/** Where every block stands with its times. */
export const allTimesText = (lang: TextLang): string =>
  pick(
    lang,
    'Alle tijden: in de app bij Vandaag, De dag van je accu.',
    'All times: in the app under Today, Your battery’s day.'
  );

// --- the short tone ----------------------------------------------------------

function shortStretch(
  s: Stretch,
  began: boolean,
  rest: Rest | null,
  lang: TextLang
): string {
  const often = s.times > 1;
  const w = s.w === null ? '' : ` ${wText(s.w, lang)}`;
  const does = {
    charge: pick(
      lang,
      `laadt${often ? ` ${s.times} keer` : ''}`,
      `charges${often ? ` ${s.times} times` : ''}`
    ),
    self: pick(lang, 'helpt het huis', 'helps the house'),
    supply: pick(lang, `levert${w}`, `supplies${w === '' ? ' power' : w}`),
    sun: pick(lang, 'bewaart zijn lading', 'holds its charge'),
  }[s.does];
  const start = `${does} ${whenText(s, began, lang)}`;
  // Such a block can begin at midnight: it holds, and the sun comes later.
  // What follows is holding as well.
  if (s.does === 'sun') {
    const to = pctText(s.soc ?? 0);
    return `${start}${pick(lang, `, met zon tot ${to}`, `, up to ${to} with sun`)}`;
  }
  if (rest !== null) {
    const at = levelText(rest.soc);
    return `${start}${
      rest.empty
        ? pick(lang, `, daarna leeg${at}`, `, then empty${at}`)
        : pick(lang, `, daarna bewaren${at}`, `, then holding${at}`)
    }`;
  }
  if (s.soc === null) return start;
  const pct = pctText(s.soc);
  // Helping the house, the sun can make the charge go up too.
  const en = { charge: 'up to', supply: 'down to', self: 'ending at' }[s.does];
  return `${start}${pick(lang, `, tot ${pct}`, `, ${en} ${pct}`)}`;
}

const shortIdle = (rest: Rest, lang: TextLang): string =>
  `${
    rest.empty
      ? pick(lang, 'leeg', 'empty')
      : pick(lang, 'bewaart zijn lading', 'holds its charge')
  }${levelText(rest.soc)}`;

/** "Zon: vandaag 1,6 kWh, morgen 0,8 kWh." */
function shortSun(i: PlanSummaryInput, lang: TextLang): string {
  const kwh = (v: number): string => `${decimalText(v, 1, lang)} kWh`;
  const sun = i.sunDays?.today ?? null;
  const next = i.withTomorrow ? (i.sunDays?.tomorrowKwh ?? null) : null;
  const parts: string[] = [];
  if (sun !== null) {
    const got = sun.measuredKwh === null ? '' : kwh(sun.measuredKwh);
    const want = kwh(sun.expectedKwh);
    parts.push(
      got === ''
        ? pick(lang, `vandaag ${want} verwacht`, `${want} expected today`)
        : sun.light === true
          ? pick(lang, `vandaag tot nu toe ${got}`, `${got} so far today`)
          : pick(lang, `vandaag ${got}`, `${got} today`)
    );
  }
  if (next !== null)
    parts.push(pick(lang, `morgen ${kwh(next)}`, `${kwh(next)} tomorrow`));
  return parts.length === 0
    ? ''
    : `${pick(lang, 'Zon', 'Sun')}: ${parts.join(', ')}.`;
}

function shortGuess(i: PlanSummaryInput, lang: TextLang): string {
  if (i.guessed !== true) return '';
  return i.guessedToday === true
    ? pick(
        lang,
        'De prijzen van vandaag zijn nog een schatting.',
        'Today’s prices are still an estimate.'
      )
    : pick(
        lang,
        'De prijzen van morgen zijn nog een schatting.',
        'Tomorrow’s prices are still an estimate.'
      );
}

/** Only when the app does not steer: then this plan is not carried out. */
function shortMode(mode: PlanSummaryInput['mode'], lang: TextLang): string {
  if (mode === 'live') return '';
  return mode === 'shadow'
    ? pick(
        lang,
        'De app stuurt de accu niet (Schaduw).',
        'The app does not steer the battery (Shadow).'
      )
    : pick(lang, 'De app staat uit.', 'The app is off.');
}

/** The whole plan message in the short tone. `blocks`: how many it is about. */
export function shortPlanText(
  i: PlanSummaryInput,
  days: ShortDays,
  blocks: number
): string {
  const lang = i.lang ?? 'nl';
  const res = i.res ?? 0;
  const kept =
    res > 0
      ? pick(lang, ` (noodstroom ${res} %)`, ` (backup reserve ${res} %)`)
      : '';
  let told = 0;
  const plan = daysOf(days, lang).map(({ word, day, now }) => {
    const { stretches, rest } = day;
    told += stretches.length + (rest === null ? 0 : 1);
    const said = stretches.map((s, k) => {
      const began = now && k === 0 && s.from <= minutesOf(i.hm);
      const after = k === stretches.length - 1 ? rest : null;
      return shortStretch(s, began, after, lang);
    });
    if (said.length === 0 && rest !== null) said.push(shortIdle(rest, lang));
    return `${word}: ${said.map((s, k) => (k === 0 ? s : capital(s))).join('. ')}.`;
  });
  const parts = [
    i.soc === null
      ? pick(
          lang,
          `Stand van de accu onbekend${kept}.`,
          `Battery level unknown${kept}.`
        )
      : `${pick(lang, 'Accu', 'Battery')} ${pctText(i.soc)}${kept}.`,
    days.today === null
      ? pick(
          lang,
          'Vandaag: niets meer gepland.',
          'Today: nothing more planned.'
        )
      : '',
    ...plan,
    shortGuess(i, lang),
    shortSun(i, lang),
    shortMode(i.mode, lang),
    // Only when something was taken together or left out.
    blocks > told
      ? pick(lang, 'Alle tijden: app, Vandaag.', 'All times: app, Today.')
      : '',
  ];
  return `${messageHead(i.hm, lang)}${parts.filter(Boolean).join(' ')}`;
}
