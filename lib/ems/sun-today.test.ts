import { describe, expect, it } from 'vitest';
import type { Aggregate, Storage } from '../db/types';
import { measuredSolarKwh, measuredSolarQuarters } from './pv-guard';
import { solarKeys, sunToday } from './sun-today';

/**
 * 0.5.0: the sun measured so far today, per quarter, for the chart
 * Plan per kwartier; the same guarded readings as the widget Zon.
 */

const T0 = Date.parse('2026-12-17T11:00:00Z') / 1000;
const Q = 900;

function agg(
  signalId: number,
  ts: number,
  mean: number | null,
  over: Partial<Aggregate> = {}
): Aggregate {
  return {
    signalId,
    ts,
    n: 15,
    mean,
    min: mean,
    max: mean === null ? null : mean + 5,
    first: mean,
    last: mean,
    delta: null,
    rise: null,
    ...over,
  };
}

function storage(ids: Record<string, number>, rows: Aggregate[]): Storage {
  return {
    listSignals: () => Object.entries(ids).map(([key, id]) => ({ key, id })),
    readAggregatesFor: (
      _level: string,
      want: readonly number[],
      from: number,
      to: number
    ) =>
      rows.filter(r => want.includes(r.signalId) && r.ts >= from && r.ts < to),
  } as unknown as Storage;
}

const IDS = { 'roof/measure_power': 1, 'dc/measure_power': 2 };
const ROWS = [
  agg(1, T0 - Q, 800), // before the period: not counted
  agg(1, T0, 1000),
  agg(1, T0 + Q, 600),
  agg(2, T0, 200),
  agg(2, T0 + 2 * Q, 150.6),
  agg(1, T0 + 3 * Q, -20), // a meter below zero counts as nothing
  agg(1, T0 + 4 * Q, null), // no mean: left out
  agg(1, T0 + 5 * Q, 300, { n: 0 }), // no readings: left out
];
const KEYS = ['roof/measure_power', 'dc/measure_power'];

describe('measured solar energy (pv-guard, unchanged by 0.5.0)', () => {
  it('adds the quarters of all sources from the start on', () => {
    // (1000 + 600 + 200 + 150.6) W × 0.25 h = 487.65 Wh
    expect(measuredSolarKwh(storage(IDS, ROWS), KEYS, T0, T0 + 8 * Q)).toBe(
      0.49
    );
  });

  it('is null when no source was recorded', () => {
    expect(measuredSolarKwh(storage({}, ROWS), KEYS, T0, T0 + Q)).toBeNull();
    expect(measuredSolarKwh(storage(IDS, ROWS), [], T0, T0 + Q)).toBeNull();
  });

  it('counts a quarter in the dark as nothing', () => {
    const dark = (a: number) => a === T0;
    expect(
      measuredSolarKwh(storage(IDS, ROWS), KEYS, T0, T0 + 8 * Q, dark)
    ).toBe(0.19);
  });
});

describe('measured sun per quarter (0.5.0)', () => {
  it('per quarter, roof and battery together, in ms and whole W', () => {
    expect(
      measuredSolarQuarters(storage(IDS, ROWS), KEYS, T0, T0 + 8 * Q)
    ).toEqual([
      { t: T0 * 1000, w: 1200 },
      { t: (T0 + Q) * 1000, w: 600 },
      { t: (T0 + 2 * Q) * 1000, w: 151 },
      { t: (T0 + 3 * Q) * 1000, w: 0 },
    ]);
  });

  it('adds up to what the widget Zon says for the day', () => {
    const quarters = measuredSolarQuarters(
      storage(IDS, ROWS),
      KEYS,
      T0,
      T0 + 8 * Q
    )!;
    const kwh = quarters.reduce((s, q) => s + (q.w * 0.25) / 1000, 0);
    expect(Math.round(kwh * 100) / 100).toBe(
      measuredSolarKwh(storage(IDS, ROWS), KEYS, T0, T0 + 8 * Q)
    );
  });

  it('leaves out the dark and a reading that hangs', () => {
    // 39 W for two hours while the energy meter of the roof stands still.
    const ids = { ...IDS, 'roof/meter_power': 3 };
    const rows: Aggregate[] = [];
    for (let k = -4; k < 4; k++) {
      rows.push(
        agg(1, T0 + k * Q, 39, { min: 39, max: 39 }),
        agg(3, T0 + k * Q, 8000.03, { rise: 0, delta: 0 })
      );
    }
    rows.push(agg(2, T0 + 3 * Q, 50));
    const out = measuredSolarQuarters(storage(ids, rows), KEYS, T0, T0 + 4 * Q);
    expect(out).toEqual([{ t: (T0 + 3 * Q) * 1000, w: 50 }]);
    const dark = () => true;
    expect(
      measuredSolarQuarters(storage(IDS, ROWS), KEYS, T0, T0 + 8 * Q, dark)
    ).toEqual([]);
  });

  it('is null when no source was recorded', () => {
    expect(
      measuredSolarQuarters(storage({}, ROWS), KEYS, T0, T0 + Q)
    ).toBeNull();
  });
});

describe('the sun of today for the chart (0.5.0)', () => {
  const roles = {
    current: {
      grid: [{ deviceId: 'p1', capability: 'measure_power' }],
      pv_ac: [{ deviceId: 'roof', capability: 'measure_power' }],
      pv_dc: [{ deviceId: 'dc', capability: 'measure_power' }],
    },
  };

  it('takes the solar roles, as the widget Zon does', () => {
    expect(solarKeys(roles)).toEqual(KEYS);
    expect(solarKeys({ current: { pv_dc: roles.current.pv_dc } })).toEqual([
      'dc/measure_power',
    ]);
  });

  it('is empty without roles, with garbage, or without recordings', () => {
    for (const raw of [null, undefined, 'x', 42, [], { current: 'x' }, {}]) {
      expect(solarKeys(raw)).toEqual([]);
      expect(sunToday(storage(IDS, ROWS), raw, T0, T0 + Q)).toEqual([]);
    }
    expect(sunToday(storage({}, ROWS), roles, T0, T0 + Q)).toEqual([]);
  });

  it('gives the quarters of the period', () => {
    expect(sunToday(storage(IDS, ROWS), roles, T0, T0 + 2 * Q)).toEqual([
      { t: T0 * 1000, w: 1200 },
      { t: (T0 + Q) * 1000, w: 600 },
    ]);
  });
});
