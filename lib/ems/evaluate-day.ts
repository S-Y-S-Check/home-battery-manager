import type { Aggregate, ContextRow, Storage } from '../db/types';
import {
  measuredAction,
  planActions,
  type QuarterData,
  type QuarterGap,
} from './evaluate';
import { LEARN_B_CONFIG, quarterHouseW, type LearnKeys } from './learner';
import { hangingQuarters, meterKeyOf, pvGuard } from './pv-guard';

/**
 * Phase B (0.3.4): one past day out of the app's own records, quarter by
 * quarter, for `evaluate.ts`. Everything comes from what the app already
 * keeps (since 05-12, 0.2.9): the meters (P1, solar, the battery's socket,
 * the PV input), the battery's charge, what the battery was told (mode and
 * setpoint on the battery device) and the shadow runs. A quarter without a
 * measurement or a price is left out, for every way alike.
 */

export const EVAL_SOURCE = 'ems:eval';
export const EVAL_KEY = 'day';

export interface EvalKeys {
  learn: LearnKeys;
  /** DC solar sources (W). */
  dc: readonly string[];
  batteryId: string;
  /** Temperature at the battery, or null. */
  temp: string | null;
  /**
   * 0.7.2: the own use (W) of a battery without a meter at its socket (an
   * S2400: some 36 W; absent or 0: it has one). The battery does not tell it,
   * so it stands in the use of the house. A past day counted it once more on
   * top of that: every way of running the battery was some € 0,24 a day too
   * dear next to the meter, so "the calculation fits the meter" was missed by
   * who has no such meter, and that is most people; a loss seemed to earn
   * money; and "without a battery" paid for the stand-by of one. So it is put
   * back where a meter would have measured it.
   */
  hiddenOwnW?: number;
}

export interface CollectedDay {
  qs: QuarterData[];
  /**
   * %, null: not known. 0.7.1: also when the charge itself is recorded only from
   * somewhere in this day on (`socSince`).
   */
  socStart: number | null;
  socEnd: number | null; // %
  /**
   * 0.6.9: charge (points) that came in (+) or left (−) in the quarters that
   * are not in `qs`: those kWh are in no cost.
   */
  gapSoc: number;
  /** 0.6.9: quarters of the day that are not in `qs`. */
  missing: number;
  /**
   * 0.7.2: the kWh of the house as the other sheets show them, when `qs` has
   * the own use of the battery apart (`EvalKeys.hiddenOwnW`); else null.
   */
  houseKwh: number | null;
}

const QUARTER_S = 900;
const TEMP_OFFSET_C = 0.3;

export function collectDay(
  storage: Storage,
  keys: EvalKeys,
  dayStartS: number,
  dayEndS: number,
  priceAt: (tS: number) => number | null,
  exportPriceOf: (tS: number, price: number) => number,
  runs: readonly ContextRow[],
  dark?: (startS: number, endS: number) => boolean,
  /**
   * 0.4.19: for what the battery really did (measuredAction): its own
   * use on the socket (W) and the floor it stops at (%).
   */
  battery: { ownW: number; floorPct: number } = { ownW: 37, floorPct: 30 },
  /**
   * 0.6.9: a roof above this (W) is a wrong measurement, as in the learner
   * (`measure-limits.ts`); the limits were 2 500 W here and 9 000 W for the
   * house, so a bigger roof or a car had days without costs.
   */
  roofMaxW: number = LEARN_B_CONFIG.roofMaxW
): CollectedDay {
  const signals = storage.listSignals();
  const byKey = new Map(signals.map(s => [s.key, s.id]));
  const id = (k: string | null): number | undefined =>
    k === null ? undefined : byKey.get(k);
  const socKey = `${keys.batteryId}/measure_battery`;
  // 0.7.1: the app always records the charge, so from its update on, or from
  // the moment somebody ticked it: in the middle of a day. What went in and out
  // before that is in the costs, and the charge it left is not known.
  const socSince = signals.find(s => s.key === socKey)?.firstSeen ?? 0;
  const ids = {
    consumed: id(keys.learn.consumed),
    returned: id(keys.learn.returned),
    grid: id(keys.learn.gridPower),
    pv: keys.learn.pvAc.map(k => byKey.get(k)),
    bat: keys.learn.batteryAc.map(k => byKey.get(k)),
    dc: keys.dc.map(k => byKey.get(k)),
    soc: id(socKey),
    temp: id(keys.temp),
    // 0.4.4: the energy meters of the solar sources, when recorded.
    pvMeter: keys.learn.pvAc.map(k => byKey.get(meterKeyOf(k))),
    dcMeter: keys.dc.map(k => byKey.get(meterKeyOf(k))),
  };
  const wanted = [
    ids.consumed,
    ids.returned,
    ids.grid,
    ...ids.pv,
    ...ids.bat,
    ...ids.dc,
    ids.soc,
    ids.temp,
    ...ids.pvMeter,
    ...ids.dcMeter,
  ].filter((x): x is number => x !== undefined);
  const byTs = new Map<number, Map<number, Aggregate>>();
  const bySignal = new Map<number, Aggregate[]>();
  // An hour before the day too, for the hanging check of its first hour.
  for (const a of storage.readAggregatesFor(
    'quarter',
    wanted,
    dayStartS - 3600,
    dayEndS
  )) {
    const list = bySignal.get(a.signalId) ?? [];
    list.push(a);
    bySignal.set(a.signalId, list);
    if (a.ts < dayStartS) continue;
    const m = byTs.get(a.ts) ?? new Map<number, Aggregate>();
    m.set(a.signalId, a);
    byTs.set(a.ts, m);
  }
  const hanging = (
    power: ReadonlyArray<number | undefined>,
    meters: ReadonlyArray<number | undefined>
  ): Array<Set<number>> =>
    power.map((pid, i) => {
      const mid = meters[i];
      return pid === undefined || mid === undefined
        ? new Set<number>()
        : hangingQuarters(bySignal.get(pid) ?? [], bySignal.get(mid) ?? []);
    });
  const acZero = pvGuard(hanging(ids.pv, ids.pvMeter), dark);
  const dcZero = pvGuard(hanging(ids.dc, ids.dcMeter), dark);
  const mean = (a: Aggregate | undefined): number | null =>
    a && a.n > 0 && a.mean !== null ? a.mean : null;

  const plan = planActions(runs);
  const own = keys.hiddenOwnW ?? 0;
  let seenKwh = 0;

  const qs: QuarterData[] = [];
  let socStart: number | null = null;
  let socFrom = dayStartS; // the quarter of `socStart`
  let socEnd: number | null = null;
  // 0.6.9: the charge over quarters that do not count, for the costs.
  let gapSoc = 0;
  /** The charge at the end of the last quarter that counts; null = unknown. */
  let known: number | null = null;
  const hole = { open: false, n: 0, sum: 0 };
  const skip = (t: number): void => {
    const p = priceAt(t);
    hole.open = true;
    if (p === null) return;
    hole.n++;
    hole.sum += p;
  };
  for (let t = dayStartS; t < dayEndS; t += QUARTER_S) {
    const m = byTs.get(t);
    if (!m) {
      skip(t);
      continue;
    }
    const get = (x: number | undefined): Aggregate | undefined =>
      x === undefined ? undefined : m.get(x);
    const soc = get(ids.soc);
    if (soc && soc.n > 0) {
      if (socStart === null && soc.first !== null) {
        socStart = soc.first;
        socFrom = t;
        known = soc.first;
      }
      if (soc.last !== null) socEnd = soc.last;
    }
    const h = quarterHouseW(
      {
        consumed: get(ids.consumed),
        returned: get(ids.returned),
        grid: get(ids.grid),
        pv: ids.pv.map(get),
        bat: ids.bat.map(get),
      },
      ids.pv.map((_, i) => acZero(i, t))
    );
    const price = priceAt(t);
    if (
      h === null ||
      h.roofW > roofMaxW ||
      h.houseW > LEARN_B_CONFIG.houseMaxW ||
      price === null
    ) {
      skip(t);
      continue;
    }
    const c = get(ids.consumed);
    const r = get(ids.returned);
    // 0.6.9: apart as well, for the costs after net metering.
    let takenKwh: number;
    let backKwh: number;
    if (c && r && c.n > 0 && r.n > 0 && c.delta !== null && r.delta !== null) {
      takenKwh = Math.max(0, c.delta);
      backKwh = Math.max(0, r.delta);
    } else {
      const kwh = ((mean(get(ids.grid)) ?? 0) * 0.25) / 1000;
      takenKwh = Math.max(0, kwh);
      backKwh = Math.max(0, -kwh);
    }
    const gridKwh = takenKwh - backKwh;
    const dcW = ids.dc.reduce<number>(
      (sum, x, i) => sum + (dcZero(i, t) ? 0 : Math.max(0, mean(get(x)) ?? 0)),
      0
    );
    const temp = mean(get(ids.temp));
    // 0.4.4: the battery side as measured and the charge at the end.
    const batW =
      own + ids.bat.reduce<number>((s, x) => s + (mean(get(x)) ?? 0), 0);
    const houseW = own > 0 ? Math.max(0, h.houseW - own) : h.houseW;
    seenKwh += (Math.max(0, h.houseW) * 0.25) / 1000;
    const socEndQ = soc && soc.n > 0 ? soc.last : null;
    // 0.6.9: what the charge did while the quarters before were missing.
    let gap: QuarterGap | undefined;
    if (hole.open) {
      const first = soc && soc.n > 0 ? soc.first : null;
      if (first !== null && known !== null) {
        gap = {
          soc: first - known,
          price: hole.n > 0 ? hole.sum / hole.n : null,
        };
        gapSoc += gap.soc;
      }
      Object.assign(hole, { open: false, n: 0, sum: 0 });
    }
    known = socEndQ;
    qs.push({
      ...(gap === undefined ? {} : { gap }),
      batW,
      socEnd: socEndQ,
      t,
      houseW,
      roofW: h.roofW,
      dcW,
      gridKwh,
      takenKwh,
      backKwh,
      price,
      exportPrice: exportPriceOf(t, price),
      cellT:
        temp === null ? null : Math.round((temp - TEMP_OFFSET_C) * 10) / 10,
      // 0.4.19: what the battery really did, from the meters.
      actual: measuredAction(
        { houseW, roofW: h.roofW, gridKwh, batW, socEnd: socEndQ },
        battery.ownW,
        battery.floorPct
      ),
      app: plan.get(t) ?? null,
    });
  }
  // The day ended in such a hole: what the charge did up to its last value.
  if (hole.open && known !== null && socEnd !== null) {
    gapSoc += socEnd - known;
  }
  const begins = qs[0]?.t ?? dayStartS;
  const late = socFrom > begins && socSince > begins + QUARTER_S;
  return {
    qs,
    socStart: late ? null : socStart,
    socEnd,
    gapSoc,
    missing: Math.round((dayEndS - dayStartS) / QUARTER_S) - qs.length,
    houseKwh: own > 0 ? Math.round(seenKwh * 100) / 100 : null,
  };
}

/** The latest evaluation per date, newest date first. */
export function evaluationRows(rows: readonly ContextRow[]): unknown[] {
  const latest = new Map<string, { ts: number; value: unknown }>();
  for (const r of rows) {
    if (r.source !== EVAL_SOURCE || r.key !== EVAL_KEY || r.value === null) {
      continue;
    }
    try {
      const v = JSON.parse(r.value) as { date?: unknown };
      if (typeof v.date !== 'string') continue;
      const prev = latest.get(v.date);
      if (!prev || r.ts >= prev.ts) latest.set(v.date, { ts: r.ts, value: v });
    } catch {
      // a broken row is skipped
    }
  }
  return [...latest.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([, x]) => x.value);
}
