import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, RawRow } from '../db/types';
import { coldLimit } from './cold';
import { coldDue, learnCold, type ColdKeys } from './cold-learn';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const KEYS: ColdKeys = {
  power: 'bat/measure_power',
  setpoint: 'bat/target_power',
  soc: 'bat/measure_battery',
  sensor: 'tb/measure_temperature',
  ambient: 'shed/measure_temperature',
  outdoor: 'out/measure_temperature',
  dc: ['pv/measure_power'],
};
const M = { coldC: 10, coldW: 1600, chargeW: 2400 };
// 30-11-2026 00:00 local.
const DAY0 = Date.parse('2026-11-29T23:00:00Z') / 1000;

/**
 * Days of minutes as the recorder keeps them: a value when it changes and
 * in the first minute of each quarter. The battery charges 23:00–23:45:
 * limited in a cold night, else what is asked.
 */
function database(nights: Array<'cold' | 'mild'>): SqliteStorage {
  const s = new SqliteStorage(sqlite, null);
  const id = (key: string): number => {
    const [deviceId = '', capability = ''] = key.split('/');
    return s.ensureSignal(
      {
        key,
        deviceId,
        capability,
        deviceName: deviceId,
        title: capability,
        units: null,
        kind: 'gauge',
      },
      DAY0
    );
  };
  const ids = [
    KEYS.power,
    KEYS.setpoint,
    KEYS.soc,
    KEYS.sensor,
    KEYS.ambient!,
    KEYS.outdoor!,
    ...KEYS.dc,
  ].map(id);
  const quarters: Aggregate[] = [];
  nights.forEach((kind, d) => {
    for (let q = 0; q < 96; q++) {
      const ts = DAY0 + d * 86400 + q * 900;
      const on = q >= 92 && q < 95;
      const cold = kind === 'cold';
      const values = [
        on ? (cold ? 1590 : 2395) : 0,
        on ? 2400 : 0,
        40,
        cold ? 8.2 : 12.4,
        cold ? 4.4 : 8.6,
        cold ? 2 : 8,
        0,
      ];
      values.forEach((mean, k) =>
        quarters.push({
          signalId: ids[k]!,
          ts,
          n: 15,
          mean,
          min: mean,
          max: mean,
          first: mean,
          last: mean,
          delta: null,
          rise: null,
        })
      );
      if (q < 90) continue;
      for (let m = 0; m < 15; m++) {
        const rows: RawRow[] =
          m === 0
            ? values.map((value, k) => ({
                signalId: ids[k]!,
                ts: ts + m * 60,
                value,
              }))
            : [];
        s.writeMinute({ ts: ts + m * 60, ok: 1, failed: 0 }, rows);
      }
    }
  });
  s.writeAggregates('quarter', quarters);
  return s;
}

describe('learning the cold from the database (0.4.27)', () => {
  const night = (n: number): number => (DAY0 + n * 86400 + 7200) * 1000;
  const o = { zone: AMS, chargeW: 2400 };

  it('reads the charging quarters in parts and then once a day', () => {
    const s = database(['cold', 'cold', 'mild', 'mild']);
    let l = learnCold(s, KEYS, null, {
      ...o,
      nowMs: night(4),
      maxQuarters: 4,
    });
    expect(l.busy).toBe(true);
    expect(coldDue(l, night(4))).toBe(true);
    expect(l.bands[2]!.lim).toHaveLength(2);
    let runs = 1;
    while (l.busy && runs < 9) {
      l = learnCold(s, KEYS, l, { ...o, nowMs: night(4), maxQuarters: 4 });
      runs++;
    }
    expect(runs).toBe(3); // 12 quarters
    expect(l.until).toBe(DAY0 + 4 * 86400 + 3600);
    expect(coldDue(l, night(4) + 3600_000)).toBe(false);
    expect(coldDue(l, night(5))).toBe(true);
    expect(coldLimit(8, l, M)).toEqual({ w: 1590, from: 'measured' });
    expect(coldLimit(11, l, M).w).toBe(Infinity);
    expect(l.edge).toEqual({ limited: 7.9, full: 12.1 });
    // Four days are too few for the warm-up.
    expect(l.thermal).toBeNull();
    s.close();
  });

  it('keeps what it learned when the minutes are gone', () => {
    const s = database(['cold', 'cold']);
    const l = learnCold(s, KEYS, null, { ...o, nowMs: night(2) });
    s.pruneRaw(DAY0 + 3 * 86400);
    const again = learnCold(s, KEYS, l, { ...o, nowMs: night(3) });
    expect(again.bands).toEqual(l.bands);
    expect(again.busy).toBe(false);
    s.close();
  });

  it('without recorded signals it learns nothing and waits a day', () => {
    const s = new SqliteStorage(sqlite, null);
    const l = learnCold(s, KEYS, null, { ...o, nowMs: night(1) });
    expect(l).toMatchObject({ busy: false, until: 0, thermal: null });
    expect(coldDue(l, night(1))).toBe(false);
    s.close();
  });
});
