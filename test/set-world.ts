/**
 * 0.5.6: a small world for the plan service with one or two
 * batteries: a database with a day of history, Homey's devices, the roles
 * and the app's battery devices (stand-ins that keep their writes, or the
 * real device code against protocol simulators). Used by
 * lib/ems/battery-set-shadow.test.ts and test/integration/two-batteries.
 */
import { SqliteStorage, type SqliteModule } from '../lib/db/sqlite-storage';
import { localDayStart } from '../lib/db/time';
import type { Aggregate, SignalDef } from '../lib/db/types';
import type { DeviceSnapshot } from '../lib/webapi/devices';
import { BATTERIES_KEY, type BatteryHandle } from '../lib/ems/battery-set-read';
import { EXEC_SOURCE } from '../lib/ems/exec-paper';
import { PLAN_SETTINGS_KEY } from '../lib/ems/plan-settings';
import { ShadowService, SHADOW_SOURCE } from '../lib/ems/shadow';
import type { LiveCommand } from '../lib/ems/steer';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

export const AMS = 'Europe/Amsterdam';
const OWN = 'homey:app:nl.syscheck.ems:';
const PBTH = 'homey:app:com.gruijter.powerhour:';
export const ID = {
  bat: '11111111-1111-4111-8111-111111111111',
  bat2: '77777777-7777-4777-8777-777777777777',
  pvdc: '22222222-2222-4222-8222-222222222222',
  p1: '33333333-3333-4333-8333-333333333333',
  sock: '44444444-4444-4444-8444-444444444444',
  sock2: '88888888-8888-4888-8888-888888888888',
  pv: '55555555-5555-4555-8555-555555555555',
  price: '66666666-6666-4666-8666-666666666666',
};

function dev(
  id: string,
  name: string,
  driverId: string,
  caps: Record<string, { value: unknown; lastUpdated?: string }>,
  extra: Partial<DeviceSnapshot> = {}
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
    ...extra,
  };
}

interface Bat {
  soc: number;
  mode: string;
  tp: number;
  sockW: number;
  writes: LiveCommand[];
}

interface World {
  now: number;
  p1W: number;
  /** 0.7.2: the solar panels on the roof (W), and how old that number is. */
  pvW: number;
  pvAgeMs: number;
  /** The P1 meter is not available in Homey. */
  p1Off?: boolean;
  a: Bat;
  /** The second battery, when it is paired. */
  b: Bat | null;
  /** Homey's list with the second battery first. */
  bFirst: boolean;
  /**
   * Homey gives no pairing id and no address, and both batteries have the
   * same name: nothing to tell them apart.
   */
  blind: boolean;
  /** Pairing id and address of each battery device. */
  keys: { a: [string, string]; b: [string, string] };
  /** What the driver gives of its devices (a start: not all yet). */
  driver: ((all: BatteryHandle[]) => BatteryHandle[]) | null;
  /** The first battery was removed from Homey: no device anywhere. */
  aGone: boolean;
}

/** The socket follows the tile: on Homey control what was asked. */
const sockW = (b: Bat): number => (b.mode === 'homey' ? b.tp : b.sockW);

function devices(w: World): DeviceSnapshot[] {
  const iso = new Date(w.now - 12_000).toISOString();
  const battery = (
    id: string,
    name: string,
    b: Bat,
    data: string,
    key: string
  ): DeviceSnapshot =>
    dev(
      id,
      name,
      `${OWN}battery`,
      {
        measure_battery: { value: b.soc },
        battery_last_update: { value: 'x', lastUpdated: iso },
        battery_min_soc: { value: 10 },
        measure_power: { value: 0 },
        target_power_mode: { value: b.mode },
        target_power: { value: b.tp },
      },
      w.blind ? {} : { dataId: data, ownKey: key }
    );
  const one = battery(ID.bat, 'Thuisaccu', w.a, ...w.keys.a);
  const two =
    w.b === null
      ? []
      : [
          battery(
            ID.bat2,
            w.blind ? 'Thuisaccu' : 'Tweede accu',
            w.b,
            ...w.keys.b
          ),
        ];
  return [
    ...(w.bFirst ? [...two, one] : [one, ...two]).filter(
      d => !w.aGone || d.id !== ID.bat
    ),
    dev(ID.pvdc, 'Thuisaccu PV', `${OWN}pv`, { measure_power: { value: 0 } }),
    dev(
      ID.p1,
      'P1 meter',
      'homey:app:other:energy',
      { measure_power: { value: w.p1W } },
      { available: w.p1Off !== true }
    ),
    dev(ID.sock, 'Accu stekker', 'homey:app:other:socket', {
      measure_power: { value: sockW(w.a) },
    }),
    ...(w.b === null
      ? []
      : [
          dev(ID.sock2, 'Stekker tweede accu', 'homey:app:other:socket', {
            measure_power: { value: sockW(w.b) },
          }),
        ]),
    dev(ID.pv, 'Zonnepanelen', 'homey:app:x:pv', {
      measure_power: {
        value: w.pvW,
        lastUpdated: new Date(w.now - w.pvAgeMs).toISOString(),
      },
    }),
    dev(ID.price, 'Stroomprijs', `${PBTH}dap15`, {
      meter_price_h0: { value: 0.5 },
    }),
    dev('ems', 'EMS', 'homey:app:virtual:x', { onoff: { value: false } }),
  ];
}

const roles = (second: boolean) => ({
  current: {
    grid: [{ deviceId: ID.p1, capability: 'measure_power' }],
    [`battery_meter:${ID.bat}`]: [
      { deviceId: ID.sock, capability: 'measure_power' },
    ],
    ...(second
      ? {
          [`battery_meter:${ID.bat2}`]: [
            { deviceId: ID.sock2, capability: 'measure_power' },
          ],
        }
      : {}),
    pv_ac: [{ deviceId: ID.pv, capability: 'measure_power' }],
    pv_dc: [{ deviceId: ID.pvdc, capability: 'measure_power' }],
    price: [{ deviceId: ID.price, capability: 'meter_price_h0' }],
    ems_switch: [{ deviceId: 'ems', capability: 'onoff' }],
  },
  history: [],
});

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
export const NOW = Date.parse('2026-12-04T23:25:30Z');
export const MIN = 60_000;

const dap = (at: number) => ({
  prices: [
    {
      deviceName: 'Stroomprijs',
      driverType: 'dap15',
      priceInterval: 15,
      slots: Array.from({ length: 120 }, (_, i) => ({
        time: new Date(at - (at % 900_000) + i * 900_000).toISOString(),
        importPrice: i < 20 ? 0.2 : 0.45,
        isForecast: false,
      })),
    },
  ],
});

export interface Options {
  mode?: 'shadow' | 'live' | 'off';
  /** 0.7.0: another moment to begin at than NOW. */
  at?: number;
  /** Pair a second battery. */
  second?: boolean;
  bFirst?: boolean;
  blind?: boolean;
  /** The app setting `emsBatteries`; absent = never saved. */
  saved?: unknown;
  /** The app gives the list of its battery devices (0.5.6). */
  list?: boolean;
  /** The app's list with the second battery first. */
  listReversed?: boolean;
  /** The socket of the second battery was never recorded. */
  noHistory2?: boolean;
  /** What the second battery's socket recorded (W). */
  history2W?: number;
  /** What the first battery's socket recorded (W); 37 when absent. */
  history1W?: number;
  /**
   * 0.7.2: the app settings `emsGroup` and `emsMains`; when absent a group of
   * its own and the usual connection, so that Live has no open question
   * (`live-needs.ts`). Null: never answered.
   */
  group?: unknown;
  mains?: unknown;
  /** The app setting `emsPlanSettings` (the numbers of tab Instellingen). */
  plan?: unknown;
  /**
   * The real device code against protocol simulators instead of the
   * stand-ins (test/battery-device.ts, `batteryHandleOf`); `second` then
   * needs `b`.
   */
  real?: { a: () => BatteryHandle; b?: () => BatteryHandle };
  /** 0.6.0: Homey's language; absent = none given (Dutch, as before). */
  language?: string;
  /** 0.6.7: the timers the service sets, to run them by hand. */
  timers?: Array<{ fn: () => void; ms: number }>;
}

export function world(o: Options = {}) {
  const start = o.at ?? NOW;
  // The day before is the day of history.
  const FRI = localDayStart(localDayStart(start / 1000, AMS) - 1, AMS);
  const s = new SqliteStorage(sqlite, null);
  const ids = {
    p1: s.ensureSignal(signal(`${ID.p1}/measure_power`), FRI),
    pv: s.ensureSignal(signal(`${ID.pv}/measure_power`), FRI),
    sock: s.ensureSignal(signal(`${ID.sock}/measure_power`), FRI),
  };
  const rows: Aggregate[] = [];
  for (let slot = 0; slot < 96; slot++) {
    const ts = FRI + slot * 900;
    rows.push(
      agg(ids.p1, ts, 300),
      agg(ids.pv, ts, 0),
      agg(ids.sock, ts, o.history1W ?? 37)
    );
  }
  if (o.second && !o.noHistory2) {
    const sock2 = s.ensureSignal(signal(`${ID.sock2}/measure_power`), FRI);
    for (let slot = 0; slot < 96; slot++) {
      rows.push(agg(sock2, FRI + slot * 900, o.history2W ?? 37));
    }
  }
  s.writeAggregates('quarter', rows);
  const bat = (soc: number): Bat => ({
    soc,
    mode: 'self',
    tp: 0,
    sockW: 37,
    writes: [],
  });
  const w: World = {
    now: start,
    p1W: 260,
    pvW: 0,
    pvAgeMs: 2000,
    a: bat(36),
    b: o.second ? bat(76) : null,
    bFirst: o.bFirst === true,
    blind: o.blind === true,
    keys: {
      a: o.real ? [o.real.a().id, o.real.a().key] : ['data-a', '10.0.0.1:8080'],
      b: o.real?.b
        ? [o.real.b().id, o.real.b().key]
        : ['data-b', '10.0.0.2:8080'],
    },
    driver: null,
    aGone: false,
  };
  const settings = new Map<string, unknown>([
    ['roles', roles(o.second === true)],
    ['emsMode', o.mode ?? 'shadow'],
    ['emsNoOther', true],
    ...(o.saved !== undefined ? [[BATTERIES_KEY, o.saved] as const] : []),
    ['emsGroup', o.group === undefined ? { shared: false } : o.group],
    ['emsMains', o.mains === undefined ? '1x35' : o.mains],
    ...(o.plan !== undefined ? [[PLAN_SETTINGS_KEY, o.plan] as const] : []),
  ]);
  const said: Array<[string, string]> = [];
  const handle = (
    b: Bat,
    id: string,
    key: () => string,
    name: string
  ): BatteryHandle => ({
    id,
    // The address as the device settings have it now.
    get key() {
      return key();
    },
    name,
    available: true,
    mode: () => b.mode,
    targetPower: () => b.tp,
    apply: async (cmd: LiveCommand) => {
      b.writes.push(cmd);
      b.mode = cmd.kind === 'power' ? 'homey' : cmd.mode;
      b.tp = cmd.kind === 'power' ? cmd.watts : 0;
      return { ok: true, ms: 5 };
    },
  });
  const fake = handle(w.a, 'data-a', () => w.keys.a[1], 'Thuisaccu');
  const fake2 =
    w.b === null
      ? null
      : handle(w.b, 'data-b', () => w.keys.b[1], 'Tweede accu');
  const all = (): BatteryHandle[] => {
    const ha = o.real ? o.real.a() : fake;
    const hb = w.b === null ? null : o.real?.b ? o.real.b() : fake2;
    const list = (hb === null ? [ha] : [ha, hb]).filter(
      h => !w.aGone || h !== ha
    );
    const ordered = o.listReversed ? list.reverse() : list;
    return w.driver ? w.driver(ordered) : ordered;
  };
  /** Homey's devices show the tiles of the real devices. */
  const sync = (): void => {
    if (!o.real) return;
    const tile = (b: Bat, h: BatteryHandle): void => {
      b.mode = h.mode() ?? b.mode;
      b.tp = h.targetPower() ?? b.tp;
    };
    tile(w.a, o.real.a());
    if (w.b !== null && o.real.b) tile(w.b, o.real.b());
  };
  const homey = (): DeviceSnapshot[] => {
    sync();
    return devices(w);
  };
  const make = (): ShadowService =>
    new ShadowService({
      settings: () => ({
        get: (k: string) => settings.get(k),
        set: (k: string, v: unknown) => void settings.set(k, v),
      }),
      storage: () => s,
      devices: async () => homey(),
      device: async id => homey().find(d => d.id === id) ?? null,
      dapPrices: async () => dap(start),
      // As app.ts: the first battery device of the driver.
      battery: () => all()[0] ?? null,
      ...(o.list === false ? {} : { batteries: all }),
      message: async (kind, text) => void said.push([kind, text]),
      ...(o.language === undefined ? {} : { language: () => o.language! }),
      timeZone: () => AMS,
      now: () => w.now,
      setTimeout: (fn, ms) => o.timers?.push({ fn, ms }) ?? null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
  const run = async (minutes = 5): Promise<void> => {
    await x.service.runOnce();
    w.now += minutes * MIN;
  };
  const stored = () =>
    s
      .readContextFor([SHADOW_SOURCE, EXEC_SOURCE], 0, 4e9, 'run')
      .map(r => [r.ts, r.source, r.key, r.value]);
  const x = {
    w,
    s,
    service: make(),
    said,
    settings,
    run,
    stored,
    /** The app starts again: a new service on the same database. */
    restart: (): void => {
      x.service = make();
    },
  };
  return x;
}

export const USE_A = {
  order: [ID.bat],
  byId: { [ID.bat]: { use: true, stack: 1 } },
};
export const USE_BOTH = {
  order: [ID.bat, ID.bat2],
  byId: {
    [ID.bat]: { use: true, stack: 1 },
    [ID.bat2]: { use: true, stack: 1 },
  },
};
export const USE_B = {
  order: [ID.bat, ID.bat2],
  byId: {
    [ID.bat]: { use: false, stack: 1 },
    [ID.bat2]: { use: true, stack: 1 },
  },
};
export const MASTER = {
  order: [ID.bat],
  byId: { [ID.bat]: { use: true, stack: 3 } },
};
