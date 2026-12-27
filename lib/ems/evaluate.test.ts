import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, ContextRow, SignalDef } from '../db/types';
import {
  actionCode,
  actionOfCode,
  actionOfPlan,
  costWithoutBattery,
  evaluateDay,
  measuredAction,
  measuredCost,
  planActions,
  simulate,
  splitDiff,
  storeCost,
  STORE_MAX_MISSING,
  type BatteryModel,
  type QuarterData,
  sumSplitKwh,
  SPLIT_KWH_KEYS,
  withSplitKwh,
  type EvalDay,
} from './evaluate';
import { collectDay, evaluationRows } from './evaluate-day';
import { coldModel } from './cold';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

// An ideal battery of 1 kWh, so every number can be checked by hand.
const IDEAL: BatteryModel = {
  capKwh: 1,
  minSoc: 0,
  maxSoc: 1,
  pChgKw: 4,
  pDisKw: 4,
  etaC: 1,
  etaD: 1,
  etaDC: 1,
  ownW: 0,
  coldC: -100,
  coldW: 9999,
  chgTop: [],
};

function q(over: Partial<QuarterData>): QuarterData {
  return {
    t: 0,
    houseW: 0,
    roofW: 0,
    dcW: 0,
    gridKwh: 0,
    price: 0.3,
    exportPrice: 0.3,
    cellT: null,
    actual: null,
    app: null,
    ...over,
  };
}

// Two quarters of 2 000 W house load: cheap (€ 0.20), then dear (€ 0.40).
const DAY: QuarterData[] = [
  q({ t: 0, houseW: 2000, price: 0.2, exportPrice: 0.2, gridKwh: 0.5 }),
  q({ t: 900, houseW: 2000, price: 0.4, exportPrice: 0.4, gridKwh: 0 }),
];

describe('simulate (one quarter at a time, as the planner does)', () => {
  it('self-consumption covers the house until the battery is empty', () => {
    const r = simulate(DAY, 0.5, IDEAL, () => ({ kind: 'SELF' }));
    // 0.5 kWh from the battery in the cheap quarter, 0.5 from the grid at € 0.40.
    expect(r.cost).toBeCloseTo(0.2, 12);
    expect(r.eEnd).toBeCloseTo(0, 12);
  });

  it('holding in the cheap quarter saves the charge for the dear one', () => {
    const plan = [{ kind: 'HOLD' as const }, { kind: 'SELF' as const }];
    const r = simulate(DAY, 0.5, IDEAL, x => plan[x.t / 900]!);
    expect(r.cost).toBeCloseTo(0.5 * 0.2, 12);
    expect(r.eEnd).toBeCloseTo(0, 12);
  });

  it('charging takes from the grid what still fits', () => {
    const plan = [
      { kind: 'CHARGE' as const, w: 2000 },
      { kind: 'SELF' as const },
    ];
    const r = simulate(DAY, 0.5, IDEAL, x => plan[x.t / 900]!);
    // Cheap quarter: house 0.5 + charge 0.5 at € 0.20; dear quarter from the battery.
    expect(r.cost).toBeCloseTo(1.0 * 0.2, 12);
    expect(r.eEnd).toBeCloseTo(0.5, 12);
  });

  it('a surplus goes into the battery on self-consumption, out on hold', () => {
    const sun = [q({ roofW: 2000 })];
    expect(
      simulate(sun, 0.5, IDEAL, () => ({ kind: 'SELF' })).cost
    ).toBeCloseTo(0, 12);
    expect(
      simulate(sun, 0.5, IDEAL, () => ({ kind: 'HOLD' })).cost
    ).toBeCloseTo(-0.5 * 0.3, 12);
  });

  it('DC solar fills the cells first; what does not fit leaves as AC (× 0.95)', () => {
    const dc = [q({ dcW: 2000 })];
    const half = simulate(dc, 0.5, IDEAL, () => ({ kind: 'HOLD' }));
    expect(half.eEnd).toBeCloseTo(1, 12);
    expect(half.cost).toBeCloseTo(0, 12);
    const full = simulate(dc, 1, IDEAL, () => ({ kind: 'HOLD' }));
    expect(full.cost).toBeCloseTo(-0.5 * 0.95 * 0.3, 12);
  });

  it('charges less when cold and near full', () => {
    const cold = { ...IDEAL, capKwh: 10, coldC: 10, coldW: 1600 };
    const r = simulate([q({ cellT: 5 })], 0.1, cold, () => ({
      kind: 'CHARGE',
      w: 2400,
    }));
    expect(r.eEnd).toBeCloseTo(1 + 0.4, 12); // 1 600 W × ¼ h
    // 0.5.6: a limit per temperature goes before it (the learned
    // limit of 0.4.27 is gone; the own lower limit of the cold model stays).
    const own = {
      ...cold,
      coldMap: {
        cells: () => null,
        own: (c: number) => (c < 8 ? 800 : Infinity),
      },
    };
    const at = (cellT: number) =>
      simulate([q({ cellT })], 0.1, own, () => ({ kind: 'CHARGE', w: 2400 }))
        .eEnd;
    expect(at(5)).toBeCloseTo(1 + 0.2, 12);
    expect(at(9)).toBeCloseTo(1 + 0.6, 12);
    const top = { ...IDEAL, capKwh: 10, chgTop: [[0.98, 1200]] as const };
    const t = simulate([q({})], 0.985, top, () => ({
      kind: 'CHARGE',
      w: 2400,
    }));
    expect(t.eEnd).toBeCloseTo(9.85 + 0.15, 12); // room is 0.15 kWh, under 0.3
  });

  it('0.5.5 (review): the cold by Sunpura’s table, per 10 % of charge', () => {
    // 7,2 kWh = 3 packs, charging 91 %, as the plan counts it.
    const base = { ...IDEAL, capKwh: 7.2, pChgKw: 2.4, etaC: 0.91 };
    const kou = { coldC: 10, coldW: 1600, chargeW: 2400, capKwh: 7.2 };
    const m: BatteryModel = {
      ...base,
      coldC: 10,
      coldW: 1600,
      coldMap: coldModel({ ...kou, etaC: 0.91 }),
    };
    const kwh = (model: BatteryModel, cellT: number | null, soc: number) =>
      simulate([q({ cellT })], soc, model, () => ({ kind: 'CHARGE', w: 2400 }))
        .eEnd -
      soc * 7.2;
    // −10…−5 °C from 60 %: 0,05C = 360 W at the cells (was 1 600 W).
    expect(kwh(m, -7, 0.65)).toBeCloseTo(0.36 * 0.25, 9);
    // −5…0 °C at 20–80 %: 0,1C = 720 W at the cells.
    expect(kwh(m, -2, 0.5)).toBeCloseTo(0.72 * 0.25, 9);
    // 0–5 °C from 90 %: 0,1C.
    expect(kwh(m, 3, 0.95)).toBeCloseTo(0.72 * 0.25, 9);
    // 5–10 °C below 20 %: 0,5C; the inverter's 2 400 W is the limit.
    expect(kwh(m, 7, 0.1)).toBeCloseTo(2.4 * 0.91 * 0.25, 9);
    expect(kwh(m, 20, 0.5)).toBeCloseTo(2.4 * 0.91 * 0.25, 9);
    expect(kwh(m, null, 0.5)).toBeCloseTo(2.4 * 0.91 * 0.25, 9);
    // The user's own lower limit (socket side) counts too.
    const own = { ...m, coldMap: coldModel({ ...kou, coldC: 8, coldW: 1000 }) };
    expect(kwh(own, 7, 0.1)).toBeCloseTo(1 * 0.91 * 0.25, 9);
    expect(kwh(own, 9, 0.1)).toBeCloseTo(2.4 * 0.91 * 0.25, 9);
  });

  it('without a battery the DC solar counts through an inverter (96 %)', () => {
    expect(costWithoutBattery([q({ houseW: 2000, dcW: 1000 })])).toBeCloseTo(
      (0.5 - 0.25 * 0.96) * 0.3,
      12
    );
    expect(measuredCost(DAY)).toBeCloseTo(0.5 * 0.2, 12);
  });
});

describe('evaluateDay (net: the end charge valued as the planner does)', () => {
  it('sets the four ways and the meter side by side', () => {
    const day = DAY.map((x, i) => ({
      ...x,
      actual: { kind: 'SELF' as const },
      app: i === 0 ? { kind: 'HOLD' as const } : null,
    }));
    const e = evaluateDay('2026-12-07', day, 50, 0, IDEAL, 'test');
    // Mean price 0.30; the 0.5 kWh used up is worth 0.5 × 1 × 0.30 × 0.9.
    const used = 0.5 * 0.3 * 0.9;
    const r2 = (x: number) => Math.round(x * 100) / 100;
    expect(e.actual).toEqual({ cost: 0.2, net: r2(0.2 + used), socEnd: 0 });
    expect(e.scripts).toBeUndefined();
    expect(e.app).toEqual({ cost: 0.1, net: r2(0.1 + used), socEnd: 0 });
    expect(e.self).toEqual(e.actual);
    expect(e.none).toEqual({ cost: r2(0.5 * 0.2 + 0.5 * 0.4) });
    expect(e.measured).toEqual({ cost: 0.1, net: r2(0.1 + used), socEnd: 0 });
    expect(e.quarters).toBe(2);
    expect(e.planned).toBe(1);
    expect(e.socStart).toBe(50);
    // 0.4.4: 2 × 0.5 kWh house use, mean price € 0.30.
    expect(e.houseKwh).toBe(1);
    expect(e.meanPrice).toBe(0.3);
  });

  it('0.4.4: only self-consumption keeps the backup reserve as the others do', () => {
    const reserve = { ...IDEAL, reserveSoc: 0.3 };
    const e = evaluateDay('2026-12-07', DAY, 50, null, reserve, 'test');
    // From 50 % only 0.2 kWh may go (down to 30 %): 0.5 kWh from the
    // grid at € 0.20 minus 0.2 from the battery, then 0.5 at € 0.40.
    expect(e.self.cost).toBeCloseTo(0.3 * 0.2 + 0.5 * 0.4, 9);
    expect(e.self.socEnd).toBe(30);
    expect(e.reservePct).toBe(30);
    // Without a reserve it runs the battery empty, as before.
    expect(
      evaluateDay('2026-12-07', DAY, 50, null, IDEAL, 't').self.socEnd
    ).toBe(0);
  });
});

describe('splitDiff (0.4.27): where the difference with no battery comes from', () => {
  // Four quarters: two cheap at € 0.20, two dear at € 0.40; the house 400 W.
  const own = 40; // W, 0.01 kWh per quarter
  const quarters = (
    gridKwh: readonly number[],
    over: Partial<QuarterData> = {}
  ): QuarterData[] =>
    gridKwh.map((g, i) => {
      const price = i < 2 ? 0.2 : 0.4;
      return q({
        t: i * 900,
        houseW: 400,
        gridKwh: g,
        price,
        exportPrice: price,
        ...over,
      });
    });
  const add = (s: ReturnType<typeof splitDiff>): number =>
    s.standby + s.loss - s.shift - s.sun;

  it('a day on which the battery only held costs its own use, nothing else', () => {
    const qs = quarters([0.11, 0.11, 0.11, 0.11]);
    // 4 × 0.01 kWh at € 0.30 on average = € 0.012.
    const diff = measuredCost(qs) - costWithoutBattery(qs);
    expect(diff).toBeCloseTo(0.012, 12);
    expect(splitDiff(qs, own, diff)).toEqual({
      standby: 0.01,
      loss: 0,
      shift: 0,
      sun: 0,
    });
  });

  it('charged cheap and given dear: the shift is a gain, the parts add up', () => {
    // 2 × 0.6 kWh in, 2 × 0.48 kWh out (through feed-in at the same price).
    const qs = quarters([0.71, 0.71, -0.37, -0.37]);
    const diff = measuredCost(qs) - costWithoutBattery(qs);
    const s = splitDiff(qs, own, diff);
    // Σa × (mean − price) = 1.2 × 0.1 + 0.96 × 0.1.
    expect(s.shift).toBe(0.22);
    expect(s.standby).toBe(0.01);
    // 0.24 kWh stayed away, at € 0.30 = € 0.072; the loss also takes the
    // cents the other parts were rounded by.
    expect(Math.abs(s.loss - 0.072)).toBeLessThan(0.011);
    expect(s.sun).toBe(0);
    expect(add(s)).toBeCloseTo(Math.round(diff * 100) / 100, 9);
  });

  it('own sun stored instead of fed in counts only when feed-in pays less', () => {
    // 2 000 W of sun, 400 W house: 0.4 kWh over per quarter, half of it kept.
    const sun = (exportPrice: number): QuarterData[] => [
      q({ houseW: 400, roofW: 2000, gridKwh: -0.2, price: 0.3, exportPrice }),
    ];
    const net = splitDiff(sun(0.3), 0, 0.2 * 0.3);
    expect(net.sun).toBe(0);
    const later = splitDiff(sun(0.05), 0, 0.2 * 0.05);
    // 0.2 kWh less fed in × (0.30 − 0.05).
    expect(later.sun).toBe(0.05);
    expect(add(later)).toBeCloseTo(0.01, 9);
  });

  it('is kept with the day, and null without a meter reading at the end', () => {
    const e = evaluateDay('2026-12-07', DAY, 50, 0, IDEAL, 'test');
    expect(e.split).not.toBeNull();
    expect(add(e.split!)).toBeCloseTo(e.measured!.net - e.none.cost, 9);
    // 0.5 kWh given at € 0.40 instead of the mean € 0.30.
    expect(e.split!.shift).toBe(0.05);
    expect(
      evaluateDay('2026-12-07', DAY, 50, null, IDEAL, 'test').split
    ).toBeNull();
  });
});

describe('the kWh behind the split (0.7.0)', () => {
  // A day of 96 quarters, cheap at night; 3 kW in for two hours, 1,5 kW out
  // for three; the socket takes 37 W always; 90 % each way.
  const m: BatteryModel = {
    ...IDEAL,
    ...{ capKwh: 10, etaC: 0.9, etaD: 0.9, ownW: 37, reserveSoc: 0.1 },
  };
  const day = (seed: number): QuarterData[] =>
    Array.from({ length: 96 }, (_, i) => {
      const w = i >= 8 && i < 16 ? 3000 : i >= 68 && i < 80 ? -1500 : 0;
      const price = 0.24 + (((i + seed) * 7) % 13) / 100 + (i > 60 ? 0.1 : 0);
      const house = 300 + ((i * seed * 31) % 400);
      return q({
        t: i * 900,
        houseW: house,
        gridKwh: ((house + 37 + w) * 0.25) / 1000,
        price,
        exportPrice: price,
      });
    });
  const worked = (seed: number, end: number): EvalDay =>
    evaluateDay('2026-12-07', day(seed), 20, end, m, 't', null, {
      nextP: 0.4,
    });

  it('kWh × price gives the amount, for each part', () => {
    const qs = day(3);
    const mean = qs.reduce((t, x) => t + x.price, 0) / 96;
    // 6 kWh in, 4,5 out; at the end 4 points more (0,4 kWh in the cells).
    const s = worked(3, 24).split!;
    const k = s.kwh!;
    expect(k.standbyKwh).toBeCloseTo(0.037 * 24, 4);
    expect(k.inKwh).toBeCloseTo(6, 4);
    expect(k.outKwh).toBeCloseTo(4.5, 4);
    expect(k.lossKwh).toBeCloseTo(6 - 4.5 - 0.4 * 0.9 * 0.9, 4);
    expect(k.sunKwh).toBe(0);
    expect(Math.abs(k.standbyKwh * mean - s.standby)).toBeLessThan(0.0051);
    // Loss takes the cents the others were rounded by.
    expect(Math.abs(k.lossKwh * mean - s.loss)).toBeLessThan(0.021);
    expect(Math.abs(k.lossEur - k.lossKwh * mean)).toBeLessThan(0.0002);
    expect(Math.abs(k.inEur + k.outEur + k.aheadEur - s.shift)).toBeLessThan(
      0.0052
    );
    // What it is worth more tomorrow: 14 points above the reserve.
    expect(k.aheadEur).toBeCloseTo(1.4 * 0.9 * 0.9 * (0.4 - mean), 4);
  });

  it('days together: every number added up, none when a day has none', () => {
    const [a, b] = [worked(3, 24).split!, worked(5, 30).split!];
    const sum = sumSplitKwh([a, b])!;
    for (const k of SPLIT_KWH_KEYS) {
      expect(sum[k]).toBeCloseTo(a.kwh![k] + b.kwh![k], 4);
    }
    expect(sumSplitKwh([a, { ...b, kwh: null }])).toBeNull();
    expect(sumSplitKwh([a, null])).toBeNull();
    expect(sumSplitKwh([])).toBeNull();
  });

  it('a day of before gets the kWh only when no amount changes', () => {
    const now = worked(3, 24);
    const { kwh, ...split } = now.split!;
    const old: EvalDay = { ...now, split };
    expect(withSplitKwh(old, now)).toEqual(now);
    expect(kwh).toBeDefined();
    const other = worked(3, 30);
    expect(withSplitKwh(old, other)).toEqual({
      ...old,
      split: { ...split, kwh: null },
    });
    expect(withSplitKwh({ ...old, split: null }, now).split).toBeNull();
  });
});

describe('storeCost (0.4.4): what a kWh out of the battery cost', () => {
  const lossy: BatteryModel = {
    ...IDEAL,
    capKwh: 10,
    etaC: 0.9,
    etaD: 0.9,
    ownW: 40,
  };

  it('charged cheap at night, given back when dear: cost against value', () => {
    // 2 quarters charging 2 000 W at € 0.30 (state 20 → 29 %), 2 quarters
    // giving 1 600 W when the power costs € 0.50 (29 → 20 %).
    const qs = [
      q({ t: 0, price: 0.3, batW: 2000, socEnd: 24.5 }),
      q({ t: 900, price: 0.3, batW: 2000, socEnd: 29 }),
      q({ t: 1800, price: 0.5, batW: -1600, socEnd: 24.5 }),
      q({ t: 2700, price: 0.5, batW: -1600, socEnd: 20 }),
    ];
    const s = storeCost(qs, lossy, 20, 0.4)!;
    expect(s.outKwh).toBe(0.8);
    // The 2 kWh at the start were valued at € 0.40 ÷ 0.9; 1 kWh bought at
    // € 0.30 (0.9 kWh stored). Out went 0.9 of the 2.9 kWh in the cells.
    const startCost = (2 * 0.4) / 0.9;
    const share = 0.9 / 2.9;
    expect(s.costPerKwh).toBeCloseTo(
      Math.round((((startCost + 1 * 0.3) * share) / 0.8) * 1000) / 1000,
      9
    );
    expect(s.valuePerKwh).toBe(0.5);
    // What stays in the cells keeps its cost, for the next day.
    expect(s.endKwh).toBe(2);
    expect(s.endCostEur).toBeCloseTo((startCost + 0.3) * (1 - share), 4);
  });

  it('stand-by costs money but stores nothing; solar on the battery comes free', () => {
    const idle = [q({ price: 0.4, batW: 40, socEnd: 50 })];
    const s = storeCost(idle, lossy, 50, 0.4, { endKwh: 5, endCostEur: 2 })!;
    expect(s.endKwh).toBe(5);
    expect(s.endCostEur).toBeCloseTo(2 + 0.01 * 0.4, 6);
    const sun = [q({ price: 0.4, batW: 0, dcW: 400, socEnd: 51 })];
    const t = storeCost(sun, lossy, 50, 0.4, { endKwh: 5, endCostEur: 2 })!;
    expect(t.endKwh).toBe(5.1);
    expect(t.endCostEur).toBeCloseTo(2, 6);
  });

  it('needs the measured battery side, but takes a few gaps (0.4.7)', () => {
    // A restart of the app leaves a quarter without a socket reading: the
    // day still gets its figure; the energy follows the state of charge.
    const gap = [
      q({ t: 0, price: 0.3, batW: 2000, socEnd: 24.5 }),
      q({ t: 900, price: 0.3, socEnd: 29 }),
      q({ t: 1800, price: 0.5, batW: -1600, socEnd: 24.5 }),
    ];
    const s = storeCost(gap, lossy, 20, 0.4)!;
    expect(s.outKwh).toBe(0.4);
    expect(s.costPerKwh).not.toBeNull();
    expect(s.endKwh).toBe(2.45);
    // More than two hours without the battery side: no figure.
    const many = Array.from({ length: STORE_MAX_MISSING + 1 }, (_, i) =>
      q({ t: i * 900 })
    );
    expect(storeCost(many, lossy, 50, 0.4)).toBeNull();
    expect(storeCost([], lossy, 50, 0.4)).toBeNull();
  });
});

describe('what the battery really did, from the meters (0.4.19)', () => {
  const m = (
    batW: number,
    houseW: number,
    roofW = 0,
    gridKwh = 0,
    socEnd: number | null = 50
  ) => measuredAction({ batW, houseW, roofW, gridKwh, socEnd }, 37, 30);
  it('charging beyond the roof surplus is charging from the grid', () => {
    // The night of 13-12: socket 2 451 W, house 300 W, no sun.
    expect(m(2451, 300)).toEqual({ kind: 'CHARGE', w: 2400 });
    // Midday: 900 W into the battery while the roof has 1 000 W spare.
    expect(m(937, 400, 1400)).toEqual({ kind: 'SELF' });
    // 1 500 W in while only 600 W is spare: from the grid too.
    expect(m(1537, 400, 1000)).toEqual({ kind: 'CHARGE', w: 1500 });
  });
  it('giving to the house is self-consumption; more, to the grid, is discharging', () => {
    expect(m(-480, 500, 0, 0.005)).toEqual({ kind: 'SELF' });
    expect(m(-1100, 300, 0, -0.2)).toEqual({ kind: 'DISCHARGE', w: 1100 });
  });
  it('standing still while the house takes from the grid is holding, unless empty', () => {
    expect(m(37, 600)).toEqual({ kind: 'HOLD' });
    expect(m(37, 600, 0, 0.15, 31)).toEqual({ kind: 'SELF' }); // at the reserve
    expect(m(37, 100)).toEqual({ kind: 'SELF' }); // nothing to give
    expect(
      measuredAction(
        { houseW: 500, roofW: 0, gridKwh: 0.1, socEnd: 50 },
        37,
        30
      )
    ).toBeNull();
  });
  it('writes and reads an action as a short code', () => {
    for (const x of [
      { kind: 'SELF' as const },
      { kind: 'HOLD' as const },
      { kind: 'CHARGE' as const, w: 1200 },
      { kind: 'DISCHARGE' as const, w: 800 },
    ]) {
      expect(actionOfCode(actionCode(x))).toEqual(x);
    }
    expect(actionCode({ kind: 'CHARGE', w: 1200 })).toBe('G1200');
  });
});

describe('actions from the records', () => {
  it('reads the plan action and the first run of each quarter', () => {
    expect(actionOfPlan('G1800')).toEqual({ kind: 'CHARGE', w: 1800 });
    expect(actionOfPlan('HOLD')).toEqual({ kind: 'HOLD' });
    expect(actionOfPlan('SELF')).toEqual({ kind: 'SELF' });
    const run = (ts: number, value: string): ContextRow => ({
      ts,
      source: 'ems:shadow',
      key: 'run',
      value,
    });
    const m = planActions([
      run(990, JSON.stringify({ a0: 'G600' })),
      run(1290, JSON.stringify({ a0: 'HOLD' })), // same quarter: later run
      run(1890, JSON.stringify({ a0: 'G2400', safe: 'SoC onbekend' })),
      run(2790, '{broken'),
    ]);
    expect(m.get(900)).toEqual({ kind: 'CHARGE', w: 600 });
    expect(m.get(1800)).toEqual({ kind: 'SELF' });
    expect(m.has(2700)).toBe(false);
    // 0.4.27: held back by the group: what it really had.
    const held = planActions([
      run(990, JSON.stringify({ a0: 'G2400', w0: 1100 })),
      run(1890, JSON.stringify({ a0: 'HOLD', w0: 1100 })),
      run(2790, JSON.stringify({ a0: 'G2400', w0: 0 })),
    ]);
    expect(held.get(900)).toEqual({ kind: 'CHARGE', w: 1100 });
    expect(held.get(1800)).toEqual({ kind: 'HOLD' });
    expect(held.get(2700)).toEqual({ kind: 'CHARGE', w: 0 });
  });
});

// --- one day out of the database -------------------------------------------

function signal(key: string, kind: 'gauge' | 'counter' = 'gauge'): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: null,
    kind,
  };
}

function agg(
  signalId: number,
  ts: number,
  mean: number,
  extra: Partial<Aggregate> = {}
): Aggregate {
  return {
    signalId,
    ts,
    n: 15,
    mean,
    min: mean,
    max: mean,
    first: mean,
    last: mean,
    delta: null,
    rise: null,
    ...extra,
  };
}

describe('collectDay', () => {
  const DAY0 = Date.parse('2026-12-03T23:00:00Z') / 1000; // 04-12 00:00 local

  it('builds each quarter from the meters, the prices and both sides’ actions', () => {
    const s = new SqliteStorage(sqlite, null);
    const id = (k: string, kind?: 'counter') =>
      s.ensureSignal(signal(k, kind), DAY0);
    const p1 = id('p1/measure_power');
    const pv = id('pv/measure_power');
    const sock = id('sock/measure_power');
    const dc = id('pvdc/measure_power');
    const soc = id('bat/measure_battery');
    const sp = id('bat/target_power');
    const temp = id('t/measure_temperature');
    s.writeAggregates('quarter', [
      agg(p1, DAY0, 1500),
      agg(pv, DAY0, 0),
      agg(sock, DAY0, 1237), // charging 1 200 W + 37 W own use
      agg(dc, DAY0, 0),
      agg(soc, DAY0, 40, { first: 40, last: 44 }),
      agg(sp, DAY0, 1200),
      agg(temp, DAY0, 8.3),
      agg(p1, DAY0 + 900, -100),
      agg(pv, DAY0 + 900, 600),
      agg(sock, DAY0 + 900, 37),
      agg(dc, DAY0 + 900, 250),
      agg(soc, DAY0 + 900, 44, { first: 44, last: 45 }),
      agg(sp, DAY0 + 900, 0),
      // A quarter with a roof glitch is left out.
      agg(p1, DAY0 + 1800, 0),
      agg(pv, DAY0 + 1800, 25000),
      agg(sock, DAY0 + 1800, 37),
    ]);
    s.writeContext([
      {
        ts: DAY0 - 600,
        source: 'device:bat',
        key: 'target_power_mode',
        value: 'homey',
      },
    ]);
    const runs: ContextRow[] = [
      {
        ts: DAY0 + 90,
        source: 'ems:shadow',
        key: 'run',
        value: '{"a0":"HOLD"}',
      },
    ];
    const prices = new Map([
      [DAY0, 0.4],
      [DAY0 + 900, 0.5],
      [DAY0 + 1800, 0.5],
    ]);
    const day = collectDay(
      s,
      {
        learn: {
          gridPower: 'p1/measure_power',
          consumed: null,
          returned: null,
          pvAc: ['pv/measure_power'],
          batteryAc: ['sock/measure_power'],
        },
        dc: ['pvdc/measure_power'],
        batteryId: 'bat',
        temp: 't/measure_temperature',
      },
      DAY0,
      DAY0 + 86400,
      t => prices.get(t) ?? null,
      (_t, p) => p,
      runs
    );
    expect(day.socStart).toBe(40);
    expect(day.socEnd).toBe(45);
    expect(day.qs).toEqual([
      {
        t: DAY0,
        houseW: 1500 + 0 - 1237, // P1 + roof − socket
        roofW: 0,
        dcW: 0,
        gridKwh: (1500 * 0.25) / 1000,
        // 0.6.9: taken and returned apart as well.
        takenKwh: 0.375,
        backKwh: 0,
        price: 0.4,
        exportPrice: 0.4,
        cellT: 8,
        actual: { kind: 'CHARGE', w: 1200 },
        app: { kind: 'HOLD' },
        batW: 1237,
        socEnd: 44,
      },
      {
        t: DAY0 + 900,
        houseW: -100 + 600 - 37,
        roofW: 600,
        dcW: 250,
        gridKwh: (-100 * 0.25) / 1000,
        takenKwh: 0,
        backKwh: 0.025,
        price: 0.5,
        exportPrice: 0.5,
        cellT: null,
        // 0.4.19: from the meters: standing still with sun to spare.
        actual: { kind: 'SELF' },
        app: null,
        batW: 37,
        socEnd: 45,
      },
    ]);
  });

  // Until 0.7.1 the charge was only recorded with a tick. From the update on it
  // always is, so in the middle of a day: with 14 % of 22:31 as "the start" that
  // day was € 0,33 too cheap, the first amount this user ever saw.
  it('0.7.1: the charge is recorded from somewhere in the day on: no start is known', () => {
    const dayOf = (sinceS: number) => {
      const s = new SqliteStorage(sqlite, null);
      const p1 = s.ensureSignal(signal('p1/measure_power'), DAY0 - 86400);
      const sock = s.ensureSignal(signal('sock/measure_power'), DAY0 - 86400);
      const soc = s.ensureSignal(signal('bat/measure_battery'), sinceS);
      const rows = [];
      for (let q = 0; q < 96; q++) {
        const t = DAY0 + q * 900;
        rows.push(agg(p1, t, 500), agg(sock, t, 37));
        if (t + 900 > sinceS) {
          rows.push(agg(soc, t, 60, { first: 60 - q / 4, last: 60 - q / 4 }));
        }
      }
      s.writeAggregates('quarter', rows);
      return collectDay(
        s,
        {
          learn: {
            gridPower: 'p1/measure_power',
            consumed: null,
            returned: null,
            pvAc: [],
            batteryAc: ['sock/measure_power'],
          },
          dc: [],
          batteryId: 'bat',
          temp: null,
        },
        DAY0,
        DAY0 + 86400,
        () => 0.3,
        (_t, p) => p,
        []
      );
    };
    const late = dayOf(DAY0 + 22.5 * 3600);
    expect(late.qs).toHaveLength(96);
    expect(late.socStart).toBeNull();
    // Recorded for longer, or from the first minutes that count: as before.
    expect(dayOf(DAY0 - 86400).socStart).toBe(60);
    expect(dayOf(DAY0 + 4 * 60).socStart).toBe(60);
  });

  // The battery itself was away in the first hours: that is no new recording.
  it('0.7.1: a battery that gave no charge for a while is judged as before', () => {
    const s = new SqliteStorage(sqlite, null);
    const p1 = s.ensureSignal(signal('p1/measure_power'), DAY0 - 86400);
    const sock = s.ensureSignal(signal('sock/measure_power'), DAY0 - 86400);
    const soc = s.ensureSignal(signal('bat/measure_battery'), DAY0 - 86400);
    s.writeAggregates('quarter', [
      agg(p1, DAY0, 500),
      agg(sock, DAY0, 37),
      agg(p1, DAY0 + 4 * 3600, 500),
      agg(sock, DAY0 + 4 * 3600, 37),
      agg(soc, DAY0 + 4 * 3600, 52, { first: 52, last: 51 }),
    ]);
    const day = collectDay(
      s,
      {
        learn: {
          gridPower: 'p1/measure_power',
          consumed: null,
          returned: null,
          pvAc: [],
          batteryAc: ['sock/measure_power'],
        },
        dc: [],
        batteryId: 'bat',
        temp: null,
      },
      DAY0,
      DAY0 + 86400,
      () => 0.3,
      (_t, p) => p,
      []
    );
    expect([day.socStart, day.socEnd]).toEqual([52, 51]);
  });

  it('0.4.19: takes what the battery did from the meters, not from write events', () => {
    const s = new SqliteStorage(sqlite, null);
    const id = (k: string) => s.ensureSignal(signal(k), DAY0);
    const p1 = id('p1/measure_power');
    const pv = id('pv/measure_power');
    const sock = id('sock/measure_power');
    s.writeAggregates('quarter', [
      agg(p1, DAY0, 500),
      agg(pv, DAY0, 0),
      agg(sock, DAY0, 37),
      agg(p1, DAY0 + 900, 500),
      agg(pv, DAY0 + 900, 0),
      agg(sock, DAY0 + 900, 37),
    ]);
    s.writeEvent({
      ts: DAY0 - 7200,
      kind: 'write',
      text: 'battery_control(idle, 0W): ok in 3000 ms',
    });
    s.writeEvent({
      ts: DAY0 + 900 + 70,
      kind: 'write',
      text: 'battery_control(charge, 2400W): ok in 3000 ms',
    });
    const day = collectDay(
      s,
      {
        learn: {
          gridPower: 'p1/measure_power',
          consumed: null,
          returned: null,
          pvAc: ['pv/measure_power'],
          batteryAc: ['sock/measure_power'],
        },
        dc: [],
        batteryId: 'bat',
        temp: null,
      },
      DAY0,
      DAY0 + 86400,
      () => 0.3,
      (_t, p) => p,
      []
    );
    // Standing still while the house takes 500 W: hold, whatever was written.
    expect(day.qs.map(x => x.actual)).toEqual([
      { kind: 'HOLD' },
      { kind: 'HOLD' },
    ]);
  });

  it('keeps the latest evaluation per date, newest date first', () => {
    const row = (ts: number, date: string, v: number): ContextRow => ({
      ts,
      source: 'ems:eval',
      key: 'day',
      value: JSON.stringify({ date, v }),
    });
    expect(
      evaluationRows([
        row(10, '2026-12-05', 1),
        row(20, '2026-12-06', 1),
        row(30, '2026-12-05', 2),
      ])
    ).toEqual([
      { date: '2026-12-06', v: 1 },
      { date: '2026-12-05', v: 2 },
    ]);
  });
});
