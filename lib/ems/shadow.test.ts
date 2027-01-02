import { describe, expect, it, vi } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, ContextRow, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  categoryOf,
  cellTemperature,
  compareQuarters,
  houseNow,
  loadEnergyPrices,
  measuredCeiling,
  nextDate,
  pickSources,
  pvZeroNow,
  runRecord,
  SENT_META,
  type ShadowDeps,
  ShadowService,
  SHADOW_SOURCE,
  type ShadowSources,
} from './shadow';
import { localTime, type PlanResult } from './planner';
import { plannerConfig, readPlanSettings } from './plan-settings';
import { STRAT_VERSION, strategyKey } from './strategies';
import type { ExportWorth } from './feed-in';
import { readRoles } from '../roles/roles';
import { META, Summarizer } from '../recorder/summarizer';
import { darkBetween } from '../solar/sun';
import { shadowReport } from './shadow-report';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const OWN = 'homey:app:nl.syscheck.ems:';
const PBTH = 'homey:app:com.gruijter.powerhour:';

// Ids shaped as Homey's; the names as in the owner's Homey.
const ID = {
  bat: '11111111-1111-4111-8111-111111111111',
  pvdc: '22222222-2222-4222-8222-222222222222',
  p1: '33333333-3333-4333-8333-333333333333',
  sock: '44444444-4444-4444-8444-444444444444',
  pv: '55555555-5555-4555-8555-555555555555',
  price: '66666666-6666-4666-8666-666666666666',
  roofFc: '77777777-7777-4777-8777-777777777777',
  dcFc: '88888888-8888-4888-8888-888888888888',
  temp: '99999999-9999-4999-8999-999999999999',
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

function devices(nowMs: number, over: Partial<Record<string, number>> = {}) {
  const iso = (agoMin: number): string =>
    new Date(nowMs - agoMin * 60000).toISOString();
  return [
    dev(ID.bat, 'S2400', `${OWN}battery`, {
      measure_battery: { value: over.soc ?? 36 },
      battery_last_update: { value: 'x', lastUpdated: iso(0.2) },
      battery_min_soc: { value: 10 },
      measure_power: { value: 0 },
    }),
    dev(ID.pvdc, 'S2400 PV', `${OWN}pv`, { measure_power: { value: 0 } }),
    dev(ID.p1, 'P1-meter', 'homey:app:com.homewizard:energy', {
      measure_power: { value: over.p1 ?? 260 },
    }),
    dev(ID.sock, 'S2400 socket', 'homey:app:com.homewizard:socket', {
      measure_power: { value: 37 },
    }),
    dev(ID.pv, 'PV Installatie', 'homey:app:x:pv', {
      measure_power: { value: 0 },
    }),
    dev(ID.price, 'Stroomprijs PBTH', `${PBTH}dap15`, {
      meter_price_h0: { value: 0.5 },
    }),
    dev(ID.roofFc, 'Dak (PV Installatie)', `${PBTH}solar`, {
      measure_power: { value: 0 },
    }),
    dev(ID.dcFc, 'Carport (S2400 PV)', `${PBTH}solar`, {
      measure_power: { value: 0 },
    }),
    dev(ID.temp, 'Temp S2400', 'homey:app:zigbee:th', {
      measure_temperature: {
        value: over.temp ?? 13,
        lastUpdated: iso(over.tempAge ?? 4),
      },
    }),
  ];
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
    solar_forecast: [
      { deviceId: ID.roofFc, capability: 'measure_power' },
      { deviceId: ID.dcFc, capability: 'measure_power' },
    ],
    temp_battery: [{ deviceId: ID.temp, capability: 'measure_temperature' }],
  },
  history: [],
};

describe('pickSources', () => {
  const now = Date.parse('2026-12-05T18:00:00Z');
  it("finds the price device and the house meters as on the owner's Homey", () => {
    const s = pickSources(
      readRoles(ROLES),
      devices(now),
      new Set()
    ) as ShadowSources;
    expect(typeof s).toBe('object');
    expect(s.priceId).toBe(ID.price);
    expect(s.learnKeys).toEqual({
      gridPower: `${ID.p1}/measure_power`,
      consumed: null,
      returned: null,
      pvAc: [`${ID.pv}/measure_power`],
      batteryAc: [`${ID.sock}/measure_power`],
    });
  });

  it('uses the P1 counters when they are recorded', () => {
    const keys = new Set([
      `${ID.p1}/meter_power.consumed`,
      `${ID.p1}/meter_power.returned`,
    ]);
    const s = pickSources(
      readRoles(ROLES),
      devices(now),
      keys
    ) as ShadowSources;
    expect(s.learnKeys.consumed).toBe(`${ID.p1}/meter_power.consumed`);
  });

  it('says why it cannot plan', () => {
    expect(pickSources(null, devices(now), new Set())).toMatch(/Meters en zon/);
    const noPbth = {
      ...ROLES,
      current: {
        ...ROLES.current,
        price: [{ deviceId: ID.p1, capability: 'measure_power' }],
      },
    };
    // 0.3.0: a price device that is not Power by the Hour's is no reason to
    // stop any more (prices come from Homey Energie); it is just not used.
    const s = pickSources(
      readRoles(noPbth),
      devices(now),
      new Set()
    ) as ShadowSources;
    expect(s.priceId).toBeNull();
    expect(pickSources(readRoles(ROLES), [], new Set())).toBe(
      'geen accu-apparaat'
    );
  });
});

describe('small helpers', () => {
  it('computes the house load now as P1 + PV − socket', () => {
    const now = Date.parse('2026-12-05T18:00:00Z');
    const s = pickSources(
      readRoles(ROLES),
      devices(now),
      new Set()
    ) as ShadowSources;
    expect(houseNow(s, devices(now, { p1: 500 }))).toBe(463);
  });

  it('uses the measured cold ceiling only below 10 °C and with a fresh reading', () => {
    const now = Date.parse('2026-12-05T18:00:00Z');
    const s = pickSources(
      readRoles(ROLES),
      devices(now),
      new Set()
    ) as ShadowSources;
    expect(cellTemperature(s, devices(now, { temp: 9.5 }), now)).toBe(9.2);
    expect(cellTemperature(s, devices(now, { tempAge: 200 }), now)).toBeNull();
    expect(measuredCeiling(9.2)?.(0.5)).toBe(1600);
    expect(measuredCeiling(10)).toBeUndefined();
    expect(measuredCeiling(null)).toBeUndefined();
  });
});

describe('comparison with what the battery really did (0.4.19)', () => {
  it('0.4.27: a quarter held back by the group counts as it really was', () => {
    const q = 1796500800;
    const run = (ts: number, w0: number): ContextRow => ({
      ts,
      source: SHADOW_SOURCE,
      key: 'run',
      value: JSON.stringify({ a0: 'G2400', w0 }),
    });
    const out = compareQuarters(
      [run(q + 90, 1100), run(q + 990, 0)],
      new Map([
        [q, { kind: 'CHARGE' as const, w: 1100 }],
        [q + 900, { kind: 'HOLD' as const }],
      ]),
      AMS
    );
    expect(out.map(o => [o.app, o.same])).toEqual([
      ['G1100', true],
      ['HOLD', true],
    ]);
  });

  it('takes the first run of each quarter against the measured action', () => {
    expect(categoryOf('G1800')).toBe('CHARGE');
    const q = 1796500800; // a quarter start
    const run = (ts: number, a0: string): ContextRow => ({
      ts,
      source: SHADOW_SOURCE,
      key: 'run',
      value: JSON.stringify({ a0 }),
    });
    const out = compareQuarters(
      [
        run(q + 90, 'G2400'),
        run(q + 390, 'SELF'),
        run(q + 990, 'SELF'),
        run(q + 1890, 'HOLD'),
      ],
      new Map([
        [q, { kind: 'CHARGE' as const, w: 2400 }],
        [q + 900, { kind: 'HOLD' as const }],
      ]),
      AMS
    );
    // The third quarter has no measurement: left out.
    expect(out.map(o => [o.app, o.done, o.same])).toEqual([
      ['G2400', 'laden 2400 W', true],
      ['SELF', 'bewaren', false],
    ]);
  });
});

// --- end to end on an in-memory database ------------------------------------

function signal(key: string, kind: 'gauge' | 'counter' = 'gauge'): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: 'W',
    kind,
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

describe('nextDate and loadEnergyPrices (0.3.0)', () => {
  it('counts on the calendar, across month, year and leap day', () => {
    expect(nextDate('2026-12-06')).toBe('2026-12-07');
    expect(nextDate('2026-11-30')).toBe('2026-12-01');
    expect(nextDate('2026-12-31')).toBe('2027-01-01');
    expect(nextDate('2028-02-28')).toBe('2028-02-29');
    // The day the clocks go back (25 hours) and forward (23 hours).
    expect(nextDate('2026-10-25')).toBe('2026-10-26');
    expect(nextDate('2027-03-28')).toBe('2027-03-29');
  });

  it('runs into tomorrow once Homey has its prices', async () => {
    const day0 = Date.parse('2026-12-05T23:00:00Z'); // 06-12 local
    const day = (from: number) => ({
      interval: 15,
      pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
        periodStart: new Date(from + i * 900_000).toISOString(),
        value: 0.2,
      })),
    });
    const now = day0 + 56 * 900_000 + 60_000; // 14:01 local
    const r = await loadEnergyPrices(
      {
        getDynamicElectricityUserCosts: async () => ({ mathExpression: null }),
        getDynamicElectricityPrices: async (date: string) =>
          day(date === '2026-12-06' ? day0 : day0 + 86_400_000),
      },
      now,
      'Europe/Amsterdam'
    );
    expect(r.prices).toHaveLength(40 + 96);
    expect(r.prices[0]).toBe(0.2);
    expect(r.route).toBe(
      'Homey Energie (15 min: 40 kwartieren vandaag + 96 kwartieren morgen; zonder formule)'
    );
  });

  it('gives what came, also within an hour that Homey left out', async () => {
    const day0 = Date.parse('2026-12-05T23:00:00Z'); // 06-12 local
    const day = (from: number, hours: number[]) => ({
      interval: 60,
      pricesPerInterval: hours.map(h => ({
        periodStart: new Date(from + h * 3_600_000).toISOString(),
        value: h / 100,
      })),
    });
    const all = Array.from({ length: 24 }, (_, h) => h);
    const read = (hour: number) =>
      loadEnergyPrices(
        {
          getDynamicElectricityUserCosts: async () => ({}),
          getDynamicElectricityPrices: async (date: string) =>
            date === '2026-12-06'
              ? day(
                  day0,
                  all.filter(h => h !== 20)
                )
              : day(day0 + 86_400_000, all),
        },
        day0 + hour * 3_600_000 + 16 * 60_000,
        'Europe/Amsterdam'
      );
    const before = await read(18);
    expect(before.prices).toEqual([
      ...Array(3).fill(0.18),
      ...Array(4).fill(0.19),
    ]);
    const now = await read(20);
    expect(now.prices).toEqual([]);
    expect(now.days.map(d => d.slots.length)).toEqual([23, 24]);
    expect((await read(21)).prices).toHaveLength(11 + 96);
  });

  it('fails when today cannot be read', async () => {
    await expect(
      loadEnergyPrices(
        {
          getDynamicElectricityUserCosts: async () => ({}),
          getDynamicElectricityPrices: async () => {
            throw new Error('HTTP 403 (Missing Scopes)');
          },
        },
        Date.parse('2026-12-06T10:00:00Z'),
        'Europe/Amsterdam'
      )
    ).rejects.toThrow('Missing Scopes');
  });
});

describe('ShadowService', () => {
  // Saturday 05-12-2026 00:25 local: a run that also stores the forecast.
  const NOW = Date.parse('2026-12-04T23:25:30Z');
  const FRI = Date.parse('2026-12-03T23:00:00Z') / 1000; // Fri 04-12 00:00 local
  const T0 = NOW - (NOW % 900_000);

  type DapSlot = { time: string; importPrice: number; isForecast?: boolean };
  /** Power by the Hour's /dap-prices: a gas and an electricity device. */
  function dap(slots: DapSlot[], interval = 15) {
    return {
      prices: [
        {
          deviceName: 'Gasprijs',
          driverType: 'dapg',
          priceInterval: 60,
          slots,
        },
        {
          deviceName: 'Stroomprijs PBTH',
          driverType: interval === 15 ? 'dap15' : 'dap',
          priceInterval: interval,
          slots,
        },
      ],
    };
  }
  const quarters120: DapSlot[] = Array.from({ length: 120 }, (_, i) => ({
    time: new Date(T0 + i * 900_000).toISOString(),
    importPrice: i < 20 ? 0.2 : 0.45,
    isForecast: false,
  }));

  // P20: `quarters` of Friday recorded (96: a full day).
  function world(quarters = 96) {
    const s = new SqliteStorage(sqlite, null);
    const ids = {
      p1: s.ensureSignal(signal(`${ID.p1}/measure_power`), FRI),
      pv: s.ensureSignal(signal(`${ID.pv}/measure_power`), FRI),
      sock: s.ensureSignal(signal(`${ID.sock}/measure_power`), FRI),
    };
    const rows: Aggregate[] = [];
    for (let slot = 0; slot < quarters; slot++) {
      const ts = FRI + slot * 900;
      rows.push(
        agg(ids.p1, ts, 300),
        agg(ids.pv, ts, 0),
        agg(ids.sock, ts, 37)
      );
    }
    s.writeAggregates('quarter', rows);
    const settings = new Map<string, unknown>([['roles', ROLES]]);
    let dapAsked = 0;
    const service = new ShadowService({
      settings: () => ({ get: (k: string) => settings.get(k) }),
      storage: () => s,
      devices: async () => devices(NOW),
      dapPrices: async () => {
        dapAsked++;
        return dap(quarters120);
      },
      timeZone: () => AMS,
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
    const base = (
      service as unknown as {
        deps: ConstructorParameters<typeof ShadowService>[0];
      }
    ).deps;
    return { s, service, base, dapAsked: () => dapAsked };
  }

  // P20 (first use): the run without a full day fails as before (same
  // text, no plan, nothing kept); only the status says when the first
  // plan comes.
  it('P20: without a full day the run fails as before, with the wait in the status', async () => {
    const { service } = world(40);
    expect(await service.runOnce()).toBeNull();
    const st = service.status();
    expect(st.lastError).toBe(
      'nog geen volledige dag in de database voor het verbruiksprofiel'
    );
    expect(st.errorCode).toBe('profile_wait');
    expect(st.last).toBeNull();
    expect(st.plan).toBeNull();
    // Saturday 00:25: no quarter of today yet, but today can still be
    // full; the learner looks again each hour after this run, the plan
    // comes in the run after that.
    expect(st.wait).toEqual({
      code: 'profile_wait',
      quartersToday: 0,
      need: 90,
      dayEndMs: Date.parse('2026-12-05T23:00:00Z'),
      firstPlanMs: NOW + 24 * 3_600_000 + 5 * 60_000,
    });
  });

  it('P20: the plan path is unchanged: a full day plans, without a wait', async () => {
    const a = world();
    const b = world();
    const plan = await a.service.runOnce();
    expect(plan).not.toBeNull();
    expect(plan).toEqual(await b.service.runOnce());
    const st = a.service.status();
    expect(st.lastError).toBeNull();
    expect(st.errorCode).toBeNull();
    expect(st.wait).toBeNull();
  });

  // 0.6.9: a day above 2 500 W of roof was no day, so no plan came.
  it('a roof of 5 kWp on a clear day makes a plan, with what was filled in', async () => {
    const { s, base } = world();
    const pv = s.listSignals().find(x => x.key.startsWith(ID.pv))!.id;
    s.writeAggregates(
      'quarter',
      Array.from({ length: 30 }, (_, k) => agg(pv, FRI + (34 + k) * 900, 4000))
    );
    const run = async (kwp: number): Promise<unknown> => {
      const plane = {
        name: 'Dak',
        kwp,
        tilt: 35,
        compass: 180,
        kind: 'ac',
        measured: { deviceId: ID.pv, capability: 'measure_power' },
      };
      const service = new ShadowService({
        ...base,
        settings: () => ({
          get: (k: string) =>
            k === 'solarPlanes' ? [plane] : base.settings().get(k),
        }),
      });
      return service.runOnce();
    };
    expect(await run(5)).not.toBeNull();
    expect(await run(1.5)).toBeNull(); // 4 000 W from 1.5 kWp is wrong
  });

  it('P20: other errors get their code or none', async () => {
    const { base } = world();
    const noApp = new ShadowService({
      ...base,
      dapPrices: async () => {
        throw new Error('App not found: com.gruijter.powerhour');
      },
    });
    expect(await noApp.runOnce()).toBeNull();
    expect(noApp.status().errorCode).toBe('no_prices');
    expect(noApp.status().wait).toBeNull();
    const noRoles = new ShadowService({
      ...base,
      settings: () => ({ get: () => null }),
    });
    expect(await noRoles.runOnce()).toBeNull();
    expect(noRoles.status().lastError).toBe(
      'geen bronnen opgeslagen (Instellen, Meters en zon)'
    );
    expect(noRoles.status().errorCode).toBe('no_sources');
  });

  it('0.6.9: without a grid meter it is no wait: another code, no date', async () => {
    const { base } = world(40);
    const settings = base.settings();
    const roles = structuredClone(settings.get('roles')) as {
      current: Record<string, unknown>;
    };
    delete roles.current.grid;
    const noGrid = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) => (k === 'roles' ? roles : settings.get(k)),
      }),
    });
    expect(await noGrid.runOnce()).toBeNull();
    expect(noGrid.status()).toMatchObject({
      lastError: 'geen netmeting gekozen (Instellen, Meters en zon)',
      errorCode: 'no_grid',
      wait: null,
    });
  });

  // 0.5.6: room between the heavy hourly steps; the plan is the same.
  it('takes a breath after the hourly steps only, with the same plan', async () => {
    const plain = world();
    const planPlain = await plain.service.runOnce();

    const { service, base } = world();
    let breaths = 0;
    base.breath = async () => {
      breaths += 1;
    };
    const plan = await service.runOnce();
    expect(service.status().lastError).toBeNull();
    // After the profile, after the big consumers and before the evaluation.
    expect(breaths).toBe(3);
    expect(plan).toEqual(planPlain);
    expect(service.status().routes).toEqual(plain.service.status().routes);
    // The next run within the hour learns nothing anew: no breath.
    await service.runOnce();
    expect(service.status().lastError).toBeNull();
    expect(breaths).toBe(3);
  });

  it('goes on when a breath fails', async () => {
    const { service, base } = world();
    const errors: string[] = [];
    base.error = (...args: unknown[]) => void errors.push(args.join(' '));
    base.breath = () => Promise.reject(new Error('no timer'));
    const plan = await service.runOnce();
    expect(service.status().lastError).toBeNull();
    expect(plan?.n).toBe(120);
    expect(errors.some(e => e.includes('Breath failed'))).toBe(true);
  });

  it('plans without steering, stores the run and the day forecast', async () => {
    const { s, service, dapAsked } = world();
    const plan = await service.runOnce();
    expect(service.status().lastError).toBeNull();
    expect(plan?.safe).toBe(false);
    expect(plan?.n).toBe(120);
    // Cheap first five hours, empty-ish battery: it charges.
    expect(plan?.rows.slice(0, 20).some(r => r.a.startsWith('G'))).toBe(true);
    expect(dapAsked()).toBe(1);
    expect(service.status().routes).toEqual({
      price:
        'Power by the Hour (Stroomprijs PBTH, 15 min: 120 kwartieren markt; voorspelde prijzen niet gebruikt)',
      solar: [],
    });
    const ctx = s
      .readContext(NOW / 1000 - 60, NOW / 1000 + 60)
      .filter(r => r.source === SHADOW_SOURCE);
    expect(ctx.map(r => r.key).sort()).toEqual(['forecast', 'run']);
    const run = JSON.parse(ctx.find(r => r.key === 'run')!.value!);
    expect(run.prof).toBe('w1 e0');
    expect(run.soc).toBe(36);
    expect(service.status().sources).toEqual({
      price: 'Stroomprijs PBTH',
      battery: 'S2400',
      batteryId: ID.bat,
    });
  });

  it('0.4.0: live only while the other switch is off; hands back on leaving', async () => {
    const { base } = world();
    const settings = new Map<string, unknown>([
      [
        'roles',
        {
          ...ROLES,
          current: {
            ...ROLES.current,
            ems_switch: [{ deviceId: 'ems', capability: 'onoff' }],
          },
        },
      ],
      ['emsMode', 'live'],
    ]);
    let switchOn = true;
    const writes: unknown[] = [];
    const said: string[] = [];
    let mode = 'device';
    const live = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) => settings.get(k),
        set: (k: string, v: unknown) => void settings.set(k, v),
      }),
      devices: async () => [
        ...devices(NOW),
        dev('ems', 'EMS', 'homey:app:virtual:x', {
          onoff: { value: switchOn },
        }),
      ],
      battery: () => ({
        id: ID.bat,
        mode: () => mode,
        targetPower: () => 0,
        apply: async cmd => {
          writes.push(cmd);
          mode = cmd.kind === 'power' ? 'homey' : cmd.mode;
          return { ok: true, ms: 5 };
        },
      }),
      notify: async t => void said.push(t),
    });
    // The scripts' switch is on: refused, back to shadow, nothing written.
    expect(live.otherSteers()).toBe(false); // not known yet
    await live.runOnce();
    expect(live.otherSteers()).toBe(true);
    expect(writes).toEqual([]);
    expect(settings.get('emsMode')).toBe('shadow');
    expect(said[0]).toMatch(/^Live kan nu niet aan: /);
    expect(live.status().steer?.live.interlock.ok).toBe(false);
    // Switch off, live again: the app writes the plan's first quarter.
    switchOn = false;
    settings.set('emsMode', 'live');
    await live.runOnce();
    expect(live.otherSteers()).toBe(false);
    expect(writes).toHaveLength(1);
    expect(live.status().steer?.live.active).toBe(true);
    expect(live.status().steer?.live.interlock.ok).toBe(true);
    // Back to shadow: the battery goes to self-consumption, once; since
    // 0.4.4 without AI unless "Sunpura AI" was chosen.
    settings.set('emsMode', 'shadow');
    await live.runOnce();
    expect(writes.at(-1)).toEqual({ kind: 'self', mode: 'self' });
    expect(live.status().steer?.live.active).toBe(false);
    live.stop();
  });

  it('0.4.17: the group guard in shadow — a message, or with the option a ceiling and back', async () => {
    const { base } = world();
    const settings = new Map<string, unknown>([
      [
        'roles',
        {
          ...ROLES,
          current: {
            ...ROLES.current,
            ems_switch: [{ deviceId: 'ems', capability: 'onoff' }],
          },
        },
      ],
      ['emsGroup', { shared: true, amps: 16, plugs: ['wm'], intervene: false }],
    ]);
    let now = NOW;
    const writes: unknown[] = [];
    const msgs: Array<[string, string]> = [];
    const fired: unknown[] = [];
    let mode = 'device';
    let tp = 0;
    const svc = new ShadowService({
      ...base,
      now: () => now,
      settings: () => ({
        get: (k: string) => settings.get(k),
        set: (k: string, v: unknown) => void settings.set(k, v),
      }),
      devices: async () => [
        ...devices(NOW),
        dev('ems', 'EMS', 'homey:app:virtual:x', { onoff: { value: false } }),
      ],
      battery: () => ({
        id: ID.bat,
        mode: () => mode,
        targetPower: () => tp,
        apply: async cmd => {
          writes.push(cmd);
          mode = cmd.kind === 'power' ? 'homey' : cmd.mode;
          tp = cmd.kind === 'power' ? cmd.watts : 0;
          return { ok: true, ms: 5 };
        },
      }),
      message: async (kind, text) => void msgs.push([kind, text]),
      groupOverload: o => void fired.push(o),
    });
    await svc.runOnce();
    const values: Record<string, number | null> = {
      [`${ID.sock}/measure_power`]: 2451,
      [`${ID.p1}/measure_power`]: 4780,
      'wm/measure_power': 2286,
    };
    const current = (k: string): number | null | undefined =>
      k in values ? values[k] : undefined;
    // Without the option: no write; a message after 2 minutes.
    for (let m = 0; m <= 2; m++) {
      now = NOW + m * 60_000;
      await svc.groupMinute(current);
    }
    expect(writes).toEqual([]);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]![0]).toBe('group');
    expect(msgs[0]![1]).toMatch(/trekt 20,6 A .*wacht even met wm\.$/);
    expect(fired).toHaveLength(1);
    expect(svc.groupStatus()).toMatchObject({
      mayAct: false,
      reading: { groupW: 4737, limitW: 3680 },
    });
    // With the option (nobody else steers): Homey control at the ceiling …
    settings.set('emsGroup', {
      shared: true,
      amps: 16,
      plugs: ['wm'],
      intervene: true,
    });
    now = NOW + 3 * 60_000;
    await svc.groupMinute(current);
    expect(writes).toEqual([{ kind: 'power', watts: 1150 }]);
    expect(msgs.at(-1)![1]).toMatch(
      /hooguit 1\.150 W.* daarna gaat de accu terug naar Sunpura AI\.$/
    );
    // … and back to Sunpura AI once the washing machine is done.
    values['wm/measure_power'] = 5;
    values[`${ID.sock}/measure_power`] = 1190;
    for (let m = 4; m <= 14; m++) {
      now = NOW + m * 60_000;
      await svc.groupMinute(current);
    }
    expect(writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
    expect(msgs.at(-1)![1]).toMatch(/weer op Sunpura AI\.$/);
    svc.stop();
  });

  it('0.6.10: a plug the plan does not know yet counts on the group once it has a value', async () => {
    const { base } = world();
    const settings = new Map<string, unknown>([
      ['roles', ROLES],
      [
        'emsGroup',
        { shared: true, amps: 16, plugs: ['wm', 'new'], intervene: false },
      ],
    ]);
    const svc = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) => settings.get(k),
        set: (k: string, v: unknown) => void settings.set(k, v),
      }),
      device: async () => null, // Homey does not answer
    });
    const values: Record<string, number | null> = {
      [`${ID.sock}/measure_power`]: 100,
      'wm/measure_power': 500,
    };
    const reading = async () => {
      await svc.groupMinute(k => values[k]);
      const { othersW, missing } = svc.groupStatus()!.reading!;
      return [othersW, missing];
    };
    // Before any plan run; after one that does not know it either.
    for (const plan of [false, true]) {
      if (plan) await svc.runOnce();
      expect((svc.status().appliances ?? []).map(v => v.id)).not.toContain(
        'new'
      );
      delete values['new/measure_power'];
      expect(await reading()).toEqual([500, ['new']]);
      values['new/measure_power'] = null; // recorded, nothing read yet
      expect(await reading()).toEqual([500, ['new']]);
      values['new/measure_power'] = 70;
      expect(await reading()).toEqual([570, []]);
      // Behind the other one: in that one already.
      settings.set('appliances', { devices: { new: { parent: 'wm' } } });
      expect(await reading()).toEqual([500, []]);
      settings.delete('appliances');
    }
    svc.stop();
  });

  it('0.4.27: a change during a plan run is picked up right after it', async () => {
    // (a) the kick after the run began, long before its end; (b) just
    // before its end: both within a second after the run.
    for (const busyMs of [10_000, 300]) {
      vi.useFakeTimers({ now: NOW + 90_000 });
      try {
        const { base } = world();
        let mode = 'shadow';
        let reads = 0;
        let busy = 0;
        const svc = new ShadowService({
          ...base,
          now: () => Date.now(),
          setTimeout: (fn, ms) => setTimeout(fn, ms),
          clearTimeout: h => clearTimeout(h as ReturnType<typeof setTimeout>),
          settings: () => ({
            get: (k: string) =>
              k === 'emsMode' ? mode : base.settings().get(k),
          }),
          devices: async () => {
            reads++;
            if (busy > 0) await new Promise(r => setTimeout(r, busy));
            return devices(NOW);
          },
        });
        svc.kick();
        busy = busyMs;
        await vi.advanceTimersByTimeAsync(1000);
        expect(reads).toBe(1); // the run is busy
        mode = 'off';
        svc.kick();
        svc.kick();
        await vi.advanceTimersByTimeAsync(busyMs + 1100);
        expect(svc.status().notes[0]).toMatch(/^de app staat op Uit/);
        // Once, and then the regular runs again.
        mode = 'shadow';
        await vi.advanceTimersByTimeAsync(60_000);
        expect(reads).toBe(1);
        await vi.advanceTimersByTimeAsync(6 * 60_000);
        expect(reads).toBeGreaterThan(1);
        svc.stop();
      } finally {
        vi.useRealTimers();
      }
    }
  });

  it('0.4.27: unticked plugs do not hide that the group is out', async () => {
    const { base } = world();
    const msgs: string[] = [];
    let now = NOW;
    const svc = new ShadowService({
      ...base,
      now: () => now,
      settings: () => ({
        get: (k: string) =>
          k === 'emsGroup'
            ? { shared: true, amps: 16, plugs: ['wm', 'dw'], intervene: false }
            : base.settings().get(k),
      }),
      message: async (_kind, text) => void msgs.push(text),
    });
    await svc.runOnce();
    (svc as unknown as { state: { appliances: unknown[] } }).state.appliances =
      ['wm', 'dw', 'a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: id }));
    // c, d and e are unticked on tab Opnemen; a and b still report.
    let out = false;
    const current = (k: string): number | null | undefined =>
      k === 'a/measure_power' || k === 'b/measure_power'
        ? 5
        : k === `${ID.p1}/measure_power`
          ? 300
          : /^(wm|dw)\//.test(k) || k === `${ID.sock}/measure_power`
            ? out
              ? null
              : 40
            : undefined;
    for (let m = 0; m < 15; m++) {
      now += 60_000;
      out = m >= 3;
      await svc.groupMinute(current);
    }
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatch(/De groep van de accu lijkt om .* uitgevallen/);
    svc.stop();
  });

  /**
   * 0.4.27: the world of the group guard in shadow with the option on, whose
   * app can restart (a new service on the same database).
   */
  function groupWorld() {
    const { base, s } = world();
    const settings = new Map<string, unknown>([
      [
        'roles',
        {
          ...ROLES,
          current: {
            ...ROLES.current,
            ems_switch: [{ deviceId: 'ems', capability: 'onoff' }],
          },
        },
      ],
      ['emsGroup', { shared: true, amps: 16, plugs: ['wm'], intervene: true }],
    ]);
    const w = {
      s,
      settings,
      now: NOW,
      mode: 'device',
      tp: 0,
      ok: true,
      away: false,
      writes: [] as unknown[],
      msgs: [] as string[],
      wash: 2286 as number | null,
      /** A plug in front of it, only where a test puts it on the group. */
      strip: undefined as number | undefined,
      /** What the battery draws while it regulates itself (W). */
      aiW: 2451,
      /** The switch of the other steering. */
      other: false,
      /** No prices: every plan run fails. */
      noPrices: false,
    };
    const start = (): ShadowService =>
      new ShadowService({
        ...base,
        now: () => w.now,
        settings: () => ({
          get: (k: string) => settings.get(k),
          set: (k: string, v: unknown) => void settings.set(k, v),
        }),
        devices: async () => [
          ...devices(NOW),
          dev('ems', 'EMS', 'homey:app:virtual:x', {
            onoff: { value: w.other },
          }),
          dev('wm', 'Wasmachine', 'homey:app:x:y', {
            measure_power: { value: 0 },
          }),
        ],
        dapPrices: async () => (w.noPrices ? null : base.dapPrices!()),
        // A plug that is gone from Homey.
        device: async () => {
          throw new Error('HTTP 404');
        },
        battery: () =>
          w.away
            ? null
            : {
                id: ID.bat,
                mode: () => w.mode,
                targetPower: () => w.tp,
                apply: async cmd => {
                  w.writes.push(cmd);
                  if (!w.ok) return { ok: false, ms: 5, error: 'time-out' };
                  w.mode = cmd.kind === 'power' ? 'homey' : cmd.mode;
                  w.tp = cmd.kind === 'power' ? cmd.watts : 0;
                  return { ok: true, ms: 5 };
                },
              },
        message: async (_kind, text) => void w.msgs.push(text),
      });
    const minutes = async (svc: ShadowService, n: number): Promise<void> => {
      for (let m = 0; m < n; m++) {
        w.now += 60_000;
        await svc.groupMinute(k =>
          k === 'wm/measure_power'
            ? w.wash
            : k === `${ID.sock}/measure_power`
              ? w.mode === 'homey'
                ? w.tp + 38
                : w.aiW
              : k === `${ID.p1}/measure_power`
                ? 4780
                : k === 'strip/measure_power'
                  ? w.strip
                  : undefined
        );
      }
    };
    return { ...w, w, start, minutes };
  }

  it('0.4.27: a ceiling set before a restart is lifted after it, once there is room', async () => {
    const { w, start, minutes, s } = groupWorld();
    const before = start();
    await before.runOnce();
    await minutes(before, 1);
    expect(w.writes).toEqual([{ kind: 'power', watts: 1150 }]);
    expect(JSON.parse(s.getMeta('groupRestore')!)).toMatchObject({
      mode: 'device',
      w: 1150,
    });
    before.stop();
    // The NUC restarts. Until the first plan run the meters are not known.
    const after = start();
    await minutes(after, 3);
    expect(w.writes).toHaveLength(1);
    await after.runOnce();
    // The washing machine still heats: the ceiling stays on.
    await minutes(after, 12);
    expect(w.writes).toHaveLength(1);
    expect(after.groupStatus()?.cap).toMatchObject({ w: 1150 });
    // It is done: back to Sunpura AI, with a message, and forgotten.
    w.wash = 5;
    await minutes(after, 7);
    expect(w.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
    expect(w.msgs.at(-1)).toMatch(
      /weer ruim onder de grens\. De accu staat weer op Sunpura AI\.$/
    );
    expect(s.getMeta('groupRestore')).toBe('');
    const n = w.writes.length;
    const again = start();
    await minutes(again, 12);
    expect(w.writes).toHaveLength(n);
  });

  it('0.4.27: back at once when the option or the shared group went off meanwhile', async () => {
    for (const over of [{ intervene: false }, { shared: false }]) {
      const { w, start, minutes, settings } = groupWorld();
      const before = start();
      await before.runOnce();
      await minutes(before, 1);
      expect(w.mode).toBe('homey');
      before.stop();
      settings.set('emsGroup', {
        ...(settings.get('emsGroup') as object),
        ...over,
      });
      const after = start();
      await after.runOnce();
      await minutes(after, 1);
      expect(w.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
      expect(w.msgs.at(-1)).toMatch(
        /begrenst het laden van de accu niet meer\. De accu staat weer op Sunpura AI\.$/
      );
    }
  });

  it('0.4.27: without a plan run the battery goes back after 10 minutes', async () => {
    const { w, start, minutes } = groupWorld();
    const before = start();
    await before.runOnce();
    await minutes(before, 1);
    const after = start();
    await minutes(after, 10);
    expect(w.mode).toBe('homey');
    await minutes(after, 1);
    expect(w.mode).toBe('device');
  });

  it('0.4.27: leaves the battery alone when someone else took it over, and tries again when it is away', async () => {
    const a = groupWorld();
    const before = a.start();
    await before.runOnce();
    await a.minutes(before, 1);
    a.w.mode = 'self'; // the user, during the restart
    const after = a.start();
    await after.runOnce();
    a.w.wash = 5;
    await a.minutes(after, 8);
    expect(a.w.mode).toBe('self');
    expect(a.s.getMeta('groupRestore')).toBe('');

    const b = groupWorld();
    const first = b.start();
    await first.runOnce();
    await b.minutes(first, 1);
    b.settings.set('emsGroup', { shared: false });
    b.w.away = true;
    await b.minutes(first, 2);
    expect(b.w.writes).toHaveLength(1);
    b.w.away = false;
    b.w.ok = false;
    await b.minutes(first, 2);
    expect(b.w.msgs.filter(m => /lukte niet/.test(m))).toHaveLength(1);
    b.w.ok = true;
    await b.minutes(first, 1);
    expect(b.w.mode).toBe('device');
    expect(b.w.msgs.at(-1)).toMatch(/weer op Sunpura AI/);
  });

  it('0.4.27: Live switched on while a ceiling was set keeps that ceiling', async () => {
    const { w, start, minutes, settings, s } = groupWorld();
    const svc = start();
    await svc.runOnce();
    await minutes(svc, 1);
    expect(w.tp).toBe(1150);
    settings.set('emsMode', 'live');
    await svc.runOnce();
    expect(svc.status().steer?.live.active).toBe(true);
    await minutes(svc, 1);
    const live = (svc as unknown as { live: { groupCap: number | null } }).live;
    expect(live.groupCap).toBe(1150);
    // Live steers the battery itself: nothing to give back any more.
    expect(s.getMeta('groupRestore')).toBe('');
    svc.stop();
  });

  describe('0.4.27: the battery and the group guard in every state', () => {
    const cap = { kind: 'power', watts: 1150 };

    it('a ceiling that fails is written again every minute, said once, and said when it works', async () => {
      const { w, start, minutes } = groupWorld();
      const svc = start();
      await svc.runOnce();
      w.ok = false;
      await minutes(svc, 5);
      expect(w.writes).toEqual([cap, cap, cap, cap, cap]);
      expect(w.msgs).toHaveLength(1);
      expect(w.msgs[0]).toMatch(
        /met hooguit 1\.150 W te laden, maar dat lukte niet\. De app probeert het elke minuut opnieuw; kijk ook in de app van de fabrikant\.$/
      );
      expect(svc.groupStatus()?.cap).toMatchObject({ w: 1150, failed: true });
      // The group stays over its limit: said again after half an hour.
      await minutes(svc, 27);
      expect(w.msgs).toHaveLength(2);
      expect(w.msgs[1]).toMatch(
        /de accu laadt door, terwijl de app om hooguit/
      );
      w.ok = true;
      await minutes(svc, 1);
      expect(w.msgs.at(-1)).toMatch(
        new RegExp(
          String.raw`^\d\d:\d\d – Het lukte alsnog: de accu laadt nu met hooguit 1.150 W\.$`
        )
      );
      expect(svc.groupStatus()?.cap).toMatchObject({ w: 1150, failed: false });
      const n = w.writes.length;
      await minutes(svc, 3);
      expect(w.writes).toHaveLength(n);
    });

    it('a ceiling that failed does not make the battery charge later', async () => {
      const { w, start, minutes } = groupWorld();
      const svc = start();
      await svc.runOnce();
      w.ok = false;
      await minutes(svc, 1);
      // The AI stops by itself: nothing to limit any more, whatever the
      // machines do.
      w.ok = true;
      w.aiW = 20;
      w.wash = 2900;
      await minutes(svc, 3);
      w.wash = 1500;
      await minutes(svc, 9);
      expect(w.writes.slice(1)).toEqual([{ kind: 'self', mode: 'device' }]);
      expect(w.mode).toBe('device');
    });

    it('the battery back on Sunpura AI during a ceiling: a new overload is seen', async () => {
      const { w, start, minutes } = groupWorld();
      const svc = start();
      await svc.runOnce();
      await minutes(svc, 1);
      w.mode = 'device'; // a flow, or the user
      await minutes(svc, 2); // the socket may lag behind for a minute
      expect(w.writes).toEqual([cap, cap]);
      expect(w.msgs).toHaveLength(2);
    });

    it('after the user took over, the app writes nothing without a new overload', async () => {
      const { w, start, minutes, s } = groupWorld();
      const svc = start();
      await svc.runOnce();
      await minutes(svc, 1);
      w.mode = 'self';
      w.tp = 0;
      w.aiW = -700; // it helps the house
      for (const wash of [2400, 1500, 5]) {
        w.wash = wash;
        await minutes(svc, 12);
      }
      expect(w.writes).toEqual([cap]);
      expect(s.getMeta('groupRestore')).toBe('');
      expect(svc.groupStatus()?.cap).toBeNull();
    });

    it('back to what the battery did by itself, not to a higher charge power', async () => {
      const { w, start, minutes } = groupWorld();
      const svc = start();
      await svc.runOnce();
      w.aiW = 1000; // the sun
      w.wash = 3200;
      await minutes(svc, 1);
      expect(w.writes).toEqual([{ kind: 'power', watts: 0 }]);
      w.wash = 1500;
      await minutes(svc, 12);
      expect(w.writes.slice(1)).toEqual([{ kind: 'self', mode: 'device' }]);
    });

    it('Live off during a ceiling: self-consumption, and no charging by the guard', async () => {
      const { w, start, minutes, settings } = groupWorld();
      const svc = start();
      await svc.runOnce();
      await minutes(svc, 1);
      settings.set('emsMode', 'live');
      await svc.runOnce();
      await minutes(svc, 2);
      expect(w.tp).toBeLessThanOrEqual(1150);
      settings.set('emsMode', 'shadow');
      await svc.runOnce();
      expect(w.mode).toBe('self');
      w.writes = [];
      w.aiW = -600;
      for (const wash of [2400, 1500]) {
        w.wash = wash;
        await minutes(svc, 12);
      }
      expect(w.writes).toEqual([]);
      svc.stop();
    });

    it('Live off, not confirmed: tried again at every run, also after a restart and in Off', async () => {
      for (const mode of ['shadow', 'off']) {
        const { w, start, settings, s } = groupWorld();
        settings.set('emsMode', 'live');
        const svc = start();
        await svc.runOnce();
        expect(w.mode).toBe('homey');
        w.ok = false;
        settings.set('emsMode', mode);
        await svc.runOnce();
        expect(w.mode).toBe('homey');
        svc.stop();
        const after = start();
        await after.runOnce();
        expect(w.mode).toBe('homey');
        w.ok = true;
        await after.runOnce();
        expect(w.mode).toBe('self');
        expect(s.getMeta('liveDue')).toBe('');
      }
    });

    it('a ceiling while the battery is still to be handed back: not back to the charge power of Live', async () => {
      const { w, start, minutes, settings } = groupWorld();
      settings.set('emsMode', 'live');
      const svc = start();
      await svc.runOnce();
      w.tp = 2400;
      w.wash = 5;
      await svc.runOnce();
      w.ok = false;
      settings.set('emsMode', 'shadow');
      await svc.runOnce();
      w.ok = true;
      w.wash = 2286;
      await minutes(svc, 1);
      expect(w.msgs.at(-1)).toMatch(
        /daarna helpt de accu weer het huis \(NOM\)\.$/
      );
      w.wash = 5;
      await minutes(svc, 11);
      expect(w.mode).toBe('self');
      svc.stop();
    });

    it('in Live on self-consumption there is nothing to limit, and the app says so', async () => {
      const { w, start, minutes, settings } = groupWorld();
      settings.set('emsMode', 'live');
      const svc = start();
      await svc.runOnce();
      w.mode = 'self';
      w.tp = 0;
      w.aiW = 1800;
      w.writes = [];
      w.msgs = [];
      await minutes(svc, 20);
      expect(w.writes).toEqual([]);
      expect(w.msgs).toHaveLength(1);
      expect(w.msgs[0]).toMatch(
        /De app grijpt niet in, want de accu staat op zelfconsumptie\.$/
      );
      expect(svc.groupStatus()).toMatchObject({ cap: null, mayAct: false });
      svc.stop();
    });

    it('in Live a ceiling that fails is said once and tried every minute', async () => {
      const { w, start, minutes, settings } = groupWorld();
      settings.set('emsMode', 'live');
      const svc = start();
      await svc.runOnce();
      const sp = w.tp;
      expect(sp).toBeGreaterThan(1500);
      w.ok = false;
      w.writes = [];
      w.msgs = [];
      await minutes(svc, 5);
      expect(w.writes).toEqual([cap, cap, cap, cap, cap]);
      expect(w.msgs).toHaveLength(1);
      w.ok = true;
      await minutes(svc, 1);
      expect(w.tp).toBe(1150);
      expect(w.msgs.at(-1)).toMatch(
        /lukte alsnog: de accu laadt nu met hooguit 1\.150 W/
      );
      svc.stop();
    });

    it('the battery away for a while during a ceiling: the ceiling goes on after it', async () => {
      const { w, start, minutes } = groupWorld();
      const svc = start();
      await svc.runOnce();
      await minutes(svc, 1);
      w.away = true;
      await minutes(svc, 3);
      w.away = false;
      await minutes(svc, 2);
      expect(w.writes).toEqual([cap]);
      expect(svc.groupStatus()?.cap).toMatchObject({ w: 1150, failed: false });
      w.wash = 5;
      await minutes(svc, 10);
      expect(w.mode).toBe('device');
    });

    it('a give-back that fails is tried again, also after a restart', async () => {
      const { w, start, minutes } = groupWorld();
      const svc = start();
      await svc.runOnce();
      await minutes(svc, 1);
      w.wash = 5;
      w.ok = false;
      await minutes(svc, 10);
      expect(w.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
      expect(w.mode).toBe('homey');
      const after = start();
      await after.runOnce();
      w.ok = true;
      await minutes(after, 6);
      expect(w.mode).toBe('device');
      expect(w.msgs.at(-1)).toMatch(/weer op Sunpura AI\.$/);
    });

    it('a restart with a ceiling that was never confirmed: back, not on', async () => {
      const { w, start, minutes } = groupWorld();
      const svc = start();
      await svc.runOnce();
      w.ok = false;
      await minutes(svc, 1);
      w.ok = true;
      w.aiW = 30;
      w.wash = 5;
      w.writes = [];
      const after = start();
      await after.runOnce();
      await minutes(after, 12);
      expect(w.writes).toEqual([{ kind: 'self', mode: 'device' }]);
    });

    it('changed in the Sunpura app before a restart: no charge power, only back', async () => {
      const { w, start, minutes } = groupWorld();
      const svc = start();
      await svc.runOnce();
      await minutes(svc, 1);
      const after = start();
      await after.runOnce();
      w.now += 48 * 3600_000;
      w.writes = [];
      w.wash = 1500;
      // The tile still says 1 150 W, the battery gives 600 W.
      const socket = async (n: number): Promise<void> => {
        for (let m = 0; m < n; m++) {
          w.now += 60_000;
          await after.groupMinute(k =>
            k === 'wm/measure_power'
              ? w.wash
              : k === `${ID.sock}/measure_power`
                ? -600
                : undefined
          );
        }
      };
      await socket(8);
      expect(w.writes).toEqual([{ kind: 'self', mode: 'device' }]);
    });

    it('a restart in Off: the guard has its meters and goes on', async () => {
      const { w, start, minutes, settings } = groupWorld();
      settings.set('emsMode', 'off');
      const svc = start();
      await svc.runOnce();
      await minutes(svc, 1);
      expect(w.writes).toEqual([cap]);
      expect(w.msgs[0]).toMatch(/door de accu en Wasmachine\./);
    });

    it('0.5.3 (review): the status says when the guard may act in Off, for the Nu card', async () => {
      const { w, start, minutes, settings } = groupWorld();
      settings.set('emsMode', 'off');
      const svc = start();
      await svc.runOnce();
      // Before the first group check nothing is known.
      expect(svc.status().steer?.groupMayAct).toBe(false);
      await minutes(svc, 1);
      await svc.runOnce();
      expect(svc.status().steer?.groupMayAct).toBe(true);
      // Another steering switched on: only a message.
      w.other = true;
      await svc.runOnce();
      await minutes(svc, 1);
      await svc.runOnce();
      expect(svc.status().steer?.groupMayAct).toBe(false);
      // The option "Ingrijpen" off: only a message too.
      w.other = false;
      settings.set('emsGroup', {
        ...(settings.get('emsGroup') as object),
        intervene: false,
      });
      await svc.runOnce();
      await minutes(svc, 1);
      await svc.runOnce();
      expect(svc.status().steer?.groupMayAct).toBe(false);
      svc.stop();
    });

    it('0.4.28: what sits behind another plug counts once, also right after a restart', async () => {
      const { w, start, minutes, settings } = groupWorld();
      settings.set('emsGroup', {
        shared: true,
        amps: 16,
        plugs: ['strip', 'wm'],
        intervene: true,
      });
      settings.set('emsMode', 'off'); // no plan run, no learned plugs
      settings.set('appliances', { devices: { wm: { parent: 'strip' } } });
      w.strip = 2300;
      w.aiW = 1300;
      const svc = start();
      await svc.runOnce();
      expect(svc.status().appliances ?? []).toEqual([]);
      // 2 300 + 1 300 = 3 600 W, under the 3 680 W.
      await minutes(svc, 3);
      expect(svc.groupStatus()).toMatchObject({
        reading: { othersW: 2300, groupW: 3600, over: false },
        plugs: [
          { id: 'strip', w: 2300, behind: null, counts: true },
          { id: 'wm', w: 2286, behind: { id: 'strip' }, counts: false },
        ],
      });
      expect(w.writes).toEqual([]);
      expect(w.msgs).toEqual([]);
      // Taken off again on tab Apparaten: from the next minute two plugs.
      settings.set('appliances', { devices: { wm: {} } });
      await minutes(svc, 1);
      expect(svc.groupStatus()?.reading?.othersW).toBe(4586);
      expect(w.writes).toEqual([{ kind: 'power', watts: 0 }]);
    });

    it('Off, and the other steering is switched on: only a message', async () => {
      const { w, start, minutes, settings } = groupWorld();
      w.wash = 5;
      const svc = start();
      await svc.runOnce();
      settings.set('emsMode', 'off');
      w.other = true;
      await svc.runOnce();
      w.wash = 2286;
      await minutes(svc, 3);
      expect(w.writes).toEqual([]);
      expect(w.msgs).toHaveLength(1);
      expect(w.msgs[0]).toMatch(/grijpt niet in: de andere sturing staat aan/);
      // Also in Shadow while the plan runs fail.
      settings.set('emsMode', 'shadow');
      w.other = false;
      w.noPrices = true;
      await svc.runOnce();
      expect(svc.status().lastError).not.toBeNull();
      await minutes(svc, 1);
      expect(w.writes).toEqual([cap]);
    });

    it('a plug that cannot be read does not stop the guard', async () => {
      const { w, start, minutes, settings } = groupWorld();
      settings.set('emsGroup', {
        shared: true,
        amps: 16,
        plugs: ['gone', 'wm'],
        intervene: true,
      });
      const svc = start();
      await svc.runOnce();
      await minutes(svc, 1);
      expect(w.writes).toEqual([cap]);
      expect(svc.groupStatus()?.reading?.missing).toEqual(['gone']);
      w.wash = 5;
      await minutes(svc, 10);
      expect(w.mode).toBe('device');
    });

    it('a restart while Live without a plan: the safe state after 10 minutes, Live stays on', async () => {
      const { w, start, settings } = groupWorld();
      settings.set('emsMode', 'live');
      const svc = start();
      await svc.runOnce();
      expect(w.mode).toBe('homey');
      w.noPrices = true;
      w.writes = [];
      w.msgs = [];
      const after = start();
      for (let k = 0; k < 4; k++) {
        await after.runOnce();
        expect(w.mode).toBe(k < 2 ? 'homey' : 'self');
        w.now += 5 * 60_000;
      }
      expect(w.writes).toEqual([{ kind: 'self', mode: 'self' }]);
      expect(w.msgs).toEqual([
        `Er is nog geen plan, dus de accu helpt zolang zelf het huis (NOM, zonder AI). Live blijft aan en neemt het over zodra er een plan is.`,
      ]);
      expect(settings.get('emsMode')).toBe('live');
      w.now = NOW;
      w.noPrices = false;
      await after.runOnce();
      expect(w.mode).toBe('homey');
      after.stop();
    });

    it('a ceiling from before the restart, and Live does not start: given back too', async () => {
      const { w, start, minutes, settings } = groupWorld();
      const svc = start();
      await svc.runOnce();
      await minutes(svc, 1);
      settings.set('emsMode', 'live');
      settings.set('emsGroup', { shared: true, amps: 16, plugs: ['wm'] });
      w.noPrices = true;
      const after = start();
      await after.runOnce();
      await minutes(after, 10);
      expect(w.mode).toBe('homey');
      await minutes(after, 1);
      expect(w.mode).toBe('device');
    });

    it('one check at a time, but one that hangs does not stop the guard for good', async () => {
      const { w, start, minutes } = groupWorld();
      const svc = start();
      await svc.runOnce();
      const deps = (
        svc as unknown as {
          deps: ConstructorParameters<typeof ShadowService>[0];
        }
      ).deps;
      deps.device = () => new Promise<never>(() => undefined);
      void svc.groupMinute(() => undefined); // waits for a plug for ever
      await minutes(svc, 4);
      expect(w.writes).toEqual([]);
      await minutes(svc, 1);
      expect(w.writes).toEqual([cap]);
    });
  });

  it('0.4.27: asks no more than the discharge limit of the battery device', async () => {
    const { base } = world();
    const at = async (deviceW: number | null) => {
      const svc = new ShadowService({
        ...base,
        settings: () => ({
          get: (k: string) =>
            k === 'emsSchedule'
              ? {
                  base: 'ems',
                  blocks: [
                    {
                      days: ['za'],
                      from: '00:00',
                      to: '06:00',
                      action: { kind: 'discharge', w: 1500 },
                    },
                  ],
                }
              : base.settings().get(k),
        }),
        battery: () => ({
          id: ID.bat,
          mode: () => 'device',
          targetPower: () => 0,
          maxDischargeW: () => deviceW,
          apply: async () => ({ ok: true, ms: 5 }),
        }),
      });
      await svc.runOnce();
      return svc.status().paper!.record.sp;
    };
    expect(await at(600)).toBe(-600);
    expect(await at(1200)).toBe(-800); // the plan's own discharge power
    expect(await at(null)).toBe(-800);
  });

  it('0.4.27: the next plan starts from what the battery does, and the record says so', async () => {
    const { service, s } = world();
    const svc = service as unknown as {
      paper: { currentAction(soc: number | null, max?: number): unknown };
    };
    await service.runOnce();
    const from = svc.paper.currentAction(36, 100);
    const plan = await service.runOnce();
    expect(plan!.inp.st ?? 'SELF').toBe(from);
    const runs = s
      .readContextFor([SHADOW_SOURCE], NOW / 1000 - 60, NOW / 1000 + 60, 'run')
      .map(r => JSON.parse(r.value!) as { st?: string });
    expect(runs.at(-1)!.st ?? 'SELF').toBe(from);
  });

  it('0.4.1: the weekly schedule fixes quarters, and the record says so', async () => {
    const { base } = world();
    const sched = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) =>
          k === 'emsSchedule'
            ? {
                base: 'hold',
                blocks: [
                  {
                    days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
                    from: '03:00',
                    to: '04:00',
                    action: { kind: 'charge', w: 1000 },
                  },
                ],
              }
            : base.settings().get(k),
      }),
    });
    const plan = await sched.runOnce();
    // 00:15 local: hold until 03:00, then 1 000 W for an hour.
    expect(plan!.rows[0]!.a).toBe('HOLD');
    const charged = plan!.rows.filter(r => r.a === 'G1000');
    expect(charged.length).toBeGreaterThanOrEqual(4);
    expect(plan!.rows.every(r => r.a === 'HOLD' || r.a === 'G1000')).toBe(true);
    expect(sched.status().last?.sch).toMatch(
      /^nu: bewaren · \d+ u( \d+ min)? vast$/
    );
  });

  it('0.4.0: off plans nothing', async () => {
    const { base } = world();
    const off = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) => (k === 'emsMode' ? 'off' : base.settings().get(k)),
      }),
    });
    expect(await off.runOnce()).toBeNull();
    expect(off.status().notes[0]).toMatch(/^de app staat op Uit/);
    expect(off.status().steer?.mode).toBe('off');
  });

  it('0.4.2: without a time of change, the age comes from "Last update" itself', async () => {
    const withPoll = (value: unknown) => async () =>
      devices(NOW).map(d =>
        d.id === ID.bat
          ? {
              ...d,
              capabilities: {
                ...d.capabilities,
                battery_last_update: {
                  ...d.capabilities.battery_last_update!,
                  value,
                  lastUpdated: null,
                },
              },
            }
          : d
      );
    // 12 s before NOW (00:25:30 local): fresh, so the plan is followed.
    const fresh = world();
    fresh.base.devices = withPoll('2026-12-05 00:25:18');
    await fresh.service.runOnce();
    expect(['Q', 'O', 'F']).toContain(fresh.service.status().paper!.record.why);
    // Unreadable: unknown age, the safe state (as before 0.4.2).
    const unknown = world();
    unknown.base.devices = withPoll('x');
    await unknown.service.runOnce();
    expect(unknown.service.status().paper!.record.why).toBe('D');
  });

  it('0.4.3: "Nu" reads the meters fresh, device by device', async () => {
    const { service, base } = world();
    // Before the first run it does not know which meters to read.
    base.device = async id => devices(NOW).find(d => d.id === id) ?? null;
    expect(await service.nowReading()).toBeNull();
    await service.runOnce();
    const asked: string[] = [];
    base.device = async id => {
      asked.push(id);
      return devices(NOW, { p1: 900 }).find(d => d.id === id) ?? null;
    };
    expect(await service.nowReading()).toEqual({
      at: NOW,
      socPct: 36,
      batteryW: 0,
      p1W: 900,
      socketW: 37,
      pvAcW: 0,
      // 0.4.8: the solar on the battery (DC) too.
      pvDcW: 0,
      houseW: 900 + 0 - 37,
    });
    // 0.4.8: a second ask within a few seconds shares the reading.
    const n = asked.length;
    await service.nowReading();
    expect(asked).toHaveLength(n);
    // Only the meters it needs, each once (not all devices of Homey).
    expect(new Set(asked).size).toBe(asked.length);
    expect(asked).toContain(ID.p1);
    expect(asked).toContain(ID.sock);
    expect(asked).toContain(ID.bat);
    expect(asked).toContain(ID.pvdc);
    expect(asked).not.toContain(ID.price);
  });

  it('0.3.9: decides on paper what it would write, keeps it, and writes nothing', async () => {
    const { s, service } = world();
    const plan = await service.runOnce();
    const paper = service.status().paper;
    expect(paper).toBeTruthy();
    const a0 = plan!.rows[0]!.a;
    expect(paper!.record.a).toBe(a0);
    expect(paper!.record.q).toBe(T0 / 1000);
    // First run: the plan is taken over (or a safety net steps in).
    expect(['Q', 'O', 'F']).toContain(paper!.record.why);
    if (a0 === 'SELF') expect(paper!.record.m).toBe('D');
    else expect(paper!.record.m).toBe('H');
    const ctx = s
      .readContext(NOW / 1000 - 60, NOW / 1000 + 60)
      .filter(r => r.source === 'ems:exec');
    expect(ctx).toHaveLength(1);
    expect(JSON.parse(ctx[0]!.value!)).toEqual(paper!.record);
    // 0.4.19: the second execution is gone.
    expect(paper!.record.hm).toBeUndefined();
    expect(paper!.record.hs).toBeUndefined();
    // Nothing was written: the app only computes (no write events).
    expect(s.readEvents(NOW / 1000 - 600, NOW / 1000 + 600)).toEqual([]);
    // 0.4.2: the meters of this run, for "Nu" on tab Overzicht.
    expect(service.status().meters).toEqual({
      at: NOW,
      p1W: 260,
      socketW: 37,
    });
  });

  it('0.3.2: without the own forecast the plan counts no sun, and says so', async () => {
    const { base } = world();
    const none = new ShadowService({
      ...base,
      solar: () => ({ quarters: () => null }),
    });
    const plan = await none.runOnce();
    expect(none.status().lastError).toBeNull();
    expect(plan?.rows.every(r => r.rw === 0 && r.dw === 0)).toBe(true);
    expect(none.status().routes?.solar).toEqual([]);
    expect(none.status().notes).toContain(
      'geen eigen zonverwachting (dakvlakken bij Instellen, Meters en zon?): plan zonder zon'
    );
    // 0.5.1: the solar service names the real cause.
    const why = new ShadowService({
      ...base,
      solar: () => ({
        quarters: () => null,
        noSunNote: () =>
          'geen eigen zonverwachting: Open-Meteo gaf geen antwoord (overbelast); de app probeert het om 20:42 opnieuw: plan zonder zon',
      }),
    });
    await why.runOnce();
    expect(why.status().notes).toContain(
      'geen eigen zonverwachting: Open-Meteo gaf geen antwoord (overbelast); de app probeert het om 20:42 opnieuw: plan zonder zon'
    );
    expect(why.status().notes.join(' ')).not.toContain('dakvlakken');
  });

  it('0.3.2: Power by the Hour only with its market prices', async () => {
    const { base } = world();
    const hourly: DapSlot[] = Array.from({ length: 30 }, (_, i) => ({
      time: new Date(T0 + i * 3_600_000).toISOString(),
      importPrice: i < 5 ? 0.2 : 0.45,
      isForecast: i >= 20,
    }));
    const s2 = new ShadowService({
      ...base,
      dapPrices: async () => dap(hourly, 60),
    });
    const plan = await s2.runOnce();
    expect(s2.status().lastError).toBeNull();
    // 20 hours of market prices from the current quarter: 80 quarters; the
    // 10 forecast hours after them are left out.
    expect(plan?.n).toBe(80);
    expect(s2.status().routes?.price).toBe(
      'Power by the Hour (Stroomprijs PBTH, 60 min: 80 kwartieren markt; voorspelde prijzen niet gebruikt)'
    );
  });

  // 0.3.0: Homey Energie as the price source.
  const DAY0 = Date.parse('2026-12-04T23:00:00Z'); // Sat 05-12 00:00 local
  function energyDay(from: number, spot: (i: number) => number) {
    return {
      zoneId: '10YNL----------L',
      interval: 15,
      priceUnit: 'EUR',
      measureUnit: 'kWh',
      pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
        periodStart: new Date(from + i * 900_000).toISOString(),
        periodEnd: new Date(from + (i + 1) * 900_000).toISOString(),
        value: spot(i),
      })),
    };
  }
  const FORMULA = {
    mathExpression: '{{ (0.1081 + [[price]]) * 1.21 }}',
    type: 'tariff_and_tax_math_expression',
  };
  const imp = (spot: number): number =>
    Math.round((0.1081 + spot) * 1.21 * 1e4) / 1e4;

  it('0.3.0: prices from Homey Energie with the formula, no price device needed', async () => {
    const { base, dapAsked } = world();
    const asked: string[] = [];
    const noPriceRole = {
      ...ROLES,
      current: { ...ROLES.current, price: [] },
    };
    const s2 = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) => (k === 'roles' ? noPriceRole : undefined),
      }),
      energy: () => ({
        getDynamicElectricityUserCosts: async () => FORMULA,
        getDynamicElectricityExportedUserCosts: async () => ({
          mathExpression: '{{[[importPrice]] + 0}}',
          type: 'offset_math_expression',
        }),
        getDynamicElectricityPrices: async (date: string) => {
          asked.push(date);
          if (date !== '2026-12-05') {
            throw Object.assign(new Error('NotFoundError'), {
              statusCode: 500,
            });
          }
          return energyDay(DAY0, i => (i < 20 ? 0.05 : 0.3));
        },
      }),
    });
    const plan = await s2.runOnce();
    expect(s2.status().lastError).toBeNull();
    expect(asked).toEqual(['2026-12-05', '2026-12-06']);
    expect(dapAsked()).toBe(0);
    // Now is 00:25 local: 95 quarters left today, tomorrow not known yet.
    expect(plan?.n).toBe(95);
    expect(plan?.rows[0]?.p).toBe(imp(0.05));
    expect(plan?.rows[30]?.p).toBe(imp(0.3));
    expect(plan?.rows.slice(0, 19).some(r => r.a.startsWith('G'))).toBe(true);
    expect(s2.status().routes?.price).toBe(
      'Homey Energie (15 min: 95 kwartieren tot middernacht, morgen nog niet bekend; formule (0.1081 + [[price]]) * 1.21)'
    );
    expect(s2.status().sources?.price).toBeNull();
    // 0.3.2: the day in a few numbers, for the Prices tab.
    const spotAvg = (20 * 0.05 + 76 * 0.3) / 96;
    expect(s2.status().prices).toEqual({
      intervalMin: 15,
      formula: '(0.1081 + [[price]]) * 1.21',
      line: { fix: 0.1081, times: 1.21 }, // 0.7.7
      exportFormula: '[[importPrice]] + 0',
      now: { price: imp(0.05), rank: 1, of: 96 },
      days: [
        {
          date: '2026-12-05',
          n: 96,
          avg: Math.round((0.1081 + spotAvg) * 1.21 * 1e4) / 1e4,
          min: imp(0.05),
          minAt: '00:00',
          max: imp(0.3),
          maxAt: '05:00',
          // 0.4.3: every quarter of the day, for the chart.
          start: expect.any(Number),
          q: expect.any(Array),
        },
      ],
    });
    const day0 = s2.status().prices!.days[0]!;
    expect(day0.q).toHaveLength(96);
    expect(day0.q[0]).toBe(imp(0.05));
    expect(day0.q[20]).toBe(imp(0.3));
    // The record keeps the net cost (cost − value of the end charge).
    const last = s2.status().last!;
    expect(typeof last.net).toBe('number');
    expect(typeof last.refNet).toBe('number');
    expect(last.net!).toBeLessThanOrEqual(last.cost!);
    expect(last.refNet!).toBeLessThanOrEqual(last.refCost!);
  });

  it('0.6.9: off: the prices are read for the page, nothing is planned', async () => {
    const { base, dapAsked } = world();
    let fails = false;
    let asked = 0;
    const off = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) => (k === 'emsMode' ? 'off' : base.settings().get(k)),
      }),
      energy: () => ({
        getDynamicElectricityUserCosts: async () => FORMULA,
        getDynamicElectricityPrices: async (date: string) => {
          asked++;
          if (fails || date !== '2026-12-05') throw new Error('NotFoundError');
          return energyDay(DAY0, i => (i < 20 ? 0.05 : 0.3));
        },
      }),
    });
    expect(await off.runOnce()).toBeNull();
    expect(asked).toBeGreaterThan(0);
    const st = off.status();
    expect(st.prices?.now).toEqual({ price: imp(0.05), rank: 1, of: 96 });
    expect(st.plan).toBeNull();
    expect(st.last).toBeNull();
    expect(st.lastError).toBeNull();
    expect(st.steer?.mode).toBe('off');
    // Homey does not answer: what was known stays, no second source asked.
    fails = true;
    expect(await off.runOnce()).toBeNull();
    expect(off.status().prices).toEqual(st.prices);
    expect(off.status().lastError).toBeNull();
    expect(dapAsked()).toBe(0);
  });

  it('0.3.0: falls back to PBTH when Homey Energie cannot be read, and names every error', async () => {
    const { base } = world();
    const hourly: DapSlot[] = Array.from({ length: 30 }, (_, i) => ({
      time: new Date(T0 + i * 3_600_000).toISOString(),
      importPrice: 0.3,
      isForecast: false,
    }));
    const s2 = new ShadowService({
      ...base,
      energy: () => ({
        getDynamicElectricityUserCosts: async () => FORMULA,
        getDynamicElectricityPrices: async () => ({ prices: [] }),
      }),
      dapPrices: async () => dap(hourly, 60),
    });
    expect(await s2.runOnce()).not.toBeNull();
    expect(s2.status().routes?.price).toBe(
      'terugval Power by the Hour (Stroomprijs PBTH, 60 min: 120 kwartieren markt; voorspelde prijzen niet gebruikt)'
    );
    expect(s2.status().prices).toBeNull();
    const none = new ShadowService({
      ...base,
      energy: () => ({
        getDynamicElectricityUserCosts: async () => ({
          mathExpression: '{{ max([[price]], 0) }}',
        }),
        getDynamicElectricityPrices: async () => energyDay(DAY0, () => 0.1),
      }),
      dapPrices: async () => ({ prices: [] }),
    });
    expect(await none.runOnce()).toBeNull();
    expect(none.status().lastError).toBe(
      'prijzen: Homey Energie: teken "m" niet ondersteund · app-API: geen prijsapparaat "Stroomprijs PBTH" (0 apparaten)'
    );
    expect(none.status().routes).toBeNull();
    // 0.6.7: with Homey in English; the code stays.
    const noneEn = new ShadowService({
      ...base,
      language: () => 'en',
      energy: () => ({
        getDynamicElectricityUserCosts: async () => ({
          mathExpression: '{{ max([[price]], 0) }}',
        }),
        getDynamicElectricityPrices: async () => energyDay(DAY0, () => 0.1),
      }),
      dapPrices: async () => ({ prices: [] }),
    });
    expect(await noneEn.runOnce()).toBeNull();
    expect(noneEn.status().lastError).toBe(
      'prices: Homey Energy: character "m" not supported · app API: no price device "Stroomprijs PBTH" (0 devices)'
    );
    expect(noneEn.status().errorCode).toBe('no_prices');
    const noApp = new ShadowService({
      ...base,
      dapPrices: async () => {
        throw new Error('App not found: com.gruijter.powerhour');
      },
    });
    expect(await noApp.runOnce()).toBeNull();
    expect(noApp.status().lastError).toBe(
      'prijzen: app-API: App not found: com.gruijter.powerhour'
    );
  });

  it('0.3.1: solar from the own forecast, without the factor 0.9', async () => {
    const { base } = world();
    const asked: number[] = [];
    const own = new ShadowService({
      ...base,
      solar: () => ({
        quarters: (_now: number, n: number) => {
          asked.push(n);
          return {
            ac: Array.from({ length: n }, (_, i) => (i === 40 ? 500 : 0)),
            dc: Array.from({ length: n }, (_, i) => (i === 41 ? 300 : 0)),
            route:
              'eigen zonverwachting (Open-Meteo, 5 modellen, geleerd uit 14 dagen)',
          };
        },
      }),
    });
    const plan = await own.runOnce();
    expect(own.status().lastError).toBeNull();
    expect(asked).toEqual([120]);
    expect(own.status().routes?.solar).toEqual([
      'eigen zonverwachting (Open-Meteo, 5 modellen, geleerd uit 14 dagen)',
    ]);
    expect(own.status().notes.join(' ')).not.toMatch(/zonverwachting/);
    // Used as given: 500 W, not 450 W (× 0.9).
    expect(plan?.rows[40]?.rw).toBe(500);
    expect(plan?.rows[41]?.dw).toBe(300);
  });

  it('0.3.3: the planner numbers come from the settings, and the record says so', async () => {
    const { base } = world();
    const settings = new Map<string, unknown>([
      ['roles', ROLES],
      ['planSettings', { solarPct: 50, minProfitEur: 0.03 }],
    ]);
    const s2 = new ShadowService({
      ...base,
      settings: () => ({ get: (k: string) => settings.get(k) }),
      solar: () => ({
        quarters: (_now: number, n: number) => ({
          ac: Array.from({ length: n }, (_, i) => (i === 40 ? 500 : 0)),
          dc: Array<number>(n).fill(0),
          route: 'eigen zonverwachting',
        }),
      }),
    });
    const plan = await s2.runOnce();
    expect(s2.status().lastError).toBeNull();
    // Half of the forecast counts: 250 W.
    expect(plan?.rows[40]?.rw).toBe(250);
    expect(s2.status().last?.set).toBe('solarPct=50 · minProfitEur=0.03');
    // A value it cannot use: the default, and a note.
    settings.set('planSettings', { capKwh: -5 });
    await s2.runOnce();
    expect(s2.status().last?.set).toBeUndefined();
    expect(s2.status().notes).toContain(
      'instelling capKwh ongeldig: standaard gebruikt'
    );
  });

  it('0.3.3: the cold ceiling follows the settings', () => {
    expect(measuredCeiling(9.2, 5, 1000)).toBeUndefined();
    expect(measuredCeiling(4, 5, 1000)?.(0.5)).toBe(1000);
  });

  it('0.4.27: the cold per quarter — the shed and the charging decide', async () => {
    const run = async (temp: number, shed: number | null) => {
      const { s, base } = world();
      const settings = new Map<string, unknown>([
        [
          'roles',
          {
            ...ROLES,
            current: {
              ...ROLES.current,
              temp_ambient: [
                { deviceId: 'shed', capability: 'measure_temperature' },
              ],
            },
          },
        ],
      ]);
      let asked = 0;
      const svc = new ShadowService({
        ...base,
        settings: () => ({ get: (k: string) => settings.get(k) }),
        devices: async () => [
          ...devices(NOW, { temp }),
          dev('shed', 'Temp schuur', 'homey:app:zigbee:th', {
            measure_temperature: {
              value: shed,
              lastUpdated: new Date(NOW - 600_000).toISOString(),
            },
          }),
        ],
        solar: () => ({
          quarters: () => null,
          outdoor: (_now: number, n: number) => {
            asked++;
            return Array<number>(n).fill(2);
          },
        }),
      });
      const plan = (await svc.runOnce())!;
      expect(svc.status().lastError).toBeNull();
      expect(asked).toBe(1);
      // W per quarter of charging, from the rise of the charge.
      let soc = 36;
      const w = plan.rows.slice(0, 20).map((r, i) => {
        const kwh = ((r.soc - soc) / 100) * 7.2;
        soc = r.soc;
        return Math.round((kwh / 0.91 / (i === 0 ? 4.5 / 60 : 0.25)) * 1000);
      });
      const charging = w.filter(x => x > 300);
      return { s, svc, plan, charging, at: w.findIndex(x => x > 300) };
    };
    const a = await run(9.9, 6.4);
    expect(a.charging[0]).toBeLessThan(1650);
    expect(Math.max(...a.charging)).toBeGreaterThan(2300);
    // 0.5.5: Sunpura's table, 1 440 W at the cells (was 1 600 W).
    expect(a.svc.status().last?.cold).toMatch(
      /^accu nu 9,6 °C.*de eerste \d+ (u|min)( \d+ min)? laden met hooguit 1\.582 W, daarna 2\.400 W$/
    );
    // Half a degree more on the sensor: the same start.
    const b = await run(10.4, 6.4);
    expect(b.at).toBe(a.at);
    // No reading in the shed: as before, the temperature now for all of it.
    const c = await run(9.9, null);
    expect(Math.max(...c.charging)).toBeLessThan(1650);
    expect(c.svc.status().last?.cold).toBeUndefined();
    // The learning of the day is kept in the database; the card reads it.
    expect(JSON.parse(a.s.getMeta('cold_learned')!)).toMatchObject({
      v: 1,
      at: NOW,
    });
    const card = a.svc.coldStatus({ coldC: 10, coldW: 1600, chargeW: 2400 });
    expect(card.sensor).toBe(true);
    expect(card.bands.map(x => x.useW)).toEqual([1600, 1600, 1600, null, null]);
    // 0.5.5: now and the coldest of the next 24 hours, from the run.
    expect(card.map).toMatchObject({
      packs: 3,
      now: { cellC: 9.6, socPct: 36, w: 1582, by: 'cold' },
      // The shed keeps it at least this warm: the coldest is now.
      low: { cellC: 9.6, i: 0, socPct: 36, w: 1582 },
      disFree: true,
    });
    // Without a reading in the shed: no forecast, still what it does now.
    expect(
      c.svc.coldStatus({ coldC: 10, coldW: 1600, chargeW: 2400 }).map
    ).toMatchObject({ now: { cellC: 9.6, w: 1582 }, low: null });
  });

  it('0.3.3: keeps tomorrow’s forecast in the morning and the real prices once published', async () => {
    const { s, base } = world();
    // Saturday 05-12 10:30 local; tomorrow = 06-12, 00:00 local = 05-12 23:00Z.
    let clock = Date.parse('2026-12-05T09:30:00Z');
    const SUN = Date.parse('2026-12-05T23:00:00Z');
    let published = false;
    let dapAsked = 0;
    const hourly: DapSlot[] = Array.from({ length: 48 }, (_, i) => ({
      time: new Date(
        Date.parse('2026-12-05T00:00:00Z') + i * 3_600_000
      ).toISOString(),
      importPrice: 0.4,
      isForecast: Date.parse('2026-12-05T00:00:00Z') + i * 3_600_000 >= SUN,
    }));
    const s2 = new ShadowService({
      ...base,
      now: () => clock,
      energy: () => ({
        getDynamicElectricityUserCosts: async () => FORMULA,
        getDynamicElectricityPrices: async (date: string) => {
          if (date === '2026-12-05') return energyDay(DAY0, () => 0.2);
          if (date === '2026-12-06' && published) {
            return energyDay(SUN, i => (i < 4 ? 0.1 : 0.25));
          }
          throw Object.assign(new Error('NotFoundError'), { statusCode: 500 });
        },
      }),
      dapPrices: async () => {
        dapAsked++;
        return dap(hourly, 60);
      },
    });
    const all0 = () =>
      s
        .readContext(0, 2e9)
        .filter(r => r.source === 'ems:prices')
        .map(r => ({ key: r.key, ...JSON.parse(r.value!) }));
    // 0.6.9: today's prices are kept too, when that was missed yesterday.
    const rows = () => all0().filter(r => r.date !== '2026-12-05');

    await s2.runOnce();
    expect(s2.status().lastError).toBeNull();
    expect(all0().filter(r => r.date === '2026-12-05')).toMatchObject([
      { key: 'actual', prices: expect.any(Array) },
    ]);
    expect(dapAsked).toBe(1);
    const fc = rows();
    expect(fc.map(r => [r.key, r.date])).toEqual([['forecast', '2026-12-06']]);
    expect(fc[0]).toMatchObject({
      key: 'forecast',
      date: '2026-12-06',
      forecast: 96,
    });
    expect(fc[0].prices).toHaveLength(96);
    expect(fc[0].prices[0]).toBe(0.4);
    // Again the same morning: not twice.
    clock += 5 * 60_000;
    await s2.runOnce();
    expect(dapAsked).toBe(1);
    // 14:00: Homey Energie has tomorrow; the real prices are kept once.
    published = true;
    clock = Date.parse('2026-12-05T13:00:00Z');
    await s2.runOnce();
    await s2.runOnce();
    const all = rows().filter(r => r.date === '2026-12-06');
    expect(all.map(r => r.key)).toEqual(['forecast', 'actual']);
    expect(all[1].date).toBe('2026-12-06');
    expect(all[1].prices[0]).toBe(
      Math.round((0.1081 + 0.1) * 1.21 * 1e4) / 1e4
    );
    expect(all[1].prices[4]).toBe(
      Math.round((0.1081 + 0.25) * 1.21 * 1e4) / 1e4
    );
    // 0.4.22: the market prices of the same quarters.
    expect(all[1].spots).toHaveLength(96);
    expect(all[1].spots[0]).toBe(0.1);
    expect(all[1].spots[4]).toBe(0.25);
    expect(dapAsked).toBe(1);
  });

  // 0.7.2: only after a plan: somebody new waits a day or more for his first
  // one, and those days had no euros when they were worked out again.
  it.each([
    ['no plan yet', 40, 'shadow'],
    ['Off', 192, 'off'],
  ])('keeps the real prices as well without a plan: %s', async (_, n, mode) => {
    const { s, base } = world(n);
    let clock = Date.parse('2026-12-05T09:30:00Z');
    const SUN = Date.parse('2026-12-05T23:00:00Z');
    let published = false;
    let down = false;
    const settings = new Map<string, unknown>([
      ['roles', ROLES],
      ['emsMode', mode],
    ]);
    const svc = new ShadowService({
      ...base,
      settings: () => ({ get: (k: string) => settings.get(k) }),
      now: () => clock,
      energy: () => ({
        getDynamicElectricityUserCosts: async () => FORMULA,
        getDynamicElectricityPrices: async (date: string) => {
          if (down) throw new Error('HTTP 503');
          if (date === '2026-12-05') return energyDay(DAY0, () => 0.2);
          if (date === '2026-12-06' && published) {
            return energyDay(SUN, i => (i < 4 ? 0.1 : 0.25));
          }
          throw Object.assign(new Error('NotFoundError'), { statusCode: 500 });
        },
      }),
      dapPrices: async () => null,
    });
    const kept = () =>
      s
        .readContext(0, 2e9)
        .filter(r => r.source === 'ems:prices')
        .map(
          r =>
            [r.key, ...Object.values(JSON.parse(r.value!) as object)] as [
              string,
              string,
              number,
              number[],
            ]
        );
    const dates = () => kept().map(r => `${r[0]} ${r[1]}`);
    await svc.runOnce();
    expect(svc.status().plan ?? null).toBeNull();
    expect(dates()).toEqual(['actual 2026-12-05']);
    published = true;
    for (let i = 0; i < 3; i++) {
      clock = Date.parse('2026-12-05T13:00:00Z') + i * 300_000;
      await svc.runOnce();
    }
    down = true;
    clock += 300_000;
    await svc.runOnce();
    expect(dates()).toEqual(['actual 2026-12-05', 'actual 2026-12-06']);
    expect(kept()[1]![3][4]).toBe(
      Math.round((0.1081 + 0.25) * 1.21 * 1e4) / 1e4
    );
  });

  it('0.3.3: a failed forecast read is a note, not an error, and not retried that day', async () => {
    const { base } = world();
    let asked = 0;
    const s2 = new ShadowService({
      ...base,
      now: () => Date.parse('2026-12-05T10:00:00Z'),
      energy: () => ({
        getDynamicElectricityUserCosts: async () => FORMULA,
        getDynamicElectricityPrices: async (date: string) => {
          if (date === '2026-12-05') return energyDay(DAY0, () => 0.2);
          throw new Error('NotFoundError');
        },
      }),
      dapPrices: async () => {
        asked++;
        throw new Error('App not found: com.gruijter.powerhour');
      },
    });
    await s2.runOnce();
    expect(s2.status().lastError).toBeNull();
    expect(s2.status().notes).toContain(
      'prijsvoorspelling niet gelezen: App not found: com.gruijter.powerhour'
    );
    await s2.runOnce();
    expect(asked).toBe(1);
    // 0.6.7: with Homey in English; the price source too.
    const en = new ShadowService({
      ...base,
      language: () => 'en',
      now: () => Date.parse('2026-12-05T10:00:00Z'),
      energy: () => ({
        getDynamicElectricityUserCosts: async () => null,
        getDynamicElectricityPrices: async (date: string) => {
          if (date === '2026-12-05') return energyDay(DAY0, () => 0.2);
          throw new Error('NotFoundError');
        },
      }),
      dapPrices: async () => {
        throw new Error('App not found: com.gruijter.powerhour');
      },
    });
    await en.runOnce();
    expect(en.status().notes).toContain(
      'price forecast not read: App not found: com.gruijter.powerhour'
    );
    expect(en.status().routes?.price).toMatch(
      /^Homey Energy \(\d+ min: \d+ quarter-hours until midnight, tomorrow not known yet; without a formula\)$/
    );
  });

  it('0.3.4 (phase B): works out yesterday in euros, from the app’s own records', async () => {
    const { s, service, base } = world();
    const soc = s.ensureSignal(signal(`${ID.bat}/measure_battery`), FRI);
    const price = s.ensureSignal(signal(`${ID.price}/meter_price_h0`), FRI);
    const rows: Aggregate[] = [];
    for (let slot = 0; slot < 96; slot++) {
      rows.push(
        agg(soc, FRI + slot * 900, 50),
        agg(price, FRI + slot * 900, slot < 24 ? 0.3 : 0.5)
      );
    }
    s.writeAggregates('quarter', rows);
    // The app planned that day (one run is enough to count the day).
    s.writeContext([
      {
        ts: FRI + 90,
        source: SHADOW_SOURCE,
        key: 'run',
        value: JSON.stringify({ a0: 'HOLD' }),
      },
    ]);
    await service.runOnce();
    expect(service.status().lastError).toBeNull();
    const evals = s
      .readContext(0, 2e9)
      .filter(r => r.source === 'ems:eval')
      .map(r => JSON.parse(r.value!));
    expect(evals).toHaveLength(1);
    const e = evals[0];
    expect(e).toMatchObject({
      v: 9, // EVAL_VERSION (0.6.9: the end charge at tomorrow's price)
      date: '2026-12-04',
      quarters: 96,
      planned: 1,
      prices: 'Power by the Hour (opgenomen)',
      socStart: 50,
      // 0.4.4: the house's use, the mean price, the reserve.
      houseKwh: Math.round(((96 * ((300 - 37) * 0.25)) / 1000) * 100) / 100,
      meanPrice: 0.45,
      reservePct: 30,
    });
    // The four ways are all there; without a battery the day costs the
    // house load (P1 300 + roof 0 − socket 37 = 263 W) × the prices.
    const houseKwh = ((300 - 37) * 0.25) / 1000;
    const none = 24 * houseKwh * 0.3 + 72 * houseKwh * 0.5;
    expect(e.none.cost).toBe(Math.round(none * 100) / 100);
    // The stored power: the socket only took its own use (37 W), nothing
    // left the battery, so there is no cost per kWh given.
    expect(e.store).toMatchObject({ outKwh: 0, costPerKwh: null });
    // 0.4.27: all of the difference is the battery's own use.
    expect(e.split).toMatchObject({ standby: 0.4, loss: 0, shift: 0, sun: 0 });
    // 0.7.0: 37 W for 24 hours, at € 0.45 on average.
    expect(e.split.kwh).toMatchObject({ standbyKwh: 0.888, lossKwh: 0 });
    // 0.4.27: in the report, the last days together.
    const report = shadowReport(s, ROLES, NOW + 60_000, AMS, null);
    expect(report.recent!.d7).toBeNull(); // one quarter planned: not whole
    // 0.4.27: the profile per hour, and the nights by date.
    const st = service.status();
    expect(st.profile!.last).toEqual({
      date: '2026-12-04',
      load: Array<number>(24).fill(263),
    });
    expect(st.usage!.perDay.map(d => [d.date, d.baseW, d.gap])).toEqual([
      ['2026-12-04', 263, undefined],
    ]);
    expect(st.usage!.yesterday!.date).toBe('2026-12-04');
    expect(typeof e.actual.net).toBe('number');
    expect(e.scripts).toBeUndefined();
    expect(typeof e.app.net).toBe('number');
    expect(typeof e.self.net).toBe('number');
    expect(e.measured.cost).toBe(
      Math.round((24 * 0.075 * 0.3 + 72 * 0.075 * 0.5) * 100) / 100
    );
    // Done once: half an hour later it is not done again.
    const later = new ShadowService({ ...base, now: () => NOW + 31 * 60_000 });
    await later.runOnce();
    expect(
      s.readContext(0, 2e9).filter(r => r.source === 'ems:eval')
    ).toHaveLength(1);
  });

  it('0.5.4: yesterday with its moments; a row of before once more', async () => {
    const { s, service, base } = world();
    const soc = s.ensureSignal(signal(`${ID.bat}/measure_battery`), FRI);
    const price = s.ensureSignal(signal(`${ID.price}/meter_price_h0`), FRI);
    const rows: Aggregate[] = [];
    for (let slot = 0; slot < 96; slot++) {
      rows.push(
        agg(soc, FRI + slot * 900, 50),
        agg(price, FRI + slot * 900, slot < 24 ? 0.3 : 0.5)
      );
    }
    s.writeAggregates('quarter', rows);
    s.writeContext([
      {
        ts: FRI + 90,
        source: SHADOW_SOURCE,
        key: 'run',
        value: JSON.stringify({ a0: 'HOLD' }),
      },
    ]);
    const evals = () =>
      s
        .readContext(0, 2e9)
        .filter(r => r.source === 'ems:eval')
        .map(r => JSON.parse(r.value!) as Record<string, unknown>);
    await service.runOnce();
    // The battery only kept itself on: nothing worth a moment.
    expect(evals()).toHaveLength(1);
    expect(evals()[0]!.moments).toEqual([]);
    // A row of 0.5.3 (no moments) after it: yesterday is worked out once
    // more, so the card "Gisteren" has its moments the same day.
    const old = { ...evals()[0]! };
    delete old.moments;
    s.writeContext([
      {
        ts: Math.floor(NOW / 1000) + 120,
        source: 'ems:eval',
        key: 'day',
        value: JSON.stringify(old),
      },
    ]);
    await new ShadowService({
      ...base,
      now: () => NOW + 31 * 60_000,
    }).runOnce();
    expect(evals()).toHaveLength(3);
    expect(evals()[2]).toMatchObject({ date: '2026-12-04', moments: [] });
    // Then it is done.
    await new ShadowService({
      ...base,
      now: () => NOW + 62 * 60_000,
    }).runOnce();
    expect(evals()).toHaveLength(3);
  });

  it('0.4.27: works out the last days under every strategy, one per run', async () => {
    const { s, base } = world();
    const sig = (key: string) => s.ensureSignal(signal(key), FRI);
    const ids = {
      soc: sig(`${ID.bat}/measure_battery`),
      price: sig(`${ID.price}/meter_price_h0`),
      p1: sig(`${ID.p1}/measure_power`),
      pv: sig(`${ID.pv}/measure_power`),
      sock: sig(`${ID.sock}/measure_power`),
    };
    // Thursday 03-12 and Friday 04-12: cheap nights, 263 W in the house.
    const rows: Aggregate[] = [];
    for (let i = -96; i < 96; i++) {
      const ts = FRI + i * 900;
      rows.push(
        agg(ids.soc, ts, 50),
        agg(ids.price, ts, (i + 96) % 96 < 24 ? 0.2 : 0.6),
        agg(ids.p1, ts, 300),
        agg(ids.pv, ts, 0),
        agg(ids.sock, ts, 37)
      );
    }
    s.writeAggregates('quarter', rows);
    const kept = (): Array<{ date: string; key: string }> =>
      s
        .readContextFor(['ems:strat'], 0, 2e9, 'day')
        .map(r => JSON.parse(r.value!) as { date: string; key: string });
    let now = NOW;
    const settings = new Map<string, unknown>([['roles', ROLES]]);
    const make = (): ShadowService =>
      new ShadowService({
        ...base,
        now: () => now,
        settings: () => ({ get: (k: string) => settings.get(k) }),
      });
    const svc = make();
    // 0.4.29: not in the first run after the start.
    await svc.runOnce();
    expect(kept()).toEqual([]);
    expect(svc.status().strategies).toMatchObject({
      dates: [],
      todo: 7,
      redo: false,
      missing: [],
    });
    now = NOW + 300_000;
    await svc.runOnce();
    // Yesterday first; the other days wait for the next runs.
    expect(kept().map(d => d.date)).toEqual(['2026-12-04']);
    expect(svc.status().strategies).toMatchObject({
      dates: ['2026-12-04'],
      todo: 6,
      redo: false,
      missing: [],
      reservePct: 30,
      tradeW: 800,
      tradeWarn: false,
    });
    for (let i = 2; i <= 8; i++) {
      now = NOW + i * 300_000;
      await svc.runOnce();
    }
    // Two days have meters and prices; the other five cannot be worked out.
    expect(kept().map(d => d.date)).toEqual(['2026-12-04', '2026-12-03']);
    const v = svc.status().strategies!;
    expect(v.dates).toEqual(['2026-12-03', '2026-12-04']);
    expect(v.todo).toBe(0);
    // 0.4.28: which, and why: nothing of the battery was recorded.
    expect(v.missing.map(m => [m.date, m.why])).toEqual(
      ['11-28', '11-29', '11-30', '12-01', '12-02'].map(x => [
        `2026-${x}`,
        'charge',
      ])
    );
    const eur = (id: string): number => v.ways.find(w => w.id === id)!.eur;
    expect(eur('ems')).toBeLessThan(eur('none'));
    expect(eur('ems')).toBeLessThanOrEqual(eur('self'));
    const sums = v.ways.map(w => w.eur);
    expect(sums).toEqual([...sums].sort((a, b) => a - b));
    // A restart reads them back instead of working them out again.
    const again = make();
    await again.runOnce();
    expect(kept()).toHaveLength(2);
    expect(again.status().strategies!.dates).toHaveLength(2);
    // Another reserve: another sum, so the days are done again.
    settings.set('planSettings', { reservePct: 10 });
    await again.runOnce();
    // 0.4.28: the card says that it is for the changed setting.
    expect(again.status().strategies).toMatchObject({
      dates: ['2026-12-04'],
      reservePct: 10,
      redo: true,
    });
    const left = again.status().strategies!.todo;
    for (let i = 0; i < left; i++) {
      now += 300_000;
      await again.runOnce();
    }
    expect(again.status().strategies).toMatchObject({
      dates: ['2026-12-03', '2026-12-04'],
      todo: 0,
      redo: false,
    });
  });

  it('0.5.7 (memory): pauses between the plans of a past day, and the same days are kept', async () => {
    // The same two days as above, once without and once with the means to
    // give memory back.
    const run = async (
      withBreath: boolean
    ): Promise<{ kept: string[]; view: unknown; perRun: number[] }> => {
      const { s, base } = world();
      const sig = (key: string) => s.ensureSignal(signal(key), FRI);
      const ids = {
        soc: sig(`${ID.bat}/measure_battery`),
        price: sig(`${ID.price}/meter_price_h0`),
        p1: sig(`${ID.p1}/measure_power`),
        pv: sig(`${ID.pv}/measure_power`),
        sock: sig(`${ID.sock}/measure_power`),
      };
      const rows: Aggregate[] = [];
      for (let i = -96; i < 96; i++) {
        const ts = FRI + i * 900;
        rows.push(
          agg(ids.soc, ts, 50),
          agg(ids.price, ts, (i + 96) % 96 < 24 ? 0.2 : 0.6),
          agg(ids.p1, ts, 300),
          agg(ids.pv, ts, i > 40 && i < 60 ? 900 : 0),
          agg(ids.sock, ts, 37)
        );
      }
      s.writeAggregates('quarter', rows);
      let now = NOW;
      let breaths = 0;
      const svc = new ShadowService({
        ...base,
        now: () => now,
        ...(withBreath
          ? {
              breath: async () => {
                breaths += 1;
                // A real wait, as the app's: other work may run meanwhile.
                await new Promise<void>(resolve => setTimeout(resolve, 1));
              },
            }
          : {}),
      });
      const perRun: number[] = [];
      for (let i = 0; i <= 4; i++) {
        now = NOW + i * 300_000;
        const before = breaths;
        await svc.runOnce();
        expect(svc.status().lastError).toBeNull();
        perRun.push(breaths - before);
      }
      return {
        kept: s.readContextFor(['ems:strat'], 0, 2e9, 'day').map(r => r.value!),
        view: svc.status().strategies,
        perRun,
      };
    };
    const plain = await run(false);
    const paused = await run(true);
    expect(plain.perRun).toEqual([0, 0, 0, 0, 0]);
    // The first run learns (three pauses) and skips the strategies;
    // a run that works out a day pauses before its plans and after each of
    // the four; a run with a day that cannot be worked out pauses nowhere.
    expect(paused.perRun).toEqual([3, 5, 5, 0, 0]);
    // What is kept and shown is the same, to the letter.
    expect(plain.kept).toHaveLength(2);
    expect(paused.kept).toEqual(plain.kept);
    expect(JSON.stringify(paused.view)).toBe(JSON.stringify(plain.view));
  });

  it('a day kept with the trade power of 0.4.29 stays valid with the default', async () => {
    // The owner: a shared group and his own 1 100 W (kept by keepOldDefaults).
    // 0.4.29 and 0.5.0 before this setting sold at the discharge power, at most 800 W
    // on a shared group; now at "Vermogen bij handelen", default 800 W.
    const { s, base } = world();
    const settings = new Map<string, unknown>([
      ['roles', ROLES],
      ['planSettings', { dischargeW: 1100 }],
      ['emsGroup', { shared: true, amps: 16, plugs: [] }],
    ]);
    const values = readPlanSettings({ dischargeW: 1100 }).values;
    const config = plannerConfig(values);
    const model = {
      ...config.battery,
      reserveSoc: config.noodSoc,
      coldC: values.coldC as number,
      coldW: values.coldW as number,
      chgTop: config.chgTop ?? [],
    };
    // As 0.4.29 made the key: tradePower(1 100, shared) = 800.
    const old = strategyKey(model, config, Math.min(1100, 800), null);
    const day = {
      v: STRAT_VERSION,
      date: '2026-12-04',
      key: old,
      quarters: 96,
      eur: { ems: 1, self: 2, self_charge: 3, trade: 0.5, none: 4, real: null },
      ownEur: 0,
    };
    s.writeContext([
      {
        ts: Math.round(NOW / 1000) - 3600,
        source: 'ems:strat',
        key: 'day',
        value: JSON.stringify(day),
      },
    ]);
    const svc = new ShadowService({
      ...base,
      settings: () => ({ get: (k: string) => settings.get(k) }),
    });
    await svc.runOnce();
    expect(svc.status().strategies).toMatchObject({
      dates: ['2026-12-04'],
      redo: false,
      tradeW: 800,
      tradeWarn: false,
    });
    expect(svc.status().strategies!.ways.find(w => w.id === 'trade')?.eur).toBe(
      0.5
    );
    // Another power: another key, so the day is not used as it was; above
    // 800 W on a shared group the card warns.
    settings.set('planSettings', { dischargeW: 1100, tradeW: 1100 });
    await svc.runOnce();
    expect(svc.status().strategies).toMatchObject({
      dates: [],
      tradeW: 1100,
      tradeWarn: true,
    });
  });

  it('0.4.28: a day worked out after all does not keep its old reason', async () => {
    const { s, base } = world();
    const THU = FRI - 86400;
    const fill = (key: string, v: number, days = [THU, FRI]): void => {
      const id = s.ensureSignal(signal(key), THU);
      for (const d of days) {
        s.writeAggregates(
          'quarter',
          Array.from({ length: 96 }, (_, i) => agg(id, d + i * 900, v))
        );
      }
    };
    fill(`${ID.price}/meter_price_h0`, 0.3);
    fill(`${ID.p1}/measure_power`, 300);
    fill(`${ID.pv}/measure_power`, 0);
    fill(`${ID.sock}/measure_power`, 37);
    // Nothing of the battery on Thursday yet.
    const SOC = `${ID.bat}/measure_battery`;
    fill(SOC, 50, [FRI]);
    let now = NOW;
    const settings = new Map<string, unknown>([['roles', ROLES]]);
    const svc = new ShadowService({
      ...base,
      now: () => now,
      settings: () => ({ get: (k: string) => settings.get(k) }),
    });
    const run = async (at: number) => {
      now = at;
      await svc.runOnce();
      const v = svc.status().strategies!;
      const why = v.missing.find(m => m.date === '2026-12-03')?.why;
      return { dates: v.dates, why, redo: v.redo };
    };
    await run(NOW - 300_000); // 0.4.29: the first run leaves it
    await run(NOW);
    expect(await run(NOW + 300_000)).toEqual({
      dates: ['2026-12-04'],
      why: 'charge',
      redo: false,
    });
    fill(SOC, 50, [THU]);
    expect(await run(NOW + 6.5 * 3_600_000)).toEqual({
      dates: ['2026-12-03', '2026-12-04'],
      why: undefined,
      redo: false,
    });
    // Another reserve: Friday first, Thursday waits for its turn.
    settings.set('planSettings', { reservePct: 10 });
    expect(await run(NOW + 6.6 * 3_600_000)).toEqual({
      dates: ['2026-12-04'],
      why: undefined,
      redo: true,
    });
  });

  it('0.4.6: the plan summary and the day report, as chosen, once', async () => {
    const { s, base } = world();
    // The day of phase B, so that yesterday (Fri 04-12) is worked out.
    const soc = s.ensureSignal(signal(`${ID.bat}/measure_battery`), FRI);
    const price = s.ensureSignal(signal(`${ID.price}/meter_price_h0`), FRI);
    const rows: Aggregate[] = [];
    for (let slot = 0; slot < 96; slot++) {
      rows.push(
        agg(soc, FRI + slot * 900, 50),
        agg(price, FRI + slot * 900, slot < 24 ? 0.3 : 0.5)
      );
    }
    s.writeAggregates('quarter', rows);
    s.writeContext([
      {
        ts: FRI + 90,
        source: SHADOW_SOURCE,
        key: 'run',
        value: JSON.stringify({ a0: 'HOLD' }),
      },
    ]);
    const settings = new Map<string, unknown>([['roles', ROLES]]);
    const sent: [string, string][] = [];
    const deps = {
      ...base,
      settings: () => ({ get: (k: string) => settings.get(k) }),
      message: async (kind: string, text: string) =>
        void sent.push([kind, text]),
    };
    // The defaults: no plan summary, the day report from 07:00; at 00:25
    // nothing is due yet, and nothing is kept as sent.
    await new ShadowService(deps).runOnce();
    expect(sent).toEqual([]);
    expect(s.getMeta(SENT_META)).toBeNull();
    // Chosen: the plan at 00:00 and the report from 00:00.
    settings.set('notifySettings', {
      kinds: { plan: { timeline: true, flow: false } },
      planHours: [0],
      reportHour: 0,
    });
    await new ShadowService({ ...deps, now: () => NOW + 60_000 }).runOnce();
    expect(sent.map(m => m[0])).toEqual(['plan', 'day']);
    expect(sent[0]![1]).toMatch(/^00:26 – De accu is 36 % vol/);
    expect(sent[0]![1]).toMatch(
      /De app rekent mee, maar stuurt de accu niet \(Schaduw\)\.$/
    );
    expect(sent[1]![1]).toMatch(
      new RegExp(
        String.raw`^Gisteren \(vrijdag 04-12\) kostte je stroom gemiddeld € 0,\d{3} per kWh, over `
      )
    );
    // A few minutes later (a restart, say): not again.
    await new ShadowService({ ...deps, now: () => NOW + 4 * 60_000 }).runOnce();
    expect(sent).toHaveLength(2);
    expect(JSON.parse(s.getMeta(SENT_META)!)).toMatchObject({
      plan: '2026-12-05 00',
      day: '2026-12-05',
      planHm: '00:26',
    });
    // 0.4.28: another plan in the message of yesterday evening.
    s.setMeta(
      SENT_META,
      JSON.stringify({
        ...(JSON.parse(s.getMeta(SENT_META)!) as object),
        plan: '2026-12-04 20',
        planHm: '20:01',
        planBlocks: '04-12 20:00-00:00 SELF 50% · 05-12 00:00-00:00 D100 10%',
      })
    );
    await new ShadowService({ ...deps, now: () => NOW + 4 * 60_000 }).runOnce();
    expect(sent).toHaveLength(3);
    expect(sent[2]![1]).toContain(
      ' Het plan is aangepast sinds het bericht van gisteren om 20:01. '
    );
  });

  it('P20: a group plug that stops reporting and a new plug: one message each', async () => {
    const { base } = world();
    const settings = new Map<string, unknown>([
      ['roles', ROLES],
      ['emsGroup', { shared: true, amps: 16, plugs: ['wm'], intervene: false }],
    ]);
    let now = NOW;
    let wmOn = true;
    let extra: DeviceSnapshot[] = [];
    const msgs: Array<[string, string]> = [];
    const svc = new ShadowService({
      ...base,
      now: () => now,
      settings: () => ({
        get: (k: string) => settings.get(k),
        set: (k: string, v: unknown) => void settings.set(k, v),
      }),
      devices: async () => [
        ...devices(now),
        {
          ...dev('wm', 'Wasmachine', 'homey:app:x:plug', {
            measure_power: {
              value: 0,
              lastUpdated: new Date(NOW).toISOString(),
            },
          }),
          available: wmOn,
        },
        ...extra,
      ],
      message: async (kind, text) => void msgs.push([kind, text]),
    });
    const ours = () => msgs.filter(m => m[0] === 'stale' || m[0] === 'newplug');
    // The first run: the plugs of now are known, nothing is new.
    await svc.runOnce();
    expect(ours()).toEqual([]);
    expect(svc.status().staleDevices).toBeUndefined();
    // Unavailable: not yet after a few minutes, told after an hour, once.
    wmOn = false;
    now = NOW + 5 * 60_000;
    await svc.runOnce();
    expect(ours()).toEqual([]);
    now = NOW + 66 * 60_000;
    await svc.runOnce();
    now = NOW + 71 * 60_000;
    await svc.runOnce();
    expect(ours().map(m => m[0])).toEqual(['stale']);
    expect(ours()[0]![1]).toContain('Wasmachine meet sinds ');
    expect(svc.status().staleDevices).toMatchObject([
      { id: 'wm', why: 'unavailable', important: true },
    ]);
    // A new plug in Homey: one message, and it may replace the washer.
    extra = [
      dev('new', 'Wasmachine 2', 'homey:app:x:plug', {
        measure_power: { value: 0 },
      }),
    ];
    now = NOW + 76 * 60_000;
    await svc.runOnce();
    now = NOW + 81 * 60_000;
    await svc.runOnce();
    expect(ours().map(m => m[0])).toEqual(['stale', 'newplug']);
    expect(ours()[1]![1]).toContain('Nieuwe stekker in Homey: Wasmachine 2.');
    expect(svc.status().plugHints).toEqual([
      { id: 'new', oldId: 'wm', oldName: 'Wasmachine' },
    ]);
    // Back again: the list from the run before does not stay.
    wmOn = true;
    now = NOW + 86 * 60_000;
    await svc.runOnce();
    expect(svc.status().staleDevices).toBeUndefined();
    svc.stop();
  });

  it('0.4.6: with messages, the steering says what kind it is', async () => {
    const { base } = world();
    const settings = new Map<string, unknown>([
      [
        'roles',
        {
          ...ROLES,
          current: {
            ...ROLES.current,
            ems_switch: [{ deviceId: 'ems', capability: 'onoff' }],
          },
        },
      ],
      ['emsMode', 'live'],
      // 0.7.2: no open question of Live (`live-needs.ts`).
      ['emsGroup', { shared: false }],
      ['emsMains', '1x35'],
    ]);
    const kinds: string[] = [];
    const svc = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) => settings.get(k),
        set: (k: string, v: unknown) => void settings.set(k, v),
      }),
      devices: async () => [
        ...devices(NOW),
        dev('ems', 'EMS', 'homey:app:virtual:x', { onoff: { value: true } }),
      ],
      battery: () => ({
        id: ID.bat,
        mode: () => 'device',
        targetPower: () => 0,
        apply: async () => ({ ok: true, ms: 5 }),
      }),
      message: async kind => void kinds.push(kind),
    });
    // The scripts' switch is on: live refused, which is a problem.
    await svc.runOnce();
    expect(settings.get('emsMode')).toBe('shadow');
    expect(kinds).toEqual(['problem']);
    svc.stop();
  });

  it('0.3.4 (phase B): says why a day cannot be worked out', async () => {
    const { s, service, base } = world();
    s.writeContext([
      {
        ts: FRI + 90,
        source: SHADOW_SOURCE,
        key: 'run',
        value: JSON.stringify({ a0: 'SELF' }),
      },
    ]);
    await service.runOnce();
    // No recorded price and no Homey Energie in this world: no prices.
    expect(service.status().notes).toContain(
      'vergelijking per dag: 2026-12-04: geen prijzen (niet bewaard, niet in Homey Energie en geen opgenomen stroomprijs)'
    );
    // 0.6.7: with Homey in English.
    const en = new ShadowService({ ...base, language: () => 'en' });
    await en.runOnce();
    expect(en.status().notes).toContain(
      'comparison per day: 2026-12-04: no prices (not kept, not in Homey Energy and no recorded electricity price)'
    );
    expect(s.readContext(0, 2e9).filter(r => r.source === 'ems:eval')).toEqual(
      []
    );
  });

  it('0.4.19: what the battery did per quarter comes from the meters, for the comparison', async () => {
    const { s, service } = world();
    await service.runOnce(); // a run at 00:25 → quarter 00:15
    // Yesterday (04-12): socket 37 W, house 263 W from the grid, 50 %:
    // standing still while the house takes from the grid = hold.
    const actual = service.status().actual ?? [];
    expect(actual.length).toBe(96);
    expect(new Set(actual.map(a => a[1]))).toEqual(new Set(['HOLD']));
    // A write event changes nothing: the meters say what happened.
    const q = Math.floor(NOW / 1000) - (Math.floor(NOW / 1000) % 900);
    s.writeEvent({
      ts: q - 1800,
      kind: 'write',
      text: 'battery_control(charge, 1800W): ok in 3200 ms',
    });
    const report = shadowReport(
      s,
      ROLES,
      NOW + 60_000,
      AMS,
      null,
      3,
      undefined,
      [[q, 'SELF']]
    );
    expect(report.compare[0]?.quarters).toBe(1);
    const plan = service.status().last!.a0;
    expect(report.compare[0]?.same).toBe(plan === 'SELF' ? 1 : 0);
  });

  it('reports what is missing instead of failing', async () => {
    const { service } = world();
    const empty = new SqliteStorage(sqlite, null);
    const s2 = new ShadowService({
      ...(
        service as unknown as {
          deps: ConstructorParameters<typeof ShadowService>[0];
        }
      ).deps,
      storage: () => empty,
    });
    expect(await s2.runOnce()).toBeNull();
    expect(s2.status().lastError).toMatch(/volledige dag/);
  });

  it('feeds the Data page: comparison and forecast against measured', async () => {
    const { s, service } = world();
    await service.runOnce();
    // The mode is a text value: the recorder keeps it in the context table.
    s.writeContext([
      {
        ts: NOW / 1000 - 600,
        source: `device:${ID.bat}`,
        key: 'target_power_mode',
        value: 'device',
      },
    ]);
    s.ensureSignal(signal(`${ID.bat}/battery_last_update`), FRI);
    const q = Math.floor(NOW / 1000) - (Math.floor(NOW / 1000) % 900);
    const report = shadowReport(
      s,
      ROLES,
      NOW + 60_000,
      AMS,
      ID.bat,
      3,
      undefined,
      [[q, 'SELF']]
    );
    expect(report.compare[0]?.quarters).toBe(1);
    expect(report.forecast[0]?.date).toBe('2026-12-05');
    expect(report.forecast[0]?.measuredAcKwh).toBeNull(); // day not over
  });
  it('0.4.29: lamps are listed and counted as use, the plan stays the same', async () => {
    const { s, base } = world();
    const plain = await new ShadowService(base).runOnce();
    const at = s.ensureSignal(
      { ...signal('hal/lamp_w'), deviceName: 'Hal' },
      FRI
    );
    s.writeAggregates(
      'quarter',
      Array.from({ length: 96 }, (_, k) => agg(at, FRI + k * 900, 6))
    );
    const lamp = dev('hal', 'Hal', 'homey:app:x:lamp', {
      onoff: { value: true },
    });
    const run = async (lamps: unknown) => {
      const svc = new ShadowService({
        ...base,
        settings: () => ({
          get: (k: string) =>
            k === 'roles' ? ROLES : k === 'lamps' ? lamps : undefined,
        }),
        devices: async () => [
          ...devices(NOW),
          { ...lamp, className: 'light', energyW: 4, energyKeys: ['W'] },
        ],
      });
      const plan = await svc.runOnce();
      expect(svc.status().lastError).toBeNull();
      return { plan, svc };
    };
    const filled = await run({ devices: { hal: { w: 6 } } });
    const empty = await run(undefined);
    expect(filled.plan).toEqual(plain);
    expect(empty.plan).toEqual(plain);
    const st = filled.svc.status();
    expect(st.lamps).toEqual({
      list: [{ id: 'hal', name: 'Hal', homeyW: 4 }],
      energyKeys: ['W'],
      bothSet: 0,
    });
    // Not a plug: nothing for the group, the advice or the reasons.
    expect(st.appliances).toEqual([]);
    expect(st.reasons).toEqual(empty.svc.status().reasons);
    expect(st.profile).toEqual(empty.svc.status().profile);
    expect(st.usage!.basePlugs).toEqual([{ name: 'Hal', w: 6, est: true }]);
    expect(st.usage!.baseRestW).toBe(empty.svc.status().usage!.baseRestW! - 6);
    expect(empty.svc.status().usage!.basePlugs).toEqual([]);
  });

  it('0.4.29: looks for peaks after midnight; today only when asked', async () => {
    const { s, base } = world();
    const names: unknown[] = [];
    const service = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) =>
          k === 'roles' ? ROLES : k === 'peakNames' ? names : undefined,
      }),
    });
    for (let t = FRI; t < FRI + 86_400; t += 60) {
      const minute = (t - FRI) / 60;
      const w =
        300 + (minute % 3) + (minute >= 1080 && minute < 1085 ? 2000 : 0);
      const id = (k: string) =>
        s.ensureSignal(signal(`${k}/measure_power`), FRI);
      const rows = [{ signalId: id(ID.p1), ts: t, value: w }];
      if (t % 900 === 0) {
        rows.push({ signalId: id(ID.pv), ts: t, value: 0 });
        rows.push({ signalId: id(ID.sock), ts: t, value: 37 });
      }
      s.writeMinute({ ts: t, ok: 1, failed: 0 }, rows);
    }
    expect(service.unknownPeaks()).toBeNull();
    expect(service.usageToday()).toBeNull();
    const sum = new Summarizer(s, () => AMS);
    while (sum.run(NOW / 1000).quarters > 0);
    await service.runOnce();
    expect(service.status().lastError).toBeNull();
    expect(service.unknownPeaks()).toMatchObject({
      days: 1,
      from: '2026-12-04',
      n: 1,
      groups: [{ w: 2250, minFrom: 5, minTo: 5, hours: [18] }],
    });
    // 00:25: one whole quarter, without a value of the house.
    expect(service.usageToday()).toBeNull();
    // The user knows what it is: at once on the card, after the next run in
    // the use per device; the plan stays the same.
    await service.runOnce();
    const plan = service.status().plan;
    const ref = service.unknownPeaks()!.groups[0]!.ref;
    names.push({ name: 'Waterkoker', ...ref });
    service.peakNamesChanged();
    expect(service.unknownPeaks()).toMatchObject({
      named: [{ name: 'Waterkoker', n: 1 }],
      groups: [],
    });
    const before = service.status().usage!;
    expect(before.yesterday!.plugs.some(p => p.peak)).toBe(false);
    await service.runOnce();
    expect(service.status().lastError).toBeNull();
    const after = service.status().usage!;
    expect(after.yesterday!.plugs).toContainEqual(
      expect.objectContaining({ name: 'Waterkoker', kwh: 0.19, peak: true })
    );
    expect(after.yesterday!.restKwh).toBeLessThan(before.yesterday!.restKwh);
    expect(after.baseW).toBe(before.baseW);
    expect(service.status().plan).toEqual(plan);
  });

  it('0.6.4: asks if a new plug is a peak with a name; never a hidden one', async () => {
    const PLUG = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const run = async (appliances: unknown, no?: string[]) => {
      const { s, base } = world();
      // Monday at noon a plug comes; the kettle was a peak every day before.
      const begin = FRI - 3.5 * 86_400;
      const plug = s.ensureSignal(signal(`${PLUG}/measure_power`), begin);
      for (let d = -14; d <= 0; d++) {
        const ts = FRI + d * 86_400;
        const p = ts + 28_800 < begin ? [[ts + 28_800, 3, 1950, 0.098]] : [];
        const date = new Date((ts + 43_200) * 1000).toISOString().slice(0, 10);
        s.writeContext([
          {
            ts,
            source: 'ems:peaks',
            key: 'day',
            value: JSON.stringify({ v: 1, date, p }),
          },
        ]);
      }
      for (const d of [1, 2]) {
        const q = begin + d * 86_400;
        s.writeAggregates('quarter', [{ ...agg(plug, q, 400), max: 2000 }]);
        for (let i = 0; i < 15; i++) {
          const value = i >= 4 && i < 7 ? 2000 : 0;
          s.writeMinute({ ts: q + i * 60, ok: 1, failed: 0 }, [
            { signalId: plug, ts: q + i * 60, value },
          ]);
        }
      }
      s.setMeta(META.quarterNext, String(FRI + 86_400));
      const name = { name: 'Waterkoker', w: 1950, minutes: 3 };
      const service = new ShadowService({
        ...base,
        settings: () => ({
          get: (k: string) =>
            k === 'roles'
              ? ROLES
              : k === 'peakNames'
                ? [{ ...name, ...(no ? { no } : {}) }]
                : k === 'appliances'
                  ? appliances
                  : undefined,
        }),
      });
      const plan = await service.runOnce();
      expect(service.status().lastError).toBeNull();
      return { plan, ask: service.unknownPeaks()!.ask };
    };
    const set = (x: object) => ({ devices: { [PLUG]: x } });
    const found = await run(undefined);
    expect(found.ask).toMatchObject({
      name: 'Waterkoker',
      plug: PLUG,
      since: FRI - 3.5 * 86_400,
      left: 0,
      w: 2000,
      minFrom: 3,
      minTo: 3,
    });
    expect((await run(set({ hidden: true }))).ask).toBeUndefined();
    expect((await run(set({ role: 'off' }))).ask).toBeUndefined();
    // After "Nee"; the plan is the same with and without the question.
    const said = await run(undefined, [PLUG]);
    expect(said.ask).toBeUndefined();
    expect(said.plan).toEqual(found.plan);
  });

  it('0.7.2: a plug that stopped: asks, and ends the name when it is back; the plan stays', async () => {
    const PLUG = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const DAY = 86_400;
    const STOP = FRI - 4 * DAY;
    const AT = 8 * 3600;
    const run = async (
      own: Record<string, unknown> = {},
      /** The plug measures the kettle on this day too. */
      back?: number,
      over: Partial<ShadowDeps> = {}
    ) => {
      const { s, base } = world();
      const p1 = s.ensureSignal(signal(`${ID.p1}/measure_power`), FRI);
      const sock = s.ensureSignal(signal(`${ID.sock}/measure_power`), FRI);
      const pv = s.ensureSignal(signal(`${ID.pv}/measure_power`), FRI);
      const plug = s.ensureSignal(signal(`${PLUG}/measure_power`), FRI);
      for (let d = -40; d <= 0; d++) {
        const ts = FRI + d * DAY;
        const measured = (d >= -14 && ts < STOP) || ts === back;
        const p = ts >= STOP && !measured ? [[ts + AT, 3, 1950, 0.098]] : [];
        const date = new Date((ts + DAY / 2) * 1000).toISOString().slice(0, 10);
        s.writeContext([
          {
            ts,
            source: 'ems:peaks',
            key: 'day',
            value: JSON.stringify({ v: 1, date, p }),
          },
        ]);
        if (!measured) continue;
        const run2 = { min: 0, max: 2200, last: 0 };
        s.writeAggregates('day', [{ ...agg(plug, ts, 20), n: 1440, ...run2 }]);
        const q = ts + AT;
        s.writeAggregates('quarter', [
          { ...agg(plug, q, 440), ...run2 },
          { ...agg(p1, q, 427), max: 1987 },
          agg(sock, q, 37),
          agg(pv, q, 0),
        ]);
        for (let i = 0; i < 15; i++) {
          const on = i < 3 ? 1 : 0;
          s.writeMinute({ ts: q + i * 60, ok: 1, failed: 0 }, [
            // Nothing else is on: what no plug shows counts in a peak.
            { signalId: p1, ts: q + i * 60, value: 37 + on * (1949 + i) },
            { signalId: sock, ts: q + i * 60, value: 37 },
            { signalId: pv, ts: q + i * 60, value: 0 },
            { signalId: plug, ts: q + i * 60, value: on * 2200 },
          ]);
        }
      }
      s.setMeta(META.quarterNext, String(FRI + DAY));
      const own2 = new Map<string, unknown>([['roles', ROLES]]);
      for (const [k, v] of Object.entries(own)) own2.set(k, v);
      const service: ShadowService = new ShadowService({
        ...base,
        settings: () => ({
          get: (k: string) => own2.get(k),
          // As Homey does: who listens hears it at once.
          set: (k: string, v: unknown) => {
            own2.set(k, v);
            if (k === 'peakNames') service.peakNamesChanged();
          },
        }),
        ...over,
      });
      const kick = vi.spyOn(service, 'kick').mockImplementation(() => null);
      const plans = [];
      for (let i = 0; i < 4; i++) plans.push(await service.runOnce());
      expect(service.status().lastError).toBeNull();
      const lost = service.unknownPeaks()!.lost;
      return { service, plan: plans[3], lost, kick, get: () => own2 };
    };
    const found = await run();
    expect(found.lost).toMatchObject({
      plug: PLUG,
      since: STOP - DAY + AT + 900,
      looks: [{ w: 1950, minFrom: 3, minTo: 3 }],
      n: 5,
      days: 5,
      hours: [8],
    });
    expect(found.lost!.off).toBeUndefined();
    expect(found.lost!.hidden).toBeUndefined();
    // Homey has it, but not for this app: it may measure on, so that is said.
    const look = vi.fn(async () => new Map());
    const kept = await run({}, undefined, {
      sight: () => ({ known: id => (id === PLUG ? 'hidden' : null), look }),
    });
    expect(kept.lost).toEqual({ ...found.lost, hidden: true });
    expect(look).toHaveBeenLastCalledWith([PLUG]);
    expect(kept.plan).toEqual(found.plan);
    // Hidden, or not to be used: nothing is asked. The plan is the same.
    const set = (x: object) => ({
      appliances: { devices: { [PLUG]: x } },
    });
    const hidden = await run(set({ hidden: true }));
    expect(hidden.lost).toBeUndefined();
    expect(hidden.plan).toEqual(found.plan);
    expect((await run(set({ role: 'off' }))).lost).toBeUndefined();

    // "Ja" and the plug stays away: nothing changes by itself.
    const name = {
      name: 'Waterkoker',
      w: 1950,
      minutes: 3,
      lost: PLUG,
      from: found.lost!.since,
    };
    const yes = await run({ peakNames: [name] });
    expect(yes.lost).toBeUndefined();
    expect(yes.get().get('peakNames')).toEqual([name]);
    // It measures the kettle again on Friday: the name ends there. That is no
    // reason for another plan run; what the user changes is.
    const back = await run({ peakNames: [name] }, FRI);
    expect(back.get().get('peakNames')).toEqual([
      { ...name, until: FRI + AT, plug: PLUG },
    ]);
    expect(back.kick).not.toHaveBeenCalled();
    expect(back.plan).toEqual((await run({}, FRI)).plan);
    back.get().set('peakNames', []);
    back.service.peakNamesChanged();
    expect(back.kick).toHaveBeenCalledTimes(1);
  });

  it('0.4.27: unrecorded plugs by the ticks; a Power by the Hour copy is no plug', async () => {
    const { s, base } = world();
    const id = (c: string) => `${c.repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
    const [WM, AQ, COPY] = [id('1'), id('2'), id('3')];
    for (const x of [WM, COPY]) s.ensureSignal(signal(`${x}/measure_power`), 1);
    const power = { measure_power: { value: 5 } };
    const ticks: Record<string, unknown> = {};
    const svc = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) =>
          k === 'roles'
            ? ROLES
            : k === 'recSelection'
              ? { devices: ticks }
              : undefined,
      }),
      devices: async () => [
        ...devices(NOW),
        dev(WM, 'Wasmachine', 'homey:app:x:plug', power),
        dev(AQ, 'Aquarium', 'homey:app:x:plug', power),
        dev(COPY, 'Was PBTH', 'homey:app:com.gruijter.powerhour:power', power),
      ],
    });
    await svc.runOnce();
    const names = () => svc.status().appliancesUnrecorded!.map(p => p.name);
    // Recorded once, but not ticked now: shown again.
    expect(names()).toEqual(['Aquarium', 'Wasmachine']);
    expect(svc.status().appliances!.map(a => a.id)).toEqual([WM]);
    ticks[WM] = { name: 'Wasmachine', caps: ['measure_power'] };
    await svc.runOnce();
    expect(svc.status().appliancesUnrecorded).toEqual([
      { id: AQ, name: 'Aquarium' },
    ]);
    // 0.6.10: ticked, and a plan run before its first recorded minute: kept
    // apart, or the list of the group would lose it until the next run.
    const waiting = () => svc.status().appliancesWaiting ?? [];
    expect(waiting()).toEqual([]);
    ticks[AQ] = { name: 'Aquarium', caps: ['measure_power'] };
    ticks[COPY] = { name: 'Was PBTH', caps: ['measure_power'] };
    await svc.runOnce();
    expect(names()).toEqual([]);
    expect(svc.status().appliances!.map(a => a.id)).toEqual([WM]);
    expect(waiting()).toEqual([{ id: AQ, name: 'Aquarium' }]);
    s.ensureSignal(signal(`${AQ}/measure_power`), 1);
    await svc.runOnce();
    expect(waiting()).toEqual([]);
  });

  it('0.5.1: the own Smart Socket is a plug like any other; the own P1 meter is not', async () => {
    const { s, base } = world();
    const id = (c: string) => `${c.repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`;
    const [SOCK, SOCK2, METER] = [id('4'), id('5'), id('6')];
    for (const x of [SOCK, METER]) {
      s.ensureSignal(signal(`${x}/measure_power`), 1);
    }
    const power = { measure_power: { value: 455 } };
    const svc = new ShadowService({
      ...base,
      settings: () => ({
        get: (k: string) =>
          k === 'roles'
            ? ROLES
            : k === 'recSelection'
              ? { devices: {} }
              : undefined,
      }),
      devices: async () => [
        ...devices(NOW),
        dev(SOCK, 'Smart Socket', `${OWN}plug`, power),
        dev(SOCK2, 'Smart Socket 2', `${OWN}plug`, power),
        dev(METER, 'P1 meter', `${OWN}p1meter`, power),
      ],
    });
    await svc.runOnce();
    // Recorded: in Grootverbruikers, the plug list of the group and the use
    // per device; not recorded: offered to record.
    expect(svc.status().appliances!.map(a => a.id)).toEqual([SOCK]);
    expect(svc.status().appliancesUnrecorded).toEqual([
      { id: SOCK, name: 'Smart Socket' },
      { id: SOCK2, name: 'Smart Socket 2' },
    ]);
  });

  it('0.4.7: learns a dishwasher, advises a start once a day, and says why', async () => {
    const { s, base } = world();
    const DW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const TV = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const dw = s.ensureSignal(
      { ...signal(`${DW}/measure_power`), deviceName: 'Vaatwasser' },
      FRI - 14 * 86400
    );
    const tv = s.ensureSignal(
      { ...signal(`${TV}/measure_power`), deviceName: 'TV' },
      FRI - 14 * 86400
    );
    // Two Sundays at 13:15 local, as on the owner's Homey: ± 1,95 kWh in 88 minutes.
    const rows: Aggregate[] = [];
    for (const day of [FRI - 5 * 86400, FRI - 12 * 86400]) {
      const start = day + 13 * 3600 + 900;
      [0, 2200, 400, 200, 2400, 2000, 600, 0, 0, 0].forEach((w, k) =>
        rows.push(agg(dw, start + (k - 1) * 900, w))
      );
    }
    // The TV every evening 19:00–22:00 at 150 W.
    for (let d = 1; d <= 7; d++) {
      for (let q = 0; q < 12; q++) {
        rows.push(agg(tv, FRI - d * 86400 + 19 * 3600 + q * 900, 150));
      }
    }
    s.writeAggregates('quarter', rows);
    const plug = (id: string, name: string, className: string) => ({
      ...dev(id, name, 'homey:app:x:plug', { measure_power: { value: 0 } }),
      className,
    });
    const fired: string[] = [];
    const said: string[] = [];
    const messages: Array<[string, string]> = [];
    const svc = new ShadowService({
      ...base,
      devices: async () => [
        ...devices(NOW),
        plug(DW, 'Vaatwasser', 'dishwasher'),
        plug(TV, 'TV', 'tv'),
      ],
      applianceGood: (v, text) => {
        fired.push(v.name);
        said.push(text);
      },
      message: async (kind, text) => {
        messages.push([kind, text]);
      },
    });
    const plan = await svc.runOnce();
    const st = svc.status();
    expect(st.lastError).toBeNull();
    const v = st.appliances!.find(a => a.name === 'Vaatwasser')!;
    expect(v.role).toBe('shift');
    expect(v.learn).toMatchObject({ n: 2, quarters: 6, kwh: 1.95 });
    // The first 20 quarters cost € 0,20, the rest € 0,45: start now.
    expect(v.advice).toMatchObject({ startQ: 0, goodNow: true, cost: 0.39 });
    expect(st.appliances!.find(a => a.name === 'TV')!.role).toBe('fixed');
    expect(fired).toEqual(['Vaatwasser']);
    // The card at the moment itself; the message comes ahead of time.
    expect(messages.filter(m => m[0] === 'advice')).toEqual([]);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(
      new RegExp(
        String.raw`^Goed moment voor Vaatwasser: nu starten kost ± € 0,39`
      )
    );
    // One reason per block; charging says why. 0.6.9: per block as shown (the
    // charge that gets full is two), and the plan that steers has no such mark.
    expect(st.reasons).toHaveLength(st.plan!.blocks.length);
    expect(st.plan!.blocks.some(b => b.full)).toBe(true);
    expect(plan!.blocks.some(b => b.full)).toBe(false);
    expect(plan!.rows.some(r => r.f !== undefined)).toBe(false);
    expect(st.plan!.rows.map(({ f: _f, ...r }) => r)).toEqual(plan!.rows);
    expect(st.last!.blocks.split(' · ').some(b => / f$/.test(b))).toBe(true);
    const g = st.plan!.blocks.findIndex(b => b.a.startsWith('G'));
    expect(st.reasons![g]).toMatch(
      /^De accu laadt goedkoop, voor gemiddeld € 0,20 per kWh\. Het huis gebruikt die stroom later bij gemiddeld € 0,45/
    );
    // 0.4.28: it charges, so nothing to say about not charging.
    expect(st.noCharge).toBeNull();
    // Once a day per device.
    await svc.runOnce();
    expect(fired).toEqual(['Vaatwasser']);
    expect(messages.filter(m => m[0] === 'advice')).toEqual([]);
  });

  // 0.5.8: the flow card stays away too (0.5.7 still fired it), and for a
  // hidden device as well.
  it('0.5.7: a device without advice gets no message and no flow card; a hidden plug is not offered', async () => {
    const { s, base } = world();
    const DW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const OLD = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const dw = s.ensureSignal(
      { ...signal(`${DW}/measure_power`), deviceName: 'Vaatwasser' },
      FRI - 14 * 86400
    );
    const rows: Aggregate[] = [];
    for (const day of [FRI - 5 * 86400, FRI - 12 * 86400]) {
      const start = day + 13 * 3600 + 900;
      [0, 2200, 400, 200, 2400, 2000, 600, 0, 0, 0].forEach((w, k) =>
        rows.push(agg(dw, start + (k - 1) * 900, w))
      );
    }
    s.writeAggregates('quarter', rows);
    const plug = (id: string, name: string, className: string) => ({
      ...dev(id, name, 'homey:app:x:plug', { measure_power: { value: 0 } }),
      className,
    });
    const fired: string[] = [];
    const messages: Array<[string, string]> = [];
    const run = async (appliances: unknown) => {
      const svc = new ShadowService({
        ...base,
        settings: () => ({
          get: (k: string) =>
            k === 'appliances' ? appliances : base.settings().get(k),
        }),
        devices: async () => [
          ...devices(NOW),
          plug(DW, 'Vaatwasser', 'dishwasher'),
          plug(OLD, 'Oude stekker', 'socket'),
        ],
        applianceGood: v => fired.push(v.name),
        message: async (kind, text) => {
          messages.push([kind, text]);
        },
      });
      await svc.runOnce();
      return svc.status();
    };
    const st = await run({
      devices: { [DW]: { noAdvice: true }, [OLD]: { hidden: true } },
    });
    // The advice itself is worked out as before; the flow card and the
    // message stay away.
    const v = st.appliances!.find(a => a.name === 'Vaatwasser')!;
    expect(v.advice).toMatchObject({ startQ: 0, goodNow: true });
    expect(fired).toEqual([]);
    expect(messages.filter(m => m[0] === 'advice')).toEqual([]);
    expect(st.appliancesUnrecorded!.map(p => p.name)).not.toContain(
      'Oude stekker'
    );
    expect(st.appliancesHidden).toEqual([{ id: OLD, name: 'Oude stekker' }]);
    // 0.5.8: a hidden device that can wait gets neither.
    await run({ devices: { [DW]: { hidden: true } } });
    expect(fired).toEqual([]);
    expect(messages.filter(m => m[0] === 'advice')).toEqual([]);
    // 0.5.8: while its advice was off the device was not marked as sent for
    // the day: the tick back on the same day gives the card.
    await run({ devices: {} });
    expect(fired).toEqual(['Vaatwasser']);
    // And from then on once a day, as before.
    await run({ devices: {} });
    expect(fired).toEqual(['Vaatwasser']);
    expect(messages.filter(m => m[0] === 'advice')).toEqual([]);
  });

  // Owner, 31-12-2026: ahead of time, so the machine can be set ready.
  describe('the advice for the big consumers ahead of time', () => {
    const DW = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const EVENING = Date.parse('2026-12-05T19:01:30Z'); // Sat 20:01 local
    const MORNING = Date.parse('2026-12-06T06:01:30Z'); // Sun 07:01 local

    function home() {
      const { s, base } = world();
      const dw = s.ensureSignal(
        { ...signal(`${DW}/measure_power`), deviceName: 'Vaatwasser' },
        FRI - 14 * 86400
      );
      const rows: Aggregate[] = [];
      for (const day of [FRI - 5 * 86400, FRI - 12 * 86400]) {
        [0, 2200, 400, 200, 2400, 2000, 600, 0, 0, 0].forEach((w, k) =>
          rows.push(agg(dw, day + 13 * 3600 + k * 900, w))
        );
      }
      s.writeAggregates('quarter', rows);
      const messages: Array<[string, string]> = [];
      /** A start of the app at `now`; returns what this run told. */
      const run = async (
        now: number,
        over: Record<string, unknown> = {},
        known = 112
      ): Promise<Array<[string, string]>> => {
        const before = messages.length;
        const q0 = now - (now % 900_000);
        const svc = new ShadowService({
          ...base,
          now: () => now,
          settings: () => ({
            get: (k: string) =>
              k in over
                ? over[k]
                : k === 'notifySettings'
                  ? {
                      kinds: { plan: { timeline: true, flow: false } },
                      planHours: [8, 20],
                    }
                  : base.settings().get(k),
          }),
          devices: async () => [
            ...devices(now),
            {
              ...dev(DW, 'Vaatwasser', 'homey:app:x:plug', {
                measure_power: { value: 0 },
              }),
              className: 'dishwasher',
            },
          ],
          dapPrices: async () =>
            dap(
              Array.from({ length: known }, (_, k) => {
                const t = q0 + k * 900_000;
                // Cheap from 03:00 to 06:00, and a little from 13:00 to 15:00.
                const h = new Date(t).getUTCHours() + 1;
                return {
                  time: new Date(t).toISOString(),
                  importPrice:
                    h >= 3 && h < 6 ? 0.2 : h >= 13 && h < 15 ? 0.38 : 0.4,
                  isForecast: false,
                };
              })
            ),
          message: async (kind, text) => {
            messages.push([kind, text]);
          },
        });
        await svc.runOnce();
        expect(svc.status().lastError).toBeNull();
        return messages.slice(before);
      };
      return { s, run };
    }
    const advice = (list: Array<[string, string]>): string[] =>
      list.filter(m => m[0] === 'advice').map(m => m[1]);

    it('in the evening for the night, before the plan message, and once', async () => {
      const { run } = home();
      const told = await run(EVENING);
      expect(told.map(m => m[0]).slice(0, 2)).toEqual(['advice', 'plan']);
      expect(advice(told)).toEqual([
        '20:01 – Zet klaar voor vannacht: Vaatwasser om 03:00 (over 7 u), klaar ± 04:15. Scheelt ± € 0,39 met nu starten.',
      ]);
      // A restart in the same half hour does not tell it again.
      expect(advice(await run(EVENING + 10 * 60_000))).toEqual([]);
      // The night itself is quiet; the next one is that of the morning.
      expect(advice(await run(Date.parse('2026-12-06T02:01:30Z')))).toEqual([]);
      expect(advice(await run(MORNING))).toEqual([
        '07:01 – Zet klaar voor vandaag: Vaatwasser om 13:00 (over 6 u), klaar ± 14:15. Scheelt ± € 0,04 met nu starten.',
      ]);
    });

    it('not for a device without advice, nor one that is set ready, nor when nobody is home', async () => {
      const startMs = EVENING + 8 * 3_600_000;
      for (const over of [
        { appliances: { devices: { [DW]: { noAdvice: true } } } },
        { appliances: { devices: { [DW]: { hidden: true } } } },
        { emsPlanned: [{ id: DW, startMs, setAtMs: EVENING, src: 'page' }] },
        {
          emsAway: {
            periods: [
              { fromMs: EVENING - 3_600_000, untilMs: null, src: 'page' },
            ],
          },
        },
      ]) {
        const { run } = home();
        expect(advice(await run(EVENING, over))).toEqual([]);
      }
    });

    it('waits for the prices of the night', async () => {
      const { run } = home();
      expect(advice(await run(EVENING, {}, 16))).toEqual([]);
      expect(advice(await run(EVENING + 10 * 60_000))).toHaveLength(1);
    });
  });
});

// 0.4.4: PV Installatie hung at 39 W on the evening of 10-12
// (Insights), its meter standing still; the next night it may not.
describe('a hanging solar reading (0.4.4)', () => {
  const DAY = Date.parse('2026-12-09T23:00:00Z') / 1000; // Thu 10-12 00:00
  const PLACE = { lat: 52.1, lon: 5.18 }; // a neutral place (De Bilt), rounded
  const dark = (a: number, b: number): boolean =>
    darkBetween(PLACE.lat, PLACE.lon, a, b);

  function day(s: SqliteStorage): { pw: number; mt: number } {
    const pw = s.ensureSignal(signal(`${ID.pv}/measure_power`), DAY);
    const mt = s.ensureSignal(signal(`${ID.pv}/meter_power`, 'counter'), DAY);
    const rows: Aggregate[] = [];
    let reading = 7999.4; // the meter, 0.01 kWh steps as PV Installatie's
    for (let slot = 0; slot < 96; slot++) {
      const ts = DAY + slot * 900;
      const real = slot >= 40 && slot < 64; // 10:00–16:00, 100 W
      const hang = slot >= 64; // 16:00–24:00, 39 W that hangs
      rows.push({
        ...agg(pw, ts, real ? 100 : hang ? 39 : 0),
        ...(real ? { min: 80, max: 120 } : {}),
      });
      const before = reading;
      // 0.025 kWh a quarter, in steps of 0.01: 0.02, 0.03, 0.02, 0.03 …
      if (real)
        reading = Math.round((reading + (slot % 2 ? 0.03 : 0.02)) * 100) / 100;
      rows.push({
        ...agg(mt, ts, reading),
        first: before,
        last: reading,
        delta: reading - before,
        rise: reading - before,
      });
    }
    s.writeAggregates('quarter', rows);
    s.writeContext([
      {
        ts: DAY + 1200,
        source: SHADOW_SOURCE,
        key: 'forecast',
        value: JSON.stringify({
          date: '2026-12-10',
          roof: Array(96).fill(0),
          dc: Array(96).fill(0),
        }),
      },
    ]);
    return { pw, mt };
  }

  it('measures the day as the meter does (0.6 kWh), not 0.9', () => {
    const s = new SqliteStorage(sqlite, null);
    day(s);
    const after = (DAY + 86400 + 3600) * 1000;
    const with0 = shadowReport(s, ROLES, after, AMS, null, 7, dark);
    // The real 0.6 kWh, plus the two quarters after 16:00 before the sun
    // set (16:22) and the hang became visible.
    expect(with0.forecast[0]?.measuredAcKwh).toBe(0.62);
    // Without the sun's position the meter still finds the hang after an
    // hour of it.
    const meterOnly = shadowReport(s, ROLES, after, AMS, null, 7);
    expect(meterOnly.forecast[0]?.measuredAcKwh).toBe(0.63);
  });

  it('"Nu": no solar after dark, nor a value that hangs with its meter still', () => {
    const s = new SqliteStorage(sqlite, null);
    day(s);
    const refs = [{ deviceId: ID.pv, capability: 'measure_power' }];
    const at = (v: number) => [
      dev(ID.pv, 'PV Installatie', 'homey:app:zonneplan:pv', {
        measure_power: { value: v },
      }),
    ];
    const t = DAY + 23 * 3600 + 120; // 23:02, the last hour hung
    expect(pvZeroNow(s, refs, at(39), t, dark)).toEqual([true]);
    expect(pvZeroNow(s, refs, at(39), t)).toEqual([true]); // meter
    expect(pvZeroNow(s, refs, at(55), t)).toEqual([false]); // it moved
    const noon = DAY + 12 * 3600 + 120;
    expect(pvZeroNow(s, refs, at(100), noon, dark)).toEqual([false]);
  });
});

// 0.4.22: the days after net metering are valued with Homey
// Energie's feed-in formula on the kept market prices, again when the
// formula changes, and the app reminds once when it still nets.
describe('after net metering (0.4.22)', () => {
  const NEW_YEAR = Date.parse('2026-12-31T23:00:00Z') / 1000; // Fri 01-01-2027
  const NOW2 = Date.parse('2027-01-01T23:25:30Z'); // Sat 02-01 00:25 local
  const SAT = Date.parse('2027-01-01T23:00:00Z');

  function world(day = NEW_YEAR, date = '2027-01-01', kept?: SqliteStorage) {
    const s = kept ?? new SqliteStorage(sqlite, null);
    const id = (k: string) => s.ensureSignal(signal(k), day);
    const p1 = id(`${ID.p1}/measure_power`);
    const pv = id(`${ID.pv}/measure_power`);
    const sock = id(`${ID.sock}/measure_power`);
    const soc = id(`${ID.bat}/measure_battery`);
    const rows: Aggregate[] = [];
    for (let slot = 0; slot < 96; slot++) {
      const ts = day + slot * 900;
      // 12:00–14:00 the roof gives 700 W and 400 W goes to the grid.
      const sun = slot >= 48 && slot < 56;
      rows.push(
        agg(p1, ts, sun ? -400 : 300),
        agg(pv, ts, sun ? 700 : 0),
        agg(sock, ts, 37),
        agg(soc, ts, 50)
      );
    }
    s.writeAggregates('quarter', rows);
    s.writeContext([
      {
        ts: day + 90,
        source: SHADOW_SOURCE,
        key: 'run',
        value: JSON.stringify({ a0: 'HOLD' }),
      },
      // Kept the afternoon before by 0.4.22: import and market prices.
      {
        ts: day - 30000,
        source: 'ems:prices',
        key: 'actual',
        value: JSON.stringify({
          date,
          at: 0,
          prices: Array<number>(96).fill(0.3),
          spots: Array<number>(96).fill(0.1),
        }),
      },
    ]);
    return s;
  }

  /** A weekly schedule that only charges, every day from `from` to `to`. */
  const chargeFrom = (from: string, to: string) => ({
    base: 'ems',
    blocks: [
      {
        days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
        from,
        to,
        action: { kind: 'charge', w: 2400 },
      },
    ],
  });

  function service(
    s: SqliteStorage,
    exportFormula: string,
    at: number,
    sent: Array<[string, string]> = [],
    reportHour = 7,
    feedIn?: unknown,
    // 0.6.9: with the energy tax of 2027 (0.1081 has that of 2026).
    importFormula = '(0.1081 + [[price]]) * 1.21'
  ) {
    const settings = new Map<string, unknown>([
      ['roles', ROLES],
      ['notifySettings', { reportHour }],
      ['feedIn', feedIn],
    ]);
    return new ShadowService({
      settings: () => ({ get: (k: string) => settings.get(k) }),
      storage: () => s,
      devices: async () => devices(at),
      energy: () => ({
        getDynamicElectricityUserCosts: async () => ({
          mathExpression: `{{ ${importFormula} }}`,
          type: 'tariff_and_tax_math_expression',
        }),
        getDynamicElectricityExportedUserCosts: async () => ({
          mathExpression: `{{${exportFormula}}}`,
          type: 'math_expression',
        }),
        getDynamicElectricityPrices: async (date: string) => {
          if (date !== '2027-01-02') throw new Error('NotFoundError');
          return {
            zoneId: '10YNL----------L',
            interval: 15,
            priceUnit: 'EUR',
            measureUnit: 'kWh',
            pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
              periodStart: new Date(SAT + i * 900_000).toISOString(),
              periodEnd: new Date(SAT + (i + 1) * 900_000).toISOString(),
              value: 0.1,
            })),
          };
        },
      }),
      timeZone: () => AMS,
      now: () => at,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: () => undefined,
      message: async (kind, text) => void sent.push([kind, text]),
    });
  }

  const evals = (s: SqliteStorage) =>
    s
      .readContext(0, 2e9)
      .filter(r => r.source === 'ems:eval')
      .map(r => JSON.parse(r.value!));

  it('values the feed-in of 01-01-2027 with the formula, and again after a change', async () => {
    const s = world();
    // Zonneplan 2027: market € 0,10 × 1,1 + € 0,02 = € 0,13 per kWh back.
    const zp = '[[price]] * 1.1 + 0.02';
    const a = service(s, zp, NOW2);
    await a.runOnce();
    expect(a.status().lastError).toBeNull();
    let e = evals(s);
    expect(e).toHaveLength(1);
    // 88 quarters × 75 Wh × € 0,30 − 8 × 0,1 kWh × € 0,13 = 1,98 − 0,104.
    expect(e[0]).toMatchObject({
      date: '2027-01-01',
      prices: 'Homey Energie (bewaard)',
      exportFormula: zp,
      measured: { cost: 1.88 },
    });
    // Half an hour later, the same formula: not again.
    await service(s, zp, NOW2 + 31 * 60_000).runOnce();
    expect(evals(s)).toHaveLength(1);
    // The user changes the formula in Homey Energie: the day again.
    await service(s, '[[price]] * 2', NOW2 + 62 * 60_000).runOnce();
    e = evals(s);
    expect(e).toHaveLength(2);
    expect(e[1]).toMatchObject({
      exportFormula: '[[price]] * 2',
      measured: { cost: 1.82 }, // 1,98 − 0,8 × 0,20
    });
    // Back to net metering in Homey: the fixed € 0,05 of tab Instellingen.
    await service(s, '[[importPrice]] + 0', NOW2 + 93 * 60_000).runOnce();
    e = evals(s);
    expect(e).toHaveLength(3);
    expect(e[2]).toMatchObject({
      exportFormula: null,
      measured: { cost: 1.94 }, // 1,98 − 0,8 × 0,05
    });
  });

  it('31-12-2026 keeps the price of its quarter, whatever the supplier pays', async () => {
    // The same day twice: the last one that nets, and the first one after it.
    const eve = world(NEW_YEAR - 86400, '2026-12-31');
    const s = world(NEW_YEAR, '2027-01-01', eve);
    for (const [k, supplier] of ['zonneplan', 'tibber'].entries())
      for (let i = 0; i < 4; i++)
        await service(s, '[[price]]', NOW2 + (4 * k + i) * 31 * 60_000, [], 7, {
          supplier,
        }).runOnce();
    const of = (date: string) => evals(s).filter(e => e.date === date);
    // 1,98 − 0,8 × € 0,30, and the other supplier does not work it out again.
    expect(of('2026-12-31')).toHaveLength(1);
    expect(of('2026-12-31')[0]).toMatchObject({ measured: { cost: 1.74 } });
    // The day after it goes by the supplier, and again by the next one.
    expect(of('2027-01-01')).toHaveLength(2);
    expect(of('2027-01-01')[0]).toMatchObject({ measured: { cost: 1.88 } });
  });

  it('reminds once when Homey Energie still nets after the end date', async () => {
    const s = world();
    const sent: Array<[string, string]> = [];
    // At 00:25 the report hour (07:00) has not come: nothing yet.
    await service(s, '[[importPrice]] + 0', NOW2, sent).runOnce();
    expect(sent.filter(m => m[0] === 'problem')).toEqual([]);
    // From the report hour on: once.
    await service(s, '[[importPrice]] + 0', NOW2, sent, 0).runOnce();
    await service(s, '[[importPrice]] + 0', NOW2 + 60_000, sent, 0).runOnce();
    const problems = sent.filter(m => m[0] === 'problem');
    expect(problems).toHaveLength(1);
    expect(problems[0]![1]).toMatch(
      new RegExp(
        String.raw`^Sinds 01-01-2027 krijg je voor teruglevering wat je leverancier betaalt\. .*Homey Energie rekent teruglevering nog met de inkoopprijs \(\[\[importPrice\]\] \+ 0\)`
      )
    );
    expect(JSON.parse(s.getMeta(SENT_META)!)).toMatchObject({
      exportEnd: '2027-01-01',
    });
    // With the supplier's formula set, no reminder at all.
    const s2 = world();
    const sent2: Array<[string, string]> = [];
    await service(
      s2,
      '[[price]] * 1.1 + 0.02',
      NOW2,
      sent2,
      0,
      undefined,
      '(0.1045 + [[price]]) * 1.21'
    ).runOnce();
    expect(sent2.filter(m => m[0] === 'problem')).toEqual([]);
  });

  it('0.4.27: the chosen supplier goes before Homey Energie, and its days again after a change', async () => {
    const s = world();
    const zp = { supplier: 'zonneplan' };
    const a = service(s, '[[price]] * 2', NOW2, [], 7, zp);
    await a.runOnce();
    expect(a.status().lastError).toBeNull();
    let e = evals(s);
    expect(e).toHaveLength(1);
    // 12:00–14:00, the sun is up: 0,8 kWh × (0,10 + 0,0165) × 1,1 = 0,103.
    expect(e[0]).toMatchObject({ measured: { cost: 1.88 } });
    expect(e[0].exportFormula).toMatch(/^leverancier zonneplan \| 0\.0165 sun/);
    expect(a.status().feedIn).toEqual({
      supplier: 'zonneplan',
      name: 'Zonneplan',
      yearKwh: 7500,
      soldKwh: null, // the counter is not recorded here
      soldFrom: null,
    });
    // The same rule half an hour later, also when Homey's formula changes.
    await service(s, '[[price]]', NOW2 + 31 * 60_000, [], 7, zp).runOnce();
    expect(evals(s)).toHaveLength(1);
    // Other amounts: the day again, within the same service and at once.
    const choice = { supplier: 'zonneplan', overrides: { fee: 0.02 } };
    const b = service(s, '[[price]]', NOW2 + 62 * 60_000, [], 7, choice);
    await b.runOnce();
    e = evals(s);
    expect(e).toHaveLength(2);
    expect(e[1].exportFormula).toMatch(/\| 0\.02 sun/);
    choice.overrides.fee = 0.5;
    await b.runOnce();
    e = evals(s);
    expect(e).toHaveLength(3);
    // 1,98 − 0,8 × (0,10 + 0,50) × 1,1
    expect(e[2]).toMatchObject({ measured: { cost: 1.45 } });
    // No supplier any more: Homey Energie's formula counts again.
    choice.supplier = '';
    await b.runOnce();
    e = evals(s);
    expect(e).toHaveLength(4);
    expect(e[3]).toMatchObject({
      exportFormula: '[[price]]',
      measured: { cost: 1.9 },
    });
    expect(b.status().feedIn).toBeNull();
  });

  it('0.4.27: the plan counts feed-in by day and at night apart', async () => {
    const run = async (supplier: string, from: number) => {
      const plain = service(world(), '[[price]] * 2', NOW2, [], 7, {
        supplier,
      });
      const deps = (
        plain as unknown as {
          deps: ConstructorParameters<typeof ShadowService>[0];
        }
      ).deps;
      const svc = new ShadowService({
        ...deps,
        solar: () => ({
          quarters: (_now: number, n: number) => ({
            ac: Array.from({ length: n }, (_, i) =>
              i >= from && i < from + 8 ? 6000 : 0
            ),
            dc: Array<number>(n).fill(0),
            route: 'test',
          }),
        }),
      });
      const plan = await svc.runOnce();
      expect(svc.status().lastError).toBeNull();
      return plan!.ref!;
    };
    // Quarter 0 starts 00:15 local on 02-01-2027; 47 = 12:00, 4 = 01:15.
    const dayZ = await run('zonneplan', 47);
    const dayT = await run('tibber', 47);
    expect(dayZ.exportKwh).toBeGreaterThan(1);
    expect((dayT.costEur - dayZ.costEur) / dayZ.exportKwh).toBeCloseTo(
      0.02815,
      5
    );
    const nightZ = await run('zonneplan', 4);
    const nightT = await run('tibber', 4);
    expect(nightZ.exportKwh).toBeGreaterThan(1);
    expect(nightT.costEur).toBeCloseTo(nightZ.costEur, 6);
  });

  it('0.4.27: above the yearly kWh the extras stop', async () => {
    const s = world();
    const id = (k: string) => s.ensureSignal(signal(k), NEW_YEAR);
    id(`${ID.p1}/meter_power.consumed`);
    const back = id(`${ID.p1}/meter_power.returned`);
    s.writeAggregates('day', [
      { ...agg(back, NEW_YEAR - 86400, 0), delta: 9000 }, // last year
      { ...agg(back, NEW_YEAR, 0), delta: 800 },
    ]);
    const rule = (yearKwh: number) => ({
      supplier: 'other',
      overrides: { fee: 0.1, yearKwh },
    });
    const below = service(s, '[[price]]', NOW2, [], 7, rule(801));
    await below.runOnce();
    expect(below.status().feedIn).toMatchObject({
      yearKwh: 801,
      soldKwh: 800,
      soldFrom: NEW_YEAR - 86400,
    });
    const worth = (svc: ShadowService): number =>
      (svc as unknown as { worth: ExportWorth }).worth.at(0.1, NOW2);
    expect(worth(below)).toBeCloseTo(0.2, 6);
    const above = service(s, '[[price]]', NOW2, [], 7, rule(800));
    await above.runOnce();
    expect(worth(above)).toBeCloseTo(0.1, 6);
  });

  it('0.4.28: the year counts with the meter’s counter', async () => {
    const s = world();
    const id = (k: string) => s.ensureSignal(signal(k, 'counter'), NEW_YEAR);
    const used = id(`${ID.p1}/meter_power.consumed`);
    const back = id(`${ID.p1}/meter_power.returned`);
    // Around noon the house took and gave within the same quarter: the mean
    // says 0,8 kWh went to the grid that day, the counter 1,5 kWh.
    const rows: Aggregate[] = [];
    let meter = 4498.558;
    for (let k = 0; k < 96; k++) {
      const delta = k >= 48 && k < 58 ? 0.15 : 0;
      const ts = NEW_YEAR + k * 900;
      rows.push(
        { ...agg(used, ts, 0), delta: 0.075 },
        {
          ...agg(back, ts, meter),
          first: meter,
          last: meter + delta,
          delta,
        }
      );
      meter += delta;
    }
    s.writeAggregates('quarter', rows);
    s.writeAggregates('day', [{ ...agg(back, NEW_YEAR, 0), delta: 1.5 }]);
    const svc = service(s, '[[price]]', NOW2, [], 7, { supplier: 'zonneplan' });
    await svc.runOnce();
    expect(svc.status().feedIn).toMatchObject({ soldKwh: 1.5 });
  });

  it('0.4.29: today’s grid from the meter’s counters, when both are there', async () => {
    const s = world();
    const id = (k: string) => s.ensureSignal(signal(k, 'counter'), NEW_YEAR);
    const used = id(`${ID.p1}/meter_power.consumed`);
    const back = id(`${ID.p1}/meter_power.returned`);
    // Saturday as the day before, up to 15:01.
    const D = SAT / 1000;
    const at = SAT + 60 * 900_000 + 100_000;
    s.writeAggregates(
      'quarter',
      s
        .readAggregates('quarter', NEW_YEAR, NEW_YEAR + 60 * 900, 1e4)
        .map(r => ({ ...r, ts: r.ts + 86400 }))
    );
    const fill = (signalId: number, deltaOf: (k: number) => number): void => {
      let last = 100;
      const rows: Aggregate[] = [];
      for (let k = 0; k < 60; k++) {
        const delta = deltaOf(k);
        last += delta;
        const ts = D + k * 900;
        rows.push({ ...agg(signalId, ts, last), first: last - delta, delta });
      }
      s.writeAggregates('quarter', rows);
    };
    // As the mean power, and 0,02 kWh given and taken in every sunny quarter.
    const sun = (k: number): boolean => k >= 48 && k < 56;
    fill(used, k => (sun(k) ? 0.02 : 0.075));
    const svc = service(s, '[[price]]', at);
    const today = async () => {
      await svc.runOnce();
      expect(svc.status().lastError).toBeNull();
      return svc.status().today!;
    };
    // The other one has no rows yet: the means, as before.
    const before = await today();
    expect(before).toMatchObject({ importKwh: 3.9, exportKwh: 0.8 });
    expect(before.meter).toBeNull();
    fill(back, k => (sun(k) ? 0.12 : 0));
    const now = await today();
    // 0.5.5: the flows (the bars) follow the counters too: the 0,02 kWh
    // given back in every sunny quarter went from the sun to the grid, and
    // the grid gave the house as much.
    const wh = (from: string, to: string): number =>
      now.flows.find(f => f.from === from && f.to === to)?.w ?? 0;
    expect(now).toEqual({
      ...before,
      meter: { importKwh: 4.06, exportKwh: 0.96, houseKwh: before.houseKwh },
      // 0.7.0: the readings: the 4,06 and 0,96 kWh lie between them.
      stands: {
        taken: { start: 100, end: 104.06, to: before.dayS! + 60 * 900 },
        back: { start: 100, end: 100.96, to: before.dayS! + 60 * 900 },
      },
      flows: now.flows,
      flowsByMeter: true,
      selfPct: 9,
      sunUsedPct: 31,
    });
    expect(wh('sun', 'grid')).toBe(960);
    expect(wh('grid', 'house') + wh('grid', 'battery')).toBe(4060);
    expect(wh('sun', 'house') + wh('grid', 'house')).toBe(3945);
  });

  it('0.4.27: the reminder says the app counts right already', async () => {
    const s = world();
    const sent: Array<[string, string]> = [];
    const zp = { supplier: 'zonneplan' };
    await service(s, '[[importPrice]] + 0', NOW2, sent, 0, zp).runOnce();
    await service(
      s,
      '[[importPrice]] + 0',
      NOW2 + 60_000,
      sent,
      0,
      zp
    ).runOnce();
    const problems = sent.filter(m => m[0] === 'problem');
    expect(problems).toHaveLength(1);
    expect(problems[0]![1]).toMatch(
      /De app rekent teruglevering al goed, met de regels van Zonneplan\./
    );
  });

  it('0.4.24: the plan reckons with a washing machine that runs', async () => {
    const s = world();
    const plain = service(s, '[[price]] * 1.1 + 0.02', NOW2);
    const deps = (
      plain as unknown as {
        deps: ConstructorParameters<typeof ShadowService>[0];
      }
    ).deps;
    // The battery charges from the grid until 02:00, by the weekly schedule.
    let schedule: unknown = chargeFrom('00:00', '02:00');
    const svc = new ShadowService({
      ...deps,
      running: id => (id === 'wm' ? { sinceMs: NOW2 - 20 * 60_000 } : null),
      // 0.4.25: the washing machine is on the group (16 A).
      settings: () => ({
        get: (k: string) =>
          k === 'emsGroup'
            ? { shared: true, amps: 16, plugs: ['wm'], intervene: false }
            : k === 'emsSchedule' && schedule
              ? schedule
              : deps.settings().get(k),
      }),
    });
    // The device views of an earlier run (tab Apparaten): a learned run.
    const seen = () => {
      (
        svc as unknown as { state: { appliances: unknown[] } }
      ).state.appliances = [
        {
          id: 'wm',
          name: 'Wasmachine',
          role: 'shift',
          parent: null,
          className: null,
          learn: {
            n: 5,
            kwh: 1.45,
            quarters: 6,
            shape: [0.6, 0.6, 0.05, 0.05, 0.1, 0.05],
            peakW: 2300,
            startHours: Array<number>(24).fill(0),
            perWeek: 2,
            last: null,
          },
          advice: null,
          hours: null,
        },
      ];
    };
    seen();
    await svc.runOnce();
    expect(svc.status().lastError).toBeNull();
    // Started 00:05:30 (local): 0,85 kWh still to come, done ± 01:35.
    expect(svc.status().last?.runs).toBe(
      'Wasmachine: nog ± 0,9 kWh, klaar ± 01:35'
    );
    // 3 680 − 2 400 − 200 → 1 050 W while it heats; 0.4.27: by the most it
    // draws (no learned heat here: its peak of 2 300 W in all 5 quarters).
    expect(svc.status().last?.grp).toBe(
      '1 u 15 min langzamer laden, op zijn laagst 1.050 W (Wasmachine)'
    );
    expect(svc.status().last?.plr).toBeUndefined();
    // 0.4.27: the same caps, but the plan does not charge then: no line.
    schedule = null;
    seen();
    const quiet = await svc.runOnce();
    expect(quiet!.rows.slice(0, 5).every(r => r.x === 0)).toBe(true);
    expect(svc.status().last?.runs).toMatch(/^Wasmachine/);
    expect(svc.status().last?.grp).toBeUndefined();
    // 0.4.28: what the house asks is what the plan counts, with the run.
    schedule = { base: 'self', blocks: [] };
    const asks = async (): Promise<{ said: number; plan: number }> => {
      const p = (await svc.runOnce())!;
      const m = /vraagt ± ([\d,]+) kWh/.exec(svc.status().reasons![0]!);
      expect(p.blocks).toHaveLength(1);
      return {
        said: Number(m![1]!.replace(',', '.')),
        plan: p.plan!.importKwh,
      };
    };
    seen();
    const busy = await asks();
    (svc as unknown as { state: { appliances: unknown[] } }).state.appliances =
      [];
    const idle = await asks();
    // The battery is down to its reserve in both: the run is from the grid.
    // (Half of it in the first quarter, of which 4,5 minutes are left.)
    expect(busy.plan - idle.plan).toBeGreaterThan(0.25);
    // The same difference, but for the rounding to 0,1 kWh.
    expect(
      Math.abs(busy.said - idle.said - (busy.plan - idle.plan))
    ).toBeLessThan(0.11);
    // And a schedule that holds is the reason, not the price.
    schedule = { base: 'hold', blocks: [] };
    await svc.runOnce();
    expect(svc.status().reasons).toEqual([
      'Het weekschema vraagt om bewaren. Stroom kost dan gemiddeld € 0,25 per kWh.',
    ]);
    // Without the run watch: no line, the plan as before.
    await plain.runOnce();
    expect(plain.status().last?.runs).toBeUndefined();
    expect(plain.status().last?.grp).toBeUndefined();
  });

  it('0.4.27: after a restart the plan keeps what the user said of a waiting machine', async () => {
    let now = NOW2;
    const deps = (
      service(world(), '[[price]]', NOW2) as unknown as {
        deps: ConstructorParameters<typeof ShadowService>[0];
      }
    ).deps;
    const no = { id: 'wm', startMs: NOW2, setAtMs: NOW2, src: 'page' };
    const kept: Record<string, unknown> = {
      emsPlanned: [{ ...no, off: true }],
    };
    const svc = new ShadowService({
      ...deps,
      now: () => now,
      running: () => null,
      waiting: () => null, // the run watch starts empty
      settings: () => ({
        get: (k: string) => kept[k] ?? deps.settings().get(k),
        set: (k: string, v: unknown) => void (kept[k] = v),
      }),
    });
    const run = (
      svc as unknown as { plannedRuns: (nowMs: number) => unknown[] }
    ).plannedRuns.bind(svc);
    const state = (svc as unknown as { state: { appliances: unknown[] } })
      .state;
    expect(run(now)).toEqual([]); // no plugs known yet
    state.appliances = [{ id: 'wm', role: 'shift', advice: null }];
    for (let m = 5; m < 25; m += 5) {
      now = NOW2 + m * 60_000;
      expect(run(now)).toEqual([]);
      expect(kept.emsPlanned).toHaveLength(1);
    }
    now = NOW2 + 25 * 60_000; // watched for 20 minutes: it does not wait
    run(now);
    expect(kept.emsPlanned).toEqual([]);
  });

  it('0.4.27: and with one set ready for later', async () => {
    const s = world();
    const plain = service(s, '[[price]] * 1.1 + 0.02', NOW2);
    const deps = (
      plain as unknown as {
        deps: ConstructorParameters<typeof ShadowService>[0];
      }
    ).deps;
    const Q = 900_000;
    const at = NOW2 - (NOW2 % Q) + 8 * Q; // two hours on
    const hm = (ms: number) => localTime(ms, AMS).hm;
    const kept: Record<string, unknown> = {
      // The battery charges from the grid then, by the weekly schedule.
      emsSchedule: chargeFrom(hm(at), hm(at + 6 * Q)),
      emsPlanned: [{ id: 'dw', startMs: at, setAtMs: NOW2, src: 'page' }],
      emsGroup: { shared: true, amps: 16, plugs: ['wm', 'dw'] },
    };
    const set: unknown[] = [];
    const svc = new ShadowService({
      ...deps,
      running: () => null,
      // The washing machine shows on its plug that it waits.
      waiting: id => (id === 'wm' ? { sinceMs: NOW2 - 20 * 60_000 } : null),
      settings: () => ({
        get: (k: string) => kept[k] ?? deps.settings().get(k),
        set: (k: string, v: unknown) => {
          kept[k] = v;
          set.push([k, v]);
        },
      }),
    });
    const view = (id: string, name: string) => ({
      id,
      name,
      role: 'shift',
      parent: null,
      className: null,
      learn: {
        n: 5,
        kwh: 1.3,
        quarters: 2,
        shape: [0.6, 0.7],
        peakW: 2800,
        heatW: [2400, 2800],
        startHours: Array<number>(24).fill(0),
        perWeek: 2,
        last: null,
      },
      advice: { startMs: at + 4 * Q },
      hours: null,
    });
    // The views of the run before (every run replaces the state).
    const views = () => {
      (
        svc as unknown as { state: { appliances: unknown[] } }
      ).state.appliances = [view('dw', 'Vaatwasser'), view('wm', 'Wasmachine')];
    };
    views();
    await svc.runOnce();
    expect(svc.status().lastError).toBeNull();
    expect(svc.status().last?.runs).toBeUndefined();
    expect(svc.status().last?.plr).toBe(
      `Vaatwasser ${hm(at)}, ± 1,3 kWh · Wasmachine ${hm(at + 4 * Q)}, ± 1,3 kWh`
    );
    // 3 680 − 2 800 − 200 → 650 W; two quarters each.
    expect(svc.status().last?.grp).toBe(
      '1 u langzamer laden, op zijn laagst 650 W (Vaatwasser, Wasmachine)'
    );
    // Written once, with the one seen on the plug; the next run writes no more.
    expect(set).toHaveLength(1);
    expect(kept.emsPlanned).toMatchObject([
      { id: 'dw', src: 'page' },
      { id: 'wm', src: 'plug', startMs: at + 4 * Q },
    ]);
    views();
    await svc.runOnce();
    expect(set).toHaveLength(1);
    // 0.4.27: charging during the dishwasher only: that one, two quarters.
    kept.emsSchedule = chargeFrom(hm(at), hm(at + 2 * Q));
    views();
    await svc.runOnce();
    expect(svc.status().last?.grp).toBe(
      '30 min langzamer laden, op zijn laagst 650 W (Vaatwasser)'
    );
    // Its own write starts no extra plan run, a change on the page does.
    let kicks = 0;
    svc.kick = () => void kicks++;
    svc.plannedChanged();
    expect(kicks).toBe(0);
    kept.emsPlanned = [];
    svc.plannedChanged();
    expect(kicks).toBe(1);
  });

  it('0.4.28: the plan counts a run seen by two plugs once', async () => {
    const plain = service(world(), '[[price]] * 1.1 + 0.02', NOW2);
    const deps = (
      plain as unknown as {
        deps: ConstructorParameters<typeof ShadowService>[0];
      }
    ).deps;
    const Q = 900_000;
    const at = NOW2 - (NOW2 % Q) + 8 * Q;
    const hm = (ms: number) => localTime(ms, AMS).hm;
    const kept: Record<string, unknown> = {
      emsSchedule: chargeFrom(hm(at), hm(at + 6 * Q)),
      emsPlanned: ['room', 'wm'].map(id => ({
        id,
        startMs: at,
        setAtMs: NOW2,
        src: 'page',
      })),
      emsGroup: { shared: true, amps: 16, plugs: ['room', 'wm'] },
    };
    const svc = new ShadowService({
      ...deps,
      running: () => null,
      waiting: () => null,
      settings: () => ({
        get: (k: string) => kept[k] ?? deps.settings().get(k),
        set: (k: string, v: unknown) => void (kept[k] = v),
      }),
    });
    const view = (id: string, name: string, peakW: number) => ({
      id,
      name,
      role: 'shift',
      learn: {
        kwh: 1.3,
        quarters: 2,
        shape: [0.6, 0.7],
        peakW,
        heatW: [peakW, peakW],
      },
      advice: null,
    });
    const line = async (): Promise<string | undefined> => {
      (
        svc as unknown as { state: { appliances: unknown[] } }
      ).state.appliances = [
        view('room', 'Washok', 2800),
        view('wm', 'Wasmachine', 2700),
      ];
      await svc.runOnce();
      expect(svc.status().lastError).toBeNull();
      return svc.status().last?.grp;
    };
    expect(await line()).toBe(
      '30 min langzamer laden, soms even niet (Washok, Wasmachine)'
    );
    kept.appliances = { devices: { wm: { parent: 'room' } } };
    expect(await line()).toBe(
      '30 min langzamer laden, op zijn laagst 650 W (Washok)'
    );
    // 0.4.29: nor is its use counted twice in the house.
    expect(svc.status().last?.plr).toMatch(/^Washok \d\d:\d\d, ± 1,3 kWh$/);
    // The group guard does not believe it (the one in front shows less than
    // what is behind it): the plan adds them up too, as the guard does.
    (svc as unknown as { group: unknown }).group = {
      doubt: {
        room: { n: 0, low: null, until: NOW2 + 3_600_000, kids: 'wm' },
      },
    };
    expect(await line()).toBe(
      '30 min langzamer laden, soms even niet (Washok, Wasmachine)'
    );
    expect(svc.status().last?.plr).toMatch(/Washok .* · Wasmachine /);
  });

  it('0.4.27: the plan block and the record carry the capped power', () => {
    const plan = {
      rows: [{ t: 0, a: 'G2400', x: 2400, soc: 40, p: 0.2, w: 1100 }],
      n: 1,
      blocks: [
        {
          a: 'G2400',
          date: '2026-12-13',
          startHm: '03:30',
          endHm: '05:30',
          n: 8,
          avgPrice: 0.26,
          socEnd: 82,
          cap: { w: 1100, n: 4 },
        },
      ],
      inp: { soc: 35, houseNow: 300 },
    } as unknown as PlanResult;
    const learn = { n: { werkdag: 5, weekend: 2 }, days: [], used: [] };
    const rec = runRecord(
      plan,
      learn as unknown as Parameters<typeof runRecord>[1],
      null
    );
    expect(rec).toMatchObject({
      a0: 'G2400',
      x0: 2400,
      w0: 1100,
      blocks: '13-12 03:30-05:30 G2400 82% c1100x4',
    });
    delete plan.rows[0]!.w;
    delete plan.blocks[0]!.cap;
    const free = runRecord(
      plan,
      learn as unknown as Parameters<typeof runRecord>[1],
      null
    );
    expect(free.w0).toBeUndefined();
    expect(free.blocks).toBe('13-12 03:30-05:30 G2400 82%');
  });

  it('0.4.27: no search for the group without the recorded plug and meter', () => {
    const svc = service(world(), '[[price]]', NOW2);
    expect(svc.findGroup()).toEqual({ socket: false, found: null });
  });
});
