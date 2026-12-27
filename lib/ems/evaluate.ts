import type { ContextRow } from '../db/types';
import { socBand } from './cell-map';
import type { DayMoment } from './day-moments';

/**
 * Phase B (0.3.4): the real steering against the app, in
 * euros per day, on equal terms. With one battery model, the real house
 * load, the real sun and the real prices of a past day, the app works out
 * what that day cost with
 *  - what the battery really did, per quarter (0.4.19: read from the
 *    meters, whoever steered: the EMS scripts until 13-12, Sunpura AI, a
 *    hand, another app; before 0.4.19 what the scripts told it),
 *  - the app's own plan in shadow (its action at the start of each quarter),
 *  - only self-consumption (no planning at all),
 *  - no home battery (the DC solar then through an inverter, 96 %),
 * and, as a check on the model, what the day really cost by the meter.
 *
 * Like the planner and `ems-evaluate`, a day is judged net: the cost minus
 * what is left in the battery at the end, plus what was in it at the start,
 * valued as the planner values it (charge × discharge efficiency × mean
 * price × 0.9), counted from the same start for every way. 0.6.9: the start
 * at the mean price of the day itself, the end at that of the NEXT day,
 * where it is used: so the days of a period add up to that period, and a
 * day that charged for tomorrow is no longer dearer than it was
 * (`DayWorth`). The model is the planner's (`ems-plan-b`
 * v1.6 simulate), simplified to one quarter at a time: DC solar into the
 * battery first, hold takes no AC surplus, self-consumption follows
 * the house within the battery's powers, charging capped when cold and near
 * full.
 */

export type Action =
  | { kind: 'SELF' }
  | { kind: 'HOLD' }
  | { kind: 'CHARGE'; w: number }
  | { kind: 'DISCHARGE'; w: number };

export interface BatteryModel {
  capKwh: number;
  minSoc: number; // fraction
  maxSoc: number;
  /**
   * 0.4.4: backup reserve (fraction). "Only self-consumption" stops
   * there, as the plan and the scripts keep it; without it at minSoc.
   */
  reserveSoc?: number;
  pChgKw: number;
  pDisKw: number;
  etaC: number;
  etaD: number;
  etaDC: number;
  ownW: number;
  coldC: number;
  coldW: number;
  /**
   * 0.5.5 (review): the cold as Sunpura's table has it, as the
   * plan counts it (`cold.ts` coldModel). Instead of coldC and coldW.
   */
  coldMap?: ColdModel;
  /** From this SoC fraction at most this many W (AC side). */
  chgTop: ReadonlyArray<readonly [number, number]>;
}

/** 0.5.5 (review): the cold by Sunpura's table (`cell-map.ts`). */
export interface ColdModel {
  /**
   * Per 10 % of charge the most the cells take at this cell temperature
   * (W at the cells); null = never less than the battery charges with.
   */
  cells(cellC: number): readonly number[] | null;
  /** The user's own lower limit (W, socket side), Infinity = none. */
  own(cellC: number): number;
  /**
   * 0.5.6: per 10 % of charge the most the cells give at this cell
   * temperature (W at the cells); null = never less than the battery
   * discharges with. Absent: no limit on discharging.
   */
  out?(cellC: number): readonly number[] | null;
}

/**
 * 0.5.5 (review): the most the cold lets in from the socket (W) at
 * this charge (fraction) and cell temperature; Infinity = no limit.
 */
export function coldMapW(
  c: ColdModel,
  etaC: number,
  socFrac: number,
  cellC: number
): number {
  const cells = c.cells(cellC);
  // The planner asks at the edge of a band (0.1 = 9.99… %).
  const table =
    cells === null ? Infinity : cells[socBand(socFrac * 100 + 1e-6)]! / etaC;
  return Math.min(table, c.own(cellC));
}

export interface QuarterData {
  t: number; // quarter start, epoch s
  houseW: number;
  roofW: number; // AC solar
  dcW: number; // DC solar into the battery
  /** Measured grid energy in the quarter, kWh: + taken, − returned. */
  gridKwh: number;
  /**
   * 0.6.9: what was taken and what went back in the quarter, apart (kWh, both
   * ≥ 0): after net metering the meter does not set them off against each
   * other. Absent: only the net above is known.
   */
  takenKwh?: number;
  backKwh?: number;
  price: number; // €/kWh taken
  exportPrice: number; // €/kWh returned
  cellT: number | null;
  /** 0.4.19: what the battery really did, from the meters. */
  actual: Action | null;
  app: Action | null;
  /** 0.4.4: the battery's AC side as measured (W, + = charging). */
  batW?: number;
  /** 0.4.4: state of charge at the end of the quarter (%), if known. */
  socEnd?: number | null;
  /** 0.6.9: just before this quarter some were not measured. */
  gap?: QuarterGap;
}

/** 0.6.9: quarters that were not measured, before the one that carries it. */
export interface QuarterGap {
  /** Charge (points) that came in (+) or left (−) meanwhile. */
  soc: number;
  /** Mean import price of those quarters (€/kWh), when known. */
  price: number | null;
}

/**
 * 0.6.9: what a day's charge is counted at, and what of it was not measured.
 * Absent (or `nextP` null): the end at the day's own mean, as before 0.6.9,
 * until the prices of the next day are known.
 */
export interface DayWorth {
  /** Mean import price of the whole day (€/kWh); else of its quarters. */
  dayP?: number;
  /** Mean import price of the next day (€/kWh). */
  nextP?: number | null;
  /**
   * Charge (points) that came in (+) or left (−) while the day was not
   * measured: its kWh are in no cost, so its worth may not count either.
   */
  gapSoc?: number;
  /** Quarters of the day that are missing altogether. */
  missing?: number;
}

export interface WayResult {
  cost: number;
  net: number;
  socEnd: number; // %
}

// 2 (0.3.5): the scripts' commands from the write events (1 had none).
// 3 (0.4.4): self-consumption keeps the backup reserve; the house's
// use, the mean price and the cost of the stored power; solar in the
// dark or hanging counts as 0.
// 5 (0.4.19): the real steering from the meters ('actual'), not the
// scripts' commands; days are worked out again.
// 6 (0.4.27): where the difference with "no battery" comes from.
// 7 (0.5.5): the cold by Sunpura's table, per 10 % of charge.
// 8 (0.5.6): in the cold also what the cells give, and the limit
// follows the charge inside a quarter, as the planner counts.
// 9 (0.6.9): the end charge at the mean price of the next day; charge that
// moved while nothing was measured has no worth; the app's plan keeps the
// reserve too; taken and returned apart after net metering.
export const EVAL_VERSION = 9;

/**
 * 0.4.27: where the difference between the meter and "no
 * battery" comes from, in €. All four as positive amounts:
 * diff = standby + loss − shift − sun.
 */
export interface DiffSplit {
  /** What the battery's own use cost. */
  standby: number;
  /**
   * What went into the battery and did not come out, at the day's mean
   * price; what is left in it counts as value. A little below 0 is the
   * meters' error, shown as it is.
   */
  loss: number;
  /**
   * What moving power from cheap to dear quarters brought; 0.6.9: with what
   * the charge kept for the next day is worth more (or less) there.
   */
  shift: number;
  /** What storing the own sun brought instead of feeding it in. */
  sun: number;
  /**
   * 0.7.0: the kWh behind those amounts, so they can be checked by hand;
   * absent on a day worked out before, null when it could not be added.
   */
  kwh?: SplitKwh | null;
}

/**
 * 0.7.0: the kWh of a `DiffSplit` and the euros they make, before the rounding
 * to cents. Every number can be added up over days:
 *  - stand-by and loss: kWh × the day's mean price;
 *  - shift = inEur + outEur + aheadEur: what was charged × how much cheaper
 *    than the mean it was then, what was given × how much dearer, and what
 *    the charge at the end is worth more the next day.
 */
export interface SplitKwh {
  standbyKwh: number;
  standbyEur: number;
  lossKwh: number;
  lossEur: number;
  inKwh: number;
  inEur: number;
  outKwh: number;
  outEur: number;
  aheadEur: number;
  /** Own sun that was not fed in (only when that has another price). */
  sunKwh: number;
  sunEur: number;
}

export const SPLIT_KWH_KEYS = [
  'standbyKwh',
  'standbyEur',
  'lossKwh',
  'lossEur',
  'inKwh',
  'inEur',
  'outKwh',
  'outEur',
  'aheadEur',
  'sunKwh',
  'sunEur',
] as const satisfies ReadonlyArray<keyof SplitKwh>;

/** The kWh of several days together, or null when a day has none. */
export function sumSplitKwh(
  list: ReadonlyArray<DiffSplit | null | undefined>
): SplitKwh | null {
  const out = {} as SplitKwh;
  for (const k of SPLIT_KWH_KEYS) {
    let sum = 0;
    for (const s of list) {
      const v = s?.kwh?.[k];
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      sum += v;
    }
    out[k] = r4(sum);
  }
  return list.length === 0 ? null : out;
}

/**
 * 0.7.0: a day worked out before the kWh were kept, with those of the same day
 * worked out again. Not one amount changes: when the second time gives other
 * ones (another setting of the battery since then) the kWh do not belong to
 * them, and the day goes without.
 */
export function withSplitKwh(old: EvalDay, again: EvalDay | null): EvalDay {
  if (!old.split) return old;
  const a = old.split;
  const b = again?.split;
  const same =
    !!b &&
    a.standby === b.standby &&
    a.loss === b.loss &&
    a.shift === b.shift &&
    a.sun === b.sun &&
    old.none.cost === again.none.cost &&
    old.measured?.net === again.measured?.net;
  return { ...old, split: { ...a, kwh: same ? (b.kwh ?? null) : null } };
}

/**
 * 0.4.4: what a kWh out of the battery cost. The energy in the
 * cells is kept with its cost (a moving average): charging adds what the
 * socket took × the price of that quarter (the stand-by too, which stores
 * nothing), solar on the battery (DC) adds energy for free, and what the
 * cells give takes its share of the cost along. The energy follows the
 * measured state of charge, so losses raise the cost of what is left.
 */
export interface StoreCost {
  /** kWh the battery gave on the AC side (its socket). */
  outKwh: number;
  /** € per kWh given: charge price, losses and stand-by included. */
  costPerKwh: number | null;
  /** € per kWh that power would have cost from the grid at that moment. */
  valuePerKwh: number | null;
  /** The energy in the cells and its cost at the end, for the next day. */
  endKwh: number;
  endCostEur: number;
}

export interface EvalDay {
  v: number;
  date: string;
  /** Quarters with every measurement and a price. */
  quarters: number;
  /** Quarters with an app plan (the rest counted as self-consumption). */
  planned: number;
  prices: string;
  socStart: number;
  measured: WayResult | null;
  /** 0.4.19: the real steering, as the battery did it (model). */
  actual?: WayResult;
  /** Before 0.4.19 (EVAL_VERSION ≤ 4): what the scripts told the battery. */
  scripts?: WayResult;
  app: WayResult;
  self: WayResult;
  none: { cost: number };
  /** 0.4.4: what the house used in these quarters (kWh). */
  houseKwh?: number;
  /** 0.4.4: mean import price over these quarters (€/kWh). */
  meanPrice?: number;
  /** 0.4.4: the cost of the stored power, from the measurements. */
  store?: StoreCost | null;
  /** 0.4.4: the backup reserve (%) every way kept. */
  reservePct?: number;
  /** 0.4.27: measured − no battery, in parts; null without a meter. */
  split?: DiffSplit | null;
  /**
   * 0.6.9: what the charge counts at (€/kWh): at the start the mean of the
   * day, at the end that of the next day; null = not known yet, so the end
   * counts at the day's own mean for now and the day is done again later.
   */
  dayP?: number;
  nextP?: number | null;
  /** 0.6.9: the battery settings it was worked out with (`modelKey`). */
  key?: string;
  /**
   * 0.4.22: for a day after net metering, Homey Energie's
   * feed-in formula the day was valued with (on the market price per
   * quarter), or null for the fixed price; absent before the end date.
   * 0.4.27: or the rule of the supplier chosen in the app, as one
   * text with all its amounts (`feed-in.ts`, "leverancier zonneplan | …").
   */
  exportFormula?: string | null;
  /**
   * 0.5.4: the moments of the day for the card "Gisteren"
   * (`day-moments.ts`); absent on days worked out before 0.5.4.
   */
  moments?: DayMoment[];
}

const H = 0.25; // hours per quarter
const r2 = (x: number): number => Math.round(x * 100) / 100;
const r1 = (x: number): number => Math.round(x * 10) / 10;
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4 + 0; // never "−0"
const r6 = (x: number): number => Math.round(x * 1e6) / 1e6;

function ceilingW(
  m: BatteryModel,
  socFrac: number,
  cellT: number | null
): number {
  let w = m.pChgKw * 1000;
  if (cellT !== null && m.coldMap) {
    w = Math.min(w, coldMapW(m.coldMap, m.etaC, socFrac, cellT));
  } else if (cellT !== null && cellT < m.coldC) w = Math.min(w, m.coldW);
  for (const [f, tw] of m.chgTop) if (socFrac >= f - 1e-9) w = Math.min(w, tw);
  return w;
}

/**
 * 0.5.6: the kWh the battery takes from the socket in a quarter when
 * asked for `askKwh`, from the energy `e` (kWh) at the cell temperature
 * `cellC`. The limit follows the charge inside the quarter: per 10 % of
 * charge (Sunpura's table and the own lower limit), per step near full
 * (`chgTop`) and up to the upper limit, as the planner's `fill` does for
 * the socket side. Solar on the battery is not counted here: `simulate`
 * puts it in first.
 */
export function takeKwh(
  m: BatteryModel,
  e: number,
  cellC: number | null,
  askKwh: number
): number {
  const eMax = m.capKwh * m.maxSoc;
  const askW = Math.min((askKwh / H) * 1000, m.pChgKw * 1000);
  if (!(askW > 0)) return 0;
  const edges = [
    ...Array.from({ length: 9 }, (_, k) => (m.capKwh * (k + 1)) / 10),
    ...m.chgTop.map(([f]) => m.capKwh * f),
  ]
    .filter(x => x < eMax)
    .sort((a, b) => a - b);
  let t = 0;
  let ac = 0;
  while (t < H - 1e-12 && e < eMax - 1e-12) {
    // The limit of the band this energy is in (the edge belongs to the
    // band above it).
    const w = Math.min(askW, ceilingW(m, (e + 1e-9) / m.capKwh, cellC));
    if (!(w > 1e-9)) break;
    const hi = edges.find(x => x > e + 1e-9) ?? eMax;
    const dt = Math.min(H - t, ((hi - e) * 1000) / (w * m.etaC));
    e = Math.min(eMax, e + (w * m.etaC * dt) / 1000);
    ac += (w * dt) / 1000;
    t += dt;
  }
  return ac;
}

/**
 * 0.5.6: the most the cells let the battery give in a quarter (kWh,
 * socket side) from the energy `e`, Infinity = no limit: the lowest of the
 * band it starts in and the lowest it can reach, as `outCap` in the
 * planner (the table never gives more at a lower charge).
 */
function coldGiveKwh(m: BatteryModel, e: number, cellC: number | null): number {
  const c = cellC === null ? null : (m.coldMap?.out?.(cellC) ?? null);
  if (c === null) return Infinity;
  const low = Math.max(m.capKwh * m.minSoc, e - (m.pDisKw * H) / m.etaD);
  const at = (x: number): number =>
    c[socBand((x / m.capKwh) * 100 + 1e-6)] ?? Infinity;
  return (Math.max(0, Math.min(at(e), at(low))) * m.etaD * H) / 1000;
}

/**
 * Cost (€) of a day for one way of running the battery, and the end charge.
 * 0.4.4: `floor` (fraction) = how low it may discharge, default the
 * lower limit; "only self-consumption" passes the backup reserve.
 */
export function simulate(
  qs: readonly QuarterData[],
  startSoc: number, // fraction
  m: BatteryModel,
  pick: (q: QuarterData) => Action | null,
  floor = m.minSoc
): { cost: number; eEnd: number } {
  const eMin = m.capKwh * m.minSoc;
  const eMax = m.capKwh * m.maxSoc;
  const eFloor = m.capKwh * Math.max(m.minSoc, floor);
  let e = Math.min(eMax, Math.max(eMin, startSoc * m.capKwh));
  let cost = 0;
  for (const q of qs) {
    const act = pick(q) ?? { kind: 'SELF' };
    // DC solar goes into the cells first; what does not fit leaves as AC.
    const dc = (Math.max(0, q.dcW) * H) / 1000;
    const intoCell = Math.min(dc * m.etaDC, Math.max(0, eMax - e));
    e += intoCell;
    const spillAc = ((dc * m.etaDC - intoCell) / m.etaDC) * 0.95;
    // + : the house needs it; − : surplus on the AC side.
    const net =
      ((Math.max(0, q.houseW) + m.ownW - Math.max(0, q.roofW)) * H) / 1000 -
      spillAc;
    const room = Math.max(0, eMax - e) / m.etaC; // AC kWh that still fits
    const cap = (ceilingW(m, e / m.capKwh, q.cellT) * H) / 1000;
    // 0.5.6: where Sunpura's table limits at this temperature, the
    // limit follows the charge inside the quarter; elsewhere as before.
    const banded =
      q.cellT !== null && (m.coldMap?.cells(q.cellT) ?? null) !== null;
    const take = (ask: number): number =>
      banded ? takeKwh(m, e, q.cellT, ask) : Math.min(ask, cap, room);
    const canGive = Math.min(
      Math.max(0, e - eFloor) * m.etaD,
      coldGiveKwh(m, e, q.cellT)
    );
    let grid = net;
    if (act.kind === 'SELF') {
      if (net > 0) {
        const dis = Math.min((m.pDisKw * 1000 * H) / 1000, net, canGive);
        e -= dis / m.etaD;
        grid = net - dis;
      } else {
        const chg = take(-net);
        e += chg * m.etaC;
        grid = net + chg;
      }
    } else if (act.kind === 'CHARGE') {
      const chg = take((act.w * H) / 1000);
      e += chg * m.etaC;
      grid = net + chg;
    } else if (act.kind === 'DISCHARGE') {
      const dis = Math.min(
        (act.w * H) / 1000,
        (m.pDisKw * 1000 * H) / 1000,
        canGive
      );
      e -= dis / m.etaD;
      grid = net - dis;
    }
    cost += grid > 0 ? grid * q.price : grid * q.exportPrice;
  }
  return { cost, eEnd: e };
}

/** The day without a home battery: the DC solar through an inverter (96 %). */
export function costWithoutBattery(qs: readonly QuarterData[]): number {
  let cost = 0;
  for (const q of qs) {
    const grid =
      ((Math.max(0, q.houseW) -
        Math.max(0, q.roofW) -
        Math.max(0, q.dcW) * 0.96) *
        H) /
      1000;
    cost += grid > 0 ? grid * q.price : grid * q.exportPrice;
  }
  return cost;
}

/**
 * What a quarter cost by the meter. 0.6.9: taken and returned each at its own
 * price when both are known: from 2027 the meter counts them apart, and
 * setting them off within the quarter made it too cheap. As long as both
 * prices are the same (net metering) it makes no difference.
 */
export function meterCost(q: QuarterData): number {
  if (q.takenKwh !== undefined && q.backKwh !== undefined) {
    return q.takenKwh * q.price - q.backKwh * q.exportPrice;
  }
  return q.gridKwh > 0 ? q.gridKwh * q.price : q.gridKwh * q.exportPrice;
}

/** What the day really cost by the meter. */
export function measuredCost(qs: readonly QuarterData[]): number {
  return qs.reduce((s, q) => s + meterCost(q), 0);
}

/**
 * 0.4.27: the parts of `diffEur` (the day by the meter, net, minus
 * the day without a battery). Per quarter d = what the meter took more than
 * it would have without a battery: the battery's own use, and a = the rest,
 * charged (+) or given (−):
 *  - stand-by = own use × the price of the quarter;
 *  - shift = a × (mean price − price): charged cheap, given dear; 0.6.9: and
 *    `aheadEur`, what the charge at the end is worth more tomorrow;
 *  - sun = what was no longer fed in × (price − feed-in price): 0 as long as
 *    both are the same (net metering);
 *  - loss = the rest (= Σa at the mean price − the value of what the
 *    battery holds more at the end), so the parts always add up.
 */
export function splitDiff(
  qs: readonly QuarterData[],
  ownW: number,
  diffEur: number,
  aheadEur = 0,
  /**
   * 0.7.0: what the battery holds more at the end, as kWh it can still give
   * (as `chargeWorth` counts them), and the price they count at.
   */
  kept: { kwh: number; price: number } | null = null
): DiffSplit {
  const meanP = qs.length ? qs.reduce((s, q) => s + q.price, 0) / qs.length : 0;
  const own = (ownW * H) / 1000;
  let standby = 0;
  let shift = aheadEur;
  let sun = 0;
  const e = { in: 0, inEur: 0, out: 0, outEur: 0, sun: 0 };
  for (const q of qs) {
    const g0 =
      ((Math.max(0, q.houseW) -
        Math.max(0, q.roofW) -
        Math.max(0, q.dcW) * 0.96) *
        H) /
      1000;
    const moved = q.gridKwh - g0 - own;
    standby += own * q.price;
    shift += moved * (meanP - q.price);
    if (moved > 0) {
      e.in += moved;
      e.inEur += moved * (meanP - q.price);
    } else {
      e.out -= moved;
      e.outEur += moved * (meanP - q.price);
    }
    const stored = Math.max(0, -g0) - (q.backKwh ?? Math.max(0, -q.gridKwh));
    sun += (q.price - q.exportPrice) * stored;
    if (q.price !== q.exportPrice) e.sun += stored;
  }
  // + 0: never "−0".
  const [st, sh, su] = [r2(standby) + 0, r2(shift) + 0, r2(sun) + 0];
  return {
    standby: st,
    loss: r2(diffEur - st + sh + su) + 0,
    shift: sh,
    sun: su,
    ...(kept === null
      ? {}
      : {
          kwh: {
            standbyKwh: r4(own * qs.length),
            standbyEur: r4(standby),
            lossKwh: r4(e.in - e.out - kept.kwh),
            lossEur: r4((e.in - e.out) * meanP - kept.kwh * kept.price),
            inKwh: r4(e.in),
            inEur: r4(e.inEur),
            outKwh: r4(e.out),
            outEur: r4(e.outEur),
            aheadEur: r4(aheadEur),
            sunKwh: r4(e.sun),
            sunEur: r4(sun),
          },
        }),
  };
}

/** 0.4.7: quarters without a socket reading a day may have. */
export const STORE_MAX_MISSING = 8;

/**
 * 0.4.4: the cost of the stored power over a day, from the measured
 * battery side (`batW`), DC solar and state of charge per quarter (see
 * StoreCost). `carry` = the previous day's end; without it the energy in
 * the cells at the start is valued at the day's mean price ÷ the charge
 * efficiency.
 */
export function storeCost(
  qs: readonly QuarterData[],
  m: BatteryModel,
  socStartPct: number,
  meanP: number,
  carry: { endKwh: number; endCostEur: number } | null = null,
  /** 0.6.9: quarters of the day that are not in `qs`. */
  absent = 0
): StoreCost | null {
  // 0.4.7: a few quarters without a socket reading (a restart of the
  // app, a lost Zigbee message) no longer cost the whole day; in those the
  // energy follows the state of charge alone. More than two hours: none.
  const missing = absent + qs.filter(q => q.batW === undefined).length;
  if (qs.length === 0 || missing > STORE_MAX_MISSING) return null;
  let e = (socStartPct / 100) * m.capKwh;
  let c =
    carry !== null && carry.endKwh > 0
      ? (carry.endCostEur / carry.endKwh) * e
      : (e * meanP) / m.etaC;
  let outKwh = 0;
  let outCost = 0;
  let outValue = 0;
  for (const q of qs) {
    // 0.6.9: what went in while nothing was measured was paid for too (at
    // the price of those quarters); what left took its share of the cost
    // along, but no kWh given are known to set it against.
    if (q.gap !== undefined && q.gap.soc !== 0) {
      const kwh = (q.gap.soc / 100) * m.capKwh;
      const next = Math.max(0.01, e + kwh);
      if (kwh > 0) c += (kwh * (q.gap.price ?? meanP)) / m.etaC;
      else if (e > next) c *= next / e;
      e = next;
    }
    const w = q.batW ?? 0;
    const acIn = (Math.max(0, w) * H) / 1000;
    const acOut = (Math.max(0, -w) * H) / 1000;
    const dc = (Math.max(0, q.dcW) * H) / 1000;
    // In: all the socket took costs money; what is stored follows below.
    c += acIn * q.price;
    // The energy now in the cells: the measured state of charge, else the
    // model (stand-by stores nothing; DC solar comes in for free).
    const own = (m.ownW * H) / 1000;
    const modelE =
      e +
      Math.max(0, acIn - own) * m.etaC +
      dc * m.etaDC -
      (acOut > 0 ? (acOut + own) / m.etaD : 0);
    const e2 = Math.max(
      0.01,
      q.socEnd !== undefined && q.socEnd !== null
        ? (q.socEnd / 100) * m.capKwh
        : modelE
    );
    // Out: what left the cells takes its share of the cost along.
    if (e2 < e) {
      const share = (e - e2) / e;
      outCost += c * share;
      c -= c * share;
    }
    e = e2;
    outKwh += acOut;
    outValue += acOut * q.price;
  }
  return {
    outKwh: r2(outKwh),
    costPerKwh:
      outKwh > 0.05 ? Math.round((outCost / outKwh) * 1000) / 1000 : null,
    valuePerKwh:
      outKwh > 0.05 ? Math.round((outValue / outKwh) * 1000) / 1000 : null,
    endKwh: Math.round(e * 1000) / 1000,
    endCostEur: Math.round(c * 10000) / 10000,
  };
}

/** The mean price of a list of quarters (0 without any). */
const meanPriceOf = (qs: readonly QuarterData[]): number =>
  qs.length ? qs.reduce((s, q) => s + q.price, 0) / qs.length : 0;

/** How low every way may discharge (fraction): the reserve, else the limit. */
export const reserveOf = (m: BatteryModel): number =>
  Math.max(m.minSoc, m.reserveSoc ?? m.minSoc);

/**
 * What `kwh` in the cells is worth at a mean price, as the planner counts.
 * 0.6.9: only what is above the reserve: the reserve itself is not used the
 * next day, so a day in which nothing happened may not cost or earn because
 * tomorrow's power has another price. (With one price for the start and the
 * end it made no difference.)
 */
const chargeWorth = (m: BatteryModel, kwh: number, meanP: number): number =>
  (kwh - m.capKwh * reserveOf(m)) * m.etaD * meanP * 0.9;

/**
 * What the charge at the end of the day is worth (€), counted from the start
 * (0.4.27: also for `strategies.ts`). 0.6.9: the end at the mean price of
 * the next day, the start at that of the day (`DayWorth`).
 */
export function endWorth(
  qs: readonly QuarterData[],
  socStartPct: number,
  m: BatteryModel,
  p: DayWorth = {}
): (eEnd: number) => number {
  const dayP = p.dayP ?? meanPriceOf(qs);
  const nextP = p.nextP ?? dayP;
  const start = socStartPct / 100;
  const eStart = Math.min(m.maxSoc, Math.max(m.minSoc, start)) * m.capKwh;
  const atStart = chargeWorth(m, eStart, dayP);
  return eEnd => chargeWorth(m, eEnd, nextP) - atStart;
}

/**
 * 0.6.9: the same for the meter: from the charge really read at the start
 * (also below the lower limit), so the days of a period add up; and without
 * the charge that moved while nothing was measured.
 */
export function measuredWorth(
  qs: readonly QuarterData[],
  socStartPct: number,
  socEndPct: number,
  m: BatteryModel,
  p: DayWorth = {}
): number {
  const dayP = p.dayP ?? meanPriceOf(qs);
  const kwh = (pct: number): number => (pct / 100) * m.capKwh;
  return (
    chargeWorth(m, kwh(socEndPct), p.nextP ?? dayP) -
    chargeWorth(m, kwh(socStartPct + (p.gapSoc ?? 0)), dayP)
  );
}

/**
 * 0.6.9: the settings of the battery a day is worked out with, as one text:
 * only days with the same ones can be set side by side (`perfect.ts`).
 */
export const modelKey = (m: BatteryModel): string =>
  [
    ...[m.capKwh, m.minSoc, m.maxSoc, reserveOf(m)],
    ...[m.pChgKw, m.pDisKw, m.etaC, m.etaD, m.ownW, m.coldC, m.coldW],
  ].join('|');

export function evaluateDay(
  date: string,
  qs: readonly QuarterData[],
  socStartPct: number,
  socEndPct: number | null,
  m: BatteryModel,
  prices: string,
  carry: { endKwh: number; endCostEur: number } | null = null,
  /** 0.6.9: what the charge counts at, and what was not measured. */
  p: DayWorth = {}
): EvalDay {
  const meanP = meanPriceOf(qs);
  const dayP = p.dayP ?? meanP;
  const start = socStartPct / 100;
  const worth = endWorth(qs, socStartPct, m, p);
  const way = (
    pick: (q: QuarterData) => Action | null,
    floor = m.minSoc
  ): WayResult => {
    const r = simulate(qs, start, m, pick, floor);
    return {
      cost: r2(r.cost),
      net: r2(r.cost - worth(r.eEnd)),
      socEnd: r1((r.eEnd / m.capKwh) * 100),
    };
  };
  const reserve = reserveOf(m);
  let measured: WayResult | null = null;
  if (socEndPct !== null) {
    const c = measuredCost(qs);
    measured = {
      cost: r2(c),
      net: r2(c - measuredWorth(qs, socStartPct, socEndPct, m, p)),
      socEnd: r1(socEndPct),
    };
  }
  const none = r2(costWithoutBattery(qs));
  const ahead =
    socEndPct === null
      ? 0
      : chargeWorth(m, (socEndPct / 100) * m.capKwh, (p.nextP ?? dayP) - dayP);
  return {
    v: EVAL_VERSION,
    date,
    quarters: qs.length,
    planned: qs.filter(q => q.app !== null).length,
    prices,
    socStart: r1(socStartPct),
    measured,
    actual: way(q => q.actual),
    // 0.6.9: on equal terms: the plan keeps the reserve as the others do
    // (what it told the battery then went down to the lower limit here).
    app: way(q => q.app, reserve),
    // 0.4.4: it keeps the reserve as the others do.
    self: way(() => ({ kind: 'SELF' }), reserve),
    none: { cost: none },
    houseKwh: r2(
      qs.reduce((s, q) => s + (Math.max(0, q.houseW) * H) / 1000, 0)
    ),
    meanPrice: Math.round(meanP * 10000) / 10000,
    store: storeCost(qs, m, socStartPct, meanP, carry, p.missing ?? 0),
    reservePct: Math.round(reserve * 100),
    split:
      measured === null
        ? null
        : splitDiff(qs, m.ownW, measured.net - none, ahead, {
            // Between two charges the reserve falls out: only the difference.
            kwh:
              (((socEndPct ?? 0) - socStartPct - (p.gapSoc ?? 0)) / 100) *
              m.capKwh *
              m.etaD *
              0.9,
            price: dayP,
          }),
    dayP: r6(dayP),
    nextP: typeof p.nextP === 'number' ? r6(p.nextP) : null,
    key: modelKey(m),
  };
}

// --- from the app's records to actions ----------------------------------

/** The app's plan action (`a0` of a shadow run) as an action. */
export function actionOfPlan(a0: string): Action {
  if (a0 === 'HOLD') return { kind: 'HOLD' };
  // 0.4.1: discharge at a power (weekly schedule).
  const d = /^D(\d+)$/.exec(a0);
  if (d) return { kind: 'DISCHARGE', w: Number(d[1]) };
  const g = /^G(\d+)$/.exec(a0);
  if (g) return { kind: 'CHARGE', w: Number(g[1]) };
  return { kind: 'SELF' };
}

/**
 * 0.4.19 (owner, 13-12: "Sunpura AI stuurt nu"): what the battery
 * really did in a quarter, from the meters, whoever steered it. The socket
 * (AC side, + = charging), the house and the roof sun of the quarter:
 *  - charging more than the roof surplus (+ 100 W) = charging from the grid
 *    at that power; charging within the surplus = self-consumption (storing
 *    own sun, as self-consumption does);
 *  - giving more than the house needs while the meter sends it to the grid
 *    = discharging at that power; otherwise self-consumption;
 *  - standing still (± own use) while the house takes from the grid and the
 *    battery is not at its floor = hold; else self-consumption (nothing to
 *    do, or empty).
 * Null without a socket reading. The model then replays these actions, so
 * "the real steering (model)" can be set against the meter (C4) and against
 * the app's plan on equal terms.
 */
export function measuredAction(
  q: Pick<QuarterData, 'houseW' | 'roofW' | 'gridKwh' | 'batW' | 'socEnd'>,
  ownW: number,
  floorPct: number
): Action | null {
  const b = q.batW;
  if (b === undefined || !Number.isFinite(b)) return null;
  const surplus = Math.max(0, q.roofW - q.houseW);
  const deficit = Math.max(0, q.houseW - q.roofW);
  const r50 = (w: number): number => Math.max(50, Math.round(w / 50) * 50);
  if (b > ownW + 100) {
    const charge = b - ownW;
    return charge <= surplus + 100
      ? { kind: 'SELF' }
      : { kind: 'CHARGE', w: r50(charge) };
  }
  if (b < -50) {
    const exportW = Math.max(0, -q.gridKwh) * 4000;
    return -b > deficit + 150 && exportW > 150
      ? { kind: 'DISCHARGE', w: r50(-b) }
      : { kind: 'SELF' };
  }
  const atFloor =
    q.socEnd !== null && q.socEnd !== undefined && q.socEnd <= floorPct + 2;
  return deficit > 150 && !atFloor ? { kind: 'HOLD' } : { kind: 'SELF' };
}

/** An action as a short code: SELF, HOLD, G1200 (charge), D800. */
export function actionCode(a: Action): string {
  if (a.kind === 'CHARGE') return `G${a.w}`;
  if (a.kind === 'DISCHARGE') return `D${a.w}`;
  return a.kind;
}

/** The code back to an action (SELF for anything unknown). */
export function actionOfCode(code: string): Action {
  return actionOfPlan(code);
}

/**
 * First shadow run per quarter (epoch s → its action); safe runs = SELF.
 * 0.4.27: charging held back by the group of the battery is
 * replayed with the power the plan really had (`w0`), not the full one.
 */
export function planActions(runs: readonly ContextRow[]): Map<number, Action> {
  const out = new Map<number, Action>();
  for (const r of runs) {
    const q = r.ts - (r.ts % 900);
    if (out.has(q) || r.value === null) continue;
    try {
      const rec = JSON.parse(r.value) as {
        a0?: unknown;
        safe?: unknown;
        w0?: unknown;
      };
      const act: Action = rec.safe
        ? { kind: 'SELF' }
        : actionOfPlan(String(rec.a0 ?? 'SELF'));
      out.set(
        q,
        act.kind === 'CHARGE' && typeof rec.w0 === 'number' && rec.w0 >= 0
          ? { kind: 'CHARGE', w: rec.w0 }
          : act
      );
    } catch {
      // a broken row is skipped
    }
  }
  return out;
}
