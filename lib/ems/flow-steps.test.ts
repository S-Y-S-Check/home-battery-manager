import { describe, expect, it } from 'vitest';
import type { ApplianceView } from './appliances';
import {
  dearStart,
  FLOW_LIMIT,
  FlowLimit,
  kwhLeft,
  reallyBegan,
  stepDone,
  stepNow,
  stepOf,
  stepOrdered,
  stepText,
  stepWithin,
} from './flow-steps';
import type { PlanAction, PlanRow } from './planner';
import { IDLE, watchStep, type WatchState } from './run-watch';

const Q = 900_000;
const T = Date.parse('2026-12-20T01:00:00Z'); // 02:00 local
const ZONE = 'Europe/Amsterdam';
const plan = (...a: Array<PlanAction | 'full'>): { rows: PlanRow[] } => ({
  rows: a.map((x, i) => ({
    t: T + i * Q,
    a: x === 'full' ? 'G2400' : x,
    x: 0,
    soc: Math.min(100, 50 + 10 * i),
    p: 0.2 + i / 100,
    rw: 0,
    dw: 0,
    ...(x === 'full' ? { f: 1 as const } : {}),
  })),
});

describe('what the plan does, in the four words of the cards', () => {
  it('every action has its word; a full battery keeps its charge', () => {
    const of = (a: PlanAction, f?: 1) => stepOf({ a, ...(f ? { f } : {}) });
    expect(of('SELF')).toBe('help');
    expect(of('HOLD')).toBe('hold');
    expect(of('G800')).toBe('charge');
    expect(of('G2400', 1)).toBe('hold');
    expect(of('D600')).toBe('supply');
  });

  it('now, and until something else comes', () => {
    const p = plan('G1800', 'G2400', 'full', 'SELF', 'HOLD');
    expect(stepNow(p, T + 90_000)).toEqual({
      step: 'charge',
      watts: 1800,
      toMs: T + 2 * Q,
      minutes: 29, // 28.5
      socEnd: 60,
      price: 0.205,
    });
    expect(stepNow(p, T + 2 * Q)).toMatchObject({ step: 'hold', watts: 0 });
    // Up to the end of the plan: nothing is known after it.
    expect(stepNow(p, T + 4 * Q)).toMatchObject({ toMs: null, minutes: 15 });
  });

  it('no plan for this moment, or a hole in it', () => {
    expect(stepNow(plan(), T)).toBeNull();
    expect(stepNow(plan('SELF'), T - Q)).toBeNull();
    expect(stepNow(plan('SELF'), T + Q)).toBeNull();
    const p = plan('HOLD', 'HOLD', 'G2400');
    p.rows.splice(1, 1);
    expect(stepNow(p, T)).toMatchObject({ step: 'hold', toMs: null });
    expect(stepWithin(p, 'charge', 12, T)).toBe('short');
  });

  it('within so many hours, with the running quarter in it', () => {
    const p = plan(...Array<PlanAction>(8).fill('HOLD'), 'G2400', 'SELF');
    expect(stepWithin(p, 'charge', 0, T)).toBe(false);
    expect(stepWithin(p, 'hold', 0, T)).toBe(true);
    expect(stepWithin(p, 'charge', 1, T)).toBe(false);
    expect(stepWithin(p, 'charge', 2, T)).toBe(false); // begins at 2:00
    expect(stepWithin(p, 'charge', 2, T + 60_000)).toBe(true);
    expect(stepWithin(p, 'charge', 3, T)).toBe(true);
    expect(stepWithin(p, 'supply', 2, T)).toBe(false);
    // The plan ends after two and a half hours: nobody knows the rest.
    expect(stepWithin(p, 'supply', 3, T)).toBe('short');
    expect(stepWithin(p, 'hold', 12, T)).toBe(true);
    expect(stepWithin(p, 'charge', 3, T + 20 * Q)).toBeNull();
  });

  it('as a sentence, in both languages', () => {
    const s = stepNow(plan('G2400', 'SELF'), T)!;
    expect(stepText(s, 'Stroom is nu goedkoop.', ZONE, 'nl')).toBe(
      'De accu laadt nu uit het net (2.400 W) tot 02:15. Stroom is nu goedkoop.'
    );
    expect(stepText(s, null, ZONE, 'en')).toBe(
      'The battery now charges from the grid (2,400 W) until 02:15.'
    );
    expect(stepText(stepNow(plan('SELF'), T)!, null, ZONE, 'nl')).toBe(
      'De accu helpt nu het huis.'
    );
  });
});

describe('what the battery was told, not only what the plan wants', () => {
  it('the order in the same four words', () => {
    expect([null, 0, 2400, -600, 4].map(stepOrdered)).toEqual([
      'help',
      'hold',
      'charge',
      'supply',
      'hold',
    ]);
  });

  it('as the plan says it: until when comes from the plan', () => {
    const p = plan('G2400', 'G2400', 'SELF');
    expect(stepDone(p, 1800, T, false)).toMatchObject({
      step: 'charge',
      watts: 1800, // what it really gets, a fuse may hold it back
      toMs: T + 2 * Q,
      full: false,
    });
  });

  it('an order that got lost, or a plan that waits for the next quarter', () => {
    const p = plan('SELF', 'SELF', 'HOLD');
    expect(stepDone(p, 2400, T + 60_000, false)).toMatchObject({
      step: 'charge',
      watts: 2400,
      toMs: T + Q,
      minutes: 14,
    });
    expect(stepDone(plan('G2400', 'G2400'), null, T, false)).toMatchObject({
      step: 'help',
      watts: 0,
    });
  });

  it('a full battery stays full while its charge flickers', () => {
    const p = plan('full', 'SELF');
    p.rows[0]!.soc = 100;
    expect(stepDone(p, 2400, T, false)).toMatchObject({
      step: 'hold',
      full: true,
    });
    const at99 = plan('G2400', 'SELF');
    at99.rows[0]!.soc = 99;
    expect(stepDone(at99, 2400, T, true)!.step).toBe('hold');
    expect(stepDone(at99, 2400, T, false)!.step).toBe('charge');
    at99.rows[0]!.soc = 90;
    expect(stepDone(at99, 2400, T, true)!.step).toBe('charge');
  });
});

describe('what the battery can still give', () => {
  it('from the charge to the floor, with the loss taken off', () => {
    expect(kwhLeft(62, 10, 7.2, 0.91)).toBe(3.4);
    expect(kwhLeft(10, 10, 7.2, 0.91)).toBe(0);
    expect(kwhLeft(8, 10, 7.2, 0.91)).toBe(0); // never below nothing
  });
});

describe('a device that begins while later is cheaper', () => {
  const view = (a: Partial<NonNullable<ApplianceView['advice']>> | null) =>
    ({
      id: 'plug-1',
      name: 'Droger',
      advice:
        a === null
          ? null
          : {
              startQ: 17,
              cost: 0.31,
              nowCost: 0.52,
              saving: 0.21,
              worstCost: 0.6,
              goodNow: false,
              startMs: T + 17 * Q,
              endMs: T + 23 * Q,
              ...a,
            },
    }) as unknown as ApplianceView;

  it('says what waiting saves, from the advice of before', () => {
    expect(dearStart(view({}), T, ZONE, 'nl')).toMatchObject({
      cents: 21,
      saving: 0.21,
      costNow: 0.52,
      costBest: 0.31,
      bestTime: 'vanochtend 06:15',
      text: 'Droger: nu starten kost € 0,52, vanochtend 06:15 € 0,31. Wachten scheelt € 0,21 (start over 4 u 15 min).',
    });
    expect(dearStart(view({}), T, ZONE, 'en')!.text).toContain('€ 0.21');
  });

  it('is silent when now is fine, or nothing is known', () => {
    expect(dearStart(view(null), T, ZONE, 'nl')).toBeNull();
    expect(dearStart(view({ goodNow: true }), T, ZONE, 'nl')).toBeNull();
    expect(dearStart(view({ cost: 0.52 }), T, ZONE, 'nl')).toBeNull();
    expect(dearStart(view({ startMs: T }), T, ZONE, 'nl')).toBeNull();
  });

  const run = (watts: number[]): WatchState => {
    let s: WatchState = { ...IDLE };
    watts.forEach((w, i) => (s = watchStep(s, w, T + i * 60_000).state));
    return s;
  };
  const at = (min: number): number => T + min * 60_000;

  it('only after it really began', () => {
    const go = [0, 300, 2000, 2000, 2000];
    expect(reallyBegan(run(go.slice(0, 3)), at(2), T)).toBe(false);
    expect(reallyBegan(run(go), at(4), T)).toBe(true);
    // Setting a delayed start: a little light for a few minutes.
    expect(reallyBegan(run([0, 33, 33, 33, 33, 33]), at(5), T)).toBe(false);
    // It stopped again, or it is old news.
    expect(reallyBegan(run([...go, 0]), at(5), T)).toBe(false);
    expect(reallyBegan(run(go), at(25), T)).toBe(false);
    // It ran already when the app started.
    expect(reallyBegan(run(go), at(4), at(2))).toBe(false);
  });
});

describe('two flows that undo each other', () => {
  it('four times, then no more until ten minutes went by', () => {
    const l = new FlowLimit();
    const tries = (from: number, n: number): boolean[] =>
      Array.from({ length: n }, (_, i) => l.allows(from + i));
    expect(tries(T, 6)).toEqual([true, true, true, true, false, false]);
    expect(l.allows(T + FLOW_LIMIT.ms - 1)).toBe(false);
    expect(l.allows(T + FLOW_LIMIT.ms + 10)).toBe(true);
  });
});
