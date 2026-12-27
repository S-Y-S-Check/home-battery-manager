import { describe, expect, it } from 'vitest';
import type { DeviceSnapshot } from '../webapi/devices';
import { readRoles, type Roles } from '../roles/roles';
import {
  activeGrid,
  GridFailover,
  HANG_MS,
  MIN_DWELL_MS,
  NO_VALUE_CONFIRM_MS,
  RECOVER_MS,
  STALE_MS,
  START_GRACE_MS,
  type GridEvent,
} from './grid-failover';
import { pickSources } from './shadow';

/**
 * 0.5.0, review: a deterministic simulation of the grid meter
 * failover over several days in minute steps. Meters die, go stale, hang,
 * give garbage, drop out of one answer, and answers come late; the app
 * restarts now and then. Checked at every plan run (5 min) and at extra
 * runs in between (a kicked run), as the shadow service does.
 *
 * Proved for every scenario:
 * - a switch only leaves a meter that really has a problem, and only goes
 *   to one that really works at that moment;
 * - back to an earlier meter only after it worked RECOVER_MS without a
 *   break and MIN_DWELL_MS after the switch before (no flapping), also
 *   across a restart;
 * - every message belongs to a real change of meter (none twice after a
 *   restart), and the meta table is written only on such a change;
 * - with one meter, or a first meter that keeps working, the choice is the
 *   first meter at every check and `pickSources` is byte-for-byte that of
 *   0.4.29 (no choice at all).
 */

const MIN = 60_000;
const OWN = 'homey:app:nl.syscheck.ems:';
// Monday 14-12-2026 00:00 local.
const T0 = Date.parse('2026-12-13T23:00:00Z');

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
type Fault = Kind | 'ok' | 'lost';

interface Episode {
  /** Minutes since T0, [from, to). */
  from: number;
  to: number;
  kind: Kind;
}

interface MeterSpec {
  id: string;
  driverId: string;
  capability: string;
  /** What this meter adds to the true grid power (W): its own noise. */
  noiseW: number;
  episodes: Episode[];
  /** Single answers in which the device is missing. */
  lost: ReadonlySet<number>;
}

const GARBAGE: unknown[] = ['n/a', NaN, Infinity, {}, null, '12abc'];

class World {
  readonly truth: number[];
  readonly noise: Map<string, number[]>;

  constructor(
    readonly minutes: number,
    readonly meters: MeterSpec[],
    seed: number
  ) {
    const r = mulberry32(seed);
    // The true grid power: a day curve, the noise of a house, and now and
    // then export (negative) at midday.
    this.truth = Array.from({ length: minutes + 1 }, (_, m) => {
      const day = (m % 1440) / 1440;
      const base = 350 + 300 * Math.sin(2 * Math.PI * (day - 0.3));
      const sun = day > 0.45 && day < 0.6 ? -900 : 0;
      return Math.round(base + sun + (r() - 0.5) * 160);
    });
    this.noise = new Map(
      meters.map(s => [
        s.id,
        Array.from({ length: minutes + 1 }, () =>
          Math.round((r() - 0.5) * 2 * s.noiseW)
        ),
      ])
    );
  }

  episode(spec: MeterSpec, min: number): Episode | null {
    return spec.episodes.find(e => min >= e.from && min < e.to) ?? null;
  }

  fault(spec: MeterSpec, min: number): Fault {
    if (spec.lost.has(min)) return 'lost';
    return this.episode(spec, min)?.kind ?? 'ok';
  }

  value(spec: MeterSpec, min: number): number {
    return this.truth[min]! + this.noise.get(spec.id)![min]!;
  }

  /** The device as Homey shows it at minute `min` (null: not in the answer). */
  device(spec: MeterSpec, min: number): DeviceSnapshot | null {
    const e = this.episode(spec, min);
    const f = this.fault(spec, min);
    if (f === 'lost') return null;
    const nowMs = T0 + min * MIN;
    const frozenAt = e === null ? min : Math.max(0, e.from - 1);
    let value: unknown = this.value(spec, min);
    // Homey's time of the last update: a few seconds ago.
    let at = nowMs - ((min * 7) % 30) * 1000;
    let available = true;
    switch (f) {
      case 'dead':
        // Homey keeps the last value of a device it marks unavailable.
        available = false;
        value = this.value(spec, frozenAt);
        at = T0 + frozenAt * MIN;
        break;
      case 'novalue':
        value = null;
        break;
      case 'garbage':
        value = GARBAGE[min % GARBAGE.length];
        break;
      case 'stale':
        value = this.value(spec, frozenAt);
        at = T0 + frozenAt * MIN;
        break;
      case 'hanging':
        // The app of the meter keeps setting the same number.
        value = this.value(spec, frozenAt);
        break;
      default:
        break;
    }
    return {
      id: spec.id,
      name: `Meter ${spec.id}`,
      zoneId: null,
      className: 'sensor',
      driverId: spec.driverId,
      available,
      capabilities: {
        [spec.capability]: {
          id: spec.capability,
          type: 'number',
          title: 'Power',
          units: 'W',
          value,
          getable: true,
          lastUpdated: new Date(at).toISOString(),
        },
      },
    };
  }

  devices(min: number): DeviceSnapshot[] {
    return [
      BATTERY,
      ...this.meters.flatMap(s => {
        const d = this.device(s, min);
        return d === null ? [] : [d];
      }),
    ];
  }

  /**
   * Working as far as anyone can tell at check minute `at` from the answer
   * of minute `seen`: a value, available, not older than STALE_MS, and not
   * hung long enough to be told from a quiet meter. Exactly 0 W never
   * counts as stale or hanging (zero on the meter).
   */
  usable(spec: MeterSpec, seen: number, at: number): boolean {
    const f = this.fault(spec, seen);
    if (f === 'ok') return true;
    const e = this.episode(spec, seen);
    if (e === null) return false;
    const frozenZero = this.value(spec, Math.max(0, e.from - 1)) === 0;
    if ((f === 'stale' || f === 'hanging') && frozenZero) return true;
    if (f === 'stale') return (at - (e.from - 1)) * MIN <= STALE_MS;
    if (f === 'hanging') {
      // Told only after HANG_MS, and only while another meter moves.
      const long = (at - e.from) * MIN >= HANG_MS + 10 * MIN;
      const moving = this.meters.some(
        o => o !== spec && this.fault(o, seen) === 'ok'
      );
      return !(long && moving);
    }
    return false;
  }
}

const BATTERY: DeviceSnapshot = {
  id: 'bat',
  name: 'Thuisaccu',
  zoneId: null,
  className: 'battery',
  driverId: `${OWN}battery`,
  available: true,
  capabilities: {},
};

const P1 = (over: Partial<MeterSpec> = {}): MeterSpec => ({
  id: 'p1',
  driverId: 'homey:app:other:p1',
  capability: 'measure_power',
  noiseW: 0,
  episodes: [],
  lost: new Set(),
  ...over,
});
const P2 = (over: Partial<MeterSpec> = {}): MeterSpec => ({
  id: 'p2',
  driverId: `${OWN}p1meter`,
  capability: 'measure_power',
  noiseW: 6,
  episodes: [],
  lost: new Set(),
  ...over,
});
const BAT_GRID = (over: Partial<MeterSpec> = {}): MeterSpec => ({
  id: 'bg',
  driverId: `${OWN}battery`,
  capability: 'measure_power.grid',
  noiseW: 15,
  episodes: [],
  lost: new Set(),
  ...over,
});

function rolesOf(specs: readonly MeterSpec[]): Roles {
  return readRoles({
    current: {
      grid: specs.map(s => ({ deviceId: s.id, capability: s.capability })),
    },
    history: [],
  })!;
}

/** Random fault episodes, apart from each other by at least `gapMin`. */
function episodes(
  seed: number,
  minutes: number,
  count: number,
  kinds: readonly Kind[],
  lenMin: [number, number],
  gapMin = 20
): Episode[] {
  const r = mulberry32(seed);
  const out: Episode[] = [];
  let at = 60 + Math.floor(r() * 120);
  for (let i = 0; i < count && at < minutes - 10; i++) {
    const len = lenMin[0] + Math.floor(r() * (lenMin[1] - lenMin[0] + 1));
    out.push({
      from: at,
      to: Math.min(minutes, at + len),
      kind: kinds[Math.floor(r() * kinds.length)]!,
    });
    at += len + gapMin + Math.floor(r() * 240);
  }
  return out;
}

/** Single lost answers, never two within 10 minutes, never near an episode. */
function lostAnswers(
  seed: number,
  minutes: number,
  count: number,
  avoid: readonly Episode[]
): Set<number> {
  const r = mulberry32(seed);
  const out = new Set<number>();
  let guard = 0;
  while (out.size < count && guard++ < 10_000) {
    const m = Math.floor(r() * minutes);
    const near = (x: number) => Math.abs(x - m) < 10;
    if ([...out].some(near)) continue;
    if (avoid.some(e => m >= e.from - 10 && m < e.to + 10)) continue;
    out.add(m);
  }
  return out;
}

interface Check {
  min: number;
  /** The minute the answer is from (a late answer: earlier). */
  seen: number;
  before: number;
  after: number;
  events: GridEvent[];
  texts: string[];
  restart: boolean;
}

interface Result {
  checks: Check[];
  writes: number;
  events: Array<GridEvent & { min: number; seen: number }>;
}

/**
 * Minute steps over the days: a check at every plan run (minute 2 of each
 * five, as RUN_OFFSET_MS) and at random extra runs; an answer comes late
 * (one to three minutes old) now and then; restarts at the given minutes.
 */
function simulate(
  world: World,
  roles: Roles,
  opts: { seed: number; restarts?: readonly number[]; lateShare?: number }
): Result {
  const r = mulberry32(opts.seed);
  const meta = new Map<string, string>();
  let writes = 0;
  const store = {
    getMeta: (k: string) => meta.get(k) ?? null,
    setMeta: (k: string, v: string) => {
      writes++;
      meta.set(k, v);
    },
  };
  let fo = new GridFailover();
  let slot = 0;
  const restarts = new Set(opts.restarts ?? []);
  let restarted = false;
  const checks: Check[] = [];
  for (let min = 0; min <= world.minutes; min++) {
    if (restarts.has(min)) {
      fo = new GridFailover();
      restarted = true;
    }
    const planRun = min % 5 === 2;
    const kicked = r() < 0.03;
    if (!planRun && !kicked) continue;
    const late = r() < (opts.lateShare ?? 0.05) ? 1 + Math.floor(r() * 3) : 0;
    const seen = Math.max(0, min - late);
    const s = fo.step({
      roles,
      devices: world.devices(seen),
      nowMs: T0 + min * MIN,
      store,
      timeZone: 'Europe/Amsterdam',
    });
    expect(s.error).toBeUndefined();
    checks.push({
      min,
      seen,
      before: slot,
      after: s.choice.slot,
      events: s.events,
      texts: s.texts,
      restart: restarted,
    });
    restarted = false;
    slot = s.choice.slot;
  }
  return {
    checks,
    writes,
    events: checks.flatMap(c =>
      c.events.map(e => ({ ...e, min: c.min, seen: c.seen }))
    ),
  };
}

/** The safety properties of every run. */
function proveSafe(
  world: World,
  res: Result,
  restarts: readonly number[] = []
): void {
  const specs = world.meters;
  let lastEvent: number | null = null;
  const starts = [0, ...restarts].sort((a, b) => a - b);
  for (const c of res.checks) {
    const lastStart = starts.filter(s => s <= c.min).at(-1) ?? 0;
    // The choice changes only with an event, and the event says so.
    if (c.events.length === 0) {
      expect(c.after, `minute ${c.min}: a silent change`).toBe(c.before);
      continue;
    }
    expect(c.events).toHaveLength(1);
    expect(c.texts).toHaveLength(1);
    expect(c.texts[0]).toMatch(/^Meter \d/);
    const e = c.events[0]!;
    expect([e.from, e.to], `minute ${c.min}`).toEqual([c.before, c.after]);
    expect(e.from).not.toBe(e.to);
    // Only to a meter that really works now.
    expect(
      world.usable(specs[e.to]!, c.seen, c.min),
      `minute ${c.min}: target`
    ).toBe(true);
    if (e.kind === 'switch') {
      // Never a switch for a meter that works, nor in the first minutes
      // after a start.
      expect(
        world.fault(specs[e.from]!, c.seen),
        `minute ${c.min}: left a meter that works`
      ).not.toBe('ok');
      expect((c.min - lastStart) * MIN).toBeGreaterThanOrEqual(START_GRACE_MS);
      if (e.problem === 'unavailable' || e.problem === 'no_value') {
        // One missed reading is no switch: the problem lasted.
        const ep = world.episode(specs[e.from]!, c.seen);
        expect(ep, `minute ${c.min}: a single lost answer`).not.toBeNull();
        expect((c.seen - ep!.from) * MIN).toBeGreaterThanOrEqual(
          NO_VALUE_CONFIRM_MS - 3 * MIN
        );
      }
    } else {
      // Back: the earlier meter worked RECOVER_MS without a break, and the
      // last switch is at least MIN_DWELL_MS ago (no flapping).
      expect(lastEvent).not.toBeNull();
      expect((c.min - lastEvent!) * MIN).toBeGreaterThanOrEqual(MIN_DWELL_MS);
      // At every check of the last RECOVER_MS it worked.
      for (const o of res.checks) {
        if (o.min <= c.min - RECOVER_MS / MIN || o.min > c.min) continue;
        expect(
          world.usable(specs[e.to]!, o.seen, o.min),
          `minute ${c.min}: back to a meter that failed at ${o.min}`
        ).toBe(true);
      }
    }
    lastEvent = c.min;
  }
  // The meta table only on a change of meter.
  expect(res.writes).toBeLessThanOrEqual(res.events.length);
}

const DAYS = 4;
const MINUTES = DAYS * 1440;

describe('grid failover simulation: 4 days in minute steps', () => {
  it('one meter: never a switch, whatever it does; the sources of 0.4.29', () => {
    const p1 = P1({
      episodes: episodes(
        11,
        MINUTES,
        40,
        ['dead', 'novalue', 'garbage', 'stale', 'hanging'],
        [3, 240]
      ),
    });
    const world = new World(MINUTES, [p1], 1);
    const roles = rolesOf([p1]);
    const res = simulate(world, roles, { seed: 2, restarts: [1000, 3333] });
    expect(res.events).toEqual([]);
    expect(res.writes).toBe(0);
    for (const c of res.checks) expect(c.after).toBe(0);
    // pickSources with the check's choice = without one (0.4.29).
    const fo = new GridFailover();
    for (let min = 0; min <= MINUTES; min += 37) {
      const devices = world.devices(min);
      const choice = fo.step({
        roles,
        devices,
        nowMs: T0 + min * MIN,
        store: null,
      }).choice;
      expect(activeGrid(roles, choice)).toEqual(activeGrid(roles));
      expect(
        JSON.stringify(pickSources(roles, devices, new Set(), choice))
      ).toBe(JSON.stringify(pickSources(roles, devices, new Set())));
    }
  });

  it('a first meter that keeps working: never a switch, also when the backups misbehave or differ a lot', () => {
    const p1 = P1({ lost: new Set() });
    // Meter 2 differs by up to 500 W and dies, hangs and goes stale;
    // the battery's grid reading likewise.
    const p2 = P2({
      noiseW: 500,
      episodes: episodes(
        21,
        MINUTES,
        30,
        ['dead', 'novalue', 'garbage', 'stale', 'hanging'],
        [5, 300]
      ),
    });
    const bg = BAT_GRID({
      episodes: episodes(22, MINUTES, 30, ['dead', 'hanging'], [5, 180]),
    });
    const lost = lostAnswers(23, MINUTES, 60, []);
    const p1Lost = P1({ lost });
    for (const first of [p1, p1Lost]) {
      const world = new World(MINUTES, [first, p2, bg], 3);
      const roles = rolesOf([first, p2, bg]);
      const res = simulate(world, roles, {
        seed: 4,
        restarts: [500, 2880, 4000],
      });
      expect(res.events).toEqual([]);
      expect(res.writes).toBe(0);
      const fo = new GridFailover();
      const keys = new Set<string>();
      for (const c of res.checks) {
        expect(c.after).toBe(0);
        const devices = world.devices(c.seen);
        const choice = fo.step({
          roles,
          devices,
          nowMs: T0 + c.min * MIN,
          store: null,
        }).choice;
        expect(JSON.stringify(pickSources(roles, devices, keys, choice))).toBe(
          JSON.stringify(pickSources(rolesOf([first]), devices, keys))
        );
      }
    }
  });

  it('a failing first meter, a working backup: safe, and back without flapping', () => {
    const eps = episodes(
      31,
      MINUTES,
      45,
      ['dead', 'novalue', 'garbage', 'stale', 'hanging'],
      [2, 200]
    );
    const p1 = P1({ episodes: eps, lost: lostAnswers(32, MINUTES, 40, eps) });
    const p2 = P2();
    const world = new World(MINUTES, [p1, p2], 5);
    const roles = rolesOf([p1, p2]);
    const restarts = [700, 1501, 2222, 4100];
    const res = simulate(world, roles, { seed: 6, restarts });
    proveSafe(world, res, restarts);
    const switches = res.events.filter(e => e.kind === 'switch');
    const backs = res.events.filter(e => e.kind === 'back');
    // It did switch (the simulation is not empty), at most once per
    // episode of meter 1, and went back each time but maybe the last.
    expect(switches.length).toBeGreaterThan(5);
    expect(switches.length).toBeLessThanOrEqual(eps.length);
    expect(backs.length).toBeGreaterThanOrEqual(switches.length - 1);
    expect(backs.length).toBeLessThanOrEqual(switches.length);
    // Short gaps (one lost answer, a value missing for a minute) never.
    for (const s of switches) {
      const ep = world.episode(p1, s.seen)!;
      expect(ep.to - ep.from).toBeGreaterThanOrEqual(3);
    }
  });

  it('three meters, all of them flaky: safe, and never more switches than faults', () => {
    const kinds: Kind[] = ['dead', 'novalue', 'stale', 'hanging', 'garbage'];
    const e1 = episodes(41, MINUTES, 40, kinds, [3, 150], 10);
    const e2 = episodes(42, MINUTES, 40, kinds, [3, 150], 10);
    const e3 = episodes(43, MINUTES, 40, kinds, [3, 150], 10);
    const specs = [
      P1({ episodes: e1, lost: lostAnswers(44, MINUTES, 20, e1) }),
      P2({ episodes: e2 }),
      BAT_GRID({ episodes: e3 }),
    ];
    const world = new World(MINUTES, specs, 7);
    const restarts = [100, 1234, 2500, 5000];
    const res = simulate(world, rolesOf(specs), {
      seed: 8,
      restarts,
      lateShare: 0.1,
    });
    proveSafe(world, res, restarts);
    const switches = res.events.filter(e => e.kind === 'switch');
    expect(switches.length).toBeGreaterThan(0);
    expect(switches.length).toBeLessThanOrEqual(
      e1.length + e2.length + e3.length
    );
  });

  it('a restart in the middle never repeats a message', () => {
    const eps: Episode[] = [{ from: 100, to: 3000, kind: 'dead' }];
    const p1 = P1({ episodes: eps });
    const p2 = P2();
    const world = new World(MINUTES, [p1, p2], 9);
    // Restarts while meter 1 is dead and after it came back.
    const restarts = [200, 260, 1000, 3005, 3010];
    const res = simulate(world, rolesOf([p1, p2]), { seed: 10, restarts });
    proveSafe(world, res, restarts);
    expect(res.events.map(e => e.kind)).toEqual(['switch', 'back']);
    expect(res.writes).toBe(2);
    expect(res.events[1]!.min).toBeGreaterThanOrEqual(3000 + RECOVER_MS / MIN);
  });

  it('the kept meter survives a restart in every minute of a switch', () => {
    // A restart at each minute around the switch and the way back.
    for (const at of [104, 105, 106, 107, 108, 109, 110, 111, 112, 150]) {
      const eps: Episode[] = [{ from: 100, to: 160, kind: 'novalue' }];
      const p1 = P1({ episodes: eps });
      const world = new World(400, [p1, P2()], 12);
      const restarts = [at];
      const res = simulate(world, rolesOf([p1, P2()]), {
        seed: 13,
        restarts,
        lateShare: 0,
      });
      proveSafe(world, res, restarts);
      expect(res.events.map(e => e.kind)).toEqual(['switch', 'back']);
    }
  });
});
