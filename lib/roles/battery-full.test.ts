import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef, Storage } from '../db/types';
import {
  daysBetween,
  FULL_SEEN_PCT,
  lastFullFrom,
  readLastFull,
} from './battery-full';

/**
 * 0.5.5 (the maker, 18-12): "Laatst helemaal vol: N dagen
 * geleden" on tab Accu, from the day summaries of the charge and today's
 * quarters.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
// 01-12-2026 00:00 local time.
const D1 = Date.parse('2026-11-30T23:00:00Z') / 1000;
const DAY = 86400;
const SOC = 'bat/measure_battery';

function signal(key: string): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: 'S2400',
    title: capability,
    units: '%',
    kind: 'gauge',
  };
}

function row(signalId: number, ts: number, max: number, n = 15): Aggregate {
  return {
    signalId,
    ts,
    n,
    mean: max - 5,
    min: max - 10,
    max,
    first: max - 10,
    last: max,
    delta: null,
    rise: null,
  };
}

/** Day summaries of 01-12 to 10-12 and the quarters of 11-12 (today). */
function db(dayMax: number[], todayMax: number[]): Storage {
  const s = new SqliteStorage(sqlite, null);
  const id = s.ensureSignal(signal(SOC), D1);
  s.writeAggregates(
    'day',
    dayMax.map((max, i) => row(id, D1 + i * DAY, max))
  );
  const today = D1 + dayMax.length * DAY;
  s.writeAggregates(
    'quarter',
    todayMax.map((max, i) => row(id, today + i * 900, max))
  );
  return s;
}

describe('daysBetween', () => {
  it('counts calendar days, never below zero', () => {
    expect(daysBetween('2026-12-01', '2026-12-11')).toBe(10);
    expect(daysBetween('2026-12-11', '2026-12-11')).toBe(0);
    expect(daysBetween('2026-12-31', '2027-01-01')).toBe(1);
    // Over the clock change of March: still whole days.
    expect(daysBetween('2026-03-28', '2026-03-30')).toBe(2);
    expect(daysBetween('2026-12-11', '2026-12-01')).toBe(0);
    expect(daysBetween('x', '2026-12-01')).toBe(0);
  });
});

describe('lastFullFrom', () => {
  it('the last day the charge reached 99 %, with how far back it looked', () => {
    expect(FULL_SEEN_PCT).toBe(99);
    const rows = [
      { ts: D1, n: 96, max: 100 },
      { ts: D1 + 3 * DAY, n: 96, max: 99 },
      { ts: D1 + 4 * DAY, n: 96, max: 98.9 },
    ];
    expect(lastFullFrom(rows, '2026-12-11', AMS)).toEqual({
      date: '2026-12-04',
      daysAgo: 7,
      since: '2026-12-01',
    });
  });

  it('not full since the first day; nothing without a measured minute', () => {
    expect(
      lastFullFrom(
        [
          { ts: D1 + DAY, n: 96, max: 80 },
          // No minute measured: neither "full" nor "since".
          { ts: D1, n: 0, max: 100 },
        ],
        '2026-12-11',
        AMS
      )
    ).toEqual({ date: null, daysAgo: null, since: '2026-12-02' });
    expect(lastFullFrom([], '2026-12-11', AMS)).toBeNull();
    expect(
      lastFullFrom([{ ts: D1, n: 4, max: null }], '2026-12-11', AMS)
    ).toEqual({ date: null, daysAgo: null, since: '2026-12-01' });
  });
});

describe('readLastFull', () => {
  const now = D1 + 10 * DAY + 10 * 3600; // 11-12 10:00

  it('from the day summaries when today was not full', () => {
    const s = db([100, 60, 99, 70, 70, 70, 70, 70, 70, 70], [50, 60]);
    expect(readLastFull(s, SOC, D1, now, AMS)).toEqual({
      date: '2026-12-03',
      daysAgo: 8,
      since: '2026-12-01',
    });
    s.close();
  });

  it("today's quarters count before the day is summed up", () => {
    const s = db([70, 70, 70, 70, 70, 70, 70, 70, 70, 70], [80, 99.5, 97]);
    expect(readLastFull(s, SOC, D1, now, AMS)).toEqual({
      date: '2026-12-11',
      daysAgo: 0,
      since: '2026-12-01',
    });
    s.close();
  });

  it('never full since it looked back; no charge recorded: null', () => {
    const s = db([70, 70, 70], []);
    expect(readLastFull(s, SOC, D1, now, AMS)).toEqual({
      date: null,
      daysAgo: null,
      since: '2026-12-01',
    });
    expect(readLastFull(s, 'other/measure_battery', D1, now, AMS)).toBeNull();
    s.close();
    // A database that cannot be read: null, the page goes on.
    const broken = {
      listSignals: () => {
        throw new Error('closed');
      },
    } as unknown as Storage;
    expect(readLastFull(broken, SOC, D1, now, AMS)).toBeNull();
  });

  it('without day summaries: the quarters of the last two weeks', () => {
    const s = new SqliteStorage(sqlite, null);
    const id = s.ensureSignal(signal(SOC), D1);
    s.writeAggregates('quarter', [
      // 20 days ago: beyond the quarters read, so not seen.
      row(id, now - 20 * DAY, 100),
      row(id, now - 2 * DAY, 99),
      row(id, now - DAY, 90),
    ]);
    expect(readLastFull(s, SOC, D1, now, AMS)).toEqual({
      date: '2026-12-09',
      daysAgo: 2,
      since: '2026-12-09',
    });
    s.close();
  });
});
