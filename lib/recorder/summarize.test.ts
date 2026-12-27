import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, RawRow } from '../db/types';
import {
  minuteValues,
  rollup,
  summarizeQuarter,
  summarizeValues,
} from './summarize';
import { clampRetentionDays, META, Summarizer } from './summarizer';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const Q = 1_796_000_400; // a quarter boundary (UTC)
const m = (i: number): number => Q + i * 60;
const raw = (
  signalId: number,
  minute: number,
  value: number | null
): RawRow => ({
  signalId,
  ts: m(minute),
  value,
});
const allMinutes = Array.from({ length: 15 }, (_, i) => m(i));

describe('minuteValues', () => {
  it('carries a value forward until it changes', () => {
    expect(
      minuteValues(allMinutes.slice(0, 5), [raw(1, 0, 10), raw(1, 3, 20)])
    ).toEqual([10, 10, 10, 20, 20]);
  });

  it('counts only recorded minutes (a gap is not carried over)', () => {
    expect(minuteValues([m(0), m(1), m(10)], [raw(1, 0, 10)])).toEqual([
      10, 10, 10,
    ]);
  });

  it('stops at an unknown value and starts again at the next known one', () => {
    expect(
      minuteValues(allMinutes.slice(0, 6), [
        raw(1, 0, 1),
        raw(1, 2, null),
        raw(1, 4, 5),
      ])
    ).toEqual([1, 1, 5, 5]);
  });

  it('has nothing before a signal’s first value', () => {
    expect(minuteValues(allMinutes.slice(0, 4), [raw(1, 2, 7)])).toEqual([
      7, 7,
    ]);
  });
});

describe('summarizeValues', () => {
  it('gives mean, min, max, first and last for a gauge', () => {
    const a = summarizeValues(1, Q, 'gauge', [400, 500, 600], null);
    expect(a).toEqual({
      signalId: 1,
      ts: Q,
      n: 3,
      mean: 500,
      min: 400,
      max: 600,
      first: 400,
      last: 600,
      delta: null,
      rise: null,
    });
  });

  it('counts a counter from the previous quarter’s last value', () => {
    const a = summarizeValues(1, Q, 'counter', [100.2, 100.3, 100.5], 100.1);
    expect(a.delta).toBeCloseTo(0.4, 9);
    expect(a.rise).toBeCloseTo(0.4, 9);
  });

  it('gives a net meter that runs backwards a negative delta', () => {
    // Exporting: the net counter goes down 0.2, then up 0.1.
    const a = summarizeValues(1, Q, 'counter', [50.0, 49.8, 49.9], 50.0);
    expect(a.delta).toBeCloseTo(-0.1, 9);
    expect(a.rise).toBeCloseTo(0.1, 9);
  });

  it('keeps a daily reset out of the rise', () => {
    const a = summarizeValues(1, Q, 'counter', [7.3, 7.4, 0, 0.1], 7.2);
    expect(a.rise).toBeCloseTo(0.3, 9);
    expect(a.delta).toBeCloseTo(0.1 - 7.2, 9);
  });

  it('starts a counter at its first value without a previous quarter', () => {
    const a = summarizeValues(1, Q, 'counter', [10, 11], null);
    expect(a.delta).toBe(1);
    expect(a.rise).toBe(1);
  });

  it('gives the share of minutes a boolean was on', () => {
    expect(summarizeValues(1, Q, 'bool', [1, 1, 0, 0], null).mean).toBe(0.5);
  });

  it('marks a quarter with no known value by n = 0', () => {
    expect(summarizeValues(1, Q, 'counter', [], 3)).toMatchObject({
      n: 0,
      mean: null,
      delta: null,
    });
  });
});

describe('summarizeQuarter', () => {
  it('summarises every signal found in the raw rows', () => {
    const out = summarizeQuarter({
      ts: Q,
      minutes: allMinutes,
      raw: [raw(2, 0, 5), raw(1, 0, 100), raw(1, 14, 101)],
      kinds: new Map([
        [1, 'counter'],
        [2, 'gauge'],
      ]),
      previous: new Map([[1, 99]]),
    });
    expect(out.map(a => a.signalId)).toEqual([1, 2]);
    expect(out[0]).toMatchObject({ n: 15, first: 100, last: 101, delta: 2 });
    expect(out[1]).toMatchObject({ n: 15, mean: 5 });
  });
});

describe('rollup', () => {
  const part = (ts: number, over: Partial<Aggregate>): Aggregate => ({
    signalId: 1,
    ts,
    n: 15,
    mean: 0,
    min: 0,
    max: 0,
    first: 0,
    last: 0,
    delta: null,
    rise: null,
    ...over,
  });

  it('weights means by minutes and adds counter deltas', () => {
    const hour = rollup(1, Q, [
      part(Q + 900, {
        n: 5,
        mean: 300,
        min: 200,
        max: 400,
        first: 10,
        last: 11,
        delta: 1,
        rise: 1,
      }),
      part(Q, {
        n: 15,
        mean: 100,
        min: 50,
        max: 150,
        first: 9,
        last: 10,
        delta: 1,
        rise: 1.5,
      }),
    ]);
    expect(hour).toEqual({
      signalId: 1,
      ts: Q,
      n: 20,
      mean: 150,
      min: 50,
      max: 400,
      first: 9,
      last: 11,
      delta: 2,
      rise: 2.5,
    });
  });

  it('leaves the mean empty when no minute was known', () => {
    expect(rollup(1, Q, [part(Q, { n: 0, mean: null })]).mean).toBeNull();
  });
});

describe('Summarizer (with SQLite)', () => {
  function seed(
    storage: SqliteStorage,
    minutes: number[],
    value: (i: number) => number
  ): number {
    const id = storage.ensureSignal(
      {
        key: 'p1/meter_power.consumed',
        deviceId: 'p1',
        capability: 'meter_power.consumed',
        deviceName: 'P1',
        title: 'Consumed',
        units: 'kWh',
        kind: 'counter',
      },
      Q
    );
    let last: number | null = null;
    for (const i of minutes) {
      const v = value(i);
      const ts = Q + i * 60;
      const rows =
        v !== last || ts % 900 === 0 ? [{ signalId: id, ts, value: v }] : [];
      storage.writeMinute({ ts, ok: 1, failed: 0 }, rows);
      last = v;
    }
    return id;
  }

  it('builds quarters, hours and a local day, restart-safe', () => {
    const storage = new SqliteStorage(sqlite, null);
    // Local midnight in Amsterdam (winter), so the day is complete.
    const dayStart = Date.parse('2026-11-29T23:00:00Z') / 1000;
    const offset = (dayStart - Q) / 60;
    // A counter rising 0.01 kWh per minute for one local day + 1 hour.
    const minutes = Array.from({ length: 25 * 60 }, (_, i) => offset + i);
    const id = seed(
      storage,
      minutes,
      i => Math.round((i - offset) * 10) / 1000
    );
    const summarizer = new Summarizer(storage, () => 'Europe/Amsterdam');
    const now = dayStart + 25 * 3600 + 5;
    // Several runs: each is capped, like minutes passing.
    let total = { quarters: 0, hours: 0, days: 0 };
    for (let i = 0; i < 5; i++) {
      const r = summarizer.run(now);
      total = {
        quarters: total.quarters + r.quarters,
        hours: total.hours + r.hours,
        days: total.days + r.days,
      };
    }
    expect(total.quarters).toBe(100);
    expect(total.hours).toBe(25);
    expect(total.days).toBe(1);
    const day = storage.readAggregates('day', dayStart, dayStart + 1);
    expect(day).toHaveLength(1);
    expect(day[0]?.signalId).toBe(id);
    // 1440 minutes of 0.01 kWh, less the first minute (no previous value).
    expect(day[0]?.delta).toBeCloseTo(14.39, 6);
    expect(day[0]?.n).toBe(1440);
    // Running again changes nothing.
    expect(summarizer.run(now)).toEqual({ quarters: 0, hours: 0, days: 0 });
    expect(storage.getMeta(META.dayNext)).toBe(String(dayStart + 86400));
  });

  it('jumps over a gap of days without summarising empty quarters', () => {
    const storage = new SqliteStorage(sqlite, null);
    seed(storage, [0, 1, 2, 3 * 24 * 60, 3 * 24 * 60 + 1], () => 1);
    const summarizer = new Summarizer(storage, () => 'UTC');
    const r = summarizer.run(Q + 3 * 86400 + 3600);
    expect(r.quarters).toBe(2);
    expect(storage.readAggregates('quarter', 0, Q * 2)).toHaveLength(2);
  });

  it('prunes raw minutes once a day, never before they are summarised', () => {
    const storage = new SqliteStorage(sqlite, null);
    seed(
      storage,
      Array.from({ length: 120 }, (_, i) => i),
      i => i
    );
    const summarizer = new Summarizer(storage, () => 'UTC');
    // Nothing summarised yet: retention 1 day at 10 days later prunes nothing.
    const later = Q + 10 * 86400;
    expect(summarizer.pruneIfDue(later, 1, '2026-12-10')).toMatchObject({
      raw: 0,
      minutes: 0,
    });
    summarizer.run(Q + 7200 + 60);
    // Same day: not again.
    expect(summarizer.pruneIfDue(later, 1, '2026-12-10')).toBeNull();
    const result = summarizer.pruneIfDue(later, 1, '2026-12-11');
    expect(result?.minutes).toBe(120);
    expect(storage.readAggregates('quarter', 0, Q * 2)).toHaveLength(8);
  });

  it('clamps the retention setting', () => {
    expect(clampRetentionDays(undefined)).toBe(90);
    expect(clampRetentionDays('30')).toBe(30);
    expect(clampRetentionDays(0)).toBe(1);
    expect(clampRetentionDays(99999)).toBe(3650);
    expect(clampRetentionDays('x')).toBe(90);
  });
});
