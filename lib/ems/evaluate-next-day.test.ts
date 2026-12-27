import { describe, expect, it } from 'vitest';
import { evaluateDay as evaluateDay055 } from '../../test/frozen/evaluate-055';
import type { Aggregate, Storage } from '../db/types';
import { costBridge } from '../view/cost-bridge';
import {
  costWithoutBattery,
  evaluateDay,
  measuredCost,
  measuredWorth,
  simulate,
  storeCost,
  type Action,
  type BatteryModel,
  type DayWorth,
  type QuarterData,
} from './evaluate';
import { collectDay } from './evaluate-day';
import { PLAN_B_CONFIG, type PlannerConfig } from './planner';
import { strategyDay } from './strategies';

/**
 * 0.6.9 (the night check of every calculation): what a day cost, when the
 * battery was charged for the next day, when hours were not measured, with a
 * reserve, and after net metering. Made-up days.
 */

const M: BatteryModel = {
  capKwh: 5,
  minSoc: 0.1,
  maxSoc: 1,
  reserveSoc: 0.2,
  pChgKw: 2.4,
  pDisKw: 1,
  etaC: 0.9,
  etaD: 0.9,
  etaDC: 0.95,
  ownW: 40,
  coldC: -50,
  coldW: 0,
  chgTop: [],
};
const T0 = Date.parse('2026-12-07T23:00:00Z') / 1000;

/** A day with a mean price of `mean`: cheap at night, dear in the evening. */
function dayOf(
  d: number,
  mean: number,
  act: (i: number) => Action,
  spread = 0.1
): QuarterData[] {
  return Array.from({ length: 96 }, (_, i) => {
    const price =
      mean + (i < 24 ? -spread : i >= 68 && i < 84 ? 1.5 * spread : 0);
    return {
      t: T0 + (d * 96 + i) * 900,
      houseW: i >= 68 && i < 84 ? 1500 : 300,
      roofW: 0,
      dcW: 0,
      gridKwh: 0,
      price,
      exportPrice: price,
      cellT: null,
      actual: null,
      app: act(i),
    };
  });
}
const SELF: Action = { kind: 'SELF' };
const HOLD: Action = { kind: 'HOLD' };
const CHARGE: Action = { kind: 'CHARGE', w: 2400 };
/** Charges in the last hours, for the day after. */
const forTomorrow = (i: number): Action => (i >= 84 ? CHARGE : SELF);
/** The meter and the charge of a day as the model runs it. */
function run(
  qs: QuarterData[],
  from: number
): { qs: QuarterData[]; end: number } {
  let e = from;
  const out = qs.map(q => {
    const r = simulate([q], e / 100, M, () => q.app, M.reserveSoc);
    e = (r.eEnd / M.capKwh) * 100;
    return { ...q, gridKwh: r.cost / q.price, socEnd: e };
  });
  return { qs: out, end: e };
}
const meanOf = (qs: QuarterData[]): number =>
  qs.reduce((s, q) => s + q.price, 0) / qs.length;

describe('the charge at the end counts at the price of the next day (0.6.9)', () => {
  const a = run(dayOf(0, 0.3, forTomorrow), 20);
  const b = run(
    dayOf(1, 0.5, () => SELF),
    a.end
  );
  const c = run(
    dayOf(2, 0.25, () => SELF),
    b.end
  );
  const days = [
    { ...a, from: 20, next: 0.5 },
    { ...b, from: a.end, next: 0.25 },
    { ...c, from: b.end, next: 0.4 },
  ];
  // The mean of a day is not exactly `mean`: the evening is dearer.
  const worthOf = (k: number): DayWorth => ({
    dayP: meanOf(days[k]!.qs),
    nextP: days[k + 1] ? meanOf(days[k + 1]!.qs) : 0.4,
  });

  it('the days add up to the period, whatever the prices of the days', () => {
    expect(a.end).toBeGreaterThan(80);
    const sum = days.reduce(
      (s, d, k) =>
        s +
        measuredCost(d.qs) -
        measuredWorth(d.qs, d.from, d.end, M, worthOf(k)),
      0
    );
    // The three days as one: what it cost, less what is in it at the end
    // and with what was in it at the start, above the reserve of 20 %.
    const all = days.reduce((s, d) => s + measuredCost(d.qs), 0);
    const kwh = (pct: number): number => ((pct - 20) / 100) * 5 * 0.9 * 0.9;
    expect(sum).toBeCloseTo(all - kwh(c.end) * 0.4 + kwh(20) * meanOf(a.qs), 9);
    // Before, each day counted its end at its own price: € 0,5 beside it.
    const before = days.reduce(
      (s, d) => s + measuredCost(d.qs) - measuredWorth(d.qs, d.from, d.end, M),
      0
    );
    expect(Math.abs(before - sum)).toBeGreaterThan(0.3);
  });

  it('charging in the evening for a dear day is not a loss of today', () => {
    const now = evaluateDay('a', a.qs, 20, a.end, M, 'x', null, worthOf(0));
    const before = evaluateDay('a', a.qs, 20, a.end, M, 'x');
    // Dearer than self-consumption (which does not charge): only before.
    expect(before.app.net - before.self.net).toBeGreaterThan(0.05);
    expect(now.app.net - now.self.net).toBeLessThan(-0.25);
    expect(now.measured!.net).toBeCloseTo(now.app.net, 1);
    // The day after pays for it: its start counts at the same price.
    const next = evaluateDay('b', b.qs, a.end, b.end, M, 'x', null, worthOf(1));
    expect(next.dayP).toBeCloseTo(now.nextP!, 6);
    // What it is worth more tomorrow is shifting, no negative loss, and the
    // parts still add up.
    const diff = now.measured!.net - now.none.cost;
    const s = now.split!;
    expect(s.loss).toBeGreaterThan(-0.05);
    expect(s.shift - before.split!.shift).toBeCloseTo(
      before.measured!.net - now.measured!.net,
      1
    );
    expect(s.standby + s.loss - s.shift - s.sun).toBeCloseTo(diff, 9);
    expect(costBridge(s, diff)!.total).toBeCloseTo(diff, 2);
  });

  it('as long as the next day has no prices: as before, and it says so', () => {
    const open = evaluateDay('a', a.qs, 20, a.end, M, 'x', null, {
      dayP: meanOf(a.qs),
      nextP: null,
    });
    const v7 = evaluateDay055('a', a.qs, 20, a.end, M, 'x');
    expect(open.measured).toEqual(v7.measured);
    expect(open.self).toEqual(v7.self);
    expect(open.nextP).toBeNull();
  });

  it('a battery that stays at the reserve costs nothing because tomorrow is dear', () => {
    const qs = dayOf(0, 0.3, () => HOLD);
    for (const nextP of [0.1, 0.3, 0.9]) {
      expect(
        evaluateDay('a', qs, 20, 20, M, 'x', null, { nextP }).measured!.net
      ).toBeCloseTo(measuredCost(qs), 2);
    }
  });

  it('perfect plans for the price of tomorrow too', () => {
    const cfg: PlannerConfig = {
      ...PLAN_B_CONFIG,
      battery: { ...PLAN_B_CONFIG.battery, ...M },
      noodSoc: 0.2,
      chgTop: [],
    };
    const day = (p: DayWorth) =>
      strategyDay('a', a.qs, 20, a.end, M, cfg, 800, 'k', undefined, p);
    const now = day(worthOf(0));
    // Never dearer than what the app did, or any other way, on that day.
    const app = evaluateDay('a', a.qs, 20, a.end, M, 'x', null, worthOf(0)).app;
    for (const net of [app.net, now.eur.self!, now.eur.ems!]) {
      expect(now.best!).toBeLessThanOrEqual(net + 0.006);
    }
    // With a cheap day after it, nothing is kept for it.
    const flat = day({ ...worthOf(0), nextP: 0.05 });
    expect(flat.best!).toBeLessThanOrEqual(flat.eur.self! + 0.006);
    expect(now.nextP).toBeCloseTo(meanOf(b.qs), 6);
    // The same price all day: charging pays only for a dearer tomorrow.
    const even = dayOf(0, 0.3, () => SELF, 0);
    const at = (nextP: number) =>
      strategyDay('a', even, 20, 20, M, cfg, 800, 'k', undefined, { nextP });
    expect(at(0.3).best!).toBeCloseTo(at(0.3).eur.self!, 2);
    expect(at(0.6).best!).toBeLessThan(at(0.6).eur.self! - 0.2);
    expect(at(0.6).eur.ems!).toBeLessThan(at(0.6).eur.self! - 0.2);
  });
});

describe('the reserve holds for the plan of the app too (0.6.9)', () => {
  it('the plan can not use what the others keep', () => {
    const m = { ...M, reserveSoc: 0.4 };
    const qs = dayOf(0, 0.3, () => SELF);
    const r = evaluateDay('a', qs, 60, 60, m, 'x');
    expect(r.self.socEnd).toBe(40);
    expect(r.app).toEqual(r.self);
  });
});

describe('after net metering, taken and returned apart (0.6.9)', () => {
  const q = (over: Partial<QuarterData>): QuarterData => ({
    ...dayOf(0, 0.3, () => SELF)[0]!,
    price: 0.3,
    exportPrice: 0.05,
    gridKwh: 0.02,
    ...over,
  });

  it('0,10 taken and 0,08 back in one quarter is not 0,02 taken', () => {
    expect(measuredCost([q({ takenKwh: 0.1, backKwh: 0.08 })])).toBeCloseTo(
      0.1 * 0.3 - 0.08 * 0.05,
      12
    );
    expect(measuredCost([q({})])).toBeCloseTo(0.02 * 0.3, 12);
  });

  it('under net metering it makes no difference', () => {
    const at = { price: 0.3, exportPrice: 0.3 };
    expect(
      measuredCost([q({ ...at, takenKwh: 0.1, backKwh: 0.08 })])
    ).toBeCloseTo(measuredCost([q(at)]), 12);
  });
});

describe('hours that were not measured (0.6.9)', () => {
  const KEYS = {
    learn: {
      gridPower: 'p1/measure_power',
      consumed: null,
      returned: null,
      pvAc: [] as string[],
      batteryAc: ['sock/measure_power'],
    },
    dc: [] as string[],
    batteryId: 'bat',
    temp: null,
  };
  // The plan charges at night and supplies the house in the evening.
  const full = run(
    dayOf(0, 0.3, i => (i >= 4 && i < 14 ? CHARGE : i < 68 ? HOLD : SELF)),
    30
  );
  /** The day as recorded, without the quarters `gone` says. */
  const recorded = (gone: (i: number) => boolean): Storage => {
    const rows: Aggregate[] = [];
    let soc = 30;
    full.qs.forEach((x, i) => {
      const put = (signalId: number, first: number, last: number): void => {
        if (gone(i)) return;
        const mean = signalId === 3 ? last : first;
        rows.push({
          ...{ signalId, ts: x.t, n: 15, mean, min: mean, max: mean },
          ...{ first, last, delta: null, rise: null },
        });
      };
      put(1, x.gridKwh * 4000, x.gridKwh * 4000);
      put(2, x.gridKwh * 4000 - x.houseW, 0);
      put(3, soc, x.socEnd!);
      soc = x.socEnd!;
    });
    return {
      listSignals: () =>
        ['p1/measure_power', 'sock/measure_power', 'bat/measure_battery'].map(
          (key, i) => ({ key, id: i + 1 })
        ),
      readAggregatesFor: (
        _l: string,
        ids: readonly number[],
        a: number,
        b: number
      ) => rows.filter(r => ids.includes(r.signalId) && r.ts >= a && r.ts < b),
    } as unknown as Storage;
  };
  const collect = (gone: (i: number) => boolean) =>
    collectDay(
      recorded(gone),
      KEYS,
      T0,
      T0 + 86400,
      t => full.qs[(t - T0) / 900]?.price ?? null,
      (_t, p) => p,
      []
    );
  const net = (d: ReturnType<typeof collect>, gapSoc = d.gapSoc): number =>
    measuredCost(d.qs) -
    costWithoutBattery(d.qs) -
    measuredWorth(d.qs, d.socStart!, d.socEnd!, M, { dayP: 0.3, gapSoc });

  it('a big roof or a car has costs too: the limits of the learner', () => {
    const s = recorded(() => false);
    const read = s.readAggregatesFor.bind(s);
    // From 10:00 to 12:00 the house takes this much more (W).
    const day = (extraW: number, roofMaxW?: number, roofW = 0) =>
      collectDay(
        {
          ...s,
          listSignals: () => [
            ...s.listSignals(),
            { key: 'pv/measure_power', id: 9 },
          ],
          readAggregatesFor: (
            ...a: Parameters<Storage['readAggregatesFor']>
          ) => {
            const at = (t: number) => t >= T0 + 36_000 && t < T0 + 43_200;
            const rows = read(...a).map(r =>
              r.signalId === 1 && at(r.ts)
                ? { ...r, mean: r.mean! + extraW - roofW }
                : r
            );
            const roof = rows
              .filter(r => r.signalId === 1)
              .map(r => ({
                ...r,
                signalId: 9,
                mean: at(r.ts) ? roofW : 0,
              }));
            return [...rows, ...roof];
          },
        } as unknown as Storage,
        { ...KEYS, learn: { ...KEYS.learn, pvAc: ['pv/measure_power'] } },
        T0,
        T0 + 86400,
        () => 0.3,
        (_t, p) => p,
        [],
        undefined,
        undefined,
        roofMaxW
      ).missing;
    expect(day(0)).toBe(0);
    expect(day(11_000)).toBe(0); // was 8: above 9 000 W
    expect(day(26_000)).toBe(8); // no home connection gives that
    expect(day(0, undefined, 3200)).toBe(8);
    expect(day(0, 5200, 3200)).toBe(0); // 4 kWp (`roofMaxW`)
  });

  it('a whole day has no gap', () => {
    const d = collect(() => false);
    expect(d.qs).toHaveLength(96);
    expect([d.gapSoc, d.missing]).toEqual([0, 0]);
    expect(d.qs.every(q => q.gap === undefined)).toBe(true);
  });

  it('what went into the battery meanwhile has no worth and no cost', () => {
    const whole = collect(() => false);
    for (const at of [0, 4, 8, 40, 70, 88]) {
      const d = collect(i => i >= at && i < at + 8);
      expect(d.qs).toHaveLength(88);
      expect(d.missing).toBe(8);
      // What the missing quarters did, on their own.
      const lost = whole.qs.slice(at, at + 8);
      const jump =
        lost[7]!.socEnd! - (at === 0 ? 30 : whole.qs[at - 1]!.socEnd!);
      const part =
        measuredCost(lost) -
        costWithoutBattery(lost) -
        (jump / 100) * M.capKwh * 0.9 * 0.3 * 0.9;
      expect(net(d), `from ${at}`).toBeCloseTo(net(whole) - part, 6);
    }
    // While it charged that was € 0,5 off before: the charge counted, what
    // it cost did not.
    const d = collect(i => i >= 4 && i < 12);
    expect(d.gapSoc).toBeGreaterThan(50);
    expect(net(d, 0)).toBeLessThan(net(d) - 0.5);
  });

  it('the cost of the stored power keeps what was paid in the gap', () => {
    const cost = (d: ReturnType<typeof collect>) =>
      storeCost(d.qs, M, 30, 0.3, null, d.missing);
    const whole = cost(collect(() => false))!;
    const d = collect(i => i >= 4 && i < 12);
    const gap = cost(d)!;
    expect(gap.costPerKwh! / whole.costPerKwh!).toBeCloseTo(1, 1);
    // Without the gap the charge would have come in for nothing.
    const free = storeCost(
      d.qs.map(({ gap: _gap, ...q }) => q),
      M,
      30,
      0.3
    )!;
    expect(free.costPerKwh!).toBeLessThan(0.8 * whole.costPerKwh!);
    // More than two hours missing: no number (it looked at the wrong count).
    expect(cost(collect(i => i >= 4 && i < 13))).toBeNull();
  });

  it('the last hours without its meter, while its charge goes on', () => {
    const s = recorded(() => false);
    const read = s.readAggregatesFor.bind(s);
    const d = collectDay(
      {
        ...s,
        readAggregatesFor: (...a: Parameters<Storage['readAggregatesFor']>) =>
          read(...a).filter(r => r.signalId !== 2 || r.ts < T0 + 76 * 900),
      } as Storage,
      KEYS,
      T0,
      T0 + 86400,
      () => 0.3,
      (_t, p) => p,
      []
    );
    expect([d.qs.length, d.missing]).toEqual([76, 20]);
    expect(d.gapSoc).toBeCloseTo(
      full.qs[95]!.socEnd! - full.qs[75]!.socEnd!,
      9
    );
    expect(d.gapSoc).toBeLessThan(-10);
  });

  it('a battery out of reach is no gap: its meter counts', () => {
    const s = recorded(() => false);
    const read = s.readAggregatesFor.bind(s);
    const d = collectDay(
      {
        ...s,
        readAggregatesFor: (...a: Parameters<Storage['readAggregatesFor']>) =>
          read(...a).filter(
            r => r.signalId !== 3 || r.ts < T0 + 3600 || r.ts >= T0 + 18000
          ),
      } as Storage,
      KEYS,
      T0,
      T0 + 86400,
      () => 0.3,
      (_t, p) => p,
      []
    );
    expect(d.qs).toHaveLength(96);
    expect(d.gapSoc).toBe(0);
  });
});
