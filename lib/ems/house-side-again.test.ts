import { describe, expect, it, vi } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate } from '../db/types';
import { META } from '../recorder/summarizer';
import { REPORT_KEY, REPORT_SOURCE, reportDays } from '../report/day';
import { withHouseSide } from '../roles/house-side';
import { houseSideKeys } from '../roles/house-side-history';
import { HOUSE_SIDE } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';
import { EVAL_VERSION, type EvalDay } from './evaluate';
import { evaluationRows } from './evaluate-day';
import { daysAgain, SIDE_SINCE_META } from './house-side-again';
import { ShadowService } from './shadow';
import { SOLAR_EVAL_KEY } from './solar-replay';
import { strategyRows } from './strategies';
import { TUNE_KEY } from './tune';
import { ENERGY_KEY, ENERGY_SOURCE, energyDays } from './year-energy';

/**
 * 0.7.2: a home without a meter at the battery that ran an earlier version for
 * weeks: the days it worked out then took the sun on the battery's own panels
 * for charging. Made-up house: 300 W all day, 400 W of sun on the battery from
 * 10:00 to 15:00, a battery that holds.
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
const FIRST = '2026-11-20';
const HOUSE = 300;
const SUN = 400;
const sunAt = (q: number): number => (q >= 40 && q < 60 ? SUN : 0);
/** What the house really used (kWh a day), and what the app made of it. */
const TRUE_KWH = 7.2;
const SEEN_KWH = 5.7;

function database(days: number): SqliteStorage {
  const s = new SqliteStorage(sqlite, null);
  const id = (key: string): number => {
    const [deviceId = '', capability = ''] = key.split('/');
    return s.ensureSignal(
      {
        ...{ key, deviceId, capability, deviceName: deviceId },
        ...{ title: capability, units: 'W', kind: 'gauge' as const },
      },
      startS(FIRST)
    );
  };
  const ids = {
    p1: id('p1/measure_power'),
    own: id('bat/measure_power'),
    pv: id('pv/measure_power'),
    soc: id('bat/measure_battery'),
  };
  for (let d = 0; d < days; d++) {
    const day = startS(plus(FIRST, d));
    const rows: Aggregate[] = [];
    for (let q = 0; q < 96; q++) {
      for (const [signalId, v] of [
        [ids.p1, HOUSE],
        [ids.own, sunAt(q)],
        [ids.pv, sunAt(q)],
        [ids.soc, 60],
      ] as const) {
        rows.push({
          ...{ signalId, ts: day + q * 900, n: 15, mean: v, min: v, max: v },
          ...{ first: v, last: v, delta: null, rise: null },
        });
      }
    }
    s.writeAggregates('quarter', rows);
    s.writeContext([
      {
        ts: day + 90,
        source: 'ems:shadow',
        key: 'run',
        value: JSON.stringify({ a0: 'HOLD' }),
      },
      {
        ts: day - 39_300,
        source: 'ems:prices',
        key: 'actual',
        value: JSON.stringify({
          date: plus(FIRST, d),
          at: 0,
          prices: Array<number>(96).fill(0.25),
          spots: Array<number>(96).fill(0.1),
        }),
      },
    ]);
  }
  return s;
}

const ref = (deviceId: string) => [{ deviceId, capability: 'measure_power' }];
const device = (
  id: string,
  driverId: string,
  caps: Record<string, unknown>
): DeviceSnapshot =>
  ({
    ...{ id, name: id, className: null, driverId, zoneId: null },
    available: true,
    capabilities: Object.fromEntries(
      Object.entries(caps).map(([k, v]) => [
        k,
        typeof v === 'object' && v !== null
          ? v
          : { value: v, lastUpdated: null, units: null, title: k },
      ])
    ),
  }) as unknown as DeviceSnapshot;

/** `side` false: as the app was before. `history`: of the roles. */
function service(
  s: SqliteStorage,
  clock: { now: number },
  side: boolean,
  history: unknown[] = []
): ShadowService {
  const settings = new Map<string, unknown>([
    ['roles', { current: { grid: ref('p1'), pv_dc: ref('pv') }, history }],
  ]);
  const own = 'homey:app:nl.syscheck.ems:';
  return new ShadowService({
    settings: () => ({ get: k => settings.get(k) }),
    storage: () => s,
    devices: async () => {
      const list = [
        device('bat', `${own}battery`, {
          measure_battery: 60,
          battery_last_update: {
            value: 'x',
            lastUpdated: new Date(clock.now - 1e4).toISOString(),
          },
          battery_min_soc: 10,
          measure_power: 0,
        }),
        device('pv', `${own}pv`, { measure_power: 0 }),
        device('p1', 'x:p1', { measure_power: HOUSE }),
      ];
      return side ? withHouseSide(list, () => null) : list;
    },
    energy: () => ({
      getDynamicElectricityUserCosts: async () => ({
        mathExpression: '{{ [[price]] + 0.15 }}',
      }),
      getDynamicElectricityPrices: async (date: string) => ({
        pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
          periodStart: new Date((startS(date) + i * 900) * 1e3).toISOString(),
          periodEnd: new Date(
            (startS(date) + (i + 1) * 900) * 1e3
          ).toISOString(),
          value: 0.1,
        })),
      }),
    }),
    timeZone: () => AMS,
    now: () => clock.now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: () => undefined,
  });
}

const DAYS = 18;
const TODAY = plus(FIRST, DAYS);

/** Plan runs, each followed by the step of the report. */
async function runs(
  svc: ShadowService,
  clock: { now: number },
  n: number,
  minutes = 31
): Promise<void> {
  for (let k = 0; k < n; k++) {
    await svc.runOnce();
    expect(svc.status().lastError).toBeNull();
    await (svc as unknown as { reportStep(): Promise<void> }).reportStep();
    clock.now += minutes * 60_000;
  }
}
const kwh = (s: SqliteStorage) => {
  const all = (source: string, key: string) =>
    s.readContextFor([source], 0, 4e9, key);
  const evals = evaluationRows(all('ems:eval', 'day')) as unknown as EvalDay[];
  const sum = (xs: Array<number | null>): number =>
    Math.round(xs.reduce<number>((t, x) => t + (x ?? 0), 0)) / 1000;
  return {
    evals: evals.map(d => d.houseKwh),
    energy: energyDays(all(ENERGY_SOURCE, ENERGY_KEY)).map(d => d.houseKwh),
    report: new Map(
      reportDays(all(REPORT_SOURCE, REPORT_KEY)).map(d => [d.date, sum(d.h)])
    ),
    strat: [...strategyRows(all('ems:strat', 'day')).values()].length,
  };
};

describe('the days of before, once (0.7.2)', () => {
  it('all of them are right after the update, each once', async () => {
    const s = database(DAYS);
    const clock = { now: (startS(TODAY) + 1800) * 1000 };
    await runs(service(s, clock, false), clock, 24);
    // The days before the last 14 it did when those were new.
    const one = s
      .readContextFor(['ems:eval'], 0, 4e9, 'day')
      .find(r => (JSON.parse(r.value!) as EvalDay).houseKwh === SEEN_KWH)!;
    s.writeContext(
      Array.from({ length: DAYS - 14 }, (_, d) => ({
        ...one,
        ts: startS(plus(FIRST, d + 1)) + 600,
        value: JSON.stringify({
          ...(JSON.parse(one.value!) as EvalDay),
          date: plus(FIRST, d),
        }),
      }))
    );
    const before = kwh(s);
    expect(before.evals).toEqual(Array(DAYS).fill(SEEN_KWH));
    expect(before.energy).toEqual(Array(DAYS).fill(SEEN_KWH));
    expect(before.report.size).toBeGreaterThan(7);
    expect(new Set(before.report.values())).toEqual(new Set([SEEN_KWH]));
    expect(s.getMeta(SIDE_SINCE_META)).toBeNull();

    // The update, with a restart in the middle.
    const asked = vi.spyOn(s, 'readContextFor');
    await runs(service(s, clock, true), clock, 3);
    const last = service(s, clock, true);
    await runs(last, clock, 12);
    // The report does one day per run, when nothing else is to be done.
    await runs(last, clock, 50, 5);
    const after = kwh(s);
    // The day that ended meanwhile was not measured: no row of it.
    expect(after.evals).toEqual(Array(DAYS).fill(TRUE_KWH));
    expect(after.energy.slice(0, DAYS)).toEqual(Array(DAYS).fill(TRUE_KWH));
    for (const date of before.report.keys()) {
      expect([date, after.report.get(date)]).toEqual([date, TRUE_KWH]);
    }
    expect(s.getMeta('evalRedone')).toBe(String(EVAL_VERSION));

    // The strategies: each of the last days once more, none of before counts.
    const since = Number(s.getMeta(SIDE_SINCE_META));
    const strat = s.readContextFor(['ems:strat'], since, 4e9, 'day');
    expect(since).toBeGreaterThan(0);
    expect(strategyRows(strat).size).toBe(before.strat);
    // Nor for the advice on the sun and on the numbers of the plan.
    for (const kind of [SOLAR_EVAL_KEY, TUNE_KEY]) {
      const from = asked.mock.calls.filter(c => c[3] === kind).map(c => c[1]);
      expect(from.length).toBeGreaterThan(0);
      expect(Math.min(...from)).toBe(since);
    }
    asked.mockRestore();

    // And then it is done: no day a third time.
    const rows = () =>
      ['ems:eval', ENERGY_SOURCE, REPORT_SOURCE].map(
        x => s.readContextFor([x], 0, 4e9, 'day').length
      );
    const n = rows();
    await runs(service(s, clock, true), clock, 6);
    expect(rows()).toEqual(n);
  }, 60_000);

  it('what the page asks between two runs reads the same', async () => {
    const s = database(4);
    // It is 15:00 on the fourth day.
    const nowS = startS(plus(FIRST, 3)) + 15 * 3600;
    s.setMeta(META.quarterNext, String(nowS));
    const svc = service(s, { now: (nowS + 60) * 1000 }, true);
    await svc.runOnce();
    expect(svc.status().lastError).toBeNull();
    const today = svc.usageToday()!;
    expect(today.houseKwh).toBeCloseTo((HOUSE * 15) / 1000, 6);
    // Its group: it was never out, but the app can look.
    expect(svc.findGroup()).toEqual({ socket: true, found: null });
  });

  it('empty asks for it once more: days that came from elsewhere', () => {
    const s = database(2);
    const sides = houseSideKeys(
      [{ deviceId: 'bat', capability: HOUSE_SIDE }],
      ref('pv'),
      1
    );
    const ask = (at: number) => daysAgain(s, sides, null, at, 'evalRedone');
    expect(ask(2e9)).toEqual({ sinceS: 2e9, again: true });
    expect(ask(3e9)).toEqual({ sinceS: 2e9, again: false });
    s.setMeta(SIDE_SINCE_META, '');
    expect(ask(3e9)).toEqual({ sinceS: 3e9, again: true });
  });

  it('not in a home that had a meter at the battery: that one knew more', async () => {
    const s = database(6);
    const clock = { now: (startS(plus(FIRST, 6)) + 1800) * 1000 };
    await runs(service(s, clock, false), clock, 8);
    const before = kwh(s);
    const had = [
      {
        role: 'battery_meter:bat',
        ...ref('sock')[0],
        from: startS(FIRST),
        to: startS(plus(FIRST, 6)),
      },
    ];
    await runs(service(s, clock, true, had), clock, 8);
    expect(s.getMeta(SIDE_SINCE_META)).toBe('0');
    expect(kwh(s).evals).toEqual(before.evals);
    expect(kwh(s).energy).toEqual(before.energy);
  }, 60_000);
});
