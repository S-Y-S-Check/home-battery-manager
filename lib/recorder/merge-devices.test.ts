import { APP_NAME } from '../app-name';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RENAMED_CAPABILITIES } from '../homey/capability-rename';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { SignalRow, Storage } from '../db/types';
import type { Scheduler } from '../session';
import type { DeviceSnapshot } from '../webapi/devices';
import { HomeyWebApi, type FetchLike } from '../webapi/homey-web-api';
import {
  capabilityOn,
  devicesWithRenamed,
  findOrphans,
  mergeDevice,
  mergeRenamedOnDevice,
  selectionAfterMerge,
} from './merge-devices';
import { START_DELAY_MS } from './backfill';
import { SELECTION_KEY, type Selection } from './selection';
import { RENAME_ATTEMPTS, RecorderService } from './service';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const Q = 1_796_000_400;

function device(
  id: string,
  name: string,
  caps: Record<string, number>
): DeviceSnapshot {
  const capabilities: DeviceSnapshot['capabilities'] = {};
  for (const [cap, value] of Object.entries(caps)) {
    capabilities[cap] = {
      id: cap,
      type: 'number',
      title: cap,
      units: '%',
      value,
      getable: true,
      lastUpdated: null,
    };
  }
  return {
    id,
    name,
    zoneId: null,
    className: 'battery',
    driverId: null,
    available: true,
    capabilities,
  };
}

function signal(
  id: number,
  deviceId: string,
  capability: string,
  deviceName: string
): SignalRow {
  return {
    id,
    key: `${deviceId}/${capability}`,
    deviceId,
    capability,
    deviceName,
    title: capability,
    units: '%',
    kind: 'gauge',
    firstSeen: Q,
    lastSeen: Q + 3600,
  };
}

// Our S2400 after 0.2.1, and the AECC S2400 with its app switched off.
const NEW = device('bat-new', 'S2400', {
  measure_battery: 90,
  battery_min_soc: 10,
  battery_last_update: 0,
});
const OLD_EMPTY = device('aecc-old', 'S2400', {});
const AECC_LIVE = device('aecc-old', 'S2400', {
  measure_battery: 80,
  aecc_min_soc: 10,
});

describe('capabilityOn', () => {
  it('renames only where the target has the new id and not the old', () => {
    expect(capabilityOn('aecc_min_soc', NEW, RENAMED_CAPABILITIES)).toBe(
      'battery_min_soc'
    );
    expect(capabilityOn('aecc_min_soc', AECC_LIVE, RENAMED_CAPABILITIES)).toBe(
      'aecc_min_soc'
    );
    expect(capabilityOn('measure_battery', NEW, RENAMED_CAPABILITIES)).toBe(
      'measure_battery'
    );
  });
});

describe('findOrphans', () => {
  it('lists recorded devices without capabilities, with a same-name target', () => {
    const signals = [
      signal(1, 'aecc-old', 'measure_battery', 'S2400'),
      signal(2, 'aecc-old', 'aecc_min_soc', 'S2400'),
      signal(3, 'bat-new', 'measure_battery', 'S2400'),
      signal(4, 'gone', 'measure_power', 'Oude stekker'),
      signal(5, 'app', 'heap_used_mb', APP_NAME.nl),
    ];
    expect(findOrphans(signals, [NEW, OLD_EMPTY])).toEqual([
      {
        deviceId: 'gone',
        deviceName: 'Oude stekker',
        signals: 1,
        firstSeen: Q,
        lastSeen: Q + 3600,
        capabilities: ['measure_power'],
        inHomey: false,
        suggestedTarget: null,
        battery: false,
      },
      {
        deviceId: 'aecc-old',
        deviceName: 'S2400',
        signals: 2,
        firstSeen: Q,
        lastSeen: Q + 3600,
        capabilities: ['aecc_min_soc', 'measure_battery'],
        inHomey: true,
        suggestedTarget: 'bat-new',
        battery: true,
      },
    ]);
  });

  it('suggests nothing when two current devices share the name', () => {
    const twin = { ...NEW, id: 'bat-two' };
    const [orphan] = findOrphans(
      [signal(1, 'aecc-old', 'measure_battery', 'S2400')],
      [NEW, twin]
    );
    expect(orphan?.suggestedTarget).toBeNull();
  });
});

describe('selectionAfterMerge', () => {
  const selection: Selection = {
    devices: {
      'aecc-old': { name: 'S2400', caps: ['measure_battery', 'aecc_min_soc'] },
      'bat-new': { name: 'S2400', caps: ['measure_battery'] },
    },
  };

  it('moves the ticks of a replaced device, renamed, and drops the old one', () => {
    expect(
      selectionAfterMerge(selection, 'aecc-old', NEW, RENAMED_CAPABILITIES)
    ).toEqual({
      devices: {
        'bat-new': {
          name: 'S2400',
          caps: ['measure_battery', 'battery_min_soc'],
        },
      },
    });
  });

  it('renames on the same device and keeps ticks the device lacks now', () => {
    const own: Selection = {
      devices: {
        'bat-new': {
          name: 'S2400',
          caps: ['aecc_min_soc', 'measure_power.grid', 'battery_min_soc'],
        },
      },
    };
    expect(
      selectionAfterMerge(own, 'bat-new', NEW, RENAMED_CAPABILITIES)
    ).toEqual({
      devices: {
        'bat-new': {
          name: 'S2400',
          caps: ['battery_min_soc', 'measure_power.grid'],
        },
      },
    });
    const done = selectionAfterMerge(
      { devices: { 'bat-new': { name: 'S2400', caps: ['battery_min_soc'] } } },
      'bat-new',
      NEW,
      RENAMED_CAPABILITIES
    );
    expect(done).toBeNull();
  });
});

describe('devicesWithRenamed', () => {
  it('finds devices by recorded signal or by tick', () => {
    expect(
      devicesWithRenamed(
        [signal(1, 'bat-new', 'aecc_min_soc', 'S2400')],
        { devices: { pv: { name: 'S2400 PV', caps: ['aecc_last_update'] } } },
        RENAMED_CAPABILITIES
      )
    ).toEqual(['bat-new', 'pv']);
  });
});

describe('merging in storage', () => {
  it('renames on one device and merges a replaced device', () => {
    const s = new SqliteStorage(sqlite, null);
    const base = { title: 't', units: '%', kind: 'gauge' as const };
    const oldSoc = s.ensureSignal(
      {
        key: 'aecc-old/measure_battery',
        deviceId: 'aecc-old',
        capability: 'measure_battery',
        deviceName: 'S2400',
        ...base,
      },
      Q
    );
    const oldLimit = s.ensureSignal(
      {
        key: 'aecc-old/aecc_min_soc',
        deviceId: 'aecc-old',
        capability: 'aecc_min_soc',
        deviceName: 'S2400',
        ...base,
      },
      Q
    );
    s.ensureSignal(
      {
        key: 'bat-new/aecc_min_soc',
        deviceId: 'bat-new',
        capability: 'aecc_min_soc',
        deviceName: 'S2400',
        ...base,
      },
      Q + 900
    );
    s.writeMinute({ ts: Q, ok: 1, failed: 0 }, [
      { signalId: oldSoc, ts: Q, value: 80 },
      { signalId: oldLimit, ts: Q, value: 10 },
    ]);
    s.writeContext([
      {
        ts: Q,
        source: 'device:aecc-old',
        key: 'aecc_last_update',
        value: '2026-12-03 09:59:58',
      },
    ]);

    const renamed = mergeRenamedOnDevice(s, NEW, RENAMED_CAPABILITIES);
    expect(renamed).toMatchObject({ signals: 1 });
    expect(renamed?.keys).toEqual([
      'bat-new/aecc_min_soc',
      'bat-new/battery_min_soc',
    ]);
    // The AECC device keeps its own ids: it still has them.
    expect(mergeRenamedOnDevice(s, AECC_LIVE, RENAMED_CAPABILITIES)).toBeNull();

    // 0.6.4: with the moment from which only the new device counts.
    const merged = mergeDevice(s, 'aecc-old', NEW, RENAMED_CAPABILITIES, {
      stopS: Q + 900,
      nowS: Q + 900,
      timeZone: 'Europe/Amsterdam',
    });
    expect(merged).toMatchObject({
      from: 'aecc-old',
      to: 'bat-new',
      signals: 2,
      // Not counted for a replaced device: that reads every table as a whole.
      raw: null,
      quarter: null,
      context: 1,
    });
    expect(s.readRaw(Q, Q + 60).map(r => r.value)).toEqual([80, 10]);
    expect(
      s
        .listSignals()
        .map(x => x.key)
        .sort()
    ).toEqual(['bat-new/battery_min_soc', 'bat-new/measure_battery']);
    expect(s.readContext(Q, Q + 1)[0]).toMatchObject({
      source: 'device:bat-new',
      key: 'battery_last_update',
    });
    s.close();
  });
});

describe('RecorderService merges', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length) {
      const d = dirs.pop();
      if (d) rmSync(d, { recursive: true, force: true });
    }
  });

  /** 0.7.2: the devices the user does not share with the app (or no answer). */
  const unshared = new Map<string, number>();
  afterEach(() => unshared.clear());

  function api(devices: Record<string, unknown>): HomeyWebApi {
    const fetch: FetchLike = async url => {
      const one = /\/device\/([^/?]+)$/.exec(url);
      let status = 200;
      let body: unknown = {};
      if (url.endsWith('/device'))
        body = Object.fromEntries(
          Object.entries(devices).filter(([id]) => !unshared.has(id))
        );
      else if (one) {
        const id = one[1] ?? '';
        body = devices[id] ?? null;
        if (body === null) status = 404;
        else if (unshared.has(id)) {
          status = unshared.get(id)!;
          body = { error: 'Device Not Allowed' };
        }
      }
      return { status, ok: status === 200, json: async () => body };
    };
    return new HomeyWebApi({
      getLocalUrl: async () => 'http://127.0.0.1:4859',
      getOwnerApiToken: async () => 't',
      getHomeyId: async () => 'h',
      fetch,
    });
  }

  function raw(id: string, name: string, caps: Record<string, number>) {
    const capabilitiesObj: Record<string, unknown> = {};
    for (const [cap, value] of Object.entries(caps)) {
      capabilitiesObj[cap] = { type: 'number', title: cap, units: '%', value };
    }
    return { id, name, class: 'battery', capabilitiesObj };
  }

  function service(
    dir: string,
    settings: Map<string, unknown>,
    devices: Record<string, unknown>,
    ms: number
  ) {
    const timers: (() => void)[] = [];
    const scheduler: Scheduler = {
      now: () => ms,
      // The Insights backfill waits minutes before it starts; its timer is
      // kept apart so these tests drive the recorder's minutes only.
      setTimeout: (fn, ms) => {
        if (ms >= START_DELAY_MS) return 0;
        timers.push(fn);
        return timers.length;
      },
      clearTimeout: () => undefined,
    };
    const svc = new RecorderService({
      userdataDir: dir,
      settings: () => ({
        get: (k: string) => settings.get(k),
        set: (k: string, v: unknown) => {
          settings.set(k, v);
        },
      }),
      webApi: () => api(devices),
      scheduler,
      timeZone: () => 'Europe/Amsterdam',
      memory: () => null,
      log: () => undefined,
      error: () => undefined,
    });
    return { svc, timers };
  }

  async function oneMinute(t: {
    svc: RecorderService;
    timers: (() => void)[];
  }) {
    const before = t.svc.status().recorder.lastMinute;
    t.timers.shift()?.();
    await vi.waitFor(
      () => {
        const now = t.svc.status().recorder.lastMinute;
        expect(now).not.toBeNull();
        expect(now).not.toBe(before);
      },
      { timeout: 5_000, interval: 10 }
    );
  }

  function signalKeys(svc: RecorderService): string[] {
    const csv = svc.exportCsv({
      table: 'signal',
      from: '2026-11-01',
      to: '2026-12-31',
    }).csv;
    return csv
      .split('\n')
      .slice(1)
      .filter(line => line.length > 0)
      .map(line => line.split(',')[1] ?? '')
      .sort();
  }

  it('renames at start, lists the old device and merges it on request', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-merge-'));
    dirs.push(dir);
    const settings = new Map<string, unknown>();
    settings.set(SELECTION_KEY, {
      devices: {
        'aecc-old': {
          name: 'S2400',
          caps: ['measure_battery', 'aecc_min_soc'],
        },
        'bat-new': { name: 'S2400', caps: ['measure_battery', 'aecc_min_soc'] },
      },
    });

    // Morning: both apps' devices still carry aecc_min_soc.
    const before = service(
      dir,
      settings,
      {
        'aecc-old': raw('aecc-old', 'S2400', {
          measure_battery: 80,
          aecc_min_soc: 10,
        }),
        'bat-new': raw('bat-new', 'S2400', {
          measure_battery: 90,
          aecc_min_soc: 10,
        }),
      },
      Q * 1000 + 5_000
    );
    await before.svc.start('0.2.1');
    await oneMinute(before);
    before.svc.stop();

    // After 0.2.1: our device renamed, the AECC app switched off.
    const after = service(
      dir,
      settings,
      {
        'aecc-old': raw('aecc-old', 'S2400', {}),
        'bat-new': raw('bat-new', 'S2400', {
          measure_battery: 91,
          battery_min_soc: 10,
        }),
      },
      (Q + 3600) * 1000 + 5_000
    );
    await after.svc.start('0.2.2');
    // The rename runs in the first recorder minute, not at start.
    await oneMinute(after);
    expect(signalKeys(after.svc)).toEqual([
      'aecc-old/aecc_min_soc',
      'aecc-old/measure_battery',
      'bat-new/battery_min_soc',
      'bat-new/measure_battery',
    ]);
    expect(
      (settings.get(SELECTION_KEY) as Selection).devices['bat-new']?.caps
    ).toEqual(['measure_battery', 'battery_min_soc']);

    const orphans = await after.svc.orphanDevices();
    expect(orphans.map(o => [o.deviceId, o.suggestedTarget])).toEqual([
      ['aecc-old', 'bat-new'],
    ]);

    await expect(after.svc.mergeDevices('bat-new', 'aecc-old')).rejects.toThrow(
      /still in use/
    );
    await expect(
      after.svc.mergeDevices('aecc-old', 'aecc-old')
    ).rejects.toThrow(/itself/);
    await expect(after.svc.mergeDevices('../x', 'bat-new')).rejects.toThrow(
      /invalid/
    );

    const result = await after.svc.mergeDevices('aecc-old', 'bat-new');
    expect(result).toMatchObject({
      from: 'aecc-old',
      to: 'bat-new',
      signals: 2,
    });
    // Remembered, so the Insights of the old device can follow (0.2.5).
    expect(after.svc.deviceMerges()).toEqual([
      { from: 'aecc-old', to: 'bat-new' },
    ]);
    expect(signalKeys(after.svc)).toEqual([
      'bat-new/battery_min_soc',
      'bat-new/measure_battery',
    ]);
    expect(
      Object.keys((settings.get(SELECTION_KEY) as Selection).devices)
    ).toEqual(['bat-new']);
    expect(await after.svc.orphanDevices()).toEqual([]);
    expect(after.svc.status().events.some(e => e.kind === 'merge')).toBe(true);

    // The next minute records on as one signal per value.
    await oneMinute(after);
    expect(signalKeys(after.svc)).toEqual([
      'bat-new/battery_min_soc',
      'bat-new/measure_battery',
    ]);
    after.svc.stop();
  });

  /** Quarters of a value of a device, from hour `a` to hour `b` after Q. */
  function quarters(
    s: Storage,
    deviceId: string,
    capability: string,
    [a, b]: [number, number],
    mean: number
  ): void {
    const base = Q - (Q % 900);
    const id = s.ensureSignal(
      {
        key: `${deviceId}/${capability}`,
        deviceId,
        capability,
        deviceName: deviceId,
        title: capability,
        units: capability === 'meter_power' ? 'kWh' : '°C',
        kind: capability === 'meter_power' ? 'counter' : 'gauge',
      },
      base + a * 3600
    );
    const rows = [];
    for (let t = base + a * 3600; t < base + b * 3600; t += 900) {
      // Never the same for long: that would be a plug that froze.
      const v = mean + (t % 3600) / 36_000;
      rows.push({
        signalId: id,
        ts: t,
        n: 15,
        mean: v,
        min: v,
        max: v,
        first: v,
        last: v,
        delta: 0.1,
        rise: 0.1,
      });
    }
    s.writeAggregates('quarter', rows);
  }

  it('a merge that fails halfway and is done again loses nothing', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-merge-'));
    dirs.push(dir);
    const { svc } = service(
      dir,
      new Map(),
      {
        'plug-new': raw('plug-new', 'Stekker', {
          measure_power: 5,
          meter_power: 1,
        }),
      },
      (Q + 120 * 3600) * 1000
    );
    await svc.start('test');
    const s = svc.storageHandle()!;
    for (const [capability, was, now] of [
      ['measure_power', 100, 50],
      ['meter_power', 5, 900],
    ] as const) {
      quarters(s, 'plug-old', capability, [0, 110], was);
      quarters(s, 'plug-new', capability, [96, 120], now);
    }
    const real = s.mergeSignal.bind(s);
    let n = 0;
    s.mergeSignal = (...a) => {
      if (++n === 2) throw new Error('database or disk is full');
      return real(...a);
    };
    await expect(svc.mergeDevices('plug-old', 'plug-new')).rejects.toThrow(
      'full'
    );
    s.mergeSignal = real;
    await svc.mergeDevices('plug-old', 'plug-new');
    for (const [capability, was, now] of [
      ['measure_power', 100, 50],
      ['meter_power', 5, 900],
    ] as const) {
      const id = s
        .listSignals()
        .find(x => x.key === `plug-new/${capability}`)!.id;
      const rows = s.readAggregatesFor('quarter', [id], 0, 1e11);
      expect(rows, capability).toHaveLength(480);
      expect(rows.filter(r => Math.floor(r.mean!) === was)).toHaveLength(
        96 * 4
      );
      expect(rows.filter(r => Math.floor(r.mean!) === now)).toHaveLength(
        24 * 4
      );
    }
    // The recorder knows no id any more of a signal that is gone.
    expect(s.listSignals().map(x => x.deviceId)).toEqual([
      'plug-new',
      'plug-new',
    ]);
    svc.stop();
  });

  it('two that measured side by side for days: also without a power', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-merge-'));
    dirs.push(dir);
    const sensor = (
      id: string,
      value: number,
      agoMs: number,
      nowMs: number
    ) => ({
      id,
      name: id,
      class: 'sensor',
      available: true,
      capabilitiesObj: {
        measure_temperature: {
          type: 'number',
          title: 'T',
          units: '°C',
          value,
          getable: true,
          lastUpdated: new Date(nowMs - agoMs).toISOString(),
        },
      },
    });
    const nowMs = (Q + 80 * 3600) * 1000;
    const settings = new Map<string, unknown>([
      [
        'roles',
        {
          current: {
            temp_outdoor: [
              { deviceId: 'balcony', capability: 'measure_temperature' },
            ],
          },
          history: [],
        },
      ],
    ]);
    const { svc } = service(
      dir,
      settings,
      {
        balcony: sensor('balcony', 5, 3_600_000, nowMs),
        living: sensor('living', 21.5, 5_000, nowMs),
      },
      nowMs
    );
    await svc.start('test');
    const s = svc.storageHandle()!;
    quarters(s, 'balcony', 'measure_temperature', [0, 79], 5);
    quarters(s, 'living', 'measure_temperature', [20, 80], 21.5);
    const check = (await svc.checkReplacement('balcony', 'living')) as {
      ok: boolean;
      blocks?: string[];
      code?: string;
    };
    expect(check).toMatchObject({ ok: false, blocks: ['both_measured'] });
    await svc.replaceDevice('balcony', 'living', check.code);
    expect(s.listSignals().map(x => x.deviceId)).toEqual(['balcony', 'living']);
    svc.stop();
  });

  // 0.7.2: since Homey 13.7.1 the user chooses which devices an app may see.
  // Until 0.7.1 such a washer was "no longer in Homey", and "Vervangen door…"
  // moved all it ever measured to the dryer, for good.
  describe('a device that is only not shared with this app', () => {
    const nowMs = (Q + 80 * 3600) * 1000;
    const plug = (id: string, name: string, w: number) => ({
      id,
      name,
      class: 'socket',
      available: true,
      capabilitiesObj: {
        measure_power: {
          type: 'number',
          title: 'P',
          units: 'W',
          value: w,
          getable: true,
          lastUpdated: new Date(nowMs - 5_000).toISOString(),
        },
      },
    });
    async function house() {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-merge-'));
      dirs.push(dir);
      const devices: Record<string, unknown> = {
        washer: plug('washer', 'Wasmachine', 2),
        dryer: plug('dryer', 'Droger', 900),
        battery: raw('battery', 'S2400', { measure_battery: 50 }),
        battery2: raw('battery2', 'S2400 nieuw', { measure_battery: 50 }),
      };
      const { svc } = service(dir, new Map(), devices, nowMs);
      await svc.start('test');
      const s = svc.storageHandle()!;
      quarters(s, 'washer', 'measure_power', [0, 40], 300);
      quarters(s, 'battery', 'measure_battery', [0, 40], 60);
      const old = (await svc.orphanDevices()).map(o => [
        o.deviceName,
        o.hidden === true,
      ]);
      expect(old).toEqual([]);
      const of = () => s.listSignals().map(x => x.deviceId);
      return { svc, devices, of };
    }

    it('is told apart from one that is gone', async () => {
      const { svc, devices } = await house();
      unshared.set('washer', 403);
      delete devices.battery;
      const list = await svc.orphanDevices();
      expect(list.map(o => [o.deviceId, o.hidden, o.inHomey])).toEqual([
        ['battery', undefined, false],
        ['washer', true, false],
      ]);
      svc.stop();
    });

    it('nothing is shared at all: every one by what Homey says of it', async () => {
      const { svc, devices } = await house();
      for (const id of Object.keys(devices)) unshared.set(id, 403);
      expect((await svc.orphanDevices()).map(o => o.hidden)).toEqual([
        true,
        true,
      ]);
      // An empty list, and no answer about them either: nothing is said.
      for (const id of Object.keys(devices)) unshared.set(id, 503);
      const later = service(dirs.at(-1)!, new Map(), devices, nowMs).svc;
      svc.stop();
      await later.start('test');
      expect(await later.orphanDevices()).toEqual([]);
      later.stop();
    });

    it('its task on Meters and sun, and with the meters to replace', async () => {
      const { svc, devices } = await house();
      const power = (deviceId: string) => ({
        deviceId,
        capability: 'measure_power',
      });
      svc.saveRoles({
        current: { grid: [power('dryer')], pv_ac: [power('washer')] },
      });
      const look = async () => {
        const { gone, hidden } = await svc.rolesView();
        const swap = await svc.replaceableMeters();
        return [gone, hidden, swap.map(m => [m.id, m.hidden === true])];
      };
      const both = (washer: boolean, dryer: boolean) => [
        ['dryer', dryer],
        ['washer', washer],
      ];
      expect(await look()).toEqual([{}, [], both(false, false)]);
      unshared.set('washer', 403);
      expect(await look()).toEqual([
        { washer: 'washer' },
        ['washer'],
        both(true, false),
      ]);
      // Nothing is shared.
      for (const id of Object.keys(devices)) unshared.set(id, 403);
      expect(await look()).toEqual([
        { dryer: null, washer: 'washer' },
        ['dryer', 'washer'],
        both(true, true),
      ]);
      svc.stop();
    });

    it('takes no part in “Vervangen door…”, also from an old page', async () => {
      const { svc, devices, of } = await house();
      unshared.set('washer', 403);
      const check = (await svc.checkReplacement('washer', 'dryer')) as {
        code: string;
      };
      expect(check).toMatchObject({
        ok: false,
        blocks: ['old_hidden'],
        old: { state: 'hidden' },
      });
      expect(
        await svc.replaceDevice('washer', 'dryer', check.code)
      ).toMatchObject({ ok: false });
      expect(of()).toEqual(['washer', 'battery']);
      // Homey does not answer about it: not for good on a guess.
      unshared.set('washer', 503);
      expect(await svc.checkReplacement('washer', 'dryer')).toMatchObject({
        ok: false,
        blocks: ['old_unsure'],
      });
      // Really gone: as before.
      unshared.clear();
      delete devices.washer;
      expect(await svc.checkReplacement('washer', 'dryer')).toMatchObject({
        ok: true,
        blocks: [],
      });
      svc.stop();
    });

    it('a battery is not merged into another one either', async () => {
      const { svc, devices, of } = await house();
      unshared.set('battery', 403);
      await expect(svc.mergeDevices('battery', 'battery2')).rejects.toThrow(
        /not shared with this app/
      );
      expect(of()).toEqual(['washer', 'battery']);
      unshared.clear();
      delete devices.battery;
      await svc.mergeDevices('battery', 'battery2');
      expect(of().sort()).toEqual(['battery2', 'washer']);
      svc.stop();
    });
  });

  // What happened on the NUC 03-12 with 0.2.2 as first built: at start the
  // Web API showed our own S2400 without capabilities.
  async function recordedBefore(dir: string, settings: Map<string, unknown>) {
    settings.set(SELECTION_KEY, {
      devices: {
        'bat-new': { name: 'S2400', caps: ['measure_battery', 'aecc_min_soc'] },
      },
    });
    const before = service(
      dir,
      settings,
      {
        'bat-new': raw('bat-new', 'S2400', {
          measure_battery: 90,
          aecc_min_soc: 10,
        }),
      },
      Q * 1000 + 5_000
    );
    await before.svc.start('0.2.1');
    await oneMinute(before);
    before.svc.stop();
  }

  it('waits for a device still starting up, then renames', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-merge-'));
    dirs.push(dir);
    const settings = new Map<string, unknown>();
    await recordedBefore(dir, settings);

    const devices: Record<string, unknown> = {
      'bat-new': raw('bat-new', 'S2400', {}),
    };
    const after = service(dir, settings, devices, (Q + 3600) * 1000 + 5_000);
    await after.svc.start('0.2.2');
    await oneMinute(after);
    expect(signalKeys(after.svc)).toContain('bat-new/aecc_min_soc');

    devices['bat-new'] = raw('bat-new', 'S2400', {
      measure_battery: 91,
      battery_min_soc: 10,
    });
    await oneMinute(after);
    expect(signalKeys(after.svc)).toEqual([
      'bat-new/battery_min_soc',
      'bat-new/measure_battery',
    ]);
    expect(
      after.svc.status().events.filter(e => e.kind === 'merge')
    ).toHaveLength(1);
    after.svc.stop();
  });

  it('stops trying after the set number of minutes', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ems-merge-'));
    dirs.push(dir);
    const settings = new Map<string, unknown>();
    await recordedBefore(dir, settings);

    const devices: Record<string, unknown> = {
      'bat-new': raw('bat-new', 'S2400', {}),
    };
    const after = service(dir, settings, devices, (Q + 3600) * 1000 + 5_000);
    await after.svc.start('0.2.2');
    for (let i = 0; i < RENAME_ATTEMPTS; i++) await oneMinute(after);
    devices['bat-new'] = raw('bat-new', 'S2400', {
      measure_battery: 91,
      battery_min_soc: 10,
    });
    await oneMinute(after);
    expect(signalKeys(after.svc)).toContain('bat-new/aecc_min_soc');
    after.svc.stop();
  });
});

describe('findOrphans with a switched-off app', () => {
  it('counts a device with only a button as not in use', () => {
    const buttonOnly: DeviceSnapshot = {
      ...OLD_EMPTY,
      capabilities: {
        'button.reset_meters': {
          id: 'button.reset_meters',
          type: 'boolean',
          title: 'Reset',
          units: null,
          value: null,
          getable: false,
          lastUpdated: null,
        },
      },
    };
    const [orphan] = findOrphans(
      [signal(1, 'aecc-old', 'measure_battery', 'S2400')],
      [NEW, buttonOnly]
    );
    expect(orphan).toMatchObject({
      deviceId: 'aecc-old',
      inHomey: true,
      suggestedTarget: 'bat-new',
    });
  });
});
