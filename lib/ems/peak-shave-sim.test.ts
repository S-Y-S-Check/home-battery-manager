import { describe, expect, it } from 'vitest';
import {
  MIN,
  Q,
  rng,
  runShave,
  type ShaveWorldOptions,
} from '../../test/shave-world';

/**
 * Peak shaving over hours in a made-up house with the app's own planner
 * (`test/shave-world.ts`): what the user gets, and what may never happen.
 */
const DAY = Date.parse('2026-12-10T23:00:00Z');
const H = 60 * MIN;
/** Cheap between 01:00 and 06:00, dear in the evening. */
const price = (q: number): number => {
  const h = ((q - DAY) / H) % 24;
  return h >= 1 && h < 6 ? 0.12 + 0.001 * h : h >= 17 && h < 21 ? 0.42 : 0.27;
};
const night: ShaveWorldOptions = {
  startMs: DAY,
  endMs: DAY + 9 * H,
  house: () => 330,
  price,
  soc: 25,
  reserve: 20,
  plugLagS: 30,
};
/** Between two moments of that night (hours) another load on top (W). */
const with_ =
  (...list: Array<[number, number, number]>) =>
  (ms: number): number =>
    330 +
    list
      .filter(([a, b]) => ms >= DAY + a * H && ms < DAY + b * H)
      .reduce((s, [, , w]) => s + w, 0);
const powers = (r: Awaited<ReturnType<typeof runShave>>) =>
  r.writes.map(w => (w.cmd.kind === 'power' ? w.cmd.watts : 'SELF'));

describe('a night of charging', () => {
  it('a high enough limit changes nothing', async () => {
    const on = await runShave({ ...night, limitW: 6000 });
    const off = await runShave({ ...night, absent: true });
    expect(on.writes).toEqual(off.writes);
    expect(on.records).toEqual(off.records);
    expect(on.view.rows).toEqual([]);
    expect(powers(on)).toContain(2400);
  });

  it('a kettle: 450 W within a minute or two, and as full in the morning', async () => {
    const house = with_([2.4, 2.45, 1980]);
    const on = await runShave({ ...night, house, limitW: 3000 });
    const off = await runShave({ ...night, house, absent: true });
    expect(powers(on)).toContain(450);
    expect(on.view.rows).toHaveLength(1);
    expect(on.view.rows[0]).toMatchObject({ k: 'less', why: 'room' });
    expect(on.view.rows[0]!.top).toBeGreaterThan(2200);
    expect(on.overWh).toBeLessThan(off.importKwh * 1000);
    expect(on.topQuarterW).toBeLessThan(off.topQuarterW - 200);
    expect(on.soc).toBeGreaterThan(off.soc - 3);
    expect(on.over).toEqual([]); // 2310 W is under the limit
  });

  it('a low limit: less power, more quarters, the same charge', async () => {
    const on = await runShave({ ...night, limitW: 1800 });
    const off = await runShave({ ...night, absent: true });
    const most = Math.max(...powers(on).map(Number).filter(Number.isFinite));
    expect(most).toBeLessThanOrEqual(1250);
    expect(on.topQuarterW).toBeLessThan(1650);
    expect(off.topQuarterW).toBeGreaterThan(2600);
    const minutes = (r: typeof on): number =>
      r.trace.filter(t => t.w > 100).length;
    expect(minutes(on)).toBeGreaterThan(1.5 * minutes(off));
    expect(on.soc).toBeGreaterThan(off.soc - 8);
    // The plan knew it: no ceiling had to come in between.
    expect(on.view.rows).toEqual([]);
  });

  it('dishwasher and oven: charging stops, and comes back', async () => {
    const house = with_([2, 2.6, 2050], [2.2, 2.5, 2200]);
    const r = await runShave({ ...night, house, limitW: 3000 });
    expect(powers(r)).toContain(0);
    const busy = r.trace.filter(
      t => t.at > DAY + 2.3 * H && t.at < DAY + 2.5 * H
    );
    expect(busy.every(t => t.w === 0)).toBe(true);
    expect(r.trace.at(-1)!.cap).toBeNull();
    expect(r.over).toHaveLength(1);
    expect(r.mode).toBe('live');
  });

  // The plan runs while the load is on (0 W asked) and while it is off.
  it.each([
    [1500, 9, 4, 2100],
    [1500, 11, 4, 2100],
    [2500, 9, 4, 3800],
  ])(
    'limit %d W, every %d minutes for %d minutes %d W: more only after 10 minutes',
    async (limitW, every, long, watts) => {
      const house = (ms: number): number =>
        330 + ((ms - DAY) % (every * MIN) < long * MIN ? watts : 0);
      const span = { startMs: DAY + H / 2, endMs: DAY + 5 * H };
      const r = await runShave({ ...night, ...span, house, limitW });
      // The plan's own last step to full is no matter of the limit.
      const quick = r.writes.filter((w, i) => {
        const [was, two] = [r.writes[i - 1]?.cmd, r.writes[i - 2]?.cmd];
        return (
          w.cmd.kind === 'power' &&
          was?.kind === 'power' &&
          two?.kind === 'power' &&
          was.watts < two.watts &&
          w.cmd.watts > was.watts &&
          w.at - r.writes[i - 1]!.at < 9.5 * MIN
        );
      });
      expect(quick).toEqual([]);
      expect(powers(r).some(w => Number(w) > 300)).toBe(true);
      expect(r.mode).toBe('live');
    }
  );

  it('a power the user fixed goes on beside the oven', async () => {
    const house = with_([2, 2.6, 2050]);
    const fixed = (q: number) =>
      q >= DAY + 1.5 * H && q < DAY + 3 * H
        ? ({ kind: 'charge', w: 2000 } as const)
        : null;
    const r = await runShave({ ...night, house, limitW: 2500, fixed });
    const mine = r.trace.filter(
      t => t.at > DAY + 1.6 * H && t.at < DAY + 2.9 * H
    );
    expect(mine.every(t => Math.abs(t.asked - 2000) < 60)).toBe(true);
    expect(r.view.rows.filter(x => x.on < DAY + 3 * H)).toEqual([]);
  });

  it('helping while holding stays on paper', async () => {
    const house = with_([7, 7.5, 2050], [7.1, 7.4, 2200]);
    const base = { ...night, house, limitW: 3000, soc: 90 };
    const fixed = () => ({ kind: 'strategy', strategy: 'ems' }) as const;
    const on = await runShave({ ...base, help: true, fixed });
    const off = await runShave({ ...base, help: false, fixed });
    expect(on.writes).toEqual(off.writes);
    expect(on.records).toEqual(off.records);
    expect(off.view.rows).toEqual([]);
  });
});

describe('the limit changes while the battery charges less', () => {
  const house = with_([2, 3, 2050]);
  it('lower: at once', async () => {
    const at = DAY + 2.5 * H;
    const limitW = (ms: number): number => (ms < at ? 3500 : 2500);
    const r = await runShave({ ...night, house, limitW });
    const w = (ms: number): number => r.trace.find(t => t.at >= ms)!.w;
    expect(w(at - 5 * MIN)).toBeGreaterThan(800);
    expect(w(at + 3 * MIN)).toBe(0);
  });
  it('switched off: the plan goes on at its next run', async () => {
    const at = DAY + 2.5 * H;
    const limitW = (ms: number) => (ms < at ? 3000 : null);
    const r = await runShave({ ...night, house, limitW });
    expect(r.view.rows[0]).toMatchObject({ why: 'off' });
    expect(r.trace.find(t => t.at >= at + 8 * MIN)!.w).toBe(2400);
  });
});

/** A day with machines, by the seed: a slow battery, lost answers, a group. */
function random(seed: number): ShaveWorldOptions {
  const r = rng(seed * 7919 + 5);
  const pick = (a: number, b: number): number =>
    rng(Math.imul(a + 1, 73_856_093) ^ Math.imul(b + seed, 19_349_663))();
  const pulse =
    (every: number, long: number, share: number, w: number, id: number) =>
    (t: number): number => {
      const k = Math.floor(t / (every * MIN));
      const x = t / MIN - k * every - pick(k, id) * (every - long);
      return pick(k, id + 1) < share && x >= 0 && x < long ? w : 0;
    };
  const kettle = pulse(30, 4, 0.6, 1980, 1);
  const oven = pulse(180, 25, 0.5, 2200, 3);
  const washer = pulse(200, 30, 0.5, 2050, 5);
  const group = r() < 0.4;
  const far = r() < 0.4;
  const faults = r() < 0.4;
  const lag = rng(seed + 1);
  const fate = rng(seed + 2);
  const start = DAY + Math.floor(r() * 20) * H;
  return {
    limitW: [2000, 2500, 3000, 3500][Math.floor(r() * 4)]!,
    help: r() < 0.5,
    startMs: start,
    endMs: start + 5 * H,
    seed,
    house: t => 300 + kettle(t) + oven(t) + (group ? 0 : washer(t)),
    ...(group ? { machine: washer } : {}),
    price: q => 0.25 + 0.1 * Math.sin((q / H) * 0.6) + 0.03 * pick(q / Q, 7),
    soc: 15 + Math.floor(r() * 60),
    reserve: 15,
    plugLagS: [5, 20, 60][Math.floor(r() * 3)]!,
    lagS: () => (far ? 20 + 190 * lag() : 20 + 35 * lag()),
    fate: () => (faults && fate() < 0.08 ? 'late' : 'ok'),
    ...(r() < 0.2
      ? { restart: [start + 2 * H, start + 2 * H + 20 * r() * MIN] as const }
      : {}),
  } as ShaveWorldOptions;
}
const DAYS = Number(process.env.SHAVE_DAYS ?? 5);

describe('random days', () => {
  it('never more than without it, never an end of Live', async () => {
    for (let seed = 1; seed <= DAYS; seed++) {
      const o = random(seed);
      const r = await runShave(o);
      expect(r.higher, `seed ${seed}`).toEqual([]);
      expect(r.mode, `seed ${seed}: ${r.said.at(-1)}`).toBe('live');
      expect(r.said.join(), `seed ${seed}`).not.toMatch(/iemand anders/);
      expect(r.errors).toEqual([]);
      // A ceiling only ever charges, or waits: no command to give power.
      for (const w of r.writes) {
        if (w.cmd.kind === 'power') expect(w.cmd.watts).toBeGreaterThan(-1);
      }
      expect(r.view.rows.filter(x => x.k === 'help' && x.p !== 1)).toEqual([]);
    }
  }, 300_000);

  it('off: the same commands, records, messages and kept state as without it', async () => {
    for (let seed = 1; seed <= DAYS; seed++) {
      // Anew for each: its faults come from a row of numbers.
      const o = () => ({ ...random(seed), limitW: () => null });
      const off = await runShave({ ...o(), help: true });
      const none = await runShave({ ...o(), absent: true });
      for (const k of ['writes', 'records', 'said', 'due', 'meta'] as const) {
        expect(off[k], `seed ${seed} ${k}`).toEqual(none[k]);
      }
      expect(off.meta.has('peakShave')).toBe(false);
    }
  }, 300_000);
});
