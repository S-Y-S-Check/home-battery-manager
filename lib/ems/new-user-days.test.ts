import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate } from '../db/types';
import { costBridge } from '../view/cost-bridge';
import type { DeviceSnapshot } from '../webapi/devices';
import type { EvalDay } from './evaluate';
import { evaluationRows } from './evaluate-day';
import { ShadowService } from './shadow';
import { strategyRows } from './strategies';

/**
 * 0.7.2 (a walk through the app as a new user): the days it works out for
 * somebody who has the battery and little else. Without a meter at the
 * battery's socket its own use stands in the use of the house already; and a
 * grid meter that gives 0 W all day measures nothing. Made-up house.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;
const startS = (date: string): number =>
  Date.parse(`${date}T00:00:00+01:00`) / 1000;
const DAYS = ['2026-12-08', '2026-12-09', '2026-12-10'];
const SPOT = 0.1;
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

/** What each device measured in a quarter (W), and the charge (%). */
type Quarter = (q: number) => Record<string, number>;

function house(at: Quarter, plug: boolean, days = DAYS) {
  const s = new SqliteStorage(sqlite, null);
  const names = Object.keys(at(0));
  const ids = new Map(
    names.map(key => {
      const [deviceId = '', capability = ''] = key.split('/');
      return [
        key,
        s.ensureSignal(
          {
            ...{ key, deviceId, capability, deviceName: deviceId },
            ...{ title: capability, units: 'W', kind: 'gauge' as const },
          },
          startS(DAYS[0]!)
        ),
      ];
    })
  );
  for (const date of days) {
    const day = startS(date);
    const rows: Aggregate[] = [];
    for (let q = 0; q < 96; q++) {
      for (const [key, v] of Object.entries(at(q))) {
        rows.push({
          ...{ signalId: ids.get(key)!, ts: day + q * 900, n: 15 },
          ...{ mean: v, min: v, max: v, first: v, last: v },
          ...{ delta: null, rise: null },
        });
      }
    }
    s.writeAggregates('quarter', rows);
    s.writeContext(
      Array.from({ length: 96 }, (_, q) => ({
        ts: day + q * 900 + 90,
        source: 'ems:shadow',
        key: 'run',
        value: JSON.stringify({ a0: 'HOLD' }),
      }))
    );
  }
  const priced = [...new Set([...days, ...DAYS, '2026-12-11', '2026-12-14'])];
  s.writeContext(
    priced.map(date => ({
      ts: startS(date) - 39_300,
      source: 'ems:prices',
      key: 'actual',
      value: JSON.stringify({
        date,
        at: 0,
        prices: Array<number>(96).fill(0.242),
        spots: Array<number>(96).fill(SPOT),
      }),
    }))
  );
  const said: Array<[string, string]> = [];
  const clock = { now: (startS('2026-12-11') + 7.5 * 3600) * 1000 };
  const settings = new Map<string, unknown>([
    [
      'roles',
      {
        current: {
          grid: ref('p1'),
          ...(plug ? { 'battery_meter:bat': ref('sock') } : {}),
        },
        history: [],
      },
    ],
  ]);
  const now = at(30);
  const errors: unknown[][] = [];
  const service = new ShadowService({
    settings: () => ({ get: k => settings.get(k) }),
    storage: () => s,
    devices: async () => [
      dev('bat', 'homey:app:nl.syscheck.ems:battery', {
        measure_battery: cap(10),
        battery_last_update: cap('x', new Date(clock.now - 1e4).toISOString()),
        battery_min_soc: cap(10),
        measure_power: cap(now['bat/measure_power'] ?? 0),
      }),
      dev('p1', 'x:p1', { measure_power: cap(now['p1/measure_power']) }),
      dev('sock', 'x:sock', { measure_power: cap(37) }),
    ],
    energy: () => ({
      getDynamicElectricityUserCosts: async () => ({
        mathExpression: '{{ (0.1 + [[price]]) * 1.21 }}',
      }),
      getDynamicElectricityPrices: async (date: string) => ({
        pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
          periodStart: new Date((startS(date) + i * 900) * 1e3).toISOString(),
          periodEnd: new Date(
            (startS(date) + (i + 1) * 900) * 1e3
          ).toISOString(),
          value: SPOT,
        })),
      }),
    }),
    message: async (kind, text) => void said.push([kind, text]),
    timeZone: () => 'Europe/Amsterdam',
    now: () => clock.now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: (...a) => errors.push(a),
  });
  const evals = (): EvalDay[] =>
    evaluationRows(
      s.readContextFor(['ems:eval'], 0, 4e9, 'day')
    ) as unknown as EvalDay[];
  return { s, service, clock, settings, said, errors, days: evals };
}

describe('a past day without a meter at the battery', () => {
  // 300 W in the house; the battery is empty and takes 37 W for itself.
  const plug = (): Record<string, number> => ({
    'p1/measure_power': 337,
    'sock/measure_power': 37,
    'bat/measure_battery': 10,
  });
  const none = (): Record<string, number> => ({
    'p1/measure_power': 337,
    'bat/measure_power': 0,
    'bat/measure_battery': 10,
  });

  it('is worked out as one with a meter there: its own use counts once', async () => {
    const at = async (q: Quarter, has: boolean) => {
      const h = house(q, has);
      await h.service.runOnce();
      expect(h.errors).toEqual([]);
      expect(h.days()).toHaveLength(3);
      return h.days();
    };
    const [has, not] = [await at(plug, true), await at(none, false)];
    for (const d of [...has, ...not]) {
      // An empty battery does nothing, whoever steers it.
      expect(d.app.net).toBeCloseTo(d.measured!.net, 2);
      // 37 W all day at € 0,242: that is what the battery costs, no loss.
      expect(d.split!.standby).toBeCloseTo(0.21, 2);
      expect(Math.abs(d.split!.loss)).toBeLessThan(0.02);
      expect(d.measured!.net - d.none.cost).toBeCloseTo(0.21, 1);
    }
    // The same day, but for the kWh of the house: with a meter 300 W, without
    // one what the other sheets show as well.
    const kwh = (d: EvalDay) => ({ ...d, houseKwh: 0 });
    expect(not.map(kwh)).toEqual(has.map(kwh));
    expect([has[0]!.houseKwh, not[0]!.houseKwh]).toEqual([7.2, 8.09]);
  });

  // "Wat had elke strategie gekost?", with a stand-by of his own (60 W).
  it('… also under every strategy, with the number of Instellen, Accu', async () => {
    const at = async (q: Quarter, has: boolean) => {
      const h = house(q, has);
      h.settings.set('planSettings', { ownW: 60 });
      const rows = () => [
        ...strategyRows(
          h.s.readContextFor(['ems:strat'], 0, 4e9, 'day')
        ).values(),
      ];
      for (let k = 0; k < 20 && rows().length < 3; k++) {
        await h.service.runOnce();
        h.clock.now += 6 * 60_000;
      }
      expect(h.errors).toEqual([]);
      expect(rows()).toHaveLength(3);
      return rows();
    };
    const grid = { 'p1/measure_power': 360 };
    const has = await at(
      () => ({ ...plug(), ...grid, 'sock/measure_power': 60 }),
      true
    );
    const not = await at(() => ({ ...none(), ...grid }), false);
    // 300 W all day without a battery, at € 0,242.
    expect(has[0]!.eur.none).toBeCloseTo(1.74, 2);
    expect(not).toEqual(has);
  });
});

describe('a grid meter that gives 0 W all day', () => {
  // A battery without a meter linked to it, and sun on the roof.
  const silent = (): Record<string, number> => ({
    'p1/measure_power': 0,
    'bat/measure_power': -200,
    'bat/measure_battery': 40,
  });
  const real = (): Record<string, number> => ({
    ...silent(),
    'p1/measure_power': 250,
  });
  const run = async (at: Quarter) => {
    const h = house(at, false);
    // From 07:30 to 11:30, every five minutes.
    for (let i = 0; i < 49; i++) {
      await h.service.runOnce();
      h.clock.now += 300_000;
    }
    expect(h.errors).toEqual([]);
    return h;
  };

  it('is not worked out, and nobody is told what his power cost', async () => {
    const h = await run(silent);
    expect(h.days()).toEqual([]);
    expect(h.said.map(m => m[0])).not.toContain('day');
    // With a meter that measures the same house gets both.
    const r = await run(real);
    expect(r.days()).toHaveLength(3);
    expect(r.said.map(m => m[0])).toContain('day');
  });

  it('… but that the meter measures nothing: once, and what to do', async () => {
    const h = await run(silent);
    const told = h.said.filter(m => m[0] === 'problem');
    expect(told).toHaveLength(1);
    expect(told[0]![1]).toContain('staat al langer dan een uur stil op 0 W');
    expect(told[0]![1]).toContain('Zet een waterkoker aan');
  });

  it('… also before the first plan, and not while Live steers or on Uit', async () => {
    const morning = async (days: string[], mode: string) => {
      const h = house(silent, false, days);
      h.settings.set('emsMode', mode);
      for (let i = 0; i < 49; i++) {
        await h.service.runOnce();
        h.clock.now += 300_000;
      }
      return {
        code: h.service.status().errorCode,
        said: h.said.filter(m => m[1].includes('tellen deze dagen niet mee')),
      };
    };
    // Only what was recorded today: no full day, so no plan.
    const first = await morning(['2026-12-11'], 'shadow');
    expect(first.code).toBe('profile_wait');
    expect(first.said).toHaveLength(1);
    expect((await morning(DAYS, 'live')).said).toEqual([]);
    expect((await morning(DAYS, 'off')).said).toEqual([]);
  });
});

describe('the message about the week', () => {
  const WEEK = [7, 8, 9, 10, 11, 12, 13].map(
    d => `2026-12-${String(d).padStart(2, '0')}`
  );
  const at = (): Record<string, number> => ({
    'p1/measure_power': 337,
    'bat/measure_power': 0,
    'bat/measure_battery': 10,
  });
  const monday = async (live: boolean) => {
    const h = house(at, false, WEEK);
    h.clock.now = (startS('2026-12-14') + 7.5 * 3600) * 1000;
    if (live) {
      h.s.writeContext(
        WEEK.flatMap(date =>
          Array.from({ length: 288 }, (_, i) => ({
            ts: startS(date) + i * 300 + 90,
            source: 'ems:exec',
            key: 'run',
            value: JSON.stringify({ lv: 1 }),
          }))
        )
      );
    }
    await h.service.runOnce();
    return h.said.find(m => m[0] === 'week')![1];
  };

  it('in Schaduw it is about the plan, in Live about the app', async () => {
    const shadow = await monday(false);
    expect(shadow).toContain('want de app stuurde niet: met zijn plan was je');
    expect(shadow).not.toContain('met de app was je');
    const live = await monday(true);
    expect(live).toContain('met de app was je');
    expect(live).not.toContain('op papier');
  });
});

describe('what the money is named after', () => {
  it('never a loss or the stand-by when the battery earned', () => {
    const b = costBridge({ standby: 0, loss: -0.3, shift: 0.1, sun: 0 })!;
    expect(b.total).toBeLessThan(0);
    expect(b.main).toBe('shift');
    expect(
      costBridge({ standby: 0, loss: -0.3, shift: 0, sun: 0 })!.main
    ).toBeNull();
    // What it cost keeps its name.
    expect(
      costBridge({ standby: 0.3, loss: 0.1, shift: 0, sun: 0 })!.main
    ).toBe('standby');
  });
});
