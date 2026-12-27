import {
  localDateStart,
  localDayStart,
  nextLocalDayStart,
  parseLocalTimestamp,
} from '../db/time';
import type { HourUse } from './appliances';
import type { DayLoad } from './learner';
import { localTime, type ConsumptionProfile } from './planner';

/**
 * 0.5.6: "Niet thuis". While nobody is home the plan counts with the
 * use of an empty house (always-on use plus what the user says stays on;
 * from the second day what the app measured while away), and the quarters
 * of such a period do not train the consumption profile.
 *
 * One app setting (`emsAway`) holds the periods. The app never switches it
 * on or off by itself and reads no presence: the page and the flow cards
 * do. Nothing in the house is switched and the reserve, the limits and the
 * steering stay as they are: only the expected use in the plan changes.
 *
 * Pure: no Homey, no clock, no I/O.
 */

export const AWAY_KEY = 'emsAway';

const Q = 900_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
/** A period that ended longer ago than the learner looks back is dropped. */
const KEEP_MS = 45 * DAY;
const MAX_PERIODS = 120;
const MAX_LONG_MS = 366 * DAY;
const MAX_KEEP_ON = 50;
const MAX_HOME = 30;
export const AWAY_MANUAL_MAX_W = 9000;
/** The away level is measured over this many days back. */
export const AWAY_MEASURE_DAYS = 14;
/**
 * An hour of the day needs this many away quarters to count as measured:
 * one finished away day gives them, so the level is measured from day two.
 */
export const AWAY_HOUR_SAMPLES = 4;
/** From this many measured hours the level is called measured. */
const MEASURED_HOURS = 12;

export interface AwayPeriod {
  /** On a quarter. */
  fromMs: number;
  /** null = until switched off. */
  untilMs: number | null;
  /** 'day' = a past day marked afterwards. */
  src: 'page' | 'flow' | 'day';
}

export interface AwaySettings {
  /**
   * Sorted by start, at most 120, ended more than 45 days ago dropped. They
   * may overlap: each stays its own entry, so ending one keeps the others.
   */
  periods: AwayPeriod[];
  /** Device ids of the plugs (role 'fixed') that stay on. */
  keepOn: string[];
  /** The user's own number (W, 0-9000), or null. */
  manualW: number | null;
  /** Dates answered "was home" (at most 30). */
  home: string[];
}

export const EMPTY_AWAY: AwaySettings = {
  periods: [],
  keepOn: [],
  manualW: null,
  home: [],
};

const isDate = (x: unknown): x is string =>
  typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);

/** The date `n` days after `date` (calendar days, no clock). */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + n * DAY)
    .toISOString()
    .slice(0, 10);
}

/**
 * Sorted by start. Only a period that lies wholly inside the one before it
 * (or begins at the same moment) is taken in; one that begins later and
 * reaches further stays its own entry, also behind one without an end:
 * switching off now must not take a period planned for later with it.
 */
function tidy(list: readonly AwayPeriod[], nowMs: number): AwayPeriod[] {
  const sorted = list
    .filter(
      p =>
        Number.isFinite(p.fromMs) &&
        (p.untilMs === null ||
          (Number.isFinite(p.untilMs) && p.untilMs > p.fromMs)) &&
        (p.untilMs === null || p.untilMs >= nowMs - KEEP_MS)
    )
    .map(p => ({ ...p }))
    .sort((a, b) => a.fromMs - b.fromMs);
  const out: AwayPeriod[] = [];
  for (const p of sorted) {
    const last = out[out.length - 1];
    if (last !== undefined && p.fromMs === last.fromMs) {
      if (last.untilMs !== null) {
        last.untilMs =
          p.untilMs === null ? null : Math.max(last.untilMs, p.untilMs);
      }
      continue;
    }
    // Wholly inside an earlier one (the starts are sorted).
    if (
      out.some(o =>
        o.untilMs === null
          ? p.untilMs === null
          : p.untilMs !== null && p.untilMs <= o.untilMs
      )
    )
      continue;
    out.push(p);
  }
  return out.slice(-MAX_PERIODS);
}

/** Only well-formed settings; anything else is left out. */
export function readAway(raw: unknown, nowMs: number): AwaySettings {
  if (typeof raw !== 'object' || raw === null) {
    return { periods: [], keepOn: [], manualW: null, home: [] };
  }
  const r = raw as Record<string, unknown>;
  const periods: AwayPeriod[] = [];
  if (Array.isArray(r.periods)) {
    for (const x of r.periods.slice(0, 4 * MAX_PERIODS)) {
      if (typeof x !== 'object' || x === null) continue;
      const p = x as Record<string, unknown>;
      if (typeof p.fromMs !== 'number' || !Number.isFinite(p.fromMs)) continue;
      const open = p.untilMs === null || p.untilMs === undefined;
      if (
        !open &&
        (typeof p.untilMs !== 'number' || !Number.isFinite(p.untilMs))
      )
        continue;
      periods.push({
        fromMs: p.fromMs - (p.fromMs % Q),
        untilMs: open ? null : (p.untilMs as number),
        src: p.src === 'flow' || p.src === 'day' ? p.src : 'page',
      });
    }
  }
  const keepOn = Array.isArray(r.keepOn)
    ? [
        ...new Set(
          r.keepOn.filter(
            (x): x is string =>
              typeof x === 'string' && x !== '' && x.length <= 100
          )
        ),
      ].slice(0, MAX_KEEP_ON)
    : [];
  const home = Array.isArray(r.home)
    ? [...new Set(r.home.filter(isDate))].sort().slice(-MAX_HOME)
    : [];
  return {
    periods: tidy(periods, nowMs),
    keepOn,
    manualW: manualOk(r.manualW),
    home,
  };
}

function manualOk(x: unknown): number | null {
  return typeof x === 'number' &&
    Number.isFinite(x) &&
    x >= 0 &&
    x <= AWAY_MANUAL_MAX_W
    ? Math.round(x)
    : null;
}

/** The period that holds moment `tMs`, or null. */
export function awayAt(s: AwaySettings, tMs: number): AwayPeriod | null {
  for (const p of s.periods) {
    if (p.fromMs > tMs) break;
    if (p.untilMs === null || tMs < p.untilMs) return p;
  }
  return null;
}

/**
 * The end of the unbroken away time around `tMs` (periods may overlap or
 * touch): null = until switched off, undefined = not away at `tMs`.
 */
export function awayUntil(
  s: AwaySettings,
  tMs: number
): number | null | undefined {
  let end = tMs;
  let away = false;
  for (const p of s.periods) {
    if (p.fromMs > end) break;
    if (p.untilMs === null) return null;
    if (p.untilMs > end) {
      end = p.untilMs;
      away = true;
    }
  }
  return away ? end : undefined;
}

/** The first period that begins after `nowMs`, or null. */
export function awayNext(s: AwaySettings, nowMs: number): AwayPeriod | null {
  return s.periods.find(p => p.fromMs > nowMs) ?? null;
}

const holds = (p: AwayPeriod, tMs: number): boolean =>
  p.fromMs <= tMs && (p.untilMs === null || tMs < p.untilMs);

/**
 * Away from now (the running quarter) until `untilMs`, or until switched
 * off (null). While it is on already, only the end changes. An end that
 * has passed changes nothing.
 */
export function switchOn(
  s: AwaySettings,
  nowMs: number,
  untilMs: number | null,
  src: 'page' | 'flow'
): AwaySettings {
  if (untilMs !== null && !(untilMs > nowMs)) return s;
  const running = awayAt(s, nowMs);
  const period: AwayPeriod = {
    fromMs: running?.fromMs ?? nowMs - (nowMs % Q),
    untilMs,
    src: running?.src === 'day' ? src : (running?.src ?? src),
  };
  // Every period that holds now becomes this one; later ones stay.
  return {
    ...s,
    periods: tidy([...s.periods.filter(p => !holds(p, nowMs)), period], nowMs),
  };
}

/**
 * Ends every period that holds now: the running quarter counts as home
 * again. Periods planned for later stay, also one that begins before the
 * running one would have ended.
 */
export function switchOff(s: AwaySettings, nowMs: number): AwaySettings {
  if (awayAt(s, nowMs) === null) return s;
  const end = nowMs - (nowMs % Q);
  return {
    ...s,
    periods: tidy(
      s.periods.flatMap(p =>
        !holds(p, nowMs) ? [p] : end > p.fromMs ? [{ ...p, untilMs: end }] : []
      ),
      nowMs
    ),
  };
}

export type AwayError = 'order' | 'past' | 'long' | 'format';

/** A period from … until …; it may have begun already, not have ended. */
export function addPeriod(
  s: AwaySettings,
  fromMs: number,
  untilMs: number,
  nowMs: number
): { settings: AwaySettings; error: 'order' | 'past' | 'long' | null } {
  if (
    !Number.isFinite(fromMs) ||
    !Number.isFinite(untilMs) ||
    untilMs <= fromMs
  )
    return { settings: s, error: 'order' };
  if (untilMs <= nowMs) return { settings: s, error: 'past' };
  if (untilMs - fromMs > MAX_LONG_MS) return { settings: s, error: 'long' };
  return {
    settings: {
      ...s,
      periods: tidy(
        [...s.periods, { fromMs: fromMs - (fromMs % Q), untilMs, src: 'page' }],
        nowMs
      ),
    },
    error: null,
  };
}

/** Takes the period that begins at `fromMs` away. */
export function removePeriod(s: AwaySettings, fromMs: number): AwaySettings {
  return { ...s, periods: s.periods.filter(p => p.fromMs !== fromMs) };
}

/**
 * A past day afterwards: "was away" makes the whole local day a period (it
 * no longer trains the profile at the next learning), "was home" keeps it
 * as a day at home and stops the hint for that day: the day is cut out of
 * every period that covers it, whatever made that period.
 */
export function markDay(
  s: AwaySettings,
  date: string,
  away: boolean,
  timeZone: string
): AwaySettings {
  if (!isDate(date)) return s;
  const startS = localDateStart(date, timeZone);
  if (startS === null) return s;
  const fromMs = startS * 1000;
  const untilMs = nextLocalDayStart(startS, timeZone) * 1000;
  const home = s.home.filter(d => d !== date);
  if (away) {
    return {
      ...s,
      home,
      // No drop by age here: the caller's readAway does that.
      periods: tidy([...s.periods, { fromMs, untilMs, src: 'day' }], 0),
    };
  }
  return {
    ...s,
    home: [...home, date].sort().slice(-MAX_HOME),
    periods: s.periods.flatMap(p =>
      p.fromMs >= untilMs || (p.untilMs !== null && p.untilMs <= fromMs)
        ? [p]
        : [
            ...(p.fromMs < fromMs ? [{ ...p, untilMs: fromMs }] : []),
            ...(p.untilMs === null || p.untilMs > untilMs
              ? [{ ...p, fromMs: untilMs }]
              : []),
          ]
    ),
  };
}

/**
 * Epoch ms of a local date ("YYYY-MM-DD") and time ("HH:mm") in the time
 * zone of the Homey, or NaN: a phone in another time zone gives the same
 * moment, because the page sends the text, not its own clock.
 */
export function localToMs(date: string, hm: string, timeZone: string): number {
  if (!isDate(date) || typeof hm !== 'string') return NaN;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return NaN;
  return parseLocalTimestamp(
    `${date} ${m[1]!.padStart(2, '0')}:${m[2]}:00`,
    timeZone
  );
}

/**
 * For the learner: is this quarter (local date, slot 0-95) away? undefined
 * when no period touches [fromMs, toMs). On the day the clock goes back two
 * quarters share a slot: away when either is.
 */
export function awaySlots(
  s: AwaySettings,
  fromMs: number,
  toMs: number,
  timeZone: string
): ((date: string, slot: number) => boolean) | undefined {
  let days: Map<string, Uint8Array> | undefined;
  for (const p of s.periods) {
    const a = Math.max(p.fromMs, fromMs - (fromMs % Q));
    const b = Math.min(p.untilMs ?? toMs, toMs);
    for (let t = a; t < b; t += Q) {
      const L = localTime(t, timeZone);
      days ??= new Map();
      let d = days.get(L.date);
      if (d === undefined) {
        d = new Uint8Array(96);
        days.set(L.date, d);
      }
      d[L.slot] = 1;
    }
  }
  if (days === undefined) return undefined;
  const map = days;
  return (date, slot) => map.get(date)?.[slot] === 1;
}

/**
 * Changes only when the away quarters of finished days change (the days
 * the learner reads): then the profile is learned again at once.
 */
export function pastKey(
  s: AwaySettings,
  nowMs: number,
  timeZone: string
): string {
  const today = localDayStart(Math.floor(nowMs / 1000), timeZone) * 1000;
  return s.periods
    .filter(p => p.fromMs < today)
    .map(p => `${p.fromMs}-${Math.min(p.untilMs ?? today, today)}`)
    .join(',');
}

export interface MeasuredAway {
  /** Per hour of the day the median house load while away (W), or null. */
  hourW: Array<number | null>;
  quarters: number;
  days: number;
  meanW: number | null;
}

const median = (xs: number[]): number => {
  const a = [...xs].sort((x, y) => x - y);
  const m = a.length >> 1;
  return a.length % 2 === 1 ? a[m]! : (a[m - 1]! + a[m]!) / 2;
};

/**
 * What the house used in the away quarters of the last 14 finished days:
 * the median per hour of the day; an hour needs 4 quarters. Null without
 * any away quarter.
 */
export function measuredAway(
  days: readonly DayLoad[],
  isAway: (date: string, slot: number) => boolean,
  today: string,
  houseMaxW: number
): MeasuredAway | null {
  const from = addDays(today, -AWAY_MEASURE_DAYS);
  const perHour: number[][] = Array.from({ length: 24 }, () => []);
  let quarters = 0;
  let sum = 0;
  let n = 0;
  for (const d of days) {
    if (d.date < from || d.date >= today) continue;
    let any = false;
    d.load.forEach((x, slot) => {
      if (x === null || x > houseMaxW || !isAway(d.date, slot)) return;
      perHour[slot >> 2]!.push(x);
      quarters += 1;
      sum += x;
      any = true;
    });
    if (any) n += 1;
  }
  if (quarters === 0) return null;
  return {
    hourW: perHour.map(xs =>
      xs.length >= AWAY_HOUR_SAMPLES ? Math.round(median(xs)) : null
    ),
    quarters,
    days: n,
    meanW: Math.round(sum / quarters),
  };
}

export interface AwayLoad {
  /** 24: the expected house load while nobody is home (W). */
  hourW: number[];
  meanW: number;
  kwhDay: number;
  /** measured: at least 12 hours of the day come from measurement. */
  source: 'manual' | 'measured' | 'estimate';
  baseW: number;
  baseFrom: 'usage' | 'profile';
  /** The plugs that stay on: their mean extra over the day (W). */
  parts: Array<{ id: string; name: string; w: number }>;
  measuredHours: number;
}

/**
 * What a plug that stays on adds per hour of the day (W): its usual use
 * (the mean of working day and weekend; a day type with only zeros is left
 * out) above its own lowest hour, which the always-on use holds already.
 */
export function plugExtra(hours: HourUse): number[] {
  const kinds = [hours.werkdag, hours.weekend].filter(
    a => a.length === 24 && a.some(x => x > 0)
  );
  if (kinds.length === 0) return Array<number>(24).fill(0);
  const w = Array.from(
    { length: 24 },
    (_, h) => (kinds.reduce((t, a) => t + (a[h] ?? 0), 0) / kinds.length) * 1000
  );
  const low = Math.min(...w);
  return w.map(x => Math.max(0, x - low));
}

const meanOf = (xs: readonly number[]): number =>
  xs.reduce((t, x) => t + x, 0) / (xs.length || 1);

/** The house load of an empty house, per hour of the day. */
export function awayLoad(i: {
  /** Sluipverbruik (`usage.ts`); null = the 10th percentile of the profile. */
  baseW: number | null;
  profile: ConsumptionProfile;
  keepOn: ReadonlyArray<{ id: string; name: string; hours: HourUse }>;
  manualW: number | null;
  measured: MeasuredAway | null;
}): AwayLoad {
  let baseW = 0;
  let baseFrom: AwayLoad['baseFrom'] = 'profile';
  if (i.baseW !== null && Number.isFinite(i.baseW) && i.baseW >= 0) {
    baseW = i.baseW;
    baseFrom = 'usage';
  } else {
    const known = [...i.profile.werkdag, ...i.profile.weekend]
      .filter((x): x is number => x !== null && Number.isFinite(x))
      .sort((a, b) => a - b);
    if (known.length > 0) {
      baseW = known[Math.floor((known.length - 1) * 0.1)]!;
    }
  }
  const extras = i.keepOn.map(p => ({ p, w: plugExtra(p.hours) }));
  const parts = extras.map(e => ({
    id: e.p.id,
    name: e.p.name,
    w: Math.round(meanOf(e.w)),
  }));
  let measuredHours = 0;
  let hourW = Array.from({ length: 24 }, (_, h) => {
    const m = i.measured?.hourW[h];
    if (m !== null && m !== undefined && Number.isFinite(m) && m >= 0) {
      measuredHours += 1;
      return m;
    }
    return baseW + extras.reduce((t, e) => t + e.w[h]!, 0);
  });
  let source: AwayLoad['source'] =
    measuredHours >= MEASURED_HOURS ? 'measured' : 'estimate';
  const manual = manualOk(i.manualW);
  if (manual !== null) {
    hourW = Array<number>(24).fill(manual);
    source = 'manual';
  }
  hourW = hourW.map(x => Math.round(x));
  return {
    hourW,
    meanW: Math.round(meanOf(hourW)),
    kwhDay: Math.round(hourW.reduce((t, x) => t + x, 0) / 10) / 100,
    source,
    baseW: Math.round(baseW),
    baseFrom,
    parts,
    measuredHours,
  };
}

/**
 * The planner's input: per quarter the away load (W), null outside a
 * period; undefined when no quarter of the horizon is away. A period
 * without an end is away for the whole horizon.
 */
export function awayLoadFor(
  s: AwaySettings,
  load: AwayLoad,
  startMs: number,
  n: number,
  timeZone: string
): Array<number | null> | undefined {
  let any = false;
  const out = Array<number | null>(Math.max(0, n)).fill(null);
  for (let k = 0; k < out.length; k++) {
    const t = startMs + k * Q;
    if (awayAt(s, t) === null) continue;
    const w = load.hourW[localTime(t, timeZone).slot >> 2];
    if (w === undefined || !Number.isFinite(w) || w < 0) continue;
    out[k] = w;
    any = true;
  }
  return any ? out : undefined;
}

/** 07:00 up to 23:00, as quarters of the day. */
const DAY_FROM = 28;
const DAY_TO = 92;
const EMPTY_MIN_QUARTERS = 56;

/**
 * A finished day that stayed near the always-on use between 07:00 and
 * 23:00: at least 56 quarters with a value, 90 % of them at most
 * `baseW + max(150, 0.75 × baseW)` and their mean at most
 * `baseW + max(100, 0.5 × baseW)`. ◐ The thresholds are a first choice.
 */
export function emptyDay(
  day: DayLoad,
  baseW: number
): { meanW: number } | null {
  if (!Number.isFinite(baseW) || baseW < 0) return null;
  const xs = day.load
    .slice(DAY_FROM, DAY_TO)
    .filter((x): x is number => x !== null);
  if (xs.length < EMPTY_MIN_QUARTERS) return null;
  const quiet = baseW + Math.max(150, 0.75 * baseW);
  if (xs.filter(x => x <= quiet).length < 0.9 * xs.length) return null;
  const mean = meanOf(xs);
  if (mean > baseW + Math.max(100, 0.5 * baseW)) return null;
  return { meanW: Math.round(mean) };
}

/**
 * 0.7.2: a whole day at this or less is no empty house: a fridge alone takes
 * more. Then the grid meter measures nothing, as that of a battery without a
 * meter linked to it. A new user got "were you away?" every day.
 */
const DEAD_W = 5;

/** "Was home" answered this often in 30 days stops the hint. */
const HOME_STOP = 3;

export interface EmptyDay {
  date: string;
  meanW: number;
  /** 0.7.2: not empty but not measured (`DEAD_W`). */
  dead?: true;
}

/**
 * The finished days of the last `back` days that looked empty and are not
 * known yet: not (partly) inside a period between 07:00 and 23:00 and not
 * answered "was home". Newest first. None after three "was home" answers
 * in the last 30 days.
 */
export function emptyDays(
  days: readonly DayLoad[],
  s: AwaySettings,
  baseW: number | null,
  isAway: ((date: string, slot: number) => boolean) | undefined,
  today: string,
  back = 7
): EmptyDay[] {
  if (baseW === null) return [];
  const since = addDays(today, -30);
  if (s.home.filter(d => d >= since).length >= HOME_STOP) return [];
  const from = addDays(today, -back);
  const out: EmptyDay[] = [];
  for (const d of days) {
    if (d.date < from || d.date >= today || s.home.includes(d.date)) continue;
    if (isAway !== undefined) {
      let inside = false;
      for (let q = DAY_FROM; q < DAY_TO && !inside; q++) {
        inside = isAway(d.date, q);
      }
      if (inside) continue;
    }
    const e = emptyDay(d, baseW);
    if (e === null) continue;
    out.push({
      date: d.date,
      meanW: e.meanW,
      ...(e.meanW <= DEAD_W ? { dead: true as const } : {}),
    });
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1));
}

/**
 * The hint of today: yesterday looked empty. At most one a day
 * (`sentDate` = the date the last one was sent on).
 */
export function emptyHint(
  days: readonly DayLoad[],
  s: AwaySettings,
  baseW: number | null,
  isAway: ((date: string, slot: number) => boolean) | undefined,
  sentDate: string | undefined,
  today: string
): EmptyDay | null {
  if (sentDate !== undefined && sentDate >= today) return null;
  const yesterday = addDays(today, -1);
  return (
    emptyDays(days, s, baseW, isAway, today, 1).find(
      d => d.date === yesterday
    ) ?? null
  );
}

export interface BackState {
  /** Since when the house uses clearly more than an empty house. */
  aboveSinceMs: number | null;
  /** The date of the last "someone seems home" message. */
  sentDate: string | null;
  /** The last run that was above: a longer gap starts the hour again. */
  lastMs?: number | null;
}

const BACK_AFTER_MS = 2 * HOUR;
const BACK_FOR_MS = HOUR;
/** Runs come every 5 minutes: a gap above this is not "consecutive". */
const BACK_GAP_MS = 20 * 60_000;

/**
 * "Someone seems home while Not at home is still on": away for at least 2
 * hours, the house above `awayW + max(300, awayW)` for an hour of runs in a
 * row, and no run of a device that can wait in progress. At most one a
 * calendar day. ◐ The thresholds are a first choice. Nothing is switched.
 */
export function backHomeStep(
  st: BackState,
  i: {
    nowMs: number;
    date: string;
    period: AwayPeriod | null;
    houseNowW: number | null;
    awayW: number;
    runBusy: boolean;
  }
): { state: BackState; due: boolean } {
  const reset = {
    state: { aboveSinceMs: null, sentDate: st.sentDate, lastMs: null },
    due: false,
  };
  if (
    i.period === null ||
    i.nowMs - i.period.fromMs < BACK_AFTER_MS ||
    i.runBusy ||
    i.houseNowW === null ||
    !Number.isFinite(i.houseNowW) ||
    !(i.houseNowW > i.awayW + Math.max(300, i.awayW))
  ) {
    return reset;
  }
  const gap =
    st.lastMs !== null &&
    st.lastMs !== undefined &&
    i.nowMs - st.lastMs > BACK_GAP_MS;
  const since = st.aboveSinceMs === null || gap ? i.nowMs : st.aboveSinceMs;
  const due = i.nowMs - since >= BACK_FOR_MS && st.sentDate !== i.date;
  return {
    state: {
      aboveSinceMs: since,
      sentDate: due ? i.date : st.sentDate,
      lastMs: i.nowMs,
    },
    due,
  };
}

/** What the page and the flow cards ask (POST /away). */
export interface AwayDo {
  settings: AwaySettings;
  error: AwayError | null;
}

const moment = (x: unknown, timeZone: string): number => {
  if (typeof x !== 'object' || x === null) return NaN;
  const o = x as Record<string, unknown>;
  return localToMs(String(o.date ?? ''), String(o.time ?? ''), timeZone);
};

/**
 * One change to the setting: `{ do: 'on', until?: { date, time } | null }`
 * (a flow card gives `untilMs`), `{ do: 'off' }`, `{ do: 'period', from,
 * until }`, `{ do: 'remove', fromMs }`, `{ do: 'options', plug?, keepOn?,
 * manualW? }` and `{ do: 'day', date, away }` (a day before today only: 'past'
 * otherwise). Dates and times are local texts of the Homey's time zone. An
 * error leaves the setting as it was.
 *
 * 0.7.0: `plug: { id, on }` is one tick; a page that stood open does not put
 * the other ticks back. A page of 0.6.11 sends the whole list (`keepOn`).
 */
export function awayDo(
  s: AwaySettings,
  body: unknown,
  nowMs: number,
  timeZone: string,
  src: 'page' | 'flow' = 'page'
): AwayDo {
  const bad: AwayDo = { settings: s, error: 'format' };
  if (typeof body !== 'object' || body === null) return bad;
  const b = body as Record<string, unknown>;
  switch (b.do) {
    case 'on': {
      let untilMs: number | null = null;
      if (typeof b.untilMs === 'number') untilMs = b.untilMs;
      else if (b.until !== null && b.until !== undefined) {
        untilMs = moment(b.until, timeZone);
      }
      if (untilMs !== null) {
        if (!Number.isFinite(untilMs)) return bad;
        if (untilMs <= nowMs) return { settings: s, error: 'past' };
        const from = awayAt(s, nowMs)?.fromMs ?? nowMs;
        if (untilMs - from > MAX_LONG_MS) return { settings: s, error: 'long' };
      }
      return { settings: switchOn(s, nowMs, untilMs, src), error: null };
    }
    case 'off':
      return { settings: switchOff(s, nowMs), error: null };
    case 'period': {
      const fromMs = moment(b.from, timeZone);
      const untilMs = moment(b.until, timeZone);
      if (!Number.isFinite(fromMs) || !Number.isFinite(untilMs)) return bad;
      return addPeriod(s, fromMs, untilMs, nowMs);
    }
    case 'remove':
      return typeof b.fromMs === 'number' && Number.isFinite(b.fromMs)
        ? { settings: removePeriod(s, b.fromMs), error: null }
        : bad;
    case 'options': {
      const next = { ...s };
      if (b.keepOn !== undefined) {
        if (!Array.isArray(b.keepOn)) return bad;
        next.keepOn = readAway({ keepOn: b.keepOn }, nowMs).keepOn;
      }
      if (b.plug !== undefined) {
        const { id, on } = (b.plug ?? {}) as { id?: unknown; on?: unknown };
        if (typeof id !== 'string' || !id || typeof on !== 'boolean')
          return bad;
        const rest = next.keepOn.filter(x => x !== id);
        const list = on ? [id, ...rest] : rest;
        next.keepOn = readAway({ keepOn: list }, nowMs).keepOn;
      }
      if (b.manualW !== undefined) {
        if (b.manualW !== null && manualOk(b.manualW) === null) return bad;
        next.manualW = manualOk(b.manualW);
      }
      return { settings: next, error: null };
    }
    case 'day':
      if (
        !isDate(b.date) ||
        typeof b.away !== 'boolean' ||
        localDateStart(b.date, timeZone) === null
      )
        return bad;
      // Afterwards only: today or later would switch Not at home on.
      if (b.date >= localTime(nowMs, timeZone).date)
        return { settings: s, error: 'past' };
      return {
        settings: readAway(markDay(s, b.date, b.away, timeZone), nowMs),
        error: null,
      };
    default:
      return bad;
  }
}
