import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import {
  insightHours,
  LEARN_B_CONFIG,
  learnProfile,
  quarterHouseW,
  withFallbackProfile,
  type LearnKeys,
} from './learner';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
// Monday 30-11-2026 00:00 local.
const MON = Date.parse('2026-11-29T23:00:00Z') / 1000;
const DAY_S = 86400;

function signal(key: string, kind: 'gauge' | 'counter' = 'gauge'): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: kind === 'counter' ? 'kWh' : 'W',
    kind,
  };
}

function agg(
  signalId: number,
  ts: number,
  mean: number | null,
  extra: Partial<Aggregate> = {}
): Aggregate {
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
    ...extra,
  };
}

const KEYS: LearnKeys = {
  gridPower: 'p1/measure_power',
  consumed: 'p1/meter_power.consumed',
  returned: 'p1/meter_power.returned',
  pvAc: ['pv/measure_power'],
  batteryAc: ['sock/measure_power'],
};

// One day of quarters: house = houseW(slot), roof and socket as given.
function fillDay(
  s: SqliteStorage,
  ids: Record<string, number>,
  dayStart: number,
  houseW: (slot: number) => number,
  opts: {
    roofW?: number;
    sockW?: number;
    skip?: number;
    noCounters?: boolean;
  } = {}
): void {
  const rows: Aggregate[] = [];
  const roof = opts.roofW ?? 0;
  const sock = opts.sockW ?? 0;
  for (let slot = 0; slot < 96 - (opts.skip ?? 0); slot++) {
    const ts = dayStart + slot * 900;
    const grid = houseW(slot) - roof + sock; // W from the grid
    const kwh = (grid * 0.25) / 1000;
    if (!opts.noCounters) {
      rows.push(
        agg(ids.consumed!, ts, null, { delta: Math.max(0, kwh) }),
        agg(ids.returned!, ts, null, { delta: Math.max(0, -kwh) })
      );
    }
    rows.push(
      agg(ids.grid!, ts, grid),
      agg(ids.pv!, ts, roof),
      agg(ids.sock!, ts, sock)
    );
  }
  s.writeAggregates('quarter', rows);
}

function storage(): { s: SqliteStorage; ids: Record<string, number> } {
  const s = new SqliteStorage(sqlite, null);
  const ids = {
    grid: s.ensureSignal(signal(KEYS.gridPower!), MON),
    consumed: s.ensureSignal(signal(KEYS.consumed!, 'counter'), MON),
    returned: s.ensureSignal(signal(KEYS.returned!, 'counter'), MON),
    pv: s.ensureSignal(signal('pv/measure_power'), MON),
    sock: s.ensureSignal(signal('sock/measure_power'), MON),
  };
  return { s, ids };
}

const config = { ...LEARN_B_CONFIG, timeZone: AMS };

describe('quarterHouseW', () => {
  it('is P1 counters + AC solar − battery AC side', () => {
    const h = quarterHouseW({
      consumed: agg(1, 0, null, { delta: 0.1 }),
      returned: agg(2, 0, null, { delta: 0 }),
      grid: agg(3, 0, 999),
      pv: [agg(4, 0, 300)],
      bat: [agg(5, 0, 37)],
    });
    expect(h).toEqual({ houseW: 400 + 300 - 37, roofW: 300, fallback: false });
  });

  it('falls back to the grid power without counters, and needs every source', () => {
    expect(
      quarterHouseW({
        consumed: undefined,
        returned: undefined,
        grid: agg(3, 0, 250),
        pv: [],
        bat: [agg(5, 0, -400)],
      })
    ).toEqual({ houseW: 650, roofW: 0, fallback: true });
    expect(
      quarterHouseW({
        consumed: undefined,
        returned: undefined,
        grid: agg(3, 0, 250),
        pv: [undefined],
        bat: [],
      })
    ).toBeNull();
  });
});

describe('learnProfile', () => {
  it('learns working days and weekends apart, newest weighing most', () => {
    const { s, ids } = storage();
    // Mon–Fri 30-11 … 04-12: 300 W, 400 W, …; Sat 05-12: 900 W.
    for (let d = 0; d < 5; d++) {
      fillDay(s, ids, MON + d * DAY_S, () => 300 + d * 100, {
        roofW: 120,
        sockW: 37,
      });
    }
    fillDay(s, ids, MON + 5 * DAY_S, () => 900);
    const r = learnProfile(s, KEYS, MON + 6 * DAY_S + 3600, config);
    expect(r.used).toEqual([
      '2026-11-30',
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
      '2026-12-05',
    ]);
    expect(r.n).toEqual({ werkdag: 5, weekend: 1 });
    expect(r.profile.weekend[40]).toBe(900);
    // Weighted by 0.5^(age/7), age from the newest day (Sat 05-12).
    const w = [5, 4, 3, 2, 1].map(age => Math.pow(0.5, age / 7));
    const expected =
      w.reduce((sum, wi, i) => sum + wi * (300 + i * 100), 0) /
      w.reduce((a, b) => a + b, 0);
    expect(r.profile.werkdag[10]).toBe(Math.round(expected));
  });

  it('skips today, thin days and faulty readings', () => {
    const { s, ids } = storage();
    fillDay(s, ids, MON, () => 300); // full
    fillDay(s, ids, MON + DAY_S, () => 300, { skip: 10 }); // 86 of 96
    fillDay(s, ids, MON + 2 * DAY_S, slot => (slot === 5 ? 30000 : 300)); // one bad quarter
    fillDay(s, ids, MON + 3 * DAY_S, () => 300); // "today"
    const r = learnProfile(s, KEYS, MON + 3 * DAY_S + 7200, config);
    expect(r.used).toEqual(['2026-11-30', '2026-12-02']);
    const bad = r.days.find(d => d.date === '2026-12-02')!;
    expect(bad.badQuarters).toBe(1);
    expect(bad.load[5]).toBeNull();
  });

  it('uses the grid power when the counters are missing', () => {
    const { s, ids } = storage();
    fillDay(s, ids, MON, () => 500, { noCounters: true, sockW: 37 });
    const r = learnProfile(s, KEYS, MON + DAY_S + 60, config);
    expect(r.days[0]!.fallbackQuarters).toBe(96);
    expect(r.profile.werkdag[0]).toBe(500);
  });

  it('0.4.4: a solar reading that hangs at night does not add to the house', () => {
    const { s, ids } = storage();
    const meterId = s.ensureSignal(signal('pv/meter_power', 'counter'), MON);
    // House 300 W all day, socket 37 W; no sun at all, but the solar
    // reading hangs at 39 W and its meter stands still.
    const rows: Aggregate[] = [];
    for (let slot = 0; slot < 96; slot++) {
      const ts = MON + slot * 900;
      const grid = 300 + 37;
      rows.push(
        agg(ids.consumed!, ts, null, { delta: (grid * 0.25) / 1000 }),
        agg(ids.returned!, ts, null, { delta: 0 }),
        agg(ids.grid!, ts, grid),
        agg(ids.pv!, ts, 39),
        agg(ids.sock!, ts, 37),
        // A meter with 0.01 kWh steps, standing still at 8000.03 kWh.
        agg(meterId, ts, 8000.03, { delta: 0, rise: 0 })
      );
    }
    s.writeAggregates('quarter', rows);
    // Without the dark check the meter finds the hang once it lasted an
    // hour; the first hour of the data still counts the 39 W.
    const before = learnProfile(s, KEYS, MON + DAY_S + 60, config);
    expect(before.profile.werkdag[1]).toBe(339);
    expect(before.profile.werkdag[8]).toBe(300);
    // With the dark check (here: before 08:00 and from 17:00 local) the
    // first hour is right too.
    const dark = (a: number): boolean => {
      const h = new Date(a * 1000).getUTCHours() + 1;
      return h < 8 || h >= 17;
    };
    const after = learnProfile(s, KEYS, MON + DAY_S + 60, { ...config, dark });
    expect(after.profile.werkdag[1]).toBe(300); // 00:15, dark
    expect(after.profile.werkdag[50]).toBe(300); // 12:30, hangs (meter)
    expect(after.profile.werkdag[70]).toBe(300); // 17:30, dark
  });

  it('0.4.27: a day too thin for the profile keeps its night, with what was missing', () => {
    const { s, ids } = storage();
    fillDay(s, ids, MON, () => 300, { sockW: 37 });
    // 13-12: the plug of the battery lost its power from 04:30 to 07:45.
    fillDay(s, ids, MON + DAY_S, () => 220, { sockW: 37 });
    s.writeAggregates(
      'quarter',
      Array.from({ length: 13 }, (_, k) =>
        agg(ids.sock!, MON + DAY_S + (18 + k) * 900, null, { n: 0 })
      )
    );
    const r = learnProfile(s, KEYS, MON + 2 * DAY_S + 60, config);
    // The profile is as it was: only the full day.
    expect(r.used).toEqual(['2026-11-30']);
    expect(r.days.map(d => d.date)).toEqual(['2026-11-30']);
    expect(r.profile.werkdag[10]).toBe(300);
    expect(r.days[0]!.night!.valid).toBe(24);
    expect(r.short).toHaveLength(1);
    const d = r.short[0]!;
    expect(d.date).toBe('2026-12-01');
    expect(d.load.filter(x => x !== null)).toHaveLength(83);
    expect(d.night).toEqual({
      valid: 18,
      no: { battery: 6, grid: 0, solar: 0, bad: 0, app: 0 },
    });
  });

  it('0.4.27: names the cause per night quarter', () => {
    const { s, ids } = storage();
    const rows: Aggregate[] = [];
    for (let slot = 0; slot < 20; slot++) {
      const ts = MON + slot * 900;
      const none = { n: 0 };
      const all = slot === 0;
      rows.push(
        agg(ids.grid!, ts, all || slot < 3 ? null : 300, {
          ...(all || slot < 3 ? none : {}),
        }),
        agg(ids.pv!, ts, all || (slot >= 3 && slot < 6) ? null : 0, {
          ...(all || (slot >= 3 && slot < 6) ? none : {}),
        }),
        agg(ids.sock!, ts, all || (slot >= 6 && slot < 10) ? null : 37, {
          ...(all || (slot >= 6 && slot < 10) ? none : {}),
        })
      );
    }
    // An impossible value at 02:30, and nothing at all from 05:00.
    rows.push(agg(ids.grid!, MON + 10 * 900, 30000));
    s.writeAggregates('quarter', rows);
    const r = learnProfile(s, KEYS, MON + DAY_S + 60, config);
    expect(r.days).toEqual([]);
    expect(r.short[0]!.night).toEqual({
      valid: 9,
      no: { battery: 4, grid: 2, solar: 3, bad: 1, app: 5 },
    });
    // A day on which no quarter was complete is there too.
    const t = storage();
    t.s.writeAggregates('quarter', [agg(t.ids.grid!, MON, 300)]);
    const only = learnProfile(t.s, KEYS, MON + DAY_S + 60, config).short;
    expect(only).toHaveLength(1);
    expect(only[0]!.load.every(x => x === null)).toBe(true);
    expect(only[0]!.night!.no).toMatchObject({ battery: 1, app: 23 });
  });

  it('0.4.27: solar without a value in the dark counts as 0, by day it does not', () => {
    const { s, ids } = storage();
    fillDay(s, ids, MON, () => 300, { sockW: 37 });
    // The solar cloud is down from 22:00 to 00:00 and from 00:00 to 02:00.
    const off = [0, 1, 2, 3, 4, 5, 6, 7, 88, 89, 90, 91, 92, 93, 94, 95];
    s.writeAggregates(
      'quarter',
      off.map(k => agg(ids.pv!, MON + k * 900, null, { n: 0 }))
    );
    expect(learnProfile(s, KEYS, MON + DAY_S + 60, config).used).toEqual([]);
    const dark = (a: number): boolean => {
      const h = new Date(a * 1000).getUTCHours() + 1;
      return h < 8 || h >= 17;
    };
    const r = learnProfile(s, KEYS, MON + DAY_S + 60, { ...config, dark });
    expect(r.used).toEqual(['2026-11-30']);
    expect(r.profile.werkdag[0]).toBe(300);
    expect(r.days[0]!.night!.valid).toBe(24);
  });

  it('0.4.27: marks night quarters in which the battery changed or went silent', () => {
    const { s, ids } = storage();
    fillDay(s, ids, MON, () => 300, { sockW: 37 });
    s.writeAggregates('quarter', [
      // 03:00 charging starts; 03:15 charges steadily; 04:15 11 readings.
      agg(ids.sock!, MON + 12 * 900, 1800, { min: 37, max: 2460 }),
      agg(ids.sock!, MON + 13 * 900, 2460, { min: 2440, max: 2470 }),
      agg(ids.sock!, MON + 17 * 900, 37, { n: 11 }),
      // By day it does not matter.
      agg(ids.sock!, MON + 50 * 900, 500, { min: 0, max: 900 }),
    ]);
    const r = learnProfile(s, KEYS, MON + DAY_S + 60, config);
    expect(r.days[0]!.unsteady).toEqual([12, 17]);
  });

  it('gives an empty profile when a source was never recorded', () => {
    const { s } = storage();
    const r = learnProfile(
      s,
      { ...KEYS, pvAc: ['nope/measure_power'] },
      MON + DAY_S,
      config
    );
    expect(r.used).toEqual([]);
    expect(r.profile.werkdag.every(x => x === null)).toBe(true);
  });
});

describe('Insights hour blocks before the own recording', () => {
  // Hour blocks: the counter block value is the mean meter reading, so a
  // steady 400 W rises 0.4 kWh per block; socket 37 W, no sun.
  function hours(
    s: SqliteStorage,
    ids: Record<string, number>,
    fromS: number,
    n: number,
    gridW = 437
  ): void {
    const rows = [];
    for (let i = 0; i < n; i++) {
      const ts = fromS + i * 3600;
      rows.push(
        {
          signalId: ids.consumed!,
          ts,
          res: 3600,
          value: 1000 + (i * gridW) / 1000,
        },
        { signalId: ids.returned!, ts, res: 3600, value: 50 },
        { signalId: ids.grid!, ts, res: 3600, value: gridW },
        { signalId: ids.pv!, ts, res: 3600, value: 0 },
        { signalId: ids.sock!, ts, res: 3600, value: 37 },
        // 6-hour blocks are ignored, as in the script.
        { signalId: ids.grid!, ts, res: 21600, value: 99999 }
      );
    }
    s.writeInsights(rows);
  }

  it('turns hour blocks into house power, as ems-learn-b', () => {
    const rows = [0, 1, 2].map(i => ({
      signalId: 1,
      ts: i * 3600,
      res: 3600,
      value: 10 + i * 0.5,
    }));
    const out = insightHours(
      [
        ...rows,
        ...[0, 1, 2].map(i => ({
          signalId: 2,
          ts: i * 3600,
          res: 3600,
          value: 3,
        })),
        ...[0, 1, 2].map(i => ({
          signalId: 5,
          ts: i * 3600,
          res: 3600,
          value: 37,
        })),
      ],
      { consumed: 1, returned: 2, grid: undefined, pv: [], bat: [5] },
      99999
    );
    // 0.5 kWh per hour = 500 W from the grid; minus the socket's 37 W.
    expect(out.map(h => h.houseW)).toEqual([463, 463, 463]);
    expect(out.every(h => !h.fallback)).toBe(true);
  });

  it('fills the days before the app recorded, never over its own days', () => {
    const { s, ids } = storage();
    // Insights: Thu 26-11 00:00 local → Mon 30-11 00:00 (4 days, hourly).
    const THU = MON - 4 * DAY_S;
    hours(s, ids, THU - 3600, 4 * 24 + 2);
    // Own quarters on Mon 30-11 (500 W), and Insights claiming Mon too.
    fillDay(s, ids, MON, () => 500, { sockW: 37 });
    hours(s, ids, MON, 24, 9000);
    const r = learnProfile(s, KEYS, MON + DAY_S + 60, config);
    expect(r.used).toEqual([
      '2026-11-26',
      '2026-11-27',
      '2026-11-28',
      '2026-11-29',
      '2026-11-30',
    ]);
    expect(r.days.find(d => d.date === '2026-11-30')?.source).toBe('quarters');
    const sat = r.days.find(d => d.date === '2026-11-28')!;
    expect(sat.source).toBe('insights');
    expect(sat.load[40]).toBe(400);
    expect(r.n).toEqual({ werkdag: 3, weekend: 2 });
    expect(r.profile.weekend[40]).toBe(400);
  });
});

describe('withFallbackProfile', () => {
  it('lends the working-day profile to an empty weekend, and back', () => {
    const wd = Array(96).fill(300);
    const empty = Array(96).fill(null);
    expect(
      withFallbackProfile(
        { werkdag: wd, weekend: empty },
        { werkdag: 3, weekend: 0 }
      ).weekend
    ).toBe(wd);
    expect(
      withFallbackProfile(
        { werkdag: empty, weekend: wd },
        { werkdag: 0, weekend: 2 }
      ).werkdag
    ).toBe(wd);
  });
});
