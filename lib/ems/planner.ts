import { keptOffsetS } from '../db/time';
import { kindOfDay } from './holidays';
import type { BlockAction } from './schedule';

/**
 * Quarter-hour planner (0.2.9): a port of the EMS script ems-plan-b
 * v1.6 (variant B, the owner's earlier Homey script), which stays the source of truth.
 * Same model, same dynamic programme, same tie-breaking and the same order
 * of floating-point operations, so that the equality test against the
 * script's own output (test/fixtures/ems-plan-b) holds to the last digit.
 *
 * Not ported: the vendor's charge table per cell temperature and state of
 * charge (confidential). In its place a charge ceiling can be passed
 * in (chargeCeilingW); without one the planner computes as the script does
 * when the battery temperature is unknown. The ceiling near full (98 % and
 * 99 %) was measured with the earlier scripts (02-12-2026) and is part of the config.
 * 0.5.5: Sunpura allowed its table in code (18-12-2026); it comes in
 * per quarter as `coldCellW` / `coldCellOutW` (`cell-map.ts`, `cold-plan.ts`).
 *
 * Pure: no Homey, no clock, no I/O. The shadow service gathers the input.
 */

export type PlanAction =
  | 'SELF'
  | 'HOLD'
  | 'G600'
  | 'G1200'
  | 'G1800'
  | 'G2400'
  // 0.4.1: a charge or discharge power fixed by the weekly schedule.
  | `G${number}`
  | `D${number}`;

export interface PlannerBattery {
  capKwh: number;
  minSoc: number; // fraction
  maxSoc: number; // fraction
  pChgKw: number; // AC
  pDisKw: number; // AC
  etaC: number;
  etaD: number;
  etaDC: number;
  ownW: number;
}

export interface PlannerConfig {
  battery: PlannerBattery;
  timeZone: string;
  salderingEnd: string; // local date; quarters from here value export at exportEur
  exportEur: number;
  solarFactor: number;
  solarFrom: string; // local date from which solarFactor applies (per run)
  fc: number; // € per kWh charged from the grid (margin against needless cycling)
  step: number; // kWh grid of the optimisation
  sw: number; // € per mode switch
  blend: readonly number[]; // weight of the current house load in quarter 0..3
  reserveKwh: number; // soft reserve above minSoc at reserveHm (0 = off)
  reserveHm: string;
  reserveEur: number;
  minSlots: number;
  socMaxAgeMs: number;
  noodSoc: number; // backup reserve (fraction)
  noodDipEur: number;
  noodWaitEur: number;
  noodEndEur: number;
  holdTakesAc: boolean;
  exportPen: number;
  chgAc: boolean;
  /** Ceiling near full: from this SoC fraction at most this many W (AC side). null = off. */
  chgTop: ReadonlyArray<readonly [number, number]> | null;
  /**
   * 0.5.6: the worth of the charge left at the end of the plan, as a share
   * of the mean price (the script's 0.9 when absent).
   */
  endFactor?: number;
}

/** The script's constants (ems-plan-b v1.6 header). */
export const PLAN_B_CONFIG: PlannerConfig = {
  battery: {
    capKwh: 7.2,
    minSoc: 0.1,
    maxSoc: 1.0,
    pChgKw: 2.4,
    pDisKw: 1.1,
    etaC: 0.91,
    etaD: 0.91,
    etaDC: 0.95,
    ownW: 37,
  },
  timeZone: 'Europe/Amsterdam',
  salderingEnd: '2027-01-01',
  exportEur: 0.05,
  solarFactor: 0.9,
  solarFrom: '2026-11-15',
  fc: 0.02,
  step: 0.02,
  sw: 0.01,
  blend: [0.5, 0.375, 0.25, 0.125],
  reserveKwh: 0,
  reserveHm: '17:30',
  reserveEur: 0.5,
  minSlots: 8,
  socMaxAgeMs: 10 * 60 * 1000,
  noodSoc: 0.3,
  noodDipEur: 1.0,
  noodWaitEur: 0.002,
  noodEndEur: 0.4,
  holdTakesAc: false,
  exportPen: 0.1,
  chgAc: true,
  chgTop: [
    [0.98, 1200],
    [0.99, 50],
  ],
};

export interface ConsumptionProfile {
  werkdag: ReadonlyArray<number | null>; // 96 quarters, W
  weekend: ReadonlyArray<number | null>;
}

export interface PlannerInput {
  nowMs: number;
  prices: readonly number[]; // €/kWh per quarter from the current quarter
  /**
   * 0.4.21: what a kWh fed back is worth per quarter after the end of
   * net metering (Homey Energie's feed-in formula); without it exportEur.
   */
  exportPrices?: readonly number[];
  roofW: readonly number[]; // forecast AC solar (raw, before solarFactor)
  dcW: readonly number[]; // forecast DC solar into the battery (raw)
  profile: ConsumptionProfile;
  socPct: number | null;
  socAgeMs: number | null;
  houseNowW: number | null;
  /** The battery's own discharge limit (%), or null when unknown. */
  devMinSocPct: number | null;
  /**
   * Charge ceiling (W, AC side) for a SoC band starting at socFraction, or
   * undefined for none (as the script without a cell temperature).
   */
  chargeCeilingW?: (socFraction: number) => number;
  /**
   * 0.4.27: the action the battery is doing now, so that leaving it
   * in the first quarter costs the switch threshold too. Without it the plan
   * starts from SELF, as the script's: then self-consumption is free in the
   * first quarter and holding or charging on costs the threshold, every run
   * again. An action the planner does not know counts as SELF.
   */
  startAction?: PlanAction;
  /**
   * 0.4.1 (weekly schedule): per quarter what the schedule fixes, or null
   * where the plan is free. Without it the plan equals the script's.
   */
  constraints?: ReadonlyArray<BlockAction | null>;
  /**
   * 0.4.24: per quarter the extra load (W) of a run in progress of a
   * device that can wait (washing machine, dishwasher; `run-load.ts`),
   * added to the learned profile. The current house load blended into the
   * first quarters already holds the run as it is now, so the extra goes
   * with the profile's share only. Without it the plan equals the script's.
   */
  extraLoadW?: readonly number[];
  /**
   * 0.5.6: per quarter a correction on the learned profile (W, with
   * a sign), for what the outside temperature does to the use of the house
   * (`profile-temp.ts`). The profile's share never goes below 0. Without
   * it, or with zeros, the plan equals the script's.
   */
  loadAdjW?: readonly number[];
  /**
   * 0.4.25: per quarter the most the battery may charge (W,
   * AC side) because a run on its group in the fuse box leaves only that
   * much room (`group-plan.ts`); none = no limit. Without it the plan
   * equals the script's.
   */
  chargeCapW?: readonly number[];
  /**
   * 0.4.27: per quarter the most the battery takes in the cold (W, AC
   * side; `cold-plan.ts`); none = no limit. The lowest of both counts, but
   * only what the group takes off is marked in the plan (`PlanRow.w`).
   */
  coldCapW?: readonly number[];
  /**
   * Peak shaving (`peak-shave.ts`): the most to charge with beside a house
   * that takes this much from the grid (W). Not in a quarter with a charge
   * power the user fixed. Without it the plan equals the script's.
   */
  shaveRoomW?: (houseW: number) => number;
  /**
   * 0.4.27: also let the plan discharge at this power (W, AC
   * side) into the grid, when a kWh sold earns at least `minEur` more than
   * the best other use of it (losses included). For the comparison of
   * strategies (`strategies.ts`) in every free quarter. Without it the plan
   * equals the script's.
   *
   * 0.5.0: the plan that steers gets it too, but only when the
   * user chose the strategy "trade" (`trade.ts`): `marked` = sell only in the
   * quarters whose strategy is `trade`, never in a free one; `keepReserve` =
   * a sale stops at the backup reserve (else at the lower limit);
   * `stopPct` = with `keepReserve`, a sale stops at this charge (%) when
   * that is higher: where the execution stops it (`exec.ts`
   * `tradeStopPct`), so the plan never shows a sale that is not done.
   */
  trade?: {
    w: number;
    minEur: number;
    marked?: boolean;
    keepReserve?: boolean;
    stopPct?: number;
  };
  /**
   * 0.4.29: dates (YYYY-MM-DD) on which the house is used as on a
   * weekend day: the public holidays (`holidays.ts`). Without it the plan
   * equals the script's, which knows no holidays.
   */
  weekendDates?: ReadonlySet<string>;
  /**
   * 0.5.5: per quarter, per 10 % of charge, the most the cells take
   * (W at the cells, Sunpura's table for the expected cell temperature;
   * `cold-plan.ts`); null = no limit. Counted at the charge the plan has
   * in each state, also within a quarter. Without it the plan equals the
   * script's.
   */
  coldCellW?: ReadonlyArray<ReadonlyArray<number> | null>;
  /** 0.5.5: the same for discharging (W at the cells). */
  coldCellOutW?: ReadonlyArray<ReadonlyArray<number> | null>;
  /**
   * 0.5.6: per quarter the house load to expect instead of the learned
   * profile (W): nobody home (`away.ts`); null = the profile. A run in
   * progress (extraLoadW) and the load of now still count as before. Without
   * it the plan equals the script's.
   */
  profileOverrideW?: ReadonlyArray<number | null>;
}

export interface PlanRow {
  t: number;
  a: PlanAction;
  x: number;
  soc: number; // % with 2 decimals, at the end of the quarter
  p: number; // price, 4 decimals
  rw: number; // roof solar used (after the factor), W
  dw: number; // DC solar used, W
  /**
   * 0.4.27: only in a charging quarter that the group of the
   * battery holds back (`chargeCapW` costs 50 W or more; not a battery that
   * is almost full or cold): what the plan really charges with (W, AC side).
   */
  w?: number;
  /**
   * Only in a charging quarter that the user's own limit holds back
   * (`shaveRoomW`): what it would charge with without that, and what it
   * does charge with (W, AC side).
   */
  pk?: number;
  pw?: number;
  /**
   * 0.5.0: a sale to the grid (strategy "trade"), not a discharge
   * the weekly schedule fixes; both are `D<watt>`.
   */
  tr?: 1;
  /**
   * 0.6.9: for showing only (`plan-show.ts`, never set here): a charging
   * quarter in which the battery is full, so nothing goes in.
   */
  f?: 1;
  /** 0.6.9: on a guessed price (`price-guess-run.ts` sets it afterwards). */
  g?: 1;
}

export interface PlanBlock {
  a: PlanAction;
  date: string;
  startHm: string;
  endHm: string;
  n: number;
  avgPrice: number;
  socEnd: number; // % 1 decimal
  /**
   * 0.4.27: the quarters of a charging block the group of the
   * battery holds back: how many, and the lowest cap (W).
   */
  cap?: { w: number; n: number };
  /** The same for the user's own limit (Peak shaving). */
  lim?: { w: number; n: number };
  /** 0.6.9: for showing only (`plan-show.ts`): full, nothing goes in. */
  full?: true;
  /** 0.6.9: so many of its quarters are on a guessed price. */
  g?: number;
}

export interface PlanTotals {
  importKwh: number;
  exportKwh: number;
  gridChargeKwh: number;
  costEur: number;
  socEndPct: number;
  /** Energy in the battery at the end of the horizon (0.3.0). */
  endKwh: number;
  /**
   * What that end charge is worth (0.3.0): as the script's `endVal` (ems-plan-b
   * v1.6 line 510), the charge above the backup reserve (or above the lower
   * limit) × discharge efficiency × mean price of the horizon × 0.9.
   */
  endValueEur: number;
  /** costEur − endValueEur: the script's "NETTO (kosten − eindwaarde)". */
  netEur: number;
}

export interface PlanResult {
  safe: boolean;
  reason: string | null;
  start: number;
  n: number;
  rows: PlanRow[];
  blocks: PlanBlock[];
  plan: PlanTotals | null;
  /** Only self-consumption, as the script compares (into the reserve). */
  ref: PlanTotals | null;
  /**
   * 0.4.4: only self-consumption on equal terms with the plan: it
   * stops at the backup reserve too (= `ref` without a reserve).
   */
  refRes?: PlanTotals | null;
  inp: {
    soc: number | null;
    socAgeS: number | null;
    houseNow: number | null;
    sf?: number;
    rs?: number;
    fd?: number;
    xp?: number;
    ca?: number;
    tp?: number;
    ceiling?: number;
    /** 0.4.27: the action the plan started from, when not SELF. */
    st?: PlanAction;
  };
}

/**
 * 0.6.9: a plan that is empty only because there are hardly any prices left.
 * Nothing is wrong then: the battery regulates itself until there are prices
 * again, and Live stays on.
 */
export const pricesRanOut = (p: Pick<PlanResult, 'safe' | 'reason'>): boolean =>
  p.safe && /^horizon \d+ < \d+$/.test(p.reason ?? '');

const Q = 15 * 60 * 1000;
const H = 0.25;

interface Action {
  n: PlanAction;
  x: number;
  dis: boolean;
  /** 0.4.1: discharge this many W (AC), whatever the house needs. */
  out?: number;
  /** 0.4.27: a sale the plan may choose; the least it must earn (€/kWh). */
  minEur?: number;
  /**
   * 0.5.0: a sale stops at this charge (kWh): the backup reserve,
   * or where the execution stops it.
   */
  floor?: number;
}

const ACTIONS: readonly Action[] = [
  { n: 'SELF', x: 0, dis: true },
  { n: 'HOLD', x: 0, dis: false },
  { n: 'G600', x: 600, dis: false },
  { n: 'G1200', x: 1200, dis: false },
  { n: 'G1800', x: 1800, dis: false },
  { n: 'G2400', x: 2400, dis: false },
];

export interface LocalTime {
  date: string;
  hm: string;
  slot: number;
  wd: string;
}

/** The short weekday names of en-GB, Sunday first (as Date.getUTCDay). */
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;
const two = (n: number): string => (n < 10 ? `0${n}` : String(n));

const formatters = new Map<string, Intl.DateTimeFormat>();

/** Local date, time, quarter of the day and weekday, as the script's local(). */
export function localTime(t: number, timeZone: string): LocalTime {
  let fmt = formatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    });
    formatters.set(timeZone, fmt);
  }
  // 0.5.6: from the kept difference with UTC (`db/time.ts`) instead
  // of asking Intl for every quarter; the same answer, a tenth of the
  // short-lived memory. Around a clock change Intl is asked, as before.
  const offsetS = Number.isFinite(t)
    ? keptOffsetS(Math.floor(t / 1000), timeZone)
    : null;
  if (offsetS !== null) {
    const d = new Date(Math.trunc(t) + offsetS * 1000);
    const hour = d.getUTCHours();
    const minute = d.getUTCMinutes();
    return {
      date: `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`,
      hm: `${two(hour)}:${two(minute)}`,
      slot: hour * 4 + Math.floor(minute / 15),
      wd: WEEKDAYS[d.getUTCDay()]!,
    };
  }
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(t))) p[x.type] = x.value;
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    hm: `${p.hour}:${p.minute}`,
    slot: Number(p.hour) * 4 + Math.floor(Number(p.minute) / 15),
    wd: p.weekday ?? '',
  };
}

const mean = (a: readonly number[]): number =>
  a.reduce((s, x) => s + x, 0) / (a.length || 1);

interface Slot {
  t: number;
  L: LocalTime;
  h: number;
  price: number;
  loadW: number;
  roofW: number;
  dcW: number;
  roofRaw: number;
  dcRaw: number;
  expP: number;
  net: number;
  dc: number;
  /**
   * 0.4.25: charge cap of the quarter (W), Infinity = none;
   * 0.4.27: the lowest of the group's and the cold's (`coldW`).
   */
  capW: number;
  /** The same without the group's; and all without the user's own limit. */
  coldW: number;
  wideW: number;
  /** 0.5.5: the cells' limits per 10 % of charge (`coldCellW`). */
  cellIn: ReadonlyArray<number> | null;
  cellOut: ReadonlyArray<number> | null;
  /**
   * 0.4.27: the backup reserve counts in this quarter. Not with
   * "cheap charging, else zero on the meter": without holding the battery
   * cannot keep it, and the plan would charge at dear hours to stay above it.
   */
  keep: boolean;
}

/** 0.4.27: charging with less than this (kW) is holding the battery. */
const MIN_CHARGE_KW = 0.1;

interface StepResult {
  e2: number;
  imp: number;
  exp: number;
  cost: number;
  chg: number;
  dis: number;
  gridChg: number;
  pen: number;
  xa: number;
}

interface Band {
  lo: number;
  hi: number;
  w: number;
  cell: number;
  /** 0.5.5: its 10 % of charge (0 … 9), for `coldCellW`. */
  k: number;
}

export function planB(
  input: PlannerInput,
  config: PlannerConfig = PLAN_B_CONFIG
): PlanResult {
  const BAT = config.battery;
  const TZ = config.timeZone;
  const local = (t: number): LocalTime => localTime(t, TZ);
  const { prices, roofW, dcW, profile: prof } = input;
  const soc = input.socPct === null ? NaN : Number(input.socPct);
  const socAge = input.socAgeMs;
  const houseNow = input.houseNowW;
  const devMinRaw =
    input.devMinSocPct === null ? NaN : Number(input.devMinSocPct);
  const devMin =
    Number.isFinite(devMinRaw) && devMinRaw > 0 && devMinRaw < 100
      ? devMinRaw
      : null;

  const now = input.nowMs;
  const t0 = now - (now % Q);
  const frac0 = Math.max(0.05, (t0 + Q - now) / Q);
  const N = Math.min(prices.length, roofW.length, dcW.length);
  const sf =
    local(now).date >= config.solarFrom &&
    Number.isFinite(config.solarFactor) &&
    config.solarFactor > 0
      ? config.solarFactor
      : 1;
  const resPct = Math.round(Math.max(BAT.minSoc, config.noodSoc) * 100);
  const minPct = Math.round(BAT.minSoc * 100);
  const disPct = devMin !== null ? Math.max(minPct, devMin) : minPct;

  const unsafe: string[] = [];
  if (N < config.minSlots) unsafe.push(`horizon ${N} < ${config.minSlots}`);
  if (prices.slice(0, N).some(x => !Number.isFinite(x))) {
    unsafe.push('ongeldige prijs');
  }
  if (!Number.isFinite(soc)) unsafe.push('SoC onbekend');
  if (socAge !== null && socAge > config.socMaxAgeMs) {
    unsafe.push(`SoC ${Math.round(socAge / 60000)} min oud`);
  }
  const socAgeS = socAge === null ? null : Math.round(socAge / 1000);
  if (unsafe.length) {
    return {
      safe: true,
      reason: unsafe.join('; '),
      start: t0,
      n: 0,
      rows: [],
      blocks: [],
      plan: null,
      ref: null,
      inp: { soc: Number.isFinite(soc) ? soc : null, socAgeS, houseNow },
    };
  }

  const nonNull = (a: ReadonlyArray<number | null>): number[] =>
    a.filter((x): x is number => x !== null);
  const fallback = {
    werkdag: mean(nonNull(prof.werkdag)),
    weekend: mean(nonNull(prof.weekend)),
  };
  // 0.4.25: a negative or broken cap counts as none.
  const capAt = (caps: readonly number[] | undefined, i: number): number => {
    const c = caps?.[i];
    return c !== undefined && Number.isFinite(c) && c >= 0 ? c : Infinity;
  };
  const noHold = (c: BlockAction | null | undefined): boolean =>
    c?.kind === 'strategy' && c.strategy === 'self_charge';
  const slots: Slot[] = [];
  for (let i = 0; i < N; i++) {
    const t = t0 + i * Q;
    const L = local(t);
    const k = kindOfDay(L, input.weekendDates);
    const pv = prof[k][L.slot];
    let profW = pv !== null && pv !== undefined ? pv : fallback[k];
    // 0.5.6: nobody home in this quarter: the away load instead.
    const ov = input.profileOverrideW?.[i];
    if (typeof ov === 'number' && Number.isFinite(ov) && ov >= 0) profW = ov;
    const b =
      houseNow !== null && i < config.blend.length ? config.blend[i]! : 0;
    // 0.4.24: a run in progress adds its expected rest to the profile.
    const ex = input.extraLoadW?.[i];
    const extraW = ex !== undefined && Number.isFinite(ex) && ex > 0 ? ex : 0;
    // 0.5.6: the temperature's share, on the profile only.
    const adj = input.loadAdjW?.[i];
    const base =
      adj !== undefined && Number.isFinite(adj) && adj !== 0
        ? Math.max(0, profW + adj)
        : profW;
    const loadW = (1 - b) * (base + extraW) + b * (houseNow ?? 0);
    const h = i === 0 ? H * frac0 : H;
    const coldW = capAt(input.coldCapW, i);
    const groupW = capAt(input.chargeCapW, i);
    const c0 = input.constraints?.[i];
    const limW =
      input.shaveRoomW === undefined ||
      // 0.6.9: a power the app chose itself ("Laad vannacht") stays under it.
      (c0?.kind === 'charge' && c0.own !== true)
        ? Infinity
        : input.shaveRoomW(loadW + BAT.ownW - roofW[i]! * sf);
    const s: Slot = {
      t,
      L,
      h,
      price: prices[i]!,
      loadW,
      roofW: roofW[i]! * sf,
      dcW: dcW[i]! * sf,
      roofRaw: roofW[i]!,
      dcRaw: dcW[i]!,
      expP: 0,
      net: 0,
      dc: 0,
      capW: Math.min(groupW, coldW, limW),
      coldW: Math.min(coldW, limW),
      wideW: Math.min(groupW, coldW),
      cellIn: input.coldCellW?.[i] ?? null,
      cellOut: input.coldCellOutW?.[i] ?? null,
      keep: !noHold(input.constraints?.[i]),
    };
    s.expP =
      L.date < config.salderingEnd
        ? prices[i]!
        : (input.exportPrices?.[i] ?? config.exportEur);
    s.net = ((loadW + BAT.ownW - s.roofW) * h) / 1000;
    s.dc = (s.dcW * h) / 1000;
    slots.push(s);
  }

  const eMin = BAT.capKwh * BAT.minSoc;
  const eMax = BAT.capKwh * BAT.maxSoc;
  const STEP = config.step;
  const S = Math.round((eMax - eMin) / STEP);
  const eDis = (BAT.capKwh * disPct) / 100;
  const eRes = (BAT.capKwh * resPct) / 100;
  const nood = eRes > eMin;
  const eResOff = eRes - eMin;
  const short = (x: number): number => Math.max(0, eRes - x);
  // 0.4.1: the standard actions plus the powers the schedule fixes; per
  // quarter only what the schedule allows (all standard ones when free).
  const acts: Action[] = [...ACTIONS];
  const idxOf = (n: string): number => acts.findIndex(x => x.n === n);
  const cons = input.constraints ?? [];
  for (const c of cons) {
    if (c === null || c.kind === 'strategy') continue;
    const n: PlanAction = c.kind === 'charge' ? `G${c.w}` : `D${c.w}`;
    if (idxOf(n) < 0) {
      acts.push(
        c.kind === 'charge'
          ? { n, x: c.w, dis: false }
          : { n, x: 0, dis: false, out: c.w }
      );
    }
  }
  // 0.4.27: selling to the grid, only when asked for.
  let sale = -1;
  // 0.5.0: the plan that steers sells only where the user chose it.
  const freeSale = input.trade?.marked !== true;
  if (input.trade !== undefined && input.trade.w > 0) {
    const { w, minEur, stopPct } = input.trade;
    const stop =
      typeof stopPct === 'number' && Number.isFinite(stopPct)
        ? (BAT.capKwh * stopPct) / 100
        : 0;
    sale = acts.length;
    acts.push({
      n: `D${w}`,
      x: 0,
      dis: false,
      out: w,
      minEur,
      ...(input.trade.keepReserve === true
        ? { floor: Math.max(eRes, stop) }
        : {}),
    });
  }
  const A = acts.length;
  const STD = ACTIONS.length;
  const allowedAt = (i: number): ((a: number) => boolean) => {
    const c = cons[i] ?? null;
    if (c === null) return a => a < STD || (a === sale && freeSale);
    if (c.kind === 'charge') {
      const k = idxOf(`G${c.w}`);
      return a => a === k;
    }
    if (c.kind === 'discharge') {
      const k = idxOf(`D${c.w}`);
      return a => a === k;
    }
    switch (c.strategy) {
      case 'self':
        return a => a === 0;
      case 'self_charge': // 0.4.27: everything but hold
        return a => a !== 1 && a < STD;
      case 'hold':
        return a => a === 1;
      case 'no_grid_charge':
        return a => a === 0 || a === 1;
      case 'no_discharge':
        return a => a >= 1 && a < STD;
      case 'trade': // 0.5.0: as `ems`, and selling when asked for
        return a => a < STD || a === sale;
      default:
        return a => a < STD;
    }
  };
  const disFloor = disPct === minPct ? eMin : eDis;
  // 0.5.0: a sale that keeps the backup reserve stops there.
  const outFloor = (act: Action, floor: number): number =>
    act.floor === undefined ? floor : Math.max(floor, act.floor);
  const FC = config.fc;
  const EXPORT_PEN = config.exportPen;
  // What feeding in weighs on top of its price. 0.4.27: a sale out of the
  // battery counts as wanted (its own margin), the surplus of the sun not.
  const exportWeight = (
    act: Action,
    net0: number,
    exp: number,
    xa: number
  ): number => {
    if (act.minEur === undefined) return (exp + xa) * EXPORT_PEN;
    const sun = Math.max(0, -net0);
    return sun * EXPORT_PEN + Math.max(0, exp - sun) * act.minEur;
  };

  // 0.5.7 (memory): the plan tries every action at every charge of every
  // quarter (tens of thousands of steps per plan); with `out` the answer is
  // written into that one object instead of a new one per step. Measured on
  // a pc: a plan of two days left 55 to 85 MB of short-lived objects behind,
  // which made the memory peak of the strategies (four plans per past day).
  // The numbers are the same either way.
  const give = (
    out: StepResult | undefined,
    e2: number,
    imp: number,
    exp: number,
    cost: number,
    chg: number,
    dis: number,
    gridChg: number,
    pen: number,
    xa: number
  ): StepResult => {
    if (out === undefined) {
      return { e2, imp, exp, cost, chg, dis, gridChg, pen, xa };
    }
    out.e2 = e2;
    out.imp = imp;
    out.exp = exp;
    out.cost = cost;
    out.chg = chg;
    out.dis = dis;
    out.gridChg = gridChg;
    out.pen = pen;
    out.xa = xa;
    return out;
  };

  // 0.4.4: `floor` = how low the battery may discharge; the plan
  // uses disFloor, the comparison "without steering" the backup reserve.
  function stepModel14(
    e: number,
    s: Slot,
    act: Action,
    floor = disFloor,
    out?: StepResult
  ): StepResult {
    let e1 = e + s.dc * BAT.etaDC;
    let spillAC = 0;
    if (e1 > eMax) {
      spillAC = ((e1 - eMax) / BAT.etaDC) * 0.95;
      e1 = eMax;
    }
    const net0 = s.net - spillAC;
    const room = Math.max(0, (eMax - e1) / BAT.etaC);
    // 0.4.25: the group's room in this quarter (kWh), Infinity = none.
    const capK = (s.capW * s.h) / 1000;
    let chg = 0;
    let dis = 0;
    if (act.x > 0) {
      chg = config.chgAc
        ? Math.min((act.x * s.h) / 1000, BAT.pChgKw * s.h, room, capK)
        : Math.min(
            BAT.pChgKw * s.h,
            room,
            Math.max(0, (act.x * s.h) / 1000 - net0),
            capK
          );
    } else if (net0 < 0 && (act.dis || (config.holdTakesAc && !act.out))) {
      chg = Math.min(BAT.pChgKw * s.h, room, -net0, capK);
    } else if (act.dis) {
      dis = Math.min(
        BAT.pDisKw * s.h,
        net0,
        Math.max(0, (e1 - floor) * BAT.etaD)
      );
    } else if (act.out) {
      dis = Math.min(
        (act.out * s.h) / 1000,
        BAT.pDisKw * s.h,
        Math.max(0, (e1 - outFloor(act, floor)) * BAT.etaD)
      );
    }
    const net = net0 + chg - dis;
    const gridChg = Math.max(0, chg - Math.max(0, -net0));
    const e2 = Math.min(
      eMax,
      Math.max(eMin, e1 + chg * BAT.etaC - dis / BAT.etaD)
    );
    const imp = Math.max(0, net);
    const exp = Math.max(0, -net);
    const cost = imp * s.price - exp * s.expP + gridChg * FC;
    const xa = Math.min(
      exp,
      Math.max(0, Math.min(room - chg, BAT.pChgKw * s.h - chg, capK - chg))
    );
    const pen =
      (nood && s.keep
        ? config.noodDipEur * Math.max(0, short(e2) - short(e1)) +
          config.noodWaitEur * short(e2)
        : 0) + exportWeight(act, net0, exp, xa);
    return give(out, e2, imp, exp, cost, chg, dis, gridChg, pen, xa);
  }

  // Charge ceiling per SoC band (W on the AC side; Infinity = none).
  const ceiling = input.chargeCeilingW;
  const useTbl = typeof ceiling === 'function';
  const top = config.chgTop;
  // 0.5.5: the cells' limits per 10 % of charge need the bands too.
  const byCell = input.coldCellW !== undefined;
  const LIM =
    useTbl || top !== null || byCell || input.coldCellOutW !== undefined;
  const BANDS: Band[] = [];
  if (LIM) {
    const cuts = new Set<number>([eMax]);
    if (useTbl || byCell) {
      for (let k = 1; k < 10; k++) {
        cuts.add(Math.round(((BAT.capKwh * k) / 10) * 1e9) / 1e9);
      }
    }
    if (top !== null) {
      for (const [f] of top) cuts.add(Math.round(BAT.capKwh * f * 1e9) / 1e9);
    }
    const edges = [...cuts].filter(x => x <= eMax).sort((a, b) => a - b);
    let lo = 0;
    for (const hi of edges) {
      if (hi <= lo) continue;
      let w = useTbl ? ceiling(lo / BAT.capKwh) : Infinity;
      if (top !== null) {
        for (const [f, tw] of top) {
          if (lo >= BAT.capKwh * f - 1e-9) w = Math.min(w, tw);
        }
      }
      BANDS.push({ lo, hi, w, cell: w * BAT.etaC, k: tenthOf(lo) });
      lo = hi;
    }
  }

  // 0.5.5: the 10 % of charge an energy is in (0 … 9).
  function tenthOf(e: number): number {
    return Math.max(0, Math.min(9, Math.floor((e / BAT.capKwh) * 10 + 1e-9)));
  }
  // The band's limit at the cells, the lowest of its own and Sunpura's.
  function cellCap(B: Band, cells: ReadonlyArray<number> | null): number {
    const c = cells?.[B.k];
    return c === undefined ? B.cell : Math.min(B.cell, c);
  }
  // What the cells may give in a quarter (kWh, AC side), Infinity = no
  // limit: the lowest at the charge it starts from and at the lowest it can
  // reach (the table never gives more at a lower charge).
  function outCap(s: Slot, e: number): number {
    const c = s.cellOut;
    if (c === null) return Infinity;
    const low = Math.max(eMin, e - (BAT.pDisKw * s.h) / BAT.etaD);
    const w = Math.min(c[tenthOf(e)] ?? Infinity, c[tenthOf(low)] ?? Infinity);
    return (Math.max(0, w) * BAT.etaD * s.h) / 1000;
  }

  // 0.5.7 (memory): the answer of `fill`, read right after each call:
  // [0] = from the socket, [1] = from the DC sun (kWh). One kept pair
  // instead of a new object per call.
  const FILL = new Float64Array(2);
  function fill(
    e: number,
    h: number,
    acW: number,
    dcCellW: number,
    cells: ReadonlyArray<number> | null = null
  ): void {
    let t = 0;
    let ac = 0;
    let dc = 0;
    let k = 0;
    while (k < BANDS.length && BANDS[k]!.hi <= e + 1e-12) k++;
    while (k < BANDS.length && t < h - 1e-12 && e < eMax - 1e-12) {
      const B = BANDS[k]!;
      const cell = cellCap(B, cells);
      const dP = Math.min(dcCellW, cell);
      const aP = Math.min(acW, Math.max(0, (cell - dP) / BAT.etaC));
      const cellP = dP + aP * BAT.etaC;
      if (!(cellP > 1e-9)) break;
      const dt = Math.min(h - t, ((B.hi - e) * 1000) / cellP);
      e += (cellP * dt) / 1000;
      ac += (aP * dt) / 1000;
      dc += (dP * dt) / 1000;
      t += dt;
      if (e >= B.hi - 1e-12) k++;
    }
    FILL[0] = ac;
    FILL[1] = dc;
  }

  function stepModel(
    e: number,
    s: Slot,
    act: Action,
    floor = disFloor,
    out?: StepResult
  ): StepResult {
    if (!LIM) return stepModel14(e, s, act, floor, out);
    const dcCellW = s.dc > 0 ? ((s.dc * BAT.etaDC) / s.h) * 1000 : 0;
    let dcIn = 0;
    if (dcCellW > 0) {
      fill(e, s.h, 0, dcCellW, s.cellIn);
      dcIn = FILL[1]!;
    }
    let spillAC = ((s.dc * BAT.etaDC - dcIn) / BAT.etaDC) * 0.95;
    let net0 = s.net - spillAC;
    let acW = 0;
    if (act.x > 0) {
      acW = config.chgAc
        ? Math.min(act.x, BAT.pChgKw * 1000, s.capW)
        : Math.min(
            BAT.pChgKw * 1000,
            (Math.max(0, (act.x * s.h) / 1000 - net0) / s.h) * 1000,
            s.capW
          );
    } else if (net0 < 0 && (act.dis || (config.holdTakesAc && !act.out))) {
      acW = Math.min(BAT.pChgKw * 1000, (-net0 / s.h) * 1000, s.capW);
    }
    let chg = 0;
    let dis = 0;
    if (acW > 0) {
      fill(e, s.h, acW, dcCellW, s.cellIn);
      chg = FILL[0]!;
      const fDc = FILL[1]!;
      if (Math.abs(fDc - dcIn) > 1e-12) {
        dcIn = fDc;
        spillAC = ((s.dc * BAT.etaDC - dcIn) / BAT.etaDC) * 0.95;
        net0 = s.net - spillAC;
      }
    } else if (act.dis) {
      dis = Math.min(
        BAT.pDisKw * s.h,
        Math.max(0, net0),
        Math.max(0, (e + dcIn - floor) * BAT.etaD),
        outCap(s, e + dcIn)
      );
    } else if (act.out) {
      // 0.4.1: a fixed discharge power from the schedule (may export).
      dis = Math.min(
        (act.out * s.h) / 1000,
        BAT.pDisKw * s.h,
        Math.max(0, (e + dcIn - outFloor(act, floor)) * BAT.etaD),
        outCap(s, e + dcIn)
      );
    }
    const e1 = e + dcIn;
    const net = net0 + chg - dis;
    const gridChg = Math.max(0, chg - Math.max(0, -net0));
    const e2 = Math.min(
      eMax,
      Math.max(eMin, e1 + chg * BAT.etaC - dis / BAT.etaD)
    );
    const imp = Math.max(0, net);
    const exp = Math.max(0, -net);
    const cost = imp * s.price - exp * s.expP + gridChg * FC;
    let xa = 0;
    if (exp > 0) {
      fill(e, s.h, Math.min(BAT.pChgKw * 1000, s.capW), dcCellW, s.cellIn);
      xa = Math.min(exp, Math.max(0, FILL[0]! - chg));
    }
    const pen =
      (nood && s.keep
        ? config.noodDipEur * Math.max(0, short(e2) - short(e1)) +
          config.noodWaitEur * short(e2)
        : 0) + exportWeight(act, net0, exp, xa);
    return give(out, e2, imp, exp, cost, chg, dis, gridChg, pen, xa);
  }

  // Dynamic programme (backwards) over (energy, previous action).
  const meanP = mean(prices.slice(0, N));
  const noodEnd = nood && slots[N - 1]!.keep;
  // 0.5.6: the script's 0.9, unless another worth is given.
  const END = config.endFactor ?? 0.9;
  let V = new Float64Array((S + 1) * A);
  // 0.5.6: two value tables that take turns, not a new one per
  // quarter (8/9 less memory per plan). Every cell of the one written to is
  // set in each pass, so nothing of two quarters ago is read.
  let spare = new Float64Array((S + 1) * A);
  for (let j = 0; j <= S; j++) {
    for (let a = 0; a < A; a++) {
      V[j * A + a] = !noodEnd
        ? -(j * STEP) * BAT.etaD * meanP * END
        : -Math.max(0, j * STEP - eResOff) * BAT.etaD * meanP * END +
          config.noodEndEur * Math.max(0, eResOff - j * STEP);
    }
  }
  const interp = (Varr: Float64Array, e: number, a: number): number => {
    const xx = Math.max(0, Math.min(S, (e - eMin) / STEP));
    const j = Math.floor(xx);
    const f = xx - j;
    return j >= S
      ? Varr[S * A + a]!
      : Varr[j * A + a]! * (1 - f) + Varr[(j + 1) * A + a]! * f;
  };
  const policy: Uint8Array[] = [];
  const base = new Float64Array(A);
  // 0.5.7 (memory): the one answer every step of the search writes into;
  // each is used before the next step is asked.
  const kept: StepResult = {
    e2: 0,
    imp: 0,
    exp: 0,
    cost: 0,
    chg: 0,
    dis: 0,
    gridChg: 0,
    pen: 0,
    xa: 0,
  };
  for (let i = N - 1; i >= 0; i--) {
    const allowed = allowedAt(i);
    const Vn = spare;
    const pol = new Uint8Array((S + 1) * A);
    for (let j = 0; j <= S; j++) {
      const e = eMin + j * STEP;
      let m1 = Infinity;
      let a1 = 0;
      for (let a = 0; a < A; a++) {
        if (!allowed(a)) {
          base[a] = Infinity; // 0.4.1: the schedule does not allow it
          continue;
        }
        const r = stepModel(e, slots[i]!, acts[a]!, disFloor, kept);
        // 0.4.27: with "cheap charging, else zero on the meter" charging a
        // full battery is holding it by another name: not allowed.
        if (
          !slots[i]!.keep &&
          acts[a]!.x > 0 &&
          r.chg < MIN_CHARGE_KW * slots[i]!.h
        ) {
          base[a] = Infinity;
          continue;
        }
        // 0.5.0: in the plan that steers a sale must sell: feeding
        // only the house at a fixed power, or nothing at the reserve, is
        // self-consumption or holding by another name: not allowed.
        if (
          a === sale &&
          !freeSale &&
          Math.min(r.dis, r.exp) < MIN_CHARGE_KW * slots[i]!.h
        ) {
          base[a] = Infinity;
          continue;
        }
        base[a] =
          nood || r.pen
            ? r.cost + r.pen + interp(V, r.e2, a)
            : r.cost + interp(V, r.e2, a);
        if (base[a]! < m1 - 1e-12) {
          m1 = base[a]!;
          a1 = a;
        }
      }
      for (let ap = 0; ap < A; ap++) {
        const stay = base[ap]!;
        if (stay <= m1 + config.sw) {
          Vn[j * A + ap] = stay;
          pol[j * A + ap] = ap;
        } else {
          Vn[j * A + ap] = m1 + config.sw;
          pol[j * A + ap] = a1;
        }
      }
    }
    if (config.reserveKwh > 0 && slots[i]!.L.hm === config.reserveHm) {
      for (let j = 0; j <= S; j++) {
        const sh = Math.max(0, config.reserveKwh - j * STEP);
        if (sh > 0) {
          for (let ap = 0; ap < A; ap++)
            Vn[j * A + ap]! += sh * config.reserveEur;
        }
      }
    }
    spare = V;
    V = Vn;
    policy[i] = pol;
  }

  interface SimRow {
    t: number;
    hm: string;
    date: string;
    a: PlanAction;
    price: number;
    soc: number;
    soc2: number;
    roofW: number;
    dcW: number;
    /** 0.4.27: held back by the group: the charge power and the cap (W). */
    w?: number;
    cap?: number;
    /** Held back by the user's own limit: the power without it (W). */
    pk?: number;
    pw?: number;
    /** 0.5.0: a sale to the grid. */
    tr?: 1;
  }
  function simulate(
    pick: (i: number, e: number, prev: number) => number,
    start = 0,
    floor = disFloor
  ): {
    rows: SimRow[];
    totals: PlanTotals;
  } {
    let e = Math.max(eMin, Math.min(eMax, (BAT.capKwh * soc) / 100));
    let prev = start;
    const rows: SimRow[] = [];
    let cost = 0;
    let imp = 0;
    let exp = 0;
    let gridChg = 0;
    for (let i = 0; i < N; i++) {
      const ai = pick(i, e, prev);
      const act = acts[ai]!;
      const s = slots[i]!;
      const r = stepModel(e, s, act, floor);
      // 0.4.27: held back by the group only when its cap costs charging
      // (50 W or more), not when the battery is almost full or cold.
      const held =
        s.capW < Math.min(act.x, s.coldW) &&
        stepModel(e, { ...s, capW: s.coldW }, act, floor).chg - r.chg >
          0.05 * s.h;
      // The same for the user's own limit.
      const wide =
        s.capW < Math.min(act.x, s.wideW)
          ? stepModel(e, { ...s, capW: s.wideW }, act, floor).chg
          : 0;
      prev = ai;
      // 0.5.0: in the plan that steers, a sale that sells (almost)
      // nothing to the grid (at the reserve, or a house that takes it all)
      // is holding: said so, and so steered. The plan above does not choose
      // one; this is for a charge between its steps.
      const sale = act.minEur !== undefined;
      const idle =
        sale && !freeSale && Math.min(r.dis, r.exp) < MIN_CHARGE_KW * s.h;
      rows.push({
        t: slots[i]!.t,
        hm: slots[i]!.L.hm,
        date: slots[i]!.L.date,
        a: idle ? 'HOLD' : act.n,
        price: slots[i]!.price,
        soc: Math.round((r.e2 / BAT.capKwh) * 1000) / 10,
        soc2: Math.round((r.e2 / BAT.capKwh) * 10000) / 100,
        roofW: slots[i]!.roofW,
        dcW: slots[i]!.dcW,
        ...(held
          ? { w: Math.round((r.chg / s.h) * 1000), cap: Math.round(s.capW) }
          : {}),
        ...(wide - r.chg > 0.05 * s.h
          ? {
              pk: Math.round((wide / s.h) * 1000),
              pw: Math.round((r.chg / s.h) * 1000),
            }
          : {}),
        ...(sale && !idle && !freeSale ? { tr: 1 as const } : {}),
      });
      cost += r.cost - r.gridChg * FC;
      imp += r.imp;
      exp += r.exp;
      gridChg += r.gridChg;
      e = r.e2;
    }
    // ems-plan-b v1.6 line 510, same order of operations.
    const endValueEur =
      (noodEnd ? Math.max(0, e - eRes) : e - eMin) * BAT.etaD * meanP * END;
    return {
      rows,
      totals: {
        importKwh: imp,
        exportKwh: exp,
        gridChargeKwh: gridChg,
        costEur: cost,
        socEndPct: Math.round((e / BAT.capKwh) * 100),
        endKwh: e,
        endValueEur,
        netEur: cost - endValueEur,
      },
    };
  }
  const follow = (i: number, e: number, prev: number): number =>
    policy[i]![
      Math.max(0, Math.min(S, Math.round((e - eMin) / STEP))) * A + prev
    ]!;
  // 0.4.27: from what the battery does now, else SELF (the script).
  const startIdx =
    input.startAction === undefined ? 0 : Math.max(0, idxOf(input.startAction));
  const plan = simulate(follow, startIdx);
  const ref = simulate(() => 0);
  // 0.4.4 (the owner: "eerlijke vergelijkingen"): `ref` is the script's
  // comparison and runs into the backup reserve, which the plan keeps; the
  // one shown is self-consumption that stops at the reserve too.
  const refRes =
    nood && eRes > disFloor ? simulate(() => 0, 0, eRes).totals : ref.totals;

  const blocks: PlanBlock[] = [];
  let cur: {
    a: PlanAction;
    date: string;
    start: SimRow;
    end: SimRow;
    n: number;
    p: number;
    caps: number[];
    lims: number[];
  } | null = null;
  const flush = (): void => {
    if (cur === null) return;
    blocks.push({
      a: cur.a,
      date: cur.date,
      startHm: cur.start.hm,
      endHm: local(cur.end.t + Q).hm,
      n: cur.n,
      avgPrice: cur.p / cur.n,
      socEnd: cur.end.soc,
      ...(cur.caps.length > 0
        ? { cap: { w: Math.min(...cur.caps), n: cur.caps.length } }
        : {}),
      ...(cur.lims.length > 0
        ? { lim: { w: Math.min(...cur.lims), n: cur.lims.length } }
        : {}),
    });
  };
  for (const r of plan.rows) {
    if (cur && cur.a === r.a && cur.date === r.date) {
      cur.end = r;
      cur.n++;
      cur.p += r.price;
    } else {
      flush();
      cur = {
        a: r.a,
        date: r.date,
        start: r,
        end: r,
        n: 1,
        p: r.price,
        caps: [],
        lims: [],
      };
    }
    if (r.cap !== undefined) cur.caps.push(r.cap);
    if (r.pw !== undefined) cur.lims.push(r.pw);
  }
  flush();

  const r4 = (x: number): number => Math.round(x * 10000) / 10000;
  // 0.4.1: a discharge row carries its power as a negative step.
  const xOf = (a: PlanAction): number => {
    const q = acts.find(x => x.n === a);
    return q ? (q.out ? -q.out : q.x) : 0;
  };
  const outRow = (r: SimRow): PlanRow => ({
    t: r.t,
    a: r.a,
    x: xOf(r.a),
    soc: config.chgAc ? r.soc2 : r.soc,
    p: r4(r.price),
    rw: Math.round(r.roofW),
    dw: Math.round(r.dcW),
    ...(r.w !== undefined ? { w: r.w } : {}),
    ...(r.pk !== undefined ? { pk: r.pk, pw: r.pw! } : {}),
    ...(r.tr ? { tr: r.tr } : {}),
  });
  return {
    safe: false,
    reason: null,
    start: t0,
    n: N,
    rows: plan.rows.map(outRow),
    blocks,
    plan: plan.totals,
    ref: ref.totals,
    refRes,
    inp: {
      soc,
      socAgeS,
      houseNow,
      ...(sf !== 1 ? { sf } : {}),
      ...(nood ? { rs: resPct } : {}),
      ...(devMin !== null && devMin !== minPct ? { fd: devMin } : {}),
      ...(EXPORT_PEN > 0 ? { xp: EXPORT_PEN } : {}),
      ...(config.chgAc ? { ca: 1 } : {}),
      ...(top !== null ? { tp: 1 } : {}),
      ...(useTbl ? { ceiling: 1 } : {}),
      ...(startIdx > 0 ? { st: acts[startIdx]!.n } : {}),
    },
  };
}
