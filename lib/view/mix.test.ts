import { describe, expect, it } from 'vitest';
import { energyFlows, type Flow } from '../widgets/view';
import { houseMix, mixShares, sunMix } from './mix';

/** The shares only, key → percent. */
const pcts = (parts: ReturnType<typeof mixShares>): Record<string, number> =>
  Object.fromEntries(parts.map(p => [p.key, p.pct]));

describe('mixShares: whole percents that add up to 100', () => {
  it('the example of the card Nu: 404 W battery, 71 W sun, 10 W grid', () => {
    const p = mixShares([
      { key: 'sun', v: 71 },
      { key: 'battery', v: 404 },
      { key: 'grid', v: 10 },
    ]);
    expect(pcts(p)).toEqual({ sun: 15, battery: 83, grid: 2 });
    expect(p.reduce((s, x) => s + x.pct, 0)).toBe(100);
  });

  it('three equal parts: 34 + 33 + 33, the first one gets the extra percent', () => {
    const p = mixShares([
      { key: 'a', v: 1 },
      { key: 'b', v: 1 },
      { key: 'c', v: 1 },
    ]);
    expect(p.map(x => x.pct)).toEqual([34, 33, 33]);
  });

  it('rounding each on its own would give 101 or 99; this never does', () => {
    for (const v of [
      [1, 1, 1],
      [2, 2, 2, 3],
      [10, 10, 10, 10, 10, 10, 1],
      [0.5, 0.5, 99],
      [33.5, 33.5, 33],
      [1e-9, 1, 1e9],
    ]) {
      const p = mixShares(v.map((x, k) => ({ key: String(k), v: x })));
      expect(
        p.reduce((s, x) => s + x.pct, 0),
        v.join()
      ).toBe(100);
    }
  });

  it('a tiny share is kept (as "< 1 %"), with 0 % and the flag', () => {
    const p = mixShares([
      { key: 'battery', v: 600 },
      { key: 'grid', v: 2 },
    ]);
    expect(p).toEqual([
      { key: 'battery', v: 600, pct: 100, tiny: false },
      { key: 'grid', v: 2, pct: 0, tiny: true },
    ]);
  });

  it('0, below 0, NaN, Infinity and missing values are left out', () => {
    const p = mixShares([
      { key: 'sun', v: 0 },
      { key: 'battery', v: -404 },
      { key: 'grid', v: Number.NaN },
      { key: 'a', v: Number.POSITIVE_INFINITY },
      { key: 'b', v: null },
      { key: 'c', v: undefined },
      { key: 'house', v: 50 },
    ]);
    expect(p).toEqual([{ key: 'house', v: 50, pct: 100, tiny: false }]);
  });

  it('nothing at all: an empty bar', () => {
    expect(mixShares([])).toEqual([]);
    expect(mixShares([{ key: 'sun', v: 0 }])).toEqual([]);
    expect(mixShares([{ key: 'sun', v: -1 }])).toEqual([]);
  });
});

describe('houseMix and sunMix: from the energy flows', () => {
  it('now: the reading of 18-12 (Sunpura AI delivers 404 W)', () => {
    const flows = energyFlows({
      pvAcW: 71,
      pvDcW: 23,
      p1W: 10,
      batteryW: -404,
      houseW: 485,
    });
    expect(pcts(houseMix(flows))).toEqual({ sun: 15, battery: 83, grid: 2 });
    expect(houseMix(flows).map(p => p.v)).toEqual([71, 404, 10]);
  });

  it('the plugs of the house count as the house', () => {
    const flows = energyFlows({
      pvAcW: 0,
      pvDcW: 0,
      p1W: 300,
      batteryW: -300,
      houseW: 600,
      plugs: [
        { name: 'Tv', w: 150 },
        { name: 'Server', w: 200 },
      ],
    });
    expect(flows.some(f => f.to.startsWith('house:'))).toBe(true);
    expect(pcts(houseMix(flows))).toEqual({ battery: 50, grid: 50 });
  });

  it('today: zon | accu | net and huis | accu | teruggeleverd', () => {
    const flows: Flow[] = [
      { from: 'grid', to: 'house', w: 7400 },
      { from: 'sun', to: 'house', w: 1060 },
      { from: 'sun', to: 'grid', w: 40 },
      { from: 'sunDc', to: 'battery', w: 520 },
      { from: 'battery', to: 'house', w: 2050 },
      { from: 'grid', to: 'battery', w: 2400 },
      { from: 'grid', to: 'own', w: 700 },
      { from: 'sun', to: 'own', w: 30 },
    ];
    const house = houseMix(flows);
    expect(house.map(p => [p.key, p.v, p.pct])).toEqual([
      ['sun', 1060, 10],
      ['battery', 2050, 20],
      ['grid', 7400, 70],
    ]);
    const sun = sunMix(flows);
    expect(sun.map(p => [p.key, p.v, p.pct])).toEqual([
      ['house', 1060, 64],
      ['battery', 550, 33],
      ['grid', 40, 3],
    ]);
  });

  it('no sun: an empty sun bar; garbage flows are skipped', () => {
    expect(sunMix([{ from: 'grid', to: 'house', w: 100 }])).toEqual([]);
    expect(
      houseMix([
        null as unknown as Flow,
        { from: 'grid', to: 'house', w: -5 },
        { from: 'battery', to: 'grid', w: 300 },
      ])
    ).toEqual([]);
    expect(houseMix(undefined as unknown as Flow[])).toEqual([]);
  });
});
