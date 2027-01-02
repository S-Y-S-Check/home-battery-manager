import { periodAt, periodOf, prevPeriod, daysIn } from './period';
import type { ReportKind, ReportPeriod } from './period';
import { weekNo, type WeekStart } from '../week';

/**
 * 0.6.2: when the signal "a report is ready" goes out (flow card
 * `report_ready`): at most once per week, month or year, never for a period
 * that ended before its tick was set, and not for one that is long gone. A
 * report of one day (0.7.7, M178) has no signal: it would come every day.
 *
 * Pure: no Homey, no clock, no storage.
 */

/** App setting: `{week, month, year, timeline}`, all off by default. */
export const REPORT_SETTINGS_KEY = 'reportSettings';
/** Meta: `ReportSent`. */
export const REPORT_SENT_META = 'reportSent';

export const REPORT_KINDS: readonly ReportKind[] = ['week', 'month', 'year'];

export interface ReportSettings extends Record<ReportKind, boolean> {
  /** The same text on Homey's timeline. */
  timeline: boolean;
}

/** Only a real `true` switches something on. */
export function readReportSettings(raw: unknown): ReportSettings {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<
    string,
    unknown
  >;
  return {
    week: r.week === true,
    month: r.month === true,
    year: r.year === true,
    timeline: r.timeline === true,
  };
}

/**
 * The last handled period per kind; null = none yet. 0.6.3: a week always by
 * its number ("2026-W51"), also when it began on Sunday: as text "S" stands
 * before "W", so a stored "2026-S51" would be older than every "W" of its
 * year and the signal would go silent until January.
 */
export interface ReportSent extends Record<ReportKind, string | null> {
  v: 1;
}

/** Damaged parts are null: that kind starts again, without a signal. */
export function readReportSent(raw: string | null): ReportSent {
  let r: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(raw ?? 'null') as Record<string, unknown> | null;
    if (parsed?.v === 1) r = parsed;
  } catch {
    // as if there were none
  }
  const key = (kind: ReportKind): string | null => {
    const p = periodOf(kind, r[kind]);
    return p && markOf(p);
  };
  return { v: 1, week: key('week'), month: key('month'), year: key('year') };
}

/** What is kept of a handled period. */
const markOf = (p: ReportPeriod): string =>
  p.kind === 'week' ? weekNo(p.key) : p.key;

/** Later than this many days a signal is no news any more. */
const LATE_DAYS: Record<ReportKind, number> = { week: 3, month: 10, year: 10 };
/** So long the comparison with the battery of the last day may take. */
const EVAL_WAIT_HOURS = 3;

export interface ReadyAsk {
  /** Local date and hour. */
  today: string;
  hour: number;
  /** 0.6.3: where a week begins (app setting). */
  weekStart: WeekStart;
  /** The report hour of tab Meldingen. */
  reportHour: number;
  /** The last day worked out; null = no signal goes out this time. */
  keptTo: string | null;
  /** The first one, while earlier days are still to be done; else null. */
  keptFrom: string | null;
  /** Whether the evaluation (`ems:eval`) of a date is there. */
  evalReady: (date: string) => boolean;
}

/**
 * The periods to give a signal for, and the state to keep. The state must be
 * stored before anything is sent.
 */
export function dueReports(
  state: ReportSent,
  settings: ReportSettings,
  ask: ReadyAsk
): { fire: Array<ReportPeriod<ReportKind>>; state: ReportSent } {
  const { today, hour, reportHour, weekStart } = ask;
  const fire: Array<ReportPeriod<ReportKind>> = [];
  const next = { ...state };
  for (const kind of REPORT_KINDS) {
    const p = prevPeriod(periodAt(kind, today, weekStart));
    const mark = markOf(p);
    const sent = state[kind];
    // Also after a clock that went back: later than this one was handled.
    if (sent !== null && sent >= mark) continue;
    // 0 on the first day after the period.
    const late = daysIn(p.to, today) - 2;
    if (sent !== null && settings[kind] && late <= LATE_DAYS[kind]) {
      const complete =
        ask.keptTo !== null &&
        ask.keptTo >= p.to &&
        (ask.keptFrom === null || ask.keptFrom <= p.from);
      if (hour < reportHour || !complete) continue;
      const waited = late > 0 || hour >= reportHour + EVAL_WAIT_HOURS;
      if (!waited && !ask.evalReady(p.to)) continue;
      fire.push(p);
    }
    next[kind] = mark;
  }
  return { fire, state: next };
}
