import { describe, expect, it } from 'vitest';
import type { Aggregate, Storage } from '../db/types';
import type { Flow } from '../widgets/view';
import {
  energyQuarters,
  energyTotals,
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
    const t = energyTotals([NOON]);
    expect(t.flows).toEqual([
      { from: 'sun', to: 'house', w: 100 },
      { from: 'sun', to: 'battery', w: 50 },
      { from: 'sun', to: 'grid', w: 100 },
    ]);
    expect(t.selfPct).toBe(100);
    expect(t.sunUsedPct).toBe(60);
    expect(t.exportKwh).toBe(0.1);
    expect(t.sunToBatteryKwh).toBe(0.05);
  });

  it('a day of three quarters', () => {
    const t = energyTotals([NIGHT, null, NOON, EVENING]);
    expect(t.quarters).toBe(3);
    // house: 66 + 100 + 150 Wh; from the grid 66 + 25 Wh.
    expect(t.selfPct).toBe(71);
    expect(t.importKwh).toBe(0.1);
    expect(t.batteryOutKwh).toBe(0.13);
    expect(energyTotals([]).quarters).toBe(0);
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
