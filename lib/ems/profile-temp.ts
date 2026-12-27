import { dayKind, kindOfDay, type DayKind } from './holidays';
import { LEARN_B_CONFIG, type LearnResult } from './learner';
import { localTime, type ConsumptionProfile } from './planner';

/**
 * 0.5.6: does this house use more when it is colder outside? One
 * slope (W per degree) on the day means, per kind of day around its own
 * mean, and a strict gate: the plan only counts with it when the house's
 * own days prove it. A house heated with gas shows nothing (measured at the
 * owner's: +1.0 W per degree, uncertainty 2.5) and then the plan stays as it
 * was: `temperatureAdjust` gives null, so the planner gets no input.
 *
 * The gate (reasoned, not tuned on a real heat pump house, there is no such
 * data yet): 21 days with a temperature, 4 degrees between the cold and the
 * warm days, colder means more with the slope at 3 times its uncertainty or
 * beyond (heating side only) and at 12 W per degree or more, and a check on
 * the house's own days: each day forecast from the days before it must come
 * 5 % closer with the slope. To switch on, all of that must also hold
 * without the last 2 and without the last 4 days (so from day 25): the app
 * looks every day and real days come in spells, and without these two a
 * house without a link switched on at some time in a season in about half
 * of the made-up cases, with both in 2 to 4 % (see the season tests).
 *
 * The temperatures are day means of Open-Meteo's hours for the rounded
 * location (`lib/solar/weather.ts`), kept per date in the meta table
 * (`TEMP_LOG_KEY`, at most 120 values): the same source for learning and for
 * the days ahead, so a sensor in the sun cannot skew it.
 *
 * Pure: no Homey, no clock, no I/O.
 */

export interface TempDay {
  date: string;
  kind: DayKind;
  /** Mean house power of the day (W). */
  meanW: number;
  /** Mean outside temperature of the day (°C). */
  tempC: number;
  /** Weight, as the learner's: half after `halfLifeDays`. */
  w: number;
}

export type TempWhy =
  'ok' | 'off' | 'few_days' | 'flat' | 'no_relation' | 'no_gain' | 'wait';

export interface TempFit {
  on: boolean;
  why: TempWhy;
  /** W per degree warmer: negative = colder means more. 0 until fitted. */
  wPerC: number;
  /** The uncertainty of the slope (one standard error, W per degree). */
  se: number;
  /** Days with a house value and a temperature. */
  n: number;
  /** The coldest and the warmest of those days (°C). */
  minC: number;
  maxC: number;
  /** The usual temperature of each kind of day (°C). */
  refC: { werkdag: number | null; weekend: number | null };
  /** How much closer the day forecast came with the slope (%), or null. */
  gainPct: number | null;
}

export const TEMP = {
  MIN_DAYS: 21,
  MIN_RANGE_C: 4,
  MIN_T: 3,
  /**
   * The smallest slope that counts (W per degree colder), also to stay on.
   * A house without a link that passes the rest by chance shows 7 W per
   * degree (median, 11 at); a heat pump house several times that.
   */
  MIN_W_PER_C: 12,
  /**
   * To switch on, the gate must also have been open on the days up to this
   * many days ago: a chance link in a spell of weather rarely lasts.
   */
  CONFIRM_BACK: [2, 4],
  ON_GAIN: 0.05,
  MAX_PART: 0.3,
  KEEP_DAYS: 120,
  /** Once on, it stays on down to these (no flipping around the gate). */
  OFF_T: 2,
  OFF_GAIN: 0,
  /** The check: days before the first forecast day, and days forecast. */
  MIN_TRAIN: 14,
  MIN_TEST: 7,
  /** Hours with a temperature a day needs for a mean. */
  MIN_HOURS: 20,
} as const;

export const TEMP_LOG_KEY = 'profileTemps';
const LOG_V = 1;
/** Days ahead of today the log keeps (the forecast). */
const AHEAD_DAYS = 7;
const Q_MS = 900_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const r1 = (x: number): number => Math.round(x * 10) / 10;
const dayMs = (d: string): number => new Date(`${d}T12:00:00Z`).getTime();
const plusDays = (d: string, n: number): string =>
  new Date(dayMs(d) + n * 86_400_000).toISOString().slice(0, 10);

/** Per local date the mean temperature, for days with 20 hours or more. */
export function dayMeanTemps(
  hours: ReadonlyArray<{ t: number; temp: number | null }>,
  timeZone: string
): Map<string, number> {
  const sum = new Map<string, { s: number; n: number }>();
  for (const h of hours) {
    if (h.temp === null || !Number.isFinite(h.temp)) continue;
    const d = localTime(h.t, timeZone).date;
    const x = sum.get(d);
    if (x) {
      x.s += h.temp;
      x.n++;
    } else {
      sum.set(d, { s: h.temp, n: 1 });
    }
  }
  const out = new Map<string, number>();
  for (const [d, x] of sum) {
    if (x.n >= TEMP.MIN_HOURS) out.set(d, r1(x.s / x.n));
  }
  return out;
}

export interface TempLog {
  days: Map<string, number>;
  /** The local date of the last good request for the past 31 days. */
  past: string | null;
}

/** The kept day temperatures; a damaged value is an empty log. */
export function readTempLog(raw: string | null | undefined): TempLog {
  const days = new Map<string, number>();
  let past: string | null = null;
  if (typeof raw !== 'string' || raw === '') return { days, past };
  try {
    const x = JSON.parse(raw) as { v?: unknown; past?: unknown; d?: unknown };
    if (typeof x !== 'object' || x === null || x.v !== LOG_V) {
      return { days, past };
    }
    if (typeof x.past === 'string' && DATE_RE.test(x.past)) past = x.past;
    if (typeof x.d === 'object' && x.d !== null && !Array.isArray(x.d)) {
      for (const [d, t] of Object.entries(x.d)) {
        if (DATE_RE.test(d) && typeof t === 'number' && Number.isFinite(t)) {
          days.set(d, t);
        }
      }
    }
  } catch {
    // damaged: start again
  }
  return { days, past };
}

/**
 * The log with these days added (a newer value replaces the older one), as
 * the meta value: the last 120 days up to a week ahead of `today`. `past`:
 * the date a request for the past days succeeded (else kept as it was).
 */
export function mergeTempLog(
  raw: string | null | undefined,
  days: ReadonlyMap<string, number>,
  today: string,
  past?: string
): string {
  const log = readTempLog(raw);
  for (const [d, t] of days) {
    if (DATE_RE.test(d) && Number.isFinite(t)) log.days.set(d, r1(t));
  }
  const from = plusDays(today, -TEMP.KEEP_DAYS);
  const to = plusDays(today, AHEAD_DAYS);
  const kept = [...log.days]
    .filter(([d]) => d > from && d <= to)
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .slice(-TEMP.KEEP_DAYS);
  return JSON.stringify({
    v: LOG_V,
    past: past ?? log.past,
    d: Object.fromEntries(kept),
  });
}

/** Wait this long after a failed request for the past days. */
export const PAST_RETRY_MS = 6 * 3_600_000;

/** True when the past days were not asked today (and not just failed). */
export function pastTempsDue(
  past: string | null,
  today: string,
  triedAt: number | null,
  nowMs: number
): boolean {
  if (past === today) return false;
  return triedAt === null || nowMs - triedAt >= PAST_RETRY_MS;
}

/**
 * The learner's used days that have a temperature, oldest first. `away`
 * (the function the learner got): quarters with nobody home are left
 * out of the day's mean, and a day with more quarters away than at home is
 * left out whole, so a holiday in a mild or a cold spell is not read as a
 * link with the temperature.
 */
export function tempDays(
  learn: LearnResult,
  log: ReadonlyMap<string, number>,
  timeZone: string,
  halfLifeDays: number,
  houseMaxW: number = LEARN_B_CONFIG.houseMaxW,
  away?: (date: string, slot: number) => boolean
): TempDay[] {
  const used = new Set(learn.used);
  const days = learn.days.filter(d => used.has(d.date));
  if (days.length === 0) return [];
  const newest = Math.max(...days.map(d => dayMs(d.date)));
  const out: TempDay[] = [];
  for (const d of days) {
    const tempC = log.get(d.date);
    if (tempC === undefined || !Number.isFinite(tempC)) continue;
    let s = 0;
    let n = 0;
    let gone = 0;
    d.load.forEach((x, i) => {
      if (x !== null && Number.isFinite(x) && x <= houseMaxW) {
        if (away?.(d.date, i) === true) {
          gone++;
          return;
        }
        s += x;
        n++;
      }
    });
    if (n === 0 || gone > n) continue;
    const age = Math.round((newest - dayMs(d.date)) / 86_400_000);
    out.push({
      date: d.date,
      kind: dayKind(d, timeZone),
      meanW: s / n,
      tempC,
      w: Math.pow(0.5, age / halfLifeDays),
    });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

interface Pooled {
  slope: number;
  se: number;
  ref: { werkdag: number | null; weekend: number | null };
  mean: { werkdag: number | null; weekend: number | null };
}

const KINDS: readonly DayKind[] = ['werkdag', 'weekend'];

/**
 * One slope over both kinds of day, each around its own weighted means.
 * The uncertainty is the one for equal noise per day with unequal weights.
 * Null when the temperatures do not differ or there are too few days.
 */
function pooled(days: readonly TempDay[]): Pooled | null {
  const ref: Pooled['ref'] = { werkdag: null, weekend: null };
  const mean: Pooled['mean'] = { werkdag: null, weekend: null };
  let kinds = 0;
  for (const k of KINDS) {
    let sw = 0;
    let st = 0;
    let sy = 0;
    for (const d of days) {
      if (d.kind !== k) continue;
      sw += d.w;
      st += d.w * d.tempC;
      sy += d.w * d.meanW;
    }
    if (sw > 0) {
      ref[k] = st / sw;
      mean[k] = sy / sw;
      kinds++;
    }
  }
  let sxx = 0;
  let sxy = 0;
  let swxx = 0;
  let sw = 0;
  for (const d of days) {
    const x = d.tempC - ref[d.kind]!;
    const y = d.meanW - mean[d.kind]!;
    sxx += d.w * x * x;
    sxy += d.w * x * y;
    swxx += d.w * d.w * x * x;
    sw += d.w;
  }
  const df = days.length - kinds - 1;
  if (!(sxx > 1e-9) || df < 1 || !(sw > 0)) return null;
  const slope = sxy / sxx;
  let srr = 0;
  for (const d of days) {
    const r = d.meanW - mean[d.kind]! - slope * (d.tempC - ref[d.kind]!);
    srr += d.w * r * r;
  }
  const sigma2 = (srr / sw) * (days.length / df);
  return { slope, se: Math.sqrt((sigma2 * swxx) / (sxx * sxx)), ref, mean };
}

const limit = (x: number, max: number): number =>
  Math.max(-max, Math.min(max, x));

/**
 * Each day from the 15th on forecast from the days before it, with and
 * without the slope of those days: how much closer the day mean came (a
 * fraction), or null with fewer than 7 such days.
 */
export function walkForwardTempGain(
  days: readonly TempDay[]
): { gain: number; testDays: number } | null {
  let errPlain = 0;
  let errTemp = 0;
  let n = 0;
  for (let i = TEMP.MIN_TRAIN; i < days.length; i++) {
    const day = days[i]!;
    const before = days.slice(0, i);
    const fit = pooled(before);
    const usual = fit?.mean[day.kind] ?? null;
    const ref = fit?.ref[day.kind] ?? null;
    if (fit === null || usual === null || ref === null) continue;
    // The heating side only, limited as the plan's adjustment is.
    const adj =
      fit.slope < 0
        ? limit(fit.slope * (day.tempC - ref), TEMP.MAX_PART * usual)
        : 0;
    errPlain += Math.abs(usual - day.meanW);
    errTemp += Math.abs(usual + adj - day.meanW);
    n++;
  }
  if (n < TEMP.MIN_TEST || !(errPlain > 0)) return null;
  return { gain: (errPlain - errTemp) / errPlain, testDays: n };
}

function percentile(sorted: readonly number[], p: number): number {
  const i = (sorted.length - 1) * p;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (i - lo);
}

/** The fit for a switch that is off: nothing looked at. */
export const TEMP_OFF: TempFit = {
  on: false,
  why: 'off',
  wPerC: 0,
  se: 0,
  n: 0,
  minC: 0,
  maxC: 0,
  refC: { werkdag: null, weekend: null },
  gainPct: null,
};

/**
 * The slope and whether the plan may use it. `wasOn`: it was on the last
 * time, so it stays on a little below the gate (slope at 2 times its
 * uncertainty, a gain of 0 % or more). Switching on asks the same of the
 * days up to 2 and up to 4 days ago (`wait` until then).
 */
export function fitTemperature(
  days: readonly TempDay[],
  wasOn = false
): TempFit {
  const out = gateOf(days, wasOn);
  if (!out.on || wasOn) return out;
  const sorted = [...days].sort((a, b) => (a.date < b.date ? -1 : 1));
  for (const back of TEMP.CONFIRM_BACK) {
    if (!gateOf(sorted.slice(0, -back), false).on) {
      return { ...out, on: false, why: 'wait' };
    }
  }
  return out;
}

/** The gate on these days alone. */
function gateOf(days: readonly TempDay[], wasOn: boolean): TempFit {
  const sorted = [...days].sort((a, b) => (a.date < b.date ? -1 : 1));
  const temps = sorted.map(d => d.tempC).sort((a, b) => a - b);
  const out: TempFit = {
    ...TEMP_OFF,
    why: 'few_days',
    n: sorted.length,
    minC: temps.length ? r1(temps[0]!) : 0,
    maxC: temps.length ? r1(temps[temps.length - 1]!) : 0,
    refC: { werkdag: null, weekend: null },
  };
  if (sorted.length < TEMP.MIN_DAYS) return out;
  const fit = pooled(sorted);
  if (fit !== null) {
    out.wPerC = r1(fit.slope);
    out.se = r1(fit.se);
    out.refC = {
      werkdag: fit.ref.werkdag === null ? null : r1(fit.ref.werkdag),
      weekend: fit.ref.weekend === null ? null : r1(fit.ref.weekend),
    };
  }
  if (
    fit === null ||
    percentile(temps, 0.9) - percentile(temps, 0.1) < TEMP.MIN_RANGE_C
  ) {
    out.why = 'flat';
    return out;
  }
  // Colder means more, clearly: the slope below zero by `minT` times its
  // uncertainty. A flat house, or one that uses more when it is warm, stays
  // out (the cooling side is for later).
  const minT = wasOn ? TEMP.OFF_T : TEMP.MIN_T;
  if (
    !(fit.slope < 0) ||
    !(-fit.slope >= minT * fit.se) ||
    -fit.slope < TEMP.MIN_W_PER_C
  ) {
    out.why = 'no_relation';
    return out;
  }
  const check = walkForwardTempGain(sorted);
  out.gainPct = check === null ? null : r1(check.gain * 100);
  if (check === null || check.gain < (wasOn ? TEMP.OFF_GAIN : TEMP.ON_GAIN)) {
    out.why = 'no_gain';
    return out;
  }
  out.on = true;
  out.why = 'ok';
  return out;
}

/**
 * Per quarter from `t0` (ms, the start of the plan's first quarter) what the
 * house uses more or less than usual (W): slope × (the day's expected mean
 * temperature − the usual one of that kind of day), at most 30 % of the
 * profile's mean, the same for all quarters of a day. A day without a
 * temperature gets 0. Null (no planner input) when the gate is closed or
 * every quarter is 0.
 */
export function temperatureAdjust(
  fit: TempFit,
  dayTemp: ReadonlyMap<string, number>,
  t0: number,
  n: number,
  timeZone: string,
  profileMeanW: number,
  weekendDates?: ReadonlySet<string>
): number[] | null {
  if (!fit.on || !(fit.wPerC < 0) || !(profileMeanW > 0) || n <= 0) return null;
  const max = TEMP.MAX_PART * profileMeanW;
  const perDate = new Map<string, number>();
  const out: number[] = [];
  let any = false;
  for (let i = 0; i < n; i++) {
    const L = localTime(t0 + i * Q_MS, timeZone);
    let adj = perDate.get(L.date);
    if (adj === undefined) {
      const k = kindOfDay(L, weekendDates);
      const ref =
        fit.refC[k] ?? fit.refC[k === 'werkdag' ? 'weekend' : 'werkdag'];
      const temp = dayTemp.get(L.date);
      adj =
        ref === null || temp === undefined || !Number.isFinite(temp)
          ? 0
          : Math.round(limit(fit.wPerC * (temp - ref), max));
      if (Object.is(adj, -0)) adj = 0;
      perDate.set(L.date, adj);
    }
    if (adj !== 0) any = true;
    out.push(adj);
  }
  return any ? out : null;
}

/** A day of the plan the temperature changes, for the page. */
export interface TempPlanDay {
  date: string;
  /** The expected mean outside temperature (°C). */
  tempC: number;
  /** What the plan counts more (+) or less (−) on that day (kWh). */
  kwh: number;
}

/** What the page shows: the fit and the days of the plan it changes. */
export interface TempView extends TempFit {
  days: TempPlanDay[];
}

/** Per date of the plan the kWh the adjustment adds or takes off. */
export function tempPlanDays(
  adj: readonly number[] | null,
  dayTemp: ReadonlyMap<string, number>,
  t0: number,
  timeZone: string
): TempPlanDay[] {
  if (adj === null) return [];
  const wh = new Map<string, number>();
  adj.forEach((w, i) => {
    const d = localTime(t0 + i * Q_MS, timeZone).date;
    wh.set(d, (wh.get(d) ?? 0) + w / 4);
  });
  const out: TempPlanDay[] = [];
  for (const [date, x] of wh) {
    const tempC = dayTemp.get(date);
    const kwh = r1(x / 1000);
    if (tempC === undefined || kwh === 0) continue;
    out.push({ date, tempC: r1(tempC), kwh });
  }
  return out;
}

/** The mean of a profile's values (W), 0 without any. */
export function profileMeanW(profile: ConsumptionProfile): number {
  let s = 0;
  let n = 0;
  for (const k of KINDS) {
    for (const x of profile[k]) {
      if (x !== null && Number.isFinite(x)) {
        s += x;
        n++;
      }
    }
  }
  return n === 0 ? 0 : s / n;
}

export interface TemperatureInput {
  /** The switch "Slim verbruiksprofiel"; off = nothing is looked at. */
  smart: boolean;
  learn: LearnResult;
  /** Date → day mean temperature: past days and the days ahead. */
  dayTemp: ReadonlyMap<string, number>;
  /** The start of the plan's first quarter (ms) and its quarters. */
  t0: number;
  n: number;
  timeZone: string;
  halfLifeDays: number;
  /** The profile the plan counts with (for the 30 % limit). */
  profile: ConsumptionProfile;
  weekendDates?: ReadonlySet<string>;
  /** `fit.on` of the run before, for the hysteresis. */
  wasOn?: boolean;
  /** Nobody home in that quarter: the function the learner got. */
  away?: (date: string, slot: number) => boolean;
}

export interface TemperatureResult {
  /** For `PlannerInput.loadAdjW`; null = leave the input as it is. */
  loadAdjW: number[] | null;
  fit: TempFit;
  /** For `ProfileView.tune.temp`. */
  view: TempView;
}

/**
 * The one call for the plan run (`shadow.ts`): the fit on the learner's
 * days, the adjustment for the plan's quarters and what the page shows.
 * Switch off, too few days or no clear relation: `loadAdjW` is null.
 */
export function temperatureInput(x: TemperatureInput): TemperatureResult {
  if (!x.smart) {
    return { loadAdjW: null, fit: TEMP_OFF, view: { ...TEMP_OFF, days: [] } };
  }
  const fit = fitTemperature(
    tempDays(
      x.learn,
      x.dayTemp,
      x.timeZone,
      x.halfLifeDays,
      LEARN_B_CONFIG.houseMaxW,
      x.away
    ),
    x.wasOn
  );
  const loadAdjW = temperatureAdjust(
    fit,
    x.dayTemp,
    x.t0,
    x.n,
    x.timeZone,
    profileMeanW(x.profile),
    x.weekendDates
  );
  return {
    loadAdjW,
    fit,
    view: {
      ...fit,
      days: tempPlanDays(loadAdjW, x.dayTemp, x.t0, x.timeZone),
    },
  };
}
