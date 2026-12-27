import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluateDay, type BatteryModel, type QuarterData } from './evaluate';
import { planB, PLAN_B_CONFIG, type PlannerInput } from './planner';
import {
  STRAT_DAYS,
  STRAT_KEEP_DAYS,
  STRAT_VERSION,
  strategyCold,
  strategyDay,
  strategyKey,
  strategyMissing,
  strategyRows,
  strategyView,
  type StrategyDay,
} from './strategies';
import { tradeWatts } from './trade';
import { coldModel } from './cold';

const CONFIG = {
  ...PLAN_B_CONFIG,
  battery: { ...PLAN_B_CONFIG.battery, pDisKw: 0.8 },
};
const MODEL: BatteryModel = {
  ...CONFIG.battery,
  reserveSoc: CONFIG.noodSoc,
  coldC: 10,
  coldW: 1600,
  chgTop: CONFIG.chgTop ?? [],
};
const T0 = Date.parse('2026-12-07T23:00:00Z') / 1000; // Tue 08-12 00:00 local

/** A day: cheap night, dear evening, 400 W house; `over` per quarter. */
function day(
  over: (i: number) => Partial<QuarterData> = () => ({})
): QuarterData[] {
  return Array.from({ length: 96 }, (_, i) => {
    const price = i < 24 ? 0.2 : i >= 68 && i < 84 ? 0.7 : 0.35;
    return {
      t: T0 + i * 900,
      houseW: 400,
      roofW: 0,
      dcW: 0,
      gridKwh: 0.1,
      price,
      exportPrice: price,
      cellT: null,
      actual: null,
      app: null,
      ...over(i),
    };
  });
}
const run = (qs: QuarterData[], tradeW = 800, m = MODEL): StrategyDay =>
  strategyDay('2026-12-08', qs, 30, 40, m, CONFIG, tradeW, 'k');

describe('a past day under each strategy', () => {
  it('the more a strategy may do, the cheaper the day', () => {
    const { eur } = run(day());
    expect(eur.trade!).toBeLessThanOrEqual(eur.ems! + 0.01);
    expect(eur.ems!).toBeLessThanOrEqual(eur.self_charge! + 0.01);
    expect(eur.self_charge!).toBeLessThan(eur.self!);
    expect(eur.ems!).toBeLessThan(eur.none!);
  });

  it('values self-consumption, no battery and the meter as the table per day', () => {
    const qs = day(i => ({ roofW: i >= 44 && i < 56 ? 900 : 0 }));
    const { eur } = run(qs);
    const ev = evaluateDay('2026-12-08', qs, 30, 40, MODEL, 'x');
    expect(eur.self).toBeCloseTo(ev.self.net, 2);
    expect(eur.none).toBeCloseTo(ev.none.cost, 2);
    expect(eur.real).toBeCloseTo(ev.measured!.net, 2);
    expect(
      strategyDay('d', qs, 30, null, MODEL, CONFIG, 800, 'k').eur.real
    ).toBeNull();
  });

  it('perfect counts the end at its own share, not at one the user set', () => {
    const at = (endFactor: number, nextP: number): StrategyDay =>
      strategyDay(
        ...(['2026-12-08', day(), 30, 40, MODEL] as const),
        ...([{ ...CONFIG, endFactor }, 800, 'k', undefined] as const),
        { dayP: 0.4, nextP }
      );
    for (const nextP of [0.2, 0.4, 0.8]) {
      const best = at(0.9, nextP).best;
      expect(at(0.3, nextP).best).toBe(best);
      expect(at(1.4, nextP).best).toBe(best);
    }
    // A dearer day to come: it leaves more in the battery.
    expect(at(0.3, 0.8).best!).toBeLessThan(at(0.3, 0.4).best!);
  });

  it('trading sells nothing when feeding in pays little, so it costs the same', () => {
    const { eur } = run(day(() => ({ exportPrice: 0.02 })));
    expect(eur.trade).toBe(eur.ems);
  });

  it('trading earns when feeding in pays what buying costs, less with 800 W', () => {
    const big = { ...MODEL, pDisKw: 2.4 };
    const c = { ...CONFIG, battery: { ...CONFIG.battery, pDisKw: 2.4 } };
    const at = (w: number): StrategyDay =>
      strategyDay('d', day(), 30, 40, big, c, w, 'k');
    expect(at(800).eur.trade!).toBeLessThan(at(800).eur.ems! - 0.1);
    expect(at(2400).eur.trade!).toBeLessThan(at(800).eur.trade!);
    // The setting "Vermogen bij handelen", at most the discharge
    // power (no longer 800 W on a shared group).
    expect(tradeWatts(800, 1100, null)).toBe(800);
    expect(tradeWatts(1100, 600, null)).toBe(600);
    expect(tradeWatts(1100, 1100, null)).toBe(1100);
  });

  it('charges slower when the cells were cold', () => {
    const cold = run(day(() => ({ cellT: 4 })));
    const slow = strategyDay(
      'd',
      day(() => ({ cellT: 4 })),
      30,
      40,
      { ...MODEL, coldW: 200 },
      CONFIG,
      800,
      'k'
    );
    expect(slow.eur.ems!).toBeGreaterThan(cold.eur.ems!);
  });

  it('works on a day with a gap and on the long day of the clock change', () => {
    const gap = day().filter((_, i) => i < 30 || i >= 34);
    expect(run(gap)).toMatchObject({ quarters: 92 });
    const long = [...day(), ...day().slice(0, 4)].map((q, i) => ({
      ...q,
      t: Date.parse('2027-10-30T22:00:00Z') / 1000 + i * 900,
    }));
    expect(run(long).eur.ems!).toBeLessThan(run(long).eur.none!);
  });
});

describe('the sums over the days', () => {
  const d = (
    date: string,
    quarters: number,
    eur: Partial<StrategyDay['eur']> = {}
  ): StrategyDay => ({
    v: STRAT_VERSION,
    date,
    key: 'k',
    quarters,
    eur: {
      ems: 3,
      self: 4.004,
      self_charge: 3.5,
      trade: 2.9,
      none: 3.8,
      real: 4.2,
      ...eur,
    },
    ownEur: 0.31,
  });

  it('cheapest first, against no battery, only complete days', () => {
    const v = strategyView(
      [d('2026-12-09', 96), d('2026-12-08', 96), d('2026-12-10', 60)],
      1,
      30,
      800
    );
    expect(v.dates).toEqual(['2026-12-08', '2026-12-09']);
    expect(v.ways.map(w => w.id)).toEqual([
      'trade',
      'ems',
      'self_charge',
      'none',
      'self',
      'real',
    ]);
    expect(v.ways[1]).toEqual({ id: 'ems', eur: 6, diff: -1.6 });
    expect(v.ways[4]).toEqual({ id: 'self', eur: 8.01, diff: 0.41 });
  });

  it('leaves out the measured way when a day lacks it, and is empty without days', () => {
    const v = strategyView(
      [d('2026-12-08', 96), d('2026-12-09', 96, { real: null })],
      0,
      30,
      800
    );
    expect(v.ways.some(w => w.id === 'real')).toBe(false);
    expect(strategyView([], 7, 30, 800).ways).toEqual([]);
  });

  it('0.4.28: names the days that do not count, with the reason', () => {
    const v = strategyView(
      [d('2026-12-14', 96), d('2026-12-13', 83), d('2027-03-28', 40)],
      2,
      10,
      800,
      {
        redo: true,
        failed: [strategyMissing('2026-12-12', true, false, 0, 96)],
        quartersOf: date => (date === '2027-03-28' ? 92 : 96),
      }
    );
    expect(v.missing).toEqual([
      { date: '2026-12-12', why: 'prices' },
      { date: '2026-12-13', why: 'quarters', quarters: 83, of: 96 },
      { date: '2027-03-28', why: 'quarters', quarters: 40, of: 92 },
    ]);
    expect(v).toMatchObject({ dates: ['2026-12-14'], todo: 2, redo: true });
    // Nothing left to do: nothing is being done again.
    expect(strategyView([], 0, 10, 800, { redo: true }).redo).toBe(false);
    const why = (charge: boolean, prices: boolean, n: number) =>
      strategyMissing('d', charge, prices, n, 96);
    expect(why(false, false, 0)).toEqual({ date: 'd', why: 'charge' });
    expect(why(true, true, 0)).toMatchObject({ why: 'quarters', quarters: 0 });
    expect(why(true, true, 96)).toEqual({ date: 'd', why: 'charge' });
  });

  it('0.4.28: says what the battery itself cost only when nothing beats no battery', () => {
    // The owner, 08–14 December, 6 days: € 19,52 without a battery, the best
    // strategy € 20,30, zero on the meter € 21,44; 36 W all day at € 0,36.
    const own = strategyDay(
      '2026-12-08',
      day(() => ({ price: 0.36, exportPrice: 0.36 })),
      30,
      30,
      { ...MODEL, ownW: 36 },
      CONFIG,
      800,
      'k'
    ).ownEur;
    expect(own).toBeCloseTo(0.31, 2); // 0,864 kWh
    const six = (ems: number): StrategyDay[] =>
      ['08', '09', '10', '11', '12', '14'].map(x => ({
        ...d(`2026-12-${x}`, 96, {
          ems: ems / 6,
          trade: 20.3 / 6,
          self_charge: 21 / 6,
          self: 21.44 / 6,
          none: 19.52 / 6,
          real: 19 / 6, // the meter is no strategy
        }),
        ownEur: own,
      }));
    const v = strategyView(six(20.3), 0, 10, 800, { ownW: 36 });
    expect(v.own).toEqual({ w: 36, eur: 1.87 });
    // One strategy cheaper than no battery: no such sentence.
    const ok = strategyView(six(19.4), 0, 10, 800, { ownW: 36 });
    expect(ok.own).toBeNull();
    expect(strategyView([], 7, 10, 800, { ownW: 36 }).own).toBeNull();
  });

  it('reads the kept days, the latest per date, and skips broken rows', () => {
    const row = (value: string | null) => ({
      ts: 1,
      source: 'ems:strat',
      key: 'day',
      value,
    });
    const m = strategyRows([
      row(JSON.stringify(d('2026-12-08', 96))),
      row('{'),
      row(null),
      row(JSON.stringify({ ...d('2026-12-07', 96), v: 0 })),
      row(JSON.stringify(d('2026-12-08', 95))),
    ]);
    expect([...m.keys()]).toEqual(['2026-12-08']);
    expect(m.get('2026-12-08')!.quarters).toBe(95);
  });

  it('asks for a new sum when a setting or the feed-in formula changes', () => {
    const k = strategyKey(MODEL, CONFIG, 800, null);
    expect(strategyKey({ ...MODEL }, CONFIG, 800, null)).toBe(k);
    expect(
      strategyKey({ ...MODEL, reserveSoc: 0.1 }, CONFIG, 800, null)
    ).not.toBe(k);
    expect(strategyKey(MODEL, CONFIG, 1100, null)).not.toBe(k);
    expect(strategyKey(MODEL, CONFIG, 800, '{{ [[price]] }}')).not.toBe(k);
  });
});

describe('planB with the extra strategies (0.4.27)', () => {
  const fixture = JSON.parse(
    readFileSync(join(__dirname, '../../test/fixtures/ems-plan-b.json'), 'utf8')
  ) as { cases: Array<{ name: string; input: PlannerInput }> };
  const find = (n: string): PlannerInput =>
    fixture.cases.find(c => c.name.startsWith(n))!.input;

  it('self_charge never holds, but does charge in the cheap hours', () => {
    const input = find('werkdag nacht');
    const r = planB({
      ...input,
      constraints: Array(input.prices.length).fill({
        kind: 'strategy',
        strategy: 'self_charge',
      }),
    });
    const acts = new Set(r.rows.map(x => x.a));
    expect(acts.has('HOLD')).toBe(false);
    expect(acts.has('SELF')).toBe(true);
    expect([...acts].some(a => a.startsWith('G'))).toBe(true);
  });

  it('self_charge does not charge at dear hours to stay above the reserve', () => {
    // It cannot hold, so the reserve (30 %) does not count: else the plan
    // charged 28 of its 61 quarters above the mean price here.
    const input = find('vlakke prijs');
    const r = planB({
      ...input,
      constraints: Array(input.prices.length).fill({
        kind: 'strategy',
        strategy: 'self_charge',
      }),
    });
    const mean = input.prices.slice(0, r.n).reduce((s, p) => s + p, 0) / r.n;
    expect(
      r.rows.filter(x => x.a.startsWith('G') && x.p > mean + 0.005)
    ).toEqual([]);
    expect(Math.min(...r.rows.map(x => x.soc))).toBeLessThan(30);
  });

  it('a sale that earns too little is never planned: the plan of the script', () => {
    const input = find('werkdag nacht');
    const plain = planB(input);
    const r = planB({ ...input, trade: { w: 800, minEur: 5 } });
    expect(r.rows).toEqual(plain.rows);
    expect(plain.rows.some(x => x.a.startsWith('D'))).toBe(false);
  });

  it('a schedule fixes its quarters also for a plan that may sell', () => {
    const input = find('werkdag nacht');
    const n = input.prices.length;
    const r = planB({
      ...input,
      trade: { w: 800, minEur: 0.05 },
      constraints: Array(n).fill({ kind: 'strategy', strategy: 'self' }),
    });
    expect(new Set(r.rows.map(x => x.a))).toEqual(new Set(['SELF']));
  });
});

describe('0.5.5 (review): the cold in the plans of a past day', () => {
  const kou = { coldC: 10, coldW: 1600, chargeW: 2400, capKwh: 7.2 };
  const qs = [-7, 7, 20, null].map(cellT => ({ cellT }) as QuarterData);

  it('the table per quarter and per 10 % of charge, as the plan', () => {
    const m = { ...MODEL, coldMap: coldModel(kou) };
    const c = strategyCold(qs, m);
    expect(c.chargeCapW).toBeUndefined();
    expect(c.coldCapW).toBeUndefined(); // no own limit
    expect(c.coldCellW![0]).toEqual(m.coldMap.cells(-7));
    expect(c.coldCellW![1]![9]).toBe(1440); // 5–10 °C, 0,2C × 3 packs
    expect(c.coldCellW!.slice(2)).toEqual([null, null]);
    // Warm all day: nothing, the plan as without the cold.
    expect(strategyCold(qs.slice(2), m)).toEqual({});
  });

  it('the own lower limit; without the table the settings of group Kou', () => {
    const own = { ...MODEL, coldMap: coldModel({ ...kou, coldW: 1000 }) };
    expect(strategyCold(qs, own).coldCapW).toEqual([
      1000,
      1000,
      Infinity,
      Infinity,
    ]);
    expect(strategyCold(qs, MODEL)).toEqual({
      chargeCapW: [1600, 1600, Infinity, Infinity],
    });
  });
});

describe('0.5.6: the plan without plan rules, and 14 days kept', () => {
  it('STRAT_VERSION 5; the card still shows 7 days of the 14 kept', () => {
    expect(STRAT_VERSION).toBe(5);
    expect(STRAT_DAYS).toBe(7);
    expect(STRAT_KEEP_DAYS).toBe(14);
  });

  it('without the plan rules the day is never dearer than with them, but for a rounding', () => {
    const days = [
      day(),
      day(i => ({ roofW: i >= 40 && i < 60 ? 1800 : 0 })),
      day(i => ({ roofW: i >= 40 && i < 60 ? 2500 : 0, exportPrice: 0.03 })),
      day(i => ({ houseW: i >= 68 && i < 84 ? 1500 : 250 })),
      day(i => ({ price: 0.3 + 0.02 * Math.sin(i / 5), exportPrice: 0.3 })),
    ];
    let cheaper = 0;
    for (const qs of days) {
      const d = run(qs);
      expect(typeof d.best).toBe('number');
      expect(d.best!).toBeLessThanOrEqual(d.eur.ems! + 0.005);
      if (d.best! < d.eur.ems! - 0.005) cheaper++;
      // The card's numbers are what they were: `best` is beside them.
      expect(Object.keys(d.eur)).toEqual([
        'ems',
        'self',
        'self_charge',
        'trade',
        'none',
        'real',
      ]);
    }
    // On a day with small price differences the rules hold the plan back.
    expect(cheaper).toBeGreaterThan(0);
  });

  it('keeps the same backup reserve as a hard floor', () => {
    // Dear from 06:00 on with a house that takes all the battery gives:
    // without rules the plan empties the battery, but never below the
    // reserve of 30 %; with a reserve of 10 % it has 1.4 kWh more to give.
    const qs = day(i => ({
      houseW: 1000,
      price: i < 24 ? 0.2 : 0.7,
      exportPrice: i < 24 ? 0.2 : 0.7,
    }));
    const high = strategyDay('d', qs, 90, null, MODEL, CONFIG, 800, 'k');
    const low = strategyDay(
      'd',
      qs,
      90,
      null,
      { ...MODEL, reserveSoc: 0.1 },
      { ...CONFIG, noodSoc: 0.1 },
      800,
      'k'
    );
    expect(low.best!).toBeLessThan(high.best! - 0.2);
  });

  it('the worth of the end charge counts in the key only when it is not the default', () => {
    const key = strategyKey(MODEL, CONFIG, 800, null);
    expect(strategyKey(MODEL, { ...CONFIG }, 800, null)).toBe(key);
    expect(strategyKey(MODEL, { ...CONFIG, endFactor: 0.8 }, 800, null)).toBe(
      `${key}|0.8`
    );
  });

  it('the card of 7 days is the same when 14 days are kept', () => {
    const d = (k: number, quarters = 96): StrategyDay => ({
      v: STRAT_VERSION,
      date: `2026-12-${String(k + 1).padStart(2, '0')}`,
      key: 'k',
      quarters,
      eur: {
        ems: 3 + k / 100,
        self: 4,
        self_charge: 3.5,
        trade: 2.9,
        none: 3.8,
        real: k === 9 ? null : 4.2,
      },
      ownEur: 0.31,
      best: k === 12 ? null : 2.8 + k / 100,
    });
    const all = Array.from({ length: 14 }, (_, k) => d(k, k === 3 ? 60 : 96));
    const newest = all.slice(7);
    const more = { failed: [], ownW: 37, tradeWarn: false };
    const card = strategyView(newest, 1, 30, 800, more);
    const kept = strategyView(newest, 1, 30, 800, {
      ...more,
      perfect: [...newest].reverse().concat(all.slice(0, 7)),
      perfectTodo: 3,
    });
    const { perfect, perfectTodo, ...rest } = kept;
    expect(rest).toEqual(card);
    expect(card.perfect).toBeUndefined();
    expect(perfectTodo).toBe(3);
    // Every kept day, oldest first, incomplete ones too (the card leaves
    // them out itself): the plan without and with the rules.
    expect(perfect!.map(p => p.date)).toEqual(all.map(x => x.date));
    expect(perfect![0]).toEqual({
      date: '2026-12-01',
      quarters: 96,
      best: 2.8,
      rules: 3,
      model: 'k', // 0.6.9: the settings of the battery (front of the key)
    });
    expect(perfect![3]!.quarters).toBe(60);
    expect(perfect![12]!.best).toBeNull();
    // A day kept by 0.5.5 had no `best`.
    const old = { ...d(0), best: undefined };
    expect(
      strategyView([], 0, 30, 800, { perfect: [old] }).perfect![0]!.best
    ).toBeNull();
  });

  it('in the cold the plans also know what the cells give', () => {
    const kou = {
      coldC: 10,
      coldW: 1600,
      chargeW: 2400,
      capKwh: 2.4,
      dischargeW: 1500,
    };
    const m = { ...MODEL, coldMap: coldModel(kou) };
    const qs = [-7, 20, null].map(cellT => ({ cellT }) as QuarterData);
    const c = strategyCold(qs, m);
    expect(c.coldCellOutW![0]).toEqual(m.coldMap.out!(-7));
    expect(c.coldCellOutW!.slice(1)).toEqual([null, null]);
    // Three packs at 800 W: the table never limits discharging.
    const big = {
      ...MODEL,
      coldMap: coldModel({ ...kou, capKwh: 7.2, dischargeW: 800 }),
    };
    expect(strategyCold(qs, big).coldCellOutW).toBeUndefined();
  });
});
