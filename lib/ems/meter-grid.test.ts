import { describe, expect, it } from 'vitest';
import type { Aggregate, Storage } from '../db/types';
import {
  energyQuarters,
  energyToday,
  energyTotals,
  type EnergyQuarter,
} from './day-energy';
import { meterGrid } from './meter-grid';

const q = (p1W: number, pvAcW = 0, batteryW: number | null = 0) =>
  ({ p1W, pvAcW, pvDcW: 0, batteryW, cellsW: null }) as EnergyQuarter;

describe('the grid today from the meter (0.4.29)', () => {
  it('counts short feed-in, and the house goes with it', () => {
    // Four quarters at 400 W on average; in two of them the house also gave
    // 0,05 kWh back for a moment, and took as much more.
    const quarters = [q(400), q(400), q(400), q(400)];
    const r = meterGrid(
      quarters,
      [0.1, 0.15, 0.1, 0.16],
      [0, 0.05, 0, 0.05],
      0.4
    );
    expect(r).toEqual({ importKwh: 0.51, exportKwh: 0.1, houseKwh: 0.41 });
  });

  it('a quarter without both counters keeps its mean, one without readings counts nowhere', () => {
    const quarters = [q(400), null, q(-800), q(400)];
    const r = meterGrid(
      quarters,
      [0.12, 3, null, 0.1],
      [0.02, 0, 0.5, null],
      0.2
    );
    expect(r).toEqual({ importKwh: 0.22, exportKwh: 0.22, houseKwh: 0.2 });
  });

  it('no counters, or counters that tell another story: the means stay', () => {
    const quarters = Array.from({ length: 40 }, () => q(1000));
    const none = Array<null>(40).fill(null);
    const zero = Array<number>(40).fill(0);
    expect(meterGrid(quarters, none, zero, 10)).toBeNull();
    expect(meterGrid(quarters, zero, none, 10)).toBeNull();
    expect(meterGrid([], [], [], 0)).toBeNull();
    // A counter that runs hours behind (10 kWh by the power, 5 counted).
    const late = quarters.map((_, k) => (k < 20 ? 0.25 : 0));
    expect(meterGrid(quarters, late, zero, 10)).toBeNull();
    // Within a few percent is the sampling of the power.
    const near = quarters.map(() => 0.256);
    expect(meterGrid(quarters, near, zero, 10)).toEqual({
      importKwh: 10.24,
      exportKwh: 0,
      houseKwh: 10.24,
    });
  });

  it('at random: the tiles add up (grid + sun + battery = house)', () => {
    let seed = 7;
    const rnd = (): number => {
      seed = (seed * 48271) % 2147483647;
      return seed / 2147483647;
    };
    for (let n = 0; n < 500; n++) {
      const count = 1 + Math.floor(rnd() * 96);
      const taken: Array<number | null> = [];
      const back: Array<number | null> = [];
      const quarters = Array.from({ length: count }, () => {
        const sun = rnd() < 0.5 ? 0 : rnd() * 3000;
        const bat = rnd() * 3000 - 800;
        const house = 100 + rnd() * 1500;
        const p1 = house - sun + bat;
        const both = rnd() < 0.3 ? rnd() * 0.05 : 0;
        const off = (rnd() - 0.5) * 0.002;
        taken.push(Math.max(0, (p1 * 0.25) / 1000) + both + Math.max(0, off));
        back.push(Math.max(0, (-p1 * 0.25) / 1000) + both + Math.max(0, -off));
        return rnd() < 0.03 ? null : q(p1, sun, bat);
      });
      const t = energyTotals(quarters);
      const r = meterGrid(quarters, taken, back, t.houseKwh);
      if (r === null) {
        expect(quarters.every(x => x === null)).toBe(true);
        continue;
      }
      expect(r.importKwh).toBeGreaterThanOrEqual(t.importKwh - 0.011);
      expect(r.exportKwh).toBeGreaterThanOrEqual(t.exportKwh - 0.011);
      const sum =
        r.importKwh -
        r.exportKwh +
        t.sunAcKwh +
        t.batteryOutKwh -
        t.batteryInKwh;
      expect(Math.abs(sum - r.houseKwh)).toBeLessThan(0.04); // six rounded
    }
  });
});

describe('energyToday reads the counters once, and keeps the split', () => {
  const T0 = 1797030000;
  const IDS: Record<string, number> = {
    'p1/measure_power': 1,
    'sock/measure_power': 4,
    'p1/meter_power.returned': 6,
    'p1/meter_power.consumed': 7,
  };
  const keys = {
    grid: 'p1/measure_power',
    pvAc: [],
    pvDc: [],
    batteryAc: ['sock/measure_power'],
    cells: null,
    returned: 'p1/meter_power.returned',
  };
  const consumed = 'p1/meter_power.consumed';
  const row = (
    signalId: number,
    k: number,
    mean: number,
    delta: number | null = null,
    last = mean
  ): Aggregate => ({
    signalId,
    ts: T0 + k * 900,
    n: 15,
    mean,
    min: mean,
    max: mean,
    first: delta === null ? mean : last - delta,
    last,
    delta,
    rise: delta,
  });
  const rows: Aggregate[] = [];
  for (let k = -9; k < 8; k++) {
    rows.push(
      row(1, k, 400),
      row(4, k, 40),
      row(6, k, 0, 0.02, 10 + (k + 10) * 0.02),
      row(7, k, 0, 0.12, 50 + (k + 10) * 0.12)
    );
  }
  let reads = 0;
  const storage = {
    listSignals: () => Object.entries(IDS).map(([key, id]) => ({ key, id })),
    readAggregatesFor: (_l: string, want: number[], a: number, b: number) => {
      reads++;
      return rows.filter(
        r => want.includes(r.signalId) && r.ts >= a && r.ts < b
      );
    },
  } as unknown as Storage;

  it('with both counters; without one the means, as before', () => {
    const to = T0 + 8 * 900 + 400; // in the middle of a quarter
    const old = energyTotals(energyQuarters(storage, keys, T0, to));
    reads = 0;
    const t = energyToday(storage, { ...keys, consumed }, T0, to);
    expect(reads).toBe(1);
    // 0.5.5: the flows follow the counters (`meterSplit`); here the same,
    // as the battery only takes in: nothing it or the sun gave the house
    // can have gone back instead.
    expect(t).toEqual({
      ...old,
      dayS: T0, // 0.7.0
      missing: 0, // 0.6.9
      meter: { importKwh: 0.96, exportKwh: 0.16, houseKwh: 0.72 },
      // 0.7.0: the readings; between them the same 0,96 and 0,16.
      stands: {
        taken: { start: 51.08, end: 52.04, to: T0 + 8 * 900 },
        back: { start: 10.18, end: 10.34, to: T0 + 8 * 900 },
      },
      flowsByMeter: true,
    });
    expect(old).toMatchObject({ importKwh: 0.8, exportKwh: 0, houseKwh: 0.72 });
    expect(energyToday(storage, keys, T0, to)).toEqual({
      ...old,
      dayS: T0,
      missing: 0,
      stands: {
        taken: null,
        back: { start: 10.18, end: 10.34, to: T0 + 8 * 900 },
      },
      meter: null,
    });
    expect(
      energyToday(storage, { ...keys, grid: null, consumed }, T0, to).meter
    ).toBeNull();
  });
});
