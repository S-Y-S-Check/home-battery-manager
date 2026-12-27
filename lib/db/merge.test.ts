import { describe, expect, it } from 'vitest';
import { combineAggregates, preferKnown, signalKey } from './merge';
import type { Aggregate } from './types';

function agg(overrides: Partial<Aggregate>): Aggregate {
  return {
    signalId: 1,
    ts: 1000,
    n: 10,
    mean: 50,
    min: 40,
    max: 60,
    first: 45,
    last: 55,
    delta: null,
    rise: null,
    ...overrides,
  };
}

const EMPTY = agg({
  n: 0,
  mean: null,
  min: null,
  max: null,
  first: null,
  last: null,
});

describe('preferKnown', () => {
  it('keeps the target value when it is known', () => {
    expect(preferKnown(90, 80)).toBe(90);
    expect(preferKnown(0, 80)).toBe(0);
  });

  it('takes the old value where the target is unknown', () => {
    expect(preferKnown(null, 80)).toBe(80);
    expect(preferKnown(null, null)).toBeNull();
  });
});

describe('combineAggregates', () => {
  it('weights the mean by known minutes and spans min and max', () => {
    const a = combineAggregates(
      agg({ n: 15, mean: 80, min: 79, max: 81, first: 79, last: 81 }),
      agg({ n: 5, mean: 90, min: 89, max: 91, first: 89, last: 91 }),
      7
    );
    expect(a).toMatchObject({
      signalId: 7,
      n: 20,
      min: 79,
      max: 91,
      first: 79,
      last: 91,
    });
    expect(a.mean).toBeCloseTo(82.5, 9);
  });

  it('lets a part without known minutes add nothing', () => {
    const newer = agg({ mean: 90 });
    expect(combineAggregates(EMPTY, newer, 7)).toEqual({
      ...newer,
      signalId: 7,
    });
    const older = agg({ mean: 80, ts: 1000 });
    expect(combineAggregates(older, { ...EMPTY, ts: 1000 }, 7)).toEqual({
      ...older,
      signalId: 7,
    });
    expect(combineAggregates(EMPTY, EMPTY, 7).n).toBe(0);
  });

  it('adds counter deltas and rises, one side may lack them', () => {
    const a = combineAggregates(
      agg({ delta: 0.4, rise: 0.4 }),
      agg({ delta: 0.1, rise: null }),
      7
    );
    expect(a.delta).toBeCloseTo(0.5, 9);
    expect(a.rise).toBeCloseTo(0.4, 9);
  });
});

describe('signalKey', () => {
  it('joins device and capability', () => {
    expect(signalKey('bat-new', 'battery_min_soc')).toBe(
      'bat-new/battery_min_soc'
    );
  });
});
