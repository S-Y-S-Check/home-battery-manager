import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import type { LiveCommand } from './steer';
import { ShadowService } from './shadow';

/**
 * 0.5.0: trading with the grid through the whole plan run: the
 * weekly schedule, the group setting and the discharge power reach the plan
 * (`trade.ts`), the execution on paper, and in Live the battery's own
 * command path. A fake battery, never a real one.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const OWN = 'homey:app:nl.syscheck.ems:';
const PBTH = 'homey:app:com.gruijter.powerhour:';
const ID = {
  bat: '11111111-1111-4111-8111-111111111111',
  p1: '33333333-3333-4333-8333-333333333333',
  sock: '44444444-4444-4444-8444-444444444444',
  price: '66666666-6666-4666-8666-666666666666',
};
// Monday 21-12-2026 17:40 local: the evening is dear.
const NOW = Date.parse('2026-12-21T16:40:30Z');
const T0 = NOW - (NOW % 900_000);
const SUN = Date.parse('2026-12-19T23:00:00Z') / 1000; // Sun 20-12 00:00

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
          type: 'number',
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

const devices = (soc = 60): DeviceSnapshot[] => [
  dev(ID.bat, 'Thuisaccu', `${OWN}battery`, {
    measure_battery: { value: soc },
    battery_last_update: {
      value: 'x',
      lastUpdated: new Date(NOW - 12_000).toISOString(),
    },
    battery_min_soc: { value: 10 },
    measure_power: { value: 0 },
  }),
  dev(ID.p1, 'P1-meter', 'homey:app:x:p1', {
    measure_power: { value: 300 },
  }),
  dev(ID.sock, 'Stekker accu', 'homey:app:x:socket', {
    measure_power: { value: 37 },
  }),
  dev(ID.price, 'Stroomprijs', `${PBTH}dap15`, {
    meter_price_h0: { value: 1.2 },
  }),
];

const ROLES = {
  current: {
    grid: [{ deviceId: ID.p1, capability: 'measure_power' }],
    [`battery_meter:${ID.bat}`]: [
      { deviceId: ID.sock, capability: 'measure_power' },
    ],
    price: [{ deviceId: ID.price, capability: 'meter_price_h0' }],
  },
  history: [],
};

const signal = (key: string): SignalDef => {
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
};
const agg = (signalId: number, ts: number, mean: number): Aggregate => ({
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
});

/** Dear until 19:45 (1.20), then 0.35, cheap at night (0.20). */
const prices = Array.from({ length: 120 }, (_, i) => ({
  time: new Date(T0 + i * 900_000).toISOString(),
  importPrice: i < 9 ? 1.2 : i >= 30 && i < 50 ? 0.2 : 0.35,
  isForecast: false,
}));

function world(
  set: Record<string, unknown>,
  slots = prices,
  /** Review: the device reads of the minute check, at this charge. */
  minute?: { soc: number; now: number }
) {
  const s = new SqliteStorage(sqlite, null);
  const p1 = s.ensureSignal(signal(`${ID.p1}/measure_power`), SUN);
  const sock = s.ensureSignal(signal(`${ID.sock}/measure_power`), SUN);
  const rows: Aggregate[] = [];
  for (let k = 0; k < 96; k++) {
    rows.push(agg(p1, SUN + k * 900, 300), agg(sock, SUN + k * 900, 37));
  }
  s.writeAggregates('quarter', rows);
  const settings = new Map<string, unknown>([
    ['roles', ROLES],
    ['emsNoOther', true],
    ...Object.entries(set),
  ]);
  const writes: LiveCommand[] = [];
  const bat = { mode: 'device', tp: 0 };
  const svc = new ShadowService({
    settings: () => ({ get: (k: string) => settings.get(k) }),
    storage: () => s,
    devices: async () => devices(minute?.soc),
    ...(minute
      ? {
          device: async (id: string) =>
            devices(minute.soc).find(d => d.id === id) ?? null,
        }
      : {}),
    dapPrices: async () => ({
      prices: [
        {
          deviceName: 'Stroomprijs',
          driverType: 'dap15',
          priceInterval: 15,
          slots,
        },
      ],
    }),
    battery: () => ({
      id: ID.bat,
      mode: () => bat.mode,
      targetPower: () => bat.tp,
      maxDischargeW: () => 1100,
      apply: async (cmd: LiveCommand) => {
        writes.push(cmd);
        if (cmd.kind === 'power') {
          bat.mode = 'homey';
          bat.tp = cmd.watts;
        } else {
          bat.mode = cmd.mode;
          bat.tp = 0;
        }
        return { ok: true, ms: 5 };
      },
    }),
    timeZone: () => AMS,
    now: () => minute?.now ?? NOW,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: () => undefined,
  });
  return { svc, writes };
}

const TRADE = { emsSchedule: { base: 'trade', blocks: [] } };
const SHARED = { emsGroup: { shared: true, amps: 16, plugs: [] } };
const OWN_GROUP = { emsGroup: { shared: false, amps: 16, plugs: [] } };
const FAST = { planSettings: { dischargeW: 1100 } };

describe('trading with the grid in the plan run', () => {
  it('Schaduw: the plan sells now, on paper only, at most 800 W on a shared group', async () => {
    const { svc, writes } = world({ ...TRADE, ...SHARED, ...FAST });
    const plan = await svc.runOnce();
    expect(svc.status().lastError).toBeNull();
    expect(plan!.rows[0]).toMatchObject({ a: 'D800', x: -800, tr: 1 });
    expect(svc.status().last?.sch).toBe('nu: handelen met het net · 30 u vast');
    expect(svc.status().paper?.record).toMatchObject({
      a: 'D800',
      m: 'H',
      sp: -800,
      how: 'verkopen (handelen)',
    });
    expect(writes).toEqual([]);
  });

  it('the setting "Vermogen bij handelen", whatever the group', async () => {
    const sold = async (group: object, tradeW?: number) => {
      const { svc } = world({
        ...TRADE,
        ...group,
        planSettings: { dischargeW: 1100, ...(tradeW ? { tradeW } : {}) },
      });
      const plan = await svc.runOnce();
      const rows = plan!.rows.filter(r => r.tr === 1);
      expect(rows.length).toBeGreaterThan(0);
      return [...new Set(rows.map(r => r.a))];
    };
    // Before this setting a group of its own sold at the discharge power (1 100 W);
    // now at the setting, default 800 W.
    expect(await sold(OWN_GROUP)).toEqual(['D800']);
    expect(await sold(OWN_GROUP, 1100)).toEqual(['D1100']);
    // On a shared group 1 100 W is a warning on the page, not a block.
    expect(await sold(SHARED, 1100)).toEqual(['D1100']);
    expect(await sold(SHARED, 500)).toEqual(['D500']);
    // Above the discharge power: at most that.
    expect(await sold(SHARED, 1500)).toEqual(['D1100']);
  });

  it('Live writes the set power', async () => {
    const { svc, writes } = world({
      ...TRADE,
      ...SHARED,
      planSettings: { dischargeW: 1100, tradeW: 1100 },
      emsMode: 'live',
    });
    await svc.runOnce();
    expect(writes).toEqual([{ kind: 'power', watts: -1100 }]);
  });

  it('not chosen: no sale, the plan as before', async () => {
    for (const sched of [undefined, { base: 'ems', blocks: [] }]) {
      const { svc } = world({ emsSchedule: sched, ...SHARED, ...FAST });
      const plan = await svc.runOnce();
      expect(plan!.rows.some(r => r.a.startsWith('D'))).toBe(false);
      expect(plan!.rows.some(r => r.tr !== undefined)).toBe(false);
    }
  });

  it('a higher margin in the settings sells less', async () => {
    // Review: a moderately dear evening (0.60), where the margin decides;
    // at 1.20 every margin sells (the difference was a last sale down to the
    // reserve, which the plan no longer makes: it stops where the execution
    // stops a sale).
    const moderate = prices.map((p, i) => ({
      ...p,
      importPrice: i < 9 ? 0.6 : p.importPrice,
    }));
    const at = async (tradeMinEur?: number) => {
      const { svc } = world(
        {
          ...TRADE,
          ...SHARED,
          planSettings: { dischargeW: 1100, tradeMinEur },
        },
        moderate
      );
      const plan = await svc.runOnce();
      return plan!.rows.filter(r => r.tr === 1).length;
    };
    const def = await at();
    expect(def).toBeGreaterThan(0);
    expect(await at(0.5)).toBeLessThan(def);
  });

  it('Live: the battery sells through its own command path', async () => {
    const { svc, writes } = world({
      ...TRADE,
      ...SHARED,
      ...FAST,
      emsMode: 'live',
    });
    await svc.runOnce();
    expect(writes).toEqual([{ kind: 'power', watts: -800 }]);
  });

  it('review: Live stops a sale within the minute at its stop', async () => {
    const minute = { soc: 60, now: NOW };
    const { svc, writes } = world(
      { ...TRADE, ...SHARED, ...FAST, emsMode: 'live' },
      prices,
      minute
    );
    await svc.runOnce();
    expect(writes).toEqual([{ kind: 'power', watts: -800 }]);
    const check = () =>
      (svc as unknown as { minuteCheck(): Promise<void> }).minuteCheck();
    // A minute later the battery reads 33 %: above the stop (32.48 %).
    minute.now = NOW + 60_000;
    minute.soc = 33;
    await check();
    expect(writes).toHaveLength(1);
    // 32 %: hold at once, through the battery's own command path.
    minute.now = NOW + 120_000;
    minute.soc = 32;
    await check();
    expect(writes).toEqual([
      { kind: 'power', watts: -800 },
      { kind: 'power', watts: 0 },
    ]);
  });
});
