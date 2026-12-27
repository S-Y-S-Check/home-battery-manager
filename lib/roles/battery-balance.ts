import { localDate } from '../db/time';
import type { Aggregate, Storage } from '../db/types';

/**
 * Per day, for a battery with an extra AC meter (0.2.7):
 * what went in and out on the AC side (the meter) against what the battery
 * reports itself, PV coming in on the DC side, and the stand-by draw.
 *
 * Measured on the owner's S2400 (03-12): with the battery idle the socket still
 * draws ± 36 W; charging it shows ± 46 W more than the battery, discharging
 * ± 25–30 W less. Without a meter none of that is visible.
 *
 * From quarter means (energy = mean power × ¼ h), so charging and
 * discharging within one quarter partly cancel (◐ small).
 *
 * 0.5.1 (owner, 17-12: "Rendement 984 %" on a day from 99 to 10 %):
 * the efficiency counts the change of charge (`correctedEfficiency`).
 */

export const IDLE_W = 5;
/** 0.6.9: more own sun (DC) than this: standing still is not its own use. */
export const IDLE_SUN_W = 10;
const QUARTER_H = 0.25;
/** 0.6.9: with fewer measured minutes a quarter says nothing about rest. */
const MIN_MINUTES = 8;

/**
 * Below this (kWh out plus what stayed in) a day says nothing about the
 * battery: a quiet day is mostly stand-by (± 0,9 kWh at 36 W), and one step
 * of the charge reading (1 % of 7,2 kWh = 0,07 kWh) weighs too much.
 */
export const MIN_THROUGH_KWH = 1;
/** Above this the charge readings or the capacity do not fit (not shown). */
export const MAX_EFFICIENCY = 1.05;

/**
 * Why there is no efficiency: `soc` = the charge not known at the start or
 * the end, `cap` = no capacity, `little` = too little went through the
 * battery, `odd` = it does not fit the charge (capacity on tab
 * Instellingen?).
 */
export type EfficiencyWhy = 'soc' | 'cap' | 'little' | 'odd';

export interface EfficiencyResult {
  efficiency: number | null;
  effWhy: EfficiencyWhy | null;
}

/**
 * 0.5.1: AC out ÷ (AC in + sun on the battery), with the change of
 * charge (Δ % × capacity) where it belongs: what the battery holds more at
 * the end counts as out (it comes back later), what it holds less counts
 * as in (it went in before). So never below 0 %, and above 100 % only when
 * the readings do not fit; then null with a reason, as without a charge at
 * both ends. `socDeltaPct` = end − start (percentage points) or null.
 *
 * Example 17-12 (7,2 kWh): 0,08 in, 0,62 sun, 6,89 out, 99 → 10 %:
 * 6,89 ÷ (0,70 + 0,89 × 7,2) = 97 % (raw: 984 %).
 */
export function correctedEfficiency(
  inKwh: number,
  outKwh: number,
  pvKwh: number,
  socDeltaPct: number | null,
  capKwh: number | null | undefined
): EfficiencyResult {
  if (typeof capKwh !== 'number' || !Number.isFinite(capKwh) || capKwh <= 0) {
    return { efficiency: null, effWhy: 'cap' };
  }
  if (socDeltaPct === null || !Number.isFinite(socDeltaPct)) {
    return { efficiency: null, effWhy: 'soc' };
  }
  const stored = (socDeltaPct / 100) * capKwh;
  const back = Math.max(0, outKwh) + Math.max(stored, 0);
  const put = Math.max(0, inKwh) + Math.max(0, pvKwh) + Math.max(-stored, 0);
  if (back < MIN_THROUGH_KWH || put <= 0) {
    return { efficiency: null, effWhy: 'little' };
  }
  const eta = back / put;
  if (eta > MAX_EFFICIENCY) return { efficiency: null, effWhy: 'odd' };
  return { efficiency: round(eta, 3), effWhy: null };
}

/** End − start of a day's charge, or null when one end is not known. */
export function socDelta(d: {
  socStart: number | null;
  socEnd: number | null;
}): number | null {
  return typeof d.socStart === 'number' && typeof d.socEnd === 'number'
    ? d.socEnd - d.socStart
    : null;
}

export interface BalanceKeys {
  meter: string;
  battery: string;
  soc: string | null;
  pv: string[];
}

/**
 * Version of the kept days (`battery-periods.ts`); absent = 1. 2 (0.6.9): the
 * meter counts also while the battery itself does not answer, and the
 * stand-by leaves out quarters with own sun, of a few minutes, or with a
 * battery that is off.
 */
export const BALANCE_VERSION = 2;

export interface BalanceDay {
  /** 0.6.9: BALANCE_VERSION of a kept day. */
  v?: number;
  date: string;
  // Quarters in which the meter had a value (0.6.9: before, only those in
  // which the battery itself had one as well).
  quarters: number;
  meterInKwh: number;
  meterOutKwh: number;
  batteryInKwh: number;
  batteryOutKwh: number;
  pvDcKwh: number;
  // Mean meter power in quarters where the battery was idle: 0.6.9: not
  // while its own sun passed through, nor when it was off (exactly 0 W).
  standbyW: number | null;
  socStart: number | null;
  socEnd: number | null;
  efficiency: number | null;
  /** 0.5.1: why `efficiency` is null (absent in days kept before). */
  effWhy?: EfficiencyWhy | null;
}

function round(value: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** The mean of a quarter (W), and whether enough of it was measured. */
function measured(
  a: Aggregate | undefined
): { w: number; whole: boolean } | null {
  if (a === undefined || a.mean === null || !(a.n > 0)) return null;
  return { w: a.mean, whole: a.n >= MIN_MINUTES };
}

const KWH = QUARTER_H / 1000;

export function dailyBalance(
  storage: Storage,
  keys: BalanceKeys,
  fromS: number,
  toS: number,
  timeZone: string,
  /** 0.5.1: the battery's capacity (tab Instellingen), for the efficiency. */
  capKwh?: number
): BalanceDay[] {
  const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const meterId = byKey.get(keys.meter);
  const batteryId = byKey.get(keys.battery);
  if (meterId === undefined || batteryId === undefined) return [];
  const socId = keys.soc === null ? undefined : byKey.get(keys.soc);
  const pvIds = new Set(
    keys.pv
      .map(k => byKey.get(k))
      .filter((id): id is number => id !== undefined)
  );
  const ids = [
    meterId,
    batteryId,
    ...(socId === undefined ? [] : [socId]),
    ...pvIds,
  ];
  const rows = storage.readAggregatesFor('quarter', ids, fromS, toS);

  // Per quarter: the values of each signal.
  const quarters = new Map<number, Map<number, Aggregate>>();
  for (const row of rows) {
    const q = quarters.get(row.ts) ?? new Map<number, Aggregate>();
    q.set(row.signalId, row);
    quarters.set(row.ts, q);
  }

  const days = new Map<
    string,
    BalanceDay & { idleSum: number; idleN: number }
  >();
  for (const ts of [...quarters.keys()].sort((a, b) => a - b)) {
    const q = quarters.get(ts) as Map<number, Aggregate>;
    const date = localDate(ts, timeZone);
    let day = days.get(date);
    if (!day) {
      day = {
        date,
        quarters: 0,
        meterInKwh: 0,
        meterOutKwh: 0,
        batteryInKwh: 0,
        batteryOutKwh: 0,
        pvDcKwh: 0,
        standbyW: null,
        socStart: null,
        socEnd: null,
        efficiency: null,
        idleSum: 0,
        idleN: 0,
      };
      days.set(date, day);
    }
    // 0.6.9: each on its own: the battery out of reach for hours says
    // nothing about its meter, and that energy did go in or out.
    const m = measured(q.get(meterId));
    const b = measured(q.get(batteryId));
    let sunW = 0;
    for (const pvId of pvIds) {
      const p = measured(q.get(pvId));
      if (p === null) continue;
      day.pvDcKwh += Math.max(p.w, 0) * KWH;
      sunW += Math.max(p.w, 0);
    }
    if (b !== null) {
      day.batteryInKwh += Math.max(b.w, 0) * KWH;
      day.batteryOutKwh += Math.max(-b.w, 0) * KWH;
    }
    if (m !== null) {
      day.quarters += 1;
      day.meterInKwh += Math.max(m.w, 0) * KWH;
      day.meterOutKwh += Math.max(-m.w, 0) * KWH;
      if (
        b !== null &&
        m.whole &&
        b.whole &&
        Math.abs(b.w) < IDLE_W &&
        m.w !== 0 &&
        sunW <= IDLE_SUN_W
      ) {
        day.idleSum += m.w;
        day.idleN += 1;
      }
    }
    if (socId !== undefined) {
      const s = q.get(socId);
      if (s && s.n > 0) {
        if (day.socStart === null) day.socStart = s.first;
        day.socEnd = s.last;
      }
    }
  }

  return [...days.values()]
    .filter(d => d.quarters > 0)
    .map(({ idleSum, idleN, ...d }) => ({
      ...d,
      meterInKwh: round(d.meterInKwh, 3),
      meterOutKwh: round(d.meterOutKwh, 3),
      batteryInKwh: round(d.batteryInKwh, 3),
      batteryOutKwh: round(d.batteryOutKwh, 3),
      pvDcKwh: round(d.pvDcKwh, 3),
      standbyW: idleN > 0 ? round(idleSum / idleN, 1) : null,
      ...correctedEfficiency(
        d.meterInKwh,
        d.meterOutKwh,
        d.pvDcKwh,
        socDelta(d),
        capKwh
      ),
    }));
}

// --- 0.5.4: where the power of a day went ------------------------

/**
 * A piece of the bars "erin" and "eruit" on tab Accu. In: `grid` = from the
 * grid at the socket, `sun` = sun straight on the battery (DC), `store` = out
 * of what it held at the start. Out: `house` = to the house at the socket,
 * `store` = what it holds more at the end, `standby` = its own use, `heat` =
 * the rest, lost in charging and discharging (±). `both` = stand-by and heat
 * as one piece: the rest was smaller than the stand-by (a meter is a little
 * off). `left` = without a known charge: stand-by, heat or still in it.
 * 0.5.5: the page calls `heat` "verlies en meetverschil": the losses
 * (mostly heat) and the differences of the meters and the charge reading.
 */
export type FlowPart =
  'grid' | 'sun' | 'store' | 'house' | 'standby' | 'heat' | 'both' | 'left';

/**
 * What the one sentence under the bars explains, so an odd efficiency is no
 * riddle: `kept` = little went to the house, most is still in it (more
 * than went to stand-by) or went to stand-by; `drawn` = it gave more than went in, out of its store;
 * `standby` = mostly its own use; `over` = more came out than went in, by
 * more than one step of the charge reading (the readings do not fit).
 */
export type FlowNote = 'kept' | 'drawn' | 'standby' | 'over';

export interface DayFlow {
  into: Array<{ k: FlowPart; kwh: number }>;
  out: Array<{ k: FlowPart; kwh: number }>;
  /** The length of each bar (kWh); the same unless `overKwh` > 0. */
  inKwh: number;
  outKwh: number;
  soc0: number | null;
  soc1: number | null;
  /** false: no charge at both ends or no capacity, so no store pieces. */
  socKnown: boolean;
  /** The stand-by is the setting on tab Instellingen, not measured. */
  standbyPlan: boolean;
  /** More out than in, beyond one step of the charge reading (kWh). */
  overKwh: number;
  note: FlowNote | null;
  /** To the house ÷ (grid + sun), %; null when (almost) nothing went in. */
  housePct: number | null;
  /**
   * 0.5.5: what the maker's reference would lose (kWh, ◐ `makerLossKwh`),
   * to set against the rest (`heat` or `both`).
   */
  makerKwh?: number;
  /** 0.5.5: one step of the charge reading, 1 % × the capacity (kWh). */
  stepKwh?: number | null;
}

/** What a day or a period of tab Accu measured, for `dayBalance`. */
export interface FlowInput {
  inKwh: number;
  outKwh: number;
  pvKwh: number;
  soc0: number | null;
  soc1: number | null;
  /** The battery's own use over the same hours (kWh); null = not known. */
  standbyKwh: number | null;
  standbyPlan?: boolean;
}

/** Less than this through the battery (kWh, in and out together): no bars. */
export const MIN_FLOW_KWH = 0.05;

const posKwh = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

const isPct = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/**
 * 0.5.4: a day (or a period) as a balance, erin = eruit. In:
 * grid + sun + what came out of its store; out: house + what went into its
 * store + stand-by + heat. The store is the change of charge × the capacity
 * (tab Instellingen); the heat is what is left (±). A rest below zero within
 * one step of the charge reading (1 % × capacity) counts as zero; beyond it
 * `overKwh` says how much more came out (the bars then differ). Without a
 * charge at both ends (or a capacity): one piece `left`, or what the house
 * got more than went in as "at least this much out of its store".
 *
 * Example do 10-12 (7,2 kWh): 2,15 grid, 0,20 sun, 0,04 out, 30 → 46 %,
 * stand-by 0,85: out = house 0,04 · store 1,15 · stand-by 0,85 · heat 0,31.
 */
export function dayBalance(
  d: FlowInput,
  capKwh: number | null | undefined
): DayFlow | null {
  const grid = posKwh(d.inKwh);
  const sun = posKwh(d.pvKwh);
  const house = posKwh(d.outKwh);
  if (grid + sun + house < MIN_FLOW_KWH) return null;
  const cap =
    typeof capKwh === 'number' && Number.isFinite(capKwh) && capKwh > 0
      ? capKwh
      : null;
  const soc0 = isPct(d.soc0) ? d.soc0 : null;
  const soc1 = isPct(d.soc1) ? d.soc1 : null;
  const known = cap !== null && soc0 !== null && soc1 !== null;
  const stored = known ? ((soc1 - soc0) / 100) * cap : 0;
  const fromStore = Math.max(-stored, 0);
  const toStore = Math.max(stored, 0);
  const into: DayFlow['into'] = [];
  const out: DayFlow['out'] = [];
  const put = (list: DayFlow['into'], k: FlowPart, kwh: number): void => {
    if (kwh >= 0.005) list.push({ k, kwh: round(kwh, 2) });
  };
  put(into, 'grid', grid);
  put(into, 'sun', sun);
  put(into, 'store', fromStore);
  put(out, 'house', house);
  put(out, 'store', toStore);
  const inSum = grid + sun + fromStore;
  const rest = inSum - house - toStore;
  const standby = posKwh(d.standbyKwh);
  let inKwh = inSum;
  let outKwh = inSum;
  let over = 0;
  let shownStandby = 0;
  if (!known) {
    // The house got more than went in: at least that came out of its store.
    if (rest < 0) {
      put(into, 'store', -rest);
      inKwh = house;
      outKwh = house;
    } else put(out, 'left', rest);
  } else if (rest < 0) {
    outKwh = house + toStore;
    if (-rest > cap / 100) over = -rest;
  } else if (standby > 0 && rest >= standby) {
    put(out, 'standby', standby);
    put(out, 'heat', rest - standby);
    shownStandby = standby;
  } else {
    put(out, 'both', rest);
    // Mostly stand-by only when the stand-by is known to be at least this.
    shownStandby = standby > 0 ? rest : 0;
  }
  const lit = grid + sun;
  let note: FlowNote | null = null;
  if (over > 0) note = 'over';
  else if (known && fromStore >= 0.1 && house > lit) note = 'drawn';
  else if (
    known &&
    toStore >= 0.1 &&
    toStore >= shownStandby &&
    house < 0.5 * lit &&
    toStore + shownStandby >= 0.6 * inSum
  )
    note = 'kept';
  else if (shownStandby > 0 && shownStandby >= 0.4 * inSum) note = 'standby';
  return {
    into,
    out,
    inKwh: round(inKwh, 2),
    outKwh: round(outKwh, 2),
    soc0,
    soc1,
    socKnown: known,
    standbyPlan: d.standbyPlan === true && standby > 0,
    overKwh: round(over, 2),
    note,
    housePct: lit >= 0.01 ? Math.round((house / lit) * 100) : null,
    makerKwh: makerLossKwh(grid, house, sun),
    stepKwh: cap === null ? null : round(cap / 100, 3),
  };
}

// --- 0.5.5 (the maker, 18-12): the maker's reference ----------

/**
 * The maker's reference efficiency per step (mail of 18-12):
 * PV→DC 94 % and DC→AC 94 %; the real one varies with the power, the load
 * and the temperature. Charging from the grid (AC→DC) was not given: ◐ the
 * same assumed. The measurement of tab Accu stays leading. The page keeps
 * a copy (MAKER_STEP_PCT in settings/index.html, kept equal by a test).
 */
export const MAKER_STEP_EFF = 0.94;

/**
 * What the maker's reference would lose (kWh, ◐): one step on what came
 * from the grid (AC→DC, ◐ assumed), one on what went to the house (DC→AC)
 * and one on the sun on the battery (PV→DC), each ≈ 6 % of what was
 * measured. Not the cells, not the stand-by: the rest of a day holds those
 * and the differences of the meters and of the charge reading as well.
 *
 * Example do 10-12: 6 % × (2,15 + 0,04 + 0,20) = 0,14 kWh (rest 0,30).
 */
export function makerLossKwh(
  inKwh: number,
  outKwh: number,
  pvKwh: number
): number {
  const lost = 1 - MAKER_STEP_EFF;
  return round(lost * (posKwh(inKwh) + posKwh(outKwh) + posKwh(pvKwh)), 2);
}

/** The fields of a day or a period of tab Accu that the bars come from. */
export interface FlowSource {
  meterInKwh: number;
  meterOutKwh: number;
  pvDcKwh: number;
  standbyW: number | null;
  socStart: number | null;
  socEnd: number | null;
  /** Quarters measured: of the day, or of all days of a period. */
  quarters?: number;
  /** Days with values (a period), when the quarters are not known. */
  days?: number;
}

/**
 * 0.5.4: a day or period with its balance (`flow`) for the page;
 * not kept. The stand-by runs through every measured hour: the stand-by
 * measured that day (or the mean of the period's days), else the setting
 * "own use" on tab Instellingen (`standbyPlan`).
 */
export function withFlow<T extends FlowSource>(
  d: T,
  capKwh: number | null | undefined,
  ownW: number | null | undefined
): T & { flow: DayFlow | null } {
  const hours =
    typeof d.quarters === 'number' && d.quarters > 0
      ? d.quarters / 4
      : (typeof d.days === 'number' && d.days > 0 ? d.days : 1) * 24;
  const measured = posKwh(d.standbyW) > 0;
  const w = measured ? d.standbyW! : posKwh(ownW) > 0 ? ownW! : null;
  return {
    ...d,
    flow: dayBalance(
      {
        inKwh: d.meterInKwh,
        outKwh: d.meterOutKwh,
        pvKwh: d.pvDcKwh,
        soc0: d.socStart,
        soc1: d.socEnd,
        standbyKwh: w === null ? null : (w * hours) / 1000,
        standbyPlan: !measured && w !== null,
      },
      capKwh
    ),
  };
}
