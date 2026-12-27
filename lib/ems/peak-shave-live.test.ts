import { describe, expect, it } from 'vitest';
import { EXEC_CONFIG } from './exec';
import { LiveSteer, type LiveBattery } from './live';
import { PeakShaveRun } from './peak-shave-run';
import type { PlanResult } from './planner';
import type { LiveCommand } from './steer';

/** Peak shaving in Live: how a ceiling reaches the battery, and what not. */
const MIN = 60_000;
const T0 = Date.parse('2026-12-10T10:01:30Z');
const Q0 = T0 - (T0 % (15 * MIN));

function world(action = 'G2400', plan: { w?: number; pk?: number } = {}) {
  let now = T0;
  let tile = { m: 'homey', tp: 0 };
  let ok = true;
  let wait: Promise<void> | null = null;
  let house = 330;
  let socket: number | null = null;
  const writes: LiveCommand[] = [];
  const said: string[] = [];
  const reasons: string[] = [];
  const battery: LiveBattery = {
    id: 'b',
    mode: () => tile.m,
    targetPower: () => tile.tp,
    async apply(cmd) {
      writes.push(cmd);
      if (wait !== null) await wait;
      if (!ok) return { ok, ms: 30_000 };
      tile =
        cmd.kind === 'self'
          ? { m: cmd.mode, tp: 0 }
          : { m: 'homey', tp: cmd.watts };
      return { ok, ms: 800 };
    },
  };
  const meta = new Map<string, string>();
  const shave = new PeakShaveRun({
    store: () => ({
      getMeta: k => meta.get(k) ?? null,
      setMeta: (k, v) => void meta.set(k, v),
    }),
    error: () => undefined,
  });
  const live = new LiveSteer({
    shave,
    battery: () => battery,
    notify: async t => void said.push(t),
    toShadow: () => void reasons.push('shadow'),
    log: () => undefined,
    error: () => undefined,
  });
  const x = /^G/.test(action) ? Number(action.slice(1)) : 0;
  const rows = Array.from({ length: 24 }, (_, i) => ({
    t: Q0 + i * 15 * MIN,
    a: action,
    x,
    soc: 50 + ((i + 1) * x * 0.25 * 0.91) / 72,
    p: 0.2,
    rw: 0,
    dw: 0,
    ...(x > 0 ? { w: x } : {}),
    ...plan,
  }));
  let tick = 0;
  const meters = () => {
    // A meter that keeps one value hangs.
    tick++;
    const socketW = socket ?? 37 + (tile.m === 'homey' ? tile.tp : 0);
    return { p1W: house - 37 + socketW - (tick % 3), socketW };
  };
  const run = (
    shaveOn: { limitW: number; fixed: readonly number[] } | null = {
      limitW: 3000,
      fixed: [],
    }
  ) =>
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
      ...meters(),
      pvW: 0,
      otherSwitch: false,
      noOtherEms: true,
      ...(shaveOn === null ? {} : { shave: shaveOn }),
    });
  const look = async (limitW = 3000) => {
    now += MIN;
    const seen = live.shaveSeen();
    const { capW, again } = shave.look({
      ...meters(),
      ...seen,
      nowMs: now,
      date: '2026-12-10',
      on: true,
      limitW,
      p1AgeS: 1,
      socketAgeS: 1,
      ownW: 37,
      paper: false,
      help: true,
      soc: 50,
      dataAgeS: 5,
      floorPct: 10,
      giveW: 1100,
      capKwh: 7.2,
      etaD: 0.91,
      groupOk: true,
      sunSwitches: 0,
    });
    return live.setShaveCap(capW, now, again);
  };
  return {
    live,
    rows,
    shave,
    writes,
    said,
    reasons,
    meta,
    run,
    look,
    house: (w: number) => void (house = w),
    socket: (w: number | null) => void (socket = w),
    answers: (yes: boolean) => void (ok = yes),
    slow: (until: Promise<void> | null) => void (wait = until),
    hand: (m: string) => void (tile = { m, tp: 0 }),
    now: () => now,
    skip: (ms: number) => void (now += ms),
    watts: () => writes.map(c => (c.kind === 'power' ? c.watts : 'SELF')),
  };
}

describe('a ceiling in Live', () => {
  it('lowers at once, and up again only by a plan run', async () => {
    const w = world();
    await w.run();
    for (let i = 0; i < 3; i++) await w.look();
    expect(w.watts()).toEqual([2400]);
    w.house(2310);
    expect(await w.look()).toBe(true);
    expect(w.watts()).toEqual([2400, 450]);
    const { record } = await w.run();
    expect(record).toMatchObject({ a: 'G2400', m: 'H', sp: 450, why: 'P' });
    expect(record).not.toHaveProperty('w');
    expect(w.watts()).toEqual([2400, 450]);
    w.house(330);
    for (let i = 0; i < 12; i++) await w.look();
    expect(w.watts()).toEqual([2400, 450]);
    expect((await w.run()).record).toMatchObject({ sp: 2400 });
    expect(w.watts()).toEqual([2400, 450, 2400]);
    expect(w.reasons).toEqual([]);
  });

  it('a charge that begins beside an oven begins under the limit', async () => {
    const w = world();
    w.house(2300);
    const { record } = await w.run();
    expect(record).toMatchObject({ sp: 500, why: 'P', w: 'piekgrens 500 W' });
    expect(w.watts()).toEqual([500]);
    expect(w.said.join()).toContain('Pieken afvlakken');
  });

  it('no room at all: the battery waits, and says why', async () => {
    const w = world();
    w.house(2900);
    expect((await w.run()).record).toMatchObject({
      a: 'G2400',
      sp: 0,
      why: 'P',
    });
    // Holding for that is no hold of the plan: no help, no sun.
    expect(w.live.shaveSeen()).toMatchObject({ wantW: 2400, hold: false });
  });

  it('a plan that asks 0 W for the limit keeps the ceiling and its 10 minutes', async () => {
    const w = world();
    await w.run();
    w.house(2900);
    await w.look();
    expect(w.watts()).toEqual([2400, 0]);
    // The run 5 minutes later: the plan itself finds no room now.
    w.skip(4 * MIN);
    Object.assign(w.rows[0]!, { w: 0, pk: 2400 });
    await w.run();
    expect(w.live.shaveSeen()).toMatchObject({ wantW: 2400, freeW: 2400 });
    // The next one has room again: not yet.
    w.house(330);
    await w.look();
    Object.assign(w.rows[0]!, { w: 2400, pk: 2400 });
    expect((await w.run()).record).toMatchObject({ sp: 0, why: 'P' });
    for (let i = 0; i < 12; i++) await w.look();
    expect((await w.run()).record).toMatchObject({ sp: 2400 });
    expect(w.watts()).toEqual([2400, 0, 2400]);
  });

  it('a plan that asks 0 W for another reason ends the ceiling', async () => {
    const w = world();
    await w.run();
    w.house(2900);
    await w.look();
    expect(w.shave.busy()).toBe(true);
    w.rows[0]!.w = 0;
    await w.run();
    expect(w.live.shaveSeen()).toMatchObject({ wantW: 0, freeW: 0 });
    expect(w.shave.busy()).toBe(false);
  });

  it('a plan that asks 50 W more every other quarter: no command for it', async () => {
    const w = world('G2400', { pk: 2400 });
    const asked = [1400, 1450, 1400, 1450, 1500, 1350];
    asked.forEach((watts, i) => void (w.rows[i]!.w = watts));
    for (const _ of asked) {
      await w.run({ limitW: 2000, fixed: [] });
      w.skip(15 * MIN);
    }
    // Never above what the plan asks: down is followed, up from 100 W.
    expect(w.watts()).toEqual([1400, 1500, 1350]);
  });

  it('a power the user fixed is left alone', async () => {
    const w = world('G1500');
    w.house(2310);
    await w.run({ limitW: 3000, fixed: [Q0] });
    for (let i = 0; i < 4; i++) await w.look();
    expect(w.watts()).toEqual([1500]);
    expect(w.live.shaveSeen().wantW).toBe(0);
  });

  it('switched off: the ceiling is gone at the next run', async () => {
    const w = world();
    w.house(2300);
    await w.run();
    expect((await w.run(null)).record).toMatchObject({ sp: 2400 });
    expect(w.watts()).toEqual([500, 2400]);
  });

  it('a lost command is given again every minute, and by the run', async () => {
    const w = world();
    await w.run();
    for (let i = 0; i < 3; i++) await w.look();
    w.house(2310);
    w.answers(false);
    expect(await w.look()).toBe(false);
    expect(await w.look()).toBe(false);
    w.answers(true);
    expect(await w.look()).toBe(true);
    expect(w.watts()).toEqual([2400, 450, 450, 450]);
    expect((await w.run()).record).toMatchObject({ sp: 450, why: 'P' });
    expect(w.watts()).toHaveLength(4);
  });

  it('one command at a time', async () => {
    const w = world();
    await w.run();
    for (let i = 0; i < 3; i++) await w.look();
    let answer = (): void => undefined;
    w.slow(new Promise(resolve => (answer = resolve)));
    w.house(2310);
    const first = w.look();
    expect(await w.look()).toBeNull();
    expect(w.watts()).toEqual([2400, 450]);
    answer();
    expect(await first).toBe(true);
  });

  it('after it the plan is as without it: 70 W more is no new power', async () => {
    const w = world();
    w.rows[0]!.w = 2330;
    await w.run();
    w.rows[0]!.w = 2400;
    w.house(2310);
    for (let i = 0; i < 2; i++) await w.look();
    w.house(330);
    for (let i = 0; i < 10; i++) await w.look();
    expect((await w.run()).record).toMatchObject({ sp: 2330 });
    expect(w.watts()).toEqual([2330, 450, 2330]);
  });

  it('Live ends: so does the ceiling, and says why', async () => {
    const w = world();
    w.house(2310);
    await w.run();
    expect(w.shave.busy()).toBe(true);
    await w.live.handBack(w.now(), 'self');
    expect(w.shave.busy()).toBe(false);
    const { rows } = JSON.parse(w.meta.get('peakShave')!) as {
      rows: Array<{ why: string }>;
    };
    expect(rows[0]!.why).toBe('live');
    expect(w.live.shaveSeen()).toMatchObject({ wantW: 0, hold: false });
  });

  it('never while the battery is not on the power of the app', async () => {
    const w = world();
    await w.run();
    for (let i = 0; i < 3; i++) await w.look();
    w.hand('self');
    w.house(2310);
    for (let i = 0; i < 3; i++) expect(await w.look()).toBeNull();
    expect(w.watts()).toEqual([2400]);
    // And that was someone else, as before.
    expect((await w.run()).record).toMatchObject({ why: 'X' });
  });

  it('nothing when the plan holds, however high the house', async () => {
    const w = world('HOLD');
    w.house(5000);
    await w.run();
    for (let i = 0; i < 8; i++) await w.look();
    expect(w.writes.length).toBe(0);
    expect(w.live.shaveSeen().hold).toBe(true);
    // Counted on paper all the same.
    const { st } = JSON.parse(w.meta.get('peakShave')!) as {
      st: { helpMs: number | null };
    };
    expect(st.helpMs).not.toBeNull();
  });
});

describe('beside the ceiling of the group', () => {
  it('the lowest of the two counts, whichever comes last', async () => {
    const w = world();
    await w.run();
    for (let i = 0; i < 3; i++) await w.look();
    await w.live.setGroupCap(1000);
    w.house(1500);
    await w.look(); // 1300 W by the limit: the group's is lower
    expect(w.watts()).toEqual([2400, 1000]);
    expect((await w.run()).record).toMatchObject({ sp: 1000, why: 'K' });
    w.house(2310);
    for (let i = 0; i < 4; i++) await w.look();
    expect(w.watts()).toEqual([2400, 1000, 450]);
    await w.live.setGroupCap(400);
    expect(w.watts()).toEqual([2400, 1000, 450]); // 50 W is no command
    await w.live.setGroupCap(0);
    expect(w.watts()).toEqual([2400, 1000, 450, 0]);
    await w.live.setShaveCap(450, T0, true);
    expect(w.watts().at(-1)).toBe(0);
  });

  it('nor a lost command of the limit by a higher one of the group', async () => {
    const w = world();
    await w.run();
    for (let i = 0; i < 3; i++) await w.look();
    w.answers(false);
    w.house(2310);
    for (let i = 0; i < 2; i++) await w.look();
    w.answers(true);
    await w.live.setGroupCap(1750);
    expect(w.watts().at(-1)).toBe(450);
  });

  it('a lost command of the group is never undone by a higher one', async () => {
    const w = world();
    await w.run();
    for (let i = 0; i < 3; i++) await w.look();
    w.answers(false);
    await w.live.setGroupCap(300);
    w.answers(true);
    w.house(1500);
    await w.look();
    expect(w.watts()).toEqual([2400, 300, 300]);
  });
});

describe('Live goes on', () => {
  /** Lowered seconds before three runs in a row, by a slow battery. */
  const slow = async () => {
    const w = world();
    await w.run();
    for (let i = 0; i < 4; i++) await w.look();
    for (const [now, was] of [
      [1500, 2437],
      [1000, 1537],
      [500, 1037],
      [0, 537],
    ]) {
      w.skip(4 * MIN);
      await w.live.setShaveCap(now!, w.now());
      w.socket(was!);
      w.skip(30_000);
      await w.run();
    }
    return w;
  };
  it('a battery that still follows is no deviation for the guard', async () => {
    const w = await slow();
    expect(w.reasons).toEqual([]);
    expect(w.live.isActive()).toBe(true);
  });
  it('one that never follows is, as before', async () => {
    const w = world();
    await w.run();
    for (let i = 0; i < 4; i++) await w.look();
    w.house(2310);
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) {
        w.socket(2437 + (j % 3));
        await w.look();
      }
      await w.run();
    }
    expect(w.reasons).toEqual(['shadow']);
  });
  it('a plug that hangs at the power from before the ceiling', async () => {
    const w = world();
    await w.run();
    w.socket(2437);
    for (let i = 0; i < 4; i++) await w.look();
    w.house(2310);
    for (let i = 0; i < 5; i++) {
      for (let j = 0; j < 5; j++) await w.look();
      await w.run();
    }
    expect(w.watts()).toContain(450);
    expect(w.reasons).toEqual([]);
  });
});
