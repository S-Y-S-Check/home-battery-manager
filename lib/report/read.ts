import { localDate, localDateStart } from '../db/time';
import type { ContextRow, Storage } from '../db/types';
import { EVAL_KEY, EVAL_SOURCE } from '../ems/evaluate-day';
import { addDays } from '../roles/battery-periods';
import type { WeekStart } from '../week';
import { aliasLookup, parseAliases, SIGNAL_ALIASES_META } from './alias';
import { REPORT_KEY, REPORT_SOURCE, reportDays, type ReportDay } from './day';
import { dayDetail, type ReportDaySource } from './hours';
import { reportRange } from './keeper';
import {
  Accumulator,
  comparable,
  comparableCosts,
  daysBeforeDay,
  daysIn,
  isWhole,
  listPeriods,
  MIN_COMPARE_DAYS,
  monthSlices,
  periodOf,
  prevPeriod,
  sameLastYear,
  type ListedPeriod,
  type ReportData,
  type ReportEval,
  type ReportPeriod,
  type ReportTotals,
} from './period';

/**
 * 0.6.2: the answers of GET /report/:kind/:key. Reads only the two small
 * rows per day (`report:day`, `ems:eval`), one calendar month at a time:
 * each month is added up and let go, and other work gets a turn before the
 * next one. Nothing is kept: a new question is worked out again.
 *
 * 0.7.7 (M178): a report of one day also reads the quarters of that day
 * (`hours.ts`), and nothing of them of any other day.
 */

/**
 * - `bad`: no such period
 * - `none`: no measured, finished day in it
 * - `files`: a year without SQLite would read too much
 * - `db`: the database is not open, or reading failed
 */
export type ReportCode = 'bad' | 'none' | 'files' | 'db';

export interface ReportList {
  ok: true;
  /** The first and last day worked out; null before the first one. */
  first: string | null;
  last: string | null;
  /** Finished days still to be worked out. */
  todo: number;
  /** Steering is Off: no day is worked out now. */
  off: boolean;
  weeks: ListedPeriod[];
  months: ListedPeriod[];
  years: ListedPeriod[];
}

export type ReportAnswer =
  ReportList | { ok: true; data: ReportData } | { ok: false; code: ReportCode };

export interface ReportAsk {
  nowMs: number;
  timeZone: string;
  /** Version of the app. */
  app: string;
  /** 0.6.3: where a week begins (app setting). */
  weekStart: WeekStart;
  capKwh: number;
  /** The recorded grid meter ("<device>/<capability>"), or null. */
  gridKey: string | null;
  /** Steering is Off (for the list). */
  off?: boolean;
  /** Without the periods to compare with (the signal needs none). */
  alone?: boolean;
  /** 0.7.7 (M178): for the hours of one day; absent or null = no hours. */
  daySource?: () => ReportDaySource | null;
}

/**
 * A day is evaluated at most this many days later (`evaluateDays` looks
 * back 14 days); the row stands at the moment it was worked out.
 */
const EVAL_LATER_DAYS = 15;

const yesterdayOf = (nowS: number, timeZone: string): string =>
  addDays(localDate(nowS, timeZone), -1);

export function reportList(
  storage: Storage,
  ask: Pick<ReportAsk, 'nowMs' | 'timeZone' | 'weekStart' | 'gridKey' | 'off'>
): ReportList {
  const yesterday = yesterdayOf(Math.floor(ask.nowMs / 1000), ask.timeZone);
  const kept = reportRange(storage);
  const grid = storage.listSignals().find(s => s.key === ask.gridKey);
  const start =
    grid === undefined ? null : localDate(grid.firstSeen, ask.timeZone);
  let todo = 0;
  if (kept === null) {
    if (start !== null) todo = daysIn(start, yesterday);
  } else {
    todo = daysIn(addDays(kept.to, 1), yesterday);
    if (start !== null) todo += daysIn(start, addDays(kept.from, -1));
  }
  return {
    ok: true,
    first: kept?.from ?? null,
    last: kept?.to ?? null,
    todo,
    off: ask.off === true,
    ...(kept === null
      ? { weeks: [], months: [], years: [] }
      : listPeriods(kept.from, yesterday, ask.weekStart)),
  };
}

const pause = (): Promise<void> =>
  new Promise(resolve => setImmediate(resolve));

/** The kept days of one calendar month (or a part of it), as `addUp` reads. */
function* daysOfMonth(
  storage: Storage,
  month: { from: string; to: string },
  timeZone: string
): Generator<ReportDay> {
  const at = (date: string): number => localDateStart(date, timeZone)!;
  const read = (fromS: number, toS: number): ReportDay[] =>
    reportDays(storage.readContextFor([REPORT_SOURCE], fromS, toS, REPORT_KEY));
  if (storage.kind === 'files') {
    yield* read(at(month.from), at(addDays(month.to, 1)));
    return;
  }
  for (let d = month.from; d <= month.to; d = addDays(d, 1)) {
    yield* read(at(d), at(d) + 1);
  }
}

/**
 * 0.6.3 (owner, 22-12: the tab began with a November without one whole
 * day): how many days were measured whole, of the newest finished month and,
 * when that has too few, of the newest finished week. At most 38 small rows,
 * a month at a time; only their number stays.
 */
async function countWhole(
  storage: Storage,
  list: ReportList,
  timeZone: string
): Promise<void> {
  for (const periods of [list.months, list.weeks]) {
    const p = periods.find(x => !x.partial);
    if (p === undefined) continue;
    const whole = new Set<string>();
    for (const month of monthSlices(p.from, p.to)) {
      await pause();
      for (const d of daysOfMonth(storage, month, timeZone)) {
        if (isWhole(d) && d.date >= p.from && d.date <= p.to) whole.add(d.date);
      }
    }
    p.whole = whole.size;
    if (p.whole >= MIN_COMPARE_DAYS) return;
  }
}

const aliasesOf = (storage: Storage): ReturnType<typeof aliasLookup> =>
  aliasLookup(parseAliases(storage.getMeta(SIGNAL_ALIASES_META)));

/**
 * Adds the kept days of a period up, a calendar month at a time. The table
 * is found by time only, and holds every plan run as well: the row of a day
 * is read at its own moment (the start of the day, where the keeper puts
 * it), and the evaluations in stretches that do not overlap. Without SQLite
 * every read takes the file of a whole month: there one read per month for
 * both, on to the month in which the last evaluations stand.
 */
async function addUp(
  storage: Storage,
  period: ReportPeriod,
  last: string,
  timeZone: string,
  evals: boolean,
  seen: (day: ReportDay) => void = () => undefined
): Promise<Accumulator> {
  const sum = new Accumulator(period, last, aliasesOf(storage));
  const at = (date: string): number => localDateStart(date, timeZone)!;
  const files = storage.kind === 'files';
  const addDay = (day: ReportDay): void => {
    sum.addDay(day);
    seen(day);
  };
  // In the order written, so the newest evaluation of a day counts. Those of
  // days outside the period are left out by `addEval`.
  const addEvals = (rows: readonly ContextRow[]): void => {
    for (const row of rows) {
      if (row.source !== EVAL_SOURCE) continue;
      try {
        const d = JSON.parse(row.value ?? 'null') as ReportEval | null;
        if (typeof d?.date === 'string') sum.addEval(d);
      } catch {
        // a damaged row: that evaluation does not count
      }
    }
  };
  const reach = files && evals ? addDays(last, EVAL_LATER_DAYS) : last;
  for (const month of monthSlices(period.from, reach)) {
    await pause();
    const fromS = at(month.from);
    const toS = at(addDays(month.to, 1));
    if (files) {
      const rows = storage.readContextFor(
        evals ? [REPORT_SOURCE, EVAL_SOURCE] : [REPORT_SOURCE],
        fromS,
        toS,
        REPORT_KEY
      );
      for (const day of reportDays(rows)) addDay(day);
      addEvals(rows);
      continue;
    }
    for (const day of daysOfMonth(storage, month, timeZone)) addDay(day);
    if (evals) {
      addEvals(storage.readContextFor([EVAL_SOURCE], fromS, toS, EVAL_KEY));
    }
  }
  if (evals && !files) {
    await pause();
    const end = addDays(last, 1);
    addEvals(
      storage.readContextFor(
        [EVAL_SOURCE],
        at(end),
        at(addDays(end, EVAL_LATER_DAYS)),
        EVAL_KEY
      )
    );
  }
  return sum;
}

/** One report, or null when no finished day of the period was measured. */
export async function readReport(
  storage: Storage,
  period: ReportPeriod,
  ask: Omit<ReportAsk, 'gridKey'>
): Promise<ReportData | null> {
  const { timeZone } = ask;
  const yesterday = yesterdayOf(Math.floor(ask.nowMs / 1000), timeZone);
  if (period.from > yesterday) return null;
  const last = period.to < yesterday ? period.to : yesterday;
  const day = period.kind === 'day';
  const of: { row: ReportDay | null } = { row: null }; // 0.7.7 (M178)
  const sum = await addUp(storage, period, last, timeZone, true, d => {
    if (day && d.date === period.from) of.row = d;
  });
  const own = sum.totals();
  if (own.days === 0) return null;
  const span = daysIn(period.from, last);
  // Without SQLite the files of those months would come on top (memory).
  const fair =
    (day ? own.fullDays === 1 : comparable(own, span)) &&
    storage.kind !== 'files';
  const fairCosts = day ? own.netDays === 1 : comparableCosts(own, span);
  const beside = async (
    other: ReportPeriod | null
  ): Promise<ReportTotals | null> => {
    if (ask.alone || !fair || other === null) return null;
    const t = (await addUp(storage, other, other.to, timeZone, false)).totals();
    const otherSpan = daysIn(other.from, other.to);
    if (!comparable(t, otherSpan)) return null;
    // The costs only when both know the prices of enough whole days.
    return fairCosts && comparableCosts(t, otherSpan)
      ? t
      : { ...t, netPerDay: null };
  };
  const names = new Map(
    storage.listSignals().map(s => [s.id, s.deviceName] as const)
  );
  const data = sum.finish({
    prev: await beside(day ? daysBeforeDay(period) : prevPeriod(period)),
    lastYear: await beside(sameLastYear(period)),
    app: ask.app,
    madeAt: ask.nowMs,
    weekStart: ask.weekStart,
    capKwh: ask.capKwh,
    names,
  });
  if (data === null || of.row === null) return data;
  await pause();
  const detail = await dayDetail(
    storage,
    ask.daySource?.() ?? null,
    of.row,
    localDateStart(period.from, timeZone)!,
    Math.floor(ask.nowMs / 1000),
    timeZone,
    { names, idOf: aliasesOf(storage) }
  );
  return { ...data, ...detail };
}

/** What the route answers. Never throws: `failed` gets the error. */
export async function reportAnswer(
  storage: Storage | null,
  kind: string,
  key: string,
  ask: ReportAsk,
  failed: (error: unknown) => void = () => undefined
): Promise<ReportAnswer> {
  const list = kind === 'list' && key === 'all';
  const period = list ? null : periodOf(kind, key);
  if (!list && period === null) return { ok: false, code: 'bad' };
  if (storage === null) return { ok: false, code: 'db' };
  try {
    if (period === null) {
      const all = reportList(storage, ask);
      await countWhole(storage, all, ask.timeZone);
      return all;
    }
    if (period.kind === 'year' && storage.kind === 'files') {
      return { ok: false, code: 'files' };
    }
    const data = await readReport(storage, period, ask);
    return data === null ? { ok: false, code: 'none' } : { ok: true, data };
  } catch (error) {
    failed(error);
    return { ok: false, code: 'db' };
  }
}

/**
 * One piece of work at a time: the same question shares the answer that is
 * being made, another one waits its turn. An answer is not kept.
 */
export class OneAtATime<T> {
  private readonly open = new Map<string, Promise<T>>();
  private tail: Promise<void> = Promise.resolve();

  run(name: string, make: () => Promise<T>): Promise<T> {
    const shared = this.open.get(name);
    if (shared !== undefined) return shared;
    const work = this.tail.then(make).finally(() => this.open.delete(name));
    this.open.set(name, work);
    this.tail = work.then(
      () => undefined,
      () => undefined
    );
    return work;
  }
}
