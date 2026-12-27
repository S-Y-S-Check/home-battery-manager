import { describe, expect, it, vi } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Scheduler } from '../session';
import { parseDevice, type DeviceSnapshot } from '../webapi/devices';
import { GONE, Recorder, UNAVAILABLE, type RecorderDeps } from './recorder';
import type { Selection } from './selection';
import { Summarizer } from './summarizer';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const Q = 1_796_000_400; // quarter boundary, epoch seconds

class FakeClock implements Scheduler {
  ms: number;
  timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  constructor(ms: number) {
    this.ms = ms;
  }
  now(): number {
    return this.ms;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.push({ at: this.ms + ms, fn, id });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter(t => t.id !== handle);
  }
}

function device(
  id: string,
  caps: Record<string, unknown>,
  available = true
): DeviceSnapshot {
  const obj: Record<string, unknown> = {};
  for (const [cap, value] of Object.entries(caps)) {
    obj[cap] = {
      type:
        typeof value === 'boolean'
          ? 'boolean'
          : typeof value === 'string'
            ? 'string'
            : 'number',
      title: cap,
      units: cap.startsWith('meter_')
        ? 'kWh'
        : cap.startsWith('measure_power')
          ? 'W'
          : null,
      value,
    };
  }
  return parseDevice({
    id,
    name: `dev ${id}`,
    available,
    capabilitiesObj: obj,
  }) as DeviceSnapshot;
}

function setup(over: Partial<RecorderDeps> = {}) {
  const storage = new SqliteStorage(sqlite, null);
  const clock = new FakeClock(Q * 1000 + 5_000);
  const devices = new Map<string, DeviceSnapshot | Error | null>();
  let selection: Selection = { devices: {} };
  const readDevice = vi.fn(async (id: string) => {
    const d = devices.get(id);
    if (d instanceof Error) throw d;
    return d ?? null;
  });
  const recorder = new Recorder({
    storage,
    readDevice,
    selection: () => selection,
    enabled: () => true,
    scheduler: clock,
    log: () => undefined,
    error: () => undefined,
    ...over,
  });
  const minute = async (i: number) => {
    clock.ms = (Q + i * 60) * 1000 + 5_000;
    return recorder.tick();
  };
  return {
    storage,
    clock,
    devices,
    recorder,
    readDevice,
    minute,
    select: (s: Selection) => {
      selection = s;
    },
  };
}

const sel = (map: Record<string, string[]>): Selection => ({
  devices: Object.fromEntries(
    Object.entries(map).map(([id, caps]) => [id, { name: id, caps }])
  ),
});

describe('Recorder', () => {
  it('0.6.9: the last good minute, and when it was last switched off', async () => {
    let on = true;
    const t = setup({ enabled: () => on });
    t.select(sel({ p1: ['measure_power'], gone: ['measure_power'] }));
    t.devices.set('p1', device('p1', { measure_power: 480 }));
    expect([t.recorder.lastGoodTs, t.recorder.offMs]).toEqual([null, null]);
    // One of the two is read: a good minute.
    await t.minute(0);
    expect(t.recorder.lastGoodTs).toBe(Q);
    // Every device fails: a minute, but no good one.
    t.devices.set('p1', new Error('timeout'));
    await t.minute(1);
    expect(t.recorder.lastReport).toMatchObject({ ts: Q + 60, ok: 0 });
    expect(t.recorder.lastGoodTs).toBe(Q);
    expect(t.recorder.offMs).toBeNull();
    on = false;
    await t.minute(2);
    expect(t.recorder.offMs).toBe((Q + 120) * 1000 + 5_000);
    expect(t.recorder.lastReport!.ts).toBe(Q + 60);
  });

  it('writes values when they change and at each quarter start', async () => {
    const t = setup();
    t.select(sel({ p1: ['measure_power'] }));
    const values = [480, 480, 480, 500];
    for (let i = 0; i < 4; i++) {
      t.devices.set('p1', device('p1', { measure_power: values[i] }));
      await t.minute(i);
    }
    // Into the next quarter with the same value: heartbeat row.
    t.devices.set('p1', device('p1', { measure_power: 500 }));
    await t.minute(14);
    await t.minute(15);
    const raw = t.storage.readRaw(Q, Q + 3600);
    expect(raw.map(r => [(r.ts - Q) / 60, r.value])).toEqual([
      [0, 480],
      [3, 500],
      [15, 500],
    ]);
    expect(t.storage.readMinutes(Q, Q + 3600)).toHaveLength(6);
    expect(t.storage.listSignals()[0]).toMatchObject({
      key: 'p1/measure_power',
      units: 'W',
      kind: 'gauge',
    });
  });

  it('records booleans as 0/1, counters as counters, text into context', async () => {
    const t = setup();
    t.select(
      sel({ bat: ['onoff', 'meter_power.charged', 'target_power_mode'] })
    );
    t.devices.set(
      'bat',
      device('bat', {
        onoff: true,
        'meter_power.charged': 349.3,
        target_power_mode: 'homey',
      })
    );
    await t.minute(0);
    t.devices.set(
      'bat',
      device('bat', {
        onoff: false,
        'meter_power.charged': 349.3,
        target_power_mode: 'homey',
      })
    );
    await t.minute(1);
    t.devices.set(
      'bat',
      device('bat', {
        onoff: false,
        'meter_power.charged': 349.3,
        target_power_mode: 'device',
      })
    );
    await t.minute(2);
    const kinds = Object.fromEntries(
      t.storage.listSignals().map(s => [s.capability, s.kind])
    );
    expect(kinds).toEqual({ onoff: 'bool', 'meter_power.charged': 'counter' });
    const onoff = t.storage
      .listSignals()
      .find(s => s.capability === 'onoff')?.id;
    expect(
      t.storage
        .readRaw(Q, Q + 900)
        .filter(r => r.signalId === onoff)
        .map(r => r.value)
    ).toEqual([1, 0]);
    expect(
      t.storage.readContext(Q, Q + 900).map(c => [c.key, c.value])
    ).toEqual([
      ['target_power_mode', 'homey'],
      ['target_power_mode', 'device'],
    ]);
  });

  it('0.4.28: a forecast stored as a counter goes on as one series', async () => {
    const t = setup();
    const cap = 'meter_kwh_forecast.tomorrow';
    const old = t.storage.ensureSignal(
      {
        key: `pbth/${cap}`,
        deviceId: 'pbth',
        capability: cap,
        deviceName: 'dev pbth',
        title: cap,
        units: 'kWh',
        kind: 'counter',
      },
      Q - 900
    );
    t.storage.writeAggregates('quarter', [
      {
        signalId: old,
        ts: Q - 900,
        n: 15,
        mean: 0.8,
        min: 0.8,
        max: 0.8,
        first: 0.8,
        last: 0.8,
        delta: 0,
        rise: 0,
      },
    ]);
    t.select(sel({ pbth: [cap] }));
    for (let i = 0; i < 15; i++) {
      t.devices.set('pbth', device('pbth', { [cap]: i < 5 ? 0.8 : 0.56 }));
      await t.minute(i);
    }
    expect(t.storage.listSignals()).toMatchObject([
      { id: old, key: `pbth/${cap}`, kind: 'gauge' },
    ]);
    const summarizer = new Summarizer(t.storage, () => 'Europe/Amsterdam');
    summarizer.run(Q + 1800);
    const quarters = t.storage.readAggregates('quarter', Q - 900, Q + 900);
    expect(quarters.map(q => [q.signalId, q.last, q.delta])).toEqual([
      [old, 0.8, 0],
      [old, 0.56, null],
    ]);
    t.storage.close();
  });

  it('0.3.5: shows the battery’s heartbeat but never keeps it', async () => {
    const t = setup();
    t.select(sel({ bat: ['battery_last_update', 'target_power_mode'] }));
    for (let m = 0; m < 3; m++) {
      t.devices.set(
        'bat',
        device('bat', {
          battery_last_update: `2026-12-07 12:0${m}:00`,
          target_power_mode: 'device',
        })
      );
      await t.minute(m);
    }
    expect(
      t.storage.readContext(Q, Q + 900).map(c => [c.key, c.value])
    ).toEqual([['target_power_mode', 'device']]);
  });

  it('writes null once when a device becomes unavailable or unreadable', async () => {
    const problems: [string, boolean][] = [];
    const t = setup({
      onDeviceProblem: (e, recovered) => problems.push([e.error, recovered]),
    });
    t.select(sel({ p1: ['measure_power'] }));
    t.devices.set('p1', device('p1', { measure_power: 1 }));
    await t.minute(0);
    t.devices.set('p1', device('p1', { measure_power: 1 }, false));
    await t.minute(1);
    await t.minute(2);
    t.devices.set('p1', new Error('HTTP 500'));
    const report = await t.minute(3);
    expect(report).toMatchObject({ ok: 0, failed: 1 });
    t.devices.set('p1', device('p1', { measure_power: 2 }));
    await t.minute(4);
    expect(t.storage.readRaw(Q, Q + 900).map(r => r.value)).toEqual([
      1,
      null,
      2,
    ]);
    // P20: unavailable is told once too (not as a read error).
    expect(problems).toEqual([
      [UNAVAILABLE, false],
      ['HTTP 500', false],
      ['HTTP 500', true],
    ]);
    expect(t.recorder.recentErrors).toHaveLength(1);
  });

  it('P20: tells an unavailable device once, and when it is back', async () => {
    const problems: [string, boolean][] = [];
    const t = setup({
      onDeviceProblem: (e, recovered) => problems.push([e.error, recovered]),
    });
    t.select(sel({ p1: ['measure_power'] }));
    t.devices.set('p1', device('p1', { measure_power: 1 }, false));
    for (let m = 0; m < 5; m++) {
      expect(await t.minute(m)).toMatchObject({ ok: 1, failed: 0 });
    }
    t.devices.set('p1', device('p1', { measure_power: 3 }));
    await t.minute(5);
    await t.minute(6);
    expect(problems).toEqual([
      [UNAVAILABLE, false],
      [UNAVAILABLE, true],
    ]);
    expect(t.recorder.recentErrors).toHaveLength(0);
  });

  it('0.7.1: a device that is gone from Homey is one read error, not one a minute', async () => {
    const problems: [string, boolean][] = [];
    const t = setup({
      onDeviceProblem: (e, recovered) => problems.push([e.error, recovered]),
    });
    const there = device('p1', { measure_power: 1 });
    t.select(sel({ p1: ['measure_power'], p2: ['measure_power'] }));
    t.devices.set('p1', there);
    t.devices.set('p2', device('p2', { measure_power: 7 }));
    await t.minute(0);
    // Homey answers badly first; then it has the device no more.
    t.devices.set('p1', new Error('HTTP 500'));
    await t.minute(1);
    t.devices.set('p1', null);
    for (let m = 2; m < 60; m++) {
      // Still a minute in which one device failed: its data is missing.
      expect(await t.minute(m)).toMatchObject({ ok: 1, failed: 1 });
    }
    // Another problem in between can be read: the list is not full of this one.
    const list = () =>
      t.recorder.recentErrors.map(e => [e.deviceId, e.error]) as unknown;
    expect(list()).toEqual([
      ['p1', 'HTTP 500'],
      ['p1', GONE],
    ]);
    t.devices.set('p1', there);
    await t.minute(60);
    // Gone again later: that is a new one.
    t.devices.set('p1', null);
    await t.minute(61);
    await t.minute(62);
    expect(list()).toEqual([
      ['p1', 'HTTP 500'],
      ['p1', GONE],
      ['p1', GONE],
    ]);
    expect(problems).toEqual([
      ['HTTP 500', false],
      [GONE, false],
      [GONE, true],
      [GONE, false],
    ]);
  });

  it('closes a deselected signal with one null and then leaves it', async () => {
    const t = setup();
    t.select(sel({ p1: ['measure_power', 'measure_power.l1'] }));
    t.devices.set(
      'p1',
      device('p1', { measure_power: 5, 'measure_power.l1': 5 })
    );
    await t.minute(0);
    t.select(sel({ p1: ['measure_power'] }));
    await t.minute(1);
    await t.minute(2);
    await t.minute(15);
    const l1 = t.storage
      .listSignals()
      .find(s => s.capability === 'measure_power.l1')?.id;
    expect(
      t.storage
        .readRaw(Q, Q + 3600)
        .filter(r => r.signalId === l1)
        .map(r => r.value)
    ).toEqual([5, null]);
    expect([...t.recorder.lastValues.keys()]).toEqual(['p1/measure_power']);
  });

  it('records the app’s own values', async () => {
    const t = setup({
      internal: () => [
        { name: 'heap_used_mb', title: 'Heap', units: 'MB', value: 7.7 },
      ],
    });
    await t.minute(0);
    expect(t.storage.listSignals()[0]).toMatchObject({
      key: 'app/heap_used_mb',
      deviceId: 'app',
    });
    expect(t.storage.readRaw(Q, Q + 60)[0]?.value).toBe(7.7);
  });

  it('does not skip a value as unchanged after a failed write', async () => {
    const t = setup();
    t.select(sel({ p1: ['measure_power'] }));
    t.devices.set('p1', device('p1', { measure_power: 7 }));
    const original = t.storage.writeMinute.bind(t.storage);
    const spy = vi
      .spyOn(t.storage, 'writeMinute')
      .mockImplementationOnce(() => {
        throw new Error('disk full');
      });
    expect(await t.minute(0)).toBeNull();
    spy.mockImplementation(original);
    await t.minute(1);
    expect(
      t.storage.readRaw(Q, Q + 900).map(r => [(r.ts - Q) / 60, r.value])
    ).toEqual([[1, 7]]);
  });

  it('does nothing while switched off, and never runs two minutes at once', async () => {
    let enabled = false;
    const t = setup({ enabled: () => enabled });
    expect(await t.minute(0)).toBeNull();
    expect(t.storage.readMinutes(Q, Q + 60)).toEqual([]);
    enabled = true;
    t.select(sel({ p1: ['measure_power'] }));
    let release: (() => void) | null = null;
    t.readDevice.mockImplementationOnce(
      () =>
        new Promise(resolve => {
          release = () => resolve(device('p1', { measure_power: 1 }));
        })
    );
    const first = t.minute(1);
    expect(await t.minute(2)).toBeNull();
    expect(t.recorder.skipped).toBe(1);
    (release as unknown as () => void)();
    await first;
    expect(t.storage.readMinutes(Q, Q + 900)).toHaveLength(1);
  });

  it('schedules itself a few seconds after each minute', async () => {
    const t = setup();
    t.clock.ms = Q * 1000 + 20_000;
    t.recorder.start();
    expect(t.clock.timers).toHaveLength(1);
    expect(t.clock.timers[0]?.at).toBe((Q + 60) * 1000 + 5_000);
    t.recorder.stop();
    expect(t.clock.timers).toHaveLength(0);
  });

  it('feeds the summarizer the quarter it needs (end to end)', async () => {
    const t = setup();
    t.select(sel({ p1: ['meter_power.consumed', 'measure_power'] }));
    for (let i = 0; i < 31; i++) {
      t.devices.set(
        'p1',
        device('p1', {
          'meter_power.consumed': 100 + i * 0.01,
          measure_power: 600,
        })
      );
      await t.minute(i);
    }
    const summarizer = new Summarizer(t.storage, () => 'UTC');
    summarizer.run(Q + 31 * 60 + 5);
    const quarters = t.storage.readAggregates('quarter', Q, Q + 3600);
    const counter = t.storage.listSignals().find(s => s.kind === 'counter')?.id;
    const q = quarters.filter(a => a.signalId === counter);
    expect(q).toHaveLength(2);
    expect(q[0]?.delta).toBeCloseTo(0.14, 9);
    // The second quarter starts from the first one's last value.
    expect(q[1]?.delta).toBeCloseTo(0.15, 9);
    const power = quarters.find(a => a.signalId !== counter);
    expect(power).toMatchObject({ n: 15, mean: 600 });
  });
});
