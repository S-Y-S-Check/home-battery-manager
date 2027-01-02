import { localTimestamp } from '../db/time';
import type { AwayPeriod } from '../ems/away';
import { LATE_MS, readPlanned } from '../ems/planned-runs';
import { readSteering, type SteeringPeriod } from '../ems/steering';
import { readTonight, tonightOver } from '../ems/tonight';
import {
  ENERGY_KEY,
  ENERGY_META,
  ENERGY_SOURCE,
  ENERGY_VERSION,
  energyDays,
} from '../ems/year-energy';
import { readSelection } from '../recorder/selection';
import { clampRetentionDays } from '../recorder/summarizer';
import {
  REPORT_KEY,
  REPORT_META,
  REPORT_SOURCE,
  REPORT_VERSION,
  reportDays,
} from '../report/day';
import { addDays } from '../roles/battery-periods';
import { careful } from './care';
import type { CoreSide, Kept, SettingsIn, SettingsOut } from './inside';
import type { BackupSum } from './types';

/**
 * 0.7.2: what becomes of every setting and every note (`meta`) of the app when
 * a back-up is made and put back. Each name is in one box and no more; a name
 * in the code that is in none makes `lists.test.ts` fail, so whoever adds one
 * has to say what a back-up does with it.
 *
 * Pure: no Homey, no clock.
 */

// --------------------------------------------------------------- the settings

/** The choices of the user: in the file, and back out of it. */
export const KEEP: readonly string[] = [
  'planSettings',
  'emsReserve',
  'planDefaultsV',
  'batteryModel',
  'emsBatteries',
  'emsSchedule',
  'emsSelfMode',
  'emsSunHold',
  'emsEmptyCharge',
  'emsShave',
  'emsShaveW',
  'emsShaveHelp',
  'profileOptions',
  'feedIn',
  'emsSteering',
  'roles',
  'solarPlanes',
  'solarLocation',
  'emsGroup',
  'emsMains',
  'appliances',
  'lamps',
  'peakNames',
  'recSelection',
  'recEnabled',
  'recRawRetentionDays',
  'emsAway',
  'notifySettings',
  'emsTone',
  'reportSettings',
  'weekStart',
  'pageTheme',
  'pageLevel',
  'pageShut',
  'pageLater',
];

/** [S] Never out of the file: asked again after a back-up was put back. */
export const ASK: readonly string[] = ['emsMode', 'emsNoOther'];

/** [S] What goes on now: never out of the file, only back on the way back. */
export const GOING: readonly string[] = [
  'emsTonight',
  'emsEmptyBlock',
  'emsPlanned',
  'emsStopped',
];

/** Of this installation. */
export const HERE: readonly string[] = [
  'dbName',
  'databaseLayer',
  'backupLast',
  'liveByPage',
  'diagRuns',
  'diagAppStart',
  'diagSelfTest',
  'diagDevices',
  'diagControlWatch',
  'diagDumps',
  'diagMoments',
  'diagRegisterIntervalMin',
  'diagReadFieldNames',
];

/**
 * [S] What is taken away with the settings of the back-up, beside the choices
 * it does not have; and what the way back brings back, beside `KEEP`.
 */
export const RUN: readonly string[] = ['emsNoOther', ...GOING];

// ------------------------------------------------------------------ the notes

/** In the file, and put together with those of now (`merge.ts`). */
export const NOTES_KEEP: readonly string[] = [
  'schema_version',
  'signal_id_top',
  'sum_quarter_next',
  'sum_hour_next',
  'sum_day_next',
  'signal_breaks',
  'signalAliases',
  'reportDays',
  'energyDays',
  'evalRedone',
  'importFormula',
  'cold_learned',
  'profileCalm',
  'profileTempOn',
  'profileTemps',
  'solar_backtest',
  'insights_backfill_done',
  'insights_backfill_nolog',
  'insights_backfill_replaced_done',
  'device_merges',
  'deviceAliases',
  'applianceGood',
  'plugsSeen',
  'ownBatteries',
  'sunHold',
  'peakShave',
  'socketCheck',
];

/** What was told to the user: of now; of the file when now has none. */
export const NOTES_SAID: readonly string[] = [
  'notifySent',
  'reportSent',
  'weatherSent',
  'saidWords',
  'staleSent',
  'goneDevices',
];

/** What goes on: of now, or none, as after any start of the app. */
export const NOTES_NOW: readonly string[] = [
  'battery.watch',
  'flow.cards',
  'socHigh',
  'liveSchedule',
  'liveSaleWatch',
  'livePin',
  'batteryUsed',
  'solar_kept',
  'prune_last_day',
  'priceMoney',
  'liveNeedsTold',
  'gridSilentTold',
];

/** Hangs on the settings: of now when those stay, else none. */
export const NOTES_SETTINGS: readonly string[] = [
  'gridFailover',
  'awayState',
  'noGrid',
];

/**
 * [S] Always empty after a back-up was put back. Empty, not gone, for the
 * first two: without them the app looks at the tile of the battery, and that
 * can give an order (`live.ts`, handBack). `houseSideSince` empty: a home
 * without a plug at the battery has its days worked out once more.
 */
export const NOTES_EMPTY: readonly string[] = [
  'liveDue',
  'groupRestore',
  'houseSideSince',
];
export const NOTES_NEVER: readonly string[] = [
  'deviceReplace',
  'last_open',
  'restore',
];

/** The note with everything that is no row; only in the file. */
export const INSIDE_NOTE = 'backup';

/** The notes in the file. The last small charge of the battery counts on. */
export const IN_FILE: ReadonlySet<string> = new Set([
  ...NOTES_KEEP,
  ...NOTES_SAID,
  'battery.watch',
]);

// ----------------------------------------------------- after it was put back

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const list = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);

function unique<T>(all: readonly T[]): T[] {
  const seen = new Set<string>();
  return all.filter(x => {
    const text = JSON.stringify(x);
    return !seen.has(text) && seen.add(text);
  });
}

type Period = Record<string, unknown> & Pick<AwayPeriod, 'fromMs' | 'untilMs'>;
const periodsOf = (away: unknown): Period[] =>
  list(isObj(away) ? away.periods : null).filter(
    (p): p is Period => isObj(p) && typeof p.fromMs === 'number'
  );
const homeOf = (away: unknown): unknown[] =>
  list(isObj(away) ? away.home : null);

/**
 * [S] Niet thuis up to a moment: what went on then ends there, what still had
 * to come goes away. Else Live counts on an empty house again.
 */
const cut = (periods: readonly Period[], endMs: number): Period[] =>
  periods
    .filter(p => p.fromMs < endMs)
    .map(p => ({ ...p, untilMs: Math.min(p.untilMs ?? Infinity, endMs) }));

const stillOn = (periods: readonly Period[], nowMs: number): boolean =>
  periods.some(p => (p.untilMs ?? Infinity) > nowMs);

/** Who steered when: of the back-up until now begins, from there of now. */
function steeringOf(i: SettingsIn): SteeringPeriod[] {
  const at = localTimestamp(Math.floor(i.joinMs / 1000), i.zone).slice(0, 16);
  const then = readSteering(i.back.emsSteering).filter(p => p.from < at);
  const now = readSteering(i.now.emsSteering);
  if (then.length === 0) return now;
  // Named before the first measurement of now, and still so when that came.
  const last = now.filter(p => p.from < at).at(-1);
  return [
    ...then,
    ...(last === undefined || last.label === then.at(-1)?.label
      ? []
      : [{ from: at, label: last.label }]),
    ...now.filter(p => p.from >= at),
  ];
}

/**
 * What the settings are after a back-up was put back. One side whole; of both
 * only what is history. What still had to come (a run that was set ready, Niet
 * thuis) never comes along without a word: it is told ("Doe dit nog").
 */
export function settingsAfter(i: SettingsIn): SettingsOut {
  const { back, now, nowMs } = i;
  const mine = i.choice === 'now';
  const set: Kept = {};
  if (!mine) {
    for (const key of KEEP) {
      if ((back[key] ?? null) !== null) set[key] = back[key];
    }
  }
  const base = mine ? now : set;
  /** The settings of now stay as they are where nothing of then is added. */
  const adds = (all: unknown, was: unknown): boolean =>
    !mine || JSON.stringify(all) !== JSON.stringify(was);

  const steering = steeringOf(i);
  if (steering.length === 0) delete set.emsSteering;
  else if (adds(steering, readSteering(now.emsSteering))) {
    set.emsSteering = steering;
  }

  const awayThen = periodsOf(back.emsAway);
  const awayNow = periodsOf(now.emsAway);
  const periods = unique([
    ...cut(awayThen, i.madeMs),
    ...(mine ? awayNow : cut(awayNow, nowMs)),
  ]).sort((a, b) => a.fromMs - b.fromMs);
  const home = unique([...homeOf(back.emsAway), ...homeOf(now.emsAway)]);
  const away = isObj(base.emsAway) ? base.emsAway : null;
  if (periods.length === 0 && home.length === 0 && away === null) {
    delete set.emsAway;
  } else if (adds([periods, home], [awayNow, homeOf(now.emsAway)])) {
    set.emsAway = { keepOn: [], manualW: null, ...away, periods, home };
  }

  // The longest of the two: else the app throws the oldest minutes away in the
  // first night after all.
  const days = (s: Kept): number => clampRetentionDays(s.recRawRetentionDays);
  const longest = Math.max(days(back), days(now));
  if (longest !== days(base)) set.recRawRetentionDays = longest;

  // [S]
  set.liveByPage = true;
  if (mine) return { set, unset: [], unrecorded: [], planned: null };
  set.emsMode = 'shadow';
  if (isObj(set.emsGroup)) set.emsGroup = { ...set.emsGroup, intervene: false };
  Object.assign(set, careful(set, now));

  const recorded = readSelection(back.recSelection).devices;
  const ids = readPlanned(now.emsPlanned)
    .filter(p => p.off !== true && p.startMs + LATE_MS > nowMs)
    .map(p => p.id);
  const tonight = readTonight(now.emsTonight);
  const night = tonight !== null && !tonightOver(tonight, nowMs, i.zone);
  const gone = stillOn(awayNow, nowMs) || stillOn(awayThen, nowMs);
  return {
    set,
    unset: [...KEEP.filter(key => set[key] === undefined), ...RUN],
    unrecorded: Object.keys(readSelection(now.recSelection).devices).filter(
      id => recorded[id] === undefined
    ),
    planned:
      ids.length > 0 || night || gone ? { ids, night, away: gone } : null,
  };
}

// -------------------------------------------------------- the days, counted

type Rows = Parameters<CoreSide['sumOf']>[0];
/** Later than any row. */
const ALWAYS_S = 1e11;

/** Per day what the app worked out: use of the house, and money. */
export interface DaySums {
  kwh: Map<string, number>;
  eur: Map<string, number>;
}

/** From the rows as they stand; of a day the last one counts, as everywhere. */
export function daySums(storage: Rows): DaySums {
  const kwh = new Map<string, number>();
  for (const d of energyDays(
    storage.readContextFor([ENERGY_SOURCE], 0, ALWAYS_S, ENERGY_KEY)
  )) {
    if (d.quarters > 0 && Number.isFinite(d.houseKwh)) {
      kwh.set(d.date, d.houseKwh);
    }
  }
  const eur = new Map<string, number>();
  for (const d of reportDays(
    storage.readContextFor([REPORT_SOURCE], 0, ALWAYS_S, REPORT_KEY)
  )) {
    if (Array.isArray(d.eur) && d.eur.every(Number.isFinite)) {
      eur.set(d.date, d.eur[0] - d.eur[1]);
    }
  }
  return { kwh, eur };
}

/** Of whole days before `before` ("YYYY-MM-DD"). */
export function totalOf(days: DaySums, before: string): BackupSum {
  const of = (m: ReadonlyMap<string, number>): number[] =>
    [...m].filter(([date]) => date < before).map(([, x]) => x);
  const add = (xs: readonly number[]): number => xs.reduce((a, x) => a + x, 0);
  const kwh = of(days.kwh);
  const eur = of(days.eur);
  return {
    days: kwh.length,
    kwh: Math.round(add(kwh) * 10) / 10,
    eur: eur.length === 0 ? null : Math.round(add(eur) * 100) / 100,
  };
}

export const sumOf: CoreSide['sumOf'] = (storage, before) =>
  totalOf(daySums(storage), before);

interface Range {
  from: string;
  to: string;
}
const isDay = (x: unknown): x is string =>
  typeof x === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(x) &&
  Number.isFinite(Date.parse(x));
/** The days a note tells of; null: none, or it is damaged. */
export const rangeOf = (x: unknown): Range | null =>
  isObj(x) && isDay(x.from) && isDay(x.to) ? { from: x.from, to: x.to } : null;
const DAY_MS = 86_400_000;
/** Days from `a` up to and including `b`; 0 when `b` is earlier. */
const daysIn = (a: string, b: string): number => {
  const n = (Date.parse(b) - Date.parse(a)) / DAY_MS;
  return Number.isFinite(n) ? Math.max(0, Math.round(n) + 1) : 0;
};
/** So far back the comparison per day is done again (shadow.ts). */
const COMPARED_DAYS = 60;

/**
 * Days that are still to be worked out again after a back-up was put back: of
 * the report, the energy and the comparison the one with the most.
 */
export function daysLeft(
  storage: Parameters<CoreSide['daysLeft']>[0],
  today: string
): number {
  const note = (key: string): Record<string, unknown> => {
    try {
      const v: unknown = JSON.parse(String(storage.getMeta(key)));
      return isObj(v) ? v : {};
    } catch {
      return {};
    }
  };
  const last = addDays(today, -1);
  const report = note(REPORT_META);
  const now = report.v === REPORT_VERSION;
  const older = rangeOf(report.old);
  const first = [rangeOf(report)?.from, older?.from]
    .filter(x => x !== undefined)
    .sort()[0];
  /** Not done yet, of the days from `from` on. */
  const open = (done: Range | null, from: string): number =>
    done === null
      ? daysIn(from, last)
      : daysIn(from, addDays(done.from, -1)) +
        daysIn(addDays(done.to, 1), last);
  if (first === undefined) return 0;
  const energy = note(ENERGY_META);
  // The energy goes back to 1 January, in January to that of last year.
  const year = `${addDays(today, -31).slice(0, 4)}-01-01`;
  const mark = storage.getMeta('evalRedone') ?? '';
  const compared = addDays(today, -COMPARED_DAYS);
  return Math.max(
    open(now ? rangeOf(report) : null, first),
    open(
      energy.v === ENERGY_VERSION ? rangeOf(energy) : null,
      first > year ? first : year
    ),
    mark.startsWith('from ')
      ? daysIn([mark.slice(5), first, compared].sort().at(-1)!, last)
      : 0
  );
}
