import { describe, expect, it } from 'vitest';
import type { Aggregate } from '../db/types';
import {
  hangingQuarters,
  HANG_WINDOW_Q,
  meterKeyOf,
  pvGuard,
  resolutionOf,
} from './pv-guard';

const T0 = Date.parse('2026-12-10T16:00:00Z') / 1000;

function power(ts: number, w: number, min = w, max = w): Aggregate {
  return {
    signalId: 1,
    ts,
    n: 15,
    mean: w,
    min,
    max,
    first: w,
    last: w,
    delta: null,
    rise: null,
  };
}

// A meter reading with 0.01 kWh steps (8000.03), as PV Installatie's.
function meter(ts: number, rise: number, at = 8000.03): Aggregate {
  return {
    signalId: 2,
    ts,
    n: 15,
    mean: at,
    min: at,
    max: at + rise,
    first: at,
    last: Math.round((at + rise) * 1000) / 1000,
    delta: rise,
    rise,
  };
}

const quarters = (n: number): number[] =>
  Array.from({ length: n }, (_, i) => T0 + i * 900);

describe('meterKeyOf', () => {
  it('is the meter of the same device', () => {
    expect(meterKeyOf('c622/measure_power')).toBe('c622/meter_power');
    expect(meterKeyOf('dev/measure_power.pv1')).toBe('dev/meter_power');
  });
});

describe('hangingQuarters', () => {
  it('finds 39 W that hangs while the meter stands still (10-12 evening)', () => {
    const ts = quarters(8);
    const out = hangingQuarters(
      ts.map(t => power(t, 39)),
      ts.map(t => meter(t, 0))
    );
    // From the moment a whole hour hung: quarter 4 onwards.
    expect([...out]).toEqual(ts.slice(HANG_WINDOW_Q - 1));
  });

  it('keeps a real 39 W: the meter rises (08-12 midday)', () => {
    const ts = quarters(8);
    const rises = [0.01, 0, 0.01, 0.01, 0, 0.01, 0.01, 0];
    const out = hangingQuarters(
      ts.map(t => power(t, 39)),
      ts.map((t, i) => meter(t, rises[i]!))
    );
    expect(out.size).toBe(0);
  });

  it('keeps power that moves, also with a meter that only counts now and then', () => {
    const ts = quarters(8);
    const out = hangingQuarters(
      ts.map((t, i) => power(t, 200 + i, 150, 260)),
      ts.map(t => meter(t, 0))
    );
    expect(out.size).toBe(0);
  });

  it('keeps a small steady power that would not make the meter step', () => {
    const ts = quarters(8);
    const out = hangingQuarters(
      ts.map(t => power(t, 10)),
      ts.map(t => meter(t, 0))
    );
    expect(out.size).toBe(0);
  });

  it('cannot tell without a meter, or with only one known meter quarter', () => {
    const ts = quarters(6);
    expect(
      hangingQuarters(
        ts.map(t => power(t, 283)),
        []
      ).size
    ).toBe(0);
    expect(
      hangingQuarters(
        ts.map(t => power(t, 283)),
        [meter(ts[5]!, 0)]
      ).size
    ).toBe(0);
  });

  it('asks for more energy from a coarser meter (0.1 kWh steps)', () => {
    const ts = quarters(12);
    const coarse = ts.map((t, i) => meter(t, i === 0 ? 0.1 : 0, 8000.1));
    // 39 W for an hour = 0.039 kWh: no step of 0.1 kWh expected.
    expect(
      hangingQuarters(
        ts.map(t => power(t, 39)),
        coarse
      ).size
    ).toBe(0);
    // 400 W for an hour = 0.4 kWh: four steps expected, none came.
    expect(
      hangingQuarters(
        ts.map(t => power(t, 400)),
        coarse
      ).size
    ).toBeGreaterThan(0);
  });
});

describe('resolutionOf', () => {
  it('reads the step from the decimals of the readings', () => {
    expect(resolutionOf([meter(T0, 0, 8000.03)])).toBe(0.01);
    expect(resolutionOf([meter(T0, 0, 1961.545)])).toBe(0.001);
    expect(resolutionOf([meter(T0, 0, 8001.1), meter(T0, 0, 8000.03)])).toBe(
      0.01
    );
    // A whole reading alone says little: never coarser than 0.1 kWh.
    expect(resolutionOf([meter(T0, 0, 8000)])).toBe(0.1);
    expect(resolutionOf([])).toBe(0.01);
  });
});

describe('pvGuard', () => {
  it('zeroes a source when it is dark or when it hangs', () => {
    const zero = pvGuard([new Set([T0 + 900]), new Set()], t => t < T0);
    expect(zero(0, T0 - 900)).toBe(true); // dark
    expect(zero(0, T0 + 900)).toBe(true); // hangs
    expect(zero(0, T0)).toBe(false);
    expect(zero(1, T0 + 900)).toBe(false);
  });
});
