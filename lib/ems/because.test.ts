import { describe, expect, it } from 'vitest';
import { blockBecause, type Because } from './because';
import { firstPart, houseLoad } from './house-load';
import { showPlan } from './plan-show';
import {
  PLAN_B_CONFIG,
  planB,
  type PlannerConfig,
  type PlannerInput,
  type PlanResult,
} from './planner';
import type { ReasonInput } from './reasons';
import type { BlockAction } from './schedule';

/**
 * 0.7.0: the one reason per block, held against the planner itself. Each
 * reason is tried the other way round: take away what it names, or forbid
 * what the plan does, and let the planner plan the same day again.
 */

const zone = 'Europe/Amsterdam';
const Q = 900_000;
function numbers(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Day {
  input: PlannerInput;
  config: PlannerConfig;
}
/** A day with a price per hour, a house and sometimes sun and a reserve. */
function day(seed: number): Day {
  const next = numbers(seed);
  const between = (a: number, b: number): number => a + (b - a) * next();
  const nowMs =
    Date.parse('2027-01-11T00:00:00Z') + Math.floor(next() * 96) * Q;
  const n = 60 + Math.floor(next() * 90);
  const low = between(0.05, 0.3);
  const span = between(0, 0.35);
  const shift = next() * 24;
  const prices = Array.from({ length: n }, (_, i) => {
    const h = (nowMs / 3_600_000 + i / 4) % 24;
    const two = Math.sin(((h - shift) / 12) * Math.PI) / 2 + 0.5;
    return low + span * two + between(-0.02, 0.02);
  });
  const sunny = next() < 0.4 ? between(200, 3000) : 0;
  const roof = next() < 0.5;
  const sun = prices.map((_, i) => {
    const h = (nowMs / 3_600_000 + i / 4 + 1) % 24;
    return Math.max(0, Math.sin(((h - 8) / 10) * Math.PI)) * sunny;
  });
  const flat = prices.map(() => 0);
  const load = between(150, 900);
  const profile = Array.from({ length: 96 }, (_, i) =>
    Math.round(load * (i > 66 && i < 90 ? 2 : 1))
  );
  return {
    input: {
      nowMs,
      prices,
      roofW: roof ? sun : flat,
      dcW: roof ? flat : sun,
      profile: { werkdag: profile, weekend: profile },
      socPct: Math.round(between(8, 100)),
      socAgeMs: 0,
      houseNowW: Math.round(load),
      devMinSocPct: null,
    },
    config: {
      ...PLAN_B_CONFIG,
      noodSoc: next() < 0.5 ? 0.1 : [0.2, 0.3, 0.5][Math.floor(next() * 3)]!,
    },
  };
}
function reasonsOf(d: Day): {
  plan: PlanResult;
  why: Array<Because | null>;
} {
  const { input, config } = d;
  const part = firstPart(input.nowMs);
  const plan = showPlan(planB(input, config), config.battery, part, zone);
  const i: ReasonInput = {
    rows: plan.rows,
    blocks: plan.blocks,
    houseW: houseLoad(
      input,
      config,
      plan.rows.map(r => r.t)
    ),
    firstPart: part,
    ...(input.constraints ? { constraints: input.constraints } : {}),
    res: plan.inp.rs ?? null,
    rte: 0.91 * 0.91,
    zone,
    soc0: plan.inp.soc ?? 0,
    floorPct: plan.inp.fd ?? 10,
    battery: config.battery,
  };
  return { plan, why: blockBecause(i) };
}
/** The same day with something fixed in quarters from..to. */
const held = (d: Day, from: number, to: number, a: BlockAction): PlanResult =>
  planB(
    {
      ...d.input,
      constraints: d.input.prices.map((_, r) =>
        r >= from && r < to ? a : null
      ),
    },
    d.config
  );
const net = (p: PlanResult): number => p.plan!.netEur;

describe('one reason per block', () => {
  it('60 random days: each one holds when it is turned round', () => {
    const count: Record<string, number> = {};
    const bad: string[] = [];
    let tried = 0;
    const add = (k: string): void => void (count[k] = (count[k] ?? 0) + 1);
    for (let seed = 1; seed <= 60; seed++) {
      const d = day(seed);
      const { plan, why } = reasonsOf(d);
      let at = 0;
      plan.blocks.forEach((b, k) => {
        const from = at;
        const to = (at += b.n);
        const w = why[k]!;
        add(b.a.replace(/\d+/, '') + ' ' + (w?.k ?? 'unknown'));
        const say = (x: string): void =>
          void bad.push(`day ${seed} block ${k} ${b.a} ${w?.k}: ${x}`);
        if (w === null || w.k === 'house') return;
        if (w.from !== undefined) {
          const rows = plan.rows.filter(r => r.t >= w.from! && r.t < w.to!);
          if (rows.some(r => r.a !== 'SELF')) say('not used in those hours');
          if (w.from < plan.rows[to - 1]!.t + Q) say('hours not after it');
          if (!(w.later! > (w.p ?? b.avgPrice))) say('not dearer');
        }
        // 0.7.6: what it gives now goes in again in the next charge, dearer.
        if (w.back !== undefined) {
          add('little, charged again');
          if (w.k !== 'little') say('only with little');
          if (!(w.back > w.p!)) say('charging again is not dearer');
          const next = plan.rows.slice(to).find(r => /^(SELF|G)/.test(r.a));
          if (!next || next.a === 'SELF') say('no charge comes next');
        }
        if (
          w.k === 'cheap' ||
          w.k === 'keep' ||
          w.k === 'same' ||
          w.k === 'little'
        ) {
          const other = held(d, from, to, {
            kind: 'strategy',
            strategy: 'self',
          });
          // Not a fair one: it gives the backup reserve away as well.
          const least = (p: PlanResult): number =>
            Math.min(...p.rows.map(r => r.soc));
          if (least(other) < Math.min(least(plan), plan.inp.rs ?? 0) - 0.5)
            return add('not tried: the reserve goes too');
          tried++;
          const more = net(other) - net(plan);
          // Changing costs 1 ct; near the reserve its own weights count too.
          if (more < (d.config.noodSoc > 0.1 ? -0.04 : -0.012))
            say(`self-consumption is ${more} cheaper`);
        }
        if (w.k === 'fill' || w.k === 'reserve') {
          const free = planB(d.input, {
            ...d.config,
            noodSoc: d.config.battery.minSoc,
          });
          const same = free.rows
            .slice(from, to)
            .filter(r => r.a[0] === b.a[0]).length;
          add(`${w.k} ${same === b.n ? 'also without' : 'only with'}`);
        }
      });
    }
    expect(bad).toEqual([]);
    // It did look (300 days: 461 blocks tried, 5 charges without a reason).
    expect(tried).toBeGreaterThan(60);
    expect(count['G unknown'] ?? 0).toBeLessThan(5);
    expect(count['little, charged again'] ?? 0).toBeGreaterThan(5);
    // The reserve is the reason: without it the plan does something else.
    expect(count['reserve only with']!).toBeGreaterThan(
      10 * (count['reserve also without'] ?? 0)
    );
  }, 60_000);

  // 00:00 local, eight quarters, cheap first and dear later.
  const nowMs = Date.parse('2027-01-11T23:00:00Z');
  const prices = Array.from({ length: 48 }, (_, i) => (i < 24 ? 0.2 : 0.45));
  const base = (over: Partial<PlannerInput> = {}, soc = 40): Day => ({
    input: {
      nowMs,
      prices,
      roofW: prices.map(() => 0),
      dcW: prices.map(() => 0),
      profile: { werkdag: Array(96).fill(500), weekend: Array(96).fill(500) },
      socPct: soc,
      socAgeMs: 0,
      houseNowW: 500,
      devMinSocPct: null,
      ...over,
    },
    config: { ...PLAN_B_CONFIG, noodSoc: 0.1 },
  });
  const first = (d: Day): Because | null => reasonsOf(d).why[0]!;
  const fixed = (a: BlockAction, n = 8): Array<BlockAction | null> =>
    prices.map((_, i) => (i < n ? a : null));

  // 0.7.6 (M198): the evening of 01-01-2027, at 66 %: a little dearer than the
  // night, and dear only the next evening. Given now, it has to go in again.
  it('holds as charging again costs more than it brings in now', () => {
    const evening = prices.map((_, i) =>
      i < 20 ? 0.23 : i < 32 ? 0.205 : 0.33
    );
    const use = Array(96).fill(1800);
    const profile = { werkdag: use, weekend: use };
    const w = first(base({ prices: evening, profile }, 66))!;
    expect(w.k).toBe('little');
    // The mean of the block: it goes on into the night.
    expect(w.p!).toBeGreaterThan(0.205);
    expect(w.p!).toBeLessThan(0.231);
    expect(w.back!).toBeGreaterThan(w.p! + 0.01);
    expect(w.back!).toBeLessThan(0.28);
  });

  it('cheap now and dear later: both prices and the dear hours', () => {
    const { plan, why } = reasonsOf(base());
    const k = plan.blocks.findIndex(b => /^G/.test(b.a) && !b.full);
    expect(why[k]).toEqual({
      k: 'cheap',
      p: 0.2,
      later: 0.45,
      from: nowMs + 24 * Q,
      to: expect.any(Number),
    });
  });

  it('what the user fixed is the reason, not the price that goes with it', () => {
    const at = (a: BlockAction, soc = 40): Because | null =>
      first(base({ constraints: fixed(a) }, soc));
    expect(at({ kind: 'charge', w: 2400 })).toEqual({ k: 'schedule' });
    expect(at({ kind: 'charge', w: 2400, own: true })).toEqual({
      k: 'tonight',
    });
    expect(at({ kind: 'charge', w: 600, own: true, empty: true })).toEqual({
      k: 'low',
    });
    expect(at({ kind: 'discharge', w: 800 }, 90)).toEqual({ k: 'schedule' });
    expect(at({ kind: 'strategy', strategy: 'hold' })).toEqual({
      k: 'schedule',
    });
    expect(at({ kind: 'strategy', strategy: 'self' })).toEqual({ k: 'house' });
  });

  it('full: with the hours it keeps the charge for, when they are dearer', () => {
    const { plan, why } = reasonsOf(base({}, 100));
    const k = plan.blocks.findIndex(b => b.full === true);
    if (k >= 0) expect(why[k]).toMatchObject({ k: 'full', later: 0.45 });
    else expect(why[0]).toMatchObject({ k: 'keep', later: 0.45 });
    const flat = first(
      base({ constraints: fixed({ kind: 'charge', w: 2400 }, 48) }, 100)
    );
    expect(flat).toEqual({ k: 'full' });
  });

  it('below the reserve on a day without a price to earn on', () => {
    const d = base({ prices: prices.map(() => 0.3) }, 15);
    d.config.noodSoc = 0.5;
    const { plan, why } = reasonsOf(d);
    const k = plan.blocks.findIndex(b => /^G/.test(b.a));
    expect(why[k]).toEqual({ k: 'fill', pct: 50 });
  });
});
