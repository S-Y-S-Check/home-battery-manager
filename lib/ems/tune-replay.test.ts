import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import {
  CONFIG,
  dayPrice,
  makeDay,
  MODEL,
  PROFILE,
  springSun,
} from '../../test/replay-days';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { simulate } from './evaluate';
import { readPlanSettings } from './plan-settings';
import * as planner from './planner';
import {
  advance,
  startWay,
  type ReplayInput,
  type WaySpec,
} from './solar-replay';
import {
  candidates,
  pointOf,
  specOf,
  TUNE_KEEP_ROWS,
  TUNE_KEY,
  TUNE_PLANS_PER_STEP,
  tuneBase,
  TuneReplay,
  tuneRows,
  wayId,
  type TuneDay,
  type TunePoint,
  type TuneStep,
} from './tune';

/**
 * 0.5.6: the recalculation of the plan settings, the engine and the
 * scheduler: yesterday planned again with one number changed per way.
 */

// Every plan is counted, with what it was asked.
vi.mock('./planner', async importOriginal => {
  const actual = await importOriginal<typeof import('./planner')>();
  return { ...actual, planB: vi.fn(actual.planB) };
});
const planB = vi.mocked(planner.planB);

// The pause between two plans, without the waiting.
let pauses = 0;
beforeAll(() => {
  vi.stubGlobal('setTimeout', (fn: () => void) => {
    pauses++;
    return setImmediate(fn);
  });
});
afterAll(() => void vi.unstubAllGlobals());
beforeEach(() => {
  planB.mockClear();
  pauses = 0;
});

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const CUR: TunePoint = pointOf(readPlanSettings({}).values);
const CUR_ID = wayId(CUR);
const BASE = tuneBase(MODEL, CONFIG, null);
const D0 = Date.parse('2026-11-30T23:00:00Z') / 1000; // Tue 01-12 00:00 local
const dateOf = (k: number): string =>
  new Date((D0 + k * 86400 + 7200) * 1000).toISOString().slice(0, 10);

/** Day k of December: some sun, a dear evening, another start charge each day. */
const inputOf = (k: number, quarters = 96): ReplayInput =>
  makeDay({
    date: dateOf(k),
    startS: D0 + k * 86400,
    quarters,
    soc: 30 + ((k * 17) % 50),
    sun: i => springSun(i) * (0.2 + 0.15 * (k % 4)),
    forecast: i => springSun(i) * 0.4,
    price: i => dayPrice(i) + 0.02 * (k % 3),
    house: i => (i >= 68 && i < 88 ? 700 + 50 * (k % 3) : 350),
  });

/**
 * Half days (48 quarters, 12 plans per way) where the test is about which
 * day and which way comes next, not about the day itself: a quarter of the
 * plans.
 */
const HALF = 48;
const halfOf = (k: number): ReplayInput => inputOf(k, HALF);
const half = (k: number, over: Partial<TuneStep> = {}): TuneStep =>
  night(k, {
    load: async date => halfOf(Number(date.slice(8)) - 1),
    ...over,
  });

/** The step of the night after day `k` (today = day k + 1). */
function night(k: number, over: Partial<TuneStep> = {}): TuneStep {
  return {
    model: MODEL,
    config: CONFIG,
    profile: PROFILE,
    devMinSocPct: 10,
    nowS: D0 + (k + 1) * 86400 + 7200,
    today: dateOf(k + 1),
    base: BASE,
    cur: CUR,
    etaPct: null,
    measured: false,
    dates: () => [k - 2, k - 1, k].map(dateOf),
    before: date => dateOf(Number(date.slice(8)) - 2),
    load: async date => inputOf(Number(date.slice(8)) - 1),
    ...over,
  };
}

const rowsOf = (s: SqliteStorage, base = BASE): TuneDay[] =>
  tuneRows(s.readContextFor(['ems:eval'], 0, 2e10, TUNE_KEY), base);

/** Steps until the day is done; how many calls that took. */
async function finish(
  r: TuneReplay,
  s: SqliteStorage,
  st: TuneStep,
  max = 200
): Promise<number> {
  for (let k = 1; k <= max; k++) {
    const before = planB.mock.calls.length;
    const done = await r.step(s, st);
    expect(planB.mock.calls.length - before).toBeLessThanOrEqual(
      TUNE_PLANS_PER_STEP
    );
    if (done) return k;
  }
  return -1;
}

describe('the engine: a way with other plan numbers', () => {
  const input = inputOf(3);
  const setup = {
    model: MODEL,
    config: CONFIG,
    profile: PROFILE,
    devMinSocPct: 10,
  };
  const run = async (spec: WaySpec) =>
    (await advance(input, startWay(input, spec, setup), setup, Infinity))!;

  it('plans with the numbers of the way, the settings for the rest', async () => {
    await run(specOf({ ...CUR, fc: 0.04, sw: 0.02, end: 80, eta: 86 }, CUR));
    expect(planB).toHaveBeenCalledTimes(24);
    for (const [, config] of planB.mock.calls) {
      expect(config).toMatchObject({
        fc: 0.04,
        sw: 0.02,
        endFactor: 0.8,
        step: 0.05,
        solarFactor: 1,
        noodSoc: CONFIG.noodSoc,
      });
      expect(config!.battery).toEqual({
        ...CONFIG.battery,
        etaC: 0.86,
        etaD: 0.86,
      });
    }
    planB.mockClear();
    await run(specOf(CUR, CUR));
    for (const [, config] of planB.mock.calls) {
      expect(config!.battery).toEqual(CONFIG.battery);
      expect(config).toMatchObject({ fc: 0.02, sw: 0.01, endFactor: 0.9 });
    }
  });

  it('starts each plan from what the way did in the quarter before', async () => {
    await run(specOf(CUR, CUR));
    const starts = planB.mock.calls.map(([inp]) => inp.startAction);
    // The first plan of the day knows nothing yet: SELF, as the script.
    expect(starts[0]).toBeUndefined();
    expect(starts.slice(1).every(a => typeof a === 'string')).toBe(true);
    // Each start is what the plan before it said for its last quarter kept.
    const results = planB.mock.results.map(
      r => (r.value as planner.PlanResult).rows
    );
    for (let k = 1; k < starts.length; k++) {
      expect(starts[k]).toBe(results[k - 1]![3]!.a);
    }
    // The ways of the solar advice never pass it.
    planB.mockClear();
    await run({ id: '100', sun: 1 });
    expect(
      planB.mock.calls.every(([inp]) => inp.startAction === undefined)
    ).toBe(true);
  });

  it('judges every way with the one model, whatever the plan counted with', async () => {
    // Only self-consumption all day: a minimum day profit no plan reaches.
    const self = await run({
      ...specOf({ ...CUR, minDay: 0.2 }, CUR),
      plan: { minDayEur: 1e6, startAction: true },
    });
    const truth = simulate(
      input.qs,
      input.socStartPct / 100,
      MODEL,
      () => ({ kind: 'SELF' }),
      Math.max(MODEL.minSoc, MODEL.reserveSoc ?? 0)
    );
    expect(self.cost).toBeCloseTo(truth.cost, 9);
    expect(self.endKwh).toBeCloseTo(truth.eEnd, 9);
    expect(self.switches).toBe(0);
    expect(self.chargedKwh).toBe(0);
    // With another efficiency in the plan the same model does the sums: a
    // plan that does the same costs the same.
    const eta = await run({
      id: 'x',
      sun: 0.4,
      plan: { eta: 0.5, minDayEur: 1e6 },
    });
    expect(eta.cost).toBeCloseTo(truth.cost, 9);
  });

  it('a minimum day profit of 0 follows the plan; switches and charge are counted', async () => {
    const plan = await run(specOf(CUR, CUR));
    const none = await run({
      ...specOf(CUR, CUR),
      plan: { ...specOf(CUR, CUR).plan, minDayEur: 0 },
    });
    expect(none).toEqual(plan);
    expect(plan.switches).toBeGreaterThan(0);
    expect(plan.chargedKwh).toBeGreaterThan(0);
    expect(plan.startKwh).toBeCloseTo((input.socStartPct / 100) * 7.2, 9);
  });

  it('starts from the energy of a chained day, inside the limits', async () => {
    const a = startWay(input, { id: 'a', sun: 1, startKwh: 5.123 }, setup);
    expect(a.e).toBe(5.123);
    expect(a.startE).toBe(5.123);
    expect(startWay(input, { id: 'a', sun: 1, startKwh: 99 }, setup).e).toBe(
      7.2
    );
    expect(
      startWay(input, { id: 'a', sun: 1, startKwh: 0 }, setup).e
    ).toBeCloseTo(0.72, 12);
  });
});

describe('TuneReplay: one way of one day at a time', () => {
  it('never more than 12 plans per call, one row per finished day', async () => {
    const s = new SqliteStorage(sqlite, null);
    const trim = vi.spyOn(s, 'trimContext');
    const r = new TuneReplay();
    r.load(s, 0, 2e10, BASE);
    const st = night(5);
    const ways = 1 + candidates(CUR, null).length; // 11
    for (let k = 1; k < ways * 2; k++) {
      const before = planB.mock.calls.length;
      expect(await r.step(s, st)).toBe(false);
      expect(planB.mock.calls.length - before).toBe(TUNE_PLANS_PER_STEP);
      expect(rowsOf(s)).toHaveLength(0);
    }
    expect(await r.step(s, st)).toBe(true);
    expect(planB).toHaveBeenCalledTimes(ways * 24);
    expect(pauses).toBe(ways * 24); // a real pause after every plan
    const rows = s.readContextFor(['ems:eval'], 0, 2e10, TUNE_KEY);
    expect(rows).toHaveLength(1);
    expect(trim).toHaveBeenCalledWith('ems:eval', TUNE_KEY, TUNE_KEEP_ROWS);
    const day = rowsOf(s)[0]!;
    // The first night: only yesterday, not the two days before it.
    expect(day.date).toBe(dateOf(5));
    expect(day).toMatchObject({ v: 1, base: BASE, etaD: 0.91 });
    expect(day.m).toBeUndefined();
    expect(Object.keys(day.ways)).toEqual([
      CUR_ID,
      ...candidates(CUR, null).map(c => wayId(c.point)),
    ]);
    // Nothing left: not looked at again today, and no plan is made.
    planB.mockClear();
    expect(await r.step(s, st)).toBe(false);
    expect(await r.step(s, st)).toBe(false);
    expect(planB).not.toHaveBeenCalled();
    expect(
      r.view(CUR, dateOf(5), { etaPct: 91, measured: false })
    ).toMatchObject({ days: 1, from: dateOf(5), to: dateOf(5), redo: false });
  }, 120_000);

  it('with a measured efficiency: 12 ways, and the row says so', async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new TuneReplay();
    const model = { ...MODEL, etaC: 0.86, etaD: 0.86 };
    const base = tuneBase(model, CONFIG, null);
    r.load(s, 0, 2e10, base);
    expect(r.keptYardstick(s, 0, 2e10)).toBeNull();
    const st = night(5, { model, base, etaPct: 86, measured: true });
    expect(await finish(r, s, st)).toBe(24);
    const day = rowsOf(s, base)[0]!;
    expect(Object.keys(day.ways)).toHaveLength(12);
    expect(day).toMatchObject({ etaD: 0.86, m: 1 });
    expect(r.keptYardstick(s, 0, 2e10)).toBe(86);
    // Also after a restart, before the base is known.
    expect(new TuneReplay().keptYardstick(s, 0, 2e10)).toBe(86);
  }, 120_000);

  it('chains the days: each way starts with what it ended the day before with', async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new TuneReplay();
    r.load(s, 0, 2e10, BASE);
    expect(await finish(r, s, half(5))).toBe(11);
    expect(await finish(r, s, half(6))).toBe(11);
    const [d1, d2] = rowsOf(s);
    expect([d1!.date, d2!.date]).toEqual([dateOf(5), dateOf(6)]);
    // Day 1: every way from the measured charge.
    const measured = (halfOf(5).socStartPct / 100) * 7.2;
    for (const w of Object.values(d1!.ways))
      expect(w.s).toBeCloseTo(measured, 3);
    // Day 2: from its own end, not from what was measured that morning.
    const ends = new Set<number>();
    for (const [id, w] of Object.entries(d2!.ways)) {
      expect(w.s, id).toBe(d1!.ways[id]!.e);
      ends.add(d1!.ways[id]!.e);
    }
    expect(ends.size).toBeGreaterThan(1); // the ways really differ

    // The user saves another minimum profit: its history goes on, a new
    // way starts where the current way started that day.
    const cur = { ...CUR, fc: 0.03 };
    expect(await finish(r, s, half(7, { cur }))).toBeGreaterThan(0);
    const d3 = rowsOf(s)[2]!;
    const curId = wayId(cur);
    expect(d3.ways[curId]!.s).toBe(d2!.ways[curId]!.e);
    const fresh = Object.keys(d3.ways).filter(id => d2!.ways[id] === undefined);
    expect(fresh.length).toBeGreaterThan(0);
    for (const id of fresh) expect(d3.ways[id]!.s).toBe(d3.ways[curId]!.s);
    for (const id of Object.keys(d3.ways)) {
      if (d2!.ways[id] !== undefined)
        expect(d3.ways[id]!.s).toBe(d2!.ways[id]!.e);
    }

    // A night was missed (day 8 not kept): day 9 starts at the measured
    // charge again for every way.
    const st9 = half(9, {
      cur,
      load: async date => (date === dateOf(8) ? null : halfOf(9)),
    });
    expect(await finish(r, s, st9)).toBeGreaterThan(0);
    const d5 = rowsOf(s)[3]!;
    expect(d5.date).toBe(dateOf(9));
    const m9 = (halfOf(9).socStartPct / 100) * 7.2;
    for (const w of Object.values(d5.ways)) expect(w.s).toBeCloseTo(m9, 3);
  }, 300_000);

  it('catches up at most three nights, oldest first', async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new TuneReplay();
    r.load(s, 0, 2e10, BASE);
    await finish(r, s, half(5));
    // Five nights later: the days 8, 9 and 10, not 6 and 7.
    const asked: string[] = [];
    const st = half(10, {
      load: async date => {
        asked.push(date);
        return halfOf(Number(date.slice(8)) - 1);
      },
    });
    await finish(r, s, st);
    await finish(r, s, st);
    await finish(r, s, st);
    expect(await r.step(s, st)).toBe(false);
    expect(asked).toEqual([dateOf(8), dateOf(9), dateOf(10)]);
    expect(rowsOf(s).map(d => d.date)).toEqual([5, 8, 9, 10].map(dateOf));
    // Day 9 is chained to day 8; day 8 has no day before it.
    const [, d8, d9] = rowsOf(s);
    expect(d9!.ways[CUR_ID]!.s).toBe(d8!.ways[CUR_ID]!.e);
    expect(d8!.ways[CUR_ID]!.s).toBeCloseTo(
      (halfOf(8).socStartPct / 100) * 7.2,
      3
    );
  }, 300_000);

  it('a restart loses only the day in progress', async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new TuneReplay();
    r.load(s, 0, 2e10, BASE);
    await finish(r, s, half(5));
    const st = half(6);
    for (let k = 0; k < 4; k++) expect(await r.step(s, st)).toBe(false);
    const again = new TuneReplay();
    again.load(s, 0, 2e10, BASE);
    expect(
      again.view(CUR, dateOf(6), { etaPct: 91, measured: false }).days
    ).toBe(1);
    planB.mockClear();
    expect(await finish(again, s, st)).toBe(11); // the whole day once more
    expect(rowsOf(s).map(d => d.date)).toEqual([dateOf(5), dateOf(6)]);
    // And it is chained to the day kept before the restart.
    const [d1, d2] = rowsOf(s);
    expect(d2!.ways[CUR_ID]!.s).toBe(d1!.ways[CUR_ID]!.e);
  }, 300_000);

  it('a day that goes on the next night keeps the settings it began with', async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new TuneReplay();
    r.load(s, 0, 2e10, BASE);
    const st = night(5);
    for (let k = 0; k < 5; k++) await r.step(s, st);
    planB.mockClear();
    // Cut off at 06:00. The next night the profile is another one.
    const later = night(6, { profile: { werkdag: [], weekend: [] } });
    expect(await finish(r, s, later)).toBeGreaterThan(0);
    expect(rowsOf(s).map(d => d.date)).toEqual([dateOf(5)]);
    expect(planB.mock.calls.every(([inp]) => inp.profile === PROFILE)).toBe(
      true
    );
  }, 120_000);

  it('skips a day with too few measurements or an error, until a restart', async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new TuneReplay();
    r.load(s, 0, 2e10, BASE);
    const few = { ...inputOf(5), qs: inputOf(5).qs.slice(0, 80) };
    expect(await r.step(s, night(5, { load: async () => few }))).toBe(false);
    expect(planB).not.toHaveBeenCalled();
    const r2 = new TuneReplay();
    r2.load(s, 0, 2e10, BASE);
    const broken = {
      ...inputOf(5),
      forecast: null as unknown as ReplayInput['forecast'],
    };
    const st = night(5, { load: async () => broken });
    await expect(r2.step(s, st)).rejects.toThrow();
    expect(await r2.step(s, st)).toBe(false); // not tried again
    expect(rowsOf(s)).toHaveLength(0);
  });

  it('another base starts again from yesterday, and says so', async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new TuneReplay();
    // Without `load` nothing is done.
    expect(await r.step(s, half(5))).toBe(false);
    r.load(s, 0, 2e10, BASE);
    await finish(r, s, half(5));
    const yard = { etaPct: 91, measured: false };
    expect(r.view(CUR, dateOf(5), yard)).toMatchObject({
      days: 1,
      redo: false,
    });
    // The user changes the capacity: the kept day no longer counts.
    const model = { ...MODEL, capKwh: 4.8 };
    const base = tuneBase(model, CONFIG, null);
    expect(base).not.toBe(BASE);
    r.load(s, 0, 2e10, base);
    expect(r.view(CUR, dateOf(6), yard)).toMatchObject({ days: 0, redo: true });
    // Also after a restart.
    const again = new TuneReplay();
    again.load(s, 0, 2e10, base);
    expect(again.view(CUR, dateOf(6), yard).redo).toBe(true);
    const st = half(6, { model, base });
    expect(await finish(r, s, st)).toBe(11);
    expect(r.view(CUR, dateOf(6), yard)).toMatchObject({
      days: 1,
      from: dateOf(6),
      redo: false,
    });
    // Every way from the measured charge: the chain of the old base is gone.
    const day = rowsOf(s, base)[0]!;
    const measured = (halfOf(6).socStartPct / 100) * 4.8;
    for (const w of Object.values(day.ways))
      expect(w.s).toBeCloseTo(measured, 3);
    // Back to the old settings: its day is still there.
    r.load(s, 0, 2e10, BASE);
    expect(r.view(CUR, dateOf(6), yard)).toMatchObject({
      days: 1,
      from: dateOf(5),
    });
  }, 300_000);
});

describe('a chain of days with every way (long)', () => {
  // More days with TUNE_TEST_DAYS=14 (takes minutes with coverage).
  const DAYS = Number(process.env.TUNE_TEST_DAYS ?? 4);
  it(`${DAYS} days × 12 ways: the view adds up to the cost less the very end`, async () => {
    const s = new SqliteStorage(sqlite, null);
    const r = new TuneReplay();
    const model = { ...MODEL, etaC: 0.88, etaD: 0.88 };
    const base = tuneBase(model, CONFIG, null);
    r.load(s, 0, 2e10, base);
    for (let k = 0; k < DAYS; k++) {
      const st = half(3 + k, { model, base, etaPct: 88, measured: true });
      expect(await finish(r, s, st)).toBe(12);
    }
    const days = rowsOf(s, base);
    expect(days).toHaveLength(DAYS);
    const view = r.view(CUR, dateOf(2 + DAYS), { etaPct: 88, measured: true });
    expect(view.days).toBe(DAYS);
    const worth =
      0.88 * 0.9 * (days.reduce((sum, d) => sum + d.meanP, 0) / DAYS);
    const total = (id: string): number =>
      days.reduce((sum, d) => sum + d.ways[id]!.c, 0) -
      worth * (days[DAYS - 1]!.ways[id]!.e - days[0]!.ways[id]!.s);
    let values = 0;
    for (const setting of view.settings) {
      for (const v of setting.values) {
        const id = wayId({
          ...CUR,
          [{
            minProfitEur: 'fc',
            switchEur: 'sw',
            eta: 'eta',
            endValuePct: 'end',
            minDayEur: 'minDay',
          }[setting.id]]: v.value,
        });
        expect(v.days).toBe(DAYS);
        expect(v.sum, id).toBeCloseTo(total(id) - total(CUR_ID), 3);
        values++;
      }
    }
    expect(values).toBe(11);
    // Too few days for an advice.
    if (DAYS < 14) expect(view.settings.every(x => x.why === 'few')).toBe(true);
  }, 600_000);
});
