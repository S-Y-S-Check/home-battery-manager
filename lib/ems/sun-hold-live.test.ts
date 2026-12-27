import { describe, expect, it } from 'vitest';
import { EXEC_CONFIG } from './exec';
import { LiveSteer, type LiveBattery } from './live';
import type { PlanResult } from './planner';
import type { LiveCommand } from './steer';
import type { SunLook } from './sun-hold';
import { SunHoldRun } from './sun-hold-run';

/**
 * 0.6.7 (M8): a plan run that comes in while "back to hold" is still being
 * written, on a clock and a battery that wait for the test.
 */
const MIN = 60_000;
const T0 = Date.parse('2027-04-10T10:00:00Z');

function world() {
  let now = T0;
  let tile = { m: 'homey', tp: 0 };
  let open: ((ok: boolean) => void) | null = null;
  let wait = false;
  const writes: LiveCommand[] = [];
  const said: string[] = [];
  const battery: LiveBattery = {
    id: 'b',
    mode: () => tile.m,
    targetPower: () => tile.tp,
    holds: () => null,
    async apply(cmd) {
      writes.push(cmd);
      const ok = wait ? await new Promise<boolean>(r => (open = r)) : true;
      if (!ok) return { ok, ms: 30_000 };
      tile =
        cmd.kind === 'self'
          ? { m: cmd.mode, tp: 0 }
          : { m: 'homey', tp: cmd.watts };
      return { ok, ms: 800 };
    },
  };
  const meta = new Map<string, string>();
  const sun = new SunHoldRun({
    store: () => ({
      getMeta: k => meta.get(k) ?? null,
      setMeta: (k, v) => void meta.set(k, v),
    }),
    error: () => undefined,
  });
  const live = new LiveSteer({
    sun,
    battery: () => battery,
    notify: async t => void said.push(t),
    toShadow: () => undefined,
    log: () => undefined,
    error: () => undefined,
  });
  const rows = Array.from({ length: 8 }, (_, i) => ({
    t: T0 + i * 15 * MIN,
    a: 'HOLD',
    x: 0,
    soc: 50,
    p: 0.3,
    rw: 0,
    dw: 0,
  }));
  const run = () =>
    live.run({
      nowMs: now,
      plan: {
        safe: false,
        reason: null,
        rows,
        inp: { soc: 50 },
      } as unknown as PlanResult,
      config: { ...EXEC_CONFIG, liveNotBefore: 0 },
      selfMode: 'self',
      soc: 50,
      dataAgeS: 5,
      p1W: 300,
      socketW: 37,
      pvW: 0,
      otherSwitch: false,
      noOtherEms: false,
      sun: { quarters: rows.map(r => r.t) },
    });
  let k = 0;
  const look = (over: Partial<SunLook> = {}): Promise<void> => {
    now += MIN;
    k++;
    return live.sunMinute({
      selfMode: 'self',
      timeZone: 'Europe/Amsterdam',
      look: {
        nowMs: now,
        date: '2027-04-10',
        enabled: true,
        hold: 'yes',
        p1W: -500 - k,
        p1AgeS: 1,
        socketW: 37,
        socketAgeS: 1,
        ownW: 37,
        soc: 50,
        dataAgeS: 5,
        maxSoc: 100,
        floorPct: 10,
        roomW: null,
        ...over,
      },
    });
  };
  return {
    run,
    look,
    sun,
    writes,
    said,
    slow: (on: boolean) => void (wait = on),
    answer: (ok: boolean) => open?.(ok),
    tile: () => tile,
  };
}

describe('a plan run while the app writes the hold after the sun', () => {
  it.each([true, false])('sees no other hand (answered: %s)', async ok => {
    const w = world();
    await w.run();
    for (let i = 0; i < 3; i++) await w.look();
    expect(w.tile().m).toBe('self');
    const before = w.said.length;
    w.slow(true);
    const writing = w.look({ soc: 49 }); // back to hold, no answer yet
    await Promise.resolve();
    w.slow(false);
    const { record } = await w.run();
    w.answer(ok);
    await writing;
    // Not "someone else": the decision is still the plan's own hold.
    expect(record).toMatchObject({ m: 'H', sp: 0 });
    expect(record?.why).not.toBe('X');
    expect(w.said.slice(before)).toEqual([]);
    expect(w.writes.slice(-2)).toEqual([
      { kind: 'power', watts: 0 },
      { kind: 'power', watts: 0 },
    ]);
    expect(w.tile()).toEqual({ m: 'homey', tp: 0 });
    // The late "no" of the first write asks for one more.
    for (let i = 0; i < 2; i++) await w.look({ p1W: 300 });
    expect(w.sun.phase()).toBe('idle');
  });
});
