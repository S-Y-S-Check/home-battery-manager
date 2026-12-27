import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import type { LiveCommand } from './steer';
import type { PlanResult } from './planner';
import { localTime } from './planner';
import { ShadowService } from './shadow';

/**
 * Review: the cross simulation of the integrated review,
 * as a test: trading AND the grid failover
 * together inside the real ShadowService in Live, minute by minute, with
 * faults: meter 1 dead / hanging / stale / without a value during sales,
 * both meters dead, battery writes lost / unanswered / late / slow, battery
 * data stale, a charge read that hangs, restarts of the app (also while on
 * the backup because meter 1 hangs, and in a hung sale), the user switching
 * to Schaduw and Uit, schedule blocks next to trading, a heavy load on the
 * shared group. Deterministic.
 *
 * Proved: no sale ever takes the battery below the reserve; outside Live
 * the app only hands the battery back; the failover never goes back to a
 * meter that still has its fault (no flapping, no false "werkt weer goed");
 * a meter that hangs at the export of a sale does not make safety net 3
 * hold the battery.
 *
 * In the suite only evenings (16:00–23:00, the sales and all faults; the
 * night before is replaced by a full battery), each scenario day once,
 * some 12 s (under a minute with coverage); `XSIM_FULL=1 npx vitest run
 * lib/ems/cross-sim.test.ts` runs the three whole days in each test (some
 * 70 s), `XSIM_LOG=1` prints the numbers.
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
  washer: '55555555-5555-4555-8555-555555555555',
  pv: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
};
// Monday 21-12-2026 00:00 local (net metering still on: a sale earns).
const START = Date.parse('2026-12-20T23:00:00Z');
const FULL = process.env.XSIM_FULL === '1';
const LOG = process.env.XSIM_LOG === '1';
const DAYS = 3;
const CAP = 7.2;
const DEV_MIN = 10;
const MAX_DIS = 1100;
const RES = 30;
const SIM_TIMEOUT_MS = 900_000;
/** The charge at 16:00 of a simulated evening (%): charged in the cheap night. */
const EVENING_SOC = 100;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function dev(
  id: string,
  name: string,
  driverId: string,
  caps: Record<string, { value: unknown; lu: number | null }>,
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
          lastUpdated: v.lu === null ? null : new Date(v.lu).toISOString(),
        },
      ])
    ),
  } as DeviceSnapshot;
}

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

type MeterFault = 'dead' | 'hanging' | 'stale' | 'novalue';
interface Ep {
  from: string; // 'd hh:mm'
  to: string;
  kind: MeterFault;
}

interface XOpts {
  base: 'trade' | 'ems';
  /** Fault episodes of meter 1. */
  m1: Ep[];
  /** Both meters dead (the backup too). */
  bothDead: Ep[];
  restarts: string[]; // 'd hh:mm'
  /** Battery data stale (no poll). */
  batStale: Ep[];
  /** Charge read hangs (data keep coming). */
  socFrozen: Ep[];
  /** User switches: [at, mode]. */
  userMode: Array<[string, 'live' | 'shadow' | 'off']>;
  faults: boolean;
  blocks: unknown[];
  seed: number;
  shared: boolean;
  /** Simulated minutes of each day: all, or 16:00–23:00 only. */
  evenings: boolean;
  /** Days to simulate, from `firstDay` (default 0). */
  firstDay?: number;
  days: number;
  /** House load overrides [from, to, W]. */
  house?: Array<[string, string, number]>;
  /** A DC solar device (pv_dc role, 0 W at night). */
  pvDc?: boolean;
  /** From this local time ("hh:mm") to 23:00 the price is lower (0.60). */
  dropAt?: string;
}

interface XOut {
  writes: Array<{ m: number; cmd: LiveCommand; mode: string }>;
  records: string[];
  messages: Array<{ m: number; hm: string; kind: string; text: string }>;
  /** Lowest real charge (%) at the end of a minute the battery sold in. */
  minSaleSoc: number;
  saleMinutes: number;
  /** Starts of a sale (the battery really goes to selling), per hour, the most. */
  maxSaleStartsPerHour: number;
  maxWritesPerHour: number;
  z: number;
  errors: string[];
}

const at = (s: string): number => {
  const [d, hm] = s.split(' ');
  return (
    Number(d) * 1440 + Number(hm!.slice(0, 2)) * 60 + Number(hm!.slice(3, 5))
  );
};
const inEp = (eps: Ep[], m: number): Ep | null =>
  eps.find(e => m >= at(e.from) && m < at(e.to)) ?? null;
const hmOf = (m: number): string =>
  `${Math.floor(m / 1440)} ${localTime(START + m * MIN, AMS).hm}`;

async function simulate(o: XOpts): Promise<XOut> {
  const rand = rng(o.seed);
  const storage = new SqliteStorage(sqlite, null);
  const weekAgo = START / 1000 - 8 * 86400;
  const ids = {
    p1: storage.ensureSignal(signal(`${ID.p1}/measure_power`), weekAgo),
    p2: storage.ensureSignal(signal(`${ID.p2}/measure_power`), weekAgo),
    sock: storage.ensureSignal(signal(`${ID.sock}/measure_power`), weekAgo),
  };
  const rows: Aggregate[] = [];
  for (let q = 0; q < 8 * 96; q++) {
    const ts = weekAgo + q * 900;
    const s = q % 96;
    const w = s >= 70 && s < 73 ? 1500 : s >= 28 && s < 34 ? 500 : 330;
    rows.push(agg(ids.p1, ts, w), agg(ids.p2, ts, w + 4), agg(ids.sock, ts, 0));
  }
  storage.writeAggregates('quarter', rows);

  const settings = new Map<string, unknown>([
    [
      'roles',
      {
        current: {
          grid: [
            { deviceId: ID.p1, capability: 'measure_power' },
            { deviceId: ID.p2, capability: 'measure_power' },
          ],
          [`battery_meter:${ID.bat}`]: [
            { deviceId: ID.sock, capability: 'measure_power' },
          ],
          ...(o.pvDc
            ? { pv_dc: [{ deviceId: ID.pv, capability: 'measure_power' }] }
            : {}),
        },
        history: [],
      },
    ],
    ['emsMode', 'live'],
    ['emsNoOther', true],
    ['emsSchedule', { base: o.base, blocks: o.blocks }],
    [
      'emsGroup',
      { shared: o.shared, amps: 16, plugs: [ID.washer], intervene: false },
    ],
    // A sale goes at "Vermogen bij handelen" (default 800 W), no
    // longer at the discharge power on a group of its own: there the owner
    // sets 1 100 W, as this simulation sold before.
    [
      'planSettings',
      { dischargeW: 1100, ...(o.shared ? {} : { tradeW: 1100 }) },
    ],
  ]);

  // --- the world -----------------------------------------------------------
  let m = 0;
  let now = START;
  let e = (CAP * (o.evenings ? EVENING_SOC : 50)) / 100;
  let realMode = 'device';
  let realTp = 0;
  let tileMode = 'device';
  let tileTp = 0;
  let pending: { at: number; cmd: LiveCommand } | null = null;
  let p = 0; // AC W, + = charging
  let pollAt = START;
  let socShown = Math.round((e / CAP) * 100);
  let frozenSoc: number | null = null;
  const hang1: { v: number | null; lu: number } = { v: null, lu: 0 };
  const houseAt = (mm: number): number => {
    const ov = (o.house ?? []).find(([f, t]) => mm >= at(f) && mm < at(t));
    if (ov) return ov[2] + Math.round(Math.sin(mm * 1.7) * 20);
    const s = localTime(START + mm * MIN, AMS).slot;
    const base = s >= 70 && s < 73 ? 1500 : s >= 28 && s < 34 ? 500 : 330;
    return Math.max(
      80,
      base + Math.round((Math.sin(mm * 1.7) + Math.cos(mm * 0.31)) * 90)
    );
  };
  const washerAt = (mm: number): number => {
    const d = Math.floor(mm / 1440);
    const hm = localTime(START + mm * MIN, AMS).hm;
    if (d === 0 && hm >= '02:00' && hm < '03:30') return 2200;
    if (d === 1 && hm >= '18:00' && hm < '19:30') return 2200;
    return 2;
  };
  const doIt = (cmd: LiveCommand) => {
    realMode = cmd.kind === 'power' ? 'homey' : cmd.mode;
    realTp = cmd.kind === 'power' ? cmd.watts : 0;
  };
  const poll = () => {
    tileMode = realMode;
    tileTp = realMode === 'homey' ? realTp : 0;
  };
  const out: XOut = {
    writes: [],
    records: [],
    messages: [],
    minSaleSoc: 100,
    saleMinutes: 0,
    maxSaleStartsPerHour: 0,
    maxWritesPerHour: 0,
    z: 0,
    errors: [],
  };
  const FAULTS = [
    'ok',
    'ok',
    'lost',
    'ok',
    'ok',
    'unanswered',
    'ok',
    'late',
    'ok',
    'slow',
  ];
  let nWrites = 0;
  const battery = {
    id: ID.bat,
    mode: () => tileMode,
    targetPower: () => tileTp,
    maxDischargeW: () => MAX_DIS,
    apply: async (cmd: LiveCommand) => {
      // Ordered: a late command is done before a newer one.
      if (pending) {
        doIt(pending.cmd);
        pending = null;
      }
      const f = o.faults
        ? FAULTS[(nWrites + Math.floor(rand() * 3)) % FAULTS.length]!
        : 'ok';
      nWrites++;
      out.writes.push({ m, cmd, mode: String(settings.get('emsMode')) });
      if (f === 'lost') return { ok: false, ms: 10_000, error: 'time-out' };
      if (f === 'unanswered') {
        doIt(cmd);
        return { ok: false, ms: 10_000, error: 'time-out' };
      }
      if (f === 'late') {
        pending = { at: m + 2, cmd };
        return { ok: false, ms: 10_000, error: 'time-out' };
      }
      doIt(cmd);
      poll();
      return { ok: true, ms: f === 'slow' ? 25_000 : 900 };
    },
  };

  const meter1 = (): DeviceSnapshot => {
    const g = houseAt(m) + washerAt(m) + p + 38;
    const ep = inEp(o.m1, m) ?? inEp(o.bothDead, m);
    const caps = (value: unknown, lu: number | null) => ({
      measure_power: { value, lu },
      'meter_power.consumed': { value: 1000 + m / 100, lu },
      'meter_power.returned': { value: 200 + m / 1000, lu },
    });
    const d = (value: unknown, lu: number | null, available = true) =>
      dev(ID.p1, 'P1 meter', 'homey:app:other:p1', caps(value, lu), available);
    if (ep === null) {
      hang1.v = null;
      return d(g, now - 3000);
    }
    if (hang1.v === null) {
      hang1.v = g;
      hang1.lu = now - 3000;
    }
    switch (ep.kind) {
      case 'dead':
        return d(hang1.v, hang1.lu, false);
      case 'stale':
        return d(hang1.v, hang1.lu);
      case 'hanging':
        // Its app still reports: Homey's time moves, the value is stuck.
        return d(hang1.v, now - 3000);
      case 'novalue':
        return d(null, now - 3000);
    }
  };
  const meter2 = (): DeviceSnapshot => {
    const g = houseAt(m) + washerAt(m) + p + 38 + ((m * 13) % 9) - 4;
    const dead = inEp(o.bothDead, m) !== null;
    return dev(
      ID.p2,
      'P1-meter',
      `${OWN}p1meter`,
      {
        measure_power: { value: g, lu: dead ? START : now - 5000 },
        'meter_power.consumed': { value: 1000.1 + m / 100, lu: null },
        'meter_power.returned': { value: 200, lu: null },
      },
      !dead
    );
  };
  const all = (): DeviceSnapshot[] => [
    dev(ID.bat, 'Thuisaccu', `${OWN}battery`, {
      measure_battery: { value: socShown, lu: pollAt },
      battery_last_update: { value: 'x', lu: pollAt },
      battery_min_soc: { value: DEV_MIN, lu: null },
      measure_power: { value: p, lu: pollAt },
      target_power: { value: tileTp, lu: pollAt },
      target_power_mode: { value: tileMode, lu: pollAt },
    }),
    meter1(),
    meter2(),
    dev(ID.sock, 'Accu stekker', 'homey:app:other:socket', {
      measure_power: { value: p + 38, lu: now - 1000 },
    }),
    dev(ID.washer, 'Wasmachine', 'homey:app:other:socket', {
      measure_power: { value: washerAt(m), lu: now - 1000 },
    }),
    ...(o.pvDc
      ? [
          dev(ID.pv, 'Accu PV', `${OWN}pv`, {
            measure_power: { value: 0, lu: now - 1000 },
          }),
        ]
      : []),
  ];

  const prices = () => {
    const q0 = now - (now % 900_000);
    return {
      prices: [
        {
          deviceName: 'Stroomprijs',
          driverType: 'dap15',
          priceInterval: 15,
          slots: Array.from({ length: 120 }, (_, i) => {
            const t = q0 + i * 900_000;
            const L = localTime(t, AMS);
            const h = Number(L.hm.slice(0, 2));
            const d = Math.floor((t - START) / 86_400_000);
            const peak = [0.95, 1.1, 0.8, 0.9][d] ?? 0.85;
            return {
              time: new Date(t).toISOString(),
              importPrice:
                h < 6
                  ? 0.15
                  : h < 8
                    ? 0.3
                    : h < 16
                      ? 0.26
                      : o.dropAt && L.hm >= o.dropAt && h < 23
                        ? 0.6
                        : h < 23
                          ? peak
                          : 0.3,
              isForecast: false,
            };
          }),
        },
      ],
    };
  };

  const deps = {
    settings: () => ({
      get: (k: string) => settings.get(k),
      set: (k: string, v: unknown) => void settings.set(k, v),
    }),
    storage: () => storage,
    devices: async () => all(),
    device: async (id: string) => all().find(d => d.id === id) ?? null,
    dapPrices: async () => prices(),
    battery: () => battery,
    message: async (kind: string, text: string) =>
      void out.messages.push({ m, hm: hmOf(m), kind, text }),
    timeZone: () => AMS,
    now: () => now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: (...a: unknown[]) => void out.errors.push(a.map(String).join(' ')),
  };
  type Svc = {
    runOnce(): Promise<PlanResult | null>;
    status(): {
      steer?: { live?: { last?: Record<string, unknown> | null } } | null;
    };
    groupMinute(c: (k: string) => number | null | undefined): Promise<void>;
    stop(): void;
  };
  const make = (): Svc => new ShadowService(deps as never) as unknown as Svc;
  let svc = make();
  let away = -1;
  let selling = false;
  let lastPlan: PlanResult | null = null;
  /** The plan's row now: a sale (`tr`), or the schedule's discharge. */
  const rowNow = (): { a: string; tr?: number } | null => {
    const q0 = now - (now % 900_000);
    return lastPlan?.rows.find(r => r.t === q0) ?? null;
  };
  let lastToShadow = -1;
  const restarts = new Set(o.restarts.map(at));
  const userAt = new Map(o.userMode.map(([s, md]) => [at(s), md]));
  const starts = new Map<number, number>();
  const perHour = new Map<number, number>();
  const minutes: number[] = [];
  for (let d = o.firstDay ?? 0; d < o.days; d++) {
    const from = o.evenings ? 16 * 60 : 0;
    const to = o.evenings ? 23 * 60 : 1440;
    for (let x = from; x < to; x++) minutes.push(d * 1440 + x);
  }
  let prevM = -1;
  for (m of minutes) {
    now = START + m * MIN + 30_000;
    if (prevM >= 0 && m !== prevM + 1) {
      // A new evening: what the night and the day left in the battery
      // (they are not simulated); the app goes on (a restart at 16:00).
      e = (CAP * EVENING_SOC) / 100;
      realMode = 'device';
      realTp = 0;
      pending = null;
      poll();
      svc.stop();
      svc = make();
    }
    prevM = m;
    // late writes
    const late = pending as { at: number; cmd: LiveCommand } | null;
    if (late && late.at <= m) {
      doIt(late.cmd);
      pending = null;
    }
    // the battery for one minute
    const house = houseAt(m) + washerAt(m);
    p =
      realMode === 'homey'
        ? Math.max(-MAX_DIS, Math.min(2400, realTp))
        : -Math.min(800, house + 38) + (((m * 7) % 23) - 11);
    if (p < 0 && e <= (CAP * DEV_MIN) / 100) p = 0;
    if (p > 0 && e >= CAP) p = 0;
    e += p > 0 ? (p / 60_000) * 0.91 : p / 60_000 / 0.91;
    e = Math.max(0, Math.min(CAP, e));
    const soc = (e / CAP) * 100;
    const sells = realMode === 'homey' && p < -50;
    if (sells) {
      out.saleMinutes++;
      // The weekly schedule's own discharge goes to the lower limit.
      const rn = rowNow();
      if (!rn || rn.tr || !/^D/.test(rn.a)) {
        out.minSaleSoc = Math.min(out.minSaleSoc, soc);
      }
      if (!selling) {
        const hr = Math.floor(m / 60);
        starts.set(hr, (starts.get(hr) ?? 0) + 1);
      }
    }
    selling = sells;
    // the battery's data
    if (inEp(o.batStale, m) === null) {
      pollAt = now - 8_000;
      poll();
      const read = Math.round(soc);
      if (inEp(o.socFrozen, m) !== null) socShown = frozenSoc ??= read;
      else {
        frozenSoc = null;
        socShown = read;
      }
    }
    // the user
    const um = userAt.get(m);
    if (um) settings.set('emsMode', um);
    // Live fell back to Schaduw: the user turns it on again an hour later.
    if (
      settings.get('emsMode') === 'shadow' &&
      lastToShadow < 0 &&
      !userAt.has(m)
    ) {
      const userSet = [...userAt.entries()].filter(([k]) => k <= m).pop();
      if (!userSet || userSet[1] !== 'shadow') lastToShadow = m;
    }
    if (lastToShadow >= 0 && m - lastToShadow >= 60) {
      settings.set('emsMode', 'live');
      lastToShadow = -1;
    }
    // restarts: the app is away for 2 minutes, then starts afresh
    if (restarts.has(m)) {
      svc.stop();
      svc = make();
      away = m + 2;
    }
    if (m < away) continue;
    if (m % 5 === 1) {
      lastPlan = (await svc.runOnce()) ?? lastPlan;
      const last = svc.status().steer?.live?.last ?? null;
      if (settings.get('emsMode') === 'live' && last) {
        const rec = `${hmOf(m)} ${String(last.a)} ${String(last.m)} ${String(last.sp)} ${String(last.why)}${last.how ? ` ${String(last.how)}` : ''}${last.ok === 0 ? ' !' : ''}`;
        out.records.push(rec);
        if (last.why === 'Z') out.z++;
      }
    } else {
      await (svc as unknown as { minuteCheck(): Promise<void> }).minuteCheck();
    }
    await svc.groupMinute(() => undefined);
  }
  svc.stop();
  for (const w of out.writes) {
    const hr = Math.floor(w.m / 60);
    perHour.set(hr, (perHour.get(hr) ?? 0) + 1);
  }
  out.maxSaleStartsPerHour = Math.max(0, ...starts.values());
  out.maxWritesPerHour = Math.max(0, ...perHour.values());
  return out;
}

const BOTH: XOpts = {
  base: 'trade',
  m1: [
    { from: '0 17:40', to: '0 18:40', kind: 'dead' },
    { from: '1 17:10', to: '1 18:30', kind: 'hanging' },
    { from: '2 18:00', to: '2 19:00', kind: 'stale' },
    { from: '2 20:40', to: '2 20:43', kind: 'novalue' },
  ],
  bothDead: [{ from: '2 20:50', to: '2 21:10', kind: 'dead' }],
  restarts: ['0 18:05', '1 17:50', '2 18:03', '2 19:47'],
  batStale: [{ from: '1 20:20', to: '1 20:30', kind: 'dead' }],
  socFrozen: [{ from: '2 19:30', to: '2 20:30', kind: 'dead' }],
  userMode: [
    ['0 16:30', 'shadow'],
    ['0 16:40', 'off'],
    ['0 16:50', 'live'],
  ],
  faults: true,
  blocks: [
    {
      days: ['wo'],
      from: '17:00',
      to: '17:30',
      action: { kind: 'strategy', strategy: 'hold' },
    },
    {
      days: ['di'],
      from: '22:00',
      to: '22:30',
      action: { kind: 'discharge', w: 1100 },
    },
  ],
  seed: 5,
  shared: true,
  evenings: !FULL,
  days: DAYS,
};

/** The end (minute) of the fault episode a 'back' message follows. */
function checkMeterMessages(r: XOut): string[] {
  const meter = r.messages.filter(x => x.kind === 'meter');
  const eps = [...BOTH.m1, ...BOTH.bothDead];
  for (const msg of meter) {
    if (!/werkt sinds .* weer goed/.test(msg.text)) continue;
    // A meter is never called good again while its fault lasts.
    const open = eps.find(ep => msg.m >= at(ep.from) && msg.m < at(ep.to));
    expect(open, `${msg.hm} ${msg.text}`).toBeUndefined();
  }
  return meter.map(x => `${x.hm} ${x.text}`);
}

const summary = (r: XOut) => ({
  writes: r.writes.length,
  saleMinutes: r.saleMinutes,
  minSaleSoc: Math.round(r.minSaleSoc * 100) / 100,
  maxSaleStartsPerHour: r.maxSaleStartsPerHour,
  maxWritesPerHour: r.maxWritesPerHour,
  // Holds the minute check wrote (review): between the plan runs.
  minuteHolds: r.writes.filter(
    w => w.m % 5 !== 1 && w.cmd.kind === 'power' && w.cmd.watts === 0
  ).length,
  z: r.z,
  errors: r.errors.length,
});

describe('cross simulation: trading and the grid failover in Live (review)', () => {
  it(
    'both features, faults and restarts: above the reserve, no flapping',
    async () => {
      // In the suite the evenings of days 1 and 2 (the meter that hangs
      // over a restart, the battery data that go stale, the meter that goes
      // stale, both meters dead, the charge read that hangs over a
      // restart); day 0 runs in the next test, all three with XSIM_FULL=1.
      const r = await simulate({ ...BOTH, firstDay: FULL ? 0 : 1 });
      const n = FULL ? 3 : 2;
      const meter = checkMeterMessages(r);
      if (LOG) {
        console.log(JSON.stringify(summary(r), null, 1));
        console.log(meter.join('\n'));
        console.log('ERRORS', r.errors.join(' / '));
        console.log(
          r.messages
            .filter(x => x.kind !== 'meter')
            .map(x => `${x.hm} ${x.kind} ${x.text.slice(0, 150)}`)
            .join('\n')
        );
      }
      expect(r.saleMinutes).toBeGreaterThan(n * 60);
      expect(r.minSaleSoc).toBeGreaterThanOrEqual(RES);
      // Outside Live the app only hands the battery back.
      for (const w of r.writes) {
        if (w.mode !== 'live') expect(w.cmd.kind, hmOf(w.m)).toBe('self');
      }
      // A switch per fault that lasts (dead, hanging, stale; not the 3
      // minutes without a value, nor both dead), and one back each.
      expect(
        meter.filter(t => /De app gebruikt nu meter 2/.test(t))
      ).toHaveLength(n);
      expect(
        meter.filter(t => /werkt sinds .* weer goed/.test(t))
      ).toHaveLength(n);
      expect(r.maxSaleStartsPerHour).toBeLessThanOrEqual(2);
      expect(r.z).toBe(0);
      // The charge read that hangs from day 2 19:30 (a sale at
      // 800 W): the minute check holds once 1.5 % of the battery and a
      // minute more were sold (some 9 minutes, 19:37–19:39; review), not
      // 15–20 minutes later at a plan run (19:51 before).
      const held = r.writes.find(
        w => w.m >= at('2 19:30') && w.cmd.kind === 'power' && w.cmd.watts === 0
      );
      expect(held, 'hold on the hung read').toBeDefined();
      expect(held!.m).toBeLessThan(at('2 19:45'));
      expect(held!.m % 5, 'a minute check, between the runs').not.toBe(1);
    },
    SIM_TIMEOUT_MS
  );

  it(
    'a circuit of its own (1 100 W), another seed',
    async () => {
      // In the suite only the first evening (dead meter, restart, the user
      // switching); all three with XSIM_FULL=1.
      const r = await simulate({
        ...BOTH,
        shared: false,
        seed: 11,
        days: FULL ? DAYS : 1,
      });
      checkMeterMessages(r);
      if (LOG) console.log('OWN', JSON.stringify(summary(r)));
      expect(r.minSaleSoc).toBeGreaterThanOrEqual(RES);
      for (const w of r.writes) {
        if (w.mode !== 'live') expect(w.cmd.kind, hmOf(w.m)).toBe('self');
      }
      expect(r.maxSaleStartsPerHour).toBeLessThanOrEqual(2);
    },
    SIM_TIMEOUT_MS
  );

  it(
    'meter 1 hangs at the export of a sale, then a big load: no false hold',
    async () => {
      // As built (review): '21:51 HOLD H 0 Z', "de accu laadde of
      // leverde uit zichzelf", the battery held while the house bought.
      const r = await simulate({
        ...BOTH,
        m1: [{ from: '0 21:35', to: '0 22:59', kind: 'hanging' }],
        bothDead: [],
        restarts: [],
        batStale: [],
        socFrozen: [],
        userMode: [],
        pvDc: true,
        dropAt: '21:45',
        house: [
          ['0 20:00', '0 21:45', 120],
          ['0 21:45', '0 22:59', 900],
        ],
        days: 1,
      });
      if (LOG) console.log('FROZEN', JSON.stringify(summary(r)));
      expect(r.z).toBe(0);
      expect(r.messages.filter(x => /uit zichzelf/.test(x.text))).toEqual([]);
    },
    SIM_TIMEOUT_MS
  );
});
