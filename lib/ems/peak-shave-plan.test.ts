import { describe, expect, it } from 'vitest';
import { PLAN_B_CONFIG, planB, type PlannerInput } from './planner';
import { shaveRoom } from './peak-shave';

/** Peak shaving: the plan reckons with the user's limit beforehand. */
const T0 = Date.parse('2026-12-10T23:00:00Z');
const N = 48;
const room = (limitW: number) => (w: number) => shaveRoom(limitW, w);

/** Four cheap hours, then a dear day; an almost empty battery. */
const input = (over: Partial<PlannerInput> = {}): PlannerInput => ({
  nowMs: T0,
  prices: Array.from({ length: N }, (_, i) =>
    i >= 8 && i < 24 ? 0.1 + i * 0.001 : 0.35
  ),
  roofW: Array<number>(N).fill(0),
  dcW: Array<number>(N).fill(0),
  profile: {
    werkdag: Array<number>(96).fill(330),
    weekend: Array<number>(96).fill(330),
  },
  socPct: 30,
  socAgeMs: 1000,
  houseNowW: 330,
  devMinSocPct: 10,
  ...over,
});
const kw = (p: ReturnType<typeof planB>): number[] =>
  p.rows.map((r, i) => {
    const from = i === 0 ? 30 : p.rows[i - 1]!.soc;
    return Math.max(0, ((r.soc - from) / 100) * 7.2) / 0.91 / 0.25;
  });
const charging = (p: ReturnType<typeof planB>): number =>
  kw(p).filter(x => x > 0.1).length;

describe('the plan under the limit', () => {
  it('charges in more quarters, never above the room', () => {
    const wide = planB(input(), PLAN_B_CONFIG);
    const low = planB(input({ shaveRoomW: room(1500) }), PLAN_B_CONFIG);
    expect(Math.max(...kw(wide))).toBeGreaterThan(2.3);
    // 1500 − 200 − 330 − 37 W, in steps of 50.
    expect(Math.max(...kw(low))).toBeLessThanOrEqual(0.91);
    expect(charging(low)).toBeGreaterThan(charging(wide) + 5);
    expect(low.rows[24]!.soc).toBeGreaterThan(70);
  });

  it('a limit that leaves room for all is the plan as it was', () => {
    const wide = planB(input(), PLAN_B_CONFIG);
    const high = planB(input({ shaveRoomW: room(4000) }), PLAN_B_CONFIG);
    expect(high).toEqual(wide);
  });

  it('says what it would charge with without the limit, and only then', () => {
    const low = planB(input({ shaveRoomW: room(2700) }), PLAN_B_CONFIG);
    const held = low.rows.filter(r => r.pk !== undefined);
    expect(held.length).toBeGreaterThan(0);
    for (const r of held) {
      expect(r.pk).toBeGreaterThan(2130);
      expect(r.pk).toBeLessThanOrEqual(2400);
      expect(r).not.toHaveProperty('w'); // that is the group's
      // 2700 − 200 − 330 − 37 W, in steps of 50.
      expect(r.pw).toBeLessThanOrEqual(2100);
      expect(r.pw).toBeLessThan(r.pk! - 50);
    }
    // The blocks tell it, as they do for the group.
    const lims = low.blocks.flatMap(b => (b.lim ? [b.lim] : []));
    expect(lims.reduce((n, l) => n + l.n, 0)).toBe(held.length);
    expect(Math.min(...lims.map(l => l.w))).toBe(
      Math.min(...held.map(r => r.pw!))
    );
    expect(low.blocks.every(b => b.cap === undefined)).toBe(true);
    expect(JSON.stringify(planB(input(), PLAN_B_CONFIG))).not.toMatch(
      /"(pk|pw|lim)"/
    );
  });

  it('a power the user fixed stays what it is', () => {
    const constraints = Array.from({ length: N }, (_, i) =>
      i >= 10 && i < 14 ? ({ kind: 'charge', w: 2000 } as const) : null
    );
    const p = planB(
      input({ shaveRoomW: room(1500), constraints }),
      PLAN_B_CONFIG
    );
    for (let i = 10; i < 14; i++) {
      expect(p.rows[i]!.a).toBe('G2000');
      expect(kw(p)[i]).toBeGreaterThan(1.9);
    }
  });

  it('0.6.9: a power the app chose itself (“Laad vannacht”) stays under it', () => {
    const constraints = Array.from({ length: N }, (_, i) =>
      i >= 10 && i < 14
        ? ({ kind: 'charge', w: 2000, own: true } as const)
        : null
    );
    const p = planB(
      input({ shaveRoomW: room(1500), constraints }),
      PLAN_B_CONFIG
    );
    for (let i = 10; i < 14; i++) {
      expect(p.rows[i]!.a).toBe('G2000');
      expect(kw(p)[i]).toBeGreaterThan(0.5);
      expect(kw(p)[i]).toBeLessThan(1.35);
      expect(p.rows[i]!.pk).toBeGreaterThan(1900);
    }
  });

  it('the lowest of the limit and the group counts, each marked its own', () => {
    const chargeCapW = Array.from({ length: N }, (_, i) =>
      i < 12 ? 700 : Infinity
    );
    const p = planB(
      input({ shaveRoomW: room(2000), chargeCapW }),
      PLAN_B_CONFIG
    );
    kw(p).forEach((x, i) =>
      expect(x).toBeLessThanOrEqual(i < 12 ? 0.71 : 1.41)
    );
    p.rows.forEach((r, i) => {
      if (r.w !== undefined) expect(i).toBeLessThan(12);
    });
  });

  it('a house that takes all of it: no charging there', () => {
    const extraLoadW = Array.from({ length: N }, (_, i) =>
      i >= 8 && i < 12 ? 2300 : 0
    );
    const p = planB(
      input({ shaveRoomW: room(2500), extraLoadW }),
      PLAN_B_CONFIG
    );
    for (let i = 8; i < 12; i++) expect(kw(p)[i]).toBe(0);
    expect(charging(p)).toBeGreaterThan(4);
  });
});
