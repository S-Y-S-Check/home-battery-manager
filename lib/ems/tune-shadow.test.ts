import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import * as planner from './planner';
import { SHADOW_SOURCE, ShadowService } from './shadow';
import { SOLAR_EVAL_KEY } from './solar-replay';
import { TUNE_KEY, TUNE_PLANS_PER_STEP, tuneRows } from './tune';

/**
 * 0.5.6: the recalculation of the plan settings inside the plan run: only
 * at night, only when the solar advice has nothing left, never together
 * with another heavy calculation, never in the first run after the start.
 */

vi.mock('./planner', async importOriginal => {
  const actual = await importOriginal<typeof import('./planner')>();
  return { ...actual, planB: vi.fn(actual.planB) };
});
const planB = vi.mocked(planner.planB);

beforeAll(() => {
  vi.stubGlobal('setTimeout', (fn: () => void) => setImmediate(fn));
});
afterAll(() => void vi.unstubAllGlobals());

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const DAY = Date.parse('2027-04-07T22:00:00Z') / 1000; // Thu 08-04-2027
const DATE = '2027-04-08';
const sunOf = (i: number): number => (i >= 32 && i < 72 ? 1500 : 0);
const price = (i: number): number => (i < 24 ? 0.22 : i >= 68 ? 0.42 : 0.3);
const list = (f: (i: number) => number): number[] =>
  Array.from({ length: 96 }, (_, i) => f(i));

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

/** A database with yesterday measured, its forecast of 00:20 and its prices. */
function yesterdayKept(sun = sunOf): SqliteStorage {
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
  return s;
}

function service(
  s: SqliteStorage,
  clock: { now: number },
  errors: unknown[][]
): ShadowService {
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
  return new ShadowService({
    settings: () => ({ get: k => settings.get(k) }),
    storage: () => s,
    devices: async () => [
      dev('bat', 'homey:app:nl.syscheck.ems:battery', {
        measure_battery: cap(35),
        battery_last_update: cap(
          'x',
          new Date(clock.now - 10_000).toISOString()
        ),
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
            time: new Date(clock.now + i * 900_000).toISOString(),
            importPrice: p,
            isForecast: false,
          })),
        },
      ],
    }),
    timeZone: () => AMS,
    now: () => clock.now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: (...a) => errors.push(a),
  });
}

/** The plans of one run, by what made them. */
async function run(svc: ShadowService): Promise<{
  tune: number;
  solar: number;
  strat: number;
}> {
  planB.mockClear();
  await svc.runOnce();
  expect(svc.status().lastError).toBeNull();
  const out = { tune: 0, solar: 0, strat: 0 };
  for (const [, config] of planB.mock.calls) {
    // Only the recalculation passes a worth of the end charge (the settings
    // are the defaults); only the strategies plan without an end date of
    // net metering; the replays plan on a grid of 0.05 kWh.
    if (config?.endFactor !== undefined) out.tune++;
    else if (config?.salderingEnd === '') out.strat++;
    else if (config?.step === 0.05) out.solar++;
  }
  return out;
}

describe('ShadowService and the recalculation of the plan settings', () => {
  it('works at night after the solar advice, 12 plans per run, one row per day', async () => {
    const s = yesterdayKept();
    const errors: unknown[][] = [];
    const clock = { now: (DAY + 86400 + 2 * 3600) * 1000 }; // 02:00
    const kept = (key: string) => s.readContextFor(['ems:eval'], 0, 2e10, key);
    const first = service(s, clock, errors);

    // The first run after the start: nothing heavy at all.
    expect(await run(first)).toEqual({ tune: 0, solar: 0, strat: 0 });
    // Before anything is worked out the status says so, without a plan.
    expect(first.status().tune).toMatchObject({
      days: 0,
      need: 14,
      from: null,
      redo: false,
      yardstick: { etaPct: 91, measured: false },
    });

    // Then the strategies, then the solar advice, then the recalculation:
    // never two of them in one run.
    let tuneRuns = 0;
    for (let k = 0; k < 80 && tuneRuns < 3; k++) {
      const n = await run(first);
      expect([n.tune, n.solar, n.strat].filter(x => x > 0).length).toBeLessThan(
        2
      );
      expect(n.tune).toBeLessThanOrEqual(TUNE_PLANS_PER_STEP);
      if (n.tune > 0) {
        tuneRuns++;
        // Only once the solar advice kept its day.
        expect(kept(SOLAR_EVAL_KEY)).toHaveLength(1);
      }
    }
    expect(tuneRuns).toBe(3);
    expect(kept(TUNE_KEY)).toHaveLength(0);

    // 06:30: the night is over; the day in progress waits.
    clock.now = (DAY + 86400 + 6.5 * 3600) * 1000;
    for (let k = 0; k < 3; k++) {
      expect(await run(first)).toEqual({ tune: 0, solar: 0, strat: 0 });
    }
    // 00:30 the next night: not yet either.
    clock.now = (DAY + 2 * 86400 + 0.5 * 3600) * 1000;
    expect((await run(first)).tune).toBe(0);

    // The app restarts at 02:30 (the day in progress is lost): nothing in
    // its first run, then the whole day again, in pieces.
    clock.now = (DAY + 86400 + 2.5 * 3600) * 1000;
    const second = service(s, clock, errors);
    expect(await run(second)).toEqual({ tune: 0, solar: 0, strat: 0 });
    let plans = 0;
    tuneRuns = 0;
    for (let k = 0; k < 120 && kept(TUNE_KEY).length === 0; k++) {
      const n = await run(second);
      expect([n.tune, n.solar, n.strat].filter(x => x > 0).length).toBeLessThan(
        2
      );
      expect(n.tune).toBeLessThanOrEqual(TUNE_PLANS_PER_STEP);
      plans += n.tune;
      if (n.tune > 0) tuneRuns++;
    }
    // 11 ways (no measured efficiency) of 24 plans: 22 runs of 12.
    expect(plans).toBe(11 * 24);
    expect(tuneRuns).toBe(22);
    expect(errors).toEqual([]);

    // Exactly one row, of yesterday, with the current way and ten others.
    const rows = kept(TUNE_KEY);
    expect(rows).toHaveLength(1);
    const day = JSON.parse(rows[0]!.value!) as { base: string };
    const days = tuneRows(rows, day.base);
    expect(days[0]!.date).toBe(DATE);
    expect(Object.keys(days[0]!.ways)).toHaveLength(11);
    expect(Object.keys(days[0]!.ways)[0]).toBe('0.02|0.01|91|90|0|100');

    // The status for tab Instellingen, set in the same run.
    const view = second.status().tune!;
    expect(view).toMatchObject({
      days: 1,
      need: 14,
      from: DATE,
      to: DATE,
      redo: false,
      yardstick: { etaPct: 91, measured: false },
    });
    expect(view.settings.map(x => [x.id, x.values.length, x.why])).toEqual([
      ['minProfitEur', 4, 'few'],
      ['switchEur', 2, 'few'],
      ['eta', 0, 'few'],
      ['endValuePct', 2, 'few'],
      ['minDayEur', 2, 'few'],
    ]);
    // Yesterday is the day worked out: the example before saving has it.
    expect(
      view.settings[0]!.values.every(v => typeof v.yesterday === 'number')
    ).toBe(true);

    // 0.5.6: the strategies keep 14 days for "how close to perfect?": the
    // one day with data has both plans with perfect knowledge, the card of
    // the strategies still its own 7 days.
    const strat = second.status().strategies!;
    expect(strat.dates).toEqual([DATE]);
    expect(strat.perfect).toHaveLength(1);
    expect(strat.perfect![0]).toMatchObject({ date: DATE, quarters: 96 });
    expect(strat.perfect![0]!.best!).toBeLessThanOrEqual(
      strat.perfect![0]!.rules! + 0.005
    );
    expect(strat.perfectTodo).toBe(0);
    expect(strat.missing).toHaveLength(6); // the card's other six days

    // Done for today: no more plans for it, the view stays.
    for (let k = 0; k < 3; k++) expect((await run(second)).tune).toBe(0);
    expect(second.status().tune).toEqual(view);
    expect(kept(TUNE_KEY)).toHaveLength(1);
  }, 300_000);

  it('a house without panels gets its recalculation too, the solar advice none', async () => {
    // Yesterday without any sun, measured and forecast (roof and dc).
    const s = yesterdayKept(() => 0);
    const errors: unknown[][] = [];
    const clock = { now: (DAY + 86400 + 2 * 3600) * 1000 }; // 02:00
    const kept = (key: string) => s.readContextFor(['ems:eval'], 0, 2e10, key);
    const svc = service(s, clock, errors);
    let plans = 0;
    let solar = 0;
    for (let k = 0; k < 120 && kept(TUNE_KEY).length === 0; k++) {
      const n = await run(svc);
      plans += n.tune;
      solar += n.solar;
    }
    expect(errors).toEqual([]);
    // No day for the solar advice: nothing to say about panels.
    expect(solar).toBe(0);
    expect(kept(SOLAR_EVAL_KEY)).toHaveLength(0);
    // The recalculation has its row of yesterday, with all eleven ways.
    expect(plans).toBe(11 * 24);
    const rows = kept(TUNE_KEY);
    expect(rows).toHaveLength(1);
    const day = JSON.parse(rows[0]!.value!) as { base: string };
    const days = tuneRows(rows, day.base);
    expect(days[0]!.date).toBe(DATE);
    expect(Object.keys(days[0]!.ways)).toHaveLength(11);
    expect(svc.status().tune).toMatchObject({ days: 1, from: DATE, to: DATE });
  }, 300_000);
});
