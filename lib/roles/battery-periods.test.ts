import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { BalanceDay } from './battery-balance';
import {
  addDays,
  BALANCE_SOURCE,
  fillDays,
  keptDays,
  sumPeriods,
  weekday,
} from './battery-periods';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';

function day(date: string, over: Partial<BalanceDay> = {}): BalanceDay {
  return {
    date,
    quarters: 96,
    meterInKwh: 3,
    meterOutKwh: 2,
    batteryInKwh: 2.8,
    batteryOutKwh: 2.1,
    pvDcKwh: 0.5,
    standbyW: 36,
    socStart: 30,
    socEnd: 30,
    efficiency: null,
    ...over,
  };
}

describe('week, month and year of the battery balance (0.3.7)', () => {
  it('knows the dates and weekdays', () => {
    expect(weekday('2026-12-06')).toBe(0); // Sunday
    expect(weekday('2026-12-12')).toBe(6); // Saturday
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('sums a week from Sunday when chosen, a whole month and the year', () => {
    // Tuesday 08-12-2026: this week 06–12-12, last week 29-11 – 05-12.
    const days = [
      day('2026-11-29'),
      day('2026-12-05', { socEnd: 40 }),
      day('2026-12-06', { socStart: 40 }),
      day('2026-12-07'),
      day('2026-12-08', { quarters: 0 }), // empty: not counted
    ];
    const p = sumPeriods(days, '2026-12-08', 7.2, 0);
    expect(p.map(x => [x.kind, x.from, x.to, x.days, x.partial])).toEqual([
      ['week', '2026-12-06', '2026-12-12', 2, true],
      ['week', '2026-11-29', '2026-12-05', 2, false],
      ['month', '2026-12-01', '2026-12-31', 3, true],
      ['month', '2026-11-01', '2026-11-30', 1, false],
      ['year', '2026-01-01', '2026-12-31', 4, true],
    ]);
    const week = p[0]!;
    expect(week.meterInKwh).toBe(6);
    expect(week.meterOutKwh).toBe(4);
    expect(week.pvDcKwh).toBe(1);
    // 0.5.1: 40 → 30 % over the week: 0,72 kWh (of 7,2) came out of it.
    expect(week.efficiency).toBe(Math.round((4 / (7 + 0.72)) * 1000) / 1000);
    expect([week.socStart, week.standbyW]).toEqual([40, 36]);
    expect(p[1]!.socEnd).toBe(40);
  });

  it('0.6.3: a week from Monday, unless Sunday is chosen', () => {
    // Tuesday 08-12-2026: this week 07–13-12, last week 30-11 – 06-12.
    const days = [
      day('2026-11-29'),
      day('2026-12-05'),
      day('2026-12-06'),
      day('2026-12-07'),
    ];
    const p = sumPeriods(days, '2026-12-08', 7.2);
    expect(p.slice(0, 2).map(x => [x.kind, x.from, x.to, x.days])).toEqual([
      ['week', '2026-12-07', '2026-12-13', 1],
      ['week', '2026-11-30', '2026-12-06', 2],
    ]);
    expect(sumPeriods(days, '2026-12-08', 7.2, 1)).toEqual(p);
    // Months and years do not depend on it.
    expect(sumPeriods(days, '2026-12-08', 7.2, 0).slice(2)).toEqual(p.slice(2));
    // On a Sunday: the last day of this week, or the first one.
    const from = (start: 0 | 1): string =>
      sumPeriods([day('2026-12-13')], '2026-12-13', 7.2, start)[0]!.from;
    expect([from(1), from(0)]).toEqual(['2026-12-07', '2026-12-13']);
  });

  it('takes last year and December in January', () => {
    const p = sumPeriods([day('2026-12-30')], '2027-01-02');
    expect(p.map(x => [x.kind, x.from, x.partial])).toEqual([
      ['week', '2026-12-28', true],
      ['month', '2026-12-01', false],
      ['year', '2026-01-01', false],
    ]);
  });

  it('works out finished days once and keeps them', () => {
    const s = new SqliteStorage(sqlite, null);
    const sig = (key: string, units = 'W'): SignalDef => {
      const [deviceId = '', capability = ''] = key.split('/');
      return {
        key,
        deviceId,
        capability,
        deviceName: deviceId,
        title: capability,
        units,
        kind: 'gauge',
      };
    };
    const start = Date.parse('2026-12-06T23:00:00Z') / 1000; // 07-12 local
    const meter = s.ensureSignal(sig('socket/measure_power'), start);
    const battery = s.ensureSignal(sig('bat/measure_power'), start);
    const q = (signalId: number, ts: number, mean: number): Aggregate => ({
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
    });
    // 07-12: 4 quarters charging 1 000 W, 4 discharging 500 W.
    const rows: Aggregate[] = [];
    for (let i = 0; i < 8; i++) {
      const ts = start + i * 900;
      const w = i < 4 ? 1000 : -500;
      rows.push(q(meter, ts, w), q(battery, ts, w));
    }
    s.writeAggregates('quarter', rows);
    const keys = {
      meter: 'socket/measure_power',
      battery: 'bat/measure_power',
      soc: null,
      pv: [],
    };
    const first = fillDays(
      s,
      keys,
      'bat',
      new Set(),
      '2026-12-09',
      '2026-12-01',
      AMS
    );
    // 08-12 back to 01-12: 8 days, only 07-12 had values.
    expect(first.map(d => [d.date, d.quarters])).toEqual([
      ['2026-12-08', 0],
      ['2026-12-07', 8],
      ['2026-12-06', 0],
      ['2026-12-05', 0],
      ['2026-12-04', 0],
      ['2026-12-03', 0],
      ['2026-12-02', 0],
      ['2026-12-01', 0],
    ]);
    const from = Date.parse('2026-11-30T23:00:00Z') / 1000;
    const kept = keptDays(s, 'bat', from, start + 3 * 86400);
    expect(kept).toHaveLength(8);
    expect(kept.find(d => d.date === '2026-12-07')).toMatchObject({
      meterInKwh: 1,
      meterOutKwh: 0.5,
    });
    // Nothing left to do.
    expect(
      fillDays(
        s,
        keys,
        'bat',
        new Set(kept.map(d => d.date)),
        '2026-12-09',
        '2026-12-01',
        AMS
      )
    ).toEqual([]);
    // A damaged row is skipped (and worked out again later).
    s.writeContext([
      { ts: from, source: BALANCE_SOURCE, key: 'bat', value: '{oops' },
    ]);
    expect(keptDays(s, 'bat', from, start + 3 * 86400)).toHaveLength(8);
    s.close();
  });
});
