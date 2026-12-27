import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import type { BatteryModel, QuarterData } from './evaluate';
import { plannerConfig, readPlanSettings } from './plan-settings';
import { PLAN_B_CONFIG, planB } from './planner';
import { coldModel } from './cold';
import { SHADOW_SOURCE, ShadowService } from './shadow';
import { STRAT_KEEP_DAYS } from './strategies';
import {
  forecastDays,
  PLANS_PER_STEP,
  replayCold,
  replayRows,
  replayWay,
  REPLAY_WAYS,
  SOLAR_EVAL_KEY,
  SolarReplay,
  type ReplayInput,
  type ReplayStep,
} from './solar-replay';

/** 0.4.27: past days planned again per percentage of the sun. */

// 0.4.29: the pause between two plans, without the waiting.
const pauses: Array<number | undefined> = [];
beforeAll(() => {
  vi.stubGlobal('setTimeout', (fn: () => void, ms?: number) => {
    pauses.push(ms);
    return setImmediate(fn);
  });
});
afterAll(() => void vi.unstubAllGlobals());

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const DAY = Date.parse('2027-04-07T22:00:00Z') / 1000; // Thu 08-04-2027
const DATE = '2027-04-08';

const config = {
  ...PLAN_B_CONFIG,
  battery: { ...PLAN_B_CONFIG.battery, pDisKw: 0.8 },
};
const model: BatteryModel = {
  ...config.battery,
  reserveSoc: config.noodSoc,
  coldC: 10,
  coldW: 1600,
  chgTop: config.chgTop ?? [],
};
const profile = {
  werkdag: Array<number>(96).fill(400),
  weekend: Array<number>(96).fill(400),
};

const setup = { model, config, profile, devMinSocPct: 10 };
/** A way takes 24 plans, 6 per call. */
const STEPS = (24 / PLANS_PER_STEP) * REPLAY_WAYS.length;

/** Sun from 08:00 to 18:00 (W). */
const sun = (i: number): number => (i >= 32 && i < 72 ? 1500 : 0);
/** Cheap at night, dear in the evening. */
const price = (i: number): number => (i < 24 ? 0.22 : i >= 68 ? 0.42 : 0.3);

function quarter(i: number): QuarterData {
  return {
    t: DAY + i * 900,
    houseW: 400,
    roofW: sun(i),
    dcW: 0,
    gridKwh: 0,
    price: price(i),
    exportPrice: 0.05,
    cellT: null,
    actual: null,
    app: null,
  };
}
const list = (f: (i: number) => number): number[] =>
  Array.from({ length: 96 }, (_, i) => f(i));

const input: ReplayInput = {
  date: DATE,
  startS: DAY,
  quarters: 96,
  qs: Array.from({ length: 96 }, (_, i) => quarter(i)),
  socStartPct: 35,
  prices: { buy: list(price), sell: list(() => 0.05) },
  forecast: { date: DATE, roof: list(sun), dc: list(() => 0) },
  next: {
    prices: { buy: list(price), sell: list(() => 0.05) },
    forecast: { date: '2027-04-09', roof: list(sun), dc: list(() => 0) },
  },
};

describe('one way of one day', () => {
  it('costs more when the plan counts on too little sun', async () => {
    const net = (way: string, d = input) => replayWay(d, way, setup);
    const full = await net('100');
    // The forecast was exactly right: the same as knowing the sun.
    expect(await net('m')).toBe(full);
    // Counting on half of it charges from the grid what the sun would give.
    expect(await net('50')).toBeGreaterThan(full);
    // And when only half of the sun comes, 50 % is the perfect forecast.
    const half = {
      ...input,
      qs: input.qs.map(q => ({ ...q, roofW: q.roofW / 2 })),
      next: null,
    };
    expect(await net('50', half)).toBe(await net('m', half));
  });
});

describe('0.4.29: a past public holiday', () => {
  it('is planned with the use of a weekend day', async () => {
    const on = (iso: string): ReplayInput => {
      const startS = Date.parse(iso) / 1000;
      const move = startS - DAY;
      const qs = input.qs.map(q => ({ ...q, t: q.t + move }));
      return { ...input, startS, qs, next: null };
    };
    const flat = (w: number) => Array<number>(96).fill(w);
    const net = (d: ReplayInput, werkdag: number, weekend: number) =>
      replayWay(d, '100', {
        ...setup,
        profile: { werkdag: flat(werkdag), weekend: flat(weekend) },
      });
    const xmas = on('2026-12-24T23:00:00Z'); // a Friday
    const friday = on('2026-12-17T23:00:00Z');
    const few = await net(friday, 50, 1500);
    expect(await net(friday, 50, 50)).toBe(few);
    const many = await net(friday, 1500, 1500);
    expect(many).not.toBe(few);
    expect(await net(xmas, 50, 1500)).toBe(many);
  });
});

describe('the kept forecast of 00:20', () => {
  const row = (value: string) => ({ ts: 0, source: 'x', key: 'y', value });
  it('fills the day from its own time, else up to midnight', () => {
    const from = (DAY + 900) * 1000;
    const roof = Array<number>(95).fill(7);
    const read = (v: object) =>
      forecastDays(
        [row('damaged'), row(JSON.stringify({ date: DATE, ...v }))],
        () => DAY,
        () => 96
      ).get(DATE)!;
    for (const v of [
      { from, roof, dc: roof },
      { roof, dc: roof },
    ]) {
      const f = read(v);
      expect(f.roof).toHaveLength(96);
      expect(f.roof.slice(0, 3)).toEqual([0, 7, 7]);
      expect(f.dc[95]).toBe(7);
    }
  });
});

describe('SolarReplay', () => {
  function step(over: Partial<ReplayStep> = {}): ReplayStep {
    return {
      nowS: DAY + 2 * 86400,
      today: '2027-04-10',
      dates: () => ['2027-04-07', DATE],
      load: async date => (date === DATE ? input : null),
      ...setup,
      ...over,
    };
  }

  it('works out a quarter of a way per call, and keeps the day when it is done', async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new SolarReplay();
    r.load(s, 0, 2e9);
    const asked: string[] = [];
    const st = step({
      load: async date => {
        asked.push(date);
        return date === DATE ? input : null;
      },
    });
    const rows = () => s.readContextFor(['ems:eval'], 0, 2e9, SOLAR_EVAL_KEY);
    for (let k = 1; k < STEPS; k++) {
      expect(await r.step(s, st)).toBe(false);
      expect(rows()).toHaveLength(0);
    }
    expect(await r.step(s, st)).toBe(true);
    expect(asked).toEqual(['2027-04-07', DATE]);
    const kept = replayRows([...rows(), { ...rows()[0]!, value: 'x' }]);
    expect(kept).toHaveLength(1);
    expect(Object.keys(kept[0]!.net).sort()).toEqual([...REPLAY_WAYS].sort());
    // In pieces it gives the same as in one go.
    expect(kept[0]!.net['75']).toBe(await replayWay(input, '75', setup));
    expect(r.advice(100)).toMatchObject({ days: 1, best: 100, why: 'few' });
    // Nothing left: not looked at again today.
    expect(await r.step(s, st)).toBe(false);
    expect(await r.step(s, st)).toBe(false);
    expect(asked).toHaveLength(2);
    // After a restart the day is not worked out again.
    const again = new SolarReplay();
    again.load(s, 0, 2e9);
    expect(again.advice(100).days).toBe(1);
    expect(await again.step(s, st)).toBe(false);
  });

  it('0.4.29: a day takes 100 minutes, and goes on the next night', async () => {
    expect(STEPS).toBe(20); // × 5 minutes: three days from 01:00 to 06:00
    pauses.length = 0;
    const s = new SqliteStorage(sqlite, null);
    const r = new SolarReplay();
    const asked: string[] = [];
    const load = async (date: string) => {
      asked.push(date);
      return input;
    };
    const night1 = step({ dates: () => [DATE], load });
    for (let k = 0; k < 7; k++) expect(await r.step(s, night1)).toBe(false);
    // Cut off at 06:00, in the middle of the second way. The next night
    // with other settings: the day goes on with those it began with.
    const night2 = step({
      nowS: DAY + 3 * 86400,
      today: '2027-04-11',
      dates: () => ['2027-04-09', DATE],
      load,
      config: { ...config, noodSoc: 0.6 },
      model: { ...model, reserveSoc: 0.6, ownW: 80 },
      profile: { werkdag: [], weekend: [] },
      devMinSocPct: 40,
    });
    for (let k = 7; k < STEPS - 1; k++) {
      expect(await r.step(s, night2)).toBe(false);
    }
    expect(await r.step(s, night2)).toBe(true);
    expect(asked).toEqual([DATE]); // read once
    // A real pause after every plan: time to give its memory back.
    expect(pauses).toHaveLength(24 * REPLAY_WAYS.length);
    expect(pauses.every(ms => ms !== undefined && ms >= 50)).toBe(true);
    const net = replayRows(
      s.readContextFor(['ems:eval'], 0, 2e9, SOLAR_EVAL_KEY)
    )[0]!.net;
    for (const way of REPLAY_WAYS) {
      expect(net[way]).toBe(await replayWay(input, way, setup));
    }
  });

  it('skips a day with too few measurements or an error', async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new SolarReplay();
    const few = { ...input, qs: input.qs.slice(0, 80) };
    expect(await r.step(s, step({ load: async () => few }))).toBe(false);
    const r2 = new SolarReplay();
    const broken = {
      ...input,
      forecast: null as unknown as ReplayInput['forecast'],
    };
    const st = step({ dates: () => [DATE], load: async () => broken });
    await expect(r2.step(s, st)).rejects.toThrow();
    expect(await r2.step(s, st)).toBe(false); // not tried again
  });
});

describe('0 % of the sun (0.4.27)', () => {
  it('plans without sun, as Instellen, Accu says', () => {
    const zero = plannerConfig(readPlanSettings({ solarPct: 0 }).values);
    const plan = planB(
      {
        nowMs: DAY * 1000,
        prices: list(price),
        roofW: list(sun),
        dcW: list(() => 0),
        profile,
        socPct: 50,
        socAgeMs: 0,
        houseNowW: null,
        devMinSocPct: 10,
      },
      zero
    );
    expect(plan.rows.every(r => r.rw === 0)).toBe(true);
  });
});

// --- in the service -----------------------------------------------------------

describe('ShadowService and the solar advice', () => {
  const cap = (value: unknown, lastUpdated: string | null = null) => ({
    id: '',
    type: 'number' as const,
    title: '',
    units: null,
    value,
    getable: true,
    lastUpdated,
  });
  const dev = (
    id: string,
    driverId: string,
    capabilities: DeviceSnapshot['capabilities']
  ): DeviceSnapshot => ({
    id,
    name: id,
    zoneId: null,
    className: null,
    driverId,
    available: true,
    capabilities,
  });
  const ref = (deviceId: string) => [{ deviceId, capability: 'measure_power' }];

  it('works out yesterday in runs of their own after 01:00, and gives the advice', async () => {
    const now = (DAY + 86400 + 2 * 3600) * 1000;
    const s = new SqliteStorage(sqlite, null);
    const id = (key: string): number => {
      const [deviceId = '', capability = ''] = key.split('/');
      const def: SignalDef = {
        key,
        deviceId,
        capability,
        deviceName: deviceId,
        title: capability,
        units: 'W',
        kind: 'gauge',
      };
      return s.ensureSignal(def, DAY);
    };
    const ids = {
      p1: id('p1/measure_power'),
      pv: id('pv/measure_power'),
      sock: id('sock/measure_power'),
      soc: id('bat/measure_battery'),
    };
    const agg = (signalId: number, ts: number, mean: number): Aggregate => ({
      signalId,
      ts,
      n: 15,
      mean,
      min: mean,
      max: mean + 1,
      first: mean,
      last: mean,
      delta: null,
      rise: null,
    });
    for (let i = 0; i < 96; i++) {
      const ts = DAY + i * 900;
      s.writeAggregates('quarter', [
        agg(ids.p1, ts, 437 - sun(i)),
        agg(ids.pv, ts, sun(i)),
        agg(ids.sock, ts, 37),
        agg(ids.soc, ts, 35),
      ]);
    }
    const ctx = (source: string, key: string, value: object) => ({
      ts: DAY + 1200,
      source,
      key,
      value: JSON.stringify(value),
    });
    s.writeContext([
      ctx(SHADOW_SOURCE, 'forecast', {
        date: DATE,
        roof: list(sun),
        dc: list(() => 0),
      }),
      ctx('ems:prices', 'actual', { date: DATE, at: 0, prices: list(price) }),
    ]);
    const settings = new Map<string, unknown>([
      [
        'roles',
        {
          current: {
            grid: ref('p1'),
            pv_ac: ref('pv'),
            'battery_meter:bat': ref('sock'),
          },
          history: [],
        },
      ],
    ]);
    const errors: unknown[][] = [];
    const iso = new Date(now - 10_000).toISOString();
    const service = new ShadowService({
      settings: () => ({ get: k => settings.get(k) }),
      storage: () => s,
      devices: async () => [
        dev('bat', 'homey:app:nl.syscheck.ems:battery', {
          measure_battery: cap(35),
          battery_last_update: cap('x', iso),
          battery_min_soc: cap(10),
          measure_power: cap(0),
        }),
        dev('p1', 'x:p1', { measure_power: cap(400) }),
        dev('pv', 'x:pv', { measure_power: cap(0) }),
        dev('sock', 'x:sock', { measure_power: cap(37) }),
      ],
      dapPrices: async () => ({
        prices: [
          {
            deviceName: 'Stroom',
            driverType: 'dap15',
            priceInterval: 15,
            slots: list(price).map((p, i) => ({
              time: new Date(now + i * 900_000).toISOString(),
              importPrice: p,
              isForecast: false,
            })),
          },
        ],
      }),
      timeZone: () => AMS,
      now: () => now,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: (...a) => errors.push(a),
    });
    const kept = () => s.readContextFor(['ems:eval'], 0, 2e9, SOLAR_EVAL_KEY);
    const strat = () => s.readContextFor(['ems:strat'], 0, 2e9, 'day');
    // 0.4.29: nothing heavy in the first run after the start, then
    // the days of the strategies (0.5.6: 14 are kept, were 7; one can be
    // worked out), then this.
    for (let k = 0; k < STEPS + 1 + STRAT_KEEP_DAYS; k++) {
      expect(kept()).toHaveLength(0);
      expect(strat()).toHaveLength(k < 2 ? 0 : 1);
      await service.runOnce();
      expect(service.status().lastError).toBeNull();
    }
    expect(errors).toEqual([]);
    expect(kept()).toHaveLength(1);
    expect(service.status().solarEuro).toMatchObject({
      days: 1,
      need: 14,
      current: 100,
      change: false,
      why: 'few',
    });
    const net = replayRows(kept())[0]!.net;
    expect(net['50']).toBeGreaterThan(net['100']!);
  });
});

describe('0.5.5 (review): the cold in a plan of the replay', () => {
  it('Sunpura’s table at the cell temperature of that quarter', () => {
    const m = {
      ...model,
      etaC: 0.91,
      coldMap: coldModel({ coldC: 10, coldW: 1600, chargeW: 2400 }),
    };
    const at = replayCold(7, m).chargeCeilingW!;
    // 5–10 °C: 0,5C below 20 % (more than the inverter), then less.
    expect(at(0)).toBeCloseTo(3600 / 0.91, 6);
    expect(at(0.2)).toBeCloseTo(2160 / 0.91, 6);
    expect(at(0.5)).toBeCloseTo(1440 / 0.91, 6);
    // Asked at the edge of a band (0.1 = 9.99… %).
    expect(at(0.3 - 1e-9)).toBeCloseTo(1440 / 0.91, 6);
    expect(replayCold(16, m)).toEqual({});
    expect(replayCold(null, m)).toEqual({});
    // Without the table: as before.
    expect(replayCold(7, model).chargeCeilingW!(0.5)).toBe(1600);
    expect(replayCold(12, model)).toEqual({});
  });
});
