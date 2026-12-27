import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileStorage } from './file-storage';
import { isDatabaseName, newDatabaseName, openStorage } from './open-storage';
import {
  MAX_LIST_STATEMENTS,
  SqliteStorage,
  type SqliteDatabase,
  type SqliteModule,
  type SqliteStatement,
} from './sqlite-storage';
import type { Aggregate, SignalDef, Storage } from './types';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-db-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) {
    const dir = dirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const P1: SignalDef = {
  key: 'dev-p1/measure_power',
  deviceId: 'dev-p1',
  capability: 'measure_power',
  deviceName: 'P1-meter',
  title: 'Power',
  units: 'W',
  kind: 'gauge',
};

// The S2400 under the AECC app and under this app (0.2.2 merge).
const OLD_SOC: SignalDef = {
  key: 'aecc-old/measure_battery',
  deviceId: 'aecc-old',
  capability: 'measure_battery',
  deviceName: 'S2400 (AECC)',
  title: 'Accuniveau',
  units: '%',
  kind: 'gauge',
};
const NEW_SOC: SignalDef = {
  ...OLD_SOC,
  key: 'bat-new/measure_battery',
  deviceId: 'bat-new',
  deviceName: 'S2400',
};
const OLD_LIMIT: SignalDef = {
  ...OLD_SOC,
  key: 'bat-new/aecc_min_soc',
  deviceId: 'bat-new',
  capability: 'aecc_min_soc',
  deviceName: 'S2400',
  title: 'Ontlaadlimiet',
};

const T0 = 1_796_000_400; // a quarter boundary

function aggregate(signalId: number, ts: number, mean: number): Aggregate {
  return {
    signalId,
    ts,
    n: 15,
    mean,
    min: mean - 1,
    max: mean + 1,
    first: mean,
    last: mean,
    delta: null,
    rise: null,
  };
}

const implementations: [string, () => Storage][] = [
  ['sqlite (layer 1)', () => new SqliteStorage(sqlite, null)],
  [
    'sqlite file (layer 1)',
    () => new SqliteStorage(sqlite, path.join(tempDir(), 'x.sqlite')),
  ],
  ['files (layer 3)', () => new FileStorage(path.join(tempDir(), 'files'))],
];

describe.each(implementations)('storage contract: %s', (_name, make) => {
  it('creates a signal once and keeps its name current', () => {
    const s = make();
    const id = s.ensureSignal(P1, T0);
    expect(s.ensureSignal(P1, T0 + 60)).toBe(id);
    const renamed = { ...P1, deviceName: 'P1 meter' };
    expect(s.ensureSignal(renamed, T0 + 120)).toBe(id);
    const other = s.ensureSignal({ ...P1, key: 'dev-p1/meter_power' }, T0);
    expect(other).not.toBe(id);
    const list = s.listSignals();
    expect(list.map(x => x.key)).toEqual([P1.key, 'dev-p1/meter_power']);
    expect(list[0]?.deviceName).toBe('P1 meter');
    expect(list[0]?.firstSeen).toBe(T0);
    s.close();
  });

  it('writes minutes with raw values and reads ranges back in order', () => {
    const s = make();
    const id = s.ensureSignal(P1, T0);
    s.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
      { signalId: id, ts: T0, value: 480 },
    ]);
    s.writeMinute({ ts: T0 + 60, ok: 0, failed: 1 }, [
      { signalId: id, ts: T0 + 60, value: null },
    ]);
    s.writeMinute({ ts: T0 + 3600, ok: 1, failed: 0 }, []);
    expect(s.readMinutes(T0, T0 + 120)).toEqual([
      { ts: T0, ok: 1, failed: 0 },
      { ts: T0 + 60, ok: 0, failed: 1 },
    ]);
    expect(s.readRaw(T0, T0 + 3600)).toEqual([
      { signalId: id, ts: T0, value: 480 },
      { signalId: id, ts: T0 + 60, value: null },
    ]);
    expect(s.firstMinuteFrom(T0 + 61)).toBe(T0 + 3600);
    expect(s.firstMinuteFrom(T0 + 3601)).toBeNull();
    s.close();
  });

  it('replaces a raw value written twice for the same minute', () => {
    const s = make();
    const id = s.ensureSignal(P1, T0);
    s.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
      { signalId: id, ts: T0, value: 1 },
    ]);
    s.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
      { signalId: id, ts: T0, value: 2 },
    ]);
    expect(s.readRaw(T0, T0 + 60)).toEqual([
      { signalId: id, ts: T0, value: 2 },
    ]);
    expect(s.readMinutes(T0, T0 + 60)).toHaveLength(1);
    s.close();
  });

  it('upserts aggregates per level', () => {
    const s = make();
    const id = s.ensureSignal(P1, T0);
    s.writeAggregates('quarter', [aggregate(id, T0, 10)]);
    s.writeAggregates('quarter', [aggregate(id, T0, 11)]);
    s.writeAggregates('hour', [aggregate(id, T0, 12)]);
    expect(s.readAggregates('quarter', T0, T0 + 900)).toEqual([
      aggregate(id, T0, 11),
    ]);
    expect(s.readAggregates('hour', T0, T0 + 3600)).toEqual([
      aggregate(id, T0, 12),
    ]);
    expect(s.readAggregates('day', 0, T0 * 2)).toEqual([]);
    s.close();
  });

  it('keeps context rows and events', () => {
    const s = make();
    s.writeContext([
      { ts: T0, source: 'register:bat-1', key: '3021', value: '1' },
      { ts: T0 + 5, source: 'dev/mode', key: 'mode', value: null },
    ]);
    s.writeEvent({ ts: T0, kind: 'start', text: 'started' });
    expect(s.readContext(T0, T0 + 10)).toEqual([
      { ts: T0, source: 'register:bat-1', key: '3021', value: '1' },
      { ts: T0 + 5, source: 'dev/mode', key: 'mode', value: null },
    ]);
    expect(s.readEvents(T0, T0 + 1)).toEqual([
      { ts: T0, kind: 'start', text: 'started', data: null },
    ]);
    s.close();
  });

  it('reads the context of a few sources (and a key) only (0.3.5)', () => {
    const s = make();
    s.writeContext([
      { ts: T0, source: 'ems:shadow', key: 'run', value: 'a' },
      {
        ts: T0 + 1,
        source: 'device:bat',
        key: 'battery_last_update',
        value: 'x',
      },
      { ts: T0 + 2, source: 'ems:shadow', key: 'forecast', value: 'b' },
      { ts: T0 + 3, source: 'ems:eval', key: 'day', value: 'c' },
    ]);
    expect(
      s
        .readContextFor(['ems:shadow', 'ems:eval'], T0, T0 + 10)
        .map(r => r.value)
    ).toEqual(['a', 'b', 'c']);
    expect(
      s
        .readContextFor(['ems:shadow'], T0, T0 + 10, 'forecast')
        .map(r => r.value)
    ).toEqual(['b']);
    expect(s.readContextFor([], T0, T0 + 10)).toEqual([]);
    expect(s.readContextFor(['ems:shadow'], T0 + 3, T0 + 10)).toEqual([]);
    s.close();
  });

  it('trims the context of one source and key to its newest rows (0.5.2)', () => {
    const s = make();
    const MONTH = 31 * 86_400;
    // Two months, so the file layer has to look into more than one file.
    s.writeContext([
      { ts: T0, source: 'battery:bat-1', key: 'controlList', value: 'a' },
      { ts: T0 + 1, source: 'ems:shadow', key: 'run', value: 'keep-1' },
      { ts: T0 + 2, source: 'battery:bat-1', key: 'controlList', value: 'b' },
      { ts: T0 + 3, source: 'battery:bat-1', key: 'other', value: 'keep-2' },
      { ts: T0 + 4, source: 'battery:bat-2', key: 'controlList', value: 'x' },
    ]);
    s.writeContext([
      {
        ts: T0 + MONTH,
        source: 'battery:bat-1',
        key: 'controlList',
        value: 'c',
      },
      {
        ts: T0 + MONTH + 1,
        source: 'battery:bat-1',
        key: 'controlList',
        value: 'd',
      },
    ]);
    expect(s.trimContext('battery:bat-1', 'controlList', 10)).toBe(4);
    expect(s.trimContext('battery:bat-1', 'controlList', 2)).toBe(2);
    const all = s.readContext(0, T0 + 2 * MONTH);
    expect(
      all.filter(r => r.source === 'battery:bat-1' && r.key === 'controlList')
    ).toEqual([
      {
        ts: T0 + MONTH,
        source: 'battery:bat-1',
        key: 'controlList',
        value: 'c',
      },
      {
        ts: T0 + MONTH + 1,
        source: 'battery:bat-1',
        key: 'controlList',
        value: 'd',
      },
    ]);
    // Rows of another source or key stay, in their order.
    expect(
      all
        .filter(r => !(r.source === 'battery:bat-1' && r.key === 'controlList'))
        .map(r => r.value)
    ).toEqual(['keep-1', 'keep-2', 'x']);
    expect(s.trimContext('battery:bat-1', 'controlList', 0)).toBe(0);
    expect(s.trimContext('battery:none', 'controlList', 5)).toBe(0);
    expect(s.readContext(0, T0 + 2 * MONTH)).toHaveLength(3);
    s.close();
  });

  it('keeps meta values', () => {
    const s = make();
    expect(s.getMeta('x')).toBeNull();
    s.setMeta('x', '1');
    s.setMeta('x', '2');
    expect(s.getMeta('x')).toBe('2');
    s.close();
  });

  it('prunes raw values and minutes before a moment, keeps summaries', () => {
    const s = make();
    const id = s.ensureSignal(P1, T0);
    // Two days of one value per hour.
    for (let h = 0; h < 48; h++) {
      const ts = T0 + h * 3600;
      s.writeMinute({ ts, ok: 1, failed: 0 }, [{ signalId: id, ts, value: h }]);
    }
    s.writeAggregates('quarter', [aggregate(id, T0, 1)]);
    const cut = T0 + 24 * 3600 + 3600 * 3; // a whole hour, mid-day
    const result = s.pruneRaw(cut);
    // SQLite deletes per row; the file layer drops whole day files of
    // minute ticks, so it may keep a little more.
    expect(result.raw).toBeGreaterThanOrEqual(24);
    const left = s.readRaw(0, T0 * 2);
    expect(left.every(r => r.ts >= cut - 24 * 3600)).toBe(true);
    expect(left.some(r => r.ts >= cut)).toBe(true);
    expect(s.readRaw(cut, T0 * 2)).toHaveLength(48 - 27);
    expect(s.readAggregates('quarter', T0, T0 + 900)).toHaveLength(1);
    s.close();
  });

  it('renames a signal that has no target yet, keeping its rows', () => {
    const s = make();
    const id = s.ensureSignal(OLD_LIMIT, T0);
    s.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
      { signalId: id, ts: T0, value: 10 },
    ]);
    s.writeAggregates('quarter', [aggregate(id, T0, 10)]);
    const counts = s.mergeSignal(OLD_LIMIT.key, {
      key: 'bat-new/battery_min_soc',
      deviceId: 'bat-new',
      capability: 'battery_min_soc',
      deviceName: 'S2400',
    });
    expect(counts).toMatchObject({ mode: 'renamed', raw: 1, quarter: 1 });
    expect(s.listSignals().map(x => [x.id, x.key, x.deviceName])).toEqual([
      [id, 'bat-new/battery_min_soc', 'S2400'],
    ]);
    expect(s.readRaw(T0, T0 + 60)).toEqual([
      { signalId: id, ts: T0, value: 10 },
    ]);
    s.close();
  });

  it('merges a replaced device into the new one, a known value winning', () => {
    const s = make();
    const oldId = s.ensureSignal(OLD_SOC, T0);
    s.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
      { signalId: oldId, ts: T0, value: 80 },
    ]);
    s.writeMinute({ ts: T0 + 60, ok: 1, failed: 0 }, [
      { signalId: oldId, ts: T0 + 60, value: 81 },
    ]);
    // The old device has gone: an unknown value at the next quarter, in
    // the same minute the new device writes its first real value.
    const newId = s.ensureSignal(NEW_SOC, T0 + 900);
    s.writeMinute({ ts: T0 + 900, ok: 2, failed: 0 }, [
      { signalId: oldId, ts: T0 + 900, value: null },
      { signalId: newId, ts: T0 + 900, value: 90 },
    ]);
    s.writeMinute({ ts: T0 + 960, ok: 1, failed: 0 }, [
      { signalId: newId, ts: T0 + 960, value: 91 },
    ]);
    s.writeAggregates('quarter', [
      aggregate(oldId, T0, 80.5),
      {
        ...aggregate(oldId, T0 + 900, 0),
        n: 0,
        mean: null,
        min: null,
        max: null,
        first: null,
        last: null,
      },
      { ...aggregate(newId, T0 + 900, 90.5), n: 14 },
    ]);
    s.writeAggregates('day', [
      { ...aggregate(oldId, T0, 80), first: 79, last: 81 },
      { ...aggregate(newId, T0, 90), n: 5, first: 89, last: 91 },
    ]);
    s.writeContext([
      {
        ts: T0,
        source: 'device:aecc-old',
        key: 'measure_battery',
        value: 'x',
      },
    ]);

    const counts = s.mergeSignal(OLD_SOC.key, {
      key: NEW_SOC.key,
      deviceId: NEW_SOC.deviceId,
      capability: NEW_SOC.capability,
      deviceName: NEW_SOC.deviceName,
    });

    expect(counts).toEqual({
      mode: 'merged',
      raw: 2,
      quarter: 1,
      hour: 0,
      day: 0,
      context: 1,
      insights: 0,
      overlaps: 3,
    });
    expect(s.listSignals().map(x => [x.id, x.key, x.firstSeen])).toEqual([
      [newId, NEW_SOC.key, T0],
    ]);
    expect(s.readRaw(T0, T0 + 1000)).toEqual([
      { signalId: newId, ts: T0, value: 80 },
      { signalId: newId, ts: T0 + 60, value: 81 },
      { signalId: newId, ts: T0 + 900, value: 90 },
      { signalId: newId, ts: T0 + 960, value: 91 },
    ]);
    expect(s.readAggregates('quarter', T0, T0 + 1800)).toEqual([
      aggregate(newId, T0, 80.5),
      { ...aggregate(newId, T0 + 900, 90.5), n: 14 },
    ]);
    const [day] = s.readAggregates('day', T0, T0 + 900);
    expect(day).toMatchObject({
      signalId: newId,
      n: 20,
      min: 79,
      max: 91,
      first: 79,
      last: 91,
    });
    expect(day?.mean).toBeCloseTo((80 * 15 + 90 * 5) / 20, 9);
    expect(s.readContext(T0, T0 + 1)).toEqual([
      { ts: T0, source: 'device:bat-new', key: 'measure_battery', value: 'x' },
    ]);
    s.close();
  });

  it('adds up counter deltas of both parts and ignores the meter jump', () => {
    const s = make();
    const oldId = s.ensureSignal(
      {
        ...OLD_SOC,
        key: 'aecc-old/meter_power.charged',
        capability: 'meter_power.charged',
        kind: 'counter',
      },
      T0
    );
    const newId = s.ensureSignal(
      {
        ...NEW_SOC,
        key: 'bat-new/meter_power.charged',
        capability: 'meter_power.charged',
        kind: 'counter',
      },
      T0 + 1800
    );
    s.writeAggregates('hour', [
      { ...aggregate(oldId, T0, 358), delta: 0.4, rise: 0.4 },
      { ...aggregate(newId, T0, 0.1), delta: 0.1, rise: 0.1 },
    ]);
    s.mergeSignal('aecc-old/meter_power.charged', {
      key: 'bat-new/meter_power.charged',
      deviceId: 'bat-new',
      capability: 'meter_power.charged',
      deviceName: 'S2400',
    });
    const [hour] = s.readAggregates('hour', T0, T0 + 3600);
    expect(hour?.signalId).toBe(newId);
    expect(hour?.delta).toBeCloseTo(0.5, 9);
    expect(hour?.rise).toBeCloseTo(0.5, 9);
    s.close();
  });

  it('does nothing for an unknown signal or a merge into itself', () => {
    const s = make();
    s.ensureSignal(NEW_SOC, T0);
    const self = {
      key: NEW_SOC.key,
      deviceId: NEW_SOC.deviceId,
      capability: NEW_SOC.capability,
      deviceName: NEW_SOC.deviceName,
    };
    expect(s.mergeSignal('nope/measure_power', self)).toBeNull();
    expect(s.mergeSignal(NEW_SOC.key, self)).toBeNull();
    expect(s.listSignals()).toHaveLength(1);
    s.close();
  });

  it('moves the text values of a device, with renames', () => {
    const s = make();
    s.writeContext([
      {
        ts: T0,
        source: 'device:aecc-old',
        key: 'aecc_last_update',
        value: 'a',
      },
      {
        ts: T0,
        source: 'device:aecc-old',
        key: 'target_power_mode',
        value: 'device',
      },
      { ts: T0, source: 'device:other', key: 'aecc_last_update', value: 'b' },
      { ts: T0, source: 'register:bat-1', key: '3021', value: '1' },
    ]);
    expect(
      s.moveContext('aecc-old', 'bat-new', [
        ['aecc_last_update', 'battery_last_update'],
      ])
    ).toBe(2);
    expect(
      s
        .readContext(T0, T0 + 1)
        .map(r => `${r.source} ${r.key} ${r.value}`)
        .sort()
    ).toEqual([
      'device:bat-new battery_last_update a',
      'device:bat-new target_power_mode device',
      'device:other aecc_last_update b',
      'register:bat-1 3021 1',
    ]);
    // Same device: only the renames.
    expect(
      s.moveContext('other', 'other', [
        ['aecc_last_update', 'battery_last_update'],
      ])
    ).toBe(1);
    s.close();
  });

  it('keeps Insights blocks apart, last write winning per block', () => {
    const s = make();
    const id = s.ensureSignal(P1, T0);
    s.writeInsights([
      { signalId: id, ts: T0, res: 21600, value: 26178.15 },
      { signalId: id, ts: T0, res: 3600, value: 26178.2 },
      { signalId: id, ts: T0 + 3600, res: 3600, value: 26178.4 },
    ]);
    s.writeInsights([{ signalId: id, ts: T0, res: 3600, value: 26178.25 }]);
    expect(s.readInsights(T0, T0 + 7200)).toEqual([
      { signalId: id, ts: T0, res: 3600, value: 26178.25 },
      { signalId: id, ts: T0, res: 21600, value: 26178.15 },
      { signalId: id, ts: T0 + 3600, res: 3600, value: 26178.4 },
    ]);
    expect(s.readInsights(T0 + 1, T0 + 3600)).toEqual([]);
    // 0.3.5: only the signals asked for.
    const other = s.ensureSignal({ ...P1, key: 'dev-p1/meter_power' }, T0);
    s.writeInsights([{ signalId: other, ts: T0, res: 3600, value: 1 }]);
    expect(s.readInsightsFor([other], T0, T0 + 7200)).toEqual([
      { signalId: other, ts: T0, res: 3600, value: 1 },
    ]);
    expect(s.readInsightsFor([id], T0, T0 + 3600)).toHaveLength(2);
    expect(s.readInsightsFor([], T0, T0 + 7200)).toEqual([]);
    // Insights never shows up as the app's own measurements.
    expect(s.readRaw(0, T0 * 2)).toEqual([]);
    expect(s.readAggregates('hour', 0, T0 * 2)).toEqual([]);
    s.close();
  });

  it('moves Insights blocks along with a merge', () => {
    const s = make();
    const oldId = s.ensureSignal(OLD_SOC, T0);
    const newId = s.ensureSignal(NEW_SOC, T0 + 900);
    s.writeInsights([
      { signalId: oldId, ts: T0, res: 3600, value: 80 },
      { signalId: oldId, ts: T0 + 3600, res: 3600, value: 81 },
      { signalId: newId, ts: T0 + 3600, res: 3600, value: 90 },
    ]);
    const counts = s.mergeSignal(OLD_SOC.key, {
      key: NEW_SOC.key,
      deviceId: NEW_SOC.deviceId,
      capability: NEW_SOC.capability,
      deviceName: NEW_SOC.deviceName,
    });
    expect(counts).toMatchObject({ insights: 1, overlaps: 1 });
    expect(s.readInsights(T0, T0 + 7200)).toEqual([
      { signalId: newId, ts: T0, res: 3600, value: 80 },
      { signalId: newId, ts: T0 + 3600, res: 3600, value: 90 },
    ]);
    s.close();
  });

  it('reports statistics', () => {
    const s = make();
    const id = s.ensureSignal(P1, T0);
    s.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
      { signalId: id, ts: T0, value: 1 },
    ]);
    const stats = s.stats();
    expect(stats.tables.signal?.rows).toBe(1);
    expect(stats.tables.raw?.oldest).not.toBeNull();
    expect(stats.tables.raw?.oldest).toBeLessThanOrEqual(T0);
    expect(stats.bytes).toBeGreaterThanOrEqual(0);
    s.close();
  });
});

describe('SqliteStorage', () => {
  it('reopens a file with its signals and data', () => {
    const file = path.join(tempDir(), 'db.sqlite');
    const a = new SqliteStorage(sqlite, file);
    const id = a.ensureSignal(P1, T0);
    a.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
      { signalId: id, ts: T0, value: 5 },
    ]);
    a.close();
    const b = new SqliteStorage(sqlite, file);
    expect(b.listSignals()[0]?.id).toBe(id);
    expect(b.ensureSignal(P1, T0)).toBe(id);
    expect(b.readRaw(T0, T0 + 60)[0]?.value).toBe(5);
    expect(b.stats().bytes).toBeGreaterThan(0);
    expect(b.stats().tables.raw?.rows).toBe(1);
    b.close();
  });

  it('keeps a merge after reopening', () => {
    const file = path.join(tempDir(), 'db.sqlite');
    const a = new SqliteStorage(sqlite, file);
    a.ensureSignal(OLD_SOC, T0);
    const newId = a.ensureSignal(NEW_SOC, T0 + 900);
    a.mergeSignal(OLD_SOC.key, {
      key: NEW_SOC.key,
      deviceId: NEW_SOC.deviceId,
      capability: NEW_SOC.capability,
      deviceName: NEW_SOC.deviceName,
    });
    a.close();
    const b = new SqliteStorage(sqlite, file);
    expect(b.listSignals().map(x => [x.id, x.key, x.firstSeen])).toEqual([
      [newId, NEW_SOC.key, T0],
    ]);
    b.close();
  });

  it('refuses a database written by a newer app', () => {
    const file = path.join(tempDir(), 'db.sqlite');
    const a = new SqliteStorage(sqlite, file);
    a.setMeta('schema_version', '99');
    a.close();
    expect(() => new SqliteStorage(sqlite, file)).toThrow(/newer/);
  });

  it('rolls a failed minute back as a whole', () => {
    const s = new SqliteStorage(sqlite, null);
    const id = s.ensureSignal(P1, T0);
    expect(() =>
      s.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
        { signalId: id, ts: T0, value: 1 },
        // NOT NULL on ts: the second row fails, the first must not stay.
        { signalId: id, ts: null as unknown as number, value: 2 },
      ])
    ).toThrow();
    expect(s.readMinutes(T0, T0 + 60)).toEqual([]);
    expect(s.readRaw(T0, T0 + 60)).toEqual([]);
    s.close();
  });
});

// 0.6.9: counting the database and one row a day over a year no longer read
// every row of the table.
describe('SqliteStorage with a database of a year (0.6.9)', () => {
  type Db = InstanceType<SqliteModule['DatabaseSync']>;
  const DROP = 'DROP INDEX context_key';
  const indexed = (db: Db): string[] =>
    (
      db.prepare('PRAGMA index_info(context_key)').all() as { name: string }[]
    ).map(c => c.name);

  /** Rows of three sources and three keys, also two at one moment. */
  function fill(s: Storage): void {
    const id = s.ensureSignal(P1, T0);
    for (let k = 0; k < 60; k++) {
      s.writeMinute({ ts: T0 + k * 60, ok: 1, failed: 0 }, [
        { signalId: id, ts: T0 + k * 60, value: k },
      ]);
      s.writeContext([
        {
          ts: T0 + Math.floor(k / 2) * 900,
          source: ['ems:shadow', 'eval', 'x'][k % 3]!,
          key: ['run', 'day', 'price'][Math.floor(k / 3) % 3]!,
          value: k % 7 === 0 ? null : `v${k}`,
        },
      ]);
    }
  }

  it('gives an older database the index at its next start, key first', () => {
    const file = path.join(tempDir(), 'db.sqlite');
    const a = new SqliteStorage(sqlite, file);
    fill(a);
    a.close();
    const old = new sqlite.DatabaseSync(file);
    old.exec(DROP);
    expect(indexed(old)).toEqual([]);
    old.close();
    new SqliteStorage(sqlite, file).close();
    const now = new sqlite.DatabaseSync(file);
    expect(indexed(now)).toEqual(['key', 'source', 'ts']);
    now.close();
  });

  it('reads the same context rows with the index as without it', () => {
    let db: Db | null = null;
    class Kept extends sqlite.DatabaseSync {
      constructor(location: string) {
        super(location);
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        db = this;
      }
    }
    const s = new SqliteStorage({ DatabaseSync: Kept }, null);
    fill(s);
    const all = (): unknown[] => {
      const out: unknown[] = [s.readContext(T0, T0 + 9e6)];
      for (const to of [T0 + 2700, T0 + 9e6]) {
        for (const src of [['eval'], ['x', 'ems:shadow'], ['eval', 'none']]) {
          for (const key of [undefined, 'run', 'day', 'none']) {
            out.push(s.readContextFor(src, T0 + 900, to, key));
          }
        }
      }
      return out;
    };
    const withIndex = all();
    db!.exec(DROP);
    expect(all()).toEqual(withIndex);
    expect(JSON.stringify(withIndex).length).toBeGreaterThan(2000);
    s.close();
  });

  it('counts a table without reading its values, with the same numbers', () => {
    const asked: string[] = [];
    let db: Db | null = null;
    class Kept extends sqlite.DatabaseSync {
      constructor(location: string) {
        super(location);
        // eslint-disable-next-line @typescript-eslint/no-this-alias
        db = this;
      }
      override prepare(sql: string): SqliteStatement {
        asked.push(sql);
        return super.prepare(sql) as unknown as SqliteStatement;
      }
    }
    const s = new SqliteStorage({ DatabaseSync: Kept }, null);
    expect(s.stats().tables.raw).toEqual({
      rows: 0,
      oldest: null,
      newest: null,
    });
    fill(s);
    const { tables } = s.stats();
    for (const t of ['minute', 'raw', 'quarter', 'context', 'event']) {
      const one = db!
        .prepare(
          `SELECT count(*) AS rows, min(ts) AS oldest, max(ts) AS newest FROM ${t}`
        )
        .get() as object;
      expect({ ...tables[t] }, t).toEqual({ ...one });
      const mine = asked.find(
        q => q.includes('count(*)') && q.includes(`FROM ${t})`)
      )!;
      // Both ends of the time are looked up, only the count walks a table.
      const plan = (
        db!.prepare(`EXPLAIN QUERY PLAN ${mine}`).all() as { detail: string }[]
      ).map(r => r.detail);
      expect(plan.filter(d => /^SEARCH/.test(d)).length, plan.join()).toBe(2);
    }
    s.close();
  });

  it('opens a database that has no room for the index', () => {
    const file = path.join(tempDir(), 'db.sqlite');
    const a = new SqliteStorage(sqlite, file);
    fill(a);
    const rows = a.readContextFor(['eval'], T0, T0 + 9e6, 'day');
    a.close();
    const old = new sqlite.DatabaseSync(file);
    old.exec(DROP);
    old.close();
    class Full extends sqlite.DatabaseSync {
      override exec(sql: string): void {
        if (sql.includes('context_key')) throw new Error('disk is full');
        super.exec(sql);
      }
    }
    const b = new SqliteStorage({ DatabaseSync: Full }, file);
    expect(b.readContextFor(['eval'], T0, T0 + 9e6, 'day')).toEqual(rows);
    expect(rows.length).toBeGreaterThan(3);
    b.close();
  });
});

// 0.5.6: reads that hold less at once. The rows must be the same
// whichever way the runtime gives them.
describe('SqliteStorage reads (0.5.6)', () => {
  interface Watch {
    module: SqliteModule;
    prepared: string[];
    all: number;
    iterated: number;
    arrays: number;
  }

  /** node:sqlite with a counter, optionally as an older Node gives it. */
  function watched(old: { iterate?: boolean; arrays?: boolean } = {}): Watch {
    const watch: Watch = {
      module: undefined as unknown as SqliteModule,
      prepared: [],
      all: 0,
      iterated: 0,
      arrays: 0,
    };
    class Db implements SqliteDatabase {
      private readonly real: SqliteDatabase;
      constructor(location: string) {
        this.real = new sqlite.DatabaseSync(location);
      }
      exec(sql: string): void {
        this.real.exec(sql);
      }
      close(): void {
        this.real.close();
      }
      prepare(sql: string): SqliteStatement {
        watch.prepared.push(sql);
        const real = this.real.prepare(sql);
        const statement: SqliteStatement = {
          run: (...params) => real.run(...params),
          get: (...params) => real.get(...params),
          all: (...params) => {
            watch.all += 1;
            return real.all(...params);
          },
        };
        if (old.iterate !== false) {
          statement.iterate = (...params) => {
            watch.iterated += 1;
            return real.iterate!(...params);
          };
        }
        if (old.arrays !== false) {
          statement.setReturnArrays = enabled => {
            watch.arrays += 1;
            real.setReturnArrays!(enabled);
          };
        }
        return statement;
      }
    }
    watch.module = { DatabaseSync: Db };
    return watch;
  }

  function filled(s: SqliteStorage): number[] {
    const a = s.ensureSignal(P1, T0);
    const b = s.ensureSignal({ ...P1, key: 'dev-p1/meter_power' }, T0);
    const rows: Aggregate[] = [];
    for (let i = 0; i < 40; i++) {
      rows.push(aggregate(a, T0 + i * 900, i));
      rows.push({
        ...aggregate(b, T0 + i * 900, i / 3),
        min: null,
        delta: 0.25,
        rise: i,
      });
    }
    s.writeAggregates('quarter', rows);
    s.writeInsights([
      { ts: T0, signalId: a, res: 300, value: 1.5 },
      { ts: T0 + 300, signalId: b, res: 300, value: 2.5 },
    ]);
    s.writeContext([
      { ts: T0, source: 'plan', key: 'run', value: '{"a":1}' },
      { ts: T0 + 60, source: 'prices', key: 'day', value: null },
    ]);
    return [a, b];
  }

  function everything(s: SqliteStorage, ids: number[]): unknown {
    const to = T0 + 40 * 900;
    return {
      all: s.readAggregates('quarter', T0, to),
      limited: s.readAggregates('quarter', T0, to, 7),
      some: s.readAggregatesFor('quarter', [ids[1]!], T0, to),
      both: s.readAggregatesFor('quarter', ids, T0 + 900, to),
      minutes: s.readMinutes(T0, to),
      raw: s.readRaw(T0, to),
      insights: s.readInsights(T0, to),
      insightsFor: s.readInsightsFor(ids, T0, to),
      context: s.readContext(T0, to),
      contextFor: s.readContextFor(['plan', 'prices'], T0, to),
      contextKey: s.readContextFor(['plan'], T0, to, 'run'),
    };
  }

  it('gives the same rows as arrays, as objects and without iterate', () => {
    const results: unknown[] = [];
    const allAtOnce: number[] = [];
    const watches = [
      watched(),
      watched({ arrays: false }),
      watched({ iterate: false, arrays: false }),
    ];
    for (const watch of watches) {
      const s = new SqliteStorage(watch.module, null);
      const ids = filled(s);
      const allBefore = watch.all;
      results.push(everything(s, ids));
      allAtOnce.push(watch.all - allBefore);
      s.close();
    }
    expect(results[1]).toEqual(results[0]);
    expect(results[2]).toEqual(results[0]);
    const first = results[0] as { all: Aggregate[]; some: Aggregate[] };
    expect(first.all).toHaveLength(80);
    expect(first.all[1]).toEqual({
      signalId: 2,
      ts: T0,
      n: 15,
      mean: 0,
      min: null,
      max: 1,
      first: 0,
      last: 0,
      delta: 0.25,
      rise: 0,
    });
    expect(first.some).toHaveLength(40);
    // The newest runtime reads row by row and asks for arrays; the oldest
    // does neither and still reads.
    expect(watches[0]!.iterated).toBeGreaterThan(0);
    expect(watches[0]!.arrays).toBeGreaterThan(0);
    expect(allAtOnce[0]).toBe(0);
    expect(watches[2]!.iterated).toBe(0);
    expect(allAtOnce[2]).toBe(11);
  });

  it('prepares a read with a list once, not on every read', () => {
    const watch = watched();
    const s = new SqliteStorage(watch.module, null);
    const ids = filled(s);
    const before = watch.prepared.length;
    for (let i = 0; i < 50; i++) {
      s.readAggregatesFor('quarter', ids, T0 + i, T0 + 9000);
      s.readAggregatesFor('quarter', [ids[0]!], T0, T0 + 9000);
      s.readInsightsFor(ids, T0, T0 + 9000);
      s.readContextFor(['plan'], T0, T0 + 9000);
      s.readContextFor(['plan'], T0, T0 + 9000, 'run');
    }
    // Five different texts, each prepared once.
    expect(watch.prepared.length - before).toBe(5);
    s.close();
  });

  it('keeps a bounded number of list statements ready', () => {
    const watch = watched();
    const s = new SqliteStorage(watch.module, null);
    const ids = filled(s);
    const before = watch.prepared.length;
    const lists = MAX_LIST_STATEMENTS + 6;
    for (let n = 1; n <= lists; n++) {
      // A list of n signals: n different texts.
      const list = Array.from({ length: n }, (_, i) => ids[i % 2]!);
      expect(s.readAggregatesFor('quarter', list, T0, T0 + 900)).toHaveLength(
        n === 1 ? 1 : 2
      );
    }
    expect(watch.prepared.length - before).toBe(lists);
    const kept = (s as unknown as { listStatements: Map<string, unknown> })
      .listStatements;
    expect(kept.size).toBe(MAX_LIST_STATEMENTS);
    // The first went; reading it again prepares it again and still works.
    expect(s.readAggregatesFor('quarter', [ids[0]!], T0, T0 + 900)).toEqual([
      aggregate(ids[0]!, T0, 0),
    ]);
    expect(watch.prepared.length - before).toBe(lists + 1);
    s.close();
  });
});

describe('FileStorage', () => {
  it('skips a line cut short and lets the last write win', () => {
    const dir = path.join(tempDir(), 'files');
    const s = new FileStorage(dir);
    const id = s.ensureSignal(P1, T0);
    s.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
      { signalId: id, ts: T0, value: 1 },
    ]);
    const rawFile = path.join(
      dir,
      'raw',
      `${new Date(T0 * 1000).toISOString().slice(0, 13).replace('T', '-')}.jsonl`
    );
    appendFileSync(rawFile, '[1796000400, 1, 7');
    expect(s.readRaw(T0, T0 + 60)).toEqual([
      { signalId: id, ts: T0, value: 1 },
    ]);
    s.close();
  });

  it('reopens with its signals and meta', () => {
    const dir = path.join(tempDir(), 'files');
    const a = new FileStorage(dir);
    const id = a.ensureSignal(P1, T0);
    a.setMeta('k', 'v');
    const b = new FileStorage(dir);
    expect(b.ensureSignal(P1, T0)).toBe(id);
    expect(b.getMeta('k')).toBe('v');
  });

  it('keeps a merge after reopening', () => {
    const dir = path.join(tempDir(), 'files');
    const a = new FileStorage(dir);
    const oldId = a.ensureSignal(OLD_SOC, T0);
    const newId = a.ensureSignal(NEW_SOC, T0 + 900);
    a.writeMinute({ ts: T0, ok: 1, failed: 0 }, [
      { signalId: oldId, ts: T0, value: 80 },
    ]);
    a.mergeSignal(OLD_SOC.key, {
      key: NEW_SOC.key,
      deviceId: NEW_SOC.deviceId,
      capability: NEW_SOC.capability,
      deviceName: NEW_SOC.deviceName,
    });
    const b = new FileStorage(dir);
    expect(b.listSignals().map(x => x.key)).toEqual([NEW_SOC.key]);
    expect(b.readRaw(T0, T0 + 60)).toEqual([
      { signalId: newId, ts: T0, value: 80 },
    ]);
  });

  it('starts empty from an unreadable signals file', () => {
    const dir = path.join(tempDir(), 'files');
    new FileStorage(dir);
    writeFileSync(path.join(dir, 'signals.json'), '{broken', 'utf8');
    const s = new FileStorage(dir);
    expect(s.listSignals()).toEqual([]);
  });
});

describe('openStorage', () => {
  it('opens SQLite as layer 1 when it works', async () => {
    const dir = tempDir();
    const opened = await openStorage({ dir, name: 'ems-test' });
    expect(opened.storage.layer).toBe(1);
    expect(opened.storage.kind).toBe('sqlite');
    expect(opened.storage.location).toBe('ems-test.sqlite');
    expect(opened.attempts).toEqual([{ layer: 1, ok: true, error: null }]);
    opened.storage.close();
  });

  it('falls back to files when SQLite cannot be loaded, and says why', async () => {
    const dir = tempDir();
    const opened = await openStorage({
      dir,
      name: 'ems-test',
      loadSqlite: () => {
        throw new Error('No such built-in module: node:sqlite');
      },
    });
    expect(opened.storage.layer).toBe(3);
    expect(opened.storage.location).toBe('ems-test-files');
    expect(opened.attempts[0]).toEqual({
      layer: 1,
      ok: false,
      error: expect.stringContaining('node:sqlite'),
    });
    expect(opened.attempts[1]).toEqual({ layer: 3, ok: true, error: null });
  });

  it('falls back to files when the SQLite file cannot be opened', async () => {
    const dir = tempDir();
    // A directory where the database file should be.
    const opened = await openStorage({
      dir: path.join(dir, 'missing', 'deeper'),
      name: 'ems-test',
      wait: async () => undefined,
    });
    expect(opened.attempts[0]?.ok).toBe(false);
    expect(opened.storage.layer).toBe(3);
  });

  it('throws when no layer works', async () => {
    const dir = tempDir();
    const blocker = path.join(dir, 'blocker');
    writeFileSync(blocker, 'x');
    await expect(
      openStorage({ dir: blocker, name: 'ems-test', skipSqlite: true })
    ).rejects.toThrow(/no storage layer works/);
  });

  // 0.6.9: a database that is held for a moment.
  const locked = (dir: string) => {
    const other = new sqlite.DatabaseSync(path.join(dir, 'ems-test.sqlite'));
    other.exec('BEGIN IMMEDIATE');
    return other;
  };

  it('waits for a database that is locked for a moment', async () => {
    const dir = tempDir();
    const first = await openStorage({ dir, name: 'ems-test' });
    first.storage.setMeta('mine', 'kept');
    first.storage.close();
    const other = locked(dir);
    const waits: number[] = [];
    const opened = await openStorage({
      dir,
      name: 'ems-test',
      wait: async ms => {
        waits.push(ms);
        if (waits.length === 2) {
          other.exec('ROLLBACK');
          other.close();
        }
      },
    });
    expect(waits).toEqual([500, 1000]);
    expect(opened.storage.layer).toBe(1);
    expect(opened.storage.getMeta('mine')).toBe('kept');
    expect(opened.attempts).toEqual([{ layer: 1, ok: true, error: null }]);
    opened.storage.close();
  });

  it("falls back when it stays locked or is damaged, with SQLite's words, and leaves the file alone", async () => {
    const dir = tempDir();
    (await openStorage({ dir, name: 'ems-test' })).storage.close();
    const other = locked(dir);
    const waits: number[] = [];
    const wait = async (ms: number): Promise<void> => void waits.push(ms);
    const held = await openStorage({ dir, name: 'ems-test', wait });
    expect(waits).toEqual([500, 1000, 2000]);
    expect(held.storage.layer).toBe(3);
    expect(held.attempts[0]!.error).toBe('database is locked');
    other.exec('ROLLBACK');
    other.close();

    const file = path.join(dir, 'ems-test.sqlite');
    const junk = Buffer.alloc(8192, 7);
    writeFileSync(file, junk);
    const bad = await openStorage({ dir, name: 'ems-test', wait });
    expect(bad.storage.layer).toBe(3);
    expect(bad.attempts[0]!.error).toBe('file is not a database');
    expect(readFileSync(file).equals(junk)).toBe(true);
  });

  it('does not wait on a Homey without SQLite', async () => {
    const waits: number[] = [];
    const opened = await openStorage({
      dir: tempDir(),
      name: 'ems-test',
      loadSqlite: () => {
        throw new Error('No such built-in module: node:sqlite');
      },
      wait: async ms => void waits.push(ms),
    });
    expect(opened.storage.layer).toBe(3);
    expect(waits).toEqual([]);
  });
});

describe('database name', () => {
  it('carries 128 random bits in hex', () => {
    const name = newDatabaseName();
    expect(name).toMatch(/^ems-[0-9a-f]{32}$/);
    expect(newDatabaseName()).not.toBe(name);
    expect(isDatabaseName(name)).toBe(true);
    expect(isDatabaseName('ems-123')).toBe(false);
    expect(isDatabaseName('../ems-00000000000000000000000000000000')).toBe(
      false
    );
    expect(isDatabaseName(null)).toBe(false);
  });
});
