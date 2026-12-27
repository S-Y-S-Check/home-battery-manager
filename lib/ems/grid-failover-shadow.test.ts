import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import { readRoles } from '../roles/roles';
import { PaperExec } from './exec-paper';
import { GRID_FAILOVER_META } from './grid-failover';
import { DEFAULT_NOTIFY, MESSAGE_KINDS, readNotify } from './messages';
import {
  houseNow,
  pickSources,
  ShadowService,
  SHADOW_SOURCE,
  type ShadowSources,
} from './shadow';

/**
 * 0.5.0: the grid meter failover inside the plan run. With one
 * meter, or a healthy first one, everything is as in 0.4.29; a dead first
 * meter is replaced by the backup in every reader, with one message.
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
  p2: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};

function dev(
  id: string,
  name: string,
  driverId: string,
  caps: Record<string, { value: unknown; lastUpdated?: string }>,
  available = true
): DeviceSnapshot {
  return {
    id,
    name,
    zoneId: null,
    className: null,
    driverId,
    available,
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

interface Over {
  p1?: number | null;
  p1Available?: boolean;
  p2?: number;
}

function devices(nowMs: number, over: Over = {}): DeviceSnapshot[] {
  const iso = (agoMin: number): string =>
    new Date(nowMs - agoMin * 60000).toISOString();
  return [
    dev(ID.bat, 'Thuisaccu', `${OWN}battery`, {
      measure_battery: { value: 36 },
      battery_last_update: { value: 'x', lastUpdated: iso(0.2) },
      battery_min_soc: { value: 10 },
      measure_power: { value: 0 },
    }),
    dev(ID.pvdc, 'Thuisaccu PV', `${OWN}pv`, { measure_power: { value: 0 } }),
    dev(
      ID.p1,
      'P1 meter',
      'homey:app:other:energy',
      {
        measure_power: { value: over.p1 === undefined ? 260 : over.p1 },
        'meter_power.consumed': { value: 1000 },
        'meter_power.returned': { value: 200 },
      },
      over.p1Available !== false
    ),
    dev(ID.p2, 'P1-meter', `${OWN}p1meter`, {
      measure_power: { value: over.p2 ?? 270 },
      'meter_power.consumed': { value: 1000.1 },
      'meter_power.returned': { value: 200 },
    }),
    dev(ID.sock, 'Accu stekker', 'homey:app:other:socket', {
      measure_power: { value: 37 },
    }),
    dev(ID.pv, 'Zonnepanelen', 'homey:app:x:pv', {
      measure_power: { value: 0 },
    }),
    dev(ID.price, 'Stroomprijs', `${PBTH}dap15`, {
      meter_price_h0: { value: 0.5 },
    }),
  ];
}

const grid = (...ids: string[]) =>
  ids.map(deviceId => ({ deviceId, capability: 'measure_power' }));

function rolesWith(gridRefs: Array<{ deviceId: string; capability: string }>) {
  return {
    current: {
      grid: gridRefs,
      [`battery_meter:${ID.bat}`]: [
        { deviceId: ID.sock, capability: 'measure_power' },
      ],
      pv_ac: [{ deviceId: ID.pv, capability: 'measure_power' }],
      pv_dc: [{ deviceId: ID.pvdc, capability: 'measure_power' }],
      price: [{ deviceId: ID.price, capability: 'meter_price_h0' }],
    },
    history: [],
  };
}
const ONE = rolesWith(grid(ID.p1));
const TWO = rolesWith(grid(ID.p1, ID.p2));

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

const quarters120 = Array.from({ length: 120 }, (_, i) => ({
  time: new Date(T0 + i * 900_000).toISOString(),
  importPrice: i < 20 ? 0.2 : 0.45,
  isForecast: false,
}));
const dap = () => ({
  prices: [
    {
      deviceName: 'Stroomprijs',
      driverType: 'dap15',
      priceInterval: 15,
      slots: quarters120,
    },
  ],
});

function world(
  roles: unknown,
  at: { now: number; over: Over },
  extra: Array<[string, unknown]> = []
) {
  const s = new SqliteStorage(sqlite, null);
  const ids = {
    p1: s.ensureSignal(signal(`${ID.p1}/measure_power`), FRI),
    p2: s.ensureSignal(signal(`${ID.p2}/measure_power`), FRI),
    pv: s.ensureSignal(signal(`${ID.pv}/measure_power`), FRI),
    sock: s.ensureSignal(signal(`${ID.sock}/measure_power`), FRI),
  };
  const rows: Aggregate[] = [];
  for (let slot = 0; slot < 96; slot++) {
    const ts = FRI + slot * 900;
    rows.push(
      agg(ids.p1, ts, 300),
      agg(ids.p2, ts, 310),
      agg(ids.pv, ts, 0),
      agg(ids.sock, ts, 37)
    );
  }
  s.writeAggregates('quarter', rows);
  const settings = new Map<string, unknown>([['roles', roles], ...extra]);
  const said: Array<[string, string]> = [];
  const service = new ShadowService({
    settings: () => ({ get: (k: string) => settings.get(k) }),
    storage: () => s,
    devices: async () => devices(at.now, at.over),
    dapPrices: async () => dap(),
    message: async (kind, text) => void said.push([kind, text]),
    timeZone: () => AMS,
    now: () => at.now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: () => undefined,
  });
  const runs = () =>
    s
      .readContext(0, at.now / 1000 + 60)
      .filter(r => r.source === SHADOW_SOURCE && r.key === 'run')
      .map(r => JSON.parse(r.value!) as unknown);
  return { s, service, said, runs };
}

describe('pickSources with the failover choice', () => {
  const r = readRoles(TWO);
  const d = devices(NOW);
  const keys = new Set([
    `${ID.p1}/meter_power.consumed`,
    `${ID.p1}/meter_power.returned`,
    `${ID.p2}/meter_power.consumed`,
    `${ID.p2}/meter_power.returned`,
  ]);

  it('a healthy first meter: the very same sources as without it', () => {
    const before = pickSources(r, d, keys);
    const g = r!.current.grid!;
    const after = pickSources(r, d, keys, {
      slot: 0,
      live: g[0]!,
      history: g[0]!,
    });
    expect(JSON.stringify(after)).toBe(JSON.stringify(before));
    // And a second meter changes nothing against one.
    expect(JSON.stringify(pickSources(readRoles(ONE), d, keys))).toBe(
      JSON.stringify(before)
    );
  });

  it('on the backup: every live reader and, with its past, the history', () => {
    const g = readRoles(TWO)!.current.grid!;
    const s = pickSources(r, d, keys, {
      slot: 1,
      live: g[1]!,
      history: g[1]!,
    }) as ShadowSources;
    expect(s.houseKeys.grid).toEqual(g[1]);
    expect(s.learnKeys).toMatchObject({
      gridPower: `${ID.p2}/measure_power`,
      consumed: `${ID.p2}/meter_power.consumed`,
      returned: `${ID.p2}/meter_power.returned`,
    });
    // House now = 270 (meter 2) + 0 − 37.
    expect(houseNow(s, d)).toBe(233);
    const live = pickSources(r, d, keys, {
      slot: 1,
      live: g[1]!,
      history: g[0]!,
    }) as ShadowSources;
    expect(live.houseKeys.grid).toEqual(g[1]);
    expect(live.learnKeys.gridPower).toBe(`${ID.p1}/measure_power`);
    expect(live.learnKeys.consumed).toBe(`${ID.p1}/meter_power.consumed`);
  });
});

describe('the plan run (0.5.0)', () => {
  it('a second meter and a healthy first one: the same plan as with one', async () => {
    const at = { now: NOW, over: {} };
    const one = world(ONE, at);
    const two = world(TWO, at);
    const p1 = await one.service.runOnce();
    const p2 = await two.service.runOnce();
    expect(two.service.status().lastError).toBeNull();
    expect(JSON.stringify(p2)).toBe(JSON.stringify(p1));
    expect(JSON.stringify(two.runs())).toBe(JSON.stringify(one.runs()));
    expect(two.service.status().meters).toEqual(one.service.status().meters);
    expect(two.service.status().paper).toEqual(one.service.status().paper);
    expect(two.said).toEqual([]);
    expect(two.s.getMeta(GRID_FAILOVER_META)).toBeNull();
  });

  it('a dead first meter: the backup in the run, one message, kept', async () => {
    const at: { now: number; over: Over } = {
      now: NOW,
      over: { p1: null, p1Available: false },
    };
    const w = world(TWO, at);
    await w.service.runOnce();
    expect(w.said).toEqual([]);
    // Still meter 1, read as 0.4.29 reads an empty value (Number(null) = 0).
    expect(w.service.status().meters?.p1W).toBe(0);
    // The first ten minutes after the start it only watches.
    at.now = NOW + 5 * 60_000;
    await w.service.runOnce();
    expect(w.said).toEqual([]);
    at.now = NOW + 10 * 60_000;
    await w.service.runOnce();
    expect(w.service.status().lastError).toBeNull();
    expect(w.said).toEqual([
      [
        'meter',
        'De P1 meter (meter 1) is sinds 00:25 niet bereikbaar. De app gebruikt nu meter 2 (P1-meter).',
      ],
    ]);
    // Every live reader reads meter 2 now.
    expect(w.service.status().meters?.p1W).toBe(270);
    expect(JSON.parse(w.s.getMeta(GRID_FAILOVER_META)!)).toMatchObject({
      active: `${ID.p2}/measure_power`,
      reason: 'unavailable',
    });
    expect(w.service.gridView()).toMatchObject({
      active: 1,
      reason: 'unavailable',
      fromSlot: 0,
    });
    // A next run: no second message.
    at.now = NOW + 15 * 60_000;
    await w.service.runOnce();
    expect(w.said).toHaveLength(1);
  });

  it('Off with a shared group: the group guard gets the backup too', async () => {
    const at: { now: number; over: Over } = {
      now: NOW,
      over: { p1: null, p1Available: false },
    };
    const w = world(TWO, at, [
      ['emsMode', 'off'],
      ['emsGroup', { shared: true, amps: 16, plugs: [], intervene: false }],
    ]);
    await w.service.runOnce();
    expect(w.service.status().notes[0]).toMatch(/de app staat op Uit/);
    for (const min of [5, 10]) {
      at.now = NOW + min * 60_000;
      await w.service.runOnce();
    }
    expect(w.said.map(x => x[0])).toEqual(['meter']);
    const refs = (
      w.service as unknown as {
        minuteRefs: { p1: { deviceId: string } | null };
      }
    ).minuteRefs;
    expect(refs.p1?.deviceId).toBe(ID.p2);
  });
});

describe('a grid reading that stays the same', () => {
  /**
   * Review: a grid reading exactly the same as at the last run is
   * no observation for safety net 3 (`skipSameP1`) while trading, or while
   * a backup meter is in use. Before, it was on whenever the grid role
   * had two meters, also with a healthy first one: then the execution was
   * not the same as with one meter. Now: only while the backup is in use.
   */
  const original = PaperExec.prototype.run;
  const skips = async (roles: unknown, over: Over) => {
    const seen: Array<boolean | undefined> = [];
    const spy = vi
      .spyOn(PaperExec.prototype, 'run')
      .mockImplementation(function (this: PaperExec, input) {
        seen.push(input.skipSameP1);
        return original.call(this, input);
      });
    const at: { now: number; over: Over } = { now: NOW, over };
    const w = world(roles, at);
    for (const min of [0, 5, 10, 15, 20]) {
      at.now = NOW + min * 60_000;
      await w.service.runOnce();
    }
    spy.mockRestore();
    return { seen, w };
  };

  it('two meters with a healthy first one: the same as one meter, run after run', async () => {
    const one = await skips(ONE, {});
    const two = await skips(TWO, {});
    expect(one.seen).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    expect(two.seen).toEqual(one.seen);
    expect(JSON.stringify(two.w.runs())).toBe(JSON.stringify(one.w.runs()));
    expect(two.w.service.status().paper).toEqual(one.w.service.status().paper);
    expect(two.w.said).toEqual([]);
  });

  it('a dead first meter: on once the backup is in use', async () => {
    const dead = await skips(TWO, { p1: null, p1Available: false });
    // The first ten minutes it only watches (meter 1), then meter 2.
    expect(dead.seen).toEqual([undefined, undefined, true, true, true]);
    expect(dead.w.said.map(x => x[0])).toEqual(['meter']);
  });
});

describe('the message kind (old settings)', () => {
  it('old saved settings without "meter" get its default', () => {
    expect(MESSAGE_KINDS).toContain('meter');
    const old = readNotify({
      kinds: { group: { timeline: false, flow: false } },
      planHours: [8],
      reportHour: 7,
    });
    expect(old.kinds.meter).toEqual(DEFAULT_NOTIFY.kinds.meter);
    expect(DEFAULT_NOTIFY.kinds.meter).toEqual({ timeline: true, flow: false });
    expect(old.kinds.group).toEqual({ timeline: false, flow: false });
  });

  it('the flow card “A message from the app” can choose every kind', () => {
    const card = JSON.parse(
      readFileSync(
        path.join(
          __dirname,
          '../../.homeycompose/flow/triggers/ems_message.json'
        ),
        'utf8'
      )
    ) as { args: Array<{ values: Array<{ id: string }> }> };
    const ids = card.args[0]!.values.map(v => v.id);
    expect(ids).toEqual(['any', ...MESSAGE_KINDS]);
  });
});
