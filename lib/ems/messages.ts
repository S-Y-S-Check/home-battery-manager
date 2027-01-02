import { messageHead } from '../app-name';
import { decodeValidUntil } from '../diag/control-periods';
import { decimalText, euroText } from './amount';
import type { EvalDay } from './evaluate';
import { wText } from './group-guard';
import { completeDay, WHOLE_DAY_QUARTERS } from './steering';
import { jokeOnce, type JokesSaid } from './joke-once';
import { MANY_BLOCKS, shortDays, toldBlocks } from './plan-short';
import { allTimesText, busyPlanText, shortPlanText } from './plan-short-text';
import { inPlain, pick, textTone, toned, type TextLang } from './text-lang';
import { usualWords, type Tell } from './wording';
import type { Slot } from './wordings';
import { addDays } from '../roles/battery-periods';
import {
  isoWeek,
  prevWeek,
  weekAt,
  type WeekSpan,
  type WeekStart,
} from '../week';

/**
 * 0.4.6: the app's messages, per kind, on
 * Homey's timeline and/or through the flow card "A message of the app" (a
 * push message needs the user's own flow: an app cannot push).
 * Chosen on the tab Meldingen.
 *
 * Kinds: the plan in plain sentences (as the script ems-summary, at chosen
 * hours), a day report, after each week a week report (what a kWh cost) and
 * on 1 January the year overview (0.4.29; with the week report),
 * the steering while live, problems, and the start notice (0.2.8).
 *
 * Pure: no Homey, no clock, no I/O. 0.5.8: each text in Dutch or
 * English (`lang`, optional; Dutch when left out). 0.6.10: and in two tones
 * (text-lang.ts); a playful message has one emoji, its parts have none.
 */

export type MessageKind =
  | 'plan'
  | 'day'
  | 'week'
  | 'steer'
  | 'problem'
  | 'start'
  // 0.4.7: the big consumers: what to set ready for the night or the day.
  | 'advice'
  // 0.4.16: a run of a device that can wait is done.
  | 'done'
  // 0.4.17: the group of the battery overloaded or out.
  | 'group'
  // 0.5.0: the app switched to another grid meter, or back.
  | 'meter'
  // 0.5.6: Not at home went on or off, or a hint about it.
  | 'away'
  // P20: a device stopped reporting ("Stekker meet niet meer").
  | 'stale'
  // P20: a new plug appeared in Homey.
  | 'newplug'
  // 0.6.10: the weather, when it matters to the battery (weather-own.ts).
  | 'weather';

export const MESSAGE_KINDS: readonly MessageKind[] = [
  'plan',
  'day',
  'week',
  'steer',
  'problem',
  'start',
  'advice',
  'done',
  'group',
  'meter',
  'away',
  'stale',
  'newplug',
  'weather',
];

export const NOTIFY_KEY = 'notifySettings';

export interface KindSettings {
  timeline: boolean;
  flow: boolean;
}

export interface NotifySettings {
  kinds: Record<MessageKind, KindSettings>;
  /** Local hours of the plan summary (0–23), e.g. [8, 20]. */
  planHours: number[];
  /** Local hour of the day report (and of the week report after a week). */
  reportHour: number;
  /**
   * P20: the kind 'stale' also for plugs without a role and not on the
   * battery's group (off by default: those are told on the page only).
   * Absent in settings saved before P20: then false.
   */
  staleAll: boolean;
}

/**
 * Defaults: the plan summary off while the EMS scripts send theirs
 * (ems-summary, 08/12/16/20); reports, steering, problems and the start
 * notice on the timeline; problems also on the flow card.
 */
export const DEFAULT_NOTIFY: NotifySettings = {
  kinds: {
    plan: { timeline: false, flow: false },
    day: { timeline: true, flow: false },
    week: { timeline: true, flow: false },
    steer: { timeline: true, flow: false },
    problem: { timeline: true, flow: true },
    start: { timeline: true, flow: false },
    advice: { timeline: false, flow: false },
    done: { timeline: true, flow: false },
    // 0.4.17: a safety message, also on the flow card (push).
    group: { timeline: true, flow: true },
    // 0.5.0: rare (a meter that fails); on the timeline.
    meter: { timeline: true, flow: false },
    // 0.5.6: at most one hint a day; on the timeline.
    away: { timeline: true, flow: false },
    // P20: once per device per episode; once per new plug.
    stale: { timeline: true, flow: false },
    newplug: { timeline: true, flow: false },
    // 0.6.10: at most two a day; on the timeline.
    weather: { timeline: true, flow: false },
  },
  planHours: [8, 20],
  reportHour: 7,
  staleAll: false,
};

const hourOk = (x: unknown): x is number =>
  typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 23;

/** Only well-formed settings; anything else is the default. */
export function readNotify(raw: unknown): NotifySettings {
  const out: NotifySettings = {
    kinds: { ...DEFAULT_NOTIFY.kinds },
    planHours: [...DEFAULT_NOTIFY.planHours],
    reportHour: DEFAULT_NOTIFY.reportHour,
    staleAll: DEFAULT_NOTIFY.staleAll,
  };
  if (typeof raw !== 'object' || raw === null) return out;
  const r = raw as {
    kinds?: unknown;
    planHours?: unknown;
    reportHour?: unknown;
    staleAll?: unknown;
  };
  if (typeof r.kinds === 'object' && r.kinds !== null) {
    for (const k of MESSAGE_KINDS) {
      const v = (r.kinds as Record<string, unknown>)[k];
      if (typeof v !== 'object' || v === null) continue;
      const { timeline, flow } = v as Record<string, unknown>;
      out.kinds[k] = {
        timeline:
          typeof timeline === 'boolean' ? timeline : out.kinds[k].timeline,
        flow: typeof flow === 'boolean' ? flow : out.kinds[k].flow,
      };
    }
  }
  if (Array.isArray(r.planHours)) {
    out.planHours = [...new Set(r.planHours.filter(hourOk))].sort(
      (a, b) => a - b
    );
  }
  if (hourOk(r.reportHour)) out.reportHour = r.reportHour;
  if (typeof r.staleAll === 'boolean') out.staleAll = r.staleAll;
  return out;
}

// --- texts ------------------------------------------------------------------

// 0.6.9: a point in English (was a comma there too).
const eur = (v: number, d: number, lang: TextLang): string =>
  euroText(v, d, lang);
const kwh1 = (v: number, lang: TextLang): string =>
  `${decimalText(v, 1, lang)} kWh`;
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
const upperFirst = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

/** 0.6.10: "donderdag" or "Thursday" of "2026-12-10"; null for no date. */
export const weekdayName = (date: string, lang: TextLang): string | null =>
  /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? DAYS[lang][new Date(`${date}T00:00:00Z`).getUTCDay()]!
    : null;

/** "10-12" from "2026-12-10". */
const dayMonth = (date: string): string =>
  `${date.slice(8, 10)}-${date.slice(5, 7)}`;

/** "do 10-12" (or "Thu 10-12") from "2026-12-10". */
export function dayText(date: string, lang: TextLang = 'nl'): string {
  const day = weekdayName(date, lang);
  return day === null
    ? date
    : `${day.slice(0, lang === 'en' ? 3 : 2)} ${dayMonth(date)}`;
}

/** 0.6.10: "donderdag 10-12" (or "Thursday 10-12"), for in a sentence. */
export function dayWords(date: string, lang: TextLang = 'nl'): string {
  const day = weekdayName(date, lang);
  return day === null ? date : `${day} ${dayMonth(date)}`;
}

/**
 * 0.4.27: the fifth part of a plan block, "c1100x4": the group
 * of the battery holds charging back in 4 quarters, at the lowest to
 * 1 100 W. Null when there is none (also in every older record). "p1450x8":
 * the same for the user's own limit (Peak shaving), as the last part.
 */
export function blockCap(
  part: string | undefined,
  mark: 'c' | 'p' = 'c'
): { w: number; n: number } | null {
  const m = new RegExp(`^${mark}(\\d+)x(\\d+)$`).exec(part ?? '');
  return m ? { w: Number(m[1]), n: Number(m[2]) } : null;
}

/**
 * 0.6.10: the kinds by the names they have on tab Meldingen
 * (settings.notify.kind_* in the locales; a test holds them together).
 */
export const KIND_NAMES: Record<MessageKind, readonly [string, string]> = {
  plan: ['Het plan in woorden', 'The plan in words'],
  day: ['Dagrapport', 'Day report'],
  week: ['Weekrapport', 'Week report'],
  steer: ['Sturing', 'Steering'],
  problem: ['Problemen', 'Problems'],
  start: ['Start', 'Start'],
  advice: ['Advies grootverbruikers', 'Big consumer advice'],
  done: ['Beurt klaar', 'Run done'],
  group: ['Groep van de accu', 'Circuit of the battery'],
  meter: ['Netmeter gewisseld', 'Grid meter switched'],
  away: ['Niet thuis', 'Not at home'],
  stale: ['Stekker meet niet meer', 'Plug gives no reading any more'],
  newplug: ['Nieuwe stekker', 'New plug'],
  weather: ['Weer', 'Weather'],
};

/**
 * 0.5.8: the message of the button "send a test message" on the tab
 * Meldingen, in Dutch or English.
 */
export function testMessageText(
  kind: MessageKind,
  hm: string,
  lang: TextLang = 'nl'
): string {
  const [nl, en] = KIND_NAMES[kind];
  return `${messageHead(null, lang)}${pick(
    lang,
    `Proefmelding “${nl}” om ${hm}: zo komt een melding van deze soort binnen.`,
    `Test message “${en}” at ${hm}: this is how a message of this kind arrives.`,
    `Test, test, één twee… Dit is proefmelding “${nl}” van ${hm}. Zo komen deze meldingen straks bij je binnen. 📣`,
    `Testing, testing, one two… This is test message “${en}” from ${hm}. That’s how these will land from now on. 📣`
  )}`;
}

/** 0.6.10: for how long of a charge something holds: "Een uur daarvan". */
function capTime(quarters: number, lang: TextLang): string {
  const h = Math.floor(quarters / 4);
  const min = (quarters % 4) * 15;
  const parts = [
    ...(h > 0
      ? [pick(lang, `${h} uur`, `${h} ${h === 1 ? 'hour' : 'hours'}`)]
      : []),
    ...(min > 0 ? [pick(lang, `${min} minuten`, `${min} minutes`)] : []),
  ].join(pick(lang, ' en ', ' and '));
  const one = quarters === 4;
  return pick(
    lang,
    `${one ? 'Een uur' : parts} daarvan`,
    `For ${one ? 'an hour' : parts} of that`,
    one ? 'Een uurtje' : parts,
    `For ${one ? 'an hour' : parts}`
  );
}

/** Where a block stands in the message (0.6.10). */
export interface BlockPlace {
  /** Not the first block of its day: "hij" and no longer "de accu". */
  later?: boolean;
  /** Self-consumption was explained already in this message. */
  lineSaid?: boolean;
  /** 0.6.11: other words the next time, in the playful tone. */
  tell?: Tell;
}

/**
 * One plan block ("dd-mm hh:mm-hh:mm ACTION soc% c1100x4") in words, without
 * the point at the end. `line`: it explained self-consumption.
 * P20 (question A): min = the lower limit (%); a self-consumption block
 * that starts and stays at it (within 1 %) is the battery standing empty,
 * not self-consumption.
 */
export function blockWords(
  block: string,
  res: number | null,
  prevSoc: number | null,
  lang: TextLang = 'nl',
  min: number | null = null,
  place: BlockPlace = {}
): { day: string; text: string; soc: number | null; line?: true } | null {
  const p = block.split(' ');
  if (p.length < 3) return null;
  const [day, span, a] = p as [string, string, string];
  const at = p.length > 3 ? parseFloat(p[3]!) : NaN;
  const soc = Number.isFinite(at) ? at : null;
  const [from = '', to = ''] = span.split('-');
  const when =
    from === '00:00' && to === '00:00'
      ? pick(lang, 'De hele dag', 'All day')
      : `${from}–${to === '00:00' ? '24:00' : to}`;
  const later = place.later === true;
  const he = later ? 'hij' : 'de accu';
  const it = later ? 'it' : 'the battery';
  const pct = soc === null ? '' : `${Math.round(soc)} %`;
  /** A part with the charge at the end; without one it is left out. */
  const end = (text: string): string => (soc === null ? '' : text);
  const say = (
    nl: string,
    en: string,
    nlFun: string,
    enFun: string,
    /** 0.6.11: only the playful words turn; the plain plan is a list. */
    slot?: Slot,
    values: Record<string, string> = {}
  ): { day: string; text: string; soc: number | null } => {
    const usual = pick(lang, nl, en, nlFun, enFun);
    const words =
      slot === undefined || textTone() !== 'fun'
        ? usual
        : (place.tell ?? usualWords)(slot, lang, usual, { he, it, ...values });
    return { day, text: `${when} ${words}`, soc };
  };

  const g = /^G(\d+)$/.exec(a);
  // 0.6.9: a full battery is not charging (`plan-show.ts`).
  if (g && p.at(-1) === 'f') {
    return say(
      `is ${he} vol; het huis gebruikt stroom uit het net`,
      `${it} is full; the house uses power from the grid`,
      `zit ${he} bomvol en hoeft hij even niets; het huis gebruikt stroom uit het net`,
      `${it} is full to the brim and can ${later ? 'take it easy' : 'put its feet up'}; the house uses power from the grid`,
      'block.full'
    );
  }
  if (g) {
    const w = wText(Number(g[1]), lang);
    const upTo = end(pick(lang, `, tot ${pct}`, `, up to ${pct}`));
    const own = blockCap(p[4]) === null;
    const cap = blockCap(p[4]) ?? blockCap(p.at(-1), 'p');
    let less = '';
    if (cap !== null) {
      const time = capTime(cap.n, lang);
      const low = wText(cap.w, lang);
      const why = own
        ? pick(
            lang,
            ', om onder jouw grens te blijven (Pieken afvlakken)',
            ', to stay under your own limit (Peak shaving)',
            ', want hij houdt zich netjes aan jouw grens (Pieken afvlakken)',
            ', because it sticks to your limit (Peak shaving)'
          )
        : pick(
            lang,
            ', om de groep in de meterkast te sparen',
            ', to spare the circuit in the fuse box',
            cap.w > 0
              ? ', zodat de groep in de meterkast het uithoudt'
              : ', zodat de groep in de meterkast niet uit z’n voegen barst',
            cap.w > 0
              ? ', so the circuit in the fuse box can keep up'
              : ', so the circuit in the fuse box doesn’t burst at the seams'
          );
      less =
        cap.w > 0
          ? pick(
              lang,
              `. ${time} laadt hij langzamer, op zijn laagst ${low}${why}`,
              `. ${time} it charges more slowly, down to ${low}${why}`,
              `. ${time} doet hij rustiger aan (op zijn laagst ${low})${why}`,
              `. ${time} it takes things easy (down to ${low})${why}`
            )
          : pick(
              lang,
              `. ${time} stopt hij soms even${why}`,
              `. ${time} it stops now and then${why}`,
              `. ${time} neemt hij af en toe een korte pauze${why}`,
              `. ${time} it takes a little breather now and then${why}`
            );
    }
    return say(
      `laadt ${he} met ${w} uit het net${upTo}${less}`,
      `${it} charges from the grid at ${w}${upTo}${less}`,
      `snoept ${he} ${w} uit het net${upTo}${less}`,
      `${it} nibbles ${w} from the grid${upTo}${less}`,
      'block.charge',
      { w, upto: `${upTo}${less}` }
    );
  }
  const d = /^D(\d+)$/.exec(a);
  if (d) {
    const w = wText(Number(d[1]), lang);
    const downTo = end(pick(lang, `, tot ${pct}`, `, down to ${pct}`));
    return say(
      `levert ${he} ${w}${downTo}`,
      `${it} supplies ${w}${downTo}`,
      `schiet ${he} te hulp met ${w}${downTo}`,
      `${it} comes to the rescue with ${w}${downTo}`,
      'block.supply',
      { w, downto: downTo }
    );
  }
  if (a === 'SELF') {
    const empty =
      min !== null &&
      prevSoc !== null &&
      soc !== null &&
      prevSoc <= min + 1 &&
      soc <= min + 1;
    if (empty) {
      return say(
        `staat ${he} op zijn minimum (${min} %); het huis gebruikt stroom uit het net`,
        `${it} is at its minimum (${min} %); the house uses power from the grid`,
        `doet ${he} een dutje op zijn minimum (${min} %); het huis haalt zijn stroom dan uit het net`,
        `${it} takes a nap at its minimum (${min} %); the house gets its power from the grid`
      );
    }
    const ends = end(pick(lang, ` (eindstand ${pct})`, ` (ends at ${pct})`));
    const again = place.lineSaid === true;
    return {
      ...say(
        `helpt ${he} het huis (NOM)${end(` en eindigt op ${pct}`)}`,
        soc === null
          ? `${it} helps the house and keeps the meter near zero`
          : `${it} helps the house, keeps the meter near zero and ends at ${pct}`,
        again
          ? `springt ${he} weer bij waar nodig${ends}`
          : later
            ? `springt hij bij waar nodig voor een recht 0-lijntje${ends}`
            : `springt de accu bij waar nodig om een recht lijntje rond de 0 W te houden${ends}`,
        again
          ? `${it} chips in again where needed${ends}`
          : later
            ? `it chips in where needed for a nice flat zero line${ends}`
            : `the battery chips in where needed to keep a nice flat line around 0 W${ends}`,
        again ? 'block.self_again' : 'block.self_first',
        { end: ends }
      ),
      line: true,
    };
  }
  if (a === 'HOLD') {
    const level = end(pick(lang, ` (stand ${pct})`, ` (level ${pct})`));
    const sun = soc !== null && prevSoc !== null && soc >= prevSoc + 1;
    // Well under the reserve (self-consumption leaves it alone) it is no
    // reserve that is kept: "20 % (stand 10 %)" would not be true.
    if (res !== null && soc !== null && soc <= res + 3 && soc >= res - 2) {
      return sun
        ? say(
            `bewaart ${he} zijn noodstroomreserve van ${res} %; de zon laadt hem bij tot ${pct}`,
            `${it} keeps its backup reserve of ${res} %; the sun tops it up to ${pct}`,
            `bewaart ${he} zijn ${res} % noodstroom en laat hij zich door de zon bijvullen tot ${pct}`,
            `${it} keeps its ${res} % backup power and lets the sun top it up to ${pct}`
          )
        : say(
            `bewaart ${he} zijn noodstroomreserve van ${res} % en levert niets${level}`,
            `${it} keeps its backup reserve of ${res} % and supplies nothing${level}`,
            `blijft ${he} van zijn ${res} % noodstroom af${level}`,
            `${it} keeps its paws off the ${res} % backup power${level}`,
            'block.reserve',
            { res: String(res), level }
          );
    }
    return sun
      ? say(
          `levert ${he} niets; de zon laadt hem bij tot ${pct}`,
          `${it} supplies nothing; the sun tops it up to ${pct}`,
          later
            ? `rust hij uit en tankt hij zon tot ${pct}`
            : `rust de accu en tankt hij zon tot ${pct}`,
          `${it} puts its feet up and soaks up the sun to ${pct}`,
          'block.sun',
          { pct }
        )
      : say(
          `bewaart ${he} zijn lading en levert niets${level}`,
          `${it} holds its charge and supplies nothing${level}`,
          `houdt ${he} z’n energie even op zak${level}`,
          `${it} keeps its energy in its pocket for a while${level}`,
          'block.hold',
          { level }
        );
  }
  const ends = end(pick(lang, `, eindstand ${pct}`, `, ends at ${pct}`));
  return say(
    `een onbekende stap (${a})${ends}`,
    `an unknown step (${a})${ends}`,
    `doet ${he} iets wat de app zelf ook niet kent (${a})${ends}`,
    `${it} does something even the app doesn’t recognise (${a})${ends}`
  );
}

/**
 * 0.4.28: the action per quarter, by "dd-mm" and the minute of the
 * day, from the blocks of a run record.
 */
function quarterActions(blocks: string): Map<string, string> {
  const out = new Map<string, string>();
  const minutes = (hm: string | undefined): number => {
    const m = /^(\d{2}):(\d{2})$/.exec(hm ?? '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  };
  for (const b of blocks.split(' · ')) {
    const [day, span = '', a] = b.split(' ');
    const [from, to] = span.split('-').map(minutes);
    if (a === undefined || from === undefined || to === undefined) continue;
    const end = to === 0 ? 1440 : to; // up to midnight
    for (let m = from; m < end; m += 15) out.set(`${day} ${m}`, a);
  }
  return out;
}

/**
 * 0.4.28: did the plan change since the previous summary? Only the
 * quarters both plans have count (each starts at its own running quarter,
 * and the prices of tomorrow only make it longer), and only what the battery
 * does in them: another expected charge is the same plan.
 */
export function planChanged(previous: string, current: string): boolean {
  const before = quarterActions(previous);
  for (const [quarter, a] of quarterActions(current)) {
    const was = before.get(quarter);
    if (was !== undefined && was !== a) return true;
  }
  return false;
}

/**
 * 0.4.28: when the previous summary was sent, in words, for after "sinds het
 * bericht van": "20:01", "gisteren om 20:01" or "zondag 13-12 om 20:01". The
 * date is in the key of the hour (`SentState.plan`); without one null, as the
 * time alone could be any day.
 */
export function previousWhen(
  sent: SentState,
  date: string,
  lang: TextLang = 'nl'
): string | null {
  const day = /^\d{4}-\d{2}-\d{2}(?= )/.exec(String(sent.plan ?? ''))?.[0];
  if (day === undefined || !sent.planHm) return null;
  if (day === date) return sent.planHm;
  const evening = sent.planHm >= '18:00';
  const which =
    day === addDays(date, -1)
      ? pick(
          lang,
          'gisteren',
          'yesterday',
          evening ? 'gisteravond' : undefined,
          evening ? 'last night' : undefined
        )
      : dayWords(day, lang);
  return `${which} ${pick(lang, 'om', 'at')} ${sent.planHm}`;
}

export interface PlanSummaryInput {
  hm: string; // local time now, "08:02"
  today: string; // "dd-mm" of today, as in the blocks
  soc: number | null;
  res: number | null;
  blocks: string; // the run record's blocks
  /** The blocks of the previous summary, to say the plan changed. */
  previousBlocks: string | null;
  /** When that was, in words (`previousWhen`); null = not known. */
  previousWhen: string | null;
  withTomorrow: boolean;
  mode: 'off' | 'shadow' | 'live';
  /**
   * Morning: the sun expected today; evening: also what was measured.
   * 0.6.10: `light`: the sun is still up, so the day is not over.
   */
  sun?: {
    expectedKwh: number;
    measuredKwh: number | null;
    light?: boolean;
  } | null;
  /**
   * 0.4.7: why the first block that is not self-consumption. 0.6.10: whole
   * sentences, with the question (`planWhy` in reason-tell.ts).
   */
  why?: string | null;
  /** 0.6.10: the same in the plain tone, for a joke told today already. */
  whyPlain?: string | null;
  /** 0.5.8: the language of the text; Dutch when left out. */
  lang?: TextLang;
  /** P20: the lower limit (%), for blocks that stand empty at it. */
  min?: number | null;
  /** 0.6.9: the plan counts with prices that are not there yet. */
  guessed?: boolean;
  /** 0.6.10: also those of today are missing, not only tomorrow's. */
  guessedToday?: boolean;
  /** 0.6.10: the jokes told earlier today (`joke-once.ts`). */
  jokes?: JokesSaid;
  /** 0.6.11: other words the next time (`wording.ts`). */
  tell?: Tell;
  /**
   * 0.6.10: the one sentence about the weather, with its emoji
   * (`weather-plan.ts`): that is the emoji of the whole message then.
   */
  weather?: string | null;
  /**
   * For the short tone, which has the sun in numbers and no sentence about the
   * weather: the sun of today, also when that sentence has it, and of tomorrow.
   */
  sunDays?: {
    today: PlanSummaryInput['sun'];
    tomorrowKwh: number | null;
  };
}

/** From this charge on, and up to it, the playful text says full and empty. */
const NEARLY_FULL = 95;
const NEARLY_EMPTY = 15;

/** The first sentence of the plan: the charge, and the backup reserve. */
function chargeSentence(
  soc: number | null,
  res: number,
  lang: TextLang,
  tell: Tell
): string {
  if (soc === null) {
    return res > 0
      ? pick(
          lang,
          `De stand van de accu is nu onbekend. De noodstroomreserve is ${res} %.`,
          `The battery level is unknown right now. The backup reserve is ${res} %.`,
          `Hoe vol de accu is, houdt hij nog even voor zich. Het noodstroompotje staat op ${res} %.`,
          `The battery is keeping its level to itself for now. The backup piggy bank is set to ${res} %.`
        )
      : pick(
          lang,
          'De stand van de accu is nu onbekend.',
          'The battery level is unknown right now.',
          'Hoe vol de accu is, houdt hij nog even voor zich.',
          'The battery is keeping its level to itself for now.'
        );
  }
  if (!(res > 0)) {
    const full = soc >= NEARLY_FULL;
    const empty = soc <= NEARLY_EMPTY;
    const usual = pick(
      lang,
      `De accu is ${soc} % vol.`,
      `The battery is ${soc} % full.`,
      full
        ? `De accu zit tot de nok toe vol: ${soc} %.`
        : empty
          ? `De bodem van de accu komt in zicht: ${soc} %.`
          : `De accu heeft nog ${soc} % in de tank.`,
      full
        ? `The battery is filled to the brim: ${soc} %.`
        : empty
          ? `The battery can almost see the bottom: ${soc} %.`
          : `The battery has ${soc} % left in the tank.`
    );
    const slot: Slot =
      textTone() !== 'fun' || (!full && !empty)
        ? 'plan.charge'
        : full
          ? 'plan.charge_full'
          : 'plan.charge_empty';
    return tell(slot, lang, usual, { soc: String(soc) });
  }
  const v = { soc: String(soc), res: String(res) };
  if (soc < res) {
    const usual = pick(
      lang,
      `De accu is ${soc} % vol. Dat is minder dan de ${res} % die voor noodstroom bewaard moet blijven.`,
      `The battery is ${soc} % full. That is less than the ${res} % that should be kept for backup power.`,
      `De accu zit op ${soc} %. Het noodstroompotje hoort ${res} % te hebben en is dus niet helemaal gevuld.`,
      `The battery sits at ${soc} %. The backup piggy bank should hold ${res} %, so it’s running a bit short.`
    );
    return tell('plan.charge_low', lang, usual, v);
  }
  if (soc === res) {
    return pick(
      lang,
      `De accu is ${soc} % vol, precies de noodstroomreserve van ${res} %.`,
      `The battery is ${soc} % full, exactly the backup reserve of ${res} %.`,
      `De accu zit op ${soc} %: precies genoeg voor het noodstroompotje (${res} %).`,
      `The battery sits at ${soc} %: just enough to fill the backup piggy bank (${res} %).`
    );
  }
  const usual = pick(
    lang,
    `De accu is ${soc} % vol; daarvan blijft ${res} % bewaard voor noodstroom.`,
    `The battery is ${soc} % full; ${res} % of that is kept for backup power.`,
    `De accu zit op ${soc} %, waarvan ${res} % in het noodstroompotje.`,
    `The battery sits at ${soc} %, with ${res} % of that in the backup piggy bank.`
  );
  return tell('plan.charge_res', lang, usual, v);
}

/** The sun of today: what is expected, or what of that came. */
function sunSentence(
  sun: NonNullable<PlanSummaryInput['sun']>,
  lang: TextLang,
  tell: Tell
): string {
  const want = kwh1(sun.expectedKwh, lang);
  const none = Number(sun.expectedKwh.toFixed(1)) === 0;
  if (sun.measuredKwh === null) {
    return none
      ? pick(
          lang,
          `Vandaag wordt er zo goed als geen zonnestroom verwacht (${want}).`,
          `Next to no solar power is expected today (${want}).`,
          `De zon heeft zich vandaag ziek gemeld (${want} verwacht).`,
          `The sun has called in sick today (${want} expected).`
        )
      : tell(
          'plan.sun_expected',
          lang,
          pick(
            lang,
            `Vandaag wordt ${want} zonnestroom verwacht.`,
            `${want} of solar power is expected today.`,
            `De zon belooft vandaag ${want}.`,
            `The sun promises ${want} today.`
          ),
          { kwh: want }
        );
  }
  const got = kwh1(sun.measuredKwh, lang);
  if (none) {
    return Number(sun.measuredKwh.toFixed(1)) === 0
      ? pick(
          lang,
          `De zon gaf vandaag niets (${got}); er werd ook niets verwacht (${want}).`,
          `The sun gave nothing today (${got}); nothing was expected either (${want}).`,
          `De zon had niets beloofd (${want}) en hield zich daar keurig aan (${got}).`,
          `The sun had promised nothing (${want}) and stuck to it nicely (${got}).`
        )
      : pick(
          lang,
          `De zon gaf vandaag ${got}; er werd zo goed als niets verwacht (${want}).`,
          `The sun gave ${got} today; next to nothing was expected (${want}).`,
          `De zon had niets beloofd (${want}) en gaf toch nog ${got}.`,
          `The sun had promised nothing (${want}) and still gave ${got}.`
        );
  }
  const pct = Math.round((sun.measuredKwh / sun.expectedKwh) * 100);
  const gotNr = decimalText(sun.measuredKwh, 1, lang);
  const light = sun.light === true;
  return pick(
    lang,
    `De zon gaf vandaag ${light ? 'tot nu toe ' : ''}${got}: ${pct} % van de verwachte ${want}.`,
    light
      ? `The sun has given ${got} so far today: ${pct} % of the expected ${want}.`
      : `The sun gave ${got} today: ${pct} % of the expected ${want}.`,
    pct > 100
      ? `De zon deed er vandaag een schepje bovenop: ${got}, dat is ${pct} % van de beloofde ${want}.`
      : pct === 100
        ? `Belofte maakt schuld, en de zon hield woord: ${got}, precies ${pct} % van de beloofde ${want}.`
        : light
          ? `De zon maakte vandaag al ${pct} % van haar belofte waar: ${gotNr} van de ${want}, en ze is nog niet klaar.`
          : `De zon maakte vandaag ${pct} % van haar belofte waar: ${gotNr} van de ${want}.`,
    pct > 100
      ? `The sun went the extra mile today: ${got}, that’s ${pct} % of the promised ${want}.`
      : pct === 100
        ? `A promise is a promise, and the sun kept its word: ${got}, exactly ${pct} % of the promised ${want}.`
        : light
          ? `The sun has already kept ${pct} % of its promise today: ${gotNr} of the ${want}, and it isn’t done yet.`
          : `The sun kept ${pct} % of its promise today: ${gotNr} of the ${want}.`
  );
}

/** The sentences of the blocks of one day behind "Vandaag:". */
const dayBlocks = (texts: readonly string[]): string =>
  `${texts.join('. ').replace(/^(De hele dag|All day)/, s => s.charAt(0).toLowerCase() + s.slice(1))}.`;

/**
 * The plan in plain sentences, as the script ems-summary sent it. In the
 * playful tone one emoji: behind the sun, or without the sun at the end.
 */
export function planSummaryText(i: PlanSummaryInput): string {
  return planSummary(i).text;
}

/**
 * The same, with the jokes of the day after this message, and whether the
 * sentence about the weather is in it. A plan of many blocks, and in the short
 * tone every plan, is told in stretches (`plan-short.ts`).
 */
export function planSummary(i: PlanSummaryInput): {
  text: string;
  jokes: JokesSaid;
  weatherSaid: boolean;
} {
  const lang = i.lang ?? 'nl';
  const tell = i.tell ?? usualWords;
  let jokes = i.jokes ?? { date: '', said: [] };
  const short = textTone() === 'short';
  const count = toldBlocks(i).length;
  const days = short || count > MANY_BLOCKS ? shortDays(i) : null;
  if (short && days !== null) {
    return { text: shortPlanText(i, days, count), jokes, weatherSaid: false };
  }
  const once = (make: () => string): string => {
    const r = jokeOnce(make(), inPlain(make), jokes);
    jokes = r.today;
    return r.text;
  };
  const parts: string[] = [
    chargeSentence(
      i.soc === null ? null : Math.round(i.soc),
      i.res ?? 0,
      lang,
      tell
    ),
  ];
  const today: string[] = [];
  const tomorrow: string[] = [];
  let prev = i.soc;
  let lineSaid = false;
  for (const b of days === null ? toldBlocks(i) : []) {
    const list = b.startsWith(`${i.today} `) ? today : tomorrow;
    const w = blockWords(b, i.res, prev, lang, i.min ?? null, {
      later: list.length > 0,
      lineSaid,
      tell,
    });
    if (w === null) continue;
    prev = w.soc ?? prev;
    lineSaid ||= w.line === true;
    list.push(w.text);
  }
  parts.push(
    today.length
      ? `${pick(lang, 'Vandaag', 'Today', 'Het plan voor vandaag', 'The plan for today')}: ${dayBlocks(today)}`
      : days !== null && days.today !== null
        ? ''
        : pick(
            lang,
            'Voor de rest van vandaag staat er niets meer gepland.',
            'Nothing more is planned for the rest of today.',
            'Voor vandaag zit het plan erop: de accu heeft vrij gekregen.',
            'That’s a wrap for today: the battery has been given the rest of the day off.'
          )
  );
  if (tomorrow.length) {
    parts.push(
      `${pick(lang, 'Morgen', 'Tomorrow', 'Vooruitblik op morgen', 'A peek at tomorrow')}: ${dayBlocks(tomorrow)}`
    );
  }
  if (days !== null) parts.push(busyPlanText(days, i.hm, lang));
  if (i.guessed) {
    // At 08:00 the prices of tomorrow are never there: then those of today
    // are what is missing.
    const day = i.guessedToday === true;
    const nl = `De prijzen van ${day ? 'vandaag' : 'morgen'}`;
    const en = day ? 'Today’s prices' : 'Tomorrow’s prices';
    parts.push(
      once(() =>
        pick(
          lang,
          `${nl} zijn er nog niet. Dit plan rekent met een schatting.`,
          `${en} are not in yet. This plan works with an estimate.`,
          `${nl} laten op zich wachten. Dit plan is dus een goed onderbouwde gok.`,
          `${en} are taking their time. So this plan is an educated guess.`
        )
      )
    );
  }
  const { why, whyPlain } = i;
  if (why && days === null) {
    const r = jokeOnce(why, whyPlain ?? why, jokes);
    jokes = r.today;
    parts.push(r.text);
  }
  if (i.previousBlocks !== null && planChanged(i.previousBlocks, i.blocks)) {
    const since = i.previousWhen
      ? pick(
          lang,
          `het bericht van ${i.previousWhen}`,
          `the message from ${i.previousWhen}`
        )
      : pick(lang, 'het vorige bericht', 'the previous message');
    const usual = (): string =>
      pick(
        lang,
        `Het plan is aangepast sinds ${since}.`,
        `The plan has changed since ${since}.`,
        `Eureka! Nieuwe inzichten: het plan is bijgesteld sinds ${since}.`,
        `Eureka! Fresh insights: the plan has been adjusted since ${since}.`
      );
    parts.push(
      // 0.6.11: other words instead of the plain ones the second time.
      i.tell === undefined
        ? once(usual)
        : tell('plan.changed', lang, usual(), { since })
    );
  }
  const weather = i.weather ?? '';
  parts.push(weather);
  if (i.sun) {
    parts.push(
      `${sunSentence(i.sun, lang, tell)}${weather === '' ? toned('', ' ☀️') : ''}`
    );
  }
  parts.push(
    i.mode === 'live'
      ? days !== null
        ? ''
        : tell(
            'plan.live',
            lang,
            pick(
              lang,
              'De app stuurt de accu (Live).',
              'The app steers the battery (Live).',
              'De app zit aan het stuur.',
              'The app is at the wheel.'
            )
          )
      : i.mode === 'shadow'
        ? tell(
            'plan.shadow',
            lang,
            pick(
              lang,
              'De app rekent mee, maar stuurt de accu niet (Schaduw).',
              'The app plans but does not steer the battery (Shadow).',
              'Schaduwstand: de app kijkt over je schouder mee en houdt z’n handen thuis.',
              'Shadow mode: the app looks over your shoulder and keeps its hands to itself.'
            )
          )
        : pick(
            lang,
            'De app staat uit en stuurt de accu niet.',
            'The app is off and does not steer the battery.',
            'De app staat uit en laat de accu met rust.',
            'The app is off and leaves the battery in peace.'
          )
  );
  if (days !== null) parts.push(allTimesText(lang));
  if (!i.sun && weather === '') parts.push(toned('', '🔋'));
  return {
    text: `${messageHead(i.hm, lang)}${parts.filter(Boolean).join(' ')}`,
    jokes,
    weatherSaid: weather !== '',
  };
}

/** € per kWh the house used, for one day (null before 0.4.4). */
function perKwh(e: EvalDay): CostPerKwh | null {
  const h = e.houseKwh ?? 0;
  if (!(h > 0.1)) return null;
  return {
    measured: e.measured ? e.measured.net / h : null,
    app: e.app.net / h,
    self: e.self.net / h,
    none: e.none.cost / h,
  };
}

/**
 * What a kWh cost (€): measured (how the battery really ran) when known, with
 * the app's plan, with self-consumption only and without a battery (the same
 * ways as on the tab Prijzen en kosten).
 */
interface CostPerKwh {
  measured: number | null;
  app: number;
  self: number;
  none: number;
}

/** An amount that prints as less than nothing: money came in. */
const earned = (v: number, d: number): boolean => Number(v.toFixed(d)) < 0;

/** Yesterday in one message: what a kWh cost, and the stored power. */
export function dayReportText(e: EvalDay, lang: TextLang = 'nl'): string {
  const c = perKwh(e);
  const head = messageHead(null, lang);
  const day = dayWords(e.date, lang);
  if (c === null) return `${head}${netText(e, day, lang)}`;
  const e3 = (v: number): string => eur(v, 3, lang);
  const used = kwh1(e.houseKwh ?? 0, lang);
  const mean = e3(e.meanPrice ?? 0);
  // 0.7.7 (owner, 02-01: "0,227 gemeten, en dan gemiddeld 0,214?"): two
  // averages in one message. This one has nothing to do with the house: every
  // quarter of the day counts the same.
  // Of a day that was not measured whole it is the mean of those hours.
  const [nl, en] =
    e.quarters >= WHOLE_DAY_QUARTERS
      ? ['over de hele dag', 'over the whole day']
      : ['over de uren met gegevens', 'over the hours with data'];
  const priceItself = [
    `De stroomprijs zelf was ${nl} gemiddeld ${mean}, los van wanneer je iets gebruikte.`,
    `The electricity price itself averaged ${mean} ${en}, no matter when you used anything.`,
    `De stroomprijs zelf was ${nl} gemiddeld ${mean}, of je nu iets aanzette of niet.`,
    `The electricity price itself averaged ${mean} ${en}, whether you switched anything on or not.`,
  ] as const;
  const others = pick(
    lang,
    `Zonder accu was dat ${e3(c.none)} geweest, met alleen zelfconsumptie ${e3(c.self)}.`,
    `Without a battery that would have been ${e3(c.none)}, with self-consumption only ${e3(c.self)}.`,
    `Zonder accu had je ${e3(c.none)} betaald, met alleen zelfconsumptie ${e3(c.self)}.`,
    `Without a battery you’d have paid ${e3(c.none)}, with self-consumption only ${e3(c.self)}.`
  );
  const parts = [head];
  if (c.measured === null) {
    parts.push(
      pick(
        lang,
        `Gisteren (${day}) kostte een kWh met de app ${e3(c.app)}, over ${used} verbruik (berekend, niet gemeten).`,
        `Yesterday (${day}) a kWh cost ${e3(c.app)} with the app, over ${used} used (calculated, not measured).`,
        `De rekensom van gisteren (${day}): met de app ${e3(c.app)} per kWh voor ${used}. Berekend, want de meter keek niet mee.`,
        `Yesterday’s sums (${day}): ${e3(c.app)} per kWh with the app for ${used}. Calculated, as the meter wasn’t watching.`
      ),
      others,
      pick(lang, ...priceItself)
    );
  } else {
    const back = earned(c.measured, 3);
    const m = e3(Math.abs(c.measured));
    parts.push(
      back
        ? pick(
            lang,
            `Gisteren (${day}) leverde je stroom gemiddeld ${m} per kWh op, over ${used} verbruik (gemeten, met de accu meegerekend).`,
            `Yesterday (${day}) your power earned you ${m} per kWh on average, over ${used} used (measured, with the battery counted in).`,
            `Het bonnetje van gisteren (${day}) is er een met geld terug: gemiddeld ${m} per kWh voor ${used} (gemeten, de accu telt mee).`,
            `Yesterday’s receipt (${day}) is one with money back: ${m} per kWh on average for ${used} (measured, battery included).`
          )
        : pick(
            lang,
            `Gisteren (${day}) kostte je stroom gemiddeld ${m} per kWh, over ${used} verbruik (gemeten, met de accu meegerekend).`,
            `Yesterday (${day}) your power cost ${m} per kWh on average, over ${used} used (measured, with the battery counted in).`,
            `Het bonnetje van gisteren (${day}): gemiddeld ${m} per kWh voor ${used} (gemeten, de accu telt mee).`,
            `Yesterday’s receipt (${day}): ${m} per kWh on average for ${used} (measured, battery included).`
          ),
      others,
      pick(
        lang,
        `Het plan van de app kwam uit op ${e3(c.app)} (berekend).`,
        `The app’s plan came to ${e3(c.app)} (calculated).`,
        `De app rekende op ${e3(c.app)}.`,
        `The app was counting on ${e3(c.app)}.`
      ),
      pick(lang, ...priceItself)
    );
  }
  parts.push(storeText(e.store, lang), toned('', '📊'));
  return parts.filter(Boolean).join(' ');
}

/** A day on which the house used next to nothing: only the amount. */
function netText(e: EvalDay, day: string, lang: TextLang): string {
  const net = e.measured?.net ?? e.app.net;
  const x = eur(Math.abs(net), 2, lang);
  const back = earned(net, 2);
  if (e.measured) {
    return back
      ? pick(
          lang,
          `Gisteren (${day}) verdiende je netto ${x} aan je stroom.`,
          `Yesterday (${day}) you earned ${x} net on your power.`,
          `Gisteren (${day}) was een dag om in te lijsten: je stroom leverde netto ${x} op. 💶`,
          `Yesterday (${day}) was one to frame: your power earned you ${x} net. 💶`
        )
      : pick(
          lang,
          `Gisteren (${day}) kostte je stroom netto ${x}.`,
          `Yesterday (${day}) your power cost ${x} net.`,
          `Gisteren (${day}) in één bedrag: je stroom kostte netto ${x}. 💶`,
          `Yesterday (${day}) in a single number: your power cost ${x} net. 💶`
        );
  }
  return back
    ? pick(
        lang,
        `Gisteren (${day}) verdiende je met de app netto ${x} aan je stroom (berekend, niet gemeten).`,
        `Yesterday (${day}) you earned ${x} net on your power with the app (calculated, not measured).`,
        `Gisteren (${day}) in één bedrag: met de app verdiende je netto ${x}. Berekend, want de meter keek niet mee. 💶`,
        `Yesterday (${day}) in a single number: you earned ${x} net with the app. Calculated, as the meter wasn’t watching. 💶`
      )
    : pick(
        lang,
        `Gisteren (${day}) kostte je stroom met de app netto ${x} (berekend, niet gemeten).`,
        `Yesterday (${day}) your power cost ${x} net with the app (calculated, not measured).`,
        `Gisteren (${day}) in één bedrag: met de app netto ${x}. Berekend, want de meter keek niet mee. 💶`,
        `Yesterday (${day}) in a single number: ${x} net with the app. Calculated, as the meter wasn’t watching. 💶`
      );
}

/** What the power out of the battery cost, next to the grid; '' = unknown. */
function storeText(s: EvalDay['store'], lang: TextLang): string {
  if (!s || s.costPerKwh === null || s.valuePerKwh === null) return '';
  const out = kwh1(s.outKwh, lang);
  const own = eur(s.costPerKwh, 3, lang);
  const grid = eur(s.valuePerKwh, 3, lang);
  const same = own === grid;
  const dearer = !same && s.costPerKwh > s.valuePerKwh;
  return pick(
    lang,
    `De accu leverde ${out} voor ${own} per kWh, inclusief laden, verlies en stand-by. ` +
      `Uit het net had die stroom toen ${same ? 'net zoveel' : `${grid} per kWh`} gekost.`,
    `The battery supplied ${out} for ${own} per kWh, including charging, losses and standby. ` +
      `From the grid that power would have cost ${same ? 'just as much' : `${grid} per kWh`} at the time.`,
    same
      ? `Huismerk of A-merk, het maakte niets uit: ${out} uit de accu voor ${own} per kWh, alles meegerekend. Het net vroeg op die momenten precies hetzelfde.`
      : dearer
        ? `Huismerkstroom was dit keer niet de koopjeshoek: ${out} uit de accu voor ${own} per kWh, alles meegerekend. Het net vroeg op die momenten ${grid}.`
        : `Huismerkstroom was weer goedkoper, uit de accu: ${out} voor ${own} per kWh, alles meegerekend. Het net vroeg op die momenten ${grid}.`,
    same
      ? `House brand or big brand, it made no difference: ${out} from the battery for ${own} per kWh, everything included. The grid was asking exactly the same at those moments.`
      : dearer
        ? `House-brand power wasn’t the bargain this time: ${out} from the battery for ${own} per kWh, everything included. The grid was asking ${grid} at those moments.`
        : `House-brand power was the better deal again, straight from the battery: ${out} for ${own} per kWh, everything included. The grid was asking ${grid} at those moments.`
  );
}

/**
 * The app next to no battery and next to self-consumption only (€, below 0 =
 * the app was cheaper), in words that follow "(7 dagen):".
 */
function comparedText(none: number, self: number, lang: TextLang): string {
  const sign = (x: number): number => (Math.abs(x) < 0.005 ? 0 : Math.sign(x));
  const n = eur(Math.abs(none), 2, lang);
  const s = eur(Math.abs(self), 2, lang);
  const [sn, ss] = [sign(none), sign(self)];
  // First the plain text: two parts that can be anything next to each other.
  const plainNone = [
    pick(
      lang,
      `${n} goedkoper uit dan zonder accu`,
      `${n} less than without a battery`
    ),
    pick(
      lang,
      'net zo duur uit als zonder accu',
      'the same as without a battery'
    ),
    pick(
      lang,
      `${n} duurder uit dan zonder accu`,
      `${n} more than without a battery`
    ),
  ][sn + 1]!;
  const but = sn * ss < 0;
  const plainSelf =
    ss === 0
      ? sn === 0
        ? pick(
            lang,
            ' en als met alleen zelfconsumptie',
            ' and as with self-consumption only'
          )
        : pick(
            lang,
            ', en net zo duur uit als met alleen zelfconsumptie',
            ', and the same as with self-consumption only'
          )
      : pick(
          lang,
          `, ${but ? 'maar' : 'en'} ${s} ${ss < 0 ? 'goedkoper' : 'duurder'} dan met alleen zelfconsumptie`,
          `, ${but ? 'but' : 'and'} ${s} ${ss < 0 ? 'less' : 'more'} than with self-consumption only`
        );
  const plain = pick(
    lang,
    `met de app was je ${plainNone}${plainSelf}.`,
    `with the app you paid ${plainNone}${plainSelf}.`
  );
  const kept = pick(
    lang,
    `met de app hield je ${n} meer over dan zonder accu`,
    `with the app you kept ${n} more in your pocket than without a battery`
  );
  const paid = pick(
    lang,
    `met de app was je ${n} duurder uit dan zonder accu`,
    `with the app you paid ${n} more than without a battery`
  );
  const bad = pick(
    lang,
    `het zat deze week niet mee. ${upperFirst(paid)}`,
    `luck wasn’t on your side this week. ${upperFirst(paid)}`
  );
  const draw = pick(
    lang,
    'met de app werd het gelijkspel tegen geen accu',
    'with the app it ended in a draw against no battery'
  );
  const fun: Record<string, string> = {
    '-1,-1': pick(
      lang,
      `${kept}, en ${s} meer dan met alleen zelfconsumptie. Mooi meegenomen!`,
      `${kept}, and ${s} more than with self-consumption only. Not to be sneezed at!`
    ),
    '-1,0': pick(
      lang,
      `${kept}; tegen alleen zelfconsumptie werd het een keurig gelijkspel.`,
      `${kept}; against self-consumption only it ended in a neat draw.`
    ),
    '-1,1': pick(
      lang,
      `${kept}. Met alleen zelfconsumptie was je nog beter af: dat had je ${s} gescheeld.`,
      `${kept}. Self-consumption only would have been the smarter move this week, though: it would have saved you ${s}.`
    ),
    '0,-1': pick(
      lang,
      `${draw}, en van alleen zelfconsumptie won je met ${s}.`,
      `${draw}, and you beat self-consumption only by ${s}.`
    ),
    '0,0': pick(
      lang,
      'drie manieren, één prijs: met de app was je net zo duur uit als zonder accu en als met alleen zelfconsumptie.',
      'three ways, one price: with the app you paid the same as without a battery and as with self-consumption only.'
    ),
    '0,1': pick(
      lang,
      `${draw}. Met alleen zelfconsumptie was je beter af: dat had je ${s} gescheeld.`,
      `${draw}. Self-consumption only would have been smarter: it would have saved you ${s}.`
    ),
    '1,-1': pick(
      lang,
      `${paid}. Een schrale troost: met alleen zelfconsumptie had je nog eens ${s} meer betaald.`,
      `${paid}. Small comfort: self-consumption only would have cost you another ${s}.`
    ),
    '1,0': pick(
      lang,
      `${bad}, en met alleen zelfconsumptie was dat precies zo geweest.`,
      `${bad}, and self-consumption only would have done no better.`
    ),
    '1,1': pick(
      lang,
      `${bad}, en ${s} duurder dan met alleen zelfconsumptie.`,
      `${bad}, and ${s} more than with self-consumption only.`
    ),
  };
  return toned(plain, fun[`${sn},${ss}`]);
}

/**
 * 0.7.2: the same for a week in which the app did not steer (Schaduw): only its
 * plan is compared. "Met de app was je € 0,10 goedkoper uit" was told to who had
 * switched nothing on yet.
 */
function plannedText(none: number, self: number, lang: TextLang): string {
  const amount = (x: number): string => eur(Math.abs(x), 2, lang);
  const same = (x: number): boolean => Math.abs(x) < 0.005;
  const nl = (x: number, was: string, than: string): string =>
    same(x)
      ? `net zo duur ${was}als ${than}`
      : `${amount(x)} ${x < 0 ? 'goedkoper' : 'duurder'} ${was}dan ${than}`;
  const en = (x: number, than: string): string =>
    same(x)
      ? `the same as ${than}`
      : `${amount(x)} ${x < 0 ? 'less' : 'more'} than ${than}`;
  return pick(
    lang,
    'op papier, want de app stuurde niet: met zijn plan was je ' +
      `${nl(none, 'uit geweest ', 'zonder accu')}, en ${nl(self, '', 'met alleen zelfconsumptie')}.`,
    'on paper, as the app did not steer: with its plan you would have paid ' +
      `${en(none, 'without a battery')}, and ${en(self, 'with self-consumption only')}.`
  );
}

/**
 * The week before (seven days, oldest first), in one message. 0.4.28: only
 * the complete days count, as on the page. `steered`: the app steered at least
 * half of them.
 */
export function weekReportText(
  days: readonly EvalDay[],
  lang: TextLang = 'nl',
  steered = true
): string | null {
  const use = days.filter(d => completeDay(d) && (d.houseKwh ?? 0) > 0.1);
  if (use.length === 0) return null;
  const h = use.reduce((s, d) => s + (d.houseKwh ?? 0), 0);
  const sum = (f: (d: EvalDay) => number): number =>
    use.reduce((s, d) => s + f(d), 0);
  const app = sum(d => d.app.net);
  const self = sum(d => d.self.net);
  const none = sum(d => d.none.cost);
  const measured = use.every(d => d.measured)
    ? sum(d => d.measured!.net)
    : null;
  const e3 = (v: number): string => eur(v, 3, lang);
  // 0.7.7: the price itself: every day counts the same, as in the day report.
  const priced = use.filter(d => typeof d.meanPrice === 'number');
  const mean = e3(
    priced.reduce((s, d) => s + d.meanPrice!, 0) / Math.max(1, priced.length)
  );
  const span = `${dayMonth(use[0]!.date)} ${pick(lang, 't/m', 'to')} ${dayMonth(use[use.length - 1]!.date)}`;
  const one = use.length === 1;
  const kwh = kwh1(h, lang);
  const others = pick(
    lang,
    `Zonder accu was dat ${e3(none / h)} geweest, met alleen zelfconsumptie ${e3(self / h)}.`,
    `Without a battery that would have been ${e3(none / h)}, with self-consumption only ${e3(self / h)}.`
  );
  return [
    `${pick(lang, 'Week', 'Week', 'Weekrapport', 'Week report')} ${span} (${use.length} ${pick(lang, one ? 'dag' : 'dagen', one ? 'day' : 'days')}):`,
    (steered ? comparedText : plannedText)(app - none, app - self, lang),
    measured === null && !steered
      ? pick(
          lang,
          `Een kWh had dan ${e3(app / h)} gekost (berekend, niet gemeten).`,
          `A kWh would have cost ${e3(app / h)} then (calculated, not measured).`
        )
      : measured === null
        ? pick(
            lang,
            `Een kWh kostte met de app ${e3(app / h)} (berekend, niet gemeten).`,
            `A kWh cost ${e3(app / h)} with the app (calculated, not measured).`,
            `Per kWh kwam je met de app op ${e3(app / h)} uit (berekend, want de meter keek niet de hele week mee).`,
            `With the app you ended up at ${e3(app / h)} per kWh (calculated, as the meter wasn’t watching all week).`
          )
        : pick(
            lang,
            `Een kWh kostte ${e3(measured / h)} (gemeten; de app had ${e3(app / h)} berekend).`,
            `A kWh cost ${e3(measured / h)} (measured; the app had calculated ${e3(app / h)}).`,
            `Per kWh betaalde je ${e3(measured / h)} (gemeten; de app rekende op ${e3(app / h)}).`,
            `You paid ${e3(measured / h)} per kWh (measured; the app was counting on ${e3(app / h)}).`
          ),
    others,
    pick(
      lang,
      `De stroomprijs zelf was gemiddeld ${mean}. Je gebruikte ${kwh}.`,
      `The electricity price itself averaged ${mean}. You used ${kwh}.`,
      `De stroomprijs zelf was zo’n beetje ${mean} gemiddeld. Jij gebruikte ${kwh}. ${app - none <= -0.005 ? '💶' : '📊'}`,
      `The electricity price itself hovered around ${mean} on average. You used ${kwh}. ${app - none <= -0.005 ? '💶' : '📊'}`
    ),
  ].join(' ');
}

// --- when ----------------------------------------------------------------

export interface SentState {
  /** "YYYY-MM-DD HH" of the last plan summary. */
  plan?: string;
  /** "YYYY-MM-DD" of the last day report. */
  day?: string;
  /** 0.7.7: the same for the flow card with the figures of that day. */
  figures?: string;
  /**
   * The first day after the last week that was told: a Monday, or a Sunday
   * when the week began on Sunday (0.6.3). Up to 0.6.2 the day it was sent,
   * always that Monday: both versions read each other's value.
   */
  week?: string;
  /** 0.4.29: the year of the last year overview, "2026". */
  year?: string;
  /** 0.6.10: the jokes in the plan summaries of a day (`joke-once.ts`). */
  jokes?: JokesSaid;
  /** The blocks and time of the last plan summary. */
  planBlocks?: string;
  planHm?: string;
  /** "YYYY-MM-DD HH" of the last advice ahead (`appliance-ahead.ts`). */
  ahead?: string;
  /** 0.4.22: the end date the feed-in reminder was sent for. */
  exportEnd?: string;
  /** 0.6.9: the year the new energy tax was told for, "2027". */
  energyTax?: string;
  /** 0.5.6: the date of the last hint "yesterday looked empty". */
  awayHint?: string;
  /** 0.5.6: the date of the last "someone seems home" message. */
  awayBack?: string;
}

export function readSent(raw: string | null): SentState {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as SentState;
    return typeof v === 'object' && v !== null ? v : {};
  } catch {
    return {};
  }
}

/**
 * Which plan summary is due at local date/hour/minute: the hour of the
 * settings, within its first half hour, not sent yet. Null when none.
 */
export function duePlanHour(
  s: NotifySettings,
  sent: SentState,
  date: string,
  hour: number,
  minute: number
): string | null {
  if (!s.kinds.plan.timeline && !s.kinds.plan.flow) return null;
  if (!s.planHours.includes(hour) || minute >= 30) return null;
  const key = `${date} ${String(hour).padStart(2, '0')}`;
  return sent.plan === key ? null : key;
}

/** The day report is due from the report hour on, once a day. */
export function dueDay(
  s: NotifySettings,
  sent: SentState,
  date: string,
  hour: number
): boolean {
  if (!s.kinds.day.timeline && !s.kinds.day.flow) return false;
  return hour >= s.reportHour && sent.day !== date;
}

/**
 * 0.4.22 (owner, 13-12: "elk jaar vergeet ik hoe"): once, from
 * the report hour of the day net metering ends (or later), when Homey
 * Energie still has a feed-in formula on the import price (or one the app
 * cannot use): then feed-in is valued at the fixed price until the user
 * sets the formula of the supplier. Not without a formula at all (no
 * Homey Energie: the fixed price is the setting itself).
 */
export function dueExportReminder(
  sent: SentState,
  date: string,
  hour: number,
  reportHour: number,
  endDate: string,
  rule: { text: string | null; usable: boolean }
): boolean {
  if (rule.usable || rule.text === null) return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(endDate) || date < endDate) return false;
  return hour >= reportHour && sent.exportEnd !== endDate;
}

/**
 * 0.6.9: the purchase formula still has last year's energy tax
 * (`energy-tax.ts`): once a year, from the report hour on.
 */
export function dueEnergyTax(
  sent: SentState,
  change: { year: number } | null | undefined,
  hour: number,
  reportHour: number
): boolean {
  return (
    !!change && hour >= reportHour && sent.energyTax !== String(change.year)
  );
}

/** The place in the Homey app, and the example every reminder gives. */
const HOMEY_PRICE = [
  'in de Homey-app bij Energie → stroomprijs',
  'in the Homey app under Energy → electricity price',
] as const;
const FEED_IN_EXAMPLE = '{{ ([[price]] + 0.0165) * 1.1 }}';

/** "01-01-2027" from "2027-01-01". */
const fullDate = (date: string): string =>
  `${dayMonth(date)}-${date.slice(0, 4)}`;

/**
 * The reminder itself, in plain words. `more`: the energy tax behind it, in
 * the same message (`energyTaxText` with `after`).
 */
export function exportReminderText(
  endDate: string,
  formula: string,
  exportEur: number,
  lang: TextLang = 'nl',
  more = ''
): string {
  const d = fullDate(endDate);
  const x = eur(exportEur, 2, lang);
  const old = formula.includes('importPrice');
  const [nl, en] = HOMEY_PRICE;
  const text = pick(
    lang,
    `Sinds ${d} krijg je voor teruglevering wat je leverancier betaalt. Kies je leverancier in de Rekenhulp bij Instellen, Stroomcontract, ` +
      `dan rekent de app teruglevering meteen goed. Tot dan rekent de app met een vaste ${x} per kWh (kaart Tarief). ` +
      `Homey Energie rekent teruglevering ${old ? 'nog met de inkoopprijs' : 'met een formule die de app niet kan gebruiken'} (${formula}); ` +
      `zet ${nl} de teruglevering op de marktprijs met de vergoeding van je leverancier (voorbeeld Zonneplan 2027 overdag: ${FEED_IN_EXAMPLE}).`,
    `Since ${d} you get what your supplier pays for feed-in. Choose your supplier in the calculator under Set up, Power contract, ` +
      `and the app values feed-in correctly right away. Until then the app uses a fixed ${x} per kWh (card Tariff). ` +
      `Homey Energy ${old ? 'still values feed-in at the import price' : 'values feed-in with a formula the app cannot use'} (${formula}); ` +
      `${en}, set feed-in to the market price including your supplier’s fee (example Zonneplan 2027 daytime: ${FEED_IN_EXAMPLE}).`,
    `Sinds ${d} krijg je voor teruglevering wat je leverancier betaalt: het einde van een tijdperk. Kies je leverancier in de Rekenhulp bij Instellen, Stroomcontract, ` +
      `dan rekent de app teruglevering meteen goed. Tot die tijd houdt hij het op een vaste ${x} per kWh (kaart Tarief). ` +
      `${old ? 'Homey Energie leeft nog in de goede oude tijd en rekent met de inkoopprijs' : 'Van de formule in Homey Energie kan de app geen chocola maken'} (${formula}): ` +
      `zet ${nl} de teruglevering op de marktprijs met de vergoeding van je leverancier (voorbeeld Zonneplan 2027 overdag: ${FEED_IN_EXAMPLE}).`,
    `Since ${d} you get what your supplier pays for feed-in: the end of an era. Choose your supplier in the calculator under Set up, Power contract, ` +
      `and the app gets feed-in right straight away. Until then it sticks to a fixed ${x} per kWh (card Tariff). ` +
      `${old ? 'Homey Energy is still living in the good old days and uses the import price' : 'The app can’t make head or tail of the formula in Homey Energy'} (${formula}): ` +
      `${en}, set feed-in to the market price including your supplier’s fee (example Zonneplan 2027 daytime: ${FEED_IN_EXAMPLE}).`
  );
  return reminder(text, more, lang);
}

/** The head, the text, what follows it, and one emoji for all of it. */
const reminder = (text: string, more: string, lang: TextLang): string =>
  [messageHead(null, lang), text, more, toned('', '💶')]
    .filter(Boolean)
    .join(' ');

/**
 * 0.4.27: the same reminder for someone who chose the supplier in the
 * app: nothing to do for the app, only Homey Energie's own feed-in. byDay:
 * the supplier pays more by day than at night, and Homey has one formula.
 */
export function exportReminderSupplierText(
  endDate: string,
  formula: string,
  supplier: string,
  newFormula: string,
  byDay = false,
  lang: TextLang = 'nl',
  more = ''
): string {
  const d = fullDate(endDate);
  const [nl, en] = HOMEY_PRICE;
  const right = byDay
    ? pick(
        lang,
        'Dan kloppen de bedragen in Homey overdag. ’s Avonds en ’s nachts toont Homey iets te veel, omdat het maar één formule voor dag en nacht kent.',
        'Then the amounts in Homey are right during the day. In the evening and at night Homey shows a little too much, because it has only one formula for day and night.',
        'Dan kloppen de bedragen in Homey overdag. ’s Avonds en ’s nachts overdrijft Homey een beetje: het kent maar één formule voor dag en nacht.',
        'Then the amounts in Homey are right during the day. In the evening and at night Homey exaggerates a little: it has only one formula for day and night.'
      )
    : pick(
        lang,
        'Dan kloppen ook de bedragen in Homey.',
        'Then the amounts in Homey are right too.'
      );
  const text = pick(
    lang,
    `Sinds ${d} krijg je voor teruglevering wat je leverancier betaalt. De app rekent teruglevering al goed, met de regels van ${supplier}. ` +
      `Wil je dat Homey Energie ook klopt? Zet ${nl} de teruglevering op ${newFormula}; nu staat er nog ${formula}.`,
    `Since ${d} you get what your supplier pays for feed-in. The app already values feed-in correctly, using ${supplier}’s rules. ` +
      `Want Homey Energy to be right too? ${upperFirst(en)}, set feed-in to ${newFormula}; now it still says ${formula}.`,
    `Sinds ${d} krijg je voor teruglevering wat je leverancier betaalt. Goed nieuws: de app heeft z’n huiswerk al gedaan en rekent teruglevering goed, met de regels van ${supplier}. ` +
      `Alleen Homey Energie moet nog even bijleren: zet ${nl} de teruglevering op ${newFormula} (nu nog ${formula}).`,
    `Since ${d} you get what your supplier pays for feed-in. Good news: the app has already done its homework and values feed-in correctly, using ${supplier}’s rules. ` +
      `Only Homey Energy still has some catching up to do: ${en}, set feed-in to ${newFormula} (now still ${formula}).`
  );
  return reminder(`${text} ${right}`, more, lang);
}

/**
 * 0.4.29: the year overview (`year-overview.ts`): on 1 January from
 * the report hour on, once, with the kind of the week report (no setting of
 * its own). When no run worked that day (no prices, the app off) up to 7
 * January. Gives the year it is about, or null.
 */
export function dueYear(
  s: NotifySettings,
  sent: SentState,
  date: string,
  hour: number
): number | null {
  if (!s.kinds.week.timeline && !s.kinds.week.flow) return null;
  const day = date.slice(5);
  if (day < '01-01' || day > '01-07' || hour < s.reportHour) return null;
  const year = Number(date.slice(0, 4)) - 1;
  return sent.year === String(year) ? null : year;
}

/** Later than this many days the week report is no news any more. */
const WEEK_LATE_DAYS = 3;

/** The number of the last week that was told; null = none yet. */
const toldWeek = (sent: SentState): string | null =>
  // The last day of that week: of both kinds in the week with its number.
  sent.week ? weekAt(addDays(sent.week, -1), 1).no : null;

/**
 * The week the week report is due for, from the report hour of the first day
 * after it on, once; null = none. 0.6.3: where a week begins is a setting. A
 * week is told by its number, which the Sunday and the Monday kind share
 * with six of their days: a change of the setting never tells a week again.
 * A day the app was off no longer costs the report: it comes up to three
 * days later, when the week before that one was told.
 */
export function dueWeek(
  s: NotifySettings,
  sent: SentState,
  date: string,
  hour: number,
  start: WeekStart
): (WeekSpan & { late: boolean }) | null {
  if (!s.kinds.week.timeline && !s.kinds.week.flow) return null;
  if (hour < s.reportHour) return null;
  const p = prevWeek(weekAt(date, start));
  const told = toldWeek(sent);
  if (told !== null && told >= p.no) return null;
  const late = date > addDays(p.to, 1);
  if (
    late &&
    (date > addDays(p.to, 1 + WEEK_LATE_DAYS) ||
      told === null ||
      told < prevWeek(p).no)
  ) {
    return null;
  }
  return { ...p, late };
}

/**
 * 0.6.3: when the next week report comes and what it is about, for the page;
 * null = that kind is off. `gap`: the one day (a Sunday) that falls between
 * the last week that was told and this one, after a change from Sunday to
 * Monday, with the number of the week that has it.
 */
export interface NextWeekReport {
  date: string;
  from: string;
  to: string;
  gap: { date: string; week: number } | null;
}

export function nextWeekReport(
  s: NotifySettings,
  sent: SentState,
  date: string,
  hour: number,
  start: WeekStart
): NextWeekReport | null {
  // The rule itself, day by day: at most the rest of this week and a week.
  for (let k = 0; k <= 14; k++) {
    const at = addDays(date, k);
    const p = dueWeek(
      s,
      sent,
      at,
      k === 0 ? Math.max(hour, s.reportHour) : s.reportHour,
      start
    );
    if (p === null) continue;
    const gap =
      sent.week !== undefined && addDays(sent.week, 1) === p.from
        ? { date: sent.week, week: isoWeek(sent.week).week }
        : null;
    return { date: at, from: p.from, to: p.to, gap };
  }
  return null;
}

/**
 * 0.5.5 (the maker, 18-12; protect.ts): the battery began its own
 * protection charge below 8 %. Once per charge, kind `steer`.
 */
export function protectText(
  hm: string,
  soc: number,
  w: number,
  lang: TextLang = 'nl'
): string {
  const at = `${Math.round(soc)} %`;
  return `${messageHead(hm, lang)}${pick(
    lang,
    `De accu staat op ${at} en laadt zelf met ${wText(w, lang)} uit het net. Dat is zijn eigen beveiliging: onder de 8 % laadt hij zichzelf bij, ook als de app om 0 W vraagt. Het is geen fout, en er stuurt geen andere app.`,
    `The battery is at ${at} and is charging itself from the grid at ${wText(w, lang)}. That is its own protection: below 8 % it tops itself up, even when the app asks for 0 W. It is not a fault, and no other app is steering.`,
    `De accu zit bijna op de bodem (${at}) en pakt zelf een hapje van ${wText(w, lang)} uit het net. Dat is z’n eigen beveiliging: onder de 8 % doet hij dat, ook als de app om 0 W vraagt. Niks aan de hand dus, en er zit geen andere app aan het stuur. 🔋`,
    `The battery is nearly scraping the bottom (${at}) and is helping itself to a ${wText(w, lang)} snack from the grid. That is its own protection: below 8 % it does so, even when the app asks for 0 W. Nothing to worry about, and no other app is at the wheel. 🔋`
  )}`;
}

/** "zaterdag 19-12 om 00:00" from the battery's "2026-12-19 00:00:00". */
export function validWords(
  raw: string | null,
  lang: TextLang = 'nl'
): string | null {
  const v = decodeValidUntil(raw);
  return v === null
    ? null
    : `${dayWords(v.date, lang)} ${pick(lang, 'om', 'at')} ${v.time}`;
}

/**
 * 0.5.5 (the maker, 18-12: the battery carries out the last valid plan it
 * received; the Sunpura app and Homey have no priority): while Live
 * steers, the schedule watch read a schedule the app did not send. Once
 * per such schedule, kind `problem`. `readHm`: when it was read. `ai`:
 * Live hands the battery to Sunpura AI for self-consumption (selfMode
 * `device`); the maker advises Sunpura AI off while Homey steers.
 */
export function foreignScheduleText(
  hm: string,
  readHm: string,
  validUntil: string | null,
  ai = false,
  lang: TextLang = 'nl'
): string {
  const until = validWords(validUntil, lang);
  const read = pick(
    lang,
    `gelezen om ${readHm}${until ? `, geldig tot ${until}` : ''}`,
    `read at ${readHm}${until ? `, valid until ${until}` : ''}`
  );
  const text = [
    pick(
      lang,
      `Let op: ook de app van de fabrikant stuurt een plan naar de accu (${read}). De accu volgt het plan dat het laatst binnenkwam. Zet Sunpura AI uit in de app van de fabrikant, dan stuurt alleen deze app.`,
      `Please note: the manufacturer’s app is also sending a plan to the battery (${read}). The battery follows the plan that came in last. Turn off Sunpura AI in the manufacturer’s app, then only this app steers.`,
      `Let op: er zit een bijrijder aan het stuur. Ook de app van de fabrikant stuurt een plan naar de accu (${read}), en de accu volgt wie het laatst iets zei. Zet Sunpura AI uit in de app van de fabrikant, dan heeft deze app het rijk alleen.`,
      `Heads up: there is a backseat driver. The manufacturer’s app is also sending a plan to the battery (${read}), and the battery listens to whoever spoke last. Turn off Sunpura AI in the manufacturer’s app, then this app has the wheel to itself.`
    ),
    // The name of the line on the page (settings.words.self_name).
    ai
      ? pick(
          lang,
          'Zet ook op tab Sturing de keuze “Als de accu alleen je huis volgt” op Zelfconsumptie (zonder AI).',
          'Also set the choice “When the battery only follows your house” on the Steering tab to Self-consumption (without AI).',
          'Zet ook op tab Sturing de keuze “Als de accu alleen je huis volgt” op Zelfconsumptie (zonder AI), dan bemoeit AI zich nergens meer mee.',
          'Also set the choice “When the battery only follows your house” on the Steering tab to Self-consumption (without AI), and AI will keep its nose out of it.'
        )
      : '',
    toned('', '⚠️'),
  ]
    .filter(Boolean)
    .join(' ');
  return `${messageHead(hm, lang)}${text}`;
}
