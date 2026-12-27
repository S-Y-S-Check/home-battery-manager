import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import { sumPeriods } from './battery-periods';
import {
  correctedEfficiency,
  dailyBalance,
  MAX_EFFICIENCY,
  type BalanceDay,
} from './battery-balance';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
// 02-12-2026 00:00 local time.
const DAY = Date.parse('2026-12-01T23:00:00Z') / 1000;

function signal(key: string, deviceName: string, units = 'W'): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName,
    title: capability,
    units,
    kind: 'gauge',
  };
}

function q(
  signalId: number,
  ts: number,
  mean: number,
  extra: Partial<Aggregate> = {}
): Aggregate {
  return {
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
    ...extra,
  };
}

describe('dailyBalance', () => {
  it("shows stand-by, AC in and out and the efficiency, as the owner's S2400", () => {
    const s = new SqliteStorage(sqlite, null);
    const meter = s.ensureSignal(
      signal('socket/measure_power', 'S2400 socket'),
      DAY
    );
    const battery = s.ensureSignal(signal('bat/measure_power', 'S2400'), DAY);
    const soc = s.ensureSignal(
      signal('bat/measure_battery', 'S2400', '%'),
      DAY
    );
    const pv = s.ensureSignal(signal('batpv/measure_power', 'S2400 PV'), DAY);
    const rows: Aggregate[] = [];
    // 4 quarters idle (battery 0 W, socket 36 W), 4 charging (1048 vs
    // 1094 W), 4 discharging (-496 vs -471 W), and PV on the DC side.
    for (let i = 0; i < 12; i++) {
      const ts = DAY + i * 900;
      const [m, b] = i < 4 ? [36, 0] : i < 8 ? [1094, 1048] : [-471, -496];
      rows.push(q(meter, ts, m), q(battery, ts, b));
      rows.push(q(soc, ts, 50 + i, { first: 50 + i, last: 50 + i }));
      if (i >= 4 && i < 8) rows.push(q(pv, ts, 200));
    }
    s.writeAggregates('quarter', rows);

    const [day] = dailyBalance(
      s,
      {
        meter: 'socket/measure_power',
        battery: 'bat/measure_power',
        soc: 'bat/measure_battery',
        pv: ['batpv/measure_power'],
      },
      DAY,
      DAY + 86400,
      AMS,
      7.2
    );
    expect(day).toEqual({
      date: '2026-12-02',
      quarters: 12,
      meterInKwh: 1.13,
      meterOutKwh: 0.471,
      batteryInKwh: 1.048,
      batteryOutKwh: 0.496,
      pvDcKwh: 0.2,
      standbyW: 36,
      socStart: 50,
      socEnd: 61,
      // 0.5.1: 11 % more in it at the end (0,79 kWh of 7,2) counts as out.
      efficiency: Math.round(((0.471 + 0.792) / (1.13 + 0.2)) * 1000) / 1000,
      effWhy: null,
    });
    s.close();
  });

  it('gives nothing when the meter or the battery was never recorded', () => {
    const s = new SqliteStorage(sqlite, null);
    expect(
      dailyBalance(
        s,
        {
          meter: 'x/measure_power',
          battery: 'y/measure_power',
          soc: null,
          pv: [],
        },
        DAY,
        DAY + 86400,
        AMS
      )
    ).toEqual([]);
    s.close();
  });
});

// --- 0.5.1: the efficiency with the change of charge ----------------

/** The days of the owner's screenshots of 17-12 (tab Accu, 7,2 kWh). */
const SHOT: Array<
  [string, number, number, number, number, number, number, number | null]
> = [
  // date, in, out, sun, soc start, soc end, was (%), now (%)
  ['2026-12-17', 0.08, 6.89, 0.62, 99, 10, 984, 97],
  ['2026-12-16', 12.88, 5.43, 0.11, 40, 99, 42, 75],
  ['2026-12-15', 5.45, 6.0, 0.06, 71, 40, 109, 78],
  ['2026-12-14', 9.99, 3.8, 0.1, 10, 71, 38, 81],
  ['2026-12-13', 3.44, 4.67, 0.48, 30, 10, 119, 87],
  ['2026-12-12', 0.87, 0, 0.36, 30, 30, 0, null],
  ['2026-12-11', 2.46, 2.7, 0.66, 46, 30, 86, 63],
];

const shotDay = ([
  date,
  i,
  o,
  pv,
  a,
  b,
]: (typeof SHOT)[number]): BalanceDay => ({
  date,
  quarters: 96,
  meterInKwh: i,
  meterOutKwh: o,
  batteryInKwh: i,
  batteryOutKwh: o,
  pvDcKwh: pv,
  standbyW: 36,
  socStart: a,
  socEnd: b,
  efficiency: null,
});

describe('the efficiency per day with the change of charge (0.5.1)', () => {
  it.each(SHOT)('%s', (_date, i, o, pv, a, b, was, now) => {
    // The page showed kWh rounded to two decimals: ± 1 point.
    expect(
      Math.abs(Math.round((o / (i + pv)) * 100) - was)
    ).toBeLessThanOrEqual(1);
    const r = correctedEfficiency(i, o, pv, b - a, 7.2);
    expect(r.efficiency === null ? null : Math.round(r.efficiency * 100)).toBe(
      now
    );
    // Never below 0 % or above 100 %.
    if (r.efficiency !== null) {
      expect(r.efficiency).toBeGreaterThan(0);
      expect(r.efficiency).toBeLessThanOrEqual(1);
    }
  });

  it('says why there is no number', () => {
    // 12-12: the battery stood still all day (30 → 30 %, nothing out).
    expect(correctedEfficiency(0.87, 0, 0.36, 0, 7.2)).toEqual({
      efficiency: null,
      effWhy: 'little',
    });
    // November: one day, 29 → 39 %: 0,72 kWh in it, too little to say.
    expect(correctedEfficiency(0.82, 0, 0, 10, 7.2).effWhy).toBe('little');
    expect(correctedEfficiency(5, 4, 0, null, 7.2).effWhy).toBe('soc');
    expect(correctedEfficiency(5, 4, 0, NaN, 7.2).effWhy).toBe('soc');
    for (const cap of [undefined, null, 0, -1, NaN]) {
      expect(correctedEfficiency(5, 4, 0, -10, cap).effWhy).toBe('cap');
    }
    // A capacity that is far too small for what came out: it does not fit.
    expect(correctedEfficiency(0.08, 6.89, 0.62, -89, 2.4)).toEqual({
      efficiency: null,
      effWhy: 'odd',
    });
    expect(MAX_EFFICIENCY).toBeLessThan(1.1);
    // Garbage below zero counts as zero, never a negative number.
    const g = correctedEfficiency(-3, 2, -1, -40, 7.2);
    expect(g.efficiency).toBe(Math.round((2 / 2.88) * 1000) / 1000);
  });

  it('a week and a month: the change of charge summed over the days', () => {
    const days = SHOT.map(shotDay);
    // Weeks from Sunday: 13–17-12.
    const [week] = sumPeriods(days.slice(0, 5), '2026-12-17', 7.2, 0);
    // 30 → 10 % over the week: 26,80 ÷ (33,21 + 1,44) = 77 %.
    expect(week!.kind).toBe('week');
    expect(Math.round(week!.efficiency! * 100)).toBe(77);
    // November: one quiet day: no number, with the reason.
    const nov = sumPeriods(
      [shotDay(['2026-11-30', 0.82, 0, 0, 29, 39, 0, null])],
      '2026-12-17',
      7.2
    ).find(p => p.kind === 'month' && p.from === '2026-11-01')!;
    expect(nov.efficiency).toBeNull();
    expect(nov.effWhy).toBe('little');
    // A day without a charge reading is left out of the efficiency only.
    const gap = sumPeriods(
      [...days.slice(1, 5), { ...shotDay(SHOT[0]!), socStart: null }],
      '2026-12-17',
      7.2,
      0
    )[0]!;
    expect(gap.meterOutKwh).toBeCloseTo(26.79, 2);
    // 13–16-12 only: 19,90 out + 69 % of 7,2 kWh more in it, ÷ 32,51 in.
    expect(gap.efficiency).toBe(
      Math.round(((19.9 + 0.69 * 7.2) / (31.76 + 0.75)) * 1000) / 1000
    );
    // No day with a charge at both ends: no number.
    expect(
      sumPeriods(
        [{ ...shotDay(SHOT[1]!), socEnd: null }],
        '2026-12-17',
        7.2
      )[0]!.effWhy
    ).toBe('soc');
  });
});
