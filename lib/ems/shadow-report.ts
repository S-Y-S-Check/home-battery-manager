import {
  localDate,
  localDateStart,
  localDayStart,
  nextLocalDayStart,
} from '../db/time';
import type { ContextRow, Storage } from '../db/types';
import { measuredSolarKwh } from './pv-guard';
import { readRoles, type Roles } from '../roles/roles';
import { actionOfCode, type Action } from './evaluate';
import {
  costPeriods,
  recentCost,
  type CostDay,
  type CostPeriod,
  type RecentCost,
} from './cost-periods';
import { ownLabel } from './app-steered';
import {
  dayLabel,
  DEFAULT_LABEL,
  periodSummaries,
  readSteering,
  timedPeriods,
  type DayLike,
  type PeriodSummary,
} from './steering';
import { EVAL_KEY, EVAL_SOURCE, evaluationRows } from './evaluate-day';
import { quartersOfDay } from './missing-days';
import type { ExecWhy } from './exec';
import {
  EXEC_RUN_KEY,
  EXEC_SOURCE,
  paperText,
  planSells,
  sellsNow,
  type PaperRecord,
} from './exec-paper';
import { localTime } from './planner';
import {
  overviewYear,
  YEAR_SOURCES,
  yearCard,
  type YearOverview,
} from './year-overview';
import {
  compareQuarters,
  FORECAST_KEY,
  SHADOW_SOURCE,
  shadowRuns,
  toldText,
  type QuarterCompare,
} from './shadow';
import { plannerConfig, readPlanSettings } from './plan-settings';
import type { PriceSummary } from './price-summary';
import { keptPrices } from './usage';
import {
  priceRuler,
  RULER_BACK_DAYS,
  type PriceRuler,
  type RulerMeasured,
} from '../view/price-ruler';
import {
  EFF_BACK_DAYS,
  efficiencyView,
  keptEffDays,
  measuredRestW,
  type EffPlan,
} from './battery-efficiency';
import type { WeekStart } from '../week';

/**
 * What the Data page shows about the shadow EMS (0.2.9):
 *  - per day, how often the app's plan agreed with what the battery really
 *    did (0.4.19: from the meters, whoever steered), and where not;
 *  - per day, the solar forecast of 00:20 against what the panels gave
 *    (PV-AC and PV-DC sources).
 */

export interface CompareDay {
  date: string;
  quarters: number;
  same: number;
  differences: SaleCompare[];
}

/**
 * 0.5.0: a quarter of the comparison, with `sale` when the plan sold
 * to the grid there: its `D<watt>` is then no discharge of the schedule.
 */
export interface SaleCompare extends QuarterCompare {
  sale?: 1;
}

export interface ForecastDay {
  date: string;
  forecastAcKwh: number;
  forecastDcKwh: number;
  measuredAcKwh: number | null;
  measuredDcKwh: number | null;
}

export interface ShadowReport {
  compare: CompareDay[];
  forecast: ForecastDay[];
  /** Phase B (0.3.4): per day in euros, newest first (EvalDay). */
  evaluation: unknown[];
  /** Phase C step 1 (0.3.9): the execution on paper against the real steering. */
  paper?: PaperDay[];
  /** 0.4.19: per period of who steered, the app against it. */
  periods?: PeriodSummary[];
  /** 0.4.19: who steered each evaluated day ("Sunpura AI", "A → B"). */
  steerOf?: Record<string, string>;
  /** 0.4.20: what a kWh cost per week, month and year. */
  costPeriods?: { week: CostPeriod[]; month: CostPeriod[]; year: CostPeriod[] };
  /** 0.4.27: the last 7 and 14 days against "no battery". */
  recent?: { d7: RecentCost | null; d14: RecentCost | null };
  /** 0.4.29: the past year, only in January. */
  year?: YearOverview | null;
  /**
   * 0.5.4: the price ruler: the block spread of today, tomorrow
   * and the 14 days before, against the two marks of the settings; null
   * without prices; absent when not asked for.
   */
  priceRuler?: PriceRuler | null;
}

/** 0.5.4: what the price ruler needs besides the storage. */
export interface RulerSource {
  /** Today and tomorrow (`status.prices`). */
  prices: PriceSummary | null | undefined;
  /** The app setting "planSettings" as saved (defaults for what is missing). */
  plan: unknown;
}

/**
 * The ruler with the plan's own battery numbers, the kept prices of the
 * days before and the evaluated days; null when that fails.
 */
function rulerOf(
  storage: Storage,
  src: RulerSource,
  days: readonly unknown[],
  nowS: number,
  timeZone: string,
  batteryId: string | null = null
): PriceRuler | null {
  try {
    const firstS = localDayStart(nowS - RULER_BACK_DAYS * DAY_S, timeZone);
    const battery = plannerConfig(readPlanSettings(src.plan).values).battery;
    return priceRuler({
      prices: src.prices,
      kept: keptPrices(storage, firstS, nowS),
      battery,
      days,
      today: localDate(nowS, timeZone),
      timeZone,
      measured: rulerMeasured(storage, batteryId, battery, nowS, timeZone),
    });
  } catch {
    return null;
  }
}

/**
 * 0.5.5: the round trip and the stand-by the app measured at the battery's
 * socket, as tab Accu shows them (`efficiencyView` and `measuredRestW` of
 * the same kept days); null without a battery or kept days. One read of
 * at most EFF_BACK_DAYS + 1 small rows (one per day), only when the report
 * is made (cached per plan run): no new work in the plan run itself.
 */
function rulerMeasured(
  storage: Storage,
  batteryId: string | null,
  plan: EffPlan,
  nowS: number,
  timeZone: string
): RulerMeasured | null {
  if (batteryId === null || batteryId === '') return null;
  try {
    const kept = keptEffDays(
      storage,
      batteryId,
      nowS - (EFF_BACK_DAYS + 1) * DAY_S,
      nowS
    );
    if (kept.length === 0) return null;
    return {
      rtePct: efficiencyView(kept, plan, timeZone).measured?.rtePct ?? null,
      restW: measuredRestW(kept),
    };
  } catch {
    return null;
  }
}

export interface PaperQuarter {
  t: number; // quarter start, epoch s
  hm: string;
  app: string; // what the app would have written, in words
  why: ExecWhy;
  done: string; // what the battery really did (0.4.19: from the meters)
  /** Same kind (self-consumption, hold, charge). */
  same: boolean;
  /** Same kind and, when charging, within 100 W. */
  sameW: boolean;
}

export interface PaperDay {
  date: string;
  quarters: number;
  same: number;
  sameW: number;
  /** Quarters in which the app would change what the battery does. */
  appChanges: number;
  /** The same for what the battery really did. */
  actualChanges: number;
  /**
   * 0.4.27: how often the app switched between self-consumption,
   * hold, charge and discharge, over all its runs (every 5 minutes):
   * `appChanges` sees only the first run of each quarter.
   */
  appSwitches: number;
  /** The same stands for the battery, per quarter (the meters). */
  actualSwitches: number;
  /** Runs in which the app would write something. */
  appWriteRuns: number;
  /** Runs with safety net 1 (O), the minute check (F) or net 3 (Z). */
  nets: { O: number; F: number; Z: number };
  differences: PaperQuarter[];
}

const DAY_S = 86400;
const r2 = (x: number): number => Math.round(x * 100) / 100;

/** A stored run: on paper, or of Live (`lv`, live.ts `LiveRecord`). */
type RunRecord = PaperRecord & { lv?: unknown };

/** The stored runs (`ems:exec`), a broken or empty row skipped. */
function parseRuns(
  rows: readonly ContextRow[]
): Array<{ ts: number; r: RunRecord }> {
  const out: Array<{ ts: number; r: RunRecord }> = [];
  for (const row of rows) {
    if (row.value === null) continue;
    try {
      const r = JSON.parse(row.value) as unknown;
      if (r !== null && typeof r === 'object') {
        out.push({ ts: row.ts, r: r as RunRecord });
      }
    } catch {
      // a broken row is skipped
    }
  }
  return out;
}

export interface SaleQuarters {
  /** "quarter|code": the plan sold with this `D<watt>` in that quarter. */
  plan: Set<string>;
  /** Quarters (epoch s) in which the app really sold (a run of Live). */
  live: Set<number>;
}

/**
 * 0.5.0: per quarter what the runs say about a sale to the grid.
 * The records keep no `tr`; their `how` says it (exec-paper.ts
 * `planSells`, `sellsNow`). Older records never sell: as before.
 */
export function saleQuarters(
  runs: ReadonlyArray<{ ts: number; r: RunRecord }>
): SaleQuarters {
  const out: SaleQuarters = { plan: new Set(), live: new Set() };
  for (const { ts, r } of runs) {
    const q = ts - (ts % 900);
    if (planSells(r)) out.plan.add(`${q}|${r.a}`);
    if (r.lv === 1 && sellsNow(r)) out.live.add(q);
  }
  return out;
}

/**
 * 0.5.0: a quarter of "App tegen wat de accu deed" with the sale in
 * it: the plan's `D<watt>` marked, and what the battery did a sale when the
 * app sold then. Kind and count stay as they are.
 */
export function saleCompare(
  q: QuarterCompare,
  sales: SaleQuarters,
  actual: ReadonlyMap<number, Action>
): SaleCompare {
  const done = sales.live.has(q.t)
    ? (toldText(actual.get(q.t) ?? null, true)?.text ?? q.done)
    : q.done;
  return {
    ...q,
    done,
    ...(sales.plan.has(`${q.t}|${q.app}`) ? { sale: 1 as const } : {}),
  };
}

/**
 * Phase C step 1 (0.3.9): per quarter what the app would have written (its
 * first run in the quarter, on paper) against what the battery really did
 * in that quarter (0.4.19: from the meters; before, what the scripts told
 * it), per day, newest first.
 */
export function comparePaper(
  rows: readonly ContextRow[],
  actual: ReadonlyMap<number, Action>,
  timeZone: string
): PaperDay[] {
  const records = parseRuns(rows);
  records.sort((a, b) => a.ts - b.ts);
  // 0.5.0: the quarters in which the app really sold (Live).
  const sold = saleQuarters(records).live;
  const firstRun = new Map<number, PaperRecord>();
  const perDay = new Map<string, PaperDay>();
  const dayOf = (date: string): PaperDay => {
    let d = perDay.get(date);
    if (!d) {
      d = {
        date,
        quarters: 0,
        same: 0,
        sameW: 0,
        appChanges: 0,
        actualChanges: 0,
        appSwitches: 0,
        actualSwitches: 0,
        appWriteRuns: 0,
        nets: { O: 0, F: 0, Z: 0 },
        differences: [],
      };
      perDay.set(date, d);
    }
    return d;
  };
  let lastStand: string | null = null;
  for (const { ts, r } of records) {
    const q = ts - (ts % 900);
    if (!firstRun.has(q)) firstRun.set(q, r);
    const d = dayOf(localDate(ts, timeZone));
    if (r.w) d.appWriteRuns += 1;
    if (r.why === 'O' || r.why === 'F' || r.why === 'Z') d.nets[r.why] += 1;
    const stand = r.m === 'D' ? 'S' : r.sp > 0 ? 'G' : r.sp < 0 ? 'D' : 'H';
    if (lastStand !== null && stand !== lastStand) d.appSwitches += 1;
    lastStand = stand;
  }
  const key = (c: string, w: number): string =>
    c === 'CHARGE' ? `${c}${Math.round(w / 100)}` : c;
  let lastApp: string | null = null;
  let lastActual: string | null = null;
  let lastDone: string | null = null;
  for (const q of [...firstRun.keys()].sort((a, b) => a - b)) {
    const r = firstRun.get(q)!;
    const app = paperText(r);
    const action = actual.get(q) ?? null;
    const done = toldText(action, sold.has(q));
    if (done === null) continue;
    const d = dayOf(localDate(q, timeZone));
    const doneW = action !== null && action.kind === 'CHARGE' ? action.w : 0;
    const same = app.category === done.category;
    const sameW =
      same && (app.category !== 'CHARGE' || Math.abs(app.w - doneW) < 100);
    d.quarters += 1;
    if (same) d.same += 1;
    if (sameW) d.sameW += 1;
    const ka = key(app.category, app.w);
    const ks = key(done.category, doneW);
    if (lastApp !== null && ka !== lastApp) d.appChanges += 1;
    if (lastActual !== null && ks !== lastActual) d.actualChanges += 1;
    if (lastDone !== null && done.category !== lastDone) d.actualSwitches += 1;
    lastDone = done.category;
    lastApp = ka;
    lastActual = ks;
    if (!sameW && d.differences.length < 60) {
      d.differences.push({
        t: q,
        hm: localTime(q * 1000, timeZone).hm,
        app: app.text,
        why: r.why,
        done: done.text,
        same,
        sameW,
      });
    }
  }
  return [...perDay.values()]
    .filter(d => d.quarters > 0)
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

/**
 * The battery's id, as the shadow used it (0.3.5). Before, the report looked
 * for a signal battery_last_update, a text value that never gets a signal
 * row, so the comparison per quarter stayed empty; the write events
 * now say what the battery was told without it.
 */
function batteryIdFrom(_storage: Storage, known: string | null): string | null {
  return known;
}

export function shadowReport(
  storage: Storage,
  rolesRaw: unknown,
  nowMs: number,
  timeZone: string,
  batteryIdKnown: string | null,
  days = 3,
  /** 0.4.4: the sun below the horizon (solar service), or none. */
  dark?: (startS: number, endS: number) => boolean,
  /**
   * 0.4.19: what the battery really did per quarter, from the
   * meters (the service works it out every half hour): [epoch s, code].
   */
  actualCodes: ReadonlyArray<readonly [number, string]> = [],
  /** 0.4.19: the user's periods of who steered (app setting). */
  steeringRaw: unknown = null,
  /** 0.5.4: with it, the price ruler (`priceRuler`). */
  ruler: RulerSource | null = null,
  /** 0.6.3: where a week begins (app setting). */
  weekStart: WeekStart = 1
): ShadowReport {
  const roles: Roles | null = readRoles(rolesRaw);
  const nowS = Math.floor(nowMs / 1000);
  const fromS = localDayStart(nowS - (days - 1) * DAY_S, timeZone);
  const runs = shadowRuns(storage, fromS, nowS + 60);
  // 0.4.19: what the battery really did, per quarter (meters).
  const actual = new Map<number, Action>(
    actualCodes.map(([t, c]) => [t, actionOfCode(c)] as const)
  );

  // 0.3.9: the runs of the execution (on paper or Live).
  const execRows = storage.readContextFor(
    [EXEC_SOURCE],
    fromS,
    nowS + 60,
    EXEC_RUN_KEY
  );
  const compare: CompareDay[] = [];
  void batteryIdFrom(storage, batteryIdKnown);
  if (actual.size > 0) {
    // 0.5.0: a sale to the grid named as such (the runs know it).
    const sales = saleQuarters(parseRuns(execRows));
    const quarters = compareQuarters(runs, actual, timeZone).map(q =>
      saleCompare(q, sales, actual)
    );
    const perDay = new Map<string, CompareDay>();
    for (const q of quarters) {
      const date = localDate(q.t, timeZone);
      const day = perDay.get(date) ?? {
        date,
        quarters: 0,
        same: 0,
        differences: [],
      };
      day.quarters += 1;
      if (q.same) day.same += 1;
      else if (day.differences.length < 60) day.differences.push(q);
      perDay.set(date, day);
    }
    compare.push(
      ...[...perDay.values()].sort((a, b) => (a.date < b.date ? 1 : -1))
    );
  }

  // Forecast of 00:20 against measured solar, per day.
  const forecast: ForecastDay[] = [];
  const fcRows = storage.readContextFor(
    [SHADOW_SOURCE],
    fromS - 4 * DAY_S,
    nowS + 60,
    FORECAST_KEY
  );
  const acKeys = (roles?.current.pv_ac ?? []).map(
    r => `${r.deviceId}/${r.capability}`
  );
  const dcKeys = (roles?.current.pv_dc ?? []).map(
    r => `${r.deviceId}/${r.capability}`
  );
  // 0.4.4: a reading in the dark or one that hangs counts as 0.
  const measured = (
    keys: string[],
    dayStart: number,
    dayEnd: number
  ): number | null => measuredSolarKwh(storage, keys, dayStart, dayEnd, dark);
  for (const row of fcRows) {
    if (row.value === null) continue;
    let fc: { date: string; roof: number[]; dc: number[] } | null;
    try {
      fc = JSON.parse(row.value) as typeof fc;
    } catch {
      continue;
    }
    // 0.7.2: as another version writes it (a back-up of later): one row that is
    // not known may not leave the whole page empty.
    if (!Array.isArray(fc?.roof) || !Array.isArray(fc.dc)) continue;
    const dayStart = localDayStart(row.ts, timeZone);
    const dayEnd = localDayStart(dayStart + 26 * 3600, timeZone);
    const complete = dayEnd <= nowS;
    forecast.push({
      date: fc.date,
      forecastAcKwh: r2(fc.roof.reduce((s, w) => s + (w * 0.25) / 1000, 0)),
      forecastDcKwh: r2(fc.dc.reduce((s, w) => s + (w * 0.25) / 1000, 0)),
      measuredAcKwh: complete ? measured(acKeys, dayStart, dayEnd) : null,
      measuredDcKwh: complete ? measured(dcKeys, dayStart, dayEnd) : null,
    });
  }
  forecast.sort((a, b) => (a.date < b.date ? 1 : -1));
  // 0.4.19: every evaluated day of the last 400 days, for the totals
  // per period and (0.4.20) per week, month and year; the last 14 for
  // the table. One small row per day.
  const periods = timedPeriods(readSteering(steeringRaw), timeZone);
  const since = nowS - 400 * DAY_S;
  // 0.4.29: in January with the energy per day, for the year overview.
  const january = overviewYear(localDate(nowS, timeZone)) !== null;
  const dayRows = storage.readContextFor(
    january ? YEAR_SOURCES : [EVAL_SOURCE],
    since,
    nowS + 60,
    EVAL_KEY
  );
  const allDays = evaluationRows(dayRows);
  const dayRange = (date: string): [number, number] | null => {
    const start = localDateStart(date, timeZone);
    return start === null ? null : [start, nextLocalDayStart(start, timeZone)];
  };
  const evaluation = allDays.slice(0, 14);
  const steerOf: Record<string, string> = {};
  for (const d of evaluation as DayLike[]) {
    const range = dayRange(d.date);
    if (range === null) continue;
    const named = dayLabel(periods, range);
    // 0.7.0: nobody named this day: the app knows whether it steered itself.
    steerOf[d.date] =
      named === DEFAULT_LABEL ? (ownLabel(storage, range) ?? named) : named;
  }
  const summaries = periodSummaries(
    allDays as DayLike[],
    periods,
    dayRange,
    nowS
  );
  // 0.3.9 (phase C, step 1): the execution on paper against the real steering.
  const paper = comparePaper(execRows, actual, timeZone);
  const cd = allDays as CostDay[];
  const quartersOf = (date: string): number => quartersOfDay(date, timeZone);
  return {
    compare,
    forecast,
    evaluation,
    paper,
    periods: summaries,
    steerOf,
    costPeriods: {
      week: costPeriods(cd, 'week', weekStart).slice(0, 12),
      month: costPeriods(cd, 'month').slice(0, 13),
      year: costPeriods(cd, 'year'),
    },
    recent: {
      d7: recentCost(cd, 7, quartersOf),
      d14: recentCost(cd, 14, quartersOf),
    },
    year: yearCard(dayRows, cd, nowS, timeZone),
    ...(ruler === null
      ? {}
      : {
          priceRuler: rulerOf(
            storage,
            ruler,
            evaluation,
            nowS,
            timeZone,
            batteryIdKnown
          ),
        }),
  };
}
