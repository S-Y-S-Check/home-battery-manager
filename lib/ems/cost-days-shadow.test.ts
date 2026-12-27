import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import { EVAL_VERSION, type EvalDay } from './evaluate';
import { evaluationRows } from './evaluate-day';
import { ShadowService } from './shadow';
import { strategyRows } from './strategies';

/**
 * 0.6.9: the service and the days it works out: the price of the next day,
 * days of an older version, a new formula. Made-up house.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;
const AMS = 'Europe/Amsterdam';
const startS = (date: string): number =>
  Date.parse(`${date}T00:00:00+01:00`) / 1000;
const plus = (date: string, n: number): string =>
  new Date(Date.parse(`${date}T12:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);
const cap = (value: unknown, lastUpdated: string | null = null) => ({
  value,
  lastUpdated,
  units: null,
  title: null,
});
const dev = (
  id: string,
  driverId: string,
  caps: Record<string, unknown>
): DeviceSnapshot =>
  ({
    id,
    name: id,
    className: null,
    driverId,
    zoneId: null,
    zoneName: null,
    available: true,
    capabilities: caps,
  }) as unknown as DeviceSnapshot;
const ref = (deviceId: string) => [{ deviceId, capability: 'measure_power' }];

/** Days measured from `first`: 300 W, the battery still at `soc` %. */
function world(first: string, count: number, noPlan?: string) {
  const soc = 60;
  const s = new SqliteStorage(sqlite, null);
  const id = (key: string): number => {
    const [deviceId = '', capability = ''] = key.split('/');
    return s.ensureSignal(
      {
        ...{ key, deviceId, capability, deviceName: deviceId },
        ...{ title: capability, units: 'W', kind: 'gauge' as const },
      },
      startS(first)
    );
  };
  const ids = [
    [id('p1/measure_power'), 337],
    [id('sock/measure_power'), 37],
    [id('bat/measure_battery'), soc],
  ] as const;
  for (let d = 0; d < count; d++) {
    const day = startS(plus(first, d));
    const rows: Aggregate[] = [];
    for (let k = 0; k < 96; k++) {
      for (const [signalId, v] of ids) {
        rows.push({
          ...{ signalId, ts: day + k * 900, n: 15, mean: v, min: v, max: v },
          ...{ first: v, last: v, delta: null, rise: null },
        });
      }
    }
    s.writeAggregates('quarter', rows);
    if (plus(first, d) === noPlan) continue;
    s.writeContext([
      {
        ts: day + 90,
        source: 'ems:shadow',
        key: 'run',
        value: JSON.stringify({ a0: 'HOLD' }),
      },
    ]);
  }
  return s;
}

/** The market price of a day: the same all day. */
type Spots = Record<string, number>;
const keep = (s: SqliteStorage, spots: Spots, tax = 0.1): void =>
  s.writeContext(
    Object.entries(spots).map(([date, spot]) => ({
      ts: startS(date) - 39_300,
      source: 'ems:prices',
      key: 'actual',
      value: JSON.stringify({
        date,
        at: 0,
        prices: Array<number>(96).fill(
          Math.round((spot + tax) * 1.21 * 1e4) / 1e4
        ),
        spots: Array<number>(96).fill(spot),
      }),
    }))
  );

function service(
  s: SqliteStorage,
  clock: { now: number },
  spots: Spots,
  formula: { tax: number },
  errors: unknown[][] = []
): ShadowService {
  const settings = new Map<string, unknown>([
    [
      'roles',
      {
        current: { grid: ref('p1'), 'battery_meter:bat': ref('sock') },
        history: [],
      },
    ],
  ]);
  return new ShadowService({
    settings: () => ({ get: k => settings.get(k) }),
    storage: () => s,
    devices: async () => [
      dev('bat', 'homey:app:nl.syscheck.ems:battery', {
        measure_battery: cap(60),
        battery_last_update: cap('x', new Date(clock.now - 1e4).toISOString()),
        battery_min_soc: cap(10),
        measure_power: cap(0),
      }),
      dev('p1', 'x:p1', { measure_power: cap(337) }),
      dev('sock', 'x:sock', { measure_power: cap(37) }),
    ],
    energy: () => ({
      getDynamicElectricityUserCosts: async () => ({
        mathExpression: `{{ (${formula.tax} + [[price]]) * 1.21 }}`,
      }),
      getDynamicElectricityPrices: async (date: string) => {
        const spot = spots[date];
        if (spot === undefined) throw new Error('NotFoundError');
        return {
          pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
            periodStart: new Date((startS(date) + i * 900) * 1e3).toISOString(),
            periodEnd: new Date(
              (startS(date) + (i + 1) * 900) * 1e3
            ).toISOString(),
            value: spot,
          })),
        };
      },
    }),
    timeZone: () => AMS,
    now: () => clock.now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: (...a) => errors.push(a),
  });
}
const evals = (s: SqliteStorage): EvalDay[] =>
  evaluationRows(
    s.readContextFor(['ems:eval'], 0, 4e9, 'day')
  ) as unknown as EvalDay[];
const at = (s: SqliteStorage, date: string): EvalDay =>
  evals(s).find(d => d.date === date)!;

describe('the kWh behind the amounts (0.7.0)', () => {
  const spots = { '2026-12-08': 0.1, '2026-12-09': 0.2, '2026-12-10': 0.3 };
  // As the app of before left it: the same days, without the kWh.
  const before = async (change: (d: EvalDay) => EvalDay) => {
    const s = world('2026-12-08', 2);
    keep(s, spots);
    const clock = { now: (startS('2026-12-10') + 1800) * 1000 };
    await service(s, clock, spots, { tax: 0.1 }).runOnce();
    const full = evals(s);
    const old = full.map(d => {
      const split = { ...d.split! };
      delete split.kwh;
      return change({ ...d, split });
    });
    s.writeContext(
      old.map((d, i) => ({
        ts: clock.now / 1000 + 1 + i,
        ...{ source: 'ems:eval', key: 'day', value: JSON.stringify(d) },
      }))
    );
    const rows = () => s.readContextFor(['ems:eval'], 0, 4e9, 'day').length;
    const n = rows();
    clock.now += 60_000;
    const errors: unknown[][] = [];
    const svc = service(s, clock, spots, { tax: 0.1 }, errors);
    const run = async (): Promise<void> => {
      await svc.runOnce();
      expect(svc.status().lastError).toBeNull();
      clock.now += 1_900_000;
    };
    return { s, full, old, rows, n, run, errors };
  };

  it('are added once to the days of before; no amount changes', async () => {
    const w = await before(d => d);
    expect(w.full).toHaveLength(2);
    // 37 W all day, at the mean price of that day.
    expect(w.full[0]!.split!.kwh!.standbyKwh).toBeCloseTo(0.888, 4);
    await w.run();
    expect(evals(w.s)).toEqual(w.full);
    expect(w.rows()).toBe(w.n + 2);
    await w.run();
    expect(w.rows()).toBe(w.n + 2);
    expect(w.errors).toEqual([]);
  });

  it('not when the day would have other amounts now; those stay', async () => {
    const w = await before(d =>
      d.date === '2026-12-09'
        ? { ...d, split: { ...d.split!, standby: 9.99 } }
        : d
    );
    await w.run();
    const day = at(w.s, '2026-12-09');
    expect(day.split).toEqual({ ...w.old[0]!.split, kwh: null });
    expect(at(w.s, '2026-12-08')).toEqual(w.full[1]);
    await w.run();
    expect(w.rows()).toBe(w.n + 2);
  });
});

describe('the days the service works out (0.6.9)', () => {
  it('the charge at the end at the price of today; the strategies too', async () => {
    const s = world('2026-12-08', 2);
    const spots = { '2026-12-08': 0.1, '2026-12-09': 0.2, '2026-12-10': 0.3 };
    keep(s, spots);
    const clock = { now: (startS('2026-12-10') + 1800) * 1000 };
    const errors: unknown[][] = [];
    const svc = service(s, clock, spots, { tax: 0.1 }, errors);
    await svc.runOnce();
    expect(svc.status().lastError).toBeNull();
    expect(at(s, '2026-12-08')).toMatchObject({ dayP: 0.242, nextP: 0.363 });
    expect(at(s, '2026-12-09')).toMatchObject({ dayP: 0.363, nextP: 0.484 });
    // One day per run, not in the first one.
    for (let k = 0; k < 4; k++) {
      clock.now += 300_000;
      await svc.runOnce();
    }
    const strat = strategyRows(s.readContextFor(['ems:strat'], 0, 4e9, 'day'));
    expect(strat.get('2026-12-09')).toMatchObject({
      dayP: 0.363,
      nextP: 0.484,
    });
    // Each of them once.
    expect(s.readContextFor(['ems:strat'], 0, 4e9, 'day')).toHaveLength(2);
    expect(s.readContextFor(['ems:eval'], 0, 4e9, 'day')).toHaveLength(2);
    expect(errors).toEqual([]);
  });

  it('provisional without those prices, done again once they are there', async () => {
    const s = world('2026-12-09', 1);
    const spots: Spots = { '2026-12-09': 0.2 };
    keep(s, spots);
    const clock = { now: (startS('2026-12-10') + 1800) * 1000 };
    const svc = service(s, clock, spots, { tax: 0.1 });
    // No prices of the 10th: the plan goes on with a guess, but no guess is
    // ever the price of a day that has to be paid.
    await svc.runOnce();
    expect(evals(s)).toHaveLength(1);
    expect(at(s, '2026-12-09').nextP).toBeNull();
    // Power by the Hour could give a plan; here: the row of such a run.
    const { net } = await provisional(s, clock);
    // Homey Energie answers again.
    spots['2026-12-10'] = 0.4;
    clock.now += 31 * 60_000;
    await svc.runOnce();
    const d = at(s, '2026-12-09');
    expect(d.nextP).toBeCloseTo(0.605, 6);
    // 40 % of 7,2 kWh more than nothing above the reserve of 30 %.
    expect(d.measured!.net).toBeLessThan(net - 0.2);
    const n = s.readContextFor(['ems:eval'], 0, 4e9, 'day').length;
    clock.now += 31 * 60_000;
    await svc.runOnce();
    expect(s.readContextFor(['ems:eval'], 0, 4e9, 'day')).toHaveLength(n);
  });

  /** The day as worked out while the prices of the 10th were not known. */
  async function provisional(s: SqliteStorage, clock: { now: number }) {
    const other = service(s, clock, { '2026-12-09': 0.2 }, { tax: 0.1 });
    (
      other as unknown as { deps: { dapPrices: () => Promise<unknown> } }
    ).deps.dapPrices = async () => ({
      prices: [
        {
          ...{ deviceName: 'x', driverType: 'dap15', priceInterval: 15 },
          slots: Array.from({ length: 90 }, (_, i) => ({
            time: new Date(clock.now + i * 900_000).toISOString(),
            importPrice: 0.3,
            marketPrice: 0.3,
            isForecast: false,
          })),
        },
      ],
    });
    await other.runOnce();
    const d = at(s, '2026-12-09');
    expect(other.status().lastError).toBeNull();
    expect(d.nextP).toBeNull();
    return { net: d.measured!.net };
  }

  it('older days of an older version are done again, two per half hour', async () => {
    // On 5 December the app had no plan: that day is never worked out.
    const s = world('2026-11-20', 20, '2026-12-05');
    const all: Spots = {};
    for (let d = 0; d <= 20; d++) all[plus('2026-11-20', d)] = 0.1 + d / 100;
    keep(s, all);
    // As 0.6.8 kept them.
    s.writeContext(
      Array.from({ length: 20 }, (_, d) => ({
        ts: startS(plus('2026-11-20', d + 1)) + 600,
        source: 'ems:eval',
        key: 'day',
        value: JSON.stringify({ v: 8, date: plus('2026-11-20', d) }),
      })).filter(r => !r.value.includes('2026-12-05'))
    );
    const clock = { now: (startS('2026-12-10') + 1800) * 1000 };
    const svc = service(s, clock, all, { tax: 0.1 });
    const old: number[] = [];
    for (let k = 0; k < 7; k++) {
      await svc.runOnce();
      old.push(evals(s).filter(d => d.v !== EVAL_VERSION).length);
      clock.now += 31 * 60_000;
    }
    // First the last 14 days, 7 per half hour; then the 6 before them.
    expect(old).toEqual([12, 6, 4, 2, 0, 0, 0]);
    expect(s.getMeta('evalRedone')).toBe(String(EVAL_VERSION));
    // The days add up: each end counts at the price the next one starts at.
    const list = [...evals(s)].reverse();
    for (let k = 1; k < list.length; k++) {
      if (list[k]!.date === '2026-12-06') continue;
      expect(list[k]!.dayP).toBe(list[k - 1]!.nextP);
    }
    // In the place of the old row, for a report of that month.
    const rows = s.readContextFor(['ems:eval'], 0, 4e9, 'day');
    expect(rows.filter(r => r.ts === startS('2026-11-21') + 601)).toHaveLength(
      1
    );
  });

  it('the energy tax of 2027 filled in on 4 January: from 1 January on', async () => {
    const s = world('2026-12-30', 5);
    const spots: Spots = {};
    for (let d = 0; d < 6; d++) spots[plus('2026-12-30', d)] = 0.1;
    const tax = { tax: 0.09161 };
    keep(s, spots, tax.tax);
    const clock = { now: (startS('2027-01-04') + 1800) * 1000 };
    const svc = service(s, clock, spots, tax);
    await svc.runOnce();
    const price = (x: number): number =>
      Math.round((0.1 + x) * 1.21 * 1e4) / 1e4;
    expect(evals(s).map(d => d.dayP)).toEqual(
      Array<number>(5).fill(price(0.09161))
    );
    tax.tax = 0.08802;
    clock.now += 300_000; // the next run, no half hour of waiting
    await svc.runOnce();
    expect(
      [...evals(s)].reverse().map(d => [d.date.slice(5), d.dayP, d.nextP])
    ).toEqual([
      ['12-30', price(0.09161), price(0.09161)],
      ['12-31', price(0.09161), price(0.08802)],
      ['01-01', price(0.08802), price(0.08802)],
      ['01-02', price(0.08802), price(0.08802)],
      ['01-03', price(0.08802), price(0.08802)],
    ]);
  });

  it('filled in on 25 January: the days before the last 14 too, over a restart', async () => {
    const s = world('2026-12-30', 26);
    const spots: Spots = {};
    for (let d = 0; d < 27; d++) spots[plus('2026-12-30', d)] = 0.1;
    const tax = { tax: 0.09161 };
    keep(s, spots, tax.tax);
    const clock = { now: (startS('2027-01-14') + 1800) * 1000 };
    // Worked out day by day, as an app that runs all the time.
    for (let d = 14; d <= 25; d++) {
      clock.now = (startS(plus('2026-12-31', d)) + 1800) * 1000;
      const svc = service(s, clock, spots, tax);
      for (let k = 0; k < 3; k++) {
        await svc.runOnce();
        clock.now += 31 * 60_000;
      }
    }
    const price = (x: number): number =>
      Math.round((0.1 + x) * 1.21 * 1e4) / 1e4;
    const old = () =>
      evals(s)
        .filter(d => d.date >= '2027-01-01' && d.dayP === price(0.09161))
        .map(d => d.date);
    expect(old()).toHaveLength(24);
    expect(s.getMeta('evalRedone')).toBe(String(EVAL_VERSION));
    tax.tax = 0.08802;
    let svc = service(s, clock, spots, tax);
    for (let k = 0; k < 14; k++) {
      if (k === 4) svc = service(s, clock, spots, tax);
      await svc.runOnce();
      clock.now += 31 * 60_000;
    }
    expect(old()).toEqual([]);
    expect(evals(s).find(d => d.date === '2026-12-31')!.dayP).toBe(
      price(0.09161)
    );
    expect(s.getMeta('evalRedone')).toBe(String(EVAL_VERSION));
  });
});
