import { describe, expect, it } from 'vitest';
import { batteryMix, houseMix, sunMix } from '../view/mix';
import type { Flow } from '../widgets/view';
import { energyTotals, meterSplit, type EnergyQuarter } from './day-energy';
import { meterGrid } from './meter-grid';

/**
 * 0.5.5 (owner, 18-12, screenshot "Vandaag tot nu"): the bars said the
 * house used 0,36 + 6,54 + 2,13 = 9,03 kWh while the tile Huis said 8,65;
 * the grid meter counted 0,33 kWh out, but the sun bar said 100 % used and
 * no bar showed the battery giving to the grid. The flows now follow the
 * meter's counters per quarter, as the tiles do.
 */

const q = (
  p1W: number,
  batteryW: number,
  pvAcW = 0,
  pvDcW = 0
): EnergyQuarter => ({ p1W, pvAcW, pvDcW, batteryW, cellsW: null });

/** n times the same quarter, with what the counters said of it (kWh). */
const times = (
  n: number,
  quarter: EnergyQuarter,
  taken: number,
  back: number
): Array<[EnergyQuarter, number, number]> =>
  Array.from({ length: n }, () => [quarter, taken, back]);

/**
 * A day with the totals of 18-12: the night charging from the grid, a few
 * quarters of sun (roof and the panels on the battery) while the battery
 * delivers, and the battery delivering the rest of the day while the house
 * now and then gives a little back within a quarter.
 */
const DAY = [
  ...times(14, q(1400, 1000), 0.35, 0),
  ...times(4, q(0, -500, 360, 120), 0.03, 0.03),
  ...times(1, q(-200, -800), 0.01, 0.06),
  ...times(17, q(160, -1240), 0.025, 0.005),
  ...times(1, q(200, -1240), 0.05, 0.04),
  ...times(1, q(0, -1240), 0.025, 0.025),
];
const QUARTERS = DAY.map(d => d[0]);
const TAKEN = DAY.map(d => d[1]);
const BACK = DAY.map(d => d[2]);

const wh = (flows: readonly Flow[], from: string, to: string): number =>
  flows
    .filter(f => f.from === from && (f.to === to || f.to.startsWith(`${to}:`)))
    .reduce((s, f) => s + f.w, 0);
const sum = (parts: ReadonlyArray<{ v: number }>): number =>
  parts.reduce((s, p) => s + p.v, 0);

describe('“Vandaag tot nu” adds up to its tiles (0.5.5, 18-12)', () => {
  const means = energyTotals(QUARTERS);
  const meter = meterGrid(QUARTERS, TAKEN, BACK, means.houseKwh)!;
  const split = meterSplit(QUARTERS, TAKEN, BACK);

  it('the tiles of 18-12', () => {
    expect(means).toMatchObject({
      sunKwh: 0.48,
      sunAcKwh: 0.36,
      sunDcKwh: 0.12,
      batteryOutKwh: 6.59,
      batteryInKwh: 3.5,
    });
    expect(meter).toEqual({ importKwh: 5.53, exportKwh: 0.33, houseKwh: 8.65 });
  });

  it('0.5.4: the means gave 0,36 + 6,54 + 2,13 = 9,03 and no battery to the grid but 0,05', () => {
    expect(houseMix(means.flows).map(p => p.v)).toEqual([360, 6540, 2130]);
    expect(sum(houseMix(means.flows))).toBe(9030);
    expect(wh(means.flows, 'battery', 'grid')).toBe(50);
    expect(sunMix(means.flows).map(p => p.key)).toEqual(['house', 'battery']);
  });

  it('by the counters: the house bar is the tile Huis', () => {
    const house = houseMix(split.flows);
    expect(house.map(p => [p.key, p.v])).toEqual([
      ['sun', 360],
      ['battery', 6260],
      ['grid', 2030],
    ]);
    expect(sum(house)).toBe(meter.houseKwh * 1000);
  });

  it('the grid gave the house and the battery what the counter took in', () => {
    expect(wh(split.flows, 'grid', 'house')).toBe(2030);
    expect(
      wh(split.flows, 'grid', 'house') +
        wh(split.flows, 'grid', 'battery') +
        wh(split.flows, 'grid', 'own')
    ).toBe(meter.importKwh * 1000);
  });

  it('what went back shows: out of the battery, the sun went to the house', () => {
    expect(wh(split.flows, 'battery', 'grid')).toBe(330);
    expect(wh(split.flows, 'sun', 'grid')).toBe(0);
    // The bar of the battery is the tile Accu (eruit).
    const bat = batteryMix(split.flows);
    expect(bat.map(p => [p.key, p.v, p.pct])).toEqual([
      ['house', 6260, 95],
      ['grid', 330, 5],
    ]);
    expect(sum(bat)).toBe(means.batteryOutKwh * 1000);
  });

  it('the sun bar is the tile Zon, and the shares go with the bars', () => {
    expect(sum(sunMix(split.flows))).toBe(means.sunKwh * 1000);
    expect(split.sunUsedPct).toBe(100);
    // (8,65 − 2,03) / 8,65
    expect(split.selfPct).toBe(77);
    expect(split.sunToBatteryKwh).toBe(0);
  });
});

describe('meterSplit, quarter by quarter (0.5.5)', () => {
  it('a quarter without both counters keeps the means, as energyTotals', () => {
    const quarters = [q(400, 40), null, q(-300, -800, 200)];
    const split = meterSplit(quarters, [null, 1, 0.1], [0, 0, null]);
    expect(split.flows).toEqual(energyTotals(quarters).flows);
  });

  it('given back in a sunny quarter while the battery charges: from the sun', () => {
    // 1000 W sun, 600 W into the battery, the house 400 W; the meter took
    // 0,02 and gave 0,02 kWh back within the quarter.
    const split = meterSplit([q(0, 600, 1000)], [0.02], [0.02]);
    expect(split.flows).toEqual([
      { from: 'sun', to: 'house', w: 80 },
      { from: 'sun', to: 'battery', w: 150 },
      { from: 'sun', to: 'grid', w: 20 },
      { from: 'grid', to: 'house', w: 20 },
    ]);
    expect(split.sunUsedPct).toBe(92);
    expect(split.sunToBatteryKwh).toBe(0.15);
  });

  it('the battery first, then the sun; more than they gave the house stays out', () => {
    // House 600 W: sun 100 W, battery 200 W, grid 300 W (0,075 kWh net);
    // the meter: 0,2 in and 0,125 back. The battery and the sun gave the
    // house 0,075 kWh: that much can have gone back instead.
    const split = meterSplit([q(300, -200, 100)], [0.2], [0.125]);
    expect(split.flows).toEqual([
      { from: 'grid', to: 'house', w: 150 },
      { from: 'battery', to: 'grid', w: 50 },
      { from: 'sun', to: 'grid', w: 25 },
    ]);
  });

  it('small flows count too: no 5 W limit per quarter', () => {
    const split = meterSplit([q(100, 0, 3)], [0.025], [0]);
    expect(wh(split.flows, 'sun', 'house')).toBe(1);
    expect(wh(split.flows, 'grid', 'house')).toBe(25);
  });

  it('nothing measured: no flows and no shares', () => {
    expect(meterSplit([null, null], [0.1, 0.1], [0, 0])).toEqual({
      flows: [],
      selfPct: null,
      sunUsedPct: null,
      sunToBatteryKwh: 0,
    });
  });
});
