import { localDate, parseLocalTimestamp } from '../db/time';
import { VERDICT_DAYS } from '../view/verdict';

/**
 * 0.4.19: who steered the battery, and the app's
 * plan against that real steering per period.
 *
 * While the app is in Shadow something else steers the battery: until
 * 13-12 14:05 the EMS scripts (flows in Homey), since then Sunpura AI
 * (Sunpura Plus app). The app cannot see who it is (the battery's mode is
 * not recorded, and the AI writes nothing through Homey), so the user names
 * the periods: "from 13-12 14:05: Sunpura AI". The comparison per day then
 * carries that name, and each period gets its own totals and the criteria
 * (C1 enough days, C2 the app at most as dear, C3 no day much
 * worse, C4 the model matches the meter). A day with two names is "mixed"
 * and left out of the totals.
 *
 * Pure: no Homey, no I/O.
 */

export const STEERING_KEY = 'emsSteering';

/** The app itself, also where nobody named it (app-steered.ts). */
export const APP_LABEL = 'de app (Live)';

/** Suggested names on the page (free text is fine too). */
export const STEERING_LABELS: readonly string[] = [
  'Sunpura AI',
  'zelfconsumptie van de accu',
  'andere app of flows',
  'handmatig',
  APP_LABEL,
];

/**
 * 0.7.2: the four checks (C1–C4) are about this many full days, the last ones
 * of a period. Before that one day that was more than € 0,25 dearer kept the
 * advice at "stay in Shadow" for as long as the period ran (up to 400 days).
 */
export const CHECK_DAYS = 14;

/** The name before the first period, or without any. */
export const DEFAULT_LABEL = 'andere sturing';

export interface SteeringPeriod {
  /** Local start, "YYYY-MM-DD HH:MM". */
  from: string;
  label: string;
}

const FROM_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/;

/** Only well-formed periods, oldest first; names at most 40 characters. */
export function readSteering(raw: unknown): SteeringPeriod[] {
  if (!Array.isArray(raw)) return [];
  const out: SteeringPeriod[] = [];
  for (const x of raw) {
    if (typeof x !== 'object' || x === null) continue;
    const { from, label } = x as Record<string, unknown>;
    if (typeof from !== 'string' || typeof label !== 'string') continue;
    const m = FROM_RE.exec(from.trim());
    const name = label.trim().slice(0, 40);
    if (!m || name === '') continue;
    out.push({ from: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`, label: name });
  }
  return out.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

export interface TimedPeriod extends SteeringPeriod {
  /** Start, epoch s. */
  startS: number;
  /** End (the next one's start), epoch s, or null = still running. */
  endS: number | null;
}

/** The periods with their start and end in epoch seconds. */
export function timedPeriods(
  periods: readonly SteeringPeriod[],
  timeZone: string
): TimedPeriod[] {
  const withStart = periods
    .map(p => ({
      ...p,
      startS: Math.floor(parseLocalTimestamp(`${p.from}:00`, timeZone) / 1000),
    }))
    .filter(p => Number.isFinite(p.startS));
  return withStart.map((p, i) => ({
    ...p,
    endS: i + 1 < withStart.length ? withStart[i + 1]!.startS : null,
  }));
}

/** The names that steered during [fromS, toS): one, or more = mixed. */
export function labelsBetween(
  periods: readonly TimedPeriod[],
  fromS: number,
  toS: number
): string[] {
  const out: string[] = [];
  if (periods.length === 0 || fromS < periods[0]!.startS) {
    out.push(DEFAULT_LABEL);
  }
  for (const p of periods) {
    if (p.startS >= toS) continue;
    if (p.endS !== null && p.endS <= fromS) continue;
    if (!out.includes(p.label)) out.push(p.label);
  }
  return out;
}

/** The parts of an evaluated day this needs (any EVAL_VERSION). */
export interface DayLike {
  date: string;
  quarters: number;
  planned: number;
  measured: { net: number } | null;
  actual?: { net: number };
  scripts?: { net: number };
  app: { net: number };
  self: { net: number };
  none: { cost: number };
}

/** So many quarters with every measurement make a whole day (of 92 to 100). */
export const WHOLE_DAY_QUARTERS = 88;

/** A day that counts: (almost) every quarter measured and planned. */
export function completeDay(d: DayLike): boolean {
  return d.quarters >= WHOLE_DAY_QUARTERS && d.planned >= d.quarters * 0.9;
}

/** The real steering of a day (model): 'actual', or 'scripts' before 0.4.19. */
export function actualNet(d: DayLike): number | null {
  const a = d.actual ?? d.scripts;
  return a && Number.isFinite(a.net) ? a.net : null;
}

export interface PeriodSummary {
  label: string;
  from: string;
  /** The next period's start, or null (still running). */
  to: string | null;
  /** Complete days of this period alone, oldest first. */
  dates: string[];
  /** Days that also had another name (left out). */
  mixed: number;
  /** Sums over `dates` (net €): measured, the real steering (model), app, … */
  measured: number | null;
  actual: number;
  app: number;
  self: number;
  none: number;
  /** Days on which the app was more than € 0,25 dearer than the real steering. */
  worseDays: string[];
  /**
   * 0.5.4 (idee 7): on how many of `dates` the app was cheaper than the
   * real steering (model), by more than half a cent ("4 van de 4 dagen").
   */
  betterDays?: number;
  /** Mean |real steering (model) − measured| per day (€), or null. */
  modelGap: number | null;
  /**
   * 0.7.2: of more than CHECK_DAYS days the last ones apart, that `criteria`
   * is about. Absent: `criteria` is about all of them.
   */
  recent?: Checked & { days: number };
  /** C1 ≥ 5 days · C2 app ≤ real · C3 no day > € 0,25 worse · C4 gap ≤ € 0,30. */
  criteria: { c1: boolean; c2: boolean; c3: boolean; c4: boolean | null };
  /**
   * 0.4.29 (owner, 16-12: "Oude scripts" from 1-10 was not shown): why there
   * is no day at all. 'before' = over before the first day the app worked
   * out (`firstDay`), 'future' = still to begin, 'none' = no whole day yet.
   */
  empty?: 'before' | 'future' | 'none';
  firstDay?: string;
}

/** What the checks go by, over some of the days of a period. */
type Checked = Pick<PeriodSummary, 'actual' | 'app' | 'worseDays' | 'modelGap'>;

const r2 = (x: number): number => Math.round(x * 100) / 100;
const sumOf = (ds: readonly DayLike[], f: (d: DayLike) => number): number =>
  r2(ds.reduce((s, d) => s + f(d), 0));

function checked(ds: readonly DayLike[]): Checked {
  const gaps = ds
    .filter(d => d.measured !== null)
    .map(d => Math.abs(actualNet(d)! - d.measured!.net));
  return {
    actual: sumOf(ds, d => actualNet(d)!),
    app: sumOf(ds, d => d.app.net),
    worseDays: ds
      .filter(d => d.app.net - actualNet(d)! > 0.25)
      .map(d => d.date),
    modelGap:
      gaps.length === 0
        ? null
        : r2(gaps.reduce((s, x) => s + x, 0) / gaps.length),
  };
}

/**
 * Per period (newest first), the complete days that had only its name,
 * summed, with the criteria. `dayRange` gives a date's [start, end) in epoch
 * seconds (the caller knows the time zone). 0.4.29: a period the user named
 * that has no day says why (`nowS` = now).
 */
export function periodSummaries(
  days: readonly DayLike[],
  periods: readonly TimedPeriod[],
  dayRange: (date: string) => [number, number] | null,
  nowS: number
): PeriodSummary[] {
  // The first day that counts, for a period that was over before it.
  const firstDay = days
    .filter(d => completeDay(d) && actualNet(d) !== null)
    .reduce<string | null>(
      (m, d) => (m === null || d.date < m ? d.date : m),
      null
    );
  const firstS = firstDay === null ? null : (dayRange(firstDay)?.[0] ?? null);
  const whyEmpty = (
    p: TimedPeriod
  ): Pick<PeriodSummary, 'empty' | 'firstDay'> =>
    p.startS > nowS
      ? { empty: 'future' }
      : firstS !== null && p.endS !== null && p.endS <= firstS
        ? { empty: 'before', firstDay: firstDay! }
        : { empty: 'none' };
  const groups = new Map<string, { days: DayLike[]; mixed: number }>();
  const keyOf = (p: { label: string; from: string }): string =>
    `${p.from}\u0000${p.label}`;
  const list: Array<{ label: string; from: string; to: string | null }> = [
    ...(periods.length === 0
      ? [{ label: DEFAULT_LABEL, from: '', to: null }]
      : []),
    ...periods.map((p, i) => ({
      label: p.label,
      from: p.from,
      to: i + 1 < periods.length ? periods[i + 1]!.from : null,
    })),
  ];
  for (const p of list) groups.set(keyOf(p), { days: [], mixed: 0 });
  for (const d of days) {
    const range = dayRange(d.date);
    if (range === null) continue;
    const touching = periods.filter(
      p => p.startS < range[1] && (p.endS === null || p.endS > range[0])
    );
    if (labelsBetween(periods, range[0], range[1]).length > 1) {
      for (const p of touching) {
        const g = groups.get(keyOf(p));
        if (g) g.mixed += 1;
      }
      continue;
    }
    const p = touching[0] ?? (periods.length === 0 ? list[0]! : null);
    if (p === null) continue;
    const g = groups.get(keyOf(p));
    if (!g || !completeDay(d) || actualNet(d) === null) continue;
    g.days.push(d);
  }
  const out: PeriodSummary[] = [];
  for (const [i, p] of list.entries()) {
    const g = groups.get(keyOf(p))!;
    const ds = [...g.days].sort((a, b) => (a.date < b.date ? -1 : 1));
    const bare = ds.length === 0 && g.mixed === 0;
    if (bare && periods.length === 0) continue;
    const withMeter = ds.filter(d => d.measured !== null);
    const whole = checked(ds);
    const last = ds.slice(-CHECK_DAYS);
    const recent = last.length < ds.length ? checked(last) : null;
    const c = recent ?? whole;
    out.push({
      label: p.label,
      from: p.from,
      to: p.to,
      dates: ds.map(d => d.date),
      mixed: g.mixed,
      measured:
        withMeter.length === ds.length && ds.length > 0
          ? sumOf(ds, d => d.measured!.net)
          : null,
      ...whole,
      self: sumOf(ds, d => d.self.net),
      none: sumOf(ds, d => d.none.cost),
      betterDays: ds.filter(d => d.app.net < actualNet(d)! - 0.005).length,
      ...(recent === null ? {} : { recent: { days: last.length, ...recent } }),
      criteria: {
        c1: ds.length >= VERDICT_DAYS.steering,
        c2: c.app <= c.actual,
        c3: c.worseDays.length === 0,
        c4: c.modelGap === null ? null : c.modelGap <= 0.3,
      },
      ...(bare ? whyEmpty(periods[i]!) : {}),
    });
  }
  return out.reverse();
}

/** The name(s) of a day, for the table: "Sunpura AI" or "EMS-scripts → Sunpura AI". */
export function dayLabel(
  periods: readonly TimedPeriod[],
  range: [number, number]
): string {
  return labelsBetween(periods, range[0], range[1]).join(' → ');
}

/** "13-12 14:05" from "2026-12-13 14:05". */
export function fromText(from: string): string {
  const m = FROM_RE.exec(from);
  return m ? `${m[3]}-${m[2]} ${m[4]}:${m[5]}` : from;
}

/** The local date of an epoch-seconds moment (re-exported for callers). */
export const dateOf = localDate;
