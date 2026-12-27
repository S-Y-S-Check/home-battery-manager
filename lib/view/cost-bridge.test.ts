import { describe, expect, it } from 'vitest';
import type { DiffSplit } from '../ems/evaluate';
import { BRIDGE_MIN_EUR, costBridge } from './cost-bridge';

/**
 * 0.5.4 (idea 1, "Kostenbrug"): the difference with "no battery" as steps
 * from 0. The numbers of the sketch are the owner's ten days: stand-
 * by € 3,22, loss € 2,90, shifting earned € 3,75, together € 2,37 dearer.
 */

const split = (
  standby: number,
  loss: number,
  shift: number,
  sun = 0
): DiffSplit => ({ standby, loss, shift, sun });

describe('costBridge: the steps of the bridge', () => {
  it('the ten days of the sketch: two costs, one gain, the sun left out', () => {
    const b = costBridge(split(3.22, 2.9, 3.75), 2.37)!;
    expect(b.steps).toEqual([
      { part: 'standby', eur: 3.22, from: 0, to: 3.22 },
      { part: 'loss', eur: 2.9, from: 3.22, to: 6.12 },
      { part: 'shift', eur: -3.75, from: 6.12, to: 2.37 },
    ]);
    expect(b.total).toBe(2.37);
    expect(b.main).toBe('standby');
    // Shifting had to earn € 6,12 to break even; it earned € 3,75.
    expect(b.even).toEqual({ need: 6.12, got: 3.75, pct: 61 });
    expect([b.lo, b.hi]).toEqual([0, 6.12]);
  });

  it('the steps add up to the total; each starts where the one before ended', () => {
    const cases: DiffSplit[] = [
      split(0.31, 0.12, 0.01),
      split(0.4, 0.33, 1.04),
      split(1.47, 1.06, 2.42, 0.2),
      split(0.29, -0.03, 0.5, -0.1),
    ];
    for (const s of cases) {
      const b = costBridge(s)!;
      const sum = b.steps.reduce((x, st) => x + st.eur, 0);
      expect(sum).toBeCloseTo(b.total, 9);
      expect(b.steps[b.steps.length - 1]!.to).toBeCloseTo(b.total, 9);
      expect(b.steps[0]!.from).toBe(0);
      b.steps.forEach((st, i) => {
        if (i > 0) expect(st.from).toBe(b.steps[i - 1]!.to);
        expect(st.to).toBeCloseTo(st.from + st.eur, 9);
      });
    }
  });

  it('signs: stand-by and loss cost (+), shifting and the sun earn (−)', () => {
    const b = costBridge(split(0.3, 0.2, 0.4, 0.15))!;
    expect(b.steps.map(s => [s.part, s.eur])).toEqual([
      ['standby', 0.3],
      ['loss', 0.2],
      ['shift', -0.4],
      ['sun', -0.15],
    ]);
    expect(b.total).toBe(-0.05);
  });

  it('a battery that saved money: the total below 0, the biggest gain named', () => {
    const b = costBridge(split(0.3, 0.2, 1.2, 0.1), -0.8)!;
    expect(b.total).toBe(-0.8);
    expect(b.main).toBe('shift');
    // Nothing to break even: it earned more than it cost.
    expect(b.even).toBeNull();
    expect([b.lo, b.hi]).toEqual([-0.8, 0.5]);
    // The sun can weigh most.
    expect(costBridge(split(0.1, 0.1, 0.2, 0.9))!.main).toBe('sun');
  });

  it('shifting that cost money (charged dear, given cheap) is a cost step', () => {
    const b = costBridge(split(0.3, 0.2, -0.45))!;
    expect(b.steps[2]).toEqual({
      part: 'shift',
      eur: 0.45,
      from: 0.5,
      to: 0.95,
    });
    expect(b.main).toBe('shift');
    expect(b.even).toBeNull();
  });

  it('a little loss below 0 (the meters) stays as a short gain step', () => {
    const b = costBridge(split(0.3, -0.02, 0.1))!;
    expect(b.steps[1]).toEqual({
      part: 'loss',
      eur: -0.02,
      from: 0.3,
      to: 0.28,
    });
  });

  it('all zero: no steps, no direction, nothing to break even', () => {
    const b = costBridge(split(0, 0, 0, 0), 0)!;
    expect(b).toEqual({
      steps: [],
      total: 0,
      main: null,
      even: null,
      lo: 0,
      hi: 0,
    });
    // Below half a cent is € 0,00: left out as well.
    const tiny = costBridge(split(0.004, -0.004, 0.0049, 0))!;
    expect(tiny.steps).toEqual([]);
    expect(tiny.main).toBeNull();
    expect(BRIDGE_MIN_EUR).toBe(0.005);
  });

  it('the total of the meter wins over the sum of the rounded parts', () => {
    const b = costBridge(split(1.47, 1.06, 2.42), 0.12)!;
    expect(b.total).toBe(0.12);
    expect(costBridge(split(1.47, 1.06, 2.42))!.total).toBe(0.11);
    expect(costBridge(split(1.47, 1.06, 2.42), null)!.total).toBe(0.11);
    expect(costBridge(split(1.47, 1.06, 2.42), NaN)!.total).toBe(0.11);
    // A total of about 0 names no part.
    expect(costBridge(split(0.3, 0.2, 0.5), 0.004)!.main).toBeNull();
  });

  it('a missing or broken split gives null', () => {
    expect(costBridge(null)).toBeNull();
    expect(costBridge(undefined, 1)).toBeNull();
    expect(costBridge({ ...split(1, 1, 1), loss: NaN })).toBeNull();
    expect(
      costBridge({ ...split(1, 1, 1), shift: '1' } as unknown as DiffSplit)
    ).toBeNull();
    expect(
      costBridge({ standby: 1, loss: 1 } as unknown as DiffSplit)
    ).toBeNull();
  });
});
