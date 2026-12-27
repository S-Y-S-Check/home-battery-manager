import { describe, expect, it } from 'vitest';
import type { Aggregate, Storage } from '../db/types';
import type { Flow } from '../widgets/view';
import { exportRule } from './export-price';
import {
  energyQuarters,
  energyTotals,
  salderingView,
  type EnergyQuarter,
  plugEnergyWh,
  splitHouseByPlugs,
} from './day-energy';

// A night (stand-by 36 W), a sunny noon (charging, sending to the grid)
// and an evening (the battery covers the house).
const NIGHT: EnergyQuarter = {
  pvAcW: 0,
  pvDcW: 0,
  p1W: 300,
  batteryW: 36,
  cellsW: 0,
};
const NOON: EnergyQuarter = {
  pvAcW: 1000,
  pvDcW: 0,
  p1W: -400,
  batteryW: 200,
  cellsW: 200,
};
const EVENING: EnergyQuarter = {
  pvAcW: 0,
  pvDcW: 0,
  p1W: 100,
  batteryW: -500,
  cellsW: -500,
};

describe('day energy (0.4.15)', () => {
  it('a night: all from the grid, the stand-by as the battery’s own use', () => {
    const t = energyTotals([NIGHT]);
    expect(t.houseKwh).toBe(0.07); // 264 W for a quarter
    expect(t.flows).toEqual([
      { from: 'grid', to: 'house', w: 66 },
      { from: 'grid', to: 'own', w: 9 },
    ]);
    expect(t.selfPct).toBe(0);
    expect(t.sunUsedPct).toBeNull();
  });

  it('noon: the sun to the house, the battery and the grid', () => {
    const t = energyTotals([NOON], [0.3], 0.05);
    expect(t.flows).toEqual([
      { from: 'sun', to: 'house', w: 100 },
      { from: 'sun', to: 'battery', w: 50 },
      { from: 'sun', to: 'grid', w: 100 },
    ]);
    expect(t.selfPct).toBe(100);
    expect(t.sunUsedPct).toBe(60);
    expect(t.exportKwh).toBe(0.1);
    expect(t.sunToBatteryKwh).toBe(0.05);
    // 0,1 kWh × (€ 0,30 − € 0,05) = € 0,025 more under saldering.
    expect(t.salderingEur).toBe(0.03);
  });

  it('a day of three quarters, and no euros without a price', () => {
    const t = energyTotals(
      [NIGHT, null, NOON, EVENING],
      [0.3, null, 0.3, 0.4],
      0.05
    );
    expect(t.quarters).toBe(3);
    // house: 66 + 100 + 150 Wh; from the grid 66 + 25 Wh.
    expect(t.selfPct).toBe(71);
    expect(t.importKwh).toBe(0.1);
    expect(t.batteryOutKwh).toBe(0.13);
    expect(t.salderingEur).toBe(0.03);
    expect(energyTotals([NOON], [null], 0.05).salderingEur).toBeNull();
    expect(energyTotals([]).quarters).toBe(0);
  });

  it('0.4.22: a feed-in price per quarter', () => {
    // 0,1 kWh fed back at noon: € 0,30 under saldering, € 0,13 after.
    expect(energyTotals([NOON], [0.3], [0.13]).salderingEur).toBe(0.02);
    expect(energyTotals([NOON], [0.3], [null]).salderingEur).toBeNull();
  });

  it('reads the quarters; AC sun in the dark counts as 0', () => {
    const from = 1797030000;
    const keys = {
      grid: 'p1/measure_power',
      pvAc: ['roof/measure_power'],
      pvDc: ['dc/measure_power'],
      batteryAc: ['sock/measure_power'],
      cells: 'bat/measure_power',
    };
    const ids: Record<string, number> = {
      'p1/measure_power': 1,
      'roof/measure_power': 2,
      'dc/measure_power': 3,
      'sock/measure_power': 4,
      'bat/measure_power': 5,
    };
    const rows: Aggregate[] = [
      agg(1, from, 300),
      agg(2, from, 39),
      agg(3, from, 0),
      agg(4, from, 36),
      agg(5, from, 0),
      agg(2, from + 900, 50),
    ];
    const s = {
      listSignals: () => Object.entries(ids).map(([key, id]) => ({ key, id })),
      readAggregatesFor: (
        _l: string,
        want: readonly number[],
        a: number,
        b: number
      ) => rows.filter(r => want.includes(r.signalId) && r.ts >= a && r.ts < b),
    } as unknown as Storage;
    const q = energyQuarters(s, keys, from, from + 1800, a => a === from);
    expect(q).toEqual([
      { pvAcW: 0, pvDcW: 0, p1W: 300, batteryW: 36, cellsW: 0 },
      null,
    ]);
    const none = energyQuarters(s, { ...keys, grid: null }, from, from + 1800);
    expect(none).toEqual([null, null]);
  });
});

function agg(signalId: number, ts: number, mean: number): Aggregate {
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
  };
}

describe('end of net metering (0.4.15)', () => {
  it('per month from the mean day, and the battery’s stored sun', () => {
    const from = 1797030000;
    const ids: Record<string, number> = {
      'p1/measure_power': 1,
      'roof/measure_power': 2,
      'sock/measure_power': 4,
    };
    // Every quarter of the day: 1 kW roof, 400 W to the grid, 200 W stored.
    const rows: Aggregate[] = [];
    for (let k = 0; k < 96; k++) {
      rows.push(
        agg(1, from + k * 900, -400),
        agg(2, from + k * 900, 1000),
        agg(4, from + k * 900, 200)
      );
    }
    const s = {
      listSignals: () => Object.entries(ids).map(([key, id]) => ({ key, id })),
      readAggregatesFor: (
        _l: string,
        want: readonly number[],
        a: number,
        b: number
      ) => rows.filter(r => want.includes(r.signalId) && r.ts >= a && r.ts < b),
    } as unknown as Storage;
    const v = salderingView(
      s,
      {
        grid: 'p1/measure_power',
        pvAc: ['roof/measure_power'],
        pvDc: [],
        batteryAc: ['sock/measure_power'],
        cells: null,
      },
      [
        { date: '2026-12-11', fromS: from, toS: from + 86400 },
        { date: '2026-12-10', fromS: from - 86400, toS: from },
      ],
      new Map([['2026-12-11', Array<number>(96).fill(0.3)]]),
      { exportEur: 0.05, rte: 0.83, endDate: '2027-01-01' }
    );
    // One day counted (the other has no quarters): 9,6 kWh sent, 4,8 stored.
    expect(v).toMatchObject({
      days: 1,
      from: '2026-12-11',
      exportKwh: 9.6,
      extraEur: 2.4,
      extraEurMonth: 72.96,
      sunStoredKwh: 4.8,
      priceAvg: 0.3,
      endDate: '2027-01-01',
    });
    // 4,8 × (0,30 × 0,83 − 0,05) × 30,4
    expect(v.batteryEurMonth).toBe(29.04);
    // 0.4.22: without a feed-in rule, the fixed price throughout.
    expect(v).toMatchObject({
      exportFormula: null,
      formulaDays: 0,
      exportAvg: 0.05,
    });
  });

  it('0.4.22: with Homey Energie’s feed-in formula on the kept market prices', () => {
    const from = 1797030000;
    const ids: Record<string, number> = {
      'p1/measure_power': 1,
      'roof/measure_power': 2,
      'sock/measure_power': 4,
    };
    const rows: Aggregate[] = [];
    for (const day of [from - 86400, from]) {
      for (let k = 0; k < 96; k++) {
        rows.push(
          agg(1, day + k * 900, -400),
          agg(2, day + k * 900, 1000),
          agg(4, day + k * 900, 200)
        );
      }
    }
    const s = {
      listSignals: () => Object.entries(ids).map(([key, id]) => ({ key, id })),
      readAggregatesFor: (
        _l: string,
        want: readonly number[],
        a: number,
        b: number
      ) => rows.filter(r => want.includes(r.signalId) && r.ts >= a && r.ts < b),
    } as unknown as Storage;
    const keys = {
      grid: 'p1/measure_power',
      pvAc: ['roof/measure_power'],
      pvDc: [],
      batteryAc: ['sock/measure_power'],
      cells: null,
    };
    const days = [
      { date: '2026-12-11', fromS: from, toS: from + 86400 },
      { date: '2026-12-10', fromS: from - 86400, toS: from },
    ];
    const prices = new Map([
      ['2026-12-11', Array<number>(96).fill(0.3)],
      ['2026-12-10', Array<number>(96).fill(0.3)],
    ]);
    // Zonneplan 2027: market price × 1,1 + € 0,02; spot € 0,10 → € 0,13.
    // Only 11-12 has kept market prices: 10-12 keeps the fixed price.
    const v = salderingView(s, keys, days, prices, {
      exportEur: 0.05,
      rte: 0.83,
      endDate: '2027-01-01',
      exportRule: exportRule('[[price]] * 1.1 + 0.02'),
      spots: new Map([['2026-12-11', Array<number>(96).fill(0.1)]]),
    });
    expect(v).toMatchObject({
      days: 2,
      exportKwh: 19.2,
      exportFormula: '[[price]] * 1.1 + 0.02',
      formulaDays: 1,
      // 9,6 kWh at € 0,13 and 9,6 kWh at € 0,05.
      exportAvg: 0.09,
    });
    // 9,6 × (0,30 − 0,13) + 9,6 × (0,30 − 0,05) = 1,632 + 2,4.
    expect(v.extraEur).toBe(4.03);
    // 9,6 kWh stored (4,8 a day) × (0,30 × 0,83 − 0,09) ÷ 2 days × 30,4.
    expect(v.batteryEurMonth).toBe(23.2);
    // A formula on the import price is not used: the fixed price.
    const fixed = salderingView(s, keys, days, prices, {
      exportEur: 0.05,
      rte: 0.83,
      endDate: '2027-01-01',
      exportRule: exportRule('[[importPrice]] + 0'),
      spots: new Map([['2026-12-11', Array<number>(96).fill(0.1)]]),
    });
    expect(fixed).toMatchObject({
      exportFormula: null,
      formulaDays: 0,
      exportAvg: 0.05,
      extraEur: 4.8,
    });
  });
});

describe('end of net metering from the meter’s counter (0.4.28)', () => {
  // The owner, 04, 05, 06, 09 and 11 December: what the counter rose, against
  // what the quarter means of the grid power gave (kWh per day).
  const DAYS = [
    ['2026-12-04', 0.119, 0.026],
    ['2026-12-05', 0.131, 0.02],
    ['2026-12-06', 0.06, 0.013],
    ['2026-12-09', 0.066, 0.029],
    ['2026-12-11', 0.182, 0.054],
  ] as const;
  const IDS: Record<string, number> = {
    'p1/measure_power': 1,
    'sock/measure_power': 4,
    'p1/meter_power.returned': 6,
  };
  const KEYS = {
    grid: 'p1/measure_power',
    pvAc: [],
    pvDc: [],
    batteryAc: ['sock/measure_power'],
    cells: null,
    returned: 'p1/meter_power.returned',
  };
  const start = (i: number): number => 1797030000 + i * 86400;
  const days = DAYS.map(([date], i) => ({
    date,
    fromS: start(i),
    toS: start(i + 1),
  }));
  const prices = new Map(
    DAYS.map(([date]) => [date, Array<number>(96).fill(0.36)])
  );

  /** Short feed-in in quarters 48–51 of every day, the house takes 300 W. */
  function world(skip: (day: number, k: number) => boolean = () => false) {
    const rows: Aggregate[] = [];
    let meter = 4498.558;
    let prev: { k: number; last: number } | null = null;
    DAYS.forEach(([, counter, means], i) => {
      for (let k = 0; k < 96; k++) {
        const sun = k >= 48 && k < 52;
        const before = meter;
        if (sun) meter += counter / 4;
        if (skip(i, k)) continue;
        const ts = start(i) + k * 900;
        const n = i * 96 + k;
        // As the summaries: after a hole the counter starts again.
        const first = prev !== null && prev.k === n - 1 ? prev.last : before;
        rows.push(
          agg(1, ts, sun ? (-means / 4 / 0.25) * 1000 : 300),
          agg(4, ts, 36),
          { ...agg(6, ts, meter), first, last: meter, delta: meter - first }
        );
        prev = { k: n, last: meter };
      }
    });
    const reads: string[] = [];
    const s = {
      listSignals: () => Object.entries(IDS).map(([key, id]) => ({ key, id })),
      readAggregatesFor: (
        _l: string,
        want: readonly number[],
        a: number,
        b: number
      ) => {
        reads.push(new Date(a * 1000).toISOString());
        return rows.filter(
          r => want.includes(r.signalId) && r.ts >= a && r.ts < b
        );
      },
    } as unknown as Storage;
    return { s, reads };
  }
  const opts = { exportEur: 0.02, rte: 0.83, endDate: '2027-01-01' };

  it('0,56 kWh on the meter instead of the 0,14 of the quarter means', () => {
    const { s, reads } = world();
    const v = salderingView(s, KEYS, days, prices, opts);
    expect(v).toMatchObject({ days: 5, exportKwh: 0.56, extraEur: 0.19 });
    // 0,558 × (0,36 − 0,02) ÷ 5 days × 30,4
    expect(v.extraEurMonth).toBe(1.15);
    expect(reads).toHaveLength(5); // still one read per day
    // Without the counter: the quarter means, as before.
    const old = salderingView(
      s,
      { ...KEYS, returned: null },
      days,
      prices,
      opts
    );
    expect(old).toMatchObject({ days: 5, exportKwh: 0.14, extraEur: 0.05 });
    // The split of the sun and the battery stays as it was.
    expect(v.sunStoredKwh).toBe(old.sunStoredKwh);
  });

  it('a hole in a day: what went back meanwhile is counted, once', () => {
    // 11-12 from 12:00 to 13:15 nothing recorded: all feed-in of that day.
    const { s } = world((i, k) => i === 4 && k >= 48 && k < 53);
    const v = salderingView(s, KEYS, days, prices, opts);
    expect(v).toMatchObject({ days: 5, exportKwh: 0.56, extraEur: 0.19 });
    // The means lose that day altogether.
    expect(
      salderingView(s, { ...KEYS, returned: null }, days, prices, opts)
        .exportKwh
    ).toBe(0.09);
  });

  it('0.4.28: what the supplier pays, over the days with its rule only', () => {
    const { s } = world();
    const last = days[4]!;
    const worth = {
      key: 'leverancier x',
      supplier: 'Zonneplan',
      at: (spot: number | null) =>
        spot === null ? 0.02 : (spot + 0.0165) * 1.1,
    };
    const v = salderingView(s, KEYS, days, prices, {
      ...opts,
      worth,
      spots: new Map([[last.date, Array<number>(96).fill(0.1)]]),
    });
    // (0,10 + 0,0165) × 1,1 = 0,128; with the four fixed days 0,055.
    expect(v).toMatchObject({
      exportSupplier: 'Zonneplan',
      formulaDays: 1,
      ruleAvg: 0.128,
      exportAvg: 0.055,
    });
    // No day with market prices: nothing about the supplier.
    const none = salderingView(s, KEYS, days, prices, { ...opts, worth });
    expect(none).toMatchObject({ formulaDays: 0, ruleAvg: null });
    expect(none.exportSupplier).toBeUndefined();
  });
});

describe('today with the plugs (0.4.17)', () => {
  const flows: Flow[] = [
    { from: 'grid', to: 'house', w: 3000 },
    { from: 'battery', to: 'house', w: 1000 },
    { from: 'grid', to: 'battery', w: 2000 },
  ];

  it('gives each plug its share of every source, the rest stays the house', () => {
    const out = splitHouseByPlugs(flows, [
      { name: 'Servers', wh: 1600 },
      { name: 'TV', wh: 400 },
      { name: 'Lamp', wh: 5 },
    ]);
    expect(out).toEqual([
      { from: 'grid', to: 'house:Servers', w: 1200 },
      { from: 'grid', to: 'house:TV', w: 300 },
      { from: 'grid', to: 'house', w: 1500 },
      { from: 'battery', to: 'house:Servers', w: 400 },
      { from: 'battery', to: 'house:TV', w: 100 },
      { from: 'battery', to: 'house', w: 500 },
      { from: 'grid', to: 'battery', w: 2000 },
    ]);
  });

  it('scales plugs down to the house, and keeps up to 8', () => {
    const many = Array.from({ length: 10 }, (_, i) => ({
      name: `P${i}`,
      wh: 1000 - i,
    }));
    const out = splitHouseByPlugs(flows, many);
    const plugs = new Set(
      out.filter(f => f.to.startsWith('house:')).map(f => f.to)
    );
    expect(plugs.size).toBe(8);
    const house = out
      .filter(f => f.to === 'house' || f.to.startsWith('house:'))
      .reduce((s, f) => s + f.w, 0);
    expect(Math.abs(house - 4000)).toBeLessThanOrEqual(16);
    expect(out.some(f => f.to === 'house')).toBe(false);
  });

  it('adds the quarter means of a plug to Wh', () => {
    const storage = {
      listSignals: () => [{ key: 'tv/measure_power', id: 7 }],
      readAggregatesFor: () => [
        { signalId: 7, ts: 0, mean: 80 },
        { signalId: 7, ts: 900, mean: 120 },
        { signalId: 7, ts: 1800, mean: null },
      ],
    } as unknown as Storage;
    const wh = plugEnergyWh(
      storage,
      ['tv/measure_power', 'x/measure_power'],
      0,
      2700
    );
    expect(wh.get('tv/measure_power')).toBe(50);
    expect(wh.has('x/measure_power')).toBe(false);
  });
});
