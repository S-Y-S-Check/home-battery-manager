import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import type { LearnResult } from './learner';
import { localTime, type PlannerInput } from './planner';
import { CALM_META, type CalmResult } from './profile-calm';
import { ShadowService, TEMP_META } from './shadow';

/**
 * 0.5.6 ("Slim verbruiksprofiel") inside the plan run: what the
 * planner gets. Switch off, or on with too little data: the input of 0.5.5
 * (the learner's own profile object, the run load as it was, no new key).
 * On with enough days: the calm profile, and a run in progress less the run
 * layer that is in the profile already.
 */

// Every input the planner gets, also through the cold plan.
const seen = vi.hoisted(() => ({ inputs: [] as unknown[] }));
vi.mock('./planner', async importOriginal => {
  const real = await importOriginal<typeof import('./planner')>();
  return {
    ...real,
    planB: (...args: Parameters<typeof real.planB>) => {
      seen.inputs.push(args[0]);
      return real.planB(...args);
    },
  };
});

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
  wm: '77777777-7777-4777-8777-777777777777',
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

function devices(now: number): DeviceSnapshot[] {
  const iso = new Date(now - 12_000).toISOString();
  return [
    dev(ID.bat, 'Thuisaccu', `${OWN}battery`, {
      measure_battery: { value: 36 },
      battery_last_update: { value: 'x', lastUpdated: iso },
      battery_min_soc: { value: 10 },
      measure_power: { value: 0 },
    }),
    dev(ID.pvdc, 'Thuisaccu PV', `${OWN}pv`, { measure_power: { value: 0 } }),
    dev(ID.p1, 'P1 meter', 'homey:app:other:energy', {
      measure_power: { value: 300 },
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
    dev(ID.wm, 'Wasmachine', 'homey:app:other:plug', {
      measure_power: { value: 0 },
    }),
    dev('ems', 'EMS', 'homey:app:virtual:x', { onoff: { value: false } }),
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
    ems_switch: [{ deviceId: 'ems', capability: 'onoff' }],
  },
  history: [],
};

function signal(key: string, deviceName: string): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName,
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

// Saturday 05-12-2026 00:25 local; the days before it start at 23:00Z.
const NOW = Date.parse('2026-12-04T23:25:30Z');
/**
 * 12:10 local on Friday 04-12-2026, a working day: where the run layer
 * (flat from 08:45 to 12:15) starts to fall, so a shifted clock shows.
 */
const FRI_1210 = Date.parse('2026-12-04T11:10:30Z');
/** 10:10 local on Saturday 05-12-2026. */
const SAT_1010 = Date.parse('2026-12-05T09:10:30Z');
/** 10:10 local on Friday 25-12-2026, Christmas Day. */
const XMAS_1010 = Date.parse('2026-12-25T09:10:30Z');
const MIN = 60_000;
/** The washing machine: 2 kW from 10:00 to 11:00, on these days back. */
const WASH_DAYS = [2, 4, 7, 9, 11, 14, 16, 18];
/** A kettle so small that cutting it off helps under 2 %. */
const KETTLE_SMALL = 200;

const dap = (t0: number) => ({
  prices: [
    {
      deviceName: 'Stroomprijs',
      driverType: 'dap15',
      priceInterval: 15,
      slots: Array.from({ length: 120 }, (_, i) => ({
        time: new Date(t0 + i * 900_000).toISOString(),
        importPrice: i < 20 ? 0.2 : 0.45,
        isForecast: false,
      })),
    },
  ],
});

interface Opt {
  /** Full days of data before today. */
  days: number;
  /** The stored switch; undefined = nothing stored (on). */
  smart?: boolean;
  /** The washing machine runs now (since 20 minutes). */
  washing?: boolean;
  /** No runs of the washing machine in the stored days. */
  noRuns?: boolean;
  /** The plug only explains (role "fixed"), it cannot wait. */
  fixed?: boolean;
  /** The moment of the first plan run (winter time); default NOW. */
  now?: number;
  /** The days back on which the washing machine ran; default WASH_DAYS. */
  washDays?: number[];
  /** How much the kettle adds (W); default 1800. */
  kettleW?: number;
  /** What an earlier app start left in the database (CALM_META). */
  meta?: string;
  /** The same for the temperature part (TEMP_META). */
  tempMeta?: string;
  /** Heating: this many W more per degree the day is colder (0.5.6 temp). */
  heatW?: number;
  /** The solar source knows the day temperatures, or fails on them. */
  temps?: 'yes' | 'throws';
  /** Nobody home from the first plan run on. */
  away?: boolean;
  /**
   * Nobody was home on the last this many full days: the house used a flat
   * 120 W, and the days are marked as a period of Not at home.
   */
  emptyDays?: number;
}

/** The day mean outside (°C), `back` days ago; today and tomorrow are cold. */
const tempOf = (back: number): number =>
  back <= 0 ? -3 + back : Math.round((7 + 5 * Math.sin(back * 0.9)) * 10) / 10;

function world(o: Opt) {
  const s = new SqliteStorage(sqlite, null);
  if (o.meta !== undefined) s.setMeta(CALM_META, o.meta);
  if (o.tempMeta !== undefined) s.setMeta(TEMP_META, o.tempMeta);
  const NOW_0 = o.now ?? NOW;
  // The start of today in winter time (23:00Z the day before).
  const TODAY_S = Math.floor((NOW_0 + 3_600_000) / 86_400_000) * 86400 - 3600;
  const first = TODAY_S - o.days * 86400;
  const ids = {
    p1: s.ensureSignal(signal(`${ID.p1}/measure_power`, 'P1 meter'), first),
    pv: s.ensureSignal(signal(`${ID.pv}/measure_power`, 'Zonnepanelen'), first),
    sock: s.ensureSignal(
      signal(`${ID.sock}/measure_power`, 'Accu stekker'),
      first
    ),
    wm: s.ensureSignal(signal(`${ID.wm}/measure_power`, 'Wasmachine'), first),
  };
  let seed = 7;
  const rnd = (): number =>
    (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const rows: Aggregate[] = [];
  for (let back = o.days; back >= 1; back--) {
    const day0 = TODAY_S - back * 86400;
    // A kettle at three random moments of the day.
    const kettle = new Set([0, 1, 2].map(() => 28 + Math.floor(rnd() * 56)));
    const empty = back <= (o.emptyDays ?? 0);
    const wash =
      !empty && o.noRuns !== true && (o.washDays ?? WASH_DAYS).includes(back);
    for (let slot = 0; slot < 96; slot++) {
      const ts = day0 + slot * 900;
      const run = wash && slot >= 40 && slot < 44 ? 2000 : 0;
      const home =
        Math.round(250 + 80 * rnd()) +
        (kettle.has(slot) ? (o.kettleW ?? 1800) : 0) +
        (o.heatW ?? 0) * (12 - tempOf(back)) +
        run;
      const house = empty ? 120 : home;
      rows.push(
        agg(ids.p1, ts, house + 37),
        agg(ids.pv, ts, 0),
        agg(ids.sock, ts, 37),
        agg(ids.wm, ts, run)
      );
    }
  }
  s.writeAggregates('quarter', rows);
  const settings = new Map<string, unknown>([
    ['roles', ROLES],
    ['emsMode', 'shadow'],
    ['emsNoOther', true],
    [
      'appliances',
      { devices: { [ID.wm]: { role: o.fixed ? 'fixed' : 'shift' } } },
    ],
  ]);
  if (o.smart !== undefined) {
    settings.set('profileOptions', { smart: o.smart });
  }
  if (o.away || o.emptyDays) {
    settings.set('emsAway', {
      periods: [
        ...(o.emptyDays
          ? [
              {
                fromMs: (TODAY_S - o.emptyDays * 86400) * 1000,
                untilMs: TODAY_S * 1000,
                src: 'page',
              },
            ]
          : []),
        ...(o.away
          ? [{ fromMs: NOW_0 - (NOW_0 % 900_000), untilMs: null, src: 'page' }]
          : []),
      ],
      keepOn: [],
      manualW: 150,
      home: [],
    });
  }
  // Date → °C for the stored days, today and the two days after.
  const temps = new Map<string, number>();
  for (let back = o.days; back >= -2; back--) {
    const noonS = TODAY_S - back * 86400 + 13 * 3600;
    temps.set(new Date(noonS * 1000).toISOString().slice(0, 10), tempOf(back));
  }
  const tempReads = { n: 0 };
  const clock = { now: NOW_0 };
  const errors: string[] = [];
  const service = new ShadowService({
    settings: () => ({
      get: (k: string) => settings.get(k),
      set: (k: string, v: unknown) => void settings.set(k, v),
    }),
    storage: () => s,
    devices: async () => devices(clock.now),
    dapPrices: async () => dap(NOW_0 - (NOW_0 % 900_000)),
    message: async () => undefined,
    ...(o.temps
      ? {
          solar: () => ({
            quarters: () => null,
            dayTemps: () => {
              tempReads.n++;
              if (o.temps === 'throws') throw new Error('no temperatures');
              return temps;
            },
          }),
        }
      : {}),
    ...(o.washing
      ? {
          running: (id: string) =>
            id === ID.wm ? { sinceMs: NOW_0 - 20 * MIN } : null,
        }
      : {}),
    timeZone: () => AMS,
    now: () => clock.now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: (...a: unknown[]) => void errors.push(a.join(' ')),
  });
  /** One plan run; returns the inputs the planner got for that moment. */
  const run = async (): Promise<PlannerInput[]> => {
    seen.inputs.length = 0;
    const at = clock.now;
    await service.runOnce();
    expect(service.status().lastError).toBeNull();
    clock.now += 5 * MIN;
    const mine = (seen.inputs as PlannerInput[]).filter(i => i.nowMs === at);
    expect(mine.length).toBeGreaterThan(0);
    return mine;
  };
  const inner = service as unknown as {
    learned: { result: LearnResult };
    tuned: { result: CalmResult; smart: boolean } | null;
    appLearned: { at: number } | null;
    tempOn: boolean | undefined;
  };
  return { s, service, settings, run, inner, errors, temps, tempReads };
}

const total = (p: ReadonlyArray<number | null>): number =>
  p.reduce((sum: number, x) => sum + (x ?? 0), 0);

describe('the plan run with "Slim verbruiksprofiel" (0.5.6)', () => {
  beforeEach(() => {
    seen.inputs.length = 0;
  });

  it('switch off: the planner input of 0.5.5, also with a run in progress', async () => {
    const off = world({ days: 20, smart: false, washing: true });
    const first = await off.run();
    const second = await off.run(); // the plugs have learned by now
    const learn = off.inner.learned.result;
    expect(learn.used).toHaveLength(20);
    for (const input of [...first, ...second]) {
      // The learner's own arrays, not a copy and not a changed one.
      expect(input.profile).toBe(learn.profile);
      expect('loadAdjW' in input).toBe(false);
    }
    // The run in progress: its learned rest, whole (as 0.4.24).
    const extra = second[0]!.extraLoadW!;
    expect(extra.slice(0, 2)).toEqual([2000, 2000]);
    expect(extra.slice(2).every(x => x === 0)).toBe(true);
    expect(off.s.getMeta(CALM_META)).toBeNull();
    const tune = off.service.status().profile!.tune!;
    expect(tune.smart).toBe(false);
    expect(tune.cap).toMatchObject({ on: false, why: 'off' });
    expect(tune.runs).toMatchObject({ on: false, why: 'off', names: [] });
    expect(off.errors).toEqual([]);
  });

  it('on with too little data: the same input and the same plan as switched off', async () => {
    const runs = async (smart: boolean | undefined) => {
      const w = world({
        days: 13,
        fixed: true,
        ...(smart === false ? { smart } : {}),
      });
      const inputs = [...(await w.run()), ...(await w.run())];
      const learn = w.inner.learned.result;
      for (const input of inputs) expect(input.profile).toBe(learn.profile);
      return { w, inputs, plan: w.service.status().plan! };
    };
    const off = await runs(false);
    const on = await runs(undefined); // nothing stored: on
    expect(on.inputs).toEqual(off.inputs);
    expect(on.inputs.every(i => !('loadAdjW' in i))).toBe(true);
    expect(on.plan.rows).toEqual(off.plan.rows);
    expect(on.plan.plan).toEqual(off.plan.plan);
    // Under 14 days the outliers stay, and no plug can wait.
    const tune = on.w.service.status().profile!.tune!;
    expect(tune.smart).toBe(true);
    expect(tune.cap).toMatchObject({ on: false, why: 'few_days' });
    expect(tune.runs).toMatchObject({ on: false, why: 'no_plug' });
    expect(on.w.s.getMeta(CALM_META)).toBeNull();
    expect(off.w.service.status().profile!.tune!.smart).toBe(false);
  });

  it('on with 20 days: outliers smoothed, the energy kept, the page told', async () => {
    const on = world({ days: 20, noRuns: true });
    const off = world({ days: 20, noRuns: true, smart: false });
    const input = (await on.run())[0]!;
    const plain = (await off.run())[0]!;
    const learn = on.inner.learned.result;
    expect(plain.profile).toEqual(learn.profile);
    expect(input.profile).not.toEqual(learn.profile);
    for (const k of ['werkdag', 'weekend'] as const) {
      expect(
        Math.abs(total(input.profile[k]) - total(learn.profile[k]))
      ).toBeLessThanOrEqual(48);
    }
    // Nothing else in the input changed.
    expect({ ...input, profile: null }).toEqual({ ...plain, profile: null });
    const tune = on.service.status().profile!.tune!;
    expect(tune.smart).toBe(true);
    expect(tune.cap).toMatchObject({ on: true, why: 'ok', testDays: 13 });
    expect(tune.cap.gainPct).toBeGreaterThanOrEqual(2);
    expect(tune.cap.kwhPerDay).toBeGreaterThan(0.5);
    // Remembered over a restart, once the plugs have learned (second run).
    expect(on.s.getMeta(CALM_META)).toBeNull();
    await on.run();
    expect(on.s.getMeta(CALM_META)).toBe('1');
    // The chart on tab Apparaten shows what the plan counts with.
    const view = on.service.status().profile!;
    expect(Math.max(...(view.werkdag as number[]))).toBeLessThan(
      Math.max(...(off.service.status().profile!.werkdag as number[]))
    );
    expect(on.errors).toEqual([]);
  });

  it('on: a run in progress counts as the higher of run and layer, never both', async () => {
    const on = world({ days: 20, washing: true });
    await on.run();
    // Second run: the plugs have learned, the runs are apart.
    const input = (await on.run())[0]!;
    const tuned = on.inner.tuned!.result;
    expect(tuned.info.runs).toMatchObject({
      on: true,
      why: 'ok',
      ids: [ID.wm],
      n: 8,
      skipped: 0,
    });
    const tune = on.service.status().profile!.tune!;
    expect(tune.runs.names).toEqual(['Wasmachine']);
    const layer = tuned.runLayer!;
    expect(total(layer.werkdag) + total(layer.weekend)).toBeGreaterThan(0);
    expect(input.profile).toEqual(tuned.profile);
    // What the washing machine still uses: 2 000 W in three quarters.
    const off = world({ days: 20, smart: false, washing: true });
    await off.run();
    const plain = (await off.run())[0]!;
    const raw = plain.extraLoadW!;
    expect(raw.slice(0, 2)).toEqual([2000, 2000]);
    const t0 = input.nowMs - (input.nowMs % 900_000);
    raw.forEach((x, i) => {
      const L = localTime(t0 + i * 900_000, AMS);
      const kind = L.wd === 'Sat' || L.wd === 'Sun' ? 'weekend' : 'werkdag';
      const lay = layer[kind][L.slot] ?? 0;
      expect(lay + input.extraLoadW![i]!).toBe(x > 0 ? Math.max(lay, x) : lay);
    });
    // The night has no layer here (the runs were at 10:00): the run whole.
    expect(input.extraLoadW!.slice(0, 2)).toEqual([2000, 2000]);
    // The cap is checked on the house without those runs, and helps there.
    expect(tuned.info.cap).toMatchObject({ on: true, why: 'ok' });
    expect(on.errors).toEqual([]);
  });

  it('switching off gives the learner’s profile back in the next run', async () => {
    const w = world({ days: 20, noRuns: true });
    await w.run();
    // The second run: the plugs learned in the first one, so from here on
    // only the switch can make the profile be worked out again.
    const before = (await w.run())[0]!;
    const learn = w.inner.learned.result;
    const plugRound = w.inner.appLearned!.at;
    expect(before.profile).not.toBe(learn.profile);
    w.settings.set('profileOptions', { smart: false });
    const after = (await w.run())[0]!;
    expect(w.inner.learned.result).toBe(learn);
    expect(w.inner.appLearned!.at).toBe(plugRound);
    expect(after.profile).toBe(learn.profile);
    expect(w.service.status().profile!.tune!.smart).toBe(false);
    // What it was is kept for when it is switched on again.
    expect(w.s.getMeta(CALM_META)).toBe('1');
    w.settings.set('profileOptions', { smart: true });
    const again = (await w.run())[0]!;
    expect(w.inner.appLearned!.at).toBe(plugRound);
    expect(again.profile).toEqual(before.profile);
    expect(w.service.status().profile!.tune!.smart).toBe(true);
  });

  /** The run layer at the quarters of the plan, for one day kind. */
  const layerAt = (
    layer: Record<'werkdag' | 'weekend', ReadonlyArray<number | null>>,
    kind: 'werkdag' | 'weekend',
    input: PlannerInput,
    n: number
  ): number[] => {
    const t0 = input.nowMs - (input.nowMs % 900_000);
    return Array.from(
      { length: n },
      (_, i) => layer[kind][localTime(t0 + i * 900_000, AMS).slot] ?? 0
    );
  };

  /** The same world on and off, with the washing machine running now. */
  const washingNow = async (o: Opt) => {
    const on = world({ ...o, washing: true });
    await on.run();
    const input = (await on.run())[0]!;
    const off = world({ ...o, smart: false, washing: true });
    await off.run();
    const plain = (await off.run())[0]!;
    expect(plain.extraLoadW!.slice(0, 2)).toEqual([2000, 2000]);
    expect(on.errors).toEqual([]);
    return { on, input, plain, tuned: on.inner.tuned!.result };
  };

  it('a run at 12:10 on a working day, where the layer is: only what is above it', async () => {
    const { input, plain, tuned } = await washingNow({
      days: 20,
      now: FRI_1210,
    });
    expect(tuned.info.runs).toMatchObject({ on: true, why: 'ok' });
    const lay = layerAt(tuned.runLayer!, 'werkdag', input, 3);
    // The washing machine ran from 10:00 to 11:00 on 6 of 14 working days;
    // the layer spreads that out and falls to 0 at 13:00.
    expect(lay[0]).toBeGreaterThan(100);
    expect(lay[1]).toBeGreaterThan(100);
    expect(lay[1]).toBeLessThan(lay[0]!);
    expect(layerAt(tuned.runLayer!, 'werkdag', input, 6).slice(4)).toEqual([
      0, 0,
    ]);
    expect(input.extraLoadW!.slice(0, 2)).toEqual([
      2000 - lay[0]!,
      2000 - lay[1]!,
    ]);
    // Off: the run whole, and nothing else differs.
    expect(plain.extraLoadW!.slice(0, 2)).toEqual([2000, 2000]);
    expect({ ...input, profile: null, extraLoadW: null }).toEqual({
      ...plain,
      profile: null,
      extraLoadW: null,
    });
  });

  it('on a holiday the layer of the weekend counts, as for the profile', async () => {
    // Christmas Day is a Friday; the runs were all on working days.
    const { input, tuned } = await washingNow({ days: 20, now: XMAS_1010 });
    expect(input.weekendDates?.has('2026-12-25')).toBe(true);
    expect(tuned.info.runs).toMatchObject({ on: true, why: 'ok' });
    const layer = tuned.runLayer!;
    expect(layerAt(layer, 'werkdag', input, 2)[0]).toBeGreaterThan(100);
    expect(layerAt(layer, 'weekend', input, 2)).toEqual([0, 0]);
    // The profile of today (weekend) holds no run: the run counts whole.
    expect(input.extraLoadW!.slice(0, 2)).toEqual([2000, 2000]);
  });

  it('a day kind without days borrows the layer too, as the profile does', async () => {
    // Monday to Friday only; now it is Saturday 10:10.
    const { on, input, tuned } = await washingNow({
      days: 5,
      now: SAT_1010,
      washDays: [1, 3, 5],
    });
    expect(on.inner.learned.result.n).toEqual({ werkdag: 5, weekend: 0 });
    expect(tuned.info.runs).toMatchObject({ on: true, why: 'ok' });
    expect(tuned.runLayer!.weekend.every(x => x === null)).toBe(true);
    // The plan counts today with the profile of the working days, run
    // layer and all: the run now is only what comes above that layer.
    expect(input.profile.weekend).toBe(input.profile.werkdag);
    const lay = layerAt(tuned.runLayer!, 'werkdag', input, 2);
    expect(lay[0]).toBeGreaterThan(100);
    expect(input.extraLoadW!.slice(0, 2)).toEqual([
      2000 - lay[0]!,
      2000 - lay[1]!,
    ]);
  });

  it('after a restart the outlier part stays on while it still helps a little', async () => {
    // A house where cutting outliers helps, but under the 2 % to start.
    const small = { days: 20, noRuns: true, kettleW: KETTLE_SMALL };
    const fresh = world(small);
    const a = (await fresh.run())[0]!;
    const cap = fresh.inner.tuned!.result.info.cap;
    expect(cap).toMatchObject({ on: false, why: 'no_gain' });
    expect(cap.gainPct).toBeGreaterThan(0);
    expect(cap.gainPct).toBeLessThan(2);
    expect(a.profile).toBe(fresh.inner.learned.result.profile);
    // Kept from the second run on: the plugs have learned by then.
    expect(fresh.s.getMeta(CALM_META)).toBeNull();
    await fresh.run();
    expect(fresh.s.getMeta(CALM_META)).toBe('0');
    // The same house, where it was on before the app started again.
    const back = world({ ...small, meta: '1' });
    const b = (await back.run())[0]!;
    expect(back.inner.tuned!.result.info.cap).toMatchObject({
      on: true,
      why: 'ok',
      gainPct: cap.gainPct,
    });
    expect(b.profile).not.toEqual(back.inner.learned.result.profile);
    expect(back.s.getMeta(CALM_META)).toBe('1');
    // Switched off, what was stored is not read: the learner's profile.
    const off = world({ ...small, meta: '1', smart: false });
    const c = (await off.run())[0]!;
    expect(c.profile).toBe(off.inner.learned.result.profile);
  });

  it('the solar advice and the recalculation count with the same profile as the plan', async () => {
    const proto = ShadowService.prototype as unknown as {
      solarAdviceStep: (...a: unknown[]) => Promise<void>;
      tuneStep: (...a: unknown[]) => Promise<void>;
    };
    const step = vi.spyOn(proto, 'solarAdviceStep');
    const tune = vi.spyOn(proto, 'tuneStep');
    try {
      const on = world({ days: 20, noRuns: true });
      const input = (await on.run())[0]!;
      expect(input.profile).not.toEqual(on.inner.learned.result.profile);
      expect(step).toHaveBeenCalledTimes(1);
      expect(step.mock.calls[0]![4]).toBe(input.profile);
      expect(tune).toHaveBeenCalledTimes(1);
      expect(tune.mock.calls[0]![4]).toBe(input.profile);
    } finally {
      step.mockRestore();
      tune.mockRestore();
    }
  });

  it('the first run after a start does not judge the outlier part: the plugs have not learned yet', async () => {
    // On before the restart. In the first run the washes are still in the
    // house value, and cutting off 10:00 there makes the forecast worse.
    const w = world({ days: 20, meta: '1' });
    await w.run();
    expect(w.inner.tuned!.result.info.runs.on).toBe(false);
    expect(w.inner.tuned!.result.info.cap).toMatchObject({
      on: false,
      why: 'no_gain',
    });
    expect(w.s.getMeta(CALM_META)).toBe('1');
    // The second run: the washes apart, and it stays on at the softer gate.
    await w.run();
    expect(w.inner.tuned!.result.info.runs.on).toBe(true);
    expect(w.inner.tuned!.result.info.cap).toMatchObject({ on: true });
    expect(w.s.getMeta(CALM_META)).toBe('1');
  });

  it('a week away does not come back into the calm profile', async () => {
    // 28 days, nobody home on the last 7; the washes on days at home.
    const o: Opt = {
      days: 28,
      emptyDays: 7,
      washDays: [9, 11, 14, 16, 18, 21],
      temps: 'yes',
    };
    const w = world(o);
    await w.run();
    const input = (await w.run())[0]!;
    const learn = w.inner.learned.result;
    expect(learn.awayQuarters).toBe(7 * 96);
    const tuned = w.inner.tuned!.result;
    expect(tuned.info.runs).toMatchObject({ on: true, n: 6 });
    expect(input.profile).toBe(tuned.profile);
    // The night has no kettle and no run layer: the learner's level, where
    // the empty week would pull it far down.
    for (const k of ['werkdag', 'weekend'] as const) {
      for (let slot = 0; slot < 16; slot++) {
        expect(learn.profile[k][slot]!).toBeGreaterThan(250);
        expect(
          Math.abs(input.profile[k][slot]! - learn.profile[k][slot]!)
        ).toBeLessThanOrEqual(1);
      }
      expect(
        Math.abs(total(input.profile[k]) - total(learn.profile[k]))
      ).toBeLessThanOrEqual(48);
    }
    // The temperature part looks at the 21 days at home only.
    expect(w.service.status().profile!.tune!.temp!.n).toBe(21);
    expect(w.errors).toEqual([]);
  });

  it('a run while nobody is home counts whole: the away load holds no layer', async () => {
    const at = { days: 20, now: FRI_1210, washing: true };
    const home = world(at);
    await home.run();
    const a = (await home.run())[0]!;
    const lay = layerAt(home.inner.tuned!.result.runLayer!, 'werkdag', a, 2);
    expect(lay[0]).toBeGreaterThan(100);
    expect(a.extraLoadW!.slice(0, 2)).toEqual([2000 - lay[0]!, 2000 - lay[1]!]);
    const away = world({ ...at, away: true });
    await away.run();
    const b = (await away.run())[0]!;
    expect(away.inner.tuned!.result.info.runs.on).toBe(true);
    expect(
      b.profileOverrideW!.slice(0, 2).every(x => typeof x === 'number')
    ).toBe(true);
    expect(b.extraLoadW!.slice(0, 2)).toEqual([2000, 2000]);
  });
});

describe('the outside temperature in the plan run (0.5.6)', () => {
  beforeEach(() => {
    seen.inputs.length = 0;
  });

  /** Two plan runs; every input the planner got. */
  const inputsOf = async (o: Opt) => {
    const w = world(o);
    const inputs = [...(await w.run()), ...(await w.run())];
    return { w, inputs };
  };

  it('switch off: nothing is read and the planner input is that of 0.5.5', async () => {
    const heat = { days: 28, heatW: 40, noRuns: true, smart: false };
    const off = await inputsOf({ ...heat, temps: 'yes' });
    const plain = await inputsOf(heat); // a solar source of 0.5.5: no temperatures
    expect(off.w.tempReads.n).toBe(0);
    expect(JSON.stringify(off.inputs)).toBe(JSON.stringify(plain.inputs));
    for (const input of off.inputs) {
      expect('loadAdjW' in input).toBe(false);
      expect(input.profile).toBe(off.w.inner.learned.result.profile);
    }
    expect(off.w.service.status().plan!.rows).toEqual(
      plain.w.service.status().plan!.rows
    );
    expect(off.w.service.status().profile!.tune!.temp).toMatchObject({
      on: false,
      why: 'off',
      days: [],
    });
    expect(off.w.inner.tempOn).toBe(false);
    expect(off.w.errors).toEqual([]);
  });

  it.each([
    ['no relation with the temperature', { days: 28 }, 'no_relation'],
    ['too few days', { days: 13, heatW: 40 }, 'few_days'],
    ['seen but not yet confirmed', { days: 22, heatW: 40 }, 'wait'],
    ['no temperatures yet', { days: 28, heatW: 40, none: true }, 'few_days'],
  ] as const)(
    'gate closed (%s): the planner input stays byte-equal',
    async (_name, o, why) => {
      const { none, ...rest } = { none: false, ...o };
      const base = { ...rest, noRuns: true };
      const on = await inputsOf({ ...base, ...(none ? {} : { temps: 'yes' }) });
      const off = await inputsOf({ ...base, smart: false });
      const view = on.w.service.status().profile!.tune!.temp!;
      expect(view).toMatchObject({ on: false, why, days: [] });
      expect(on.inputs.every(i => !('loadAdjW' in i))).toBe(true);
      expect(on.w.inner.tempOn).toBe(false);
      // The other parts of the switch aside: all but the profile equals the
      // input with the switch off, key for key and in the same order.
      const bare = (list: PlannerInput[]) =>
        JSON.stringify(list.map(i => ({ ...i, profile: null })));
      expect(bare(on.inputs)).toBe(bare(off.inputs));
      // And whole, against the same house without any temperature known.
      const blind = await inputsOf(base);
      expect(JSON.stringify(on.inputs)).toBe(JSON.stringify(blind.inputs));
      expect(on.w.service.status().plan!.rows).toEqual(
        blind.w.service.status().plan!.rows
      );
      expect(on.w.errors).toEqual([]);
    }
  );

  it('a house that heats with power, 28 days: the cold days ahead count for more', async () => {
    const base = { days: 28, heatW: 40, noRuns: true };
    const on = world({ ...base, temps: 'yes' });
    const blind = world(base);
    const input = (await on.run())[0]!;
    const plain = (await blind.run())[0]!;
    const adj = input.loadAdjW!;
    expect(adj).toHaveLength(input.prices.length);
    // Colder than usual today and tomorrow: more, and never above 30 %.
    expect(adj.every(w => w > 0)).toBe(true);
    const meanW =
      [...input.profile.werkdag, ...input.profile.weekend].reduce(
        (sum: number, x) => sum + (x ?? 0),
        0
      ) / 192;
    expect(Math.max(...adj)).toBeLessThanOrEqual(0.3 * meanW + 0.5);
    // Nothing else in the input changed.
    const { loadAdjW: _adj, ...rest } = input;
    expect(JSON.stringify(rest)).toBe(JSON.stringify(plain));
    const view = on.service.status().profile!.tune!.temp!;
    expect(view).toMatchObject({ on: true, why: 'ok', n: 28 });
    expect(view.wPerC).toBeLessThan(-30);
    expect(view.wPerC).toBeGreaterThan(-50);
    expect(view.days.map(d => d.date)).toEqual(['2026-12-05', '2026-12-06']);
    expect(view.days.every(d => d.kwh > 0)).toBe(true);
    // Kept for the next run (it stays on a little below the gate).
    expect(on.inner.tempOn).toBe(true);
    const next = (await on.run())[0]!;
    expect(next.loadAdjW).toBeDefined();
    expect(on.service.status().profile!.tune!.temp!.on).toBe(true);
    expect(on.errors).toEqual([]);
  });

  it('after a restart the temperature part stays on, without waiting days again', async () => {
    expect(TEMP_META).toBe('profileTempOn');
    // 22 days: the relation is there, the days of 2 and 4 days ago not yet.
    const base = { days: 22, heatW: 40, noRuns: true, temps: 'yes' as const };
    const fresh = world(base);
    expect('loadAdjW' in (await fresh.run())[0]!).toBe(false);
    expect(fresh.service.status().profile!.tune!.temp!.why).toBe('wait');
    expect(fresh.s.getMeta(TEMP_META)).toBe('0');
    // The same house, where it was on before the app started again.
    const back = world({ ...base, tempMeta: '1' });
    const input = (await back.run())[0]!;
    expect(input.loadAdjW).toBeDefined();
    expect(back.service.status().profile!.tune!.temp).toMatchObject({
      on: true,
      why: 'ok',
    });
    expect(back.s.getMeta(TEMP_META)).toBe('1');
    // A house that comes on by itself leaves that behind for the next start.
    const full = world({ ...base, days: 28 });
    expect((await full.run())[0]!.loadAdjW).toBeDefined();
    expect(full.s.getMeta(TEMP_META)).toBe('1');
    // Too few days or no temperatures yet says nothing: what was kept stays.
    const few = world({ ...base, days: 13, tempMeta: '1' });
    expect('loadAdjW' in (await few.run())[0]!).toBe(false);
    expect(few.s.getMeta(TEMP_META)).toBe('1');
    // Switched off, it is not read and not written.
    const off = world({ ...base, tempMeta: '1', smart: false });
    expect('loadAdjW' in (await off.run())[0]!).toBe(false);
    expect(off.s.getMeta(TEMP_META)).toBe('1');
    const never = world({ ...base, days: 28, smart: false });
    await never.run();
    expect(never.s.getMeta(TEMP_META)).toBeNull();
    // The relation gone: off, and that is kept too.
    const gone = world({ days: 28, noRuns: true, temps: 'yes', tempMeta: '1' });
    expect('loadAdjW' in (await gone.run())[0]!).toBe(false);
    expect(gone.s.getMeta(TEMP_META)).toBe('0');
  });

  it('switching off takes the temperature out again in the next run', async () => {
    const on = world({ days: 28, heatW: 40, noRuns: true, temps: 'yes' });
    expect((await on.run())[0]!.loadAdjW).toBeDefined();
    const reads = on.tempReads.n;
    on.settings.set('profileOptions', { smart: false });
    const input = (await on.run())[0]!;
    expect('loadAdjW' in input).toBe(false);
    expect(on.tempReads.n).toBe(reads);
    expect(on.service.status().profile!.tune!.temp!.why).toBe('off');
    expect(on.inner.tempOn).toBe(false);
  });

  it('nobody home: the away load stays as it is', async () => {
    const base = { days: 28, heatW: 40, noRuns: true, away: true };
    const on = world({ ...base, temps: 'yes' });
    const blind = world(base);
    const input = (await on.run())[0]!;
    const plain = (await blind.run())[0]!;
    expect(input.profileOverrideW!.every(w => typeof w === 'number')).toBe(
      true
    );
    expect('loadAdjW' in input).toBe(false);
    expect(JSON.stringify(input)).toBe(JSON.stringify(plain));
    // The relation itself is still told, without days it changes.
    expect(on.service.status().profile!.tune!.temp).toMatchObject({
      on: true,
      days: [],
    });
  });

  it('the temperatures fail: one line in the log, the plan as without them', async () => {
    const base = { days: 28, heatW: 40, noRuns: true };
    const bad = world({ ...base, temps: 'throws' });
    const blind = world(base);
    const input = (await bad.run())[0]!;
    const plain = (await blind.run())[0]!;
    expect(JSON.stringify(input)).toBe(JSON.stringify(plain));
    expect(bad.errors).toHaveLength(1);
    expect(bad.errors[0]).toContain('Profile temperature failed');
    expect(bad.service.status().profile!.tune!.temp).toBeUndefined();
    expect(bad.inner.tempOn).toBeUndefined();
  });
});
