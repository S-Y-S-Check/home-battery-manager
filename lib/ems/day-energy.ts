import type { Aggregate, Storage } from '../db/types';
import { energyFlows, type Flow } from '../widgets/view';
import { exportValues, type ExportRule } from './export-price';
import type { ExportWorth } from './feed-in';
import { meterGrid, type MeterGrid } from './meter-grid';
import { hangingQuarters, meterKeyOf, pvGuard } from './pv-guard';
import {
  meterStand,
  RETURNED_MARGIN_S,
  returnedQuarters,
  type MeterStand,
} from './returned';

/**
 * 0.4.15 (owner, 12-12, inspired by the Energie Dashboard app):
 * where the energy of a period went, in kWh, from the quarter means of the
 * recorded meters: the same split as the widget "Energiestromen" (the
 * sun first to the house, then into the battery, the rest to the grid; the
 * battery to the house; the grid covers what is left), summed per quarter.
 *
 * Zelfvoorzienend = the share of the house that came from the own sun and
 * the battery; eigen zon gebruikt = the share of the sun (roof and the
 * battery's own panels) that did not go to the grid. AC solar in the dark
 * or hanging counts as 0 (`pv-guard.ts`). Reads only.
 *
 * For the end of net metering: what the energy sent to the grid
 * earned under saldering (the import price of its quarter) against the
 * export price after it, and the sun the battery caught that would
 * otherwise have gone to the grid.
 */

export interface EnergyKeys {
  /** Grid power, W, + = taken from the grid. */
  grid: string | null;
  pvAc: readonly string[];
  /** The battery's own panels (DC), W. */
  pvDc: readonly string[];
  /** AC side of the battery (its socket), W, + = in. */
  batteryAc: readonly string[];
  /** The battery's own reading (cells, + = charging), W. */
  cells: string | null;
  /** 0.4.28: the grid meter's counter of what went back, kWh. */
  returned?: string | null;
  /** 0.4.29: and of what was taken, kWh. */
  consumed?: string | null;
}

export interface EnergyQuarter {
  pvAcW: number;
  pvDcW: number;
  p1W: number;
  batteryW: number | null;
  cellsW: number | null;
}

export interface EnergyTotals {
  /** Quarters with a grid reading. */
  quarters: number;
  sunKwh: number;
  sunAcKwh: number;
  sunDcKwh: number;
  importKwh: number;
  exportKwh: number;
  houseKwh: number;
  /** AC into the battery: charging and its own use. */
  batteryInKwh: number;
  batteryOutKwh: number;
  /** Roof sun (AC) stored in the battery instead of sent to the grid. */
  sunToBatteryKwh: number;
  /** Merged per from > to; `w` = Wh, so the flow widget can draw it. */
  flows: Flow[];
  selfPct: number | null;
  sunUsedPct: number | null;
  /**
   * Under saldering a kWh sent to the grid is worth its quarter's import
   * price; after it the export price: the difference over the period, €.
   * Null without prices.
   */
  salderingEur: number | null;
  /**
   * 0.4.29: today by the counters of the grid meter, with the house
   * that goes with it (`meter-grid.ts`); null/absent = the means above.
   */
  meter?: MeterGrid | null;
  /** 0.7.0: the readings of those counters, at 00:00 and now. */
  stands?: { taken: MeterStand | null; back: MeterStand | null };
  /**
   * 0.5.5: `flows`, `selfPct`, `sunUsedPct` and `sunToBatteryKwh` follow
   * those counters per quarter (`meterSplit`), so the bars of "Vandaag tot
   * nu" add up to its tiles; absent = the means.
   */
  flowsByMeter?: boolean;
  /** 0.6.9: quarters of today that are over but not measured. */
  missing?: number;
  /**
   * 0.7.0: the start (epoch s) of the day these are of (`energyToday`). They
   * stay as they are while no plan run gets through, also over midnight.
   */
  dayS?: number;
}

const r2 = (x: number): number => Math.round(x * 100) / 100;
const KWH = 0.25 / 1000;

/**
 * The totals of a run of quarters. `prices` (€ per kWh, per quarter) and
 * `exportEur` give `salderingEur`; 0.4.22: `exportEur` is one
 * price or one per quarter (the feed-in formula on the market price).
 */
export function energyTotals(
  quarters: ReadonlyArray<EnergyQuarter | null>,
  prices: ReadonlyArray<number | null> | null = null,
  exportEur: number | ReadonlyArray<number | null> | null = null
): EnergyTotals {
  const exportAt = (k: number): number | null => {
    if (exportEur === null || typeof exportEur === 'number') return exportEur;
    const x = exportEur[k];
    return x === null || x === undefined || !Number.isFinite(x) ? null : x;
  };
  const sum = new Map<string, Flow>();
  let n = 0;
  let sunAc = 0;
  let sunDc = 0;
  let imp = 0;
  let exp = 0;
  let house = 0;
  let batIn = 0;
  let batOut = 0;
  let saldering: number | null =
    prices !== null && exportEur !== null ? 0 : null;
  quarters.forEach((q, k) => {
    if (q === null) return;
    n++;
    sunAc += Math.max(0, q.pvAcW) * KWH;
    sunDc += Math.max(0, q.pvDcW) * KWH;
    imp += Math.max(0, q.p1W) * KWH;
    const e = Math.max(0, -q.p1W) * KWH;
    exp += e;
    if (saldering !== null) {
      const p = prices?.[k];
      const x = exportAt(k);
      if (p === null || p === undefined || x === null) saldering = null;
      else saldering += e * (p - x);
    }
    const b = q.batteryW ?? 0;
    batIn += Math.max(0, b) * KWH;
    batOut += Math.max(0, -b) * KWH;
    house +=
      Math.max(0, q.p1W + Math.max(0, q.pvAcW) - (q.batteryW ?? 0)) * KWH;
    for (const f of energyFlows({
      pvAcW: q.pvAcW,
      pvDcW: q.pvDcW,
      p1W: q.p1W,
      batteryW: q.batteryW,
      cellsW: q.cellsW,
      houseW: null,
    })) {
      const key = `${f.from}>${f.to}`;
      const acc = sum.get(key) ?? { from: f.from, to: f.to, w: 0 };
      acc.w += f.w * 0.25; // W during a quarter → Wh
      sum.set(key, acc);
    }
  });
  const flows = [...sum.values()]
    .map(f => ({ ...f, w: Math.round(f.w) }))
    .filter(f => f.w > 0);
  const wh = (from: string, to: string): number =>
    flows.find(f => f.from === from && f.to === to)?.w ?? 0;
  const sun = sunAc + sunDc;
  const houseWh = flows
    .filter(f => f.to === 'house' || f.to.startsWith('house:'))
    .reduce((s, f) => s + f.w, 0);
  const fromGrid = wh('grid', 'house');
  const sunToGrid = wh('sun', 'grid');
  // Roof sun stored: without the battery it would have gone to the grid.
  const sunToBattery = wh('sun', 'battery');
  return {
    quarters: n,
    sunKwh: r2(sun),
    sunAcKwh: r2(sunAc),
    sunDcKwh: r2(sunDc),
    importKwh: r2(imp),
    exportKwh: r2(exp),
    houseKwh: r2(house),
    batteryInKwh: r2(batIn),
    batteryOutKwh: r2(batOut),
    sunToBatteryKwh: r2(sunToBattery / 1000),
    flows,
    selfPct:
      houseWh > 0 ? Math.round(((houseWh - fromGrid) / houseWh) * 100) : null,
    sunUsedPct:
      sun > 0.01
        ? Math.round(Math.max(0, Math.min(1, 1 - sunToGrid / 1000 / sun)) * 100)
        : null,
    salderingEur: saldering === null ? null : r2(saldering),
  };
}

/**
 * 0.6.9: one rule for a quarter without the battery's meter, for "Vandaag tot
 * nu", the report and the year: then the battery's own reading stands in
 * (`readQuarters`), and without that one the quarter is not measured: it is
 * in no number, for the house can not be known. Before, today counted the
 * battery as 0 W (2 hours of charging without the plug: 3,5 kWh too much for
 * the house), and the year counted the grid of those quarters only.
 */
const onlyMeasured = (
  quarters: ReadonlyArray<EnergyQuarter | null>,
  keys: EnergyKeys
): Array<EnergyQuarter | null> =>
  quarters.map(q =>
    q !== null && keys.batteryAc.length > 0 && q.batteryW === null ? null : q
  );

/** The quarters of [fromS, toS) from the recorded quarter means. */
export function energyQuarters(
  storage: Storage,
  keys: EnergyKeys,
  fromS: number,
  toS: number,
  dark?: (startS: number, endS: number) => boolean
): Array<EnergyQuarter | null> {
  return onlyMeasured(
    readQuarters(
      storage,
      { ...keys, returned: null, consumed: null },
      fromS,
      toS,
      dark
    ).quarters,
    keys
  );
}

/**
 * 0.4.29: the totals of today so far, in one read, with the grid by
 * the meter's counters when both are recorded.
 */
export function energyToday(
  storage: Storage,
  keys: EnergyKeys,
  fromS: number,
  toS: number,
  dark?: (startS: number, endS: number) => boolean
): EnergyTotals {
  const r = readQuarters(storage, keys, fromS, toS, dark);
  const quarters = onlyMeasured(r.quarters, keys);
  // 0.6.9: the quarters that are over and summed up, but not measured.
  const over = Math.max(0, Math.floor((toS - fromS) / 900) - 1);
  const missing = quarters.slice(0, over).filter(q => q === null).length;
  const t = {
    ...energyTotals(quarters),
    missing,
    dayS: fromS,
    ...(r.stands.taken || r.stands.back ? { stands: r.stands } : {}),
  };
  const meter = meterGrid(quarters, r.taken, r.back, t.houseKwh);
  // 0.5.5: with the counters, the flows (bars) follow them too.
  if (meter === null) return { ...t, meter };
  return {
    ...t,
    meter,
    ...meterSplit(quarters, r.taken, r.back),
    flowsByMeter: true,
  };
}

/**
 * 0.5.5 (owner, 18-12: the bars said the house used 0,36 + 6,54 + 2,13 =
 * 9,03 kWh while the tile Huis said 8,65; 0,33 kWh went to the grid, but
 * no bar showed it): today's flows with the grid by the meter's counters,
 * per quarter, so the bars of "Vandaag tot nu" add up to its tiles.
 *
 * Per quarter with both counters (as `meterGrid`): the house is taken −
 * returned + roof sun − battery, split as `energyFlows` splits it. Taking
 * and giving back within one quarter cancel out in that split; what the
 * counter says went back beyond it came out of the battery (first: the
 * sun goes to the house first) or the sun instead of going into the house,
 * and the grid gave the house as much. More than the battery and the sun
 * gave the house can not be told apart (the battery's in and out are
 * means per quarter too): that rest stays out. Other quarters: the means,
 * as `energyTotals`. Wh, merged per from > to, with the shares that go
 * with them (as `energyTotals` works them out).
 *
 * `energyFlows` rounds to whole watts and leaves out flows under 5 W; it
 * splits in proportion, so it gets every power × 1000 and the flows are
 * divided back: the small flows of a quarter then count too, and the bars
 * add up to the tiles. Pure; one pass over today's quarters.
 */
export function meterSplit(
  quarters: ReadonlyArray<EnergyQuarter | null>,
  taken: ReadonlyArray<number | null>,
  returned: ReadonlyArray<number | null>
): Pick<EnergyTotals, 'flows' | 'selfPct' | 'sunUsedPct' | 'sunToBatteryKwh'> {
  const UP = 1000;
  const sum = new Map<string, Flow>();
  const add = (from: Flow['from'], to: string, wh: number): void => {
    if (!(wh > 0)) return;
    const key = `${from}>${to}`;
    const acc = sum.get(key) ?? { from, to, w: 0 };
    acc.w += wh;
    sum.set(key, acc);
  };
  let sun = 0;
  quarters.forEach((q, k) => {
    if (q === null) return;
    sun += (Math.max(0, q.pvAcW) + Math.max(0, q.pvDcW)) * KWH;
    const t = taken[k] ?? null;
    const r = returned[k] ?? null;
    const counted = t !== null && r !== null;
    const up = (w: number | null): number | null =>
      w === null ? null : w * UP;
    const flows = energyFlows({
      pvAcW: q.pvAcW * UP,
      pvDcW: q.pvDcW * UP,
      p1W: (counted ? (t - r) / KWH : q.p1W) * UP,
      batteryW: up(q.batteryW),
      cellsW: up(q.cellsW),
      houseW: null,
    }).map(f => ({ ...f, w: (f.w / UP) * 0.25 })); // W during a quarter → Wh
    if (counted) {
      const out = flows
        .filter(f => f.to === 'grid')
        .reduce((s, f) => s + f.w, 0);
      let left = Math.max(0, r * 1000 - out);
      for (const from of ['battery', 'sun'] as const) {
        const f = flows.find(x => x.from === from && x.to === 'house');
        if (f === undefined || left <= 0) continue;
        const moved = Math.min(left, f.w);
        f.w -= moved;
        left -= moved;
        flows.push(
          { from, to: 'grid', w: moved },
          { from: 'grid', to: 'house', w: moved }
        );
      }
    }
    for (const f of flows) add(f.from, f.to, f.w);
  });
  const flows = [...sum.values()]
    .map(f => ({ ...f, w: Math.round(f.w) }))
    .filter(f => f.w > 0);
  const wh = (from: string, to: string): number =>
    flows.find(f => f.from === from && f.to === to)?.w ?? 0;
  const houseWh = flows
    .filter(f => f.to === 'house' || f.to.startsWith('house:'))
    .reduce((s, f) => s + f.w, 0);
  const fromGrid = wh('grid', 'house');
  const sunToGrid = wh('sun', 'grid');
  return {
    flows,
    selfPct:
      houseWh > 0 ? Math.round(((houseWh - fromGrid) / houseWh) * 100) : null,
    sunUsedPct:
      sun > 0.01
        ? Math.round(Math.max(0, Math.min(1, 1 - sunToGrid / 1000 / sun)) * 100)
        : null,
    sunToBatteryKwh: r2(wh('sun', 'battery') / 1000),
  };
}

/** 0.6.2: a finished day for the report, with its quarters in time order. */
export interface FinishedEnergy {
  /** Wh per from > to, as `meterSplit` gives them. */
  flows: Flow[];
  /** Per quarter; null = not measured (also without a battery value). */
  houseW: Array<number | null>;
  sunW: Array<number | null>;
  inKwh: Array<number | null>;
  outKwh: Array<number | null>;
}

/**
 * 0.6.2: the energy of a finished day for the report, chosen as
 * `energyToday` chooses: the counters of the grid meter when they tell the
 * same story as its power (`meterGrid`), else the means. A quarter without
 * any reading of the battery says nothing about the house and counts as not
 * measured (`onlyMeasured`), and so does one by day without a value of a
 * roof source (as `quarterHouseW`): 0 W would make the house too low. The
 * flows and the quarters come from the same choice, so the parts of a day
 * add up.
 */
export function energyFinished(
  storage: Storage,
  keys: EnergyKeys,
  fromS: number,
  toS: number,
  dark?: (startS: number, endS: number) => boolean
): FinishedEnergy {
  const r = readQuarters(storage, keys, fromS, toS, dark);
  const quarters = onlyMeasured(r.quarters, keys).map((q, k) =>
    r.roofGap[k] ? null : q
  );
  const byMeter =
    meterGrid(quarters, r.taken, r.back, energyTotals(quarters).houseKwh) !==
    null;
  // Without counters `meterSplit` splits by the means, small flows included.
  const taken = byMeter ? r.taken : [];
  const back = byMeter ? r.back : [];
  const out: FinishedEnergy = {
    flows: meterSplit(quarters, taken, back).flows,
    houseW: [],
    sunW: [],
    inKwh: [],
    outKwh: [],
  };
  quarters.forEach((q, k) => {
    if (q === null) {
      out.houseW.push(null);
      out.sunW.push(null);
      out.inKwh.push(null);
      out.outKwh.push(null);
      return;
    }
    const t = taken[k] ?? null;
    const b = back[k] ?? null;
    const counted = t !== null && b !== null;
    const gridW = counted ? (t - b) / KWH : q.p1W;
    const roofW = Math.max(0, q.pvAcW);
    out.houseW.push(Math.max(0, gridW + roofW - (q.batteryW ?? 0)));
    out.sunW.push(roofW + Math.max(0, q.pvDcW));
    out.inKwh.push(counted ? t : Math.max(0, q.p1W) * KWH);
    out.outKwh.push(counted ? b : Math.max(0, -q.p1W) * KWH);
  });
  return out;
}

/**
 * The same in one read, with per quarter the kWh the grid meter's counter
 * says went back (`returned.ts`; null = it does not say) and, with the key
 * `consumed`, what was taken. `roofGap`: a roof source that was recorded by
 * then has no value, while it is not dark.
 */
function readQuarters(
  storage: Storage,
  keys: EnergyKeys,
  fromS: number,
  toS: number,
  dark?: (startS: number, endS: number) => boolean
): {
  quarters: Array<EnergyQuarter | null>;
  back: Array<number | null>;
  taken: Array<number | null>;
  roofGap: boolean[];
  stands: { taken: MeterStand | null; back: MeterStand | null };
} {
  const signals = storage.listSignals();
  const byKey = new Map(signals.map(s => [s.key, s.id]));
  const id = (k: string | null): number | undefined =>
    k === null ? undefined : byKey.get(k);
  const grid = id(keys.grid);
  const out: Array<EnergyQuarter | null> = [];
  const count = Math.max(0, Math.ceil((toS - fromS) / 900));
  if (grid === undefined) {
    const none = Array<null>(count).fill(null);
    const stands = { taken: null, back: null };
    return { quarters: none, back: none, taken: none, roofGap: [], stands };
  }
  const returned = id(keys.returned ?? null);
  const consumed = id(keys.consumed ?? null);
  const margin =
    returned === undefined && consumed === undefined ? 0 : RETURNED_MARGIN_S;
  const pvAc = keys.pvAc.map(k => byKey.get(k));
  const pvMeters = keys.pvAc.map(k => byKey.get(meterKeyOf(k)));
  const pvSince = pvAc.map(
    pid => signals.find(s => s.id === pid)?.firstSeen ?? Infinity
  );
  const roofGap: boolean[] = [];
  const pvDc = keys.pvDc.map(k => byKey.get(k));
  const bat = keys.batteryAc.map(k => byKey.get(k));
  const cells = id(keys.cells);
  const ids = [
    ...[grid, ...pvAc, ...pvMeters, ...pvDc, ...bat, cells],
    returned,
    consumed,
  ].filter((x): x is number => x !== undefined);
  const rows = storage.readAggregatesFor(
    'quarter',
    ids,
    fromS - margin,
    toS + margin
  );
  const counter = rows.filter(r => r.signalId === returned);
  const taken = rows.filter(r => r.signalId === consumed);
  const at = new Map<number, Map<number, Aggregate>>();
  const bySignal = new Map<number, Aggregate[]>();
  for (const r of rows) {
    if (r.ts < fromS || r.ts >= toS) continue;
    const m = at.get(r.ts) ?? new Map<number, Aggregate>();
    m.set(r.signalId, r);
    at.set(r.ts, m);
    const l = bySignal.get(r.signalId) ?? [];
    l.push(r);
    bySignal.set(r.signalId, l);
  }
  const zero = pvGuard(
    pvAc.map((pid, i) => {
      const mid = pvMeters[i];
      return pid === undefined || mid === undefined
        ? new Set<number>()
        : hangingQuarters(bySignal.get(pid) ?? [], bySignal.get(mid) ?? []);
    }),
    dark
  );
  const mean = (
    m: Map<number, Aggregate> | undefined,
    i: number | undefined
  ) => {
    if (m === undefined || i === undefined) return null;
    const a = m.get(i);
    return a && a.n > 0 && a.mean !== null ? a.mean : null;
  };
  for (let k = 0; k < count; k++) {
    const ts = fromS + k * 900;
    const m = at.get(ts);
    roofGap.push(
      pvAc.some(
        (pid, i) =>
          pvSince[i]! < ts + 900 && mean(m, pid) === null && !zero(i, ts)
      )
    );
    const p1 = mean(m, grid);
    if (p1 === null) {
      out.push(null);
      continue;
    }
    const sumOf = (list: ReadonlyArray<number | undefined>, ac: boolean) =>
      list.reduce<number>((s, sid, i) => {
        if (ac && zero(i, ts)) return s;
        return s + Math.max(0, mean(m, sid) ?? 0);
      }, 0);
    const batVals = bat.map(b => mean(m, b));
    const cellsW = mean(m, cells);
    const pvDcW = sumOf(pvDc, false);
    // 0.6.9: without its meter the (first) battery's own reading: what went
    // into the cells, less the sun straight on them. ◐ Its losses and own
    // use are not in it (some 0,1 kWh an hour while it works hard).
    if (batVals.length > 0 && batVals[0] === null && cellsW !== null) {
      batVals[0] = cellsW - pvDcW;
    }
    out.push({
      pvAcW: sumOf(pvAc, true),
      pvDcW,
      p1W: p1,
      batteryW: batVals.some(v => v === null)
        ? null
        : batVals.reduce<number>((s, v) => s + (v ?? 0), 0),
      cellsW,
    });
  }
  return {
    quarters: out,
    back: returnedQuarters(counter, fromS, count),
    taken: returnedQuarters(taken, fromS, count),
    roofGap,
    stands: {
      taken: meterStand(
        taken.filter(r => r.ts < toS),
        fromS
      ),
      back: meterStand(
        counter.filter(r => r.ts < toS),
        fromS
      ),
    },
  };
}

export interface SalderingView {
  /** Completed days counted (with ≥ 88 quarters). */
  days: number;
  from: string | null;
  to: string | null;
  exportKwh: number;
  /** What saldering was worth over those days against the export price. */
  extraEur: number | null;
  extraEurMonth: number | null;
  /** Roof sun the battery stored instead of sending it to the grid. */
  sunStoredKwh: number;
  /** After saldering: that sun used later (× round trip) instead of sold. */
  batteryEurMonth: number | null;
  exportEur: number;
  priceAvg: number | null;
  endDate: string;
  /**
   * 0.4.22: Homey Energie's feed-in formula when the app used
   * it (on the kept market prices) for at least one of the days, else null
   * (the fixed price `exportEur` throughout).
   */
  exportFormula?: string | null;
  /**
   * 0.4.27: the supplier chosen in the app, when its rule was used
   * for at least one of the days (then `exportFormula` is null).
   */
  exportSupplier?: string;
  /** Days valued with that formula (the others with the fixed price). */
  formulaDays?: number;
  /**
   * What a kWh fed back was worth after net metering, on average (€), over
   * all days: also those with the fixed price.
   */
  exportAvg?: number | null;
  /**
   * 0.4.28: the same over the `formulaDays` only: what the formula
   * or the supplier really gives. Null when nothing was fed back on them.
   */
  ruleAvg?: number | null;
}

const MONTH_DAYS = 30.4;

/**
 * 0.4.15: the end of net metering from the own measurements of the
 * last completed days: what was sent to the grid and what it will cost
 * once it earns only the export price, and what the battery's stored roof
 * sun is worth then. One read per day. Per month = the mean day × 30.4; in
 * winter little goes to the grid, in summer much more: not × 12.
 *
 * 0.4.28: what went to the grid per quarter comes from the meter's
 * own counter when it is recorded (`returned.ts`), else from the mean power
 * as before; the sun and the battery stay split by the means.
 */
export function salderingView(
  storage: Storage,
  keys: EnergyKeys,
  days: ReadonlyArray<{ date: string; fromS: number; toS: number }>,
  prices: ReadonlyMap<string, ReadonlyArray<number | null>>,
  opts: {
    exportEur: number;
    rte: number;
    endDate: string;
    dark?: (startS: number, endS: number) => boolean;
    /**
     * 0.4.22: Homey Energie's feed-in rule and the market
     * prices the app kept per date: a day with both is valued per quarter
     * with the formula, a day without with the fixed price.
     */
    exportRule?: ExportRule;
    /** 0.4.27: the chosen supplier's rule; goes before exportRule. */
    worth?: ExportWorth;
    spots?: ReadonlyMap<string, ReadonlyArray<number | null>>;
  }
): SalderingView {
  let counted = 0;
  let extra = 0;
  let priced = 0;
  let stored = 0;
  let formulaDays = 0;
  // What the kWh fed back were worth after net metering, for the average.
  let expKwh = 0;
  let expEur = 0;
  let ruleKwh = 0;
  let ruleEur = 0;
  const all: number[] = [];
  let from: string | null = null;
  let to: string | null = null;
  for (const d of days) {
    const p = prices.get(d.date) ?? null;
    const { quarters: qs, back } = readQuarters(
      storage,
      keys,
      d.fromS,
      d.toS,
      opts.dark
    );
    const spots = opts.spots?.get(d.date) ?? null;
    const x = opts.worth
      ? (spots?.map((sp, k) =>
          opts.worth!.at(sp, (d.fromS + k * 900) * 1000)
        ) ?? null)
      : opts.exportRule
        ? exportValues(opts.exportRule, spots, opts.exportEur)
        : null;
    const t = energyTotals(qs);
    if (t.quarters < 88) continue;
    counted++;
    if (x !== null) formulaDays++;
    from = from ?? d.date;
    to = d.date;
    stored += t.sunToBatteryKwh;
    let kwh = 0;
    let after = 0; // what it is worth after net metering, €
    let before: number | null = p === null ? null : 0; // and until then
    qs.forEach((q, k) => {
      const e = back[k] ?? (q === null ? 0 : Math.max(0, -q.p1W) * KWH);
      if (q === null && e === 0) return;
      kwh += e;
      after += e * (x?.[k] ?? opts.exportEur);
      const price = p?.[k] ?? null;
      before = before === null || price === null ? null : before + e * price;
    });
    expKwh += kwh;
    expEur += after;
    if (x !== null) {
      ruleKwh += kwh;
      ruleEur += after;
    }
    if (before !== null) {
      extra += before - after;
      priced++;
    }
    for (const v of p ?? []) if (v !== null && Number.isFinite(v)) all.push(v);
  }
  const priceAvg = all.length
    ? all.reduce((s, v) => s + v, 0) / all.length
    : null;
  // Weighted by the kWh fed back; with nothing fed back, the fixed price.
  const exportAvg = expKwh > 0.001 ? expEur / expKwh : opts.exportEur;
  return {
    days: counted,
    from,
    to,
    exportKwh: r2(expKwh),
    extraEur: priced > 0 ? r2(extra) : null,
    extraEurMonth: priced > 0 ? r2((extra / priced) * MONTH_DAYS) : null,
    sunStoredKwh: r2(stored),
    // The stored sun would otherwise have been fed back: worth exportAvg.
    batteryEurMonth:
      counted > 0 && priceAvg !== null
        ? r2(
            ((stored * (priceAvg * opts.rte - exportAvg)) / counted) *
              MONTH_DAYS
          )
        : null,
    exportEur: opts.exportEur,
    priceAvg: priceAvg === null ? null : Math.round(priceAvg * 1000) / 1000,
    endDate: opts.endDate,
    exportFormula:
      formulaDays > 0 && opts.exportRule && !opts.worth
        ? opts.exportRule.text
        : null,
    ...(formulaDays > 0 && opts.worth?.supplier
      ? { exportSupplier: opts.worth.supplier }
      : {}),
    formulaDays,
    exportAvg: counted > 0 ? Math.round(exportAvg * 1000) / 1000 : null,
    ruleAvg:
      ruleKwh > 0.001 ? Math.round((ruleEur / ruleKwh) * 1000) / 1000 : null,
  };
}

/**
 * 0.4.17: "today so far" with the plugs, as "now"
 * has them: the energy each plug used today (Wh, from its quarter values),
 * the biggest (at most 8, from 10 Wh) as their own destination
 * 'house:<name>', each source sharing in proportion, the rest stays
 * 'house'. More plugs than the house (a plug behind another, rounding) are
 * scaled down to the house.
 */
export function splitHouseByPlugs(
  flows: readonly Flow[],
  plugs: ReadonlyArray<{ name: string; wh: number }>
): Flow[] {
  const houseWh = flows
    .filter(f => f.to === 'house')
    .reduce((s, f) => s + f.w, 0);
  const top = [...plugs]
    .filter(p => p.wh >= 10)
    .sort((a, b) => b.wh - a.wh)
    .slice(0, 8);
  if (houseWh <= 0 || top.length === 0) return [...flows];
  const sum = top.reduce((s, p) => s + p.wh, 0);
  const scale = sum > houseWh ? houseWh / sum : 1;
  const out: Flow[] = [];
  for (const f of flows) {
    if (f.to !== 'house') {
      out.push(f);
      continue;
    }
    const share = f.w / houseWh;
    for (const p of top) {
      const w = Math.round(p.wh * scale * share);
      if (w >= 1) out.push({ from: f.from, to: `house:${p.name}`, w });
    }
    const rest = Math.round((houseWh - sum * scale) * share);
    if (rest >= 1) out.push({ from: f.from, to: 'house', w: rest });
  }
  return out;
}

/** The energy (Wh) per signal key from its quarter means, fromS–toS. */
export function plugEnergyWh(
  storage: Storage,
  keys: readonly string[],
  fromS: number,
  toS: number
): Map<string, number> {
  const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const idToKey = new Map<number, string>();
  for (const k of keys) {
    const id = byKey.get(k);
    if (id !== undefined) idToKey.set(id, k);
  }
  const out = new Map<string, number>();
  if (idToKey.size === 0) return out;
  for (const r of storage.readAggregatesFor(
    'quarter',
    [...idToKey.keys()],
    fromS,
    toS
  )) {
    const k = idToKey.get(r.signalId);
    if (k === undefined || r.mean === null || !Number.isFinite(r.mean))
      continue;
    out.set(k, (out.get(k) ?? 0) + Math.max(0, r.mean) * 0.25);
  }
  return out;
}
