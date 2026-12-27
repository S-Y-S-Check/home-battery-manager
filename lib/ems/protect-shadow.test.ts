import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import { formatLocalTimestamp } from '../homey/local-time';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  applyControlRead,
  emptyControlWatch,
  type ControlWatchRecord,
} from '../diag/control-history';
import { controlSettingsFrom } from '../diag/control-settings';
import { DIAG_KEYS, deviceDiagKey } from '../diag/diag-store';
import { batteryAwayNow, ShadowService } from './shadow';
import type { LiveCommand } from './steer';

/**
 * 0.5.5 (the maker, 18-12) inside the plan run:
 *  - below 8 % the battery charges from the grid by itself: one message
 *    per such charge, the flag `steer.protect` for the page and widgets;
 *  - the battery carries out the last valid plan it received: while Live
 *    steers, a schedule Sunpura sent meanwhile gives one message and
 *    `steer.schedule.foreign`; in Shadow no message, only what it follows.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const OWN = 'homey:app:nl.syscheck.ems:';
const PBTH = 'homey:app:com.gruijter.powerhour:';
const ID = {
  bat: '11111111-1111-4111-8111-111111111111',
  pvdc: '22222222-2222-4222-8222-222222222222',
  p1: '33333333-3333-4333-8333-333333333333',
  sock: '44444444-4444-4444-8444-444444444444',
  pv: '55555555-5555-4555-8555-555555555555',
  price: '66666666-6666-4666-8666-666666666666',
};

function dev(
  id: string,
  name: string,
  driverId: string,
  caps: Record<string, { value: unknown; lastUpdated?: string }>
): DeviceSnapshot {
  return {
    id,
    name,
    zoneId: null,
    className: null,
    driverId,
    available: true,
    capabilities: Object.fromEntries(
      Object.entries(caps).map(([k, v]) => [
        k,
        {
          id: k,
          type: 'number' as const,
          title: k,
          units: null,
          value: v.value,
          getable: true,
          lastUpdated: v.lastUpdated ?? null,
        },
      ])
    ),
  };
}

interface World {
  /** The battery is away; or its last data are this old (ms). */
  away?: boolean;
  ageMs?: number;
  /** The same price all day: no charge pays. */
  flat?: boolean;
  now: number;
  soc: number;
  sockW: number;
  p1W: number;
  /** No devices: the plan run fails (no sources). */
  gone?: boolean;
}

function devices(w: World): DeviceSnapshot[] {
  if (w.gone === true) return [];
  const iso = new Date(w.now - (w.ageMs ?? 12_000)).toISOString();
  const all = [
    dev(ID.bat, 'Thuisaccu', `${OWN}battery`, {
      measure_battery: { value: w.soc },
      battery_last_update: { value: 'x', lastUpdated: iso },
      battery_min_soc: { value: 10 },
      measure_power: { value: 0 },
    }),
    dev(ID.pvdc, 'Thuisaccu PV', `${OWN}pv`, { measure_power: { value: 0 } }),
    dev(ID.p1, 'P1 meter', 'homey:app:other:energy', {
      measure_power: { value: w.p1W },
    }),
    dev(ID.sock, 'Accu stekker', 'homey:app:other:socket', {
      measure_power: { value: w.sockW },
    }),
    dev(ID.pv, 'Zonnepanelen', 'homey:app:x:pv', {
      measure_power: { value: 0 },
    }),
    dev(ID.price, 'Stroomprijs', `${PBTH}dap15`, {
      meter_price_h0: { value: 0.5 },
    }),
    dev('ems', 'EMS', 'homey:app:virtual:x', { onoff: { value: false } }),
  ];
  return all.map(d =>
    d.id === ID.bat && w.away === true ? { ...d, available: false } : d
  );
}

const ROLES = {
  current: {
    grid: [{ deviceId: ID.p1, capability: 'measure_power' }],
    [`battery_meter:${ID.bat}`]: [
      { deviceId: ID.sock, capability: 'measure_power' },
    ],
    pv_ac: [{ deviceId: ID.pv, capability: 'measure_power' }],
    pv_dc: [{ deviceId: ID.pvdc, capability: 'measure_power' }],
    price: [{ deviceId: ID.price, capability: 'meter_price_h0' }],
    ems_switch: [{ deviceId: 'ems', capability: 'onoff' }],
  },
  history: [],
};

function signal(key: string): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: 'W',
    kind: 'gauge',
  };
}

function agg(signalId: number, ts: number, mean: number): Aggregate {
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
  };
}

// Saturday 05-12-2026 00:25 local.
const NOW = Date.parse('2026-12-04T23:25:30Z');
const FRI = Date.parse('2026-12-03T23:00:00Z') / 1000;
const T0 = NOW - (NOW % 900_000);
const MIN = 60_000;

const quarters120 = Array.from({ length: 120 }, (_, i) => ({
  time: new Date(T0 + i * 900_000).toISOString(),
  importPrice: i < 20 ? 0.2 : 0.45,
  isForecast: false,
}));
const dap = (flat = false) => ({
  prices: [
    {
      deviceName: 'Stroomprijs',
      driverType: 'dap15',
      priceInterval: 15,
      slots: flat
        ? quarters120.map(q => ({ ...q, importPrice: 0.2 }))
        : quarters120,
    },
  ],
});

/** A day schedule as Sunpura AI sends it (modes 1, 3 and 0). */
function sunpura(day: number): Record<string, string> {
  const out: Record<string, string> = {
    EnergyManagement: '1',
    PeriodValidTimestamp: `2026-12-${String(day).padStart(2, '0')} 00:00:00`,
  };
  for (let i = 1; i <= 16; i++) {
    out[`PowerControlPeriod${i}`] =
      i === 1
        ? '1,0:0,6:59,0,2400,1,100,10'
        : i === 2
          ? '1,7:0,16:59,0,0,3,100,10'
          : i === 3
            ? '1,17:0,22:59,0,0,0,100,10'
            : '0,0:0,0:0,0,0,0,100,10';
  }
  return out;
}

function read(
  record: ControlWatchRecord,
  f: Record<string, string>,
  at: number
): ControlWatchRecord {
  const r = controlSettingsFrom(
    { response: 'EnergycontrolparametersList', fields: f, responseKeys: [] },
    new Date(at).toISOString()
  );
  return applyControlRead(record, r, 'k', { startMs: at, waitMs: 400 }).record;
}

function world(mode: 'shadow' | 'live', over: Partial<World> = {}) {
  const s = new SqliteStorage(sqlite, null);
  const ids = {
    p1: s.ensureSignal(signal(`${ID.p1}/measure_power`), FRI),
    pv: s.ensureSignal(signal(`${ID.pv}/measure_power`), FRI),
    sock: s.ensureSignal(signal(`${ID.sock}/measure_power`), FRI),
  };
  const rows: Aggregate[] = [];
  for (let slot = 0; slot < 96; slot++) {
    const ts = FRI + slot * 900;
    rows.push(agg(ids.p1, ts, 300), agg(ids.pv, ts, 0), agg(ids.sock, ts, 37));
  }
  s.writeAggregates('quarter', rows);
  const w: World = { now: NOW, soc: 36, sockW: 37, p1W: 260, ...over };
  const key = deviceDiagKey(ID.bat);
  let record = read(emptyControlWatch(), sunpura(4), NOW - 2 * 60 * MIN);
  const settings = new Map<string, unknown>([
    ['roles', ROLES],
    ['emsMode', mode],
    ['emsNoOther', true],
    [DIAG_KEYS.controlWatch, { [key]: record }],
  ]);
  const said: Array<[string, string]> = [];
  let batMode = 'device';
  let tp = 0;
  const service = new ShadowService({
    settings: () => ({
      get: (k: string) => settings.get(k),
      set: (k: string, v: unknown) => void settings.set(k, v),
    }),
    storage: () => s,
    devices: async () => devices(w),
    device: async (id: string) => devices(w).find(d => d.id === id) ?? null,
    dapPrices: async () => dap(w.flat),
    battery: () => ({
      id: ID.bat,
      mode: () => batMode,
      targetPower: () => tp,
      apply: async (cmd: LiveCommand) => {
        batMode = cmd.kind === 'power' ? 'homey' : cmd.mode;
        tp = cmd.kind === 'power' ? cmd.watts : 0;
        return { ok: true, ms: 5 };
      },
    }),
    message: async (kind, text) => void said.push([kind, text]),
    timeZone: () => AMS,
    now: () => w.now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: () => undefined,
  });
  /** The schedule watch reads a new schedule at `at`. */
  const newSchedule = (f: Record<string, string>, at: number): void => {
    record = read(record, f, at);
    settings.set(DIAG_KEYS.controlWatch, { [key]: record });
  };
  const run = async (minutes = 5): Promise<void> => {
    await service.runOnce();
    w.now += minutes * MIN;
  };
  return { w, s, service, said, settings, newSchedule, run };
}

const about = (said: Array<[string, string]>, re: RegExp) =>
  said.filter(([, text]) => re.test(text));

describe('ShadowService: the protection charge below 8 %', () => {
  it('Shadow: one message per charge, and the flag while it lasts', async () => {
    const { w, service, said, run } = world('shadow', {
      soc: 7,
      sockW: 1450,
      p1W: 1700,
    });
    await run();
    expect(service.status().steer?.protect).toEqual({ since: NOW, soc: 7 });
    w.soc = 9;
    await run();
    const msgs = about(said, /zijn eigen beveiliging/);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]![0]).toBe('steer');
    expect(msgs[0]![1]).toBe(
      '00:25 – De accu staat op 7 % en laadt zelf met 1.450 W uit het net. Dat is zijn eigen beveiliging: onder de 8 % laadt hij zichzelf bij, ook als de app om 0 W vraagt. Het is geen fout, en er stuurt geen andere app.'
    );
    expect(service.status().steer?.protect).not.toBeNull();
    // The charge ends: the flag goes.
    w.sockW = 36;
    await run();
    expect(service.status().steer?.protect).toBeNull();
  });

  it('ends at 21 %, also while the battery keeps charging (review)', async () => {
    const { w, service, run } = world('shadow', {
      soc: 7,
      sockW: 1450,
      p1W: 1700,
    });
    await run();
    w.soc = 20;
    await run();
    expect(service.status().steer?.protect).not.toBeNull();
    w.soc = 21;
    await run();
    expect(service.status().steer?.protect).toBeNull();
  });

  it('a plan run that fails keeps no flag of an older run (review)', async () => {
    const { w, service, run } = world('shadow', {
      soc: 7,
      sockW: 1450,
      p1W: 1700,
    });
    await run();
    expect(service.status().steer?.protect).not.toBeNull();
    w.gone = true;
    await run();
    expect(service.status().lastError).toMatch(/\S/);
    expect(service.status().steer?.protect).toBeNull();
  });

  it('no charge known (right after a start) is not 0 %: no message', async () => {
    const { w, service, said, run } = world('shadow', {
      soc: null as unknown as number,
      sockW: 2400,
      p1W: 2700,
    });
    await run();
    expect(service.status().steer?.protect).toBeNull();
    expect(about(said, /zijn eigen beveiliging/)).toHaveLength(0);
    w.soc = 5;
    await run();
    expect(about(said, /zijn eigen beveiliging/)).toHaveLength(1);
  });

  it('no flag and no message at 36 %', async () => {
    const { service, said, run } = world('shadow', { sockW: 1450 });
    await run();
    expect(service.status().steer?.protect).toBeNull();
    expect(about(said, /beveiliging/)).toEqual([]);
  });
});

describe('ShadowService: an empty battery that does not charge (0.6.8)', () => {
  const LOW = /laadt al een uur niet/;
  const EMPTY = /al leeg sinds .* \(ondergrens 10 %\)/;

  it('Shadow: one warning after an hour, of the kind Problemen', async () => {
    const { said, run } = world('shadow', { soc: 2, sockW: 37 });
    for (let k = 0; k < 12; k++) await run();
    expect(about(said, LOW)).toEqual([]);
    for (let k = 0; k < 6; k++) await run();
    expect(about(said, LOW)).toHaveLength(1);
    expect(about(said, LOW)[0]![0]).toBe('problem');
  });

  it('Live too, and it steers the same with and without', async () => {
    const a = world('live', { soc: 2, sockW: 37 });
    for (let k = 0; k < 14; k++) await a.run();
    expect(about(a.said, LOW)).toHaveLength(1);
  });

  it('not while the battery is away or its data are old', async () => {
    for (const over of [{ away: true }, { ageMs: 40 * MIN }]) {
      const { said, run } = world('shadow', { soc: 2, sockW: 37, ...over });
      for (let k = 0; k < 16; k++) await run();
      expect(about(said, LOW)).toEqual([]);
    }
  });

  it('at its lower limit for a day: said only when the plan holds no charge', async () => {
    const { s, w, said, settings, run } = world('shadow', {
      soc: 10,
      sockW: 25,
    });
    s.setMeta(
      'battery.watch',
      JSON.stringify({ at: NOW - 5 * MIN, empty: NOW - 25 * 60 * MIN })
    );
    // With a reserve the plan charges up to it: nothing to warn about.
    w.flat = true;
    await run();
    expect(about(said, EMPTY)).toEqual([]);
    settings.set('planSettings', { reservePct: 0 });
    await run();
    await run();
    expect(about(said, EMPTY)).toHaveLength(1);
    expect(about(said, EMPTY)[0]![1]).toContain(
      'sinds donderdag 03-12 om 23:25'
    );
  });
});

describe('ShadowService.nowReading: the battery away (0.6.8)', () => {
  it('says so, since when, and what its plug still measures', async () => {
    const { w, service, run } = world('shadow', { sockW: 2486 });
    await run(1);
    expect(await service.nowReading()).not.toHaveProperty('batteryAway');
    w.away = true;
    w.ageMs = 9 * MIN;
    w.now += MIN;
    expect((await service.nowReading())!.batteryAway).toEqual({
      old: false,
      sinceMs: w.now - 9 * MIN,
      chargesW: 2486,
      plugW: 2486,
    });
    w.sockW = 41;
    w.now += MIN;
    expect((await service.nowReading())!.batteryAway).toMatchObject({
      chargesW: null,
      plugW: 41,
    });
    // It supplies the house: the plug tells that as well.
    w.sockW = -412;
    w.now += MIN;
    expect((await service.nowReading())!.batteryAway).toMatchObject({
      chargesW: null,
      plugW: -412,
    });
    w.sockW = 41;
    w.away = false;
    w.now += MIN;
    expect((await service.nowReading())!.batteryAway).toMatchObject({
      old: true,
    });
  });

  it('since its last answer, also when Homey dates the same value anew', () => {
    // After a failed poll the device writes its values once more (mapSnapshot),
    // so the time of the value can be of a moment ago for as long as the
    // battery is away. What stands in it is the time of the last answer.
    const since = (value: unknown, agoMs: number | null, available = false) => {
      const bat = dev(ID.bat, 'x', 'x', {
        battery_last_update: {
          value,
          ...(agoMs === null
            ? {}
            : { lastUpdated: new Date(NOW - agoMs).toISOString() }),
        },
      });
      return batteryAwayNow(
        [ID.bat],
        [],
        new Map([[ID.bat, { ...bat, available }]]),
        NOW,
        AMS
      )!.sinceMs;
    };
    const hour = NOW - 60 * MIN;
    const said = formatLocalTimestamp(hour, AMS);
    expect(since(said, 20_000)).toBe(hour);
    expect(since(said, 60 * MIN)).toBe(hour);
    expect(since(said, null)).toBe(hour);
    // It answers, and calls its own data old: the same moment.
    expect(since(said, 60 * MIN, true)).toBe(hour);
    // No answer yet since the app started: nobody knows since when.
    expect(since(null, 20_000)).toBeNull();
    // An older device that writes no such time: that of the value.
    expect(since('x', 9 * MIN)).toBe(NOW - 9 * MIN);
  });

  it('a plug that is away too, or the battery as its own plug, says nothing', () => {
    const w: World = { now: NOW, soc: 2, sockW: 2486, p1W: 2700, away: true };
    const see = (
      change: (d: DeviceSnapshot) => DeviceSnapshot,
      plug = ID.sock,
      plugs = [{ deviceId: plug, capability: 'measure_power' }]
    ) => {
      const away = batteryAwayNow(
        [ID.bat],
        plugs,
        new Map(devices(w).map(d => [d.id, change(d)] as const)),
        NOW,
        AMS
      )!;
      // Here it charges with more than the app guards: both say the same.
      if (plugs.length > 0) expect(away.plugW).toBe(away.chargesW);
      else expect([away.plugW, away.chargesW]).toEqual([null, null]);
      return away.chargesW;
    };
    expect(see(d => d)).toBe(2486);
    expect(see(d => d, ID.sock, [])).toBeNull();
    expect(
      see(d => (d.id === ID.sock ? { ...d, available: false } : d))
    ).toBeNull();
    const old = new Date(NOW - 11 * MIN).toISOString();
    expect(
      see(d =>
        d.id === ID.sock
          ? dev(ID.sock, d.name, 'x', {
              measure_power: { value: 2486, lastUpdated: old },
            })
          : d
      )
    ).toBeNull();
    expect(
      see(
        d =>
          d.id === ID.bat
            ? {
                ...dev(ID.bat, 'x', 'x', { measure_power: { value: 2400 } }),
                available: false,
              }
            : d,
        ID.bat
      )
    ).toBeNull();
  });
});

describe('ShadowService: a schedule of Sunpura while Live steers', () => {
  it('Live: one message for a schedule read after Live began', async () => {
    const { w, service, said, newSchedule, run } = world('live');
    await run();
    expect(service.status().steer?.live.active).toBe(true);
    // The schedule from before Live is not told.
    // 0.6.0 (owner, 20-12): the message names "de app van de fabrikant".
    expect(about(said, /fabrikant stuurt een plan/)).toEqual([]);
    expect(service.status().steer?.schedule?.foreign).toBeNull();
    // A schedule already over is no plan to follow (the 4th, read before).
    expect(service.status().steer?.schedule?.over).toBe(true);
    // The read just after midnight finds Sunpura AI's day schedule.
    newSchedule(sunpura(6), w.now - MIN);
    await run();
    await run();
    const msgs = about(said, /fabrikant stuurt een plan/);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]![0]).toBe('problem');
    expect(msgs[0]![1]).toMatch(
      new RegExp(
        String.raw`^00:30 – Let op: ook de app van de fabrikant stuurt een plan naar de accu \(gelezen om 00:29, geldig tot zondag 06-12 om 00:00\)\. De accu volgt het plan dat het laatst binnenkwam\. .*Zet Sunpura AI uit in de app van de fabrikant`
      )
    );
    expect(service.status().steer?.schedule).toMatchObject({
      sunpura: true,
      n: 3,
      foreign: { until: '2026-12-06 00:00:00' },
    });
  });

  it('Shadow: no message, only which schedule the battery follows', async () => {
    const { w, service, said, newSchedule, run } = world('shadow');
    await run();
    newSchedule(sunpura(6), w.now - MIN);
    await run();
    expect(about(said, /fabrikant stuurt/)).toEqual([]);
    expect(service.status().steer?.schedule).toEqual({
      at: new Date(NOW + 4 * MIN).toISOString(),
      until: '2026-12-06 00:00:00',
      over: false,
      n: 3,
      sunpura: true,
      foreign: null,
    });
  });
});
