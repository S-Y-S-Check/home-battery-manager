import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import { dayMeasured } from './day-view';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

function signal(key: string): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: null,
    kind: 'gauge',
  };
}

function agg(signalId: number, ts: number, mean: number, last: number) {
  const a: Aggregate = {
    signalId,
    ts,
    n: 15,
    mean,
    min: mean,
    max: mean,
    first: mean,
    last,
    delta: null,
    rise: null,
  };
  return a;
}

describe('dayMeasured (0.4.3)', () => {
  it('gives the state of charge and the power per quarter, only of the battery', () => {
    const s = new SqliteStorage(sqlite, null);
    const T = 1_796_770_800; // 09-12 00:00 local
    const soc = s.ensureSignal(signal('bat/measure_battery'), T);
    const pw = s.ensureSignal(signal('bat/measure_power'), T);
    const other = s.ensureSignal(signal('p1/measure_power'), T);
    s.writeAggregates('quarter', [
      agg(soc, T, 30.4, 30),
      agg(pw, T, -312.4, -300),
      agg(other, T, 999, 999),
      agg(soc, T + 900, 31.2, 31.6),
      agg(pw, T + 900, 1180.6, 1200),
      agg(soc, T + 86_400, 50, 50), // tomorrow: outside the range
    ]);
    expect(dayMeasured(s, 'bat', T, T + 86_400)).toEqual([
      { t: T * 1000, soc: 30, w: -312 },
      { t: (T + 900) * 1000, soc: 31.6, w: 1181 },
    ]);
    expect(dayMeasured(s, 'nobody', T, T + 86_400)).toEqual([]);
  });
});
