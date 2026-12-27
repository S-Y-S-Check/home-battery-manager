import { describe, expect, it } from 'vitest';
import type { DeviceSnapshot } from '../webapi/devices';
import { readRoles, type Roles } from '../roles/roles';
import {
  activeGrid,
  decide,
  GRID_FAILOVER_META,
  GridFailover,
  gridEventText,
  HANG_MS,
  HISTORY_MIN_S,
  meanAbsDiff,
  MIN_DWELL_MS,
  NO_FAILOVER,
  NO_VALUE_CONFIRM_MS,
  readFailover,
  RECOVER_MS,
  sampleOf,
  STALE_MS,
  START_GRACE_MS,
  type GridEvent,
  type StepResult,
} from './grid-failover';

const AMS = 'Europe/Amsterdam';
const OWN = 'homey:app:nl.syscheck.ems:';
// Tuesday 15-12-2026 14:00 local (13:00 UTC).
const T0 = Date.parse('2026-12-15T13:00:00Z');
const MIN = 60_000;

interface Meter {
  v: number | null;
  /** Minutes since Homey's last update; undefined = not given. */
  ago?: number;
  available?: boolean;
  consumed?: number;
  returned?: number;
}

function dev(
  id: string,
  name: string,
  driverId: string,
  cap: string,
  m: Meter | null,
  nowMs: number
): DeviceSnapshot[] {
  if (m === null) return [];
  const c = (k: string, value: unknown, at: string | null) => ({
    id: k,
    type: 'number' as const,
    title: k,
    units: 'W',
    value,
    getable: true,
    lastUpdated: at,
  });
  const at =
    m.ago === undefined ? null : new Date(nowMs - m.ago * MIN).toISOString();
  const caps: DeviceSnapshot['capabilities'] = { [cap]: c(cap, m.v, at) };
  if (m.consumed !== undefined) {
    caps['meter_power.consumed'] = c('meter_power.consumed', m.consumed, null);
  }
  if (m.returned !== undefined) {
    caps['meter_power.returned'] = c('meter_power.returned', m.returned, null);
  }
  return [
    {
      id,
      name,
      zoneId: null,
      className: 'sensor',
      driverId,
      available: m.available !== false,
      capabilities: caps,
    },
  ];
}

/** Meter 1 (another app's P1), meter 2 (this app's P1 meter), meter 3 (the battery's grid). */
function world(
  nowMs: number,
  a: Meter | null,
  b: Meter | null = null,
  c: Meter | null = null
): DeviceSnapshot[] {
  return [
    ...dev('p1', 'P1 meter', 'homey:app:other:p1', 'measure_power', a, nowMs),
    ...dev('p2', 'P1-meter', `${OWN}p1meter`, 'measure_power', b, nowMs),
    ...dev('bat', 'Thuisaccu', `${OWN}battery`, 'measure_power.grid', c, nowMs),
  ];
}

const REF = {
  p1: { deviceId: 'p1', capability: 'measure_power' },
  p2: { deviceId: 'p2', capability: 'measure_power' },
  bat: { deviceId: 'bat', capability: 'measure_power.grid' },
};
const roles = (...refs: Array<keyof typeof REF>): Roles =>
  readRoles({ current: { grid: refs.map(r => REF[r]) }, history: [] })!;
const TWO = roles('p1', 'p2');

function memStore(): Map<string, string> & {
  getMeta(k: string): string | null;
  setMeta(k: string, v: string): void;
  writes: number;
} {
  const m = new Map<string, string>() as Map<string, string> & {
    getMeta(k: string): string | null;
    setMeta(k: string, v: string): void;
    writes: number;
  };
  m.writes = 0;
  m.getMeta = k => m.get(k) ?? null;
  m.setMeta = (k, v) => {
    m.writes++;
    m.set(k, v);
  };
  return m;
}

/** Runs checks every 5 minutes; `at(min)` gives the meters at that minute. */
function run(
  fo: GridFailover,
  r: Roles,
  from: number,
  to: number,
  at: (min: number, nowMs: number) => DeviceSnapshot[],
  store: ReturnType<typeof memStore> | null = null
): Array<StepResult & { min: number }> {
  const out: Array<StepResult & { min: number }> = [];
  for (let min = from; min <= to; min += 5) {
    const nowMs = T0 + min * MIN;
    out.push({
      min,
      ...fo.step({ roles: r, devices: at(min, nowMs), nowMs, store }),
    });
  }
  return out;
}

const events = (steps: Array<StepResult & { min: number }>) =>
  steps.flatMap(s => s.events.map(e => ({ min: s.min, ...e })));
const slots = (steps: Array<StepResult & { min: number }>) =>
  steps.map(s => s.choice.slot);
/** A meter that moves: a different value every check. */
const moving = (min: number, base = 300): Meter => ({
  v: base + (min % 7) * 11,
  ago: 0.1,
});

describe('readFailover', () => {
  it('reads what it wrote, and nothing from garbage or old data', () => {
    expect(readFailover(null)).toEqual(NO_FAILOVER);
    expect(readFailover('')).toEqual(NO_FAILOVER);
    expect(readFailover('{x')).toEqual(NO_FAILOVER);
    expect(readFailover('5')).toEqual(NO_FAILOVER);
    expect(readFailover('{"active":7}')).toEqual(NO_FAILOVER);
    const kept = {
      active: 'p2/measure_power',
      sinceMs: 1,
      reason: 'stale',
      from: 'p1/measure_power',
      problemSinceMs: 0,
    };
    expect(readFailover(JSON.stringify(kept))).toEqual(kept);
    expect(
      readFailover(JSON.stringify({ ...kept, reason: 'bogus', sinceMs: 'x' }))
    ).toEqual({ ...kept, reason: null, sinceMs: null });
  });
});

describe('sampleOf', () => {
  it('a missing device, a missing value, garbage and the counters', () => {
    const now = T0;
    expect(sampleOf(REF.p1, [])).toEqual({
      available: false,
      value: null,
      updatedMs: null,
      consumed: null,
      returned: null,
    });
    const d = world(now, {
      v: 250,
      ago: 2,
      consumed: 26867.448,
      returned: 4500.719,
    });
    expect(sampleOf(REF.p1, d)).toEqual({
      available: true,
      value: 250,
      updatedMs: now - 2 * MIN,
      consumed: 26867.448,
      returned: 4500.719,
    });
    expect(sampleOf(REF.p1, world(now, { v: null })).value).toBeNull();
    expect(
      sampleOf(REF.p1, world(now, { v: 'x' as unknown as number })).value
    ).toBeNull();
    expect(
      sampleOf(REF.p1, world(now, { v: Infinity as number })).value
    ).toBeNull();
    expect(
      sampleOf(REF.p1, world(now, { v: 1, available: false }))
    ).toMatchObject({ available: false, value: 1 });
  });
});

describe('one meter, or a healthy first meter: as in 0.4.29', () => {
  it('one meter never switches, also when it is dead', () => {
    const fo = new GridFailover();
    const one = roles('p1');
    const steps = run(fo, one, 0, 120, (_m, now) =>
      world(now, { v: null, available: false })
    );
    expect(events(steps)).toEqual([]);
    expect(steps.every(s => s.choice.live === one.current.grid![0])).toBe(true);
    for (const s of steps) {
      expect(activeGrid(one, s.choice)).toEqual(activeGrid(one));
    }
  });

  it('no roles, no grid meter: nothing', () => {
    const fo = new GridFailover();
    const s = fo.step({ roles: null, devices: [], nowMs: T0, store: null });
    expect(s.choice).toEqual({ slot: 0, live: null, history: null });
    expect(activeGrid(null)).toEqual({ live: null, history: null });
  });

  it('a noisy difference between the meters is never a reason', () => {
    const fo = new GridFailover();
    const store = memStore();
    // Meter 2 reads 300 to 900 W more, and jumps about.
    const steps = run(
      fo,
      TWO,
      0,
      24 * 60,
      (m, now) =>
        world(now, moving(m), { v: 900 + ((m * 37) % 300), ago: 0.1 }),
      store
    );
    expect(events(steps)).toEqual([]);
    expect(new Set(slots(steps))).toEqual(new Set([0]));
    // The same refs as without any check, and nothing written.
    for (const s of steps) {
      expect(activeGrid(TWO, s.choice)).toEqual(activeGrid(TWO));
    }
    expect(store.writes).toBe(0);
  });

  it('a quiet first meter with Homey times unknown is no failure', () => {
    // Without lastUpdated and with the backup just as quiet: nothing hangs.
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 180, (_m, now) =>
      world(now, { v: 0 }, { v: 0 })
    );
    expect(events(steps)).toEqual([]);
  });
});

describe('failover', () => {
  it('dead first meter: after two checks, not after one', () => {
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 30, (m, now) =>
      world(
        now,
        m >= 10 ? { v: 250, available: false } : moving(m),
        moving(m, 280)
      )
    );
    expect(slots(steps)).toEqual([0, 0, 0, 1, 1, 1, 1]);
    expect(events(steps)).toEqual([
      {
        min: 15,
        kind: 'switch',
        from: 0,
        to: 1,
        problem: 'unavailable',
        sinceMs: T0 + 10 * MIN,
        value: null,
      },
    ]);
    expect(NO_VALUE_CONFIRM_MS).toBeLessThanOrEqual(5 * MIN);
  });

  it('one missed reading is no switch', () => {
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 60, (m, now) =>
      world(now, m === 10 || m === 30 ? { v: null } : moving(m), moving(m, 280))
    );
    expect(events(steps)).toEqual([]);
  });

  it('a first meter without a value switches, and says since when', () => {
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 20, (m, now) =>
      world(now, m >= 5 ? { v: null } : moving(m), moving(m))
    );
    const e = events(steps)[0]!;
    expect(e).toMatchObject({ min: 10, problem: 'no_value', to: 1 });
    expect(gridEventText(e, ['P1 meter', 'P1-meter'], AMS)).toBe(
      'De P1 meter (meter 1) geeft sinds 14:05 geen waarde. De app gebruikt nu meter 2 (P1-meter).'
    );
  });

  it('stale: Homey saw no update for more than ten minutes', () => {
    const fo = new GridFailover();
    // The last update at 14:00; checks every 5 min.
    const steps = run(fo, TWO, 0, 20, (m, now) =>
      world(now, { v: 250, ago: m }, moving(m))
    );
    // At 10 min exactly it is not stale yet; at 15 it is.
    expect(slots(steps)).toEqual([0, 0, 0, 1, 1]);
    expect(events(steps)[0]).toMatchObject({
      min: 15,
      problem: 'stale',
      sinceMs: T0,
    });
    expect(STALE_MS).toBe(10 * MIN);
  });

  it('hanging: the same value for half an hour while the other moves', () => {
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 60, (m, now) =>
      // Homey keeps calling it fresh; only the value tells.
      world(now, m >= 10 ? { v: 512, ago: 0.1 } : moving(m), moving(m))
    );
    const e = events(steps);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatchObject({
      min: 40,
      problem: 'hanging',
      value: 512,
      sinceMs: T0 + 10 * MIN,
    });
    expect(HANG_MS).toBe(30 * MIN);
    expect(gridEventText(e[0]!, [null, null], AMS)).toBe(
      'Meter 1 blijft sinds 14:10 hangen op 512 W. De app gebruikt nu meter 2.'
    );
  });

  it('not hanging when the other meter is just as still', () => {
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 120, (_m, now) =>
      world(now, { v: 512, ago: 0.1 }, { v: 500, ago: 0.1 })
    );
    expect(events(steps)).toEqual([]);
  });

  it('both dead: it stays where it is and says nothing', () => {
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 60, (_m, now) =>
      world(now, { v: null }, { v: 3, available: false })
    );
    expect(events(steps)).toEqual([]);
    expect(new Set(slots(steps))).toEqual(new Set([0]));
  });

  it('just after a (Homey) restart it only watches for ten minutes', () => {
    // Meter 1 shows a value from before the restart (40 min old) and gets
    // its first new one at minute 5: no switch.
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 30, (m, now) =>
      world(now, m < 5 ? { v: 250, ago: 40 } : moving(m), moving(m))
    );
    expect(events(steps)).toEqual([]);
    // Still old at minute 10: then it leaves it.
    const late = new GridFailover();
    const after = run(late, TWO, 0, 15, (_m, now) =>
      world(now, { v: 250, ago: 40 }, moving(0))
    );
    expect(events(after).map(x => [x.min, x.problem])).toEqual([[10, 'stale']]);
    expect(START_GRACE_MS).toBe(10 * MIN);
  });

  it('three meters: the first healthy one after the dead ones', () => {
    const fo = new GridFailover();
    const three = roles('p1', 'p2', 'bat');
    const steps = run(fo, three, 0, 15, (m, now) =>
      world(now, { v: null }, { v: null }, moving(m))
    );
    expect(events(steps)[0]).toMatchObject({ from: 0, to: 2 });
    expect(steps.at(-1)!.choice.live).toEqual(REF.bat);
  });
});

describe('back to the first meter (hysteresis)', () => {
  // Dead from 14:10 to 14:30, switched at 14:15; healthy again from 14:35.
  const dead = (m: number) => m >= 10 && m < 35;
  const at = (m: number, now: number) =>
    world(now, dead(m) ? { v: null } : moving(m), moving(m, 290));

  it('only after 15 minutes healthy and 30 minutes after the switch', () => {
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 90, at);
    const e = events(steps);
    expect(e.map(x => [x.min, x.kind, x.from, x.to])).toEqual([
      [15, 'switch', 0, 1],
      // Healthy from 35: 15 min at 50, but the switch was at 15: 30 min at 45.
      [50, 'back', 1, 0],
    ]);
    expect(gridEventText(e[1]!, ['P1 meter', 'P1-meter'], AMS)).toBe(
      'De P1 meter (meter 1) werkt sinds 14:35 weer goed. De app gebruikt hem weer in plaats van meter 2.'
    );
    expect(RECOVER_MS).toBe(15 * MIN);
  });

  it('the minimum time on the backup holds it there', () => {
    const fo = new GridFailover();
    // Dead only at 10 and 15: switched at 15, healthy from 20 (15 min at 35),
    // but the switch was at 15: not back before 45.
    const steps = run(fo, TWO, 0, 60, (m, now) =>
      world(now, m === 10 || m === 15 ? { v: null } : moving(m), moving(m))
    );
    expect(events(steps).map(x => [x.min, x.kind])).toEqual([
      [15, 'switch'],
      [45, 'back'],
    ]);
    expect(MIN_DWELL_MS).toBe(30 * MIN);
  });

  it('a first meter that fails again in between starts its count again', () => {
    const fo = new GridFailover();
    const flaky = (m: number) => (m >= 10 && m < 20) || m === 45;
    const steps = run(fo, TWO, 0, 90, (m, now) =>
      world(now, flaky(m) ? { v: null } : moving(m), moving(m))
    );
    // Healthy from 20, broken at 45, healthy again from 50: back at 65.
    expect(events(steps).map(x => [x.min, x.kind])).toEqual([
      [15, 'switch'],
      [65, 'back'],
    ]);
  });

  it('when the backup fails, at once to a healthy first meter', () => {
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 40, (m, now) =>
      world(
        now,
        m >= 10 && m < 20 ? { v: null } : moving(m),
        m >= 25 ? { v: null } : moving(m)
      )
    );
    expect(events(steps).map(x => [x.min, x.kind, x.from, x.to])).toEqual([
      [15, 'switch', 0, 1],
      [30, 'switch', 1, 0],
    ]);
  });
});

describe('review: no false switch', () => {
  it('an extra run (kicked) three minutes after a missed reading is no switch', () => {
    // Plan runs every 5 min, but a run can be kicked in between: the
    // problem must last NO_VALUE_CONFIRM_MS, not two checks.
    const fo = new GridFailover();
    const at = (m: number, now: number) =>
      world(now, m >= 10 && m < 14 ? { v: null } : moving(m), moving(m));
    const steps = [0, 5, 10, 13, 15, 20].map(m => ({
      min: m,
      ...fo.step({
        roles: TWO,
        devices: at(m, T0 + m * MIN),
        nowMs: T0 + m * MIN,
        store: null,
      }),
    }));
    expect(events(steps)).toEqual([]);
    expect(NO_VALUE_CONFIRM_MS).toBeGreaterThan(3 * MIN);
  });

  it('exactly 0 W (zero on the meter) is never hanging nor stale', () => {
    // The battery holds the grid at 0 W; meter 1 reads it exactly, the
    // backup moves by its own few watts. Homey's time of meter 1 is the
    // time of its last change (or the meter keeps saying 0 W fresh).
    for (const ago of [0.1, undefined]) {
      const fo = new GridFailover();
      const steps = run(fo, TWO, 0, 180, (m, now) =>
        world(now, { v: 0, ago: ago ?? m }, moving(m, 3))
      );
      expect(events(steps)).toEqual([]);
    }
    // The same at 12 W is hanging (fresh) or stale (old): it switches.
    const hung = run(new GridFailover(), TWO, 0, 60, (m, now) =>
      world(now, { v: 12, ago: 0.1 }, moving(m, 3))
    );
    expect(events(hung).map(e => e.problem)).toEqual(['hanging']);
    const old = run(new GridFailover(), TWO, 0, 60, (m, now) =>
      world(now, { v: 12, ago: m }, moving(m, 3))
    );
    expect(events(old).map(e => e.problem)).toEqual(['stale']);
  });

  it('a backup that froze a minute after meter 1 is no proof that meter 1 hangs', () => {
    // Both freeze (one hub behind both); the backup changed once after.
    const fo = new GridFailover();
    const steps = run(fo, TWO, 0, 180, (m, now) =>
      world(now, { v: 512, ago: 0.1 }, { v: m < 5 ? 300 : 301, ago: 0.1 })
    );
    expect(events(steps)).toEqual([]);
    // A backup that keeps moving: meter 1 hangs after HANG_MS.
    const moved = run(new GridFailover(), TWO, 0, 60, (m, now) =>
      world(now, { v: 512, ago: 0.1 }, moving(m))
    );
    expect(events(moved).map(e => [e.min, e.problem])).toEqual([
      [30, 'hanging'],
    ]);
  });
});

describe('review: Homey clock set back', () => {
  it('a switch kept in the future does not hold the backup until then', () => {
    const store = memStore();
    store.setMeta(
      GRID_FAILOVER_META,
      JSON.stringify({
        active: 'p2/measure_power',
        sinceMs: T0 + 86_400_000,
        reason: 'stale',
        from: 'p1/measure_power',
        problemSinceMs: T0 + 86_000_000,
      })
    );
    const fo = new GridFailover();
    const steps = run(
      fo,
      TWO,
      0,
      60,
      (m, now) => world(now, moving(m), moving(m)),
      store
    );
    // The dwell counts from the first check (T0): back at 30.
    expect(events(steps).map(x => [x.min, x.kind])).toEqual([[30, 'back']]);
  });

  it('after the clock went back, the first ten minutes count again and a dead meter is left', () => {
    const fo = new GridFailover();
    run(fo, TWO, 0, 30, (m, now) => world(now, moving(m), moving(m)));
    // The clock goes back two hours; meter 1 dies right then.
    const steps = run(fo, TWO, -120, -90, (m, now) =>
      world(now, { v: null }, moving(m))
    );
    const e = events(steps);
    expect(e.map(x => [x.min, x.kind, x.problem])).toEqual([
      [-110, 'switch', 'no_value'],
    ]);
  });

  it('after the clock went back, a healthy meter 1 still counts as healthy', () => {
    const store = memStore();
    store.setMeta(
      GRID_FAILOVER_META,
      JSON.stringify({
        active: 'p2/measure_power',
        sinceMs: T0 - 60 * MIN,
        reason: 'stale',
        from: 'p1/measure_power',
        problemSinceMs: T0 - 70 * MIN,
      })
    );
    const fo = new GridFailover();
    const at = (m: number, now: number) => world(now, moving(m), moving(m));
    expect(events(run(fo, TWO, 0, 10, at, store))).toEqual([]);
    // Two hours back: healthy 15 min and the switch (now "in the future")
    // 30 min ago, counted from the jump: back at -90, not at +15.
    const steps = run(fo, TWO, -120, -60, at, store);
    expect(events(steps).map(x => [x.min, x.kind])).toEqual([[-90, 'back']]);
  });
});

describe('a restart in the middle', () => {
  it('keeps the meter in use and its time, and says nothing again', () => {
    const store = memStore();
    const a = new GridFailover();
    const first = run(
      a,
      TWO,
      0,
      20,
      (m, now) => world(now, m >= 5 ? { v: null } : moving(m), moving(m)),
      store
    );
    expect(events(first)).toHaveLength(1);
    expect(JSON.parse(store.get(GRID_FAILOVER_META)!)).toMatchObject({
      active: 'p2/measure_power',
      sinceMs: T0 + 10 * MIN,
      reason: 'no_value',
      from: 'p1/measure_power',
    });
    // The app restarts at 14:25; meter 1 is healthy again from then.
    const b = new GridFailover();
    const after = run(
      b,
      TWO,
      25,
      60,
      (m, now) => world(now, moving(m), moving(m)),
      store
    );
    // Still on meter 2 (no message), back once meter 1 was healthy 15 min
    // and (review) watched for the 30 minutes of the hang test.
    expect(after[0]!.choice.slot).toBe(1);
    expect(events(after).map(x => [x.min, x.kind])).toEqual([[55, 'back']]);
    expect(store.get(GRID_FAILOVER_META)).toBe('');
  });

  it('with the first meter still dead: no second message', () => {
    const store = memStore();
    const at = (m: number, now: number) => world(now, { v: null }, moving(m));
    const a = new GridFailover();
    expect(events(run(a, TWO, 0, 10, at, store))).toHaveLength(1);
    const b = new GridFailover();
    const after = run(b, TWO, 15, 60, at, store);
    expect(events(after)).toEqual([]);
    expect(new Set(slots(after))).toEqual(new Set([1]));
  });

  it('the minimum time counts from the switch before the restart', () => {
    const store = memStore();
    store.setMeta(
      GRID_FAILOVER_META,
      JSON.stringify({
        active: 'p2/measure_power',
        sinceMs: T0 - 60 * MIN,
        reason: 'stale',
        from: 'p1/measure_power',
        problemSinceMs: T0 - 70 * MIN,
      })
    );
    const fo = new GridFailover();
    const steps = run(
      fo,
      TWO,
      0,
      30,
      (m, now) => world(now, moving(m), moving(m)),
      store
    );
    // Dwell long over: back as soon as meter 1 was healthy 15 minutes and
    // (review) watched for the 30 minutes of the hang test.
    expect(events(steps).map(x => [x.min, x.kind])).toEqual([[30, 'back']]);
  });
});

describe('changed roles', () => {
  it('the meter in use left the role: the first one, without a message', () => {
    const store = memStore();
    const fo = new GridFailover();
    run(fo, TWO, 0, 15, (m, now) => world(now, { v: null }, moving(m)), store);
    expect(store.get(GRID_FAILOVER_META)).toContain('p2/');
    const other = roles('p1', 'bat');
    const s = fo.step({
      roles: other,
      devices: world(T0 + 20 * MIN, moving(20), null, moving(20)),
      nowMs: T0 + 20 * MIN,
      store,
    });
    expect(s.choice.slot).toBe(0);
    expect(s.events).toEqual([]);
    expect(store.get(GRID_FAILOVER_META)).toBe('');
  });

  it('a first meter that failed long ago goes at once to a new backup', () => {
    const fo = new GridFailover();
    run(fo, roles('p1'), 0, 15, () => world(T0, { v: null }));
    const s = fo.step({
      roles: roles('p1', 'bat'),
      devices: world(T0 + 20 * MIN, { v: null }, null, moving(20)),
      nowMs: T0 + 20 * MIN,
      store: null,
    });
    expect(s.events).toMatchObject([{ from: 0, to: 1, problem: 'no_value' }]);
    expect(s.choice.live).toEqual(REF.bat);
  });

  it('the meter in use was put first: no fall back from it', () => {
    const r = decide(
      { ...NO_FAILOVER, active: 'p2/measure_power', sinceMs: 1 },
      ['p2/measure_power', 'p1/measure_power'],
      [
        { problem: null, sinceMs: null, failed: false, goodSinceMs: 0 },
        { problem: null, sinceMs: null, failed: false, goodSinceMs: 0 },
      ],
      [],
      T0
    );
    expect(r.event).toBeNull();
    expect(r.state.active).toBeNull();
  });

  it('down to one meter: no failover any more', () => {
    const store = memStore();
    const fo = new GridFailover();
    run(fo, TWO, 0, 15, (m, now) => world(now, { v: null }, moving(m)), store);
    const s = fo.step({
      roles: roles('p2'),
      devices: world(T0 + 20 * MIN, null, moving(20)),
      nowMs: T0 + 20 * MIN,
      store,
    });
    expect(s.choice.live).toEqual(REF.p2);
    expect(store.get(GRID_FAILOVER_META)).toBe('');
  });
});

describe('the history (learner, day counters)', () => {
  const nowMs = T0 + 15 * MIN;
  const switched = (firstSeenAgoS: number) => {
    const fo = new GridFailover();
    run(fo, TWO, 0, 10, (m, now) => world(now, { v: null }, moving(m)));
    return fo.step({
      roles: TWO,
      devices: world(nowMs, { v: null }, moving(15)),
      nowMs,
      store: null,
      signals: [
        { key: 'p1/measure_power', firstSeen: 0 },
        {
          key: 'p2/measure_power',
          firstSeen: Math.floor(nowMs / 1000) - firstSeenAgoS,
        },
      ],
    }).choice;
  };

  it('stays on the first meter while the backup has too little past', () => {
    for (const ago of [3 * 86400, 7 * 86400 - 3600]) {
      const c = switched(ago);
      expect(c.live).toEqual(REF.p2);
      expect(c.history).toEqual(REF.p1);
    }
  });

  it('follows a backup recorded for a week', () => {
    const c = switched(7 * 86400);
    expect(c).toEqual({ slot: 1, live: REF.p2, history: REF.p2 });
    expect(HISTORY_MIN_S).toBe(7 * 86400);
  });

  it('activeGrid refuses a choice that no longer fits the roles', () => {
    expect(
      activeGrid(TWO, { slot: 1, live: REF.bat, history: REF.bat })
    ).toEqual({ live: REF.p1, history: REF.p1 });
    expect(activeGrid(TWO, { slot: 1, live: REF.p2, history: REF.p1 })).toEqual(
      { live: REF.p2, history: REF.p1 }
    );
  });
});

describe('texts', () => {
  const e = (over: Partial<GridEvent>): GridEvent => ({
    kind: 'switch',
    from: 0,
    to: 1,
    problem: 'unavailable',
    sinceMs: T0,
    value: null,
    ...over,
  });
  it('per problem, in plain Dutch', () => {
    expect(gridEventText(e({}), ['A', 'B'], AMS)).toBe(
      'Meter 1 (A) is sinds 14:00 niet bereikbaar. De app gebruikt nu meter 2 (B).'
    );
    expect(gridEventText(e({ problem: 'stale' }), [], AMS)).toBe(
      'Meter 1 geeft sinds 14:00 geen nieuwe waarde. De app gebruikt nu meter 2.'
    );
    expect(gridEventText(e({ problem: 'hanging' }), [], AMS)).toContain(
      'steeds dezelfde waarde'
    );
    expect(gridEventText(e({ from: 1, to: 0 }), ['A', 'B'], AMS)).toBe(
      'Meter 2 (B) is sinds 14:00 niet bereikbaar. De app gebruikt nu meter 1 (A).'
    );
  });
  it('names the day when the problem began on another day', () => {
    // Same day: only the time, as before.
    expect(gridEventText(e({}), [], AMS, T0 + 3 * 3600_000)).toContain(
      'sinds 14:00 niet'
    );
    // Two days later the time alone would read as today.
    const text = gridEventText(e({}), [], AMS, T0 + 2 * 86_400_000);
    const d = new Intl.DateTimeFormat('nl-NL', {
      timeZone: AMS,
      day: '2-digit',
      month: '2-digit',
    })
      .formatToParts(new Date(T0))
      .reduce<Record<string, string>>(
        (o, p) => ({ ...o, [p.type]: p.value }),
        {}
      );
    expect(text).toContain(`sinds ${d.day}-${d.month} om 14:00 niet`);
  });

  it('never a serial number: only the names Homey gives', () => {
    const fo = new GridFailover();
    const names = GridFailover.names(TWO, world(T0, moving(0), moving(0)));
    expect(names).toEqual(['P1 meter', 'P1-meter']);
    expect(GridFailover.names(TWO, [])).toEqual([null, null]);
    expect(fo).toBeDefined();
  });
});

describe('the comparison for Instellen, Meters en zon', () => {
  const store = (rows: Array<[number, number, number | null]>) => ({
    ...memStore(),
    listSignals: () => [
      { key: 'p1/measure_power', id: 1 },
      { key: 'p2/measure_power', id: 2 },
    ],
    readAggregatesFor: (
      _l: 'quarter',
      ids: readonly number[],
      fromS: number,
      toS: number
    ) =>
      rows
        .filter(([id, ts]) => ids.includes(id) && ts >= fromS && ts <= toS)
        .map(([signalId, ts, mean]) => ({ signalId, ts, mean })),
  });

  it('mean absolute difference per quarter, only where both have one', () => {
    const nowS = T0 / 1000;
    const s = store([
      [1, nowS - 3600, 100],
      [2, nowS - 3600, 110],
      [1, nowS - 2700, 200],
      [2, nowS - 2700, 180],
      [1, nowS - 1800, 50],
      [2, nowS - 1800, null],
      [2, nowS - 900, 999],
      // More than a day ago: not counted.
      [1, nowS - 90000, 0],
      [2, nowS - 90000, 5000],
    ]);
    expect(meanAbsDiff(s, 'p1/measure_power', 'p2/measure_power', T0)).toEqual({
      w: 15,
      n: 2,
    });
    expect(meanAbsDiff(s, 'p1/measure_power', 'x/y', T0)).toEqual({
      w: null,
      n: 0,
    });
    expect(meanAbsDiff(null, 'a', 'b', T0)).toEqual({ w: null, n: 0 });
  });

  it('before the first check: the meters, no numbers', () => {
    const fo = new GridFailover();
    const v = fo.view(roles('p1', 'bat'), null, T0);
    expect(v).toMatchObject({ active: 0, sinceMs: null, checkedMs: null });
    expect(v.meters.map(m => [m.slot, m.batteryGrid, m.w, m.diffW])).toEqual([
      [0, false, null, null],
      [1, true, null, null],
    ]);
  });

  it('now, over 24 hours and the counters; and which meter is in use', () => {
    const s = store([
      [1, T0 / 1000 - 900, 300],
      [2, T0 / 1000 - 900, 290],
    ]);
    const fo = new GridFailover();
    const meters = (m: number, now: number) =>
      world(
        now,
        m >= 5
          ? { v: null }
          : { v: 300, ago: 0.1, consumed: 26867.448, returned: 4500.719 },
        { v: 288, ago: 0.1, consumed: 26867.45, returned: 4500.7 }
      );
    run(fo, TWO, 0, 10, meters, s);
    const v = fo.view(TWO, s, T0 + 10 * MIN);
    expect(v).toMatchObject({
      active: 1,
      sinceMs: T0 + 10 * MIN,
      reason: 'no_value',
      fromSlot: 0,
      problemSinceMs: T0 + 5 * MIN,
      checkedMs: T0 + 10 * MIN,
    });
    expect(v.meters[0]).toMatchObject({ problem: 'no_value', w: null });
    // Meter 1 has no value now: no difference now, nor of the counters.
    expect(v.meters[1]).toMatchObject({
      diffW: null,
      avgDiffW: 10,
      avgQuarters: 1,
      importDiffKwh: null,
    });
    // Another app (its own kept state): meter 1 healthy.
    const own = store([]);
    const healthy = new GridFailover();
    run(healthy, TWO, 0, 0, (_m, now) => meters(0, now), own);
    expect(healthy.view(TWO, own, T0).meters[1]).toMatchObject({
      diffW: -12,
      importDiffKwh: 0.002,
      exportDiffKwh: -0.019,
      problem: null,
    });
    expect(healthy.view(TWO, own, T0)).toMatchObject({
      active: 0,
      reason: null,
      sinceMs: null,
    });
  });

  it('a check that fails never stops the plan: the first meter', () => {
    const fo = new GridFailover();
    const broken = {
      getMeta: () => {
        throw new Error('database closed');
      },
      setMeta: () => undefined,
    };
    const s = fo.step({
      roles: TWO,
      devices: world(T0, moving(0), moving(0)),
      nowMs: T0,
      store: broken,
    });
    expect(s.error).toBe('database closed');
    expect(s.choice).toEqual({ slot: 0, live: REF.p1, history: REF.p1 });
    expect(s.texts).toEqual([]);
    expect(fo.view(TWO, broken, T0).active).toBe(0);
  });

  it('the message comes with the step, in Homey time; a switch not kept still stands', () => {
    const full = {
      getMeta: () => null,
      setMeta: () => {
        throw new Error('disk full');
      },
    };
    // Meter 1 empty from 14:00; checked at 14:00 and 14:05 without a store.
    const g = new GridFailover();
    run(g, TWO, 0, 5, (m, now) => world(now, { v: null }, moving(m)));
    const r = g.step({
      roles: TWO,
      devices: world(T0 + 10 * MIN, { v: null }, moving(10)),
      nowMs: T0 + 10 * MIN,
      store: full,
      timeZone: AMS,
    });
    expect(r.choice.slot).toBe(1);
    expect(r.error).toBe('disk full');
    expect(r.texts).toEqual([
      'De P1 meter (meter 1) geeft sinds 14:00 geen waarde. De app gebruikt nu meter 2 (P1-meter).',
    ]);
  });

  it('0.5.8: the message in English, the switch the same', () => {
    const one = (lang?: 'nl' | 'en') => {
      const g = new GridFailover();
      run(g, TWO, 0, 5, (m, now) => world(now, { v: null }, moving(m)));
      return g.step({
        roles: TWO,
        devices: world(T0 + 10 * MIN, { v: null }, moving(10)),
        nowMs: T0 + 10 * MIN,
        store: null,
        timeZone: AMS,
        ...(lang === undefined ? {} : { lang }),
      });
    };
    const en = one('en');
    expect(en.texts).toEqual([
      'The P1 meter (meter 1) has given no value since 14:00. The app now uses meter 2 (P1-meter).',
    ]);
    // Only the text differs: the choice and the event are the same.
    for (const other of [one('nl'), one()]) {
      expect(other.texts).toEqual([
        'De P1 meter (meter 1) geeft sinds 14:00 geen waarde. De app gebruikt nu meter 2 (P1-meter).',
      ]);
      expect({ ...other, texts: [] }).toEqual({ ...en, texts: [] });
    }
  });
});

describe('0.7.2: what the meters show, for the words of `no-grid.ts`', () => {
  const ONE = roles('p1');
  const look = (g: GridFailover, m: number, w: number | null) => {
    const devices = world(T0 + m * MIN, { v: w, ago: 0 });
    g.step({ roles: ONE, devices, nowMs: T0 + m * MIN, store: null });
    const { stillMs, stepW } = g.now()[0]!;
    return [stillMs === null ? null : (stillMs - T0) / MIN, stepW];
  };

  it('since when a number stands still, also between two plan runs', () => {
    const g = new GridFailover();
    expect(look(g, 0, 230)).toEqual([0, 10]);
    expect(look(g, 5, 230)).toEqual([0, 10]);
    // At a minute check it was another one, and then the same again.
    g.saw(REF.p1, { value: 260, updatedMs: null }, T0 + 7 * MIN);
    g.saw(REF.p1, { value: 230, updatedMs: null }, T0 + 8 * MIN);
    expect(look(g, 10, 230)).toEqual([8, 10]);
    // The clock was set back: from now.
    expect(look(g, 2, 230)).toEqual([2, 10]);
    // Off for hours, and by chance the same number: it may have moved.
    expect(look(g, 300, 230)).toEqual([300, 10]);
    expect(look(g, 315, 230)).toEqual([300, 10]);
    // At the first look Homey had it for three hours already.
    const old = new GridFailover();
    old.saw(REF.p1, { value: 0, updatedMs: T0 - 180 * MIN }, T0);
    expect(look(old, 0, 0)).toEqual([-180, 100]);
  });

  it('the steps it counts in: the finest it ever showed', () => {
    const g = new GridFailover();
    const steps = [0, 300, -1200, 2250, null, 180, 200, 181, 400].map(
      (w, i) => look(g, i * 5, w)[1]
    );
    expect(steps).toEqual([100, 100, 100, 50, 50, 10, 10, 1, 1]);
    // Another meter put in its place is watched afresh.
    g.rename('p1/measure_power', 'p9/measure_power');
    expect(look(g, 60, 300)).toEqual([60, 100]);
  });

  it('does not touch the choice of the meter', () => {
    const plain = new GridFailover();
    const seen = new GridFailover();
    for (let m = 0; m <= 90; m += 5) {
      const hang = { v: m < 20 ? 300 + m : 320, ago: 0 };
      const x = {
        roles: TWO,
        devices: world(T0 + m * MIN, hang, moving(m)),
        nowMs: T0 + m * MIN,
        store: null,
      };
      const a = plain.step(x);
      for (let k = 0; k < 5; k++) {
        const s = { value: k, updatedMs: null };
        seen.saw(REF.p1, s, T0 + (m - 4 + k) * MIN);
      }
      expect(seen.step(x), `${m}`).toEqual(a);
    }
    expect(plain.view(TWO, null, T0).active).toBe(1);
  });
});
