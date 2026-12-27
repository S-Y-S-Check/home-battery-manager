import type { ContextRow, Storage } from '../db/types';
import { gainStats } from '../solar/advice';
import {
  EFF_BACK_DAYS,
  efficiencyView,
  keptEffDays,
  type EffPlan,
} from './battery-efficiency';
import type { BatteryModel } from './evaluate';
import { EVAL_SOURCE } from './evaluate-day';
import type { PlanSettings } from './plan-settings';
import type { PlannerConfig } from './planner';
import {
  advance,
  replayable,
  REPLAY_STEP_KWH,
  startWay,
  type ReplayInput,
  type ReplaySetup,
  type WayRun,
  type WaySpec,
} from './solar-replay';

/**
 * 0.5.6 ("the plan smarter", part 1): which value of a plan setting would
 * have earned the most? Every night the app plans yesterday again, each
 * time with one number changed: the minimum profit, the threshold for
 * switching, the efficiency, the worth of the remaining charge and a
 * minimum day profit. The calculation is the one of the solar advice
 * (`solar-replay.ts`): the forecast of 00:20, a new plan every hour, each
 * quarter run on the measured house and sun.
 *
 * - One setting at a time, around the value that is saved now, from fixed
 *   ladders (`candidates`): at most 12 ways a day with the current one.
 * - One yardstick for every way of a day: the plan uses the candidate's
 *   numbers, the outcome is worked out with one battery model and one worth
 *   of the end charge. Else the highest efficiency would always "win".
 * - Days are chained: a way starts a day with the charge it ended the day
 *   before with (`startKwhOf`). Judged per loose day the worth of the
 *   remaining charge would always confirm itself.
 * - No backfill: the first night yesterday, then a day per night up to
 *   TUNE_WINDOW; at most TUNE_CATCH_UP missed nights are caught up.
 *
 * `TuneReplay` works TUNE_PLANS_PER_STEP plans per plan run and keeps one
 * small row per day (context `ems:eval` / `tune`). The page reads the view
 * of those rows; nothing is calculated when it opens.
 *
 * ◐ Simpler than the real thing, as the solar advice and equal for every
 * way: a plan per hour, the profile of today, no weekly schedule, no group
 * limit, no device runs.
 *
 * Pure but for the storage handle: no Homey, no clock.
 */

export const TUNE_KEY = 'tune';
export const TUNE_VERSION = 1;
/** Days in the sums, days before an advice, least gain per day (€). */
export const TUNE_WINDOW = 28;
export const TUNE_MIN_DAYS = 14;
export const TUNE_MIN_GAIN = 0.02;
/** Missed nights that are caught up. */
export const TUNE_CATCH_UP = 3;
/** Plans per call of `TuneReplay.step` (a way of a day takes 24). */
export const TUNE_PLANS_PER_STEP = 12;
/** Rows kept in the context table. */
export const TUNE_KEEP_ROWS = 90;

export type TuneId =
  'minProfitEur' | 'switchEur' | 'eta' | 'endValuePct' | 'minDayEur';

export const TUNE_IDS: readonly TuneId[] = [
  'minProfitEur',
  'switchEur',
  'eta',
  'endValuePct',
  'minDayEur',
];

/** The plan numbers of a way, in the units of the settings. */
export interface TunePoint {
  /** Minimum profit (€/kWh) and threshold for switching (€). */
  fc: number;
  sw: number;
  /** Efficiency each way the plan counts with (%). */
  eta: number;
  /** Worth of the remaining charge (%), minimum day profit (€). */
  end: number;
  minDay: number;
  /** Share of the solar forecast (%). */
  sun: number;
}

const FIELD: Record<TuneId, keyof TunePoint> = {
  minProfitEur: 'fc',
  switchEur: 'sw',
  eta: 'eta',
  endValuePct: 'end',
  minDayEur: 'minDay',
};

/** The values that are tried, per setting. */
export const LADDERS = {
  minProfitEur: [0, 0.01, 0.02, 0.03, 0.04, 0.05, 0.08],
  // Never 0: starting from what the battery does only works above 0,
  // and the model sees no cost of switching.
  switchEur: [0.005, 0.01, 0.02, 0.05],
  endValuePct: [70, 80, 90, 100],
  minDayEur: [0, 0.05, 0.1, 0.2],
} as const;

const r1 = (x: number): number => Math.round(x * 10) / 10;
const r2 = (x: number): number => Math.round(x * 100) / 100;
const r3 = (x: number): number => Math.round(x * 1000) / 1000;
const r4 = (x: number): number => Math.round(x * 10000) / 10000 + 0;
const same = (a: number, b: number): boolean => Math.abs(a - b) < 1e-9;

const numOf = (v: PlanSettings, id: string, def: number): number => {
  const x = Number(v[id]);
  return Number.isFinite(x) ? x : def;
};

/** The point the settings are at now. */
export function pointOf(values: PlanSettings): TunePoint {
  return {
    fc: numOf(values, 'minProfitEur', 0.02),
    sw: numOf(values, 'switchEur', 0.01),
    eta: r1((numOf(values, 'etaCPct', 91) + numOf(values, 'etaDPct', 91)) / 2),
    end: numOf(values, 'endValuePct', 90),
    minDay: 0, // not a setting yet: only measured
    sun: numOf(values, 'solarPct', 100),
  };
}

const POINT_KEYS: ReadonlyArray<keyof TunePoint> = [
  'fc',
  'sw',
  'eta',
  'end',
  'minDay',
  'sun',
];

/** The name of a way: its plan numbers, e.g. `0.02|0.01|91|90|0|100`. */
export function wayId(p: TunePoint): string {
  return POINT_KEYS.map(k => String(r4(p[k]))).join('|');
}

/** The point of a way's name; null when it is not one. */
export function pointOfId(id: string): TunePoint | null {
  const xs = id.split('|').map(Number);
  if (xs.length !== POINT_KEYS.length || xs.some(x => !Number.isFinite(x))) {
    return null;
  }
  return Object.fromEntries(
    POINT_KEYS.map((k, i) => [k, xs[i]!])
  ) as unknown as TunePoint;
}

/** The `reach` values of the ladder below `cur` and the `reach` above it. */
export function ladderNear(
  ladder: readonly number[],
  cur: number,
  reach: number
): number[] {
  const below = ladder.filter(x => x < cur - 1e-9).slice(-reach);
  const above = ladder.filter(x => x > cur + 1e-9).slice(0, reach);
  return [...below, ...above];
}

/**
 * The measured efficiency as a whole percentage when it differs 2 points or
 * more from what is set (the rule of the button on tab Instellingen), else
 * null.
 */
export function etaToTake(
  measuredEtaPct: number | null,
  etaCPct: number,
  etaDPct: number
): number | null {
  if (measuredEtaPct === null || !Number.isFinite(measuredEtaPct)) return null;
  const pct = Math.min(100, Math.round(measuredEtaPct));
  return Math.abs(etaCPct - pct) >= 2 || Math.abs(etaDPct - pct) >= 2
    ? pct
    : null;
}

/**
 * The other ways of a day: one setting changed at a time. `etaPct` = the
 * efficiency to try (`etaToTake`), or null.
 */
export function candidates(
  cur: TunePoint,
  etaPct: number | null
): Array<{ setting: TuneId; value: number; point: TunePoint }> {
  const out: Array<{ setting: TuneId; value: number; point: TunePoint }> = [];
  const add = (setting: TuneId, values: readonly number[]): void => {
    for (const value of values) {
      if (same(value, cur[FIELD[setting]])) continue;
      out.push({ setting, value, point: { ...cur, [FIELD[setting]]: value } });
    }
  };
  add('minProfitEur', ladderNear(LADDERS.minProfitEur, cur.fc, 2));
  add('switchEur', ladderNear(LADDERS.switchEur, cur.sw, 1));
  if (etaPct !== null) add('eta', [etaPct]);
  add('endValuePct', ladderNear(LADDERS.endValuePct, cur.end, 1));
  // Only upward: a lower minimum than now follows the plan more often.
  add(
    'minDayEur',
    ladderNear(LADDERS.minDayEur, cur.minDay, 2).filter(x => x > cur.minDay)
  );
  return out;
}

/** How the replay plans a point; `cur` plans with the settings as they are. */
export function specOf(p: TunePoint, cur: TunePoint): WaySpec {
  return {
    id: wayId(p),
    sun: p.sun / 100,
    plan: {
      // 0.9 given is the same arithmetic as none given.
      config: { fc: p.fc, sw: p.sw, endFactor: p.end / 100 },
      ...(same(p.eta, cur.eta) ? {} : { eta: p.eta / 100 }),
      ...(p.minDay > 0 ? { minDayEur: p.minDay } : {}),
      startAction: true,
    },
  };
}

/**
 * The efficiency every way of a day is judged with: the one the app
 * measured when that differs 2 points or more from the settings, else the
 * settings. `keptPct`: the measured value the kept days were judged with; a
 * new measurement less than 2 points from it changes nothing, so a
 * measurement that moves a little does not start the days again.
 */
export function yardstickEta(
  etaCPct: number,
  etaDPct: number,
  measuredEtaPct: number | null,
  keptPct: number | null = null
): { etaC: number; etaD: number; measured: boolean } {
  const fresh =
    measuredEtaPct === null || !Number.isFinite(measuredEtaPct)
      ? null
      : Math.min(100, Math.round(measuredEtaPct));
  const pct =
    fresh !== null && keptPct !== null && Math.abs(fresh - keptPct) < 2
      ? keptPct
      : fresh;
  const take = etaToTake(pct, etaCPct, etaDPct);
  return take === null
    ? { etaC: etaCPct / 100, etaD: etaDPct / 100, measured: false }
    : { etaC: take / 100, etaD: take / 100, measured: true };
}

/**
 * The efficiency each way the app measured itself (%), as tab Accu shows
 * it; null without kept days. One read of small rows (one per day).
 */
export function measuredEtaPct(
  storage: Storage,
  batteryId: string | null,
  plan: EffPlan,
  nowS: number,
  timeZone: string
): number | null {
  if (batteryId === null || batteryId === '') return null;
  try {
    const kept = keptEffDays(
      storage,
      batteryId,
      nowS - (EFF_BACK_DAYS + 1) * 86400,
      nowS
    );
    if (kept.length === 0) return null;
    return efficiencyView(kept, plan, timeZone).measured?.etaPct ?? null;
  } catch {
    return null;
  }
}

/**
 * What every way of a day shares. `model` is the yardstick; of the plan's
 * own numbers only what is not in a way's name. Days kept with another
 * base are not used: the recalculation starts again from yesterday.
 */
export function tuneBase(
  model: BatteryModel,
  config: PlannerConfig,
  ruleKey: string | null
): string {
  return [
    ...[TUNE_VERSION, REPLAY_STEP_KWH, model.capKwh, model.minSoc],
    ...[model.maxSoc, Math.max(model.minSoc, model.reserveSoc ?? 0)],
    ...[model.pChgKw, model.pDisKw, model.etaC, model.etaD, model.etaDC],
    ...[model.ownW, model.coldC, model.coldW],
    r4(config.battery.etaC - config.battery.etaD),
    ...[config.exportPen, config.exportEur, config.salderingEnd],
    ruleKey ?? '',
  ].join('|');
}

/** One way of one day, as kept. */
export interface TuneWay {
  /** € of the day by the yardstick model (4 decimals). */
  c: number;
  /** kWh in the battery at the start and the end (3 decimals). */
  s: number;
  e: number;
  /** Times the plan went to another action. */
  n: number;
  /** kWh the socket took in the quarters the plan charged. */
  g: number;
}

export interface TuneDay {
  v: number;
  date: string;
  base: string;
  /** Mean price of the day (€/kWh). */
  meanP: number;
  /** Discharge efficiency of the yardstick (fraction); `m`: measured. */
  etaD: number;
  m?: 1;
  /** By `wayId`. */
  ways: Record<string, TuneWay>;
}

function parseDay(r: ContextRow): TuneDay | null {
  try {
    const v = JSON.parse(r.value ?? '') as Partial<TuneDay>;
    return v.v === TUNE_VERSION &&
      typeof v.date === 'string' &&
      typeof v.base === 'string' &&
      typeof v.meanP === 'number' &&
      typeof v.etaD === 'number' &&
      typeof v.ways === 'object' &&
      v.ways !== null
      ? (v as TuneDay)
      : null;
  } catch {
    return null; // a damaged row: that day is not used
  }
}

const byDate = (days: Iterable<TuneDay>): TuneDay[] =>
  [...days].sort((a, b) => (a.date < b.date ? -1 : 1));

/** The kept days of this base, oldest first (the newest row of a date). */
export function tuneRows(rows: readonly ContextRow[], base: string): TuneDay[] {
  const out = new Map<string, TuneDay>();
  for (const r of rows) {
    const d = parseDay(r);
    if (d === null) continue;
    // The newest row of a date decides, also when it is of another base.
    if (d.base === base) out.set(d.date, d);
    else out.delete(d.date);
  }
  return byDate(out.values());
}

/**
 * The energy (kWh) a way starts a day with: what it ended the day before
 * with; a new way starts where the current way started that day; after a
 * missing day every way starts at the measured charge.
 */
export function startKwhOf(
  prev: TuneDay | null,
  row: Partial<Pick<TuneDay, 'ways'>>,
  id: string,
  curId: string,
  measuredKwh: number
): number {
  return prev?.ways[id]?.e ?? row.ways?.[curId]?.s ?? measuredKwh;
}

export interface TuneValue {
  value: number;
  /**
   * € per day and in total this value cost more (+) or less (−) than the
   * current one, over the `days` both were worked out; `wins`: the days it
   * was cheaper.
   */
  perDay: number;
  sum: number;
  days: number;
  wins: number;
  /** The same for yesterday alone; null when yesterday is not worked out. */
  yesterday: number | null;
  /** Per day with this value, and with the current one on the same days. */
  switches: number;
  chargedKwh: number;
  nowSwitches: number;
  nowChargedKwh: number;
}

export interface TuneSetting {
  id: TuneId;
  /** The value in use, in the unit of the setting. */
  current: number;
  /** Other values worked out, lowest first. */
  values: TuneValue[];
  /** Days the advice rests on (those of `best`, else the most of any). */
  days: number;
  /** The cheapest other value, what it saves per day (€) and on how many days. */
  best: number | null;
  gain: number;
  wins: number;
  /**
   * few: under TUNE_MIN_DAYS days; best: no other value was cheaper;
   * small: under 2 cents a day; unsure: more, but it may be chance;
   * better: worth changing.
   */
  why: 'few' | 'best' | 'small' | 'unsure' | 'better';
  /** Only `endValuePct` and `minDayEur`: show it, the recalculation says it matters. */
  offer?: boolean;
}

export interface TuneView {
  /**
   * Days worked out with the numbers now in use (at most TUNE_WINDOW), and
   * needed for an advice. Days kept under other numbers do not count: no
   * value can be set against them.
   */
  days: number;
  need: number;
  from: string | null;
  to: string | null;
  /**
   * Started again: a setting of the battery or the tariff changed, or one of
   * the numbers itself (also the solar percentage) to a value no kept day
   * was worked out with.
   */
  redo: boolean;
  /** The efficiency every value is judged with (%), and whether measured. */
  yardstick: { etaPct: number; measured: boolean };
  settings: TuneSetting[];
}

/** The setting in which a point differs from the current one, if only one. */
function oneOff(p: TunePoint, cur: TunePoint): TuneId | null {
  if (!same(p.sun, cur.sun)) return null;
  const off = TUNE_IDS.filter(id => !same(p[FIELD[id]], cur[FIELD[id]]));
  return off.length === 1 ? off[0]! : null;
}

/**
 * The view for the page: per setting each other value against the current
 * one. One worth of a kWh left (`etaD × 0.9 × mean price`) for all the days
 * of a value, so with chained days the differences add up to the cost less
 * what is left at the very end.
 */
export function tuneView(
  all: readonly TuneDay[],
  cur: TunePoint,
  yesterday: string,
  more: {
    redo?: boolean;
    yardstick?: { etaPct: number; measured: boolean };
  } = {}
): TuneView {
  const kept = all.slice(-TUNE_WINDOW);
  const curId = wayId(cur);
  // Only the days that hold the way now in use: the others say nothing
  // about it (the user changed one of the numbers since).
  const days = kept.filter(d => d.ways[curId] !== undefined);
  const found = new Map<TuneId, Map<number, TuneDay[]>>();
  for (const d of days) {
    for (const id of Object.keys(d.ways)) {
      if (id === curId) continue;
      const p = pointOfId(id);
      const setting = p === null ? null : oneOff(p, cur);
      if (p === null || setting === null) continue;
      const value = p[FIELD[setting]];
      // Never a threshold of 0, whatever was worked out before.
      if (setting === 'switchEur' && !(value > 0)) continue;
      const values = found.get(setting) ?? new Map<number, TuneDay[]>();
      found.set(setting, values);
      values.set(value, [...(values.get(value) ?? []), d]);
    }
  }
  const settings = TUNE_IDS.map((id): TuneSetting => {
    const current = cur[FIELD[id]];
    const stats = [...(found.get(id) ?? [])]
      .sort((a, b) => a[0] - b[0])
      .map(([value, list]) => {
        const wid = wayId({ ...cur, [FIELD[id]]: value });
        const n = list.length;
        const worth =
          list[n - 1]!.etaD * 0.9 * (list.reduce((s, d) => s + d.meanP, 0) / n);
        const net = (w: TuneWay): number => w.c - worth * (w.e - w.s);
        const diff = list.map(d => net(d.ways[wid]!) - net(d.ways[curId]!));
        const mean = (f: (d: TuneDay) => number): number =>
          list.reduce((s, d) => s + f(d), 0) / n;
        const sum = diff.reduce((s, x) => s + x, 0);
        const y = list.findIndex(d => d.date === yesterday);
        const g = gainStats(diff.map(x => -x));
        return {
          g,
          view: {
            value,
            perDay: r4(sum / n),
            sum: r4(sum),
            days: n,
            wins: g.wins,
            yesterday: y < 0 ? null : r4(diff[y]!),
            switches: r1(mean(d => d.ways[wid]!.n)),
            chargedKwh: r2(mean(d => d.ways[wid]!.g)),
            nowSwitches: r1(mean(d => d.ways[curId]!.n)),
            nowChargedKwh: r2(mean(d => d.ways[curId]!.g)),
          } satisfies TuneValue,
        };
      });
    // The cheapest among the values with enough days, else among all.
    const enough = stats.filter(s => s.view.days >= TUNE_MIN_DAYS);
    const top = (enough.length > 0 ? enough : stats).reduce<
      (typeof stats)[number] | null
    >((a, b) => (a === null || b.g.gain > a.g.gain + 1e-9 ? b : a), null);
    const n = top?.view.days ?? 0;
    const cheaper = top !== null && top.g.gain > 1e-9;
    const why: TuneSetting['why'] =
      n < TUNE_MIN_DAYS
        ? 'few'
        : !cheaper
          ? 'best'
          : top.g.gain < TUNE_MIN_GAIN
            ? 'small'
            : top.g.sure
              ? 'better'
              : 'unsure';
    return {
      id,
      current,
      values: stats.map(s => s.view),
      days: n,
      best: cheaper ? top.view.value : null,
      gain: cheaper ? r3(top.g.gain) : 0,
      wins: cheaper ? top.g.wins : 0,
      why,
      ...(id === 'endValuePct' || id === 'minDayEur'
        ? { offer: why === 'better' }
        : {}),
    };
  });
  return {
    days: days.length,
    need: TUNE_MIN_DAYS,
    from: days[0]?.date ?? null,
    to: days[days.length - 1]?.date ?? null,
    redo: days.length === 0 && (more.redo === true || kept.length > 0),
    yardstick: more.yardstick ?? {
      etaPct: r1((kept[kept.length - 1]?.etaD ?? 0) * 100),
      measured: kept[kept.length - 1]?.m === 1,
    },
    settings,
  };
}

export interface TuneStep extends ReplaySetup {
  nowS: number;
  /** The local date now. */
  today: string;
  /** `tuneBase` of `model` (the yardstick) and `config` (the settings). */
  base: string;
  cur: TunePoint;
  /** The efficiency to try as a candidate (`etaToTake`), or null. */
  etaPct: number | null;
  /** The yardstick is the measured efficiency. */
  measured: boolean;
  /** The last TUNE_CATCH_UP local dates before today, oldest first. */
  dates: () => readonly string[];
  /** The local date before a date. */
  before: (date: string) => string;
  /** Null: no forecast, prices or measurements kept for that date. */
  load: (date: string) => Promise<ReplayInput | null>;
}

/**
 * Keeps track of which day and which way is next: TUNE_PLANS_PER_STEP plans
 * per call. What is half done stays in memory (one day of quarters); a
 * restart loses only the day in progress.
 */
export class TuneReplay {
  /** The kept rows of any base, newest per date, oldest first. */
  private any: TuneDay[] | null = null;
  private base: string | null = null;
  private days: TuneDay[] = [];
  private redo = false;
  private busy: {
    input: ReplayInput;
    /** The settings the day began with, for all its ways. */
    setup: ReplaySetup;
    base: string;
    cur: TunePoint;
    points: TunePoint[];
    prev: TuneDay | null;
    measured: boolean;
    ways: Record<string, TuneWay>;
    run: WayRun | null;
  } | null = null;
  /** Dates that failed: not tried again until a restart. */
  private readonly skipped = new Set<string>();
  private idleOn: string | null = null;

  private read(storage: Storage, fromS: number, toS: number): TuneDay[] {
    if (this.any === null) {
      const out = new Map<string, TuneDay>();
      for (const r of storage.readContextFor(
        [EVAL_SOURCE],
        fromS,
        toS,
        TUNE_KEY
      )) {
        const d = parseDay(r);
        if (d !== null) out.set(d.date, d);
      }
      this.any = byDate(out.values());
    }
    return this.any;
  }

  /**
   * The measured efficiency (%) the newest kept day was judged with, for
   * `yardstickEta`; null when that was the settings or nothing is kept.
   */
  keptYardstick(storage: Storage, fromS: number, toS: number): number | null {
    const last = this.read(storage, fromS, toS).at(-1);
    return last?.m === 1 ? Math.round(last.etaD * 100) : null;
  }

  /** Reads what was worked out before, once; another base starts again. */
  load(storage: Storage, fromS: number, toS: number, base: string): void {
    if (this.base === base) return;
    const any = this.read(storage, fromS, toS);
    this.base = base;
    this.days = any.filter(d => d.base === base).slice(-TUNE_WINDOW);
    this.redo = this.days.length === 0 && any.length > 0;
    this.busy = null;
    this.idleOn = null;
  }

  view(
    cur: TunePoint,
    yesterday: string,
    yardstick: { etaPct: number; measured: boolean }
  ): TuneView {
    return tuneView(this.days, cur, yesterday, { redo: this.redo, yardstick });
  }

  /** Works on one way of one day; true when a day was finished. */
  async step(storage: Storage, s: TuneStep): Promise<boolean> {
    if (this.base !== s.base) return false; // `load` first
    if (this.busy === null) {
      if (this.idleOn === s.today) return false;
      const newest = this.days.at(-1)?.date ?? null;
      const dates = s.dates().slice(-TUNE_CATCH_UP);
      // The first night only yesterday; later what was missed since.
      const open = newest === null ? dates.slice(-1) : dates;
      for (const date of open) {
        if (newest !== null && date <= newest) continue;
        if (this.skipped.has(date)) continue;
        const input = await s.load(date);
        if (input !== null && replayable(input)) {
          const { model, config, profile, devMinSocPct } = s;
          const before = s.before(date);
          const points = [s.cur];
          for (const c of candidates(s.cur, s.etaPct)) {
            if (!points.some(p => wayId(p) === wayId(c.point))) {
              points.push(c.point);
            }
          }
          this.busy = {
            input,
            setup: { model, config, profile, devMinSocPct },
            base: s.base,
            cur: s.cur,
            points,
            prev: this.days.find(d => d.date === before) ?? null,
            measured: s.measured,
            ways: {},
            run: null,
          };
          break;
        }
        this.skipped.add(date);
      }
      if (this.busy === null) {
        this.idleOn = s.today;
        return false;
      }
    }
    const busy = this.busy;
    const { input, setup, ways, cur } = busy;
    const m = setup.model;
    try {
      const point = busy.points.find(p => ways[wayId(p)] === undefined)!;
      const id = wayId(point);
      if (busy.run === null) {
        const measuredKwh =
          Math.min(m.maxSoc, Math.max(m.minSoc, input.socStartPct / 100)) *
          m.capKwh;
        busy.run = startWay(
          input,
          {
            ...specOf(point, cur),
            startKwh: startKwhOf(
              busy.prev,
              { ways },
              id,
              wayId(cur),
              measuredKwh
            ),
          },
          setup
        );
      }
      const done = await advance(input, busy.run, setup, TUNE_PLANS_PER_STEP);
      if (done === null) return false;
      ways[id] = {
        c: r4(done.cost),
        s: r3(done.startKwh),
        e: r3(done.endKwh),
        n: done.switches,
        g: r2(done.chargedKwh),
      };
      busy.run = null;
    } catch (error) {
      // Never the same failure every five minutes: on to the next day.
      this.skipped.add(input.date);
      this.busy = null;
      throw error;
    }
    if (busy.points.some(p => ways[wayId(p)] === undefined)) return false;
    this.busy = null;
    const row: TuneDay = {
      v: TUNE_VERSION,
      date: input.date,
      base: busy.base,
      meanP:
        Math.round(
          (input.qs.reduce((sum, q) => sum + q.price, 0) / input.qs.length) *
            100000
        ) / 100000,
      etaD: m.etaD,
      ...(busy.measured ? { m: 1 as const } : {}),
      ways,
    };
    storage.writeContext([
      {
        ts: s.nowS,
        source: EVAL_SOURCE,
        key: TUNE_KEY,
        value: JSON.stringify(row),
      },
    ]);
    storage.trimContext(EVAL_SOURCE, TUNE_KEY, TUNE_KEEP_ROWS);
    const put = (list: readonly TuneDay[]): TuneDay[] =>
      byDate([...list.filter(d => d.date !== row.date), row]);
    this.days = put(this.days).slice(-TUNE_WINDOW);
    this.any = put(this.any ?? []).slice(-(TUNE_WINDOW + 4));
    this.redo = false;
    return true;
  }
}
