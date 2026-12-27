import { describe, expect, it } from 'vitest';
import {
  evaluateDay as evaluateDay055,
  simulate as simulate055,
} from '../../test/frozen/evaluate-055';
import { chargeCapsW, dischargeCapsW, socBand } from './cell-map';
import { coldModel } from './cold';
import {
  EVAL_VERSION,
  endWorth,
  evaluateDay,
  modelKey,
  simulate,
  takeKwh,
  type Action,
  type BatteryModel,
  type QuarterData,
} from './evaluate';
import { planB, PLAN_B_CONFIG, type PlannerInput } from './planner';

/**
 * 0.5.6: in the cold the day comparison follows the charge inside a
 * quarter and also limits what the cells give, as the planner does.
 * `test/frozen/evaluate-055.ts` is the day model of 0.5.5 (commit a7ad0a0),
 * unchanged but for its import paths: where Sunpura's table limits nothing
 * old and new must give the same day.
 */

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const B = PLAN_B_CONFIG.battery;
const CHG_TOP = PLAN_B_CONFIG.chgTop ?? [];

/** The model as the service makes it, for a number of packs of 2.4 kWh. */
function model(packs: number, pDisKw = 0.8): BatteryModel {
  const capKwh = packs * 2.4;
  return {
    ...B,
    capKwh,
    pDisKw,
    reserveSoc: 0.3,
    coldC: 10,
    coldW: 1600,
    chgTop: CHG_TOP,
    coldMap: coldModel({
      coldC: 10,
      coldW: 1600,
      chargeW: B.pChgKw * 1000,
      capKwh,
      etaC: B.etaC,
      etaD: B.etaD,
      dischargeW: pDisKw * 1000,
    }),
  };
}

const T0 = Date.parse('2026-12-07T23:00:00Z') / 1000;
const ACTIONS: readonly Action[] = [
  { kind: 'SELF' },
  { kind: 'HOLD' },
  { kind: 'CHARGE', w: 2400 },
  { kind: 'CHARGE', w: 1200 },
  { kind: 'DISCHARGE', w: 800 },
];

function randomDay(seed: number, cellT: (i: number) => number | null) {
  const r = rng(seed);
  const pick = (): Action => ACTIONS[Math.floor(r() * ACTIONS.length)]!;
  const qs: QuarterData[] = Array.from({ length: 96 }, (_, i) => ({
    t: T0 + i * 900,
    houseW: 150 + Math.round(r() * 1500),
    roofW: i > 36 && i < 60 ? Math.round(r() * 2500) : 0,
    dcW: i > 40 && i < 56 ? Math.round(r() * 400) : 0,
    gridKwh: (r() - 0.3) * 0.4,
    price: 0.15 + r() * 0.35,
    exportPrice: 0.05 + r() * 0.2,
    cellT: cellT(i),
    actual: pick(),
    app: pick(),
  }));
  return { qs, soc: 10 + Math.round(r() * 85) };
}

/** The app's plan by the model of 0.5.5, with the reserve (0.6.9). */
function app055(qs: QuarterData[], soc: number, m: BatteryModel) {
  const r = simulate055(qs, soc / 100, m, q => q.app, 0.3);
  const cents = (x: number): number => Math.round(x * 100) / 100;
  return {
    cost: cents(r.cost),
    net: cents(r.cost - endWorth(qs, soc, m)(r.eEnd)),
    socEnd: Math.round((r.eEnd / m.capKwh) * 1000) / 10,
  };
}

describe('where the table limits nothing: the day of 0.5.5', () => {
  it('EVAL_VERSION is 9', () => {
    expect(EVAL_VERSION).toBe(9);
  });

  it('warm cells, no temperature, or a model without the table: equal but for the version', () => {
    const cases: Array<[BatteryModel, (i: number) => number | null]> = [
      [model(3), () => 20],
      [model(3), () => null],
      [model(3), i => (i % 3 === 0 ? null : 15 + (i % 10))],
      [model(1, 1.1), () => 25],
      // Before 0.5.5: the settings of group Kou, also in the cold.
      [{ ...model(3), coldMap: undefined }, i => (i < 40 ? 4 : 12)],
    ];
    cases.forEach(([m, cellT], k) => {
      for (let seed = 0; seed < 10; seed++) {
        const { qs, soc } = randomDay(100 * k + seed, cellT);
        // 0.6.9: without the price of the next day the charge counts as it
        // did; new are what it counted at, the settings, and the reserve
        // that the plan of the app keeps too.
        const { dayP, nextP, key, app, split, ...now } = evaluateDay(
          '2026-12-08',
          qs,
          soc,
          soc + 1,
          m,
          'x'
        );
        const then = evaluateDay055('2026-12-08', qs, soc, soc + 1, m, 'x');
        expect(then.v).toBe(7);
        // 0.7.0: beside the same amounts, the kWh behind them.
        const { kwh, ...eur } = split!;
        expect(kwh).toBeDefined();
        expect(
          { ...now, split: eur, app: then.app, v: 7 },
          `case ${k}, seed ${seed}`
        ).toEqual(then);
        expect(app).toEqual(app055(qs, soc, m));
        expect(dayP).toBeCloseTo(then.meanPrice!, 4);
        expect([nextP, key]).toEqual([null, modelKey(m)]);
      }
    });
  });

  it('the own lower limit alone (no table at that temperature): as before', () => {
    const base = model(3);
    const m: BatteryModel = {
      ...base,
      coldMap: { ...base.coldMap!, own: c => (c < 18 ? 700 : Infinity) },
    };
    for (let seed = 0; seed < 10; seed++) {
      const { qs, soc } = randomDay(seed, i => (i < 48 ? 16 : 22));
      const now = simulate(qs, soc / 100, m, q => q.app, 0.3);
      const then = simulate055(qs, soc / 100, m, q => q.app, 0.3);
      expect(now).toEqual(then);
    }
  });
});

describe('cold days: the limit follows the charge inside the quarter', () => {
  it('no quarter puts more into the cells than the table allows at the charge reached', () => {
    const m = model(3);
    let limited = 0;
    for (let seed = 0; seed < 40; seed++) {
      const r = rng(seed);
      const cellC = [-12, -7, -2, 3, 7][seed % 5]!;
      const caps = chargeCapsW(cellC, 3);
      const e0 = (0.1 + r() * 0.85) * m.capKwh;
      const q: QuarterData = {
        ...randomDay(seed, () => cellC).qs[0]!,
        dcW: 0,
        roofW: 0,
        houseW: 300,
      };
      const act: Action = { kind: 'CHARGE', w: 2400 };
      const now = simulate([q], e0 / m.capKwh, m, () => act).eEnd - e0;
      const then = simulate055([q], e0 / m.capKwh, m, () => act).eEnd - e0;
      const k0 = socBand((e0 / m.capKwh) * 100 + 1e-6);
      // Never more than the band it starts in allows for a whole quarter.
      expect(now).toBeLessThanOrEqual((caps[k0]! * 0.25) / 1000 + 1e-9);
      // What it gained above each edge it crossed: at most what the band
      // above that edge allows.
      for (let k = k0 + 1; k < 10; k++) {
        const edge = (m.capKwh * k) / 10;
        if (e0 + now > edge + 1e-9) {
          expect(e0 + now - edge).toBeLessThanOrEqual(
            (caps[k]! * 0.25) / 1000 + 1e-9
          );
        }
      }
      // Never more than 0.5.5 took (the table never allows more higher up
      // in these rows), sometimes less.
      expect(now).toBeLessThanOrEqual(then + 1e-9);
      if (now < then - 1e-6) limited++;
    }
    expect(limited).toBeGreaterThan(0);
  });

  it('a whole cold day differs from 0.5.5 by a few cents at most', () => {
    const m = model(3);
    let moved = 0;
    for (let seed = 0; seed < 20; seed++) {
      const day = randomDay(seed, i => (i < 40 ? 2 : i < 70 ? 7 : -3));
      const soc = day.soc;
      // A day as it goes: charging in the cheap hours of the night, the
      // house fed for the rest (random actions all day in the cold differ
      // by up to 6 cents).
      const steer = (i: number, w: number): Action =>
        i >= 8 && i < 24 ? { kind: 'CHARGE', w } : { kind: 'SELF' };
      const qs = day.qs.map((q, i) => ({
        ...q,
        actual: steer(i, 2400),
        app: steer(i, 1200),
      }));
      const now = evaluateDay('2026-12-08', qs, soc, soc, m, 'x');
      const then = evaluateDay055('2026-12-08', qs, soc, soc, m, 'x');
      const old = { ...then, app: app055(qs, soc, m) };
      for (const way of ['actual', 'app', 'self'] as const) {
        const diff = Math.abs(now[way]!.net - old[way]!.net);
        expect(diff, `${way}, seed ${seed}`).toBeLessThanOrEqual(0.05);
        if (diff > 0) moved++;
      }
      // What does not touch the battery model stays.
      expect(now.none).toEqual(then.none);
      expect(now.measured).toEqual(then.measured);
      expect(now.store).toEqual(then.store);
    }
    expect(moved).toBeGreaterThan(0);
  });

  it('takeKwh by hand: 7 °C, three packs, a quarter that starts at 28 %', () => {
    const m = model(3);
    const caps = chargeCapsW(7, 3);
    const e0 = 0.28 * 7.2;
    const edge = 0.3 * 7.2;
    // Up to 30 % at the limit of the band 20–30 %, the rest of the quarter
    // at the limit of 30–40 % (W at the socket, at most the inverter's).
    const p1 = Math.min(2400, caps[2]! / B.etaC);
    const p2 = Math.min(2400, caps[3]! / B.etaC);
    const t1 = ((edge - e0) * 1000) / (p1 * B.etaC);
    expect(t1).toBeLessThan(0.25); // the edge is reached inside the quarter
    const byHand = (p1 * t1 + p2 * (0.25 - t1)) / 1000;
    expect(takeKwh(m, e0, 7, 0.6)).toBeCloseTo(byHand, 9);
    // 0.5.5 took the limit at the start for the whole quarter.
    const q = { ...randomDay(1, () => 7).qs[0]!, dcW: 0 };
    const act: Action = { kind: 'CHARGE', w: 2400 };
    const old = simulate055([q], 0.28, m, () => act).eEnd - e0;
    expect(old).toBeCloseTo((p1 * 0.25 * B.etaC) / 1000, 9);
    const now = simulate([q], 0.28, m, () => act).eEnd - e0;
    expect(now).toBeCloseTo(byHand * B.etaC, 9);
    if (p2 < p1) expect(old - now).toBeGreaterThan(0.01);
    // Asked for less than the limit: what was asked; nothing asked: nothing.
    expect(takeKwh(m, e0, 7, 0.05)).toBeCloseTo(0.05, 12);
    expect(takeKwh(m, e0, 7, 0)).toBe(0);
    // Never past the upper limit, and near full the steps of `chgTop`.
    expect(takeKwh(m, 7.2, 7, 0.6)).toBe(0);
    const room = takeKwh({ ...m, chgTop: [] }, 7.1, 20, 0.6);
    expect(room).toBeCloseTo(0.1 / B.etaC, 9);
    const top = takeKwh(m, 0.985 * 7.2, 20, 0.6);
    const [[f1, w1], [f2, w2]] = CHG_TOP as [
      [number, number],
      [number, number],
    ];
    expect(f1).toBe(0.98);
    const tTop = ((f2 - 0.985) * 7.2 * 1000) / (w1 * B.etaC);
    expect(top).toBeCloseTo(
      (w1 * Math.min(0.25, tTop) + w2 * Math.max(0, 0.25 - tTop)) / 1000,
      9
    );
  });

  it('the cells give less in the cold: one pack, −5 °C, 1 500 W', () => {
    // At 1 100 W the table is within the margin of 50 W: no limit then.
    expect(model(1, 1.1).coldMap!.out!(-5)).toBeNull();
    const m = model(1, 1.5);
    const caps = dischargeCapsW(-5, 1);
    const out = m.coldMap!.out!(-5);
    // The table limits this battery at this temperature.
    expect(out).not.toBeNull();
    const q: QuarterData = {
      ...randomDay(1, () => -5).qs[0]!,
      houseW: 3000,
      roofW: 0,
      dcW: 0,
    };
    for (const soc of [0.95, 0.55, 0.35, 0.15]) {
      const e0 = soc * 2.4;
      const low = Math.max(0.24, e0 - (1.5 * 0.25) / B.etaD);
      const w = Math.min(
        caps[socBand(soc * 100 + 1e-6)]!,
        caps[socBand((low / 2.4) * 100 + 1e-6)]!
      );
      const most = Math.min(
        1.5 * 0.25,
        (w * B.etaD * 0.25) / 1000,
        (e0 - 0.24) * B.etaD
      );
      for (const act of [
        { kind: 'SELF' },
        { kind: 'DISCHARGE', w: 1500 },
      ] as Action[]) {
        const now = simulate([q], soc, m, () => act);
        expect((e0 - now.eEnd) * B.etaD).toBeCloseTo(most, 9);
        const then = simulate055([q], soc, m, () => act);
        expect(e0 - now.eEnd).toBeLessThanOrEqual(e0 - then.eEnd + 1e-12);
      }
    }
    // Warm, or three packs at 800 W: no limit, as 0.5.5.
    expect(m.coldMap!.out!(20)).toBeNull();
    expect(model(3).coldMap!.out!(20)).toBeNull();
  });
});

describe('agreement with the planner', () => {
  const profile = {
    werkdag: Array<number>(96).fill(0),
    weekend: Array<number>(96).fill(0),
  };

  it('one quarter of charging: the same charge at the end, any temperature and charge', () => {
    const m = model(3);
    const config = {
      ...PLAN_B_CONFIG,
      battery: { ...B, capKwh: 7.2, pDisKw: 0.8 },
    };
    let limited = 0;
    for (let seed = 0; seed < 60; seed++) {
      const r = rng(seed);
      const cellC = Math.round((-14 + r() * 30) * 10) / 10;
      const soc = Math.round((10 + r() * 88) * 100) / 100;
      const w = [1200, 2400][seed % 2]!;
      const cells = m.coldMap!.cells(cellC);
      if (cells !== null) limited++;
      const input: PlannerInput = {
        nowMs: T0 * 1000,
        prices: Array<number>(8).fill(0.3),
        roofW: Array<number>(8).fill(0),
        dcW: Array<number>(8).fill(0),
        profile,
        socPct: soc,
        socAgeMs: 0,
        houseNowW: null,
        devMinSocPct: 10,
        constraints: [{ kind: 'charge', w }, ...Array(7).fill(null)],
        ...(cells === null
          ? {}
          : { coldCellW: Array<readonly number[]>(8).fill(cells) }),
      };
      const plan = planB(input, config);
      expect(plan.safe).toBe(false);
      expect(plan.rows[0]!.a).toBe(`G${w}`);
      const q: QuarterData = {
        t: T0,
        houseW: 0,
        roofW: 0,
        dcW: 0,
        gridKwh: 0,
        price: 0.3,
        exportPrice: 0.3,
        cellT: cellC,
        actual: null,
        app: null,
      };
      const sim = simulate([q], soc / 100, m, () => ({ kind: 'CHARGE', w }));
      // The plan gives its charge in % with two decimals.
      expect(
        Math.abs(plan.rows[0]!.soc - (sim.eEnd / 7.2) * 100),
        `${cellC} °C, ${soc} %, ${w} W`
      ).toBeLessThanOrEqual(0.0051);
    }
    expect(limited).toBeGreaterThan(10);
  });

  it('one quarter of feeding the house in the cold: the same charge at the end', () => {
    const m = { ...model(1, 1.5), reserveSoc: 0.1 };
    const config = {
      ...PLAN_B_CONFIG,
      noodSoc: 0.1,
      battery: { ...B, capKwh: 2.4, pDisKw: 1.5 },
    };
    let limited = 0;
    for (let seed = 0; seed < 60; seed++) {
      const r = rng(500 + seed);
      const cellC = Math.round((-14 + r() * 30) * 10) / 10;
      const soc = Math.round((12 + r() * 88) * 100) / 100;
      const out = m.coldMap!.out!(cellC);
      if (out !== null) limited++;
      const input: PlannerInput = {
        nowMs: T0 * 1000,
        prices: Array<number>(8).fill(0.3),
        roofW: Array<number>(8).fill(0),
        dcW: Array<number>(8).fill(0),
        profile,
        extraLoadW: Array<number>(8).fill(3000),
        socPct: soc,
        socAgeMs: 0,
        houseNowW: null,
        devMinSocPct: 10,
        constraints: Array(8).fill({ kind: 'strategy', strategy: 'self' }),
        ...(out === null
          ? {}
          : { coldCellOutW: Array<readonly number[]>(8).fill(out) }),
      };
      const plan = planB(input, config);
      expect(plan.rows[0]!.a).toBe('SELF');
      const q: QuarterData = {
        t: T0,
        houseW: 3000,
        roofW: 0,
        dcW: 0,
        gridKwh: 0,
        price: 0.3,
        exportPrice: 0.3,
        cellT: cellC,
        actual: null,
        app: null,
      };
      const sim = simulate([q], soc / 100, m, () => ({ kind: 'SELF' }), 0.1);
      expect(
        Math.abs(plan.rows[0]!.soc - (sim.eEnd / 2.4) * 100),
        `${cellC} °C, ${soc} %`
      ).toBeLessThanOrEqual(0.0051);
    }
    expect(limited).toBeGreaterThan(10);
  });
});
