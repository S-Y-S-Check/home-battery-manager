import type { ContextRow } from '../db/types';
import {
  actionOfPlan,
  costWithoutBattery,
  endWorth,
  measuredCost,
  measuredWorth,
  modelKey,
  reserveOf,
  simulate,
  type Action,
  type BatteryModel,
  type DayWorth,
  type QuarterData,
} from './evaluate';
import type { MissingDay } from './missing-days';
import { planB, type PlannerConfig, type PlannerInput } from './planner';
import type { Strategy } from './schedule';

/**
 * 0.4.27 (owner, 29-11 and 15-12: "niet verdienen met
 * handelen, wel vergelijken"): what the last days would have cost with each
 * strategy. Per past day, with the prices of the whole day, the real use of
 * the house and the real sun, the planner makes its best plan under each
 * strategy; `evaluate.ts` then works out what that plan cost, with the same
 * battery model and the same worth of the end charge as the comparison per
 * day (Prijzen en kosten). Every way keeps the same backup reserve.
 *
 * So this is afterwards, knowing everything: the best each strategy could
 * have done. The plan that steers must guess the use and the sun, and comes
 * close at best.
 *
 * Trading with the grid: the planner may sell out of the battery when a kWh
 * sold earns at least 5 cent more than any other use of it. 0.5.0:
 * a strategy the user may choose too (`trade.ts`), with the same
 * power and margin; the margin is a setting (`tradeMinEur`, default 5
 * cent). The power too ("Vermogen bij handelen", `tradeW`, default
 * 800 W, at most the discharge power: `tradeWatts`); before, it was the
 * discharge power and at most 800 W on a shared group.
 *
 * One day costs three plans (± 15 ms each on a PC), so the service does one
 * day per plan run and keeps it (context `ems:strat`).
 *
 * Pure: no Homey, no clock, no I/O.
 */

export const STRAT_SOURCE = 'ems:strat';
export const STRAT_KEY = 'day';
// 2 (0.4.28): what the battery's own use cost (`ownEur`).
// 3 (0.5.5): the cold by Sunpura's table, per 10 % of charge.
// 4 (0.5.6): the plan without plan rules (`best`), and in the cold also
// what the cells give.
// 5 (0.6.9): the end charge at the mean price of the next day, in the plans
// as in the costs (evaluate.ts, `DayWorth`).
export const STRAT_VERSION = 5;
/** Days back that are compared. */
export const STRAT_DAYS = 7;
/**
 * 0.5.6: days back that are worked out and kept, for "how close to
 * perfect?" (`perfect.ts`); the card of the strategies still shows 7.
 */
export const STRAT_KEEP_DAYS = 14;
/** Quarters a day needs to count (as the table per day on the page). */
export const STRAT_MIN_QUARTERS = 88;
/** A sale must earn at least this much more (€/kWh), losses included. */
export const TRADE_MIN_EUR = 0.05;

/** A strategy, or what it is compared with (0.5.0: `trade` is one too). */
export type WayId =
  Extract<Strategy, 'ems' | 'self' | 'self_charge'> | 'trade' | 'none' | 'real';

export interface StrategyDay {
  v: number;
  date: string;
  /** With which settings it was worked out (`strategyKey`). */
  key: string;
  quarters: number;
  /** Net € of the day per way; `real` null without a state of charge. */
  eur: Record<WayId, number | null>;
  /** 0.4.28: what the battery's own use cost, in every way but "none" (€). */
  ownEur: number;
  /**
   * 0.5.6: net € of the plan with perfect knowledge and no plan rules: no
   * minimum profit, no threshold for switching, no weight on feeding in,
   * the same backup reserve as a hard floor. Null when no plan was made.
   */
  best?: number | null;
  /** 0.6.9: what the charge counts at, as in `EvalDay`. */
  dayP?: number;
  nextP?: number | null;
}

/** 0.5.6: a kept day for "how close to perfect?" (`perfect.ts`). */
export interface PerfectSource {
  date: string;
  quarters: number;
  /** Net € with perfect knowledge: without and with the plan rules. */
  best: number | null;
  rules: number | null;
  /** 0.6.9: the battery settings it was worked out with (`modelKey`). */
  model?: string;
}

export interface StrategyView {
  /** The days in the sums, oldest first (YYYY-MM-DD). */
  dates: string[];
  /** Days still to be worked out (one per plan run). */
  todo: number;
  /**
   * 0.4.28: `todo` because a setting changed: days worked out with
   * other numbers are done again.
   */
  redo: boolean;
  /** 0.4.28: the days that do not count and why, oldest first. */
  missing: MissingDay[];
  /** The reserve every way keeps (%), and the power trading sells with. */
  reservePct: number;
  tradeW: number;
  /**
   * `tradeW` is above the safe 800 W while the battery shares a
   * group (a warning; before this setting the 800 W was a cap, `tradeShared`).
   */
  tradeWarn: boolean;
  /**
   * 0.4.28: only when every strategy is dearer than no battery: what the
   * battery itself uses (W) and what that cost over these days (€).
   */
  own: { w: number; eur: number } | null;
  /** Cheapest first; `diff` = against no battery (negative = cheaper). */
  ways: Array<{ id: WayId; eur: number; diff: number }>;
  /**
   * 0.5.6: every kept day (up to STRAT_KEEP_DAYS, oldest first) with its
   * two plans with perfect knowledge, and how many are still to be worked
   * out; absent when not asked for.
   */
  perfect?: PerfectSource[];
  perfectTodo?: number;
}

/**
 * A day worked out with other settings is done again. 0.5.0: the
 * margin of a sale counts only when it is not the default, so the days kept
 * by 0.4.29 stay valid.
 */
export function strategyKey(
  m: BatteryModel,
  c: PlannerConfig,
  tradeW: number,
  exportFormula: string | null,
  tradeMinEur: number = TRADE_MIN_EUR
): string {
  return [
    modelKey(m),
    ...[c.fc, c.sw, c.exportPen],
    ...[c.exportEur, tradeW, exportFormula ?? ''],
    ...(tradeMinEur === TRADE_MIN_EUR ? [] : [tradeMinEur]),
    // 0.5.6: the worth of the end charge only when it is not the default.
    ...(c.endFactor === undefined ? [] : [c.endFactor]),
  ].join('|');
}

/** 0.6.9: the battery settings at the front of a `strategyKey`. */
const modelOfKey = (key: string): string => key.split('|', 11).join('|');

/**
 * 0.5.5 (review): the cold in the plans of a past day, by the cell
 * temperature of each quarter: Sunpura's table per 10 % of charge and the
 * user's own lower limit, as the plan counts them; without the table (a
 * model of before) the settings of group Kou, as before.
 */
export function strategyCold(
  qs: readonly QuarterData[],
  m: BatteryModel
): Pick<
  PlannerInput,
  'chargeCapW' | 'coldCapW' | 'coldCellW' | 'coldCellOutW'
> {
  const c = m.coldMap;
  if (c === undefined) {
    return {
      chargeCapW: qs.map(q =>
        q.cellT !== null && q.cellT < m.coldC ? m.coldW : Infinity
      ),
    };
  }
  const cells = qs.map(q => (q.cellT === null ? null : c.cells(q.cellT)));
  const own = qs.map(q => (q.cellT === null ? Infinity : c.own(q.cellT)));
  // 0.5.6: what the cells give, as the comparison counts it.
  const out = qs.map(q =>
    q.cellT === null ? null : (c.out?.(q.cellT) ?? null)
  );
  // Nothing when the cold limits nothing: the plan as without it.
  return {
    ...(cells.some(x => x !== null) ? { coldCellW: cells } : {}),
    ...(own.some(x => x !== Infinity) ? { coldCapW: own } : {}),
    ...(out.some(x => x !== null) ? { coldCellOutW: out } : {}),
  };
}

/**
 * 0.5.7 (memory): the plans of one past day, each asked for on its own, so
 * the service can give memory back between them (`strategyDaySteps`).
 */
interface DayWork {
  ems: () => number | null;
  self: () => number;
  selfCharge: () => number | null;
  trade: () => number | null;
  best: () => number | null;
  /** The day, from the five amounts above. */
  day: (
    ems: number | null,
    self: number,
    selfCharge: number | null,
    trade: number | null,
    best: number | null
  ) => StrategyDay;
}

function dayWork(
  date: string,
  qs: readonly QuarterData[],
  socStartPct: number,
  socEndPct: number | null,
  m: BatteryModel,
  config: PlannerConfig,
  tradeW: number,
  key: string,
  tradeMinEur: number,
  p: DayWorth
): DayWork {
  const reserve = reserveOf(m);
  const worth = endWorth(qs, socStartPct, m, p);
  const r4 = (x: number): number => Math.round(x * 10000) / 10000;
  const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;
  const net = (pick: (q: QuarterData) => Action | null): number => {
    const r = simulate(qs, socStartPct / 100, m, pick, reserve);
    return r4(r.cost - worth(r.eEnd));
  };
  // The real house as "extra load" on an empty profile: what the planner
  // must know is known, whatever the weekday or the clock change.
  const none = Array<number>(96).fill(0);
  const input: PlannerInput = {
    nowMs: qs[0]!.t * 1000,
    prices: qs.map(q => q.price),
    exportPrices: qs.map(q => q.exportPrice),
    roofW: qs.map(q => Math.max(0, q.roofW)),
    dcW: qs.map(q => Math.max(0, q.dcW)),
    profile: { werkdag: none, weekend: none },
    extraLoadW: qs.map(q => Math.max(0, q.houseW)),
    ...strategyCold(qs, m),
    socPct: socStartPct,
    socAgeMs: null,
    houseNowW: null,
    // Every way stops at the reserve, as in `evaluateDay`.
    devMinSocPct: Math.round(reserve * 100),
  };
  // 0.6.9: the plan counts what is left at the end at a share of the mean of
  // its own prices; here at that share of the next day's mean, as `worth`.
  const meanP = qs.reduce((s, q) => s + q.price, 0) / qs.length;
  const endP = p.nextP ?? p.dayP ?? meanP;
  const ahead = Math.abs(meanP) > 1e-6 ? endP / meanP : 1;
  const endFactor =
    ahead === 1 && config.endFactor === undefined
      ? undefined
      : (config.endFactor ?? 0.9) * ahead;
  const known: PlannerConfig = {
    ...config,
    salderingEnd: '', // exportPrices holds for every quarter
    solarFactor: 1,
    ...(endFactor === undefined ? {} : { endFactor }),
  };
  const planned = (
    over: Partial<PlannerInput>,
    cfg: PlannerConfig = known
  ): number | null => {
    const plan = planB({ ...input, ...over }, cfg);
    if (plan.safe) return null;
    const act = new Map(
      plan.rows.map((r, i) => [qs[i]!.t, actionOfPlan(r.a)] as const)
    );
    return net(q => act.get(q.t) ?? null);
  };
  return {
    ems: () => planned({}),
    self: () => net(() => ({ kind: 'SELF' })),
    selfCharge: () =>
      planned({
        constraints: qs.map(() => ({
          kind: 'strategy',
          strategy: 'self_charge',
        })),
      }),
    trade: () => planned({ trade: { w: tradeW, minEur: tradeMinEur } }),
    // 0.5.6: the same day without the plan rules; the reserve stays the
    // floor through `devMinSocPct`.
    best: () =>
      planned(
        {},
        {
          ...known,
          fc: 0,
          sw: 0,
          exportPen: 0,
          noodSoc: known.battery.minSoc,
          // Its own rule on the worth of the end is no part of perfect.
          ...(endFactor === undefined ? {} : { endFactor: 0.9 * ahead }),
        }
      ),
    day: (ems, self, selfCharge, trade, best) => ({
      v: STRAT_VERSION,
      date,
      key,
      quarters: qs.length,
      // As `standby` in the table per day (evaluate.ts, splitDiff).
      ownEur: r4(
        qs.reduce((s, q) => s + ((m.ownW * 0.25) / 1000) * q.price, 0)
      ),
      eur: {
        ems,
        self,
        self_charge: selfCharge,
        trade,
        none: r4(costWithoutBattery(qs)),
        real:
          socEndPct === null
            ? null
            : r4(
                measuredCost(qs) -
                  measuredWorth(qs, socStartPct, socEndPct, m, p)
              ),
      },
      best,
      dayP: r6(p.dayP ?? meanP),
      nextP: typeof p.nextP === 'number' ? r6(p.nextP) : null,
    }),
  };
}

/** One past day under each strategy. */
export function strategyDay(
  date: string,
  qs: readonly QuarterData[],
  socStartPct: number,
  socEndPct: number | null,
  m: BatteryModel,
  config: PlannerConfig,
  tradeW: number,
  key: string,
  /** 0.5.0: the least a sale must earn (€/kWh), as the setting. */
  tradeMinEur: number = TRADE_MIN_EUR,
  /** 0.6.9: what the charge counts at. */
  p: DayWorth = {}
): StrategyDay {
  const w = dayWork(
    date,
    qs,
    socStartPct,
    socEndPct,
    m,
    config,
    tradeW,
    key,
    tradeMinEur,
    p
  );
  const ems = w.ems();
  const self = w.self();
  const selfCharge = w.selfCharge();
  const trade = w.trade();
  return w.day(ems, self, selfCharge, trade, w.best());
}

/**
 * 0.5.7 (memory): the same day with the same numbers, with a pause after
 * each of its four plans. A plan tries every action at every charge of
 * every quarter and leaves tens of MB of short-lived numbers behind; four
 * plans straight after each other raised the memory peak by 10 MB on the
 * owner's Homey (19-12, "planrun · strategieën" 112.5 → 122.6 MB). In the
 * pause the service gives that memory back (`diag/breath.ts`).
 */
export async function strategyDaySteps(
  pause: () => Promise<void>,
  date: string,
  qs: readonly QuarterData[],
  socStartPct: number,
  socEndPct: number | null,
  m: BatteryModel,
  config: PlannerConfig,
  tradeW: number,
  key: string,
  tradeMinEur: number = TRADE_MIN_EUR,
  p: DayWorth = {}
): Promise<StrategyDay> {
  const w = dayWork(
    date,
    qs,
    socStartPct,
    socEndPct,
    m,
    config,
    tradeW,
    key,
    tradeMinEur,
    p
  );
  const ems = w.ems();
  await pause();
  const self = w.self();
  const selfCharge = w.selfCharge();
  await pause();
  const trade = w.trade();
  await pause();
  const best = w.best();
  await pause();
  return w.day(ems, self, selfCharge, trade, best);
}

/** 0.4.28: why a day could not be worked out, in the order asked. */
export function strategyMissing(
  date: string,
  charge: boolean,
  prices: boolean,
  quarters: number,
  of: number
): MissingDay {
  if (!charge) return { date, why: 'charge' };
  if (!prices) return { date, why: 'prices' };
  if (quarters === 0) return { date, why: 'quarters', quarters, of };
  // The battery answered that day, but never with a state of charge.
  return { date, why: 'charge' };
}

/** The kept days (the latest per date and key). */
export function strategyRows(
  rows: readonly ContextRow[]
): Map<string, StrategyDay> {
  const out = new Map<string, StrategyDay>();
  for (const r of rows) {
    if (r.value === null) continue;
    try {
      const d = JSON.parse(r.value) as StrategyDay;
      if (d.v === STRAT_VERSION && typeof d.date === 'string' && d.eur) {
        out.set(d.date, d);
      }
    } catch {
      // a broken row is done again
    }
  }
  return out;
}

const WAYS: readonly WayId[] = [
  'ems',
  'self',
  'self_charge',
  'trade',
  'none',
  'real',
];

const STRATEGIES: readonly WayId[] = ['ems', 'self', 'self_charge', 'trade'];

/** The sums over the complete days, cheapest first. */
export function strategyView(
  days: readonly StrategyDay[],
  todo: number,
  reservePct: number,
  tradeW: number,
  more: {
    redo?: boolean;
    /** The days that could not be worked out, and why. */
    failed?: readonly MissingDay[];
    quartersOf?: (date: string) => number;
    ownW?: number;
    tradeWarn?: boolean;
    /** 0.5.6: the kept days beyond the card's, and how many are to do. */
    perfect?: readonly StrategyDay[];
    perfectTodo?: number;
  } = {}
): StrategyView {
  const ok = days
    .filter(d => d.quarters >= STRAT_MIN_QUARTERS)
    .sort((a, b) => (a.date < b.date ? -1 : 1));
  const sum = (id: WayId): number | null =>
    ok.reduce<number | null>((s, d) => {
      const x = d.eur[id];
      return s === null || typeof x !== 'number' ? null : s + x;
    }, 0);
  const r2 = (x: number): number => Math.round(x * 100) / 100;
  const none = sum('none') ?? 0;
  const ways =
    ok.length === 0
      ? []
      : WAYS.map(id => ({ id, eur: sum(id) }))
          .filter((w): w is { id: WayId; eur: number } => w.eur !== null)
          .sort((a, b) => a.eur - b.eur)
          // The difference of the amounts as shown.
          .map(w => ({
            id: w.id,
            eur: r2(w.eur),
            diff: r2(r2(w.eur) - r2(none)),
          }));
  const missing: MissingDay[] = [
    ...(more.failed ?? []),
    ...days
      .filter(d => d.quarters < STRAT_MIN_QUARTERS)
      .map(d => ({
        date: d.date,
        why: 'quarters' as const,
        quarters: d.quarters,
        of: more.quartersOf?.(d.date) ?? 96,
      })),
  ].sort((a, b) => (a.date < b.date ? -1 : 1));
  const dearer =
    ways.length > 0 &&
    STRATEGIES.every(id => (ways.find(w => w.id === id)?.diff ?? 0) > 0);
  return {
    dates: ok.map(d => d.date),
    todo,
    redo: todo > 0 && more.redo === true,
    missing,
    reservePct,
    tradeW,
    tradeWarn: more.tradeWarn === true,
    own:
      dearer && more.ownW !== undefined && more.ownW > 0
        ? { w: more.ownW, eur: r2(ok.reduce((s, d) => s + d.ownEur, 0)) }
        : null,
    ways,
    ...(more.perfect === undefined
      ? {}
      : {
          perfect: [...more.perfect]
            .sort((a, b) => (a.date < b.date ? -1 : 1))
            .map(d => ({
              date: d.date,
              quarters: d.quarters,
              best: d.best ?? null,
              rules: d.eur.ems,
              model: modelOfKey(d.key),
            })),
          perfectTodo: more.perfectTodo ?? 0,
        }),
  };
}
