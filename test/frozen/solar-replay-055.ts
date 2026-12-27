import type { ContextRow, Storage } from '../../lib/db/types';
import {
  euroAdvice,
  EURO_WINDOW,
  REPLAY_MEASURED,
  REPLAY_PCTS,
  type EuroAdvice,
  type ReplayDay,
} from '../../lib/solar/advice';
import {
  actionOfPlan,
  coldMapW,
  simulate,
  type Action,
  type BatteryModel,
  type QuarterData,
} from '../../lib/ems/evaluate';
import { EVAL_SOURCE } from '../../lib/ems/evaluate-day';
import { holidayDates } from '../../lib/ems/holidays';
import {
  planB,
  type ConsumptionProfile,
  type PlannerConfig,
  type PlannerInput,
} from '../../lib/ems/planner';

/**
 * 0.4.27 (owner, 13-12: "welk percentage het plan in die dagen het
 * meeste geld had opgeleverd"): every past day planned again as if the
 * setting "Zonverwachting meetellen voor … %" had been 50, 75, 100 or 125,
 * and once with the sun that really came ("m": what a perfect forecast
 * would have been worth).
 *
 * Per way: the forecast the app kept at 00:20 × the percentage, the real
 * prices (those of the next day from 14:00 on, as they are known then), a
 * new plan every hour with the charge the way itself had left, and each
 * quarter run on the measured house and sun with the model of the
 * comparison per day (`evaluate.ts`). The day is judged net: the cost less
 * what is left in the battery.
 *
 * A way takes 24 plans: a quarter of them per plan run (every 5 minutes),
 * with a pause between two plans so the app stays responsive. A day takes
 * 100 minutes, so about three past days per night (01:00 to 06:00), once.
 * More at a time costs memory: 24 plans in a row raised the peak by 12 MB,
 * 12 by 6 MB (15-12), and at 12 the app came to 139 MB (16-12 05:11); so 6
 * since 0.4.29. Kept in context `ems:eval` / `solar`.
 *
 * ◐ Simpler than the real thing: no weekly schedule, no group limit, no
 * device runs, and a plan per hour instead of per 5 minutes. Every way
 * alike, so the difference between them stays fair.
 */

export const SOLAR_EVAL_KEY = 'solar';
export const SOLAR_EVAL_VERSION = 1;

/** The ways of a day, in the order they are worked out. */
export const REPLAY_WAYS: readonly string[] = [
  ...REPLAY_PCTS.map(String),
  REPLAY_MEASURED,
];

const QUARTER_S = 900;
/**
 * Energy grid of these plans (kWh). The planner's own 0.02 costs 2.5 times
 * the work and changed the outcome by less than a cent in four days
 * (09–12 December, export of 13-12).
 */
const REPLAY_STEP_KWH = 0.05;
const PLAN_EVERY_Q = 4; // a new plan every hour
/** Plans per call of `SolarReplay.step`. */
export const PLANS_PER_STEP = 6;
const NEXT_DAY_FROM_Q = 56; // 14:00: tomorrow's prices are known
/** Least share of the quarters of a day that must be measured. */
const MIN_MEASURED = 0.9;

export interface ForecastDay {
  date: string;
  /** Per quarter of the local day, W; 0 before the snapshot of 00:20. */
  roof: number[];
  dc: number[];
}

/** The app's forecasts of 00:20 (context `ems:shadow` / `forecast`). */
export function forecastDays(
  rows: readonly ContextRow[],
  startOf: (date: string) => number | null,
  quartersOf: (date: string) => number
): Map<string, ForecastDay> {
  const out = new Map<string, ForecastDay>();
  for (const r of rows) {
    try {
      const v = JSON.parse(r.value ?? '') as {
        date?: unknown;
        from?: unknown;
        roof?: unknown;
        dc?: unknown;
      };
      if (
        typeof v.date !== 'string' ||
        !Array.isArray(v.roof) ||
        !Array.isArray(v.dc)
      ) {
        continue;
      }
      const start = startOf(v.date);
      if (start === null) continue;
      const n = quartersOf(v.date);
      // Where the list begins: its own time, else it runs to midnight.
      const first =
        typeof v.from === 'number'
          ? Math.round((v.from / 1000 - start) / QUARTER_S)
          : n - v.roof.length;
      const whole = (list: unknown[]): number[] =>
        Array.from({ length: n }, (_, i) => {
          const x = list[i - first];
          return typeof x === 'number' && Number.isFinite(x) ? x : 0;
        });
      out.set(v.date, { date: v.date, roof: whole(v.roof), dc: whole(v.dc) });
    } catch {
      // a damaged row: that day is not worked out
    }
  }
  return out;
}

export interface ReplayPrices {
  /** € per kWh per quarter of the local day. */
  buy: Array<number | null>;
  /** What a kWh fed back is worth, for days after net metering. */
  sell?: number[];
}

export interface ReplayInput {
  date: string;
  startS: number;
  quarters: number;
  qs: readonly QuarterData[];
  socStartPct: number;
  prices: ReplayPrices;
  forecast: ForecastDay;
  next: { prices: ReplayPrices; forecast: ForecastDay } | null;
}

/** Enough measured to work the day out. */
export function replayable(d: Pick<ReplayInput, 'qs' | 'quarters'>): boolean {
  return d.qs.length >= MIN_MEASURED * d.quarters;
}

/**
 * 0.4.29: a real pause between two plans, not only the next turn of
 * the event loop. The tables of a plan live outside the JavaScript heap and
 * are given back in the background; without time for that, those of the next
 * plans came on top. Measured on a pc (Node, 16-12): the peak of this
 * calculation rose half as much with it; fewer plans per step alone hardly
 * helped.
 */
const PAUSE_MS = 100;

const pause = (): Promise<void> =>
  new Promise(resolve => setTimeout(() => resolve(), PAUSE_MS));

/** What the plans are made with: the settings of now, for every day. */
export interface ReplaySetup {
  model: BatteryModel;
  config: PlannerConfig;
  profile: ConsumptionProfile;
  devMinSocPct: number | null;
}

/** How far a way has come. */
interface WayRun {
  way: string;
  /** The next quarter, the energy left (kWh) and the cost so far (€). */
  i: number;
  e: number;
  cost: number;
  planned: Map<number, Action>;
  planUntil: number;
}

const startEnergy = (d: ReplayInput, m: BatteryModel): number =>
  Math.min(m.maxSoc, Math.max(m.minSoc, d.socStartPct / 100)) * m.capKwh;

function startWay(d: ReplayInput, way: string, s: ReplaySetup): WayRun {
  return {
    way,
    i: 0,
    e: startEnergy(d, s.model),
    cost: 0,
    planned: new Map(),
    planUntil: -1,
  };
}

/**
 * 0.5.5 (review): the cold in a plan of the replay, at the cell
 * temperature of its quarter for the whole plan (as the plan does without
 * a temperature per quarter, `cold-plan.ts` coldNowInput): Sunpura's table
 * per 10 % of charge and the own lower limit. Without the table (a model of
 * before) the settings of group Kou, as before.
 */
export function replayCold(
  cellT: number | null,
  m: BatteryModel
): Pick<PlannerInput, 'chargeCeilingW'> {
  if (cellT === null) return {};
  const c = m.coldMap;
  if (c === undefined) {
    return cellT < m.coldC ? { chargeCeilingW: () => m.coldW } : {};
  }
  if (c.cells(cellT) === null && c.own(cellT) === Infinity) return {};
  return { chargeCeilingW: f => coldMapW(c, m.etaC, f, cellT) };
}

/** The plan at quarter `i` of the day, with what the way knew then. */
function planAt(
  d: ReplayInput,
  q: QuarterData,
  i: number,
  run: WayRun,
  s: ReplaySetup,
  meanP: number
): Map<number, Action> {
  const measured = run.way === REPLAY_MEASURED;
  const factor = measured ? 1 : Number(run.way) / 100;
  const prices: number[] = [];
  const sell: number[] = [];
  const roofW: number[] = [];
  const dcW: number[] = [];
  const after =
    d.prices.sell !== undefined || d.next?.prices.sell !== undefined;
  const add = (p: ReplayPrices, k: number, roof: number, dc: number): void => {
    const buy = p.buy[k] ?? meanP;
    prices.push(buy);
    if (after) sell.push(p.sell?.[k] ?? buy);
    roofW.push(roof);
    dcW.push(dc);
  };
  const real = measured
    ? new Map(d.qs.map(x => [Math.round((x.t - d.startS) / QUARTER_S), x]))
    : null;
  for (let k = i; k < d.quarters; k++) {
    if (real !== null) {
      const x = real.get(k);
      add(d.prices, k, x?.roofW ?? 0, x?.dcW ?? 0);
    } else {
      add(
        d.prices,
        k,
        d.forecast.roof[k]! * factor,
        d.forecast.dc[k]! * factor
      );
    }
  }
  const next = i >= NEXT_DAY_FROM_Q ? d.next : null;
  next?.prices.buy.forEach((_, k) =>
    add(
      next.prices,
      k,
      (next.forecast.roof[k] ?? 0) * factor,
      (next.forecast.dc[k] ?? 0) * factor
    )
  );
  // 0.4.29: as the plan of that day counted.
  const weekendDates = holidayDates(
    q.t * 1000,
    (q.t + prices.length * QUARTER_S) * 1000,
    s.config.timeZone
  );
  const plan = planB(
    {
      nowMs: q.t * 1000,
      prices,
      ...(after ? { exportPrices: sell } : {}),
      roofW,
      dcW,
      profile: s.profile,
      socPct: (run.e / s.model.capKwh) * 100,
      socAgeMs: 0,
      houseNowW: q.houseW,
      devMinSocPct: s.devMinSocPct,
      ...replayCold(q.cellT, s.model),
      ...(weekendDates ? { weekendDates } : {}),
    },
    { ...s.config, solarFactor: 1, step: REPLAY_STEP_KWH }
  );
  return new Map(
    plan.rows
      .slice(0, PLAN_EVERY_Q)
      .map((r, k) => [i + k, actionOfPlan(r.a)] as const)
  );
}

/**
 * Takes a way further by at most `plans` plans. The net cost (€) of the day
 * when it got to the end, else null.
 */
async function advance(
  d: ReplayInput,
  run: WayRun,
  s: ReplaySetup,
  plans: number
): Promise<number | null> {
  const { model } = s;
  const byIndex = new Map(
    d.qs.map(q => [Math.round((q.t - d.startS) / QUARTER_S), q])
  );
  const meanP = d.qs.reduce((sum, q) => sum + q.price, 0) / d.qs.length;
  const floor = Math.max(model.minSoc, model.reserveSoc ?? model.minSoc);
  let left = plans;
  for (; run.i < d.quarters; run.i++) {
    const q = byIndex.get(run.i);
    if (q === undefined) continue;
    if (run.i % PLAN_EVERY_Q === 0 || run.i > run.planUntil) {
      if (left === 0) return null;
      left--;
      run.planned = planAt(d, q, run.i, run, s, meanP);
      run.planUntil = run.i + PLAN_EVERY_Q - 1;
      await pause();
    }
    const action = run.planned.get(run.i) ?? { kind: 'SELF' };
    const r = simulate([q], run.e / model.capKwh, model, () => action, floor);
    run.cost += r.cost;
    run.e = r.eEnd;
  }
  const worth = (run.e - startEnergy(d, model)) * model.etaD * meanP * 0.9;
  return Math.round((run.cost - worth) * 10000) / 10000;
}

/** Net cost (€) of the day for one way, in one go. */
export async function replayWay(
  d: ReplayInput,
  way: string,
  s: ReplaySetup
): Promise<number> {
  return (await advance(d, startWay(d, way, s), s, Infinity))!;
}

interface StoredDay extends ReplayDay {
  v: number;
}

/** The days worked out before, oldest first (the newest row of a date). */
export function replayRows(rows: readonly ContextRow[]): ReplayDay[] {
  const out = new Map<string, ReplayDay>();
  for (const r of rows) {
    try {
      const v = JSON.parse(r.value ?? '') as Partial<StoredDay>;
      if (
        v.v === SOLAR_EVAL_VERSION &&
        typeof v.date === 'string' &&
        typeof v.net === 'object' &&
        v.net !== null
      ) {
        out.set(v.date, { date: v.date, net: v.net });
      }
    } catch {
      // a damaged row: that day is worked out again
    }
  }
  return [...out.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

export interface ReplayStep extends ReplaySetup {
  nowS: number;
  /** The local date now. */
  today: string;
  /** Past local dates to work out, oldest first (at most EURO_WINDOW). */
  dates: () => readonly string[];
  /** Null: no forecast, prices or measurements kept for that date. */
  load: (date: string) => Promise<ReplayInput | null>;
}

/**
 * Keeps track of which day and which way is next: PLANS_PER_STEP plans per
 * call. What is half done stays in memory: a day that the end of the night
 * cuts off goes on the next night. Only a restart loses it (at most 100
 * minutes of work; that day starts over).
 */
export class SolarReplay {
  private days: ReplayDay[] | null = null;
  private busy: {
    input: ReplayInput;
    /**
     * 0.4.29: the settings the day began with, for all its ways: the day may
     * go on the next night, and one way with another reserve or efficiency
     * than the others would compare those instead of the sun.
     */
    setup: ReplaySetup;
    net: Record<string, number>;
    run: WayRun | null;
  } | null = null;
  /** Dates without enough measurements: not tried again until a restart. */
  private readonly skipped = new Set<string>();
  /** Nothing left to do on this date (until the next day). */
  private idleOn: string | null = null;

  /** Reads what was worked out before, once. */
  load(storage: Storage, fromS: number, toS: number): void {
    this.days ??= replayRows(
      storage.readContextFor([EVAL_SOURCE], fromS, toS, SOLAR_EVAL_KEY)
    );
  }

  advice(currentPct: number): EuroAdvice {
    return euroAdvice(this.days ?? [], currentPct);
  }

  /** Works on one way of one day; true when a day was finished. */
  async step(storage: Storage, s: ReplayStep): Promise<boolean> {
    const days = (this.days ??= []);
    if (this.busy === null) {
      if (this.idleOn === s.today) return false;
      const done = new Set(days.map(d => d.date));
      for (const date of s.dates()) {
        if (done.has(date) || this.skipped.has(date)) continue;
        const input = await s.load(date);
        if (input !== null && replayable(input)) {
          const { model, config, profile, devMinSocPct } = s;
          this.busy = {
            input,
            setup: { model, config, profile, devMinSocPct },
            net: {},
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
    const { input, setup, net } = busy;
    try {
      const way = REPLAY_WAYS.find(w => net[w] === undefined)!;
      busy.run ??= startWay(input, way, setup);
      const cost = await advance(input, busy.run, setup, PLANS_PER_STEP);
      if (cost === null) return false;
      net[way] = cost;
      busy.run = null;
    } catch (error) {
      // Never the same failure every five minutes: on to the next day.
      this.skipped.add(input.date);
      this.busy = null;
      throw error;
    }
    if (REPLAY_WAYS.some(w => net[w] === undefined)) return false;
    this.busy = null;
    const row: StoredDay = { v: SOLAR_EVAL_VERSION, date: input.date, net };
    storage.writeContext([
      {
        ts: s.nowS,
        source: EVAL_SOURCE,
        key: SOLAR_EVAL_KEY,
        value: JSON.stringify(row),
      },
    ]);
    this.days = [...days, { date: input.date, net }]
      .sort((a, b) => (a.date < b.date ? -1 : 1))
      .slice(-EURO_WINDOW);
    return true;
  }
}
