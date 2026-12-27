import { intText } from './amount';
import { localTime } from './planner';
import { pick, type TextLang } from './text-lang';

/**
 * The manual weekly schedule (0.4.1; wish of the owner, 09-12): blocks per
 * day of the week and time of day in which the user fixes what the battery
 * does: charge or discharge at a power (W), as in the Sunpura Plus app, or
 * a strategy instead of a power. Outside the blocks the default strategy
 * holds (normally: the EMS plans). The plan works around the blocks: in a
 * block's quarters the planner may only choose what the block allows.
 *
 * A strategy is a set of actions the planner may choose:
 *  - `ems`: everything (the plan decides; the default);
 *  - `self`: only self-consumption;
 *  - `self_charge` (0.4.27): self-consumption or charging from the grid,
 *    never hold: cheap hours fill the battery, nothing is saved for later;
 *  - `hold`: only hold (the battery delivers nothing; DC solar still in);
 *  - `no_grid_charge`: self-consumption or hold, never from the grid (only
 *    the sun charges);
 *  - `no_discharge`: hold or charge, never deliver;
 *  - `trade` (0.5.0): as `ems`, and the battery may also sell
 *    to the grid when a kWh sold earns enough (`trade.ts`).
 *
 * Stored as one app setting (`emsSchedule`). Pure: no Homey, no clock.
 *
 * 0.4.27 (owner, 05-12 and 15-12): the first three are whole ways
 * of running the battery, with a name a user knows ("Laagste rekening", "Nul
 * op de meter", "Goedkoop laden, verder nul op de meter"); the others limit
 * the plan and stand under "Meer keuzes". The ids stay: settings and flows
 * keep them. Trading with the grid is only worked out (`strategies.ts`).
 *
 * 0.5.0: trading with the grid is a whole way the
 * user may choose too, fourth by name. A schedule saved before knows no
 * `trade` and reads as it did; nothing sells unless the user chose it.
 */

export const SCHEDULE_KEY = 'emsSchedule';

export const STRATEGIES = [
  'ems',
  'self',
  'self_charge',
  'trade',
  'hold',
  'no_grid_charge',
  'no_discharge',
] as const;
export type Strategy = (typeof STRATEGIES)[number];

/** The strategies offered first, by name; the rest under "Meer keuzes". */
export const STRATEGY_PRESETS: readonly Strategy[] = [
  'ems',
  'self',
  'self_charge',
  'trade',
];

export type BlockAction =
  | { kind: 'strategy'; strategy: Strategy }
  /**
   * 0.6.9: `own`: the app chose this power ("Laad vannacht", `tonight.ts`),
   * so it stays under the user's own limit for the grid, as a charge of the
   * plan does. Never read from the stored schedule. `empty`: the small charge
   * for an empty battery (`empty-charge.ts`), also of the app's own.
   */
  | { kind: 'charge'; w: number; own?: true; empty?: true }
  | { kind: 'discharge'; w: number };

/** Days as Homey shows them, Monday first. */
export const DAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'] as const;
export type Day = (typeof DAYS)[number];

export interface ScheduleBlock {
  days: Day[];
  /** "HH:MM" on a quarter. */
  from: string;
  /** "HH:MM" on a quarter, or "24:00"; earlier than from = past midnight. */
  to: string;
  action: BlockAction;
  /**
   * Only on this local date ("YYYY-MM-DD"), once (wish 05-12 "one day");
   * the days are then not used.
   */
  date?: string;
}

export interface Schedule {
  /** The strategy outside the blocks. */
  base: Strategy;
  blocks: ScheduleBlock[];
}

export const EMPTY_SCHEDULE: Schedule = { base: 'ems', blocks: [] };

const HM = /^([01]\d|2[0-3]):(00|15|30|45)$|^24:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_BLOCKS = 100;
const MAX_W = 20000;

const minutes = (hm: string): number =>
  Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

function readAction(raw: unknown): BlockAction | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const a = raw as Record<string, unknown>;
  if (a.kind === 'strategy') {
    return STRATEGIES.includes(a.strategy as Strategy)
      ? { kind: 'strategy', strategy: a.strategy as Strategy }
      : null;
  }
  if (a.kind === 'charge' || a.kind === 'discharge') {
    const w = Number(a.w);
    if (!Number.isInteger(w) || w < 50 || w > MAX_W) return null;
    return { kind: a.kind, w };
  }
  return null;
}

/**
 * The stored schedule, with what was refused named (0.6.7: in `lang`).
 */
export function readSchedule(
  raw: unknown,
  lang: TextLang = 'nl'
): {
  schedule: Schedule;
  notes: string[];
} {
  const notes: string[] = [];
  if (typeof raw !== 'object' || raw === null) {
    return { schedule: { ...EMPTY_SCHEDULE, blocks: [] }, notes };
  }
  const r = raw as Record<string, unknown>;
  const base = STRATEGIES.includes(r.base as Strategy)
    ? (r.base as Strategy)
    : 'ems';
  const blocks: ScheduleBlock[] = [];
  const list = Array.isArray(r.blocks) ? r.blocks.slice(0, MAX_BLOCKS) : [];
  list.forEach((b, i) => {
    if (typeof b !== 'object' || b === null) {
      notes.push(
        pick(lang, `blok ${i + 1}: ongeldig`, `block ${i + 1}: not valid`)
      );
      return;
    }
    const x = b as Record<string, unknown>;
    const days = Array.isArray(x.days)
      ? DAYS.filter(d => (x.days as unknown[]).includes(d))
      : [];
    const from = typeof x.from === 'string' ? x.from : '';
    const to = typeof x.to === 'string' ? x.to : '';
    const action = readAction(x.action);
    const date =
      typeof x.date === 'string' &&
      DATE.test(x.date) &&
      !Number.isNaN(Date.parse(x.date))
        ? x.date
        : null;
    if (
      (days.length === 0 && date === null) ||
      !HM.test(from) ||
      from === '24:00' ||
      !HM.test(to) ||
      from === to ||
      action === null
    ) {
      notes.push(
        pick(
          lang,
          `blok ${i + 1}: ongeldig (dagen, tijden of actie)`,
          `block ${i + 1}: not valid (days, times or action)`
        )
      );
      return;
    }
    blocks.push({ days, from, to, action, ...(date ? { date } : {}) });
  });
  return { schedule: { base, blocks }, notes };
}

const WD: Record<string, Day> = {
  Mon: 'ma',
  Tue: 'di',
  Wed: 'wo',
  Thu: 'do',
  Fri: 'vr',
  Sat: 'za',
  Sun: 'zo',
};

const prevDay = (d: Day): Day => DAYS[(DAYS.indexOf(d) + 6) % 7]!;

/**
 * The local date before this one, by the calendar. 0.6.9: not by going back
 * the minutes of the clock: in the night the clock goes back the day has an
 * hour more, and from the second 02:00 on that gave the same date again. A
 * block 23:00–05:00 on the evening before then stopped, and one on the day
 * itself began a night early.
 */
const dateBefore = (date: string): string =>
  new Date(Date.parse(date) - 86_400_000).toISOString().slice(0, 10);

/**
 * The block that holds at local day d, minute m, or null. First wins.
 * `date` and `prevDate` (local, "YYYY-MM-DD") are for blocks on one date.
 */
export function blockAt(
  schedule: Schedule,
  day: Day,
  minute: number,
  date?: string,
  prevDate?: string
): ScheduleBlock | null {
  for (const b of schedule.blocks) {
    const f = minutes(b.from);
    const t = b.to === '24:00' ? 1440 : minutes(b.to);
    const onDay = b.date ? b.date === date : b.days.includes(day);
    const onPrev = b.date ? b.date === prevDate : b.days.includes(prevDay(day));
    if (f < t) {
      if (onDay && minute >= f && minute < t) return b;
    } else {
      // Past midnight: from the chosen day's "from" to the next day's "to".
      if (onDay && minute >= f) return b;
      if (onPrev && minute < t) return b;
    }
  }
  return null;
}

/**
 * Per quarter of the plan (from startMs, n quarters): what the schedule
 * fixes, or null where the plan is free (default strategy `ems`, no block).
 */
export function constraintsFor(
  schedule: Schedule,
  startMs: number,
  n: number,
  timeZone: string
): Array<BlockAction | null> {
  const out: Array<BlockAction | null> = [];
  for (let i = 0; i < n; i++) {
    const t = startMs + i * 900_000;
    const L = localTime(t, timeZone);
    const day = WD[L.wd];
    const minute = minutes(L.hm);
    // The local date before (for a one-date block past midnight).
    const prev = dateBefore(L.date);
    const b = day ? blockAt(schedule, day, minute, L.date, prev) : null;
    if (b) out.push(b.action);
    else if (schedule.base !== 'ems') {
      out.push({ kind: 'strategy', strategy: schedule.base });
    } else out.push(null);
  }
  return out;
}

const STRATEGY_WORDS: Record<TextLang, Record<Strategy, string>> = {
  nl: {
    ems: 'laagste rekening (het plan kiest)',
    self: 'nul op de meter',
    self_charge: 'goedkoop laden, verder nul op de meter',
    trade: 'handelen met het net',
    hold: 'bewaren',
    no_grid_charge: 'niet laden uit het net',
    no_discharge: 'niet ontladen',
  },
  en: {
    ems: 'lowest bill (the plan chooses)',
    self: 'zero on the meter',
    self_charge: 'charge cheap, otherwise zero on the meter',
    trade: 'trade with the grid',
    hold: 'hold',
    no_grid_charge: 'no charging from the grid',
    no_discharge: 'no discharging',
  },
};

/** A block action in words, for the page and the run record. */
export function actionText(a: BlockAction, lang: TextLang = 'nl'): string {
  if (a.kind === 'charge' && a.empty) {
    return pick(
      lang,
      `laden ${intText(a.w, lang)} W (lege accu een beetje bijladen)`,
      `charging ${intText(a.w, lang)} W (a little for the empty battery)`
    );
  }
  if (a.kind === 'charge') {
    return pick(
      lang,
      `laden ${intText(a.w, lang)} W${a.own ? ' (Laad vannacht, jouw knop)' : ''}`,
      `charging ${intText(a.w, lang)} W${a.own ? ' (Charge tonight, your button)' : ''}`
    );
  }
  if (a.kind === 'discharge') {
    return pick(
      lang,
      `ontladen ${intText(a.w, lang)} W`,
      `discharging ${intText(a.w, lang)} W`
    );
  }
  return STRATEGY_WORDS[lang][a.strategy];
}

/**
 * 0.4.1 (flow card "set the default strategy"): the stored schedule with
 * another default strategy; the blocks stay. An unknown strategy changes
 * nothing.
 */
export function withBase(raw: unknown, strategy: unknown): Schedule {
  const { schedule } = readSchedule(raw);
  return STRATEGIES.includes(strategy as Strategy)
    ? { ...schedule, base: strategy as Strategy }
    : schedule;
}
