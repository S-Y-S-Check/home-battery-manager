import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import type { LiveCommand } from './steer';
import type { PlanResult } from './planner';
import { readPlanSettings } from './plan-settings';
import { GRID_FAILOVER_META } from './grid-failover';
import { ShadowService } from './shadow';

/**
 * 0.5.0, review: the grid meter failover inside the real shadow
 * service in Live, in minute steps over three days: a plan run every five
 * minutes, the minute check in between, a battery that answers late or not
 * at all, and a first grid meter that dies, goes stale, hangs and gives
 * garbage while a second one keeps working.
 *
 * Proved: what the battery is told stays within its limits and the plan
 * never goes below the reserve, whichever meter is in use; with a first
 * meter that keeps working, two meters steer the battery exactly as one
 * meter does (as 0.4.29); every switch is one message, and the plan and the
 * minute check read the backup while it is in use.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const OWN = 'homey:app:nl.syscheck.ems:';
const MIN = 60_000;
const ID = {
  bat: '11111111-1111-4111-8111-111111111111',
  p1: '33333333-3333-4333-8333-333333333333',
  sock: '44444444-4444-4444-8444-444444444444',
  p2: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
};
// Monday 14-12-2026 00:00 local.
const START = Date.parse('2026-12-13T23:00:00Z');
// In the suite eight hours (some 5 s); `GRID_SIM_DAYS=3 npx vitest run
// lib/ems/grid-failover-live-sim.test.ts` runs the three days (some 75 s).
const DAYS = Number(process.env.GRID_SIM_DAYS ?? 0);
const MINUTES = DAYS > 0 ? Math.round(DAYS * 1440) : 480;

function mulberry32(seed: number): () => number {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type Kind = 'dead' | 'novalue' | 'garbage' | 'stale' | 'hanging';
interface Episode {
  from: number;
  to: number;
  kind: Kind;
}

function cap(value: unknown, lastUpdated: number | null) {
  return {
    value,
    lastUpdated:
      lastUpdated === null ? null : new Date(lastUpdated).toISOString(),
  };
}

function dev(
  id: string,
  name: string,
  driverId: string,
  caps: Record<string, { value: unknown; lastUpdated: string | null }>,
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
          lastUpdated: v.lastUpdated,
        },
      ])
    ),
  };
}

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

interface SimOpts {
  roles: 'one' | 'two';
  /** Faults of meter 1 (minutes since START). */
  faults: Episode[];
  seed: number;
  exactZero?: boolean;
  /** Shorter than MINUTES. */
  minutes?: number;
  /** 0.6.9: a block that charges at 2400 W, and a load on top of the house. */
  chargeAndLoad?: { from: number; to: number; w: number };
}

interface SimOut {
  writes: Array<{ min: number; cmd: LiveCommand }>;
  plans: Array<{ min: number; plan: PlanResult | null }>;
  messages: Array<{ min: number; kind: string; text: string }>;
  p1W: Array<{ min: number; w: number | null | undefined }>;
  meta: string | null;
  errors: string[];
}

async function simulate(o: SimOpts): Promise<SimOut> {
  const r = mulberry32(o.seed);
  const minutes = Math.min(MINUTES, o.minutes ?? MINUTES);
  const storage = new SqliteStorage(sqlite, null);
  // A week of history of both meters, so the learner has its days.
  const weekAgo = START / 1000 - 8 * 86400;
  const ids = {
    p1: storage.ensureSignal(signal(`${ID.p1}/measure_power`), weekAgo),
    p2: storage.ensureSignal(signal(`${ID.p2}/measure_power`), weekAgo),
    sock: storage.ensureSignal(signal(`${ID.sock}/measure_power`), weekAgo),
  };
  const rows: Aggregate[] = [];
  for (let q = 0; q < 8 * 96; q++) {
    const ts = weekAgo + q * 900;
    const w = 250 + 200 * Math.sin((2 * Math.PI * (q % 96)) / 96);
    rows.push(agg(ids.p1, ts, w), agg(ids.p2, ts, w + 5), agg(ids.sock, ts, 0));
  }
  storage.writeAggregates('quarter', rows);

  const grid =
    o.roles === 'one'
      ? [{ deviceId: ID.p1, capability: 'measure_power' }]
      : [
          { deviceId: ID.p1, capability: 'measure_power' },
          { deviceId: ID.p2, capability: 'measure_power' },
        ];
  const settings = new Map<string, unknown>([
    [
      'roles',
      {
        current: {
          grid,
          [`battery_meter:${ID.bat}`]: [
            { deviceId: ID.sock, capability: 'measure_power' },
          ],
        },
        history: [],
      },
    ],
    ['emsMode', 'live'],
    ['emsNoOther', true],
  ]);
  const extra = o.chargeAndLoad;
  if (extra) {
    settings.set('emsSchedule', {
      base: 'ems',
      blocks: [
        {
          days: ['ma'],
          from: '00:00',
          to: '06:00',
          action: { kind: 'charge', w: 2400 },
        },
      ],
    });
  }

  // The world.
  let now = START;
  let min = 0;
  let soc = 40;
  let mode = 'device';
  let tp = 0;
  const house = Array.from({ length: MINUTES + 2 }, (_, m) => {
    const day = (m % 1440) / 1440;
    return Math.round(
      300 +
        250 * Math.sin(2 * Math.PI * (day - 0.3)) +
        r() * 400 +
        (extra && m >= extra.from && m < extra.to ? extra.w : 0)
    );
  });
  // Its regulation is never exact: a few watts either way (o.exactZero:
  // a meter that reads exactly 0 W then, as one in 10 W steps does).
  const regErr = Array.from({ length: MINUTES + 2 }, () =>
    o.exactZero ? 0 : Math.round((r() - 0.5) * 30)
  );
  // AC side of the battery (+ = charging). On its own (self-consumption)
  // it covers the house down to 10 %, at most 800 W: zero on the meter.
  const batteryW = (): number => {
    const m = Math.min(min, house.length - 1);
    if (mode === 'homey') return tp;
    return soc > 10.5 ? -Math.min(800, house[m]!) + regErr[m]! : 0;
  };
  const gridW = (m: number): number => house[m]! + batteryW();
  const episode = (m: number) =>
    o.faults.find(e => m >= e.from && m < e.to) ?? null;
  // 0.6.9: what a fault froze. Worked out again it followed the battery's mode
  // of now, so a hanging meter moved when the app switched the battery.
  const froze = new Map<number, number>();
  const frozenW = (at: number): number => {
    const w = froze.get(at) ?? gridW(at);
    froze.set(at, w);
    return w;
  };
  // Meter 1 as Homey shows it at minute m.
  const meter1 = (m: number): DeviceSnapshot => {
    const e = episode(m);
    const at = START + m * MIN - 3000;
    const frozenAt = e === null ? m : Math.max(0, e.from - 1);
    const frozen = e === null ? 0 : frozenW(frozenAt);
    const caps = (value: unknown, lu: number) => ({
      measure_power: cap(value, lu),
      'meter_power.consumed': cap(1000 + m / 100, lu),
      'meter_power.returned': cap(200, lu),
    });
    switch (e?.kind) {
      case 'dead':
        return dev(
          ID.p1,
          'P1 meter',
          'homey:app:other:p1',
          caps(frozen, START + frozenAt * MIN),
          false
        );
      case 'novalue':
        return dev(ID.p1, 'P1 meter', 'homey:app:other:p1', caps(null, at));
      case 'garbage':
        return dev(
          ID.p1,
          'P1 meter',
          'homey:app:other:p1',
          caps(m % 2 ? 'n/a' : NaN, at)
        );
      case 'stale':
        return dev(
          ID.p1,
          'P1 meter',
          'homey:app:other:p1',
          caps(frozen, START + frozenAt * MIN)
        );
      case 'hanging':
        return dev(ID.p1, 'P1 meter', 'homey:app:other:p1', caps(frozen, at));
      default:
        return dev(ID.p1, 'P1 meter', 'homey:app:other:p1', caps(gridW(m), at));
    }
  };
  const meter2 = (m: number): DeviceSnapshot =>
    dev(ID.p2, 'P1-meter', `${OWN}p1meter`, {
      measure_power: cap(gridW(m) + ((m * 13) % 9) - 4, START + m * MIN - 5000),
      'meter_power.consumed': cap(1000.1 + m / 100, null),
      'meter_power.returned': cap(200, null),
    });
  const all = (m: number): DeviceSnapshot[] => [
    dev(ID.bat, 'Thuisaccu', `${OWN}battery`, {
      measure_battery: cap(Math.round(soc), START + m * MIN - 2000),
      battery_last_update: cap('x', START + m * MIN - 2000),
      battery_min_soc: cap(10, null),
      measure_power: cap(batteryW(), START + m * MIN - 2000),
    }),
    meter1(m),
    meter2(m),
    dev(ID.sock, 'Accu stekker', 'homey:app:other:socket', {
      measure_power: cap(batteryW() + 38, START + m * MIN - 1000),
    }),
  ];

  // Prices: cheap at night, dear in the evening, from the quarter of now.
  const prices = () => {
    const q0 = now - (now % 900_000);
    return {
      prices: [
        {
          deviceName: 'Stroomprijs',
          driverType: 'dap15',
          priceInterval: 15,
          slots: Array.from({ length: 96 + 24 }, (_, i) => {
            const t = q0 + i * 900_000;
            const h = new Date(t).getUTCHours();
            return {
              time: new Date(t).toISOString(),
              importPrice: h < 5 ? 0.18 : h >= 16 && h < 20 ? 0.42 : 0.28,
              isForecast: false,
            };
          }),
        },
      ],
    };
  };

  const out: SimOut = {
    writes: [],
    plans: [],
    messages: [],
    p1W: [],
    meta: null,
    errors: [],
  };
  const service = new ShadowService({
    settings: () => ({
      get: (k: string) => settings.get(k),
      set: (k: string, v: unknown) => void settings.set(k, v),
    }),
    storage: () => storage,
    devices: async () => all(min),
    // The minute check reads one device; now and then that answer is lost.
    device: async id => {
      if (r() < 0.03) throw new Error('timeout');
      return all(min).find(d => d.id === id) ?? null;
    },
    dapPrices: async () => prices(),
    battery: () => ({
      id: ID.bat,
      mode: () => mode,
      targetPower: () => tp,
      apply: async cmd => {
        out.writes.push({ min, cmd });
        // Lost answers: the write did not arrive, or arrived unconfirmed.
        const x = r();
        if (x < 0.04) return { ok: false, ms: 10_000, error: 'time-out' };
        mode = cmd.kind === 'power' ? 'homey' : cmd.mode;
        tp = cmd.kind === 'power' ? cmd.watts : 0;
        if (x < 0.07) return { ok: false, ms: 10_000, error: 'late answer' };
        return { ok: true, ms: x < 0.2 ? 6_000 : 300 };
      },
    }),
    message: async (kind, text) => void out.messages.push({ min, kind, text }),
    timeZone: () => AMS,
    now: () => now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: (...a: unknown[]) => void out.errors.push(a.map(String).join(' ')),
  });
  const minuteCheck = (
    service as unknown as { minuteCheck(): Promise<void> }
  ).minuteCheck.bind(service);

  for (min = 0; min < minutes; min++) {
    now = START + min * MIN + 30_000;
    // The battery follows its setpoint or covers the house (7,2 kWh).
    soc = Math.min(100, Math.max(10, soc + (batteryW() / 60 / 7200) * 100));
    if (min % 5 === 2) {
      const plan = await service.runOnce();
      out.plans.push({ min, plan });
      out.p1W.push({ min, w: service.status().meters?.p1W });
    } else {
      await minuteCheck();
    }
  }
  service.stop();
  out.meta = storage.getMeta(GRID_FAILOVER_META);
  return out;
}

const limits = readPlanSettings(undefined);
const CHARGE_W = limits.values.chargeW as number;
const DISCHARGE_W = limits.values.dischargeW as number;
const RESERVE = limits.values.reservePct as number;
const MIN_SOC = limits.values.minSocPct as number;

function proveLimits(out: SimOut): void {
  // Nearly every plan run made a plan (not a vacuous check).
  expect(out.plans.filter(p => p.plan !== null).length).toBeGreaterThan(
    out.plans.length * 0.9
  );
  expect(out.plans.length).toBeGreaterThan(20);
  for (const w of out.writes) {
    if (w.cmd.kind !== 'power') continue;
    expect(w.cmd.watts, `minute ${w.min}`).toBeLessThanOrEqual(CHARGE_W);
    expect(w.cmd.watts, `minute ${w.min}`).toBeGreaterThanOrEqual(-DISCHARGE_W);
  }
  for (const { min, plan } of out.plans) {
    if (plan === null) continue;
    const start = plan.inp.soc ?? 100;
    for (const row of plan.rows) {
      // Never below the reserve (or below where it starts, when lower),
      // and never below the battery's own lower limit.
      expect(row.soc, `minute ${min}`).toBeGreaterThanOrEqual(
        Math.min(start, RESERVE) - 0.5
      );
      expect(row.soc, `minute ${min}`).toBeGreaterThanOrEqual(MIN_SOC - 0.5);
    }
  }
}

describe('grid failover in Live: minute steps (three days with GRID_SIM_DAYS=3)', () => {
  it('a first meter that keeps working: two meters steer exactly as one (0.4.29)', async () => {
    const one = await simulate({ roles: 'one', faults: [], seed: 1 });
    const two = await simulate({ roles: 'two', faults: [], seed: 1 });
    proveLimits(two);
    expect(two.writes.length).toBeGreaterThan(DAYS > 0 ? 10 : 2);
    expect(JSON.stringify(two.writes)).toBe(JSON.stringify(one.writes));
    expect(JSON.stringify(two.plans)).toBe(JSON.stringify(one.plans));
    expect(JSON.stringify(two.p1W)).toBe(JSON.stringify(one.p1W));
    expect(two.messages).toEqual(one.messages);
    expect(two.meta).toBeNull();
  }, 300_000);

  it('zero on the meter: a first meter on exactly 0 W next to a moving backup is no hanging meter', async () => {
    // Found in review: the battery holds the grid at 0 W; meter 1 reads it
    // exactly (10 W steps), the backup moves by its own few watts. Before
    // the fix the app left meter 1 after half an hour ("steeds 0 W").
    const one = await simulate({
      roles: 'one',
      faults: [],
      seed: 3,
      exactZero: true,
      minutes: 150,
    });
    const two = await simulate({
      roles: 'two',
      faults: [],
      seed: 3,
      exactZero: true,
      minutes: 150,
    });
    proveLimits(two);
    expect(two.messages.filter(m => m.kind === 'meter')).toEqual([]);
    expect(JSON.stringify(two.writes)).toBe(JSON.stringify(one.writes));
    expect(JSON.stringify(two.plans)).toBe(JSON.stringify(one.plans));
    // The simulation did hold the meter at exactly 0 W for over HANG_MS.
    expect(one.p1W.filter(x => x.w === 0).length).toBeGreaterThanOrEqual(8);
  }, 300_000);

  it('a failing first meter: within the limits, one message per switch, the backup read', async () => {
    const faults: Episode[] = (
      DAYS > 0
        ? [
            { from: 300, to: 420, kind: 'dead' },
            { from: 700, to: 703, kind: 'novalue' },
            { from: 1000, to: 1300, kind: 'hanging' },
            { from: 1700, to: 1760, kind: 'stale' },
            { from: 2300, to: 2400, kind: 'garbage' },
            { from: 3000, to: 3900, kind: 'dead' },
          ]
        : [
            { from: 60, to: 150, kind: 'dead' },
            { from: 200, to: 203, kind: 'novalue' },
            { from: 230, to: 330, kind: 'hanging' },
            { from: 350, to: 400, kind: 'stale' },
          ]
    ).filter(e => e.to <= MINUTES - 45) as Episode[];
    const out = await simulate({ roles: 'two', faults, seed: 2 });
    proveLimits(out);
    const meter = out.messages.filter(m => m.kind === 'meter');
    // Every long fault: a switch and a way back; the 3-minute gap nothing.
    expect(meter.length).toBe(2 * (faults.length - 1));
    for (let i = 0; i < meter.length; i++) {
      expect(meter[i]!.text).toMatch(
        i % 2 === 0 ? /De app gebruikt nu meter 2/ : /werkt sinds .* weer goed/
      );
    }
    // While on the backup the plan's meters read meter 2: never a dead,
    // hanging or garbage value of meter 1 after the switch.
    for (const e of faults) {
      if (e.to - e.from < 30) continue;
      const switched = meter.find(m => m.min >= e.from && m.min < e.to)!;
      expect(switched).toBeDefined();
      const reads = out.p1W.filter(x => x.min > switched.min && x.min < e.to);
      for (const x of reads) {
        expect(typeof x.w).toBe('number');
      }
    }
    expect(out.errors.filter(e => /Grid meter/.test(e))).toEqual([]);
  }, 300_000);

  it('0.6.9: overload while meter 1 is away is seen in the same minute, by the backup', async () => {
    // Plan runs at minute 62 and 67: the failover itself switches at 67.
    const o = {
      faults: [{ from: 61, to: 90, kind: 'dead' as const }],
      chargeAndLoad: { from: 63, to: 90, w: 6000 },
      minutes: 80,
      seed: 5,
    };
    const stopped = (out: SimOut) =>
      out.writes.find(w => w.min > 60 && w.cmd.kind === 'self')?.min;
    const two = await simulate({ ...o, roles: 'two' });
    expect(two.writes[0]?.cmd).toEqual({ kind: 'power', watts: 2400 });
    expect(stopped(two)).toBe(63);
    // Without a backup there is no reading: no order from the old value.
    const one = await simulate({ ...o, roles: 'one' });
    expect(stopped(one)).not.toBe(63);
  }, 300_000);
});
