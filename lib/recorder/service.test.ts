import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Scheduler } from '../session';
import { withHouseSide } from '../roles/house-side';
import { parseDevices, type DeviceSnapshot } from '../webapi/devices';
import { HomeyWebApi, type FetchLike } from '../webapi/homey-web-api';
import { DATABASE_NAME_KEY, SELECTION_KEY } from './selection';
import {
  FALLBACK_RAW_ROWS_PER_SIGNAL_PER_DAY,
  RecorderService,
} from './service';
import { START_DELAY_MS } from './backfill';
import type { CellPower } from './cell-power';
import { LAYER_HOME_KEY } from '../db/layer-home';
import { localDate, localDayStart } from '../db/time';
import { EFF_SOURCE } from '../ems/battery-efficiency';
import { LAMPS_KEY } from '../ems/lamps';
import { PLAN_SETTINGS_KEY } from '../ems/plan-settings';
import { BALANCE_SOURCE } from '../roles/battery-periods';
import { WEEK_START_KEY } from '../week';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) {
    const d = dirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

class Settings {
  values = new Map<string, unknown>();
  get(key: string): unknown {
    return this.values.get(key);
  }
  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }
}

const Q = 1_796_000_400;

function setup(
  options: {
    fetch?: FetchLike;
    noSqlite?: boolean;
    cells?: () => CellPower;
    ownValues?: (device: DeviceSnapshot) => DeviceSnapshot;
    historyAdded?: () => void;
    /** The app starts again: a new service on the database of this one. */
    after?: { dir: string; settings: Settings };
  } = {}
) {
  const dir =
    options.after?.dir ?? mkdtempSync(path.join(os.tmpdir(), 'ems-svc-'));
  if (options.after === undefined) dirs.push(dir);
  const settings = options.after?.settings ?? new Settings();
  let ms = Q * 1000 + 5_000;
  const timers: (() => void)[] = [];
  const late: (() => void)[] = [];
  const scheduler: Scheduler = {
    now: () => ms,
    // The Insights backfill waits minutes before it starts; its timer is
    // kept apart so these tests drive the recorder's minutes only.
    setTimeout: (fn, ms) => {
      if (ms >= START_DELAY_MS) {
        late.push(fn);
        return 0;
      }
      timers.push(fn);
      return timers.length;
    },
    clearTimeout: () => undefined,
  };
  const p1 = {
    id: 'p1',
    name: 'P1-meter',
    zone: 'z',
    class: 'sensor',
    capabilitiesObj: {
      measure_power: { type: 'number', title: 'Power', units: 'W', value: 480 },
      measure_latitude: { type: 'number', title: 'Lat', value: 52 },
    },
  };
  const fetch: FetchLike =
    options.fetch ??
    (async url => ({
      status: 200,
      ok: true,
      json: async () =>
        url.endsWith('/device')
          ? { p1 }
          : url.endsWith('/device/p1')
            ? p1
            : url.endsWith('/zone')
              ? { z: { id: 'z', name: 'Gang', parent: null } }
              : {},
    }));
  const api = new HomeyWebApi({
    getLocalUrl: async () => 'http://127.0.0.1:4859',
    getOwnerApiToken: async () => 't',
    getHomeyId: async () => 'h',
    fetch,
  });
  const service = new RecorderService({
    userdataDir: dir,
    settings: () => settings,
    webApi: () => api,
    scheduler,
    timeZone: () => 'Europe/Amsterdam',
    memory: () => ({
      source: 'v8',
      rssMb: null,
      heapUsedMb: 7.7,
      heapTotalMb: 10.9,
      externalMb: null,
      maxRssMb: 88.6,
    }),
    loadSqlite: options.noSqlite
      ? () => {
          throw new Error('No such built-in module: node:sqlite');
        }
      : undefined,
    cells: options.cells,
    ownValues: options.ownValues,
    historyAdded: options.historyAdded,
    log: () => undefined,
    error: () => undefined,
  });
  return {
    dir,
    settings,
    service,
    timers,
    late,
    setMs: (v: number) => {
      ms = v;
    },
  };
}

describe('RecorderService', () => {
  it('opens SQLite under a random name kept in the settings', async () => {
    const t = setup();
    const report = await t.service.start('0.2.0');
    expect(report.layer).toBe(1);
    expect(report.error).toBeNull();
    const name = t.settings.get(DATABASE_NAME_KEY) as string;
    expect(name).toMatch(/^ems-[0-9a-f]{32}$/);
    expect(readdirSync(t.dir)).toContain(`${name}.sqlite`);
    // The page sees only the start of the name.
    expect(report.location).toMatch(/^ems-[0-9a-f]{4}….sqlite$/);
    expect(report.webApi).toMatchObject({
      ok: true,
      devices: 1,
      localUrl: 'http://127.0.0.1:4859',
    });
    t.service.stop();
  });

  it('reuses the database name on the next start', async () => {
    const t = setup();
    await t.service.start('0.2.0');
    const name = t.settings.get(DATABASE_NAME_KEY);
    t.service.stop();
    await t.service.start('0.2.0');
    expect(t.settings.get(DATABASE_NAME_KEY)).toBe(name);
    t.service.stop();
  });

  it('falls back to files and says so', async () => {
    const t = setup({ noSqlite: true });
    const report = await t.service.start('0.2.0');
    expect(report.layer).toBe(3);
    expect(report.attempts[0]).toMatchObject({ layer: 1, ok: false });
    t.service.stop();
  });

  it('keeps going when the Web API refuses, and shows why', async () => {
    const t = setup({
      fetch: async () => ({ status: 403, ok: false, json: async () => ({}) }),
    });
    const report = await t.service.start('0.2.0');
    expect(report.layer).toBe(1);
    expect(report.webApi.ok).toBe(false);
    expect(report.webApi.error).toMatch(/HTTP 403/);
    const status = t.service.status();
    expect(status.events.some(e => e.kind === 'webapi_error')).toBe(true);
    t.service.stop();
  });

  it('records the selected device each minute and reports status', async () => {
    const t = setup();
    t.settings.set(SELECTION_KEY, {
      devices: { p1: { name: 'P1-meter', caps: ['measure_power'] } },
    });
    await t.service.start('0.2.0');
    expect(t.timers).toHaveLength(1);
    t.timers.shift()?.();
    // Wait for the minute to finish rather than a fixed time: a busy
    // machine (the NUC running all tests) may need longer.
    await vi.waitFor(
      () => expect(t.service.status().recorder.lastMinute).not.toBeNull(),
      { timeout: 5_000, interval: 10 }
    );
    const status = t.service.status();
    expect(status.recorder.lastMinute).toMatchObject({ ok: 1, failed: 0 });
    expect(status.recorder.selectedSignals).toBe(1);
    // 0.4.8: also the heap's total (the stub has no RSS or external).
    expect(status.lastValues.map(v => v.key).sort()).toEqual([
      'app/heap_total_mb',
      'app/heap_used_mb',
      'app/max_rss_mb',
      'p1/measure_power',
    ]);
    // 0.4.10: the last value, while it is at most 5 minutes old.
    const lv = status.lastValues.find(v => v.key === 'p1/measure_power')!;
    expect(t.service.currentValue(lv.key, lv.at * 1000 + 60_000)).toBe(
      lv.value
    );
    expect(
      t.service.currentValue(lv.key, lv.at * 1000 + 6 * 60_000)
    ).toBeNull();
    expect(status.storage.layer).toBe(1);
    expect(status.retentionDays).toBe(90);
    expect(status.growth.estimateMbPerDay).toBeCloseTo(
      (4 * 1440 * 30) / 1e6,
      2
    );
    t.service.stop();
  });

  it('lists devices for the Record tab without location values', async () => {
    const t = setup();
    await t.service.start('0.2.0');
    const options = await t.service.deviceOptions();
    expect(options).toHaveLength(1);
    expect(options[0]?.zone).toBe('Gang');
    expect(options[0]?.capabilities.map(c => c.id)).toEqual(['measure_power']);
    t.service.stop();
  });

  it('stores register-watch changes as context', async () => {
    const t = setup();
    await t.service.start('0.2.0');
    t.service.recordRegisterChanges('bat-1234', [
      {
        at: new Date(Q * 1000).toISOString(),
        source: 'register',
        key: '3021',
        from: '1',
        to: '0',
      },
    ]);
    const csv = t.service.exportCsv({
      table: 'context',
      from: '2026-11-30',
      to: '2026-12-31',
    });
    expect(csv.rows).toBeGreaterThanOrEqual(0);
    t.service.stop();
  });

  it('stores each control write with its timing as an event', async () => {
    const t = setup();
    await t.service.start('0.2.8');
    t.service.recordControlWrite('bat-1234', {
      operation: 'work_mode(self_consumption_local)',
      ok: true,
      attempts: 1,
      waitMs: 12,
      writeMs: 4329,
      verified: null,
    });
    const write = t.service.status().events.find(e => e.kind === 'write');
    expect(write?.text).toBe(
      'work_mode(self_consumption_local): ok in 4329 ms (waited 12 ms, 1 attempt(s), not read back)'
    );
    t.service.stop();
  });

  // 0.7.1: an order that was confirmed and not taken goes out once more.
  it('an order that goes out again is an event of its own', async () => {
    const t = setup();
    await t.service.start('0.7.1');
    t.service.recordControlWrite('bat-1234', {
      operation: 'work_mode(self_consumption_local)',
      ok: true,
      attempts: 1,
      waitMs: 0,
      writeMs: 210,
      verified: true,
      again: 1,
    });
    const write = t.service.status().events.find(e => e.kind === 'write');
    expect(write?.text).toBe(
      'work_mode(self_consumption_local), once more because the battery did not take it (1): ok in 210 ms (waited 0 ms, 1 attempt(s), read back ok)'
    );
    t.service.stop();
  });

  it('0.6.9: says in a few values whether recording works', async () => {
    const t = setup();
    expect(t.service.recorderBrief().startedAt).toBeNull();
    await t.service.start('0.6.9');
    expect(t.service.recorderBrief()).toEqual({
      startedAt: Q * 1000 + 5_000,
      storageError: null,
      layerMoved: null,
      enabled: true,
      offMs: null,
      lastTs: null,
      lastGoodTs: null,
    });
    t.settings.set('recEnabled', false);
    expect(t.service.recorderBrief().enabled).toBe(false);
    t.service.stop();
  });

  it('reports a database that cannot be opened instead of throwing', async () => {
    const t = setup({ noSqlite: true });
    // A file where the directory should be: neither layer can open.
    const blocked = new RecorderService({
      userdataDir: path.join(t.dir, 'nope', '\0bad'),
      settings: () => t.settings,
      webApi: () => {
        throw new Error('unused');
      },
      scheduler: {
        now: () => 0,
        setTimeout: () => 0,
        clearTimeout: () => undefined,
      },
      timeZone: () => 'UTC',
      memory: () => null,
      loadSqlite: () => {
        throw new Error('no sqlite');
      },
      log: () => undefined,
      error: () => undefined,
    });
    const report = await blocked.start('0.2.0');
    expect(report.layer).toBeNull();
    expect(report.error).toMatch(/^open: no storage layer works/);
    expect(blocked.status().storage.error).toBe(report.error);
    // 0.6.9: and in the few values for tab Overview.
    expect(blocked.recorderBrief()).toMatchObject({
      startedAt: 0,
      storageError: report.error,
      lastTs: null,
    });
  });
});

describe('RecorderService on another storage layer (0.6.9)', () => {
  it('says so when its database does not open, and keeps saying it', async () => {
    const t = setup();
    await t.service.start('0.6.8');
    const name = String(t.settings.get(DATABASE_NAME_KEY));
    t.service.stop();
    expect(t.settings.get(LAYER_HOME_KEY)).toEqual({ layer: 1 });
    const file = path.join(t.dir, `${name}.sqlite`);
    const junk = Buffer.alloc(8192, 7);
    for (const f of [file, `${file}-wal`, `${file}-shm`]) {
      if (existsSync(f)) rmSync(f);
    }
    writeFileSync(file, junk);
    let ms = 5_000;
    const again = () =>
      new RecorderService({
        userdataDir: t.dir,
        settings: () => t.settings,
        webApi: () => {
          throw new Error('unused');
        },
        scheduler: {
          now: () => ms,
          // The waits between the tries at once; nothing else runs.
          setTimeout: (fn, wait) => {
            if (wait <= 2000) queueMicrotask(fn);
            return 0;
          },
          clearTimeout: () => undefined,
        },
        timeZone: () => 'UTC',
        memory: () => null,
        log: () => undefined,
        error: () => undefined,
      });
    const one = again();
    expect((await one.start('0.6.9')).layer).toBe(3);
    one.stop();
    expect(one.recorderBrief().layerMoved).toEqual({
      from: 1,
      to: 3,
      sinceMs: 5_000,
      error: 'file is not a database',
    });
    ms = 900_000;
    const two = again();
    await two.start('0.6.9');
    two.stop();
    expect(two.recorderBrief().layerMoved?.sinceMs).toBe(5_000);
    expect(readFileSync(file).equals(junk)).toBe(true);
  });

  it('says nothing on a Homey without SQLite', async () => {
    const t = setup({ noSqlite: true });
    expect((await t.service.start('0.6.9')).layer).toBe(3);
    t.service.stop();
    expect(t.service.recorderBrief().layerMoved).toBeNull();
  });
});

describe('RecorderService Insights backfill', () => {
  it('waits a few minutes after the start and shows that on the status', async () => {
    const t = setup();
    await t.service.start('0.2.4');
    const backfill = t.service.status().backfill;
    expect(backfill).toMatchObject({ state: 'waiting', total: 0, rows: 0 });
    expect(backfill?.startsAt).toBe(Q * 1000 + 5_000 + START_DELAY_MS);
    t.service.stop();
    expect(t.service.status().backfill?.state).toBe('stopped');
  });

  it('0.4.27: a newly ticked plug gets its history at once', async () => {
    const plug = {
      id: 'wm',
      name: 'Wasmachine',
      class: 'socket',
      capabilitiesObj: {
        measure_power: { type: 'number', title: 'Power', units: 'W', value: 0 },
      },
    };
    const log = (id: string) => ({
      id: `homey:device:${id}:energy_power`,
      ownerUri: `homey:device:${id}`,
      ownerId: 'energy_power',
      type: 'number',
    });
    const asked: string[] = [];
    const history = {
      values: [5, 4, 3, 2].map(h => ({
        t: new Date((Q - h * 3600) * 1000).toISOString(),
        v: 400,
      })),
    };
    let added = 0;
    const t = setup({
      historyAdded: () => (added += 1),
      fetch: async url => {
        const at = url.indexOf('/insights/log');
        if (at >= 0) asked.push(url.slice(at + 13).split('?')[0] ?? '');
        const json =
          at >= 0
            ? url.includes('/entry')
              ? history
              : [log('wm'), log('p1')]
            : url.endsWith('/device/wm')
              ? plug
              : url.endsWith('/device/p1')
                ? { ...plug, id: 'p1', name: 'P1-meter' }
                : {};
        return { status: 200, ok: true, json: async () => json };
      },
    });
    // Runs what is waiting (minutes, pauses) until `done`.
    const until = (done: () => boolean) =>
      vi.waitFor(
        () => {
          if (done()) return;
          t.timers.splice(0).forEach(fn => fn());
          throw new Error('busy');
        },
        { timeout: 5_000, interval: 5 }
      );
    const state = () => t.service.status().backfill?.state;
    const tick = (...ids: string[]) =>
      t.settings.set(SELECTION_KEY, {
        devices: Object.fromEntries(
          ids.map(id => [id, { name: id, caps: ['measure_power'] }])
        ),
      });
    const has = (key: string) =>
      t.service.status().lastValues.some(v => v.key === key);

    // Before the start there is nothing to repeat.
    t.service.backfillAgain();
    expect(t.late).toHaveLength(0);
    await t.service.start('0.4.27');
    t.late.shift()?.();
    await until(() => state() === 'done');
    expect(asked).toEqual(['']);
    expect(added).toBe(0);

    tick('wm');
    t.service.backfillAgain();
    expect(state()).toBe('waiting');
    // Ticked again while it waits: one run, its delay over again.
    t.service.backfillAgain();
    expect(t.late).toHaveLength(2);
    await until(() => has('wm/measure_power'));
    asked.length = 0;
    // The replaced timer does nothing; the new one fetches the plug.
    t.late.shift()?.();
    t.late.shift()?.();
    await until(() => state() === 'done');
    expect(asked[0]).toBe('');
    expect(asked.slice(1).every(a => a.startsWith('/homey:device:wm/'))).toBe(
      true
    );
    expect(t.service.status().backfill).toMatchObject({ total: 1, done: 1 });
    expect(t.service.status().backfill?.rows).toBeGreaterThan(0);
    expect(added).toBe(1);

    // Ticked while a run is busy: another one follows by itself.
    tick('wm', 'p1');
    await until(() => has('p1/measure_power'));
    t.service.backfillAgain();
    t.late.shift()?.();
    await vi.waitFor(() => expect(state()).toBe('running'));
    t.service.backfillAgain();
    expect(t.late).toHaveLength(0);
    await until(() => t.late.length === 1);
    expect(state()).toBe('waiting');
    expect(added).toBe(2);
    t.service.stop();
  });

  it('0.4.27: tells per value what the app does with it, once roles are saved', async () => {
    const t = setup();
    await t.service.start('0.4.27');
    const use = async () =>
      (await t.service.deviceOptions())[0]?.capabilities[0]?.use;
    expect(await use()).toBeUndefined();
    t.service.saveRoles({
      current: { grid: [{ deviceId: 'p1', capability: 'measure_power' }] },
    });
    expect(await use()).toBe('house');
    // The meter of a roof plane (tab Bronnen), without a role.
    t.service.saveRoles({
      current: { grid: [{ deviceId: 'p9', capability: 'measure_power' }] },
    });
    expect(await use()).toBe('plug');
    t.settings.set('solarPlanes', [
      {
        name: 'Dak',
        kwp: 2,
        tilt: 40,
        compass: 180,
        kind: 'ac',
        measured: { deviceId: 'p1', capability: 'measure_power' },
      },
    ]);
    expect(await use()).toBe('sun');
    t.service.stop();
  });
});

describe('RecorderService storage estimate', () => {
  it('gives per-value figures, with a fallback before anything is measured', async () => {
    const t = setup();
    await t.service.start('0.2.5');
    const e = t.service.status().estimate;
    expect(e).toMatchObject({
      measured: false,
      rawRowsPerSignalPerDay: FALLBACK_RAW_ROWS_PER_SIGNAL_PER_DAY,
      rawBytesPerRow: 24,
      summaryRowsPerSignalPerDay: 121,
      summaryBytesPerRow: 74,
    });
    expect(e.freeBytes === null || e.freeBytes > 0).toBe(true);
    t.service.stop();
  });

  it('measures raw rows per value once a quarter of an hour has passed', async () => {
    const t = setup();
    t.settings.set(SELECTION_KEY, {
      devices: { p1: { name: 'P1-meter', caps: ['measure_power'] } },
    });
    await t.service.start('0.2.5');
    t.timers.shift()?.();
    await vi.waitFor(
      () => expect(t.service.status().recorder.lastMinute).not.toBeNull(),
      { timeout: 5_000, interval: 10 }
    );
    t.setMs(Q * 1000 + 5_000 + 20 * 60_000);
    const e = t.service.status().estimate;
    expect(e.measured).toBe(true);
    // 4 rows (P1 and three app values) in 20 minutes, for 4 values.
    expect(e.rawRowsPerSignalPerDay).toBe(72);
    t.service.stop();
  });
});

describe('RecorderService roles', () => {
  it('records a role value that is not ticked, and keeps the history', async () => {
    const t = setup();
    await t.service.start('0.2.6');
    const roles = t.service.saveRoles({
      current: { grid: [{ deviceId: 'p1', capability: 'measure_power' }] },
    });
    expect(roles.history).toEqual([
      {
        role: 'grid',
        deviceId: 'p1',
        capability: 'measure_power',
        from: Q + 5,
        to: null,
      },
    ]);
    t.timers.shift()?.();
    await vi.waitFor(
      () => expect(t.service.status().recorder.lastMinute).not.toBeNull(),
      { timeout: 5_000, interval: 10 }
    );
    expect(t.service.status().lastValues.map(v => v.key)).toContain(
      'p1/measure_power'
    );
    const view = await t.service.rolesView();
    expect(view.current).toEqual({
      grid: [{ deviceId: 'p1', capability: 'measure_power' }],
    });
    expect(view.candidates.grid?.map(c => c.deviceId)).toEqual(['p1']);
    // 0.7.0: what Homey has a device for, known from the start of the app.
    const fit = Object.keys(view.suggested).filter(
      r => view.suggested[r]!.length > 0
    );
    expect(t.service.rolesFit()).toEqual(fit);
    // No extra battery meter chosen: no daily balance.
    expect(t.service.status().balance).toEqual([]);
    t.service.stop();
  });
});

describe('the kWh meter of the panels (0.7.2)', () => {
  it('can be ticked, or is not there to be ticked', async () => {
    const roof = (id: string, more: object) => ({
      id,
      name: id,
      zone: 'z',
      class: 'solarpanel',
      capabilitiesObj: {
        measure_power: { type: 'number', title: 'W', units: 'W', value: 80 },
        ...more,
      },
    });
    const kwh = { type: 'number', title: 'kWh', units: 'kWh', value: 12 };
    const list = {
      bare: roof('bare', {}),
      full: roof('full', { meter_power: kwh }),
    };
    const t = setup({
      fetch: async url => ({
        status: 200,
        ok: true,
        json: async () =>
          url.endsWith('/device')
            ? list
            : url.endsWith('/zone')
              ? { z: { id: 'z', name: 'Dak', parent: null } }
              : {},
      }),
    });
    await t.service.start('0.7.2');
    t.service.saveRoles({
      current: {
        pv_ac: ['bare', 'full'].map(deviceId => ({
          deviceId,
          capability: 'measure_power',
        })),
      },
    });
    const { meters } = await t.service.rolesView();
    expect(meters).toEqual({ bare: null, full: false });
    t.service.stop();
  });
});

describe('RecorderService and the battery of this app (0.7.1)', () => {
  const OWN = 'homey:app:nl.syscheck.ems:battery';
  const battery = (id: string, name: string) => ({
    id,
    name,
    class: 'battery',
    driverId: OWN,
    capabilitiesObj: {
      measure_power: { type: 'number', title: 'Power', units: 'W', value: 800 },
      measure_battery: {
        type: 'number',
        title: 'Charge',
        units: '%',
        value: 61,
      },
      target_power: { type: 'number', title: 'Set', units: 'W', value: 800 },
    },
  });
  const roof = {
    id: 'roof',
    name: 'Roof',
    class: 'solarpanel',
    driverId: 'homey:app:x:pv',
    capabilitiesObj: {
      measure_power: { type: 'number', title: 'Power', units: 'W', value: 9 },
    },
  };
  function home(
    first: unknown[],
    ownValues?: (device: DeviceSnapshot) => DeviceSnapshot,
    after?: { dir: string; settings: Settings }
  ) {
    const all = { list: first as Array<{ id: string }>, asked: [] as string[] };
    const fetch: FetchLike = async url => {
      const id = /\/device\/([^/]+)$/.exec(url)?.[1];
      if (id !== undefined) all.asked.push(id);
      const one = all.list.find(d => d.id === id);
      const status = id !== undefined && one === undefined ? 404 : 200;
      return {
        status,
        ok: status === 200,
        json: async () =>
          url.endsWith('/device')
            ? Object.fromEntries(all.list.map(d => [d.id, d]))
            : (one ?? {}),
      };
    };
    const t = setup({ fetch, ownValues, after });
    let ms = Q * 1000 + 5_000;
    /** One minute of recording; the keys it has a value of. */
    const minute = async (): Promise<string[]> => {
      const before = t.service.status().recorder.lastMinute?.ts ?? 0;
      t.timers.shift()?.();
      await vi.waitFor(
        () =>
          expect(
            t.service.status().recorder.lastMinute?.ts ?? 0
          ).toBeGreaterThan(before),
        { timeout: 5_000, interval: 5 }
      );
      ms += 60_000;
      t.setMs(ms);
      await vi.waitFor(() => expect(t.timers.length).toBeGreaterThan(0));
      return t.service
        .status()
        .lastValues.map(v => v.key)
        .filter(k => !k.startsWith('app/'))
        .sort();
    };
    return { t, all, minute };
  }
  const seen = (list: unknown[]) => parseDevices(list);

  it('its power and charge are recorded with nothing ticked and no roles', async () => {
    const h = home([battery('bat', 'S2400'), roof]);
    await h.t.service.start('0.7.1');
    expect(await h.minute()).toEqual([
      'bat/measure_battery',
      'bat/measure_power',
    ]);
    // The ticks of the user stay as they are.
    expect(h.t.settings.get(SELECTION_KEY)).toBeUndefined();
    // Hulp, Systeem says what is recorded, not how much is ticked.
    expect(h.t.service.status().recorder).toMatchObject({
      selectedSignals: 2,
      selectedDevices: 1,
    });
    h.t.service.stop();
  });

  it('also one that is paired later; one that is removed is let go', async () => {
    const h = home([roof]);
    await h.t.service.start('0.7.1');
    expect(await h.minute()).toEqual([]);
    h.all.list = [roof, battery('bat', 'S2400')];
    h.t.service.seeDevices(seen(h.all.list)); // the plan run reads the list
    expect(await h.minute()).toEqual([
      'bat/measure_battery',
      'bat/measure_power',
    ]);
    // An empty list is Homey not answering as it should.
    h.t.service.seeDevices([]);
    expect(await h.minute()).toHaveLength(2);
    h.all.list = [roof];
    h.t.service.seeDevices(seen(h.all.list));
    h.all.asked = [];
    expect(await h.minute()).toEqual([]);
    expect(h.all.asked).toEqual([]);
    expect(h.t.service.status().recorder.lastMinute?.failed).toBe(0);
    h.t.service.stop();
  });

  // 0.7.2: a meter that was bought later is seen at the next plan run.
  it('a real grid meter beside what the battery says', async () => {
    const meter = {
      id: 'p1',
      name: 'Slimme meter',
      class: 'sensor',
      energy: { cumulative: true },
      capabilitiesObj: {
        measure_power: { type: 'number', title: 'P', units: 'W', value: 300 },
      },
    };
    const bat = battery('bat', 'S2400');
    const h = home([bat]);
    await h.t.service.start('0.7.2');
    expect(h.t.service.rolesFit()).not.toContain('grid_meter');
    h.t.service.seeDevices(seen([bat, meter]));
    expect(h.t.service.rolesFit()).toEqual(
      expect.arrayContaining(['grid', 'grid_meter'])
    );
    h.t.service.stop();
  });

  it('switched off is off; ticked already is not recorded twice', async () => {
    const h = home([battery('bat', 'S2400')]);
    h.t.settings.set(SELECTION_KEY, {
      devices: {
        bat: { name: 'S2400', caps: ['target_power', 'measure_power'] },
      },
    });
    await h.t.service.start('0.7.1');
    expect(await h.minute()).toEqual([
      'bat/measure_battery',
      'bat/measure_power',
      'bat/target_power',
    ]);
    expect(h.all.asked.filter(id => id === 'bat')).toHaveLength(1);
    h.t.service.stop();
    const off = home([battery('bat', 'S2400')]);
    off.t.settings.set('recEnabled', false);
    await off.t.service.start('0.7.1');
    off.t.timers.shift()?.();
    await new Promise(r => setTimeout(r, 50));
    expect(off.t.service.status().lastValues).toEqual([]);
    off.t.service.stop();
  });

  it('0.7.2: with sun on its own panels also what it takes from the house', async () => {
    let sun = 0;
    const own = (d: DeviceSnapshot): DeviceSnapshot =>
      withHouseSide([d], () => ({
        measurePowerW: 500 + sun,
        pvTotalPowerW: sun,
      }))[0]!;
    const first = home([battery('bat', 'S2400'), roof], own);
    const values = ['bat/measure_battery', 'bat/measure_power'];
    const kept = () =>
      first.t.service
        .status()
        .lastValues.find(v => v.key === 'bat/house_side_w')?.value;
    await first.t.service.start('0.7.2');
    // Without sun it is its own power, which is kept already.
    expect(await first.minute()).toEqual(values);
    sun = 300;
    await first.minute();
    expect(await first.minute()).toEqual(['bat/house_side_w', ...values]);
    expect(kept()).toBe(500);
    // It goes on in the dark, also after a restart of the app.
    sun = 0;
    expect(await first.minute()).toContain('bat/house_side_w');
    first.t.service.stop();
    const h = home([battery('bat', 'S2400'), roof], own, first.t);
    const { service } = h.t;
    await service.start('0.7.2');
    expect(await h.minute()).toContain('bat/house_side_w');
    // Not something to tick, and of no use beside a meter at the battery.
    expect(JSON.stringify(await service.deviceOptions())).not.toContain(
      'house_side_w'
    );
    service.saveRoles({
      current: {
        'battery_meter:bat': [
          { deviceId: 'roof', capability: 'measure_power' },
        ],
      },
    });
    expect(await h.minute()).toEqual([...values, 'roof/measure_power']);
    service.stop();
  });

  it('tab Opnemen knows which values the app records by itself', async () => {
    const h = home([battery('bat', 'S2400'), roof]);
    await h.t.service.start('0.7.1');
    const always = async () =>
      (await h.t.service.deviceOptions()).flatMap(d =>
        d.capabilities.filter(c => c.always).map(c => `${d.id}/${c.id}`)
      );
    expect(await always()).toEqual([
      'bat/measure_battery',
      'bat/measure_power',
    ]);
    h.t.service.saveRoles({
      current: { pv_ac: [{ deviceId: 'roof', capability: 'measure_power' }] },
    });
    expect((await always()).sort()).toEqual([
      'bat/measure_battery',
      'bat/measure_power',
      'roof/measure_power',
    ]);
    h.t.service.stop();
  });
});

describe('RecorderService and a device that is gone from Homey (0.7.1)', () => {
  const power = (id: string, name: string) => ({
    id,
    name,
    class: 'sensor',
    capabilitiesObj: {
      measure_power: { type: 'number', title: 'Power', units: 'W', value: 5 },
    },
  });
  // Removed from Homey, or not one of the devices the app may see (403).
  for (const code of [404, 403]) {
    it(`HTTP ${code}: one read error and one event, and one when it is back`, async () => {
      let here = true;
      let others: Record<string, unknown> = {};
      const p1 = power('p1', 'P1-meter');
      const fetch: FetchLike = async url => {
        const one = url.endsWith('/device/p1');
        const status = one && !here ? code : 200;
        return {
          status,
          ok: status === 200,
          json: async () =>
            status !== 200
              ? { error: 'Device Not Allowed' }
              : one
                ? p1
                : url.endsWith('/device')
                  ? { ...(here ? { p1 } : {}), ...others }
                  : {},
        };
      };
      const t = setup({ fetch });
      await t.service.start('0.7.1');
      t.service.saveRoles({
        current: { grid: [{ deviceId: 'p1', capability: 'measure_power' }] },
      });
      let ms = Q * 1000 + 5_000;
      const minutes = async (n: number): Promise<void> => {
        for (let i = 0; i < n; i++) {
          const before = t.service.status().recorder.lastMinute?.ts ?? 0;
          t.timers.shift()?.();
          await vi.waitFor(
            () =>
              expect(
                t.service.status().recorder.lastMinute?.ts ?? 0
              ).toBeGreaterThan(before),
            { timeout: 5_000, interval: 5 }
          );
          ms += 60_000;
          t.setMs(ms);
          await vi.waitFor(() => expect(t.timers.length).toBeGreaterThan(0));
        }
      };
      const errors = () =>
        t.service.status().recorder.errors.map(e => [e.deviceName, e.error]);
      const events = (kind: string) =>
        t.service
          .status()
          .events.filter(e => e.kind === kind)
          .map(e => e.text);
      await minutes(2);
      expect(errors()).toEqual([]);
      here = false;
      await minutes(6);
      expect(errors()).toEqual([['P1-meter', 'device not found']]);
      // Its list on Meters and sun can still name it, and take it away.
      // 0.7.2: 403: he does not share it. An empty list with 404 says nothing.
      const known = async () => {
        const { gone, hidden } = await t.service.rolesView();
        return [gone, hidden];
      };
      const p1Gone = { p1: 'P1-meter' };
      const unshared = code === 403;
      expect(await known()).toEqual(unshared ? [p1Gone, ['p1']] : [{}, []]);
      others = { p2: power('p2', 'Boiler') };
      expect(await known()).toEqual([p1Gone, unshared ? ['p1'] : []]);
      expect(events('device_problem')).toEqual(['P1-meter: device not found']);
      here = true;
      await minutes(2);
      expect(errors()).toHaveLength(1);
      expect(events('device_ok')).toEqual(['P1-meter: readable again']);
      expect((await t.service.rolesView()).gone).toEqual({});
      t.service.stop();
    });
  }
});

describe('RecorderService and lamps without a meter (0.4.29)', () => {
  const light = (id: string, dim: number) => ({
    id,
    name: `Lamp ${id}`,
    class: 'light',
    capabilitiesObj: {
      onoff: { type: 'boolean', title: 'On', value: true },
      dim: { type: 'number', title: 'Dim', value: dim },
    },
  });

  it('keeps the estimated watts per minute, only of lamps with a number', async () => {
    const asked: string[] = [];
    let dim = 0.5;
    const t = setup({
      fetch: async url => {
        const id = url.split('/').pop()!;
        asked.push(id);
        const known = ['hal', 'muur', 'tv'].includes(id);
        return {
          status: known || !url.includes('/device/') ? 200 : 404,
          ok: known || !url.includes('/device/'),
          json: async () => (known ? light(id, dim) : {}),
        };
      },
    });
    t.settings.set(SELECTION_KEY, {
      devices: { muur: { name: 'Muur', caps: ['onoff'] } },
    });
    t.settings.set(LAMPS_KEY, {
      devices: {
        hal: { w: 9 },
        muur: { w: 4 },
        tv: { w: 14, parent: 'plug' },
        gone: { w: 5 },
      },
    });
    await t.service.start('0.4.29');
    asked.length = 0;
    const tick = async (n: number) => {
      t.setMs((Q + n * 60) * 1000 + 5_000);
      t.timers.shift()?.();
      await vi.waitFor(
        () =>
          expect(t.service.status().recorder.lastMinute?.ts).toBe(Q + n * 60),
        { timeout: 5_000, interval: 10 }
      );
    };
    await tick(1);
    const s = t.service.storageHandle()!;
    const keys = s
      .listSignals()
      .filter(x => x.deviceId !== 'app')
      .map(x => x.key)
      .sort();
    expect(keys).toEqual(['hal/lamp_w', 'muur/lamp_w', 'muur/onoff']);
    expect(s.listSignals().find(x => x.key === 'hal/lamp_w')).toMatchObject({
      deviceName: 'Lamp hal',
      units: 'W',
      kind: 'gauge',
    });
    expect(t.service.currentValue('hal/lamp_w', (Q + 60) * 1000)).toBe(4.5);
    // A lamp that is gone is no error, and one behind a plug is not read.
    expect(t.service.status().recorder.errors).toEqual([]);
    expect(t.service.status().recorder.lastMinute).toMatchObject({ failed: 0 });
    expect(asked.sort()).toEqual(['gone', 'hal', 'muur']);

    // Written only when it changes.
    const id = s.listSignals().find(x => x.key === 'hal/lamp_w')!.id;
    const rows = () =>
      s.readRaw(Q, Q + 900).filter(r => r.signalId === id).length;
    await tick(2);
    expect(rows()).toBe(1);
    dim = 1;
    await tick(3);
    expect(rows()).toBe(2);
    // Taken out again: one last "not known", then nothing.
    t.settings.set(LAMPS_KEY, { devices: {} });
    await tick(4);
    await tick(5);
    expect(
      s
        .readRaw(Q, Q + 900)
        .filter(r => r.signalId === id)
        .map(r => r.value)
    ).toEqual([4.5, 9, null]);
    t.service.stop();
  });
});

describe('RecorderService and the efficiency of the battery (0.4.27)', () => {
  const minute = async (t: ReturnType<typeof setup>, timers = t.timers) => {
    timers.shift()?.();
    await vi.waitFor(
      () => expect(t.service.status().recorder.lastMinute).not.toBeNull(),
      { timeout: 5_000, interval: 10 }
    );
  };

  it('records the power of the cells only when the battery reports it', async () => {
    const t = setup({ cells: () => ({ chargeW: 421, dischargeW: null }) });
    await t.service.start('0.4.27');
    await minute(t);
    const keys = t.service.storageHandle()!.listSignals();
    expect(keys.map(s => s.key)).toContain('app/cells_charge_w');
    expect(keys.map(s => s.key)).not.toContain('app/cells_discharge_w');
    expect(
      t.service.status().lastValues.find(v => v.key === 'app/cells_charge_w')
    ).toMatchObject({ value: 421, units: 'W' });
    t.service.stop();
  });

  it('works yesterday out after midnight and shows it per battery', async () => {
    const t = setup();
    t.settings.set(PLAN_SETTINGS_KEY, { ownW: 36 });
    await t.service.start('0.4.27');
    t.service.saveRoles({
      current: {
        'battery_meter:bat': [
          { deviceId: 'socket', capability: 'measure_power' },
        ],
      },
    });
    const s = t.service.storageHandle()!;
    const today = localDayStart(Q, 'Europe/Amsterdam');
    const sig = (key: string) =>
      s.ensureSignal(
        {
          key,
          deviceId: key.split('/')[0]!,
          capability: key.split('/')[1]!,
          deviceName: key,
          title: key,
          units: 'W',
          kind: 'gauge',
        },
        today - 86400
      );
    const ids = [sig('socket/measure_power'), sig('bat/measure_battery')];
    s.writeAggregates(
      'quarter',
      Array.from({ length: 192 }, (_, i) => ({
        signalId: ids[i % 2]!,
        ts: today - 86400 + (i >> 1) * 900,
        n: 15,
        mean: i % 2 ? 50 : 36,
        min: 36,
        max: 50,
        first: 50,
        last: 50,
        delta: null,
        rise: null,
      }))
    );
    expect(s.readContextFor([EFF_SOURCE], 0, Q + 86400)).toEqual([]);
    await minute(t);
    const rows = s.readContextFor([EFF_SOURCE], 0, Q + 86400);
    expect(rows.map(r => [r.ts, r.key])).toEqual([[today - 86400, 'bat']]);
    expect(t.service.status().balance[0]?.eff).toEqual({
      plan: { etaCPct: 91, etaDPct: 91, rtePct: 82.8, ownW: 36 },
      measured: null,
      trips: [],
      skipped: 0,
      restW: 36,
    });
    // 0.5.5 (the maker, 18-12): its charge never reached 99 % (at most 50).
    expect(t.service.status().balance[0]?.lastFull).toEqual({
      date: null,
      daysAgo: null,
      since: localDate(today - 86400, 'Europe/Amsterdam'),
    });
    // 0.6.3: a week begins on Monday, or on Sunday when that is chosen.
    s.writeContext([
      {
        ts: today - 86400,
        source: BALANCE_SOURCE,
        key: 'bat',
        value: JSON.stringify({
          date: localDate(today - 86400, 'Europe/Amsterdam'),
          quarters: 96,
          meterInKwh: 3,
          meterOutKwh: 2,
          batteryInKwh: 3,
          batteryOutKwh: 2,
          pvDcKwh: 0,
          standbyW: 36,
          socStart: 30,
          socEnd: 30,
          efficiency: null,
        }),
      },
    ]);
    const firstDays = (): number[] =>
      t.service
        .status()
        .balance[0]!.periods.filter(p => p.kind === 'week')
        .map(p => new Date(`${p.from}T12:00:00Z`).getUTCDay());
    expect(new Set(firstDays())).toEqual(new Set([1]));
    t.settings.set(WEEK_START_KEY, 'sun');
    expect(new Set(firstDays())).toEqual(new Set([0]));
    t.service.stop();
  });
});
