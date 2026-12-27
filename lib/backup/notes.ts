import {
  BATTERY_WATCH_META,
  readBatteryWatch,
  type BatteryWatch,
} from '../ems/battery-watch';
import {
  FORMULA_SEEN_META,
  readFormulaSeen,
  seeFormula,
} from '../ems/energy-tax';
import { SOCKET_CHECK_META } from '../ems/socket-check';
import { ENERGY_META, ENERGY_VERSION } from '../ems/year-energy';
import { SIGNAL_TOP_META } from '../db/merge';
import { META, SIGNAL_BREAKS_META, readBreaks } from '../recorder/summarizer';
import { parseAliases, SIGNAL_ALIASES_META } from '../report/alias';
import { REPORT_META, REPORT_VERSION } from '../report/day';
import { addDays } from '../roles/battery-periods';
import {
  NOTES_EMPTY,
  NOTES_NEVER,
  NOTES_NOW,
  NOTES_SAID,
  NOTES_SETTINGS,
  rangeOf,
} from './lists';

/**
 * 0.7.2: the notes of the app (`meta`) after the days of now came in beside
 * those of a back-up (`merge.ts`). What the app learned: the back-up, filled up
 * with now. What was told and what goes on: now, as after any start of the app.
 *
 * Asked twice: for everything, and at the start of the app for the last part.
 * The second answer is worked out from the back-up and from now again, not from
 * the first one, so it never matters how often it is done.
 *
 * Pure: no database, no clock.
 */

type Note = (key: string) => string | null;
type Obj = Record<string, unknown>;

export interface NotesIn {
  /** Of the work file: the back-up, or what the first part made of it. */
  then: Note;
  now: Note;
  choice: 'backup' | 'now';
  nowS: number;
  /** The last part, at the start of the app: `then` is what the first made. */
  last: boolean;
  /** The first part only: the first day that got something of now. */
  firstDay: string | null;
  /** Now began after the back-up had ended: no minute is in both. */
  apart: boolean;
  /** As it was measured: since when the battery is empty (epoch s). */
  emptyS: number | null;
  /** The number of a signal of now in the work file; null: it is not in it. */
  signal: (id: number) => number | null;
  /** The same, with a new number for one that was merged away. */
  signalOrNew: (id: number) => number;
  /** The highest number that was given to a signal. */
  top: () => number;
  /** Where the counters of a meter begin anew: signal -> quarter. */
  breaks: ReadonlyMap<number, number>;
  /** From here on nothing is summarised yet (epoch s). */
  next: { quarter: number; hour: number; day: number };
}

const isObj = (x: unknown): x is Obj =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const parse = (text: string | null): unknown => {
  try {
    return JSON.parse(String(text));
  } catch {
    return null;
  }
};
const obj = (text: string | null): Obj => {
  const x = parse(text);
  return isObj(x) ? x : {};
};
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);
const unique = <T>(all: readonly T[]): T[] =>
  all.filter((x, i) => all.findIndex(y => same(x, y)) === i);

/** Learned once: of the back-up; of now when that has none. */
const LEARNED = [
  'cold_learned',
  'profileCalm',
  'profileTempOn',
  'solar_backtest',
] as const;
/** Lists of what was done or seen: of both. */
const LISTS = [
  'insights_backfill_done',
  'insights_backfill_nolog',
  'insights_backfill_replaced_done',
  'ownBatteries',
] as const;
/** Sums per day of the last two weeks, newest first (tab System). */
const PER_DAY = ['sunHold', 'peakShave'] as const;
const MOST_ROWS = 20;
const MOST_DAYS = 14;
const MOST_MONTHS = 13;

/** When a row began (ms); the newest goes first. */
const begin = (row: unknown): number =>
  isObj(row) && typeof row.on === 'number' ? row.on : 0;

/** Rows of two lists by one field, newest first; `both`: when both have it. */
function byField(
  a: unknown,
  b: unknown,
  field: string,
  both: (x: number, y: number) => number
): Obj[] {
  const out = new Map<string, Obj>();
  const rows = (x: unknown): Obj[] =>
    list(x).filter((r): r is Obj => isObj(r) && typeof r[field] === 'string');
  for (const r of rows(a)) out.set(r[field] as string, r);
  for (const r of rows(b)) {
    const was = out.get(r[field] as string);
    if (was === undefined) {
      out.set(r[field] as string, r);
      continue;
    }
    const sum: Obj = { ...was, ...r };
    for (const [k, v] of Object.entries(r)) {
      const w = was[k];
      if (typeof v === 'number' && typeof w === 'number') sum[k] = both(w, v);
    }
    out.set(r[field] as string, sum);
  }
  return [...out.values()].sort((x, y) =>
    String(x[field]) < String(y[field]) ? 1 : -1
  );
}

/**
 * `sunHold` and `peakShave`: of both, per day. The day of the back-up itself
 * adds up when no minute is in both. What the back-up had is kept beside it
 * (`b`) for the last part; the app writes the note without it.
 */
function perDay(i: NotesIn, key: string): Obj | null {
  if (i.then(key) === null && i.now(key) === null) return null;
  const { b, ...then } = obj(i.then(key));
  const was = i.last && isObj(b) ? b : { rows: then.rows, days: then.days };
  const now = obj(i.now(key));
  const both = i.apart
    ? (x: number, y: number) => Math.round((x + y) * 1000) / 1000
    : Math.max;
  const months =
    then.months === undefined
      ? {}
      : {
          months: byField(then.months, now.months, 'month', Math.max).slice(
            0,
            MOST_MONTHS
          ),
        };
  return {
    ...then,
    ...now,
    // [S] What it was doing: of now. Empty, not absent: without it the app
    // throws the days away as well.
    st: now.st ?? {},
    rows: unique([...list(now.rows), ...list(was.rows)])
      .sort((x, y) => begin(y) - begin(x))
      .slice(0, MOST_ROWS),
    days: byField(was.days, now.days, 'date', both).slice(0, MOST_DAYS),
    ...months,
    b: was,
  };
}

/**
 * [S] The battery, as the app of now looks at it. How long it has been empty
 * comes from the charge that was measured: an installation without a plan does
 * not count it, and a note of the back-up is old. The last small charge counts
 * for a day, so the latest one that either of them knows.
 */
function batteryWatch(i: NotesIn): BatteryWatch {
  const watch = readBatteryWatch(i.now(BATTERY_WATCH_META));
  const then = readBatteryWatch(i.then(BATTERY_WATCH_META));
  if (i.emptyS !== null) {
    watch.drained = Math.min(watch.drained ?? Infinity, i.emptyS * 1000);
  }
  const { topped } = then;
  if (
    topped !== undefined &&
    topped <= i.nowS * 1000 &&
    topped > (watch.topped ?? 0)
  ) {
    watch.topped = topped;
    watch.brought = then.brought;
  }
  return watch;
}

/**
 * The days that are worked out again, a few with every plan run: from the first
 * day that got something of now. Until then the rows of now count (`mg`).
 */
function daysAgain(i: NotesIn, firstDay: string): Record<string, string> {
  const before = addDays(firstDay, -1);
  /** What this version did, up to that day. */
  const done = (x: Obj, version: number): Obj => {
    const r = x.v === version ? rangeOf(x) : null;
    if (r === null || r.from > before) return {};
    return { from: r.from, to: r.to < before ? r.to : before };
  };
  const out: Record<string, string> = {};
  const then = obj(i.then(REPORT_META));
  const now = obj(i.now(REPORT_META));
  const all = [then, then.old, now, now.old]
    .map(rangeOf)
    .filter(r => r !== null);
  if (all.length > 0) {
    out[REPORT_META] = JSON.stringify({
      v: REPORT_VERSION,
      ...done(then, REPORT_VERSION),
      old: {
        from: all.map(r => r.from).sort()[0],
        to: all
          .map(r => r.to)
          .sort()
          .at(-1),
        // Not for their prices: a day nobody knows those of any more keeps
        // what it cost.
        same: 1,
      },
    });
  }
  if (i.then(ENERGY_META) !== null) {
    out[ENERGY_META] = JSON.stringify({
      v: ENERGY_VERSION,
      ...done(obj(i.then(ENERGY_META)), ENERGY_VERSION),
    });
  }
  const mark = i.then('evalRedone') ?? '';
  const open = mark.startsWith('from ') ? mark.slice(5) : firstDay;
  out.evalRedone = `from ${open < firstDay ? open : firstDay}`;
  return out;
}

/** Every note that changes; null: it goes away. */
export function mergedNotes(i: NotesIn): Map<string, string | null> {
  const { then, now } = i;
  const out = new Map<string, string | null>();
  // What only the back-up knows is in this database already: these rules are
  // for what now knows as well.

  // What the app learned.
  // The look back at the sun too, whatever settings are kept: it is of before
  // yesterday, or of other panels, so the app does it once more in its first
  // minutes, with the days of both. That of now looks new and knows few days:
  // the plan went by it until the next night.
  for (const key of LEARNED) {
    if (now(key) !== null && then(key) === null) out.set(key, now(key));
  }
  for (const key of LISTS) {
    if (now(key) === null) continue;
    const all = [...list(parse(then(key))), ...list(parse(now(key)))];
    out.set(key, JSON.stringify([...new Set(all)]));
  }
  if (now('device_merges') !== null) {
    const all = new Map<string, unknown>();
    for (const note of [then, now]) {
      for (const m of list(parse(note('device_merges')))) {
        if (isObj(m)) all.set(`${String(m.from)}>${String(m.to)}`, m);
      }
    }
    out.set('device_merges', JSON.stringify([...all.values()]));
  }
  if (now('deviceAliases') !== null) {
    out.set(
      'deviceAliases',
      JSON.stringify({
        ...obj(then('deviceAliases')),
        ...obj(now('deviceAliases')),
      })
    );
  }
  const formula = readFormulaSeen(now(FORMULA_SEEN_META));
  if (formula !== null) {
    const was = readFormulaSeen(then(FORMULA_SEEN_META));
    out.set(
      FORMULA_SEEN_META,
      JSON.stringify(
        was === null ? formula : seeFormula(was, formula.text, formula.since)
      )
    );
  }
  if (now('profileTemps') !== null) {
    const a = obj(then('profileTemps'));
    const b = obj(now('profileTemps'));
    const past = [a.past, b.past].filter(x => typeof x === 'string').sort();
    out.set(
      'profileTemps',
      JSON.stringify({
        ...b,
        past: past.at(-1) ?? null,
        d: { ...(isObj(a.d) ? a.d : {}), ...(isObj(b.d) ? b.d : {}) },
      })
    );
  }
  // Since when a plug is there: the first; its last good reading: the last.
  for (const key of ['plugsSeen', 'applianceGood'] as const) {
    if (now(key) === null) continue;
    const all = obj(then(key));
    for (const [id, x] of Object.entries(obj(now(key)))) {
      const was = all[id] as string | number | undefined;
      const mine = x as string | number;
      const first = key === 'plugsSeen';
      if (was === undefined || (first ? mine < was : mine > was)) all[id] = x;
    }
    out.set(key, JSON.stringify(all));
  }
  for (const key of PER_DAY) {
    const note = perDay(i, key);
    if (note !== null) out.set(key, JSON.stringify(note));
  }

  // [S] A plug at the battery that still has to prove itself goes on with that.
  const checks = {
    ...obj(then(SOCKET_CHECK_META)),
    ...(i.choice === 'now' ? obj(now(SOCKET_CHECK_META)) : {}),
  };
  out.set(
    SOCKET_CHECK_META,
    Object.keys(checks).length === 0 ? '' : JSON.stringify(checks)
  );

  // What was told, what goes on, and what hangs on the settings.
  for (const key of NOTES_SAID) {
    if (now(key) === null) continue;
    out.set(
      key,
      key === 'notifySent'
        ? JSON.stringify({ ...obj(then(key)), ...obj(now(key)) })
        : now(key)
    );
  }
  for (const key of NOTES_NOW) out.set(key, now(key));
  for (const key of NOTES_SETTINGS) {
    out.set(key, i.choice === 'now' ? now(key) : null);
  }
  const watch = batteryWatch(i);
  if (Object.keys(watch).length > 0) {
    out.set(BATTERY_WATCH_META, JSON.stringify(watch));
  }
  // [S] Nothing is owed to the battery: the app was not on Live and had given
  // it back, or this would not have begun.
  for (const key of NOTES_EMPTY) out.set(key, '');
  for (const key of NOTES_NEVER) out.set(key, null);

  // The numbers of the signals of now, in its own notes.
  const aliases = unique([
    ...parseAliases(then(SIGNAL_ALIASES_META)),
    ...parseAliases(now(SIGNAL_ALIASES_META)).map(a => ({
      ...a,
      from: i.signalOrNew(a.from),
      to: i.signalOrNew(a.to),
    })),
  ]);
  if (aliases.length > 0) {
    out.set(SIGNAL_ALIASES_META, JSON.stringify(aliases));
  }
  const breaks = new Map([...readBreaks({ getMeta: then }), ...i.breaks]);
  for (const [id, ts] of readBreaks({ getMeta: now })) {
    const here = i.signal(id);
    if (here !== null) breaks.set(here, ts);
  }
  const open = [...breaks].filter(([, ts]) => ts >= i.next.quarter);
  if (open.length > 0 || then(SIGNAL_BREAKS_META) !== null) {
    out.set(SIGNAL_BREAKS_META, JSON.stringify(Object.fromEntries(open)));
  }
  out.set(META.quarterNext, String(i.next.quarter));
  out.set(META.hourNext, String(i.next.hour));
  out.set(META.dayNext, String(i.next.day));

  if (i.firstDay !== null) {
    for (const [key, text] of Object.entries(daysAgain(i, i.firstDay))) {
      out.set(key, text);
    }
  }
  // Last: the lines above may have given out numbers.
  const top = Number(then(SIGNAL_TOP_META));
  out.set(SIGNAL_TOP_META, String(Math.max(i.top(), top || 0)));
  return out;
}
