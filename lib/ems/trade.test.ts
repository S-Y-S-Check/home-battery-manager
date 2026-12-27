import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decideExec,
  EXEC_CONFIG,
  startActionOf,
  tradeStopPct,
  TRADE_STOP_MIN,
  type ExecConfig,
  type ExecInput,
  type ExecPlan,
  type ExecState,
} from './exec';
import { execPlanOf, PaperExec } from './exec-paper';
import { LiveSteer, type LiveBattery } from './live';
import { readPlanSettings, SETTING_DEFS } from './plan-settings';
import {
  localTime,
  planB,
  PLAN_B_CONFIG,
  type PlanAction,
  type PlanBlock,
  type PlannerInput,
  type PlanResult,
  type PlanRow,
} from './planner';
import { blockReasons } from './reasons';
import {
  actionText,
  constraintsFor,
  readSchedule,
  withBase,
  type BlockAction,
} from './schedule';
import { strategyKey, TRADE_MIN_EUR } from './strategies';
import type { LiveCommand } from './steer';
import {
  TRADE_MIN_W,
  tradeChosen,
  tradeExec,
  tradeFor,
  tradeMinOf,
  tradeWatts,
  TRADE_HANG_MIN,
  watchSale,
} from './trade';

/**
 * 0.5.0: trading with the grid as a strategy the user may
 * choose. Without it chosen, everything must be as in 0.4.29; with it, a
 * sale is the schedule's fixed discharge with the caps, above the reserve.
 */

const Q = 900_000;
const AMS = 'Europe/Amsterdam';
const TRADE: BlockAction = { kind: 'strategy', strategy: 'trade' };
const EMS: BlockAction = { kind: 'strategy', strategy: 'ems' };

const fixture = JSON.parse(
  readFileSync(join(__dirname, '../../test/fixtures/ems-plan-b.json'), 'utf8')
) as { cases: Array<{ name: string; input: PlannerInput }> };
const find = (n: string): PlannerInput =>
  fixture.cases.find(c => c.name.startsWith(n))!.input;

describe('the weekly schedule knows trading', () => {
  it('reads a schedule saved before 0.5.0 exactly as before', () => {
    const saved = {
      base: 'self_charge',
      blocks: [
        {
          days: ['ma', 'di'],
          from: '17:00',
          to: '20:00',
          action: { kind: 'discharge', w: 800 },
        },
        {
          days: ['za'],
          from: '02:00',
          to: '05:00',
          action: { kind: 'charge', w: 2400 },
        },
        {
          days: [],
          date: '2026-12-24',
          from: '22:00',
          to: '02:00',
          action: { kind: 'strategy', strategy: 'no_discharge' },
        },
        {
          days: ['zo'],
          from: '23:00',
          to: '24:00',
          action: { kind: 'strategy', strategy: 'nope' },
        },
      ],
    };
    const { schedule, notes } = readSchedule(JSON.parse(JSON.stringify(saved)));
    expect(schedule).toEqual({
      base: 'self_charge',
      blocks: [
        saved.blocks[0],
        saved.blocks[1],
        {
          days: [],
          from: '22:00',
          to: '02:00',
          action: { kind: 'strategy', strategy: 'no_discharge' },
          date: '2026-12-24',
        },
      ],
    });
    expect(notes).toEqual(['blok 4: ongeldig (dagen, tijden of actie)']);
    for (const raw of [undefined, null, 'x', [], {}, { base: 'nope' }]) {
      expect(readSchedule(raw).schedule).toEqual({ base: 'ems', blocks: [] });
    }
    for (const base of [
      'ems',
      'self',
      'self_charge',
      'hold',
      'no_grid_charge',
      'no_discharge',
    ]) {
      expect(readSchedule({ base, blocks: [] }).schedule.base).toBe(base);
    }
  });

  it('reads trading as the strategy and in a block, and says it in words', () => {
    const block = {
      days: ['vr'],
      from: '17:00',
      to: '21:00',
      action: TRADE,
    };
    const { schedule } = readSchedule({ base: 'trade', blocks: [block] });
    expect(schedule).toEqual({ base: 'trade', blocks: [block] });
    expect(withBase({ base: 'ems', blocks: [block] }, 'trade')).toEqual({
      base: 'trade',
      blocks: [block],
    });
    expect(actionText(TRADE)).toBe('handelen met het net');
  });

  it('marks the quarters of the strategy, and only those', () => {
    const start = Date.parse('2026-12-17T23:00:00Z'); // Fri 18-12 00:00
    const all = constraintsFor({ base: 'trade', blocks: [] }, start, 96, AMS);
    expect(all.every(c => c !== null && tradeChosen([c]))).toBe(true);
    const evening = constraintsFor(
      {
        base: 'ems',
        blocks: [{ days: ['vr'], from: '17:00', to: '21:00', action: TRADE }],
      },
      start,
      96,
      AMS
    );
    expect(evening.filter(c => c !== null)).toHaveLength(16);
    expect(evening[68]).toEqual(TRADE);
    expect(evening[67]).toBeNull();
    expect(tradeChosen(evening)).toBe(true);
    expect(tradeChosen(undefined)).toBe(false);
    expect(tradeChosen([null, EMS, { kind: 'discharge', w: 800 }])).toBe(false);
  });
});

describe('what the plan and the execution get (trade.ts)', () => {
  // The setting "Vermogen bij handelen" (default 800 W) instead of
  // 800 W on a shared group (trade-power.test.ts).
  const setup = {
    tradeW: 800,
    dischargeW: 1100,
    deviceMaxW: null,
    minEur: undefined,
  };

  it('nothing without the strategy: the plan of 0.4.29', () => {
    expect(tradeFor(undefined, setup)).toBeUndefined();
    expect(tradeFor([null, EMS], setup)).toBeUndefined();
  });

  it('only marked quarters, above the reserve, at the trade power', () => {
    expect(tradeFor([null, TRADE], setup)).toEqual({
      w: 800,
      minEur: TRADE_MIN_EUR,
      marked: true,
      keepReserve: true,
    });
    expect(tradeFor([TRADE], { ...setup, tradeW: 1100 })?.w).toBe(1100);
    expect(tradeFor([TRADE], { ...setup, deviceMaxW: 600 })?.w).toBe(600);
    expect(tradeFor([TRADE], { ...setup, minEur: '0.1' })?.minEur).toBe(0.1);
  });

  it('odd input: the default margin, or no sale at all', () => {
    for (const bad of [0, -1, 0.6, 'x', null, NaN, Infinity]) {
      expect(tradeMinOf(bad)).toBe(TRADE_MIN_EUR);
    }
    expect(tradeMinOf(0.01)).toBe(0.01);
    expect(tradeWatts(800, 'x', null)).toBe(0);
    expect(tradeWatts(1100, 1100, 0)).toBe(1100); // 0 = unknown
    expect(tradeWatts(800, 1100, 'garbage')).toBe(800);
    expect(tradeFor([TRADE], { ...setup, dischargeW: 'x' })).toBeUndefined();
    expect(
      tradeFor([TRADE], { ...setup, dischargeW: TRADE_MIN_W - 1 })
    ).toBeUndefined();
  });

  it('the execution: the same cap, and the reserve as the floor', () => {
    const base = { tradeW: 800, dischargeW: 1100, deviceMaxW: null };
    expect(tradeExec({ ...base, reservePct: 30 })).toEqual({
      tradeMaxW: 800,
      tradeFloorPct: 30,
    });
    expect(tradeExec({ ...base, reservePct: 0 }).tradeFloorPct).toBe(0);
    for (const bad of ['30', null, -1, 101, NaN]) {
      // An odd reserve stops every sale.
      expect(tradeExec({ ...base, reservePct: bad }).tradeFloorPct).toBe(100);
    }
  });

  it('review: the plan stops a sale where the execution stops it', () => {
    const full = { ...setup, capKwh: 7.2, minSocPct: 10, reservePct: 30 };
    const t = tradeFor([TRADE], full)!;
    const c: ExecConfig = {
      ...EXEC_CONFIG,
      capKwh: 7.2,
      minSoc: 0.1,
      ...tradeExec({ ...full }),
    };
    expect(t.stopPct).toBeCloseTo(tradeStopPct(c, t.w), 9);
    expect(t.stopPct).toBeCloseTo(32.48, 2);
    // The lower limit when it is higher; an odd reserve: never.
    expect(tradeFor([TRADE], { ...full, minSocPct: 40 })!.stopPct).toBeCloseTo(
      42.48,
      2
    );
    expect(
      tradeFor([TRADE], { ...full, reservePct: 'x' })!.stopPct
    ).toBeGreaterThan(100);
    // Without the battery's size: at the reserve, as before.
    expect('stopPct' in tradeFor([TRADE], { ...full, capKwh: 0 })!).toBe(false);
    expect('stopPct' in tradeFor([TRADE], setup)!).toBe(false);
  });
});

describe('the plan with trading (planner)', () => {
  const night = find('werkdag nacht');
  const n = night.prices.length;
  /** A dear evening: 1.20 €/kWh from 17:45 to 19:45. */
  const spike: PlannerInput = {
    ...night,
    prices: night.prices.map((p, i) => (i >= 70 && i < 78 ? 1.2 : p)),
  };
  const all = (c: BlockAction | null) => Array(n).fill(c);
  const sell = { w: 800, minEur: 0.05, marked: true, keepReserve: true };

  it('without trading chosen, the plan is the script’s, to the last digit', () => {
    const plain = planB(spike);
    expect(planB({ ...spike, constraints: all(TRADE) })).toEqual(
      planB({ ...spike, constraints: all(EMS) })
    );
    expect(planB({ ...spike, constraints: all(TRADE) }).rows).toEqual(
      plain.rows
    );
    // Selling asked for, but no quarter chosen: nothing changes either.
    const free = planB({ ...spike, trade: sell });
    expect(free.rows).toEqual(plain.rows);
    expect(free.plan).toEqual(plain.plan);
  });

  it('sells only when it pays enough', () => {
    const plain = planB(night);
    const dear = planB({
      ...night,
      constraints: all(TRADE),
      trade: { ...sell, minEur: 5 },
    });
    expect(dear.rows.some(r => r.a.startsWith('D'))).toBe(false);
    expect(dear.rows).toEqual(plain.rows);
    const flat = find('vlakke prijs');
    const f = planB({
      ...flat,
      constraints: Array(flat.prices.length).fill(TRADE),
      trade: sell,
    });
    expect(f.rows.some(r => r.tr === 1)).toBe(false);
  });

  it('sells at the trade power where it pays, and marks it as a sale', () => {
    const r = planB({ ...spike, constraints: all(TRADE), trade: sell });
    const sold = r.rows.filter(x => x.tr === 1);
    expect(sold.length).toBeGreaterThan(0);
    expect(sold.every(x => x.a === 'D800' && x.x === -800)).toBe(true);
    // Cheaper than the plan that may not sell.
    expect(r.plan!.netEur).toBeLessThan(planB(spike).plan!.netEur - 0.1);
  });

  it('only in the quarters of the strategy', () => {
    const cons = Array.from({ length: n }, (_, i) => (i < 79 ? TRADE : null));
    const r = planB({ ...spike, constraints: cons, trade: sell });
    const at = r.rows.flatMap((x, i) => (x.tr === 1 ? [i] : []));
    expect(at.length).toBeGreaterThan(0);
    expect(Math.max(...at)).toBeLessThan(79);
    expect(r.rows.slice(79).some(x => x.a.startsWith('D'))).toBe(false);
  });

  it('a block of the weekly schedule still goes first', () => {
    const cons: Array<BlockAction | null> = all(TRADE);
    cons[75] = { kind: 'strategy', strategy: 'hold' };
    cons[76] = { kind: 'discharge', w: 1500 };
    const r = planB({ ...spike, constraints: cons, trade: sell });
    expect(r.rows[75]!.a).toBe('HOLD');
    expect(r.rows[76]).toMatchObject({ a: 'D1500', x: -1500 });
    expect(r.rows[76]!.tr).toBeUndefined();
  });

  it('never sells below the backup reserve, even when that would pay', () => {
    // Dear from 02:15 to 07:30, and no cost for going under the reserve.
    const input = {
      ...night,
      socPct: 60,
      prices: night.prices.map((_, i) => (i >= 8 && i < 30 ? 2.0 : 0.35)),
      constraints: all(TRADE),
    };
    const free = { ...PLAN_B_CONFIG, noodDipEur: 0, noodWaitEur: 0 };
    const kept = planB({ ...input, trade: sell }, free);
    const sold = kept.rows.filter(x => x.tr === 1);
    expect(sold.length).toBeGreaterThan(10);
    expect(Math.min(...sold.map(x => x.soc))).toBeGreaterThanOrEqual(30);
    // The test bites: without keeping the reserve it sells to the limit.
    const under = planB(
      { ...input, trade: { ...sell, keepReserve: false } },
      free
    );
    expect(
      Math.min(...under.rows.filter(x => x.tr === 1).map(x => x.soc))
    ).toBeLessThan(30);
  });

  it('stops at the reserve, and never calls it a sale when nothing is sold', () => {
    const r = planB({ ...spike, constraints: all(TRADE), trade: sell });
    const { rows } = r;
    // The dear evening: sold down to near the reserve, then held.
    let end = rows.findIndex(x => x.tr === 1);
    while (rows[end]!.tr === 1) end++;
    expect(rows[end]).toMatchObject({ a: 'HOLD', soc: rows[end - 1]!.soc });
    expect(rows[end]!.soc).toBeGreaterThanOrEqual(30);
    expect(rows[end]!.soc).toBeLessThan(35);
    rows.forEach((x, i) => {
      const before = i > 0 ? rows[i - 1]!.soc : r.inp.soc!;
      if (x.tr === 1) expect(before - x.soc).toBeGreaterThan(1);
    });
  });

  it('review: with the execution’s stop, the plan shows no sale it would not do', () => {
    const stopPct = 32.48;
    const r = planB({
      ...spike,
      constraints: all(TRADE),
      trade: { ...sell, stopPct },
    });
    const starts = (rows: PlanRow[], soc0: number) =>
      rows.flatMap((x, i) =>
        x.tr === 1 ? [i > 0 ? rows[i - 1]!.soc : soc0] : []
      );
    const at = starts(r.rows, r.inp.soc!);
    expect(at.length).toBeGreaterThan(4);
    // Every sale starts above the stop (the execution sells it) and ends
    // at it at most.
    expect(Math.min(...at)).toBeGreaterThan(stopPct);
    for (const x of r.rows.filter(y => y.tr === 1)) {
      expect(x.soc).toBeGreaterThanOrEqual(stopPct - 0.05);
    }
    // At 32 % in a dear quarter: before, the plan sold the last 2 % to the
    // reserve, which the execution refused run after run while the plan
    // went on showing it (seen in the simulation of three days).
    const dearNow = {
      ...night,
      socPct: 32,
      prices: night.prices.map((p, i) => (i < 1 ? 0.72 : i < 9 ? 0.3 : p)),
      constraints: all(TRADE),
    };
    const old = planB({ ...dearNow, trade: sell });
    expect(old.rows[0]!.tr).toBe(1);
    const now = planB({ ...dearNow, trade: { ...sell, stopPct } });
    expect(now.rows[0]!.a).not.toMatch(/^D/);
    // A later sale (after charging) starts above the stop (none = Infinity).
    expect(Math.min(...starts(now.rows, 32))).toBeGreaterThan(stopPct);
  });

  it('feeding only the house at a fixed power is no sale', () => {
    // The house takes 1 500 W more than its profile: 800 W out of the
    // battery would never reach the grid.
    const busy = { ...spike, extraLoadW: Array(n).fill(1500) };
    const r = planB({ ...busy, constraints: all(TRADE), trade: sell });
    expect(r.rows.some(x => x.a.startsWith('D'))).toBe(false);
    expect(r.rows).toEqual(planB(busy).rows);
  });

  it('the next plan starts from the sale the battery is doing', () => {
    const r = planB({
      ...spike,
      constraints: all(TRADE),
      trade: sell,
      startAction: 'D800',
    });
    expect(r.inp.st).toBe('D800');
  });
});

describe('the execution of a sale (exec.ts)', () => {
  const q0 = Date.parse('2026-12-21T16:45:00Z'); // Mon 17:45 local
  const CFG: ExecConfig = {
    ...EXEC_CONFIG,
    liveNotBefore: 0,
    disMaxW: 1100,
    tradeMaxW: 800,
    tradeFloorPct: 30,
  };
  const OLD: ExecConfig = { ...EXEC_CONFIG, liveNotBefore: 0, disMaxW: 1100 };
  const plan = (a: string, tr = true, createdMs = q0 + 30_000): ExecPlan => ({
    createdMs,
    socPct: 60,
    safe: false,
    rows: [
      {
        t: q0,
        a,
        x: a.startsWith('D') ? -Number(a.slice(1)) : Number(a.slice(1)) || 0,
        soc: 57,
        dw: 0,
        ...(tr ? { tr: 1 as const } : {}),
      },
      { t: q0 + Q, a: 'SELF', x: 0, soc: 57, dw: 0 },
    ],
  });
  const input = (over: Partial<ExecInput> = {}): ExecInput => ({
    nowMs: q0 + 60_000,
    plan: plan('D800'),
    battery: { mode: 'device', targetPower: 0, soc: 60, dataAgeS: 5 },
    p1W: 300,
    socketW: 0,
    pvW: 0,
    emsOn: true,
    store: true,
    fast: null,
    ...over,
  });
  const at = (soc: number | null, c = CFG) =>
    decideExec(
      input({
        battery: { mode: 'homey', targetPower: -800, soc, dataAgeS: 5 },
      }),
      null,
      c
    );

  it('is the fixed discharge of the schedule, at the trade power', () => {
    const r = decideExec(input(), null, CFG);
    expect(r.state).toMatchObject({ mode: 'homey', sp: -800, why: 'Q' });
    expect(r.writes).toEqual(['target_power -800 W', 'modus homey']);
    expect(r.want?.how).toBe('verkopen (handelen)');
  });

  it('asks at most the plan’s power, the discharge power and the cap', () => {
    const sp = (a: string, c: ExecConfig) =>
      decideExec(input({ plan: plan(a) }), null, c).state.sp;
    expect(sp('D1100', CFG)).toBe(-800); // tradeMaxW 800 (the default)
    expect(sp('D1100', { ...CFG, tradeMaxW: 1100 })).toBe(-1100);
    expect(sp('D1100', { ...CFG, tradeMaxW: 1100, disMaxW: 600 })).toBe(-600);
    expect(sp('D500', CFG)).toBe(-500);
    expect(sp('D800', { ...CFG, tradeMaxW: 0 })).toBe(0);
  });

  it('stops a few minutes of selling above the reserve, and when the charge is unknown', () => {
    // 800 W for 8 minutes (5 to the next run, 1 late, data 2 min old) =
    // 0.107 kWh = 1.5 % of 7.2 kWh. (Review: was 6, without the data age.)
    expect(TRADE_STOP_MIN).toBe(8);
    expect(tradeStopPct(CFG, 800)).toBeCloseTo(32.48, 2);
    expect(at(33).state.sp).toBe(-800);
    expect(at(32.5).state.sp).toBe(-800);
    expect(at(32.4).state).toMatchObject({ mode: 'homey', sp: 0, a: 'D800' });
    expect(at(32).want?.how).toBe('reserve bereikt (handelen)');
    expect(at(32).writes).toEqual(['target_power 0 W']);
    expect(at(null).state.sp).toBe(0);
    // An unknown charge is said as such, not as the reserve (review).
    expect(at(null).want?.how).toBe('lading onbekend (handelen)');
    // The lower limit counts when it is higher than the reserve.
    const low = { ...CFG, tradeFloorPct: 5 };
    expect(tradeStopPct(low, 800)).toBeCloseTo(12.48, 2);
    expect(at(13, low).state.sp).toBe(-800);
    expect(at(12, low).state.sp).toBe(0);
    // Without the floor in the config: at the lower limit (as 0.4.29 + 8 min).
    expect(at(13, OLD).state.sp).toBe(-800);
  });

  it('a discharge of the weekly schedule is as in 0.4.29', () => {
    for (const a of ['D800', 'G2400', 'HOLD', 'SELF']) {
      for (const soc of [11, 20, 60, 98]) {
        const i = input({
          plan: plan(a, false),
          battery: { mode: 'device', targetPower: 0, soc, dataAgeS: 5 },
        });
        expect(decideExec(i, null, CFG), `${a} ${soc}`).toEqual(
          decideExec(i, null, OLD)
        );
      }
    }
    // Under the reserve it goes on to the lower limit, as the page says.
    const deep = decideExec(
      input({
        plan: plan('D800', false),
        battery: { mode: 'device', targetPower: 0, soc: 20, dataAgeS: 5 },
      }),
      null,
      CFG
    );
    expect(deep.state.sp).toBe(-800);
  });

  it('after a restart in the middle of a trade quarter it sells on at once', () => {
    const mid = q0 + 7.5 * 60_000;
    const fresh = decideExec(
      input({ nowMs: mid, plan: plan('D800', true, mid - 30_000) }),
      null,
      CFG
    );
    expect(fresh.state).toMatchObject({ sp: -800, why: 'Q', a: 'D800' });
    // The battery still sells from before the restart: nothing to write.
    const going = decideExec(
      input({
        nowMs: mid,
        plan: plan('D800', true, mid - 30_000),
        battery: { mode: 'homey', targetPower: -800, soc: 60, dataAgeS: 5 },
      }),
      null,
      CFG
    );
    expect(going.writes).toEqual([]);
    // As any heavier step: after self-consumption in this quarter it waits.
    const prev: ExecState = { mode: 'device', sp: 0, a: 'SELF', q: q0 };
    expect(
      decideExec(
        input({ nowMs: mid, plan: plan('D800', true, mid - 30_000) }),
        prev,
        CFG
      ).state.why
    ).toBe('W');
    expect(startActionOf(fresh.state, 60)).toBe('D800');
  });

  it('the plan’s mark reaches the execution, and only on a sale', () => {
    const row = (a: PlanAction, tr?: 1): PlanRow => ({
      t: q0,
      a,
      x: -800,
      soc: 50,
      p: 0.5,
      rw: 0,
      dw: 0,
      ...(tr ? { tr } : {}),
    });
    const res = (rows: PlanRow[]): PlanResult => ({
      safe: false,
      reason: null,
      start: q0,
      n: rows.length,
      rows,
      blocks: [],
      plan: null,
      ref: null,
      inp: { soc: 60, socAgeS: 5, houseNow: 300 },
    });
    expect(execPlanOf(res([row('D800', 1)]), q0).rows[0]!.tr).toBe(1);
    expect('tr' in execPlanOf(res([row('D800')]), q0).rows[0]!).toBe(false);
  });
});

/** A battery that does what it is told (as in live.test.ts). */
class SimBattery implements LiveBattery {
  id = 'sim';
  m = 'device';
  tp = 0;
  writes: LiveCommand[] = [];
  mode(): string | null {
    return this.m;
  }
  targetPower(): number | null {
    return this.tp;
  }
  maxDischargeW(): number | null {
    return 1100;
  }
  async apply(cmd: LiveCommand) {
    this.writes.push(cmd);
    if (cmd.kind === 'power') {
      this.m = 'homey';
      this.tp = cmd.watts;
    } else {
      this.m = cmd.mode;
      this.tp = 0;
    }
    return { ok: true, ms: 1200 };
  }
}

describe('Live and Shadow with trading', () => {
  const q0 = Date.parse('2026-12-21T16:00:00Z'); // Mon 17:00 local
  const CFG: ExecConfig = {
    ...EXEC_CONFIG,
    liveNotBefore: 0,
    disMaxW: 1100,
    tradeMaxW: 800,
    tradeFloorPct: 30,
  };
  /** Rows: [action, sale?], the charge as the planner would have it. */
  const plan = (from: number, acts: Array<[string, boolean]>): PlanResult => {
    let soc = 60;
    return {
      safe: false,
      reason: null,
      start: from,
      n: acts.length,
      rows: acts.map(([a, tr], i) => {
        const w = Number(a.slice(1)) || 0;
        const x = a.startsWith('D') ? -w : w;
        soc += x > 0 ? (x * 0.25 * 0.91) / 72 : (x * 0.25) / 0.91 / 72;
        return {
          t: from + i * Q,
          a: a as PlanAction,
          x,
          soc,
          p: 0.5,
          rw: 0,
          dw: 0,
          ...(tr ? { tr: 1 as const } : {}),
        };
      }),
      blocks: [],
      plan: null,
      ref: null,
      inp: { soc: 60, socAgeS: 5, houseNow: 400 },
    };
  };
  const world = (due = '') => {
    const bat = new SimBattery();
    const kept = { due };
    const live = new LiveSteer({
      due: { read: () => kept.due, write: t => void (kept.due = t) },
      battery: () => bat,
      notify: async () => undefined,
      toShadow: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
    const run = (
      nowMs: number,
      p: PlanResult,
      soc = 60,
      /** A socket that reads this instead (W; null = none). */
      sockW?: number | null
    ) => {
      const sock =
        sockW !== undefined ? sockW : bat.m === 'homey' ? bat.tp + 38 : -400;
      return live.run({
        nowMs,
        plan: p,
        config: CFG,
        selfMode: 'device',
        soc,
        dataAgeS: 5,
        p1W: 400 + (sock ?? 0),
        socketW: sock,
        pvW: 0,
        otherSwitch: false,
        noOtherEms: false,
      });
    };
    return { bat, live, run, kept };
  };

  it('Live sells, and the group guard still lowers a charge', async () => {
    const w = world();
    const p = plan(q0, [
      ['G2400', false],
      ['D800', true],
      ['SELF', false],
    ]);
    await w.run(q0 + 90_000, p);
    expect(w.bat.tp).toBe(2400);
    // A heavy load on the shared group: the charge goes down at once.
    expect(await w.live.setGroupCap(1000)).toBe(true);
    expect(w.bat.tp).toBe(1000);
    const r = await w.run(q0 + 390_000, p);
    expect(r.record).toMatchObject({ sp: 1000, why: 'K' });
    // The next quarter sells: a ceiling on charging does not stop that
    // (selling relieves the breaker); the cap of 800 W does the rest.
    const sale = await w.run(q0 + Q + 90_000, p);
    expect(sale.record).toMatchObject({
      a: 'D800',
      m: 'H',
      sp: -800,
      how: 'verkopen (handelen)',
    });
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'power', watts: -800 });
    expect(await w.live.setGroupCap(0)).toBeNull();
    expect(w.bat.tp).toBe(-800);
    // Near the reserve: hold, at once.
    const stop = await w.run(q0 + Q + 390_000, p, 32);
    expect(stop.record).toMatchObject({
      sp: 0,
      how: 'reserve bereikt (handelen)',
    });
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'power', watts: 0 });
  });

  it('a restart in the middle of a trade quarter sells on without a write', async () => {
    const w = world('homey/-800');
    w.bat.m = 'homey';
    w.bat.tp = -800;
    const mid = q0 + 7.5 * 60_000;
    const r = await w.run(mid, plan(q0, [['D800', true]]));
    expect(r.record).toMatchObject({ sp: -800, why: 'Q' });
    expect(w.bat.writes).toEqual([]);
    expect(w.kept.due).toBe('homey/-800');
  });

  it('review: a charge that hangs while selling: hold, until it moves again', async () => {
    const w = world();
    const p = plan(q0, [
      ['D800', true],
      ['D800', true],
      ['D800', true],
    ]);
    const at = (min: number, soc: number) =>
      w.run(q0 + 90_000 + min * 60_000, p, soc);
    expect((await at(0, 60)).record).toMatchObject({ sp: -800 });
    // The data keep coming, the charge stays at 60 %. Held by what
    // was sold, 1.5 % of 7.2 kWh + a minute at 800 W = 121 Wh (review;
    // 1.25 %: 103 Wh), some 9.1 minutes at the 799 W the socket shows (own
    // use added back): at the run of minute 10. Before, by time: 3 × 5.7
    // minutes = 17 minutes, at the run of minute 20.
    expect((await at(5, 60)).record!.sp).toBe(-800);
    const held = await at(10, 60);
    expect(held.record).toMatchObject({
      sp: 0,
      how: 'lading staat stil (handelen)',
      w: 'target_power 0 W',
    });
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'power', watts: 0 });
    // It stays held, without writing again.
    const n = w.bat.writes.length;
    for (const min of [15, 20, 25]) {
      expect((await at(min, 60)).record).toMatchObject({
        sp: 0,
        how: 'lading staat stil (handelen)',
      });
    }
    expect(w.bat.writes.length).toBe(n);
    // The charge moves again: it sells on.
    expect((await at(30, 59)).record).toMatchObject({
      sp: -800,
      how: 'verkopen (handelen)',
    });
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'power', watts: -800 });
  });

  it('without a socket reading, counted at what the battery confirmed', async () => {
    const w = world();
    const p = plan(q0, [
      ['D800', true],
      ['D800', true],
    ]);
    const at = (min: number) => w.run(q0 + 90_000 + min * 60_000, p, 60, null);
    expect((await at(0)).record!.sp).toBe(-800);
    expect((await at(5)).record!.sp).toBe(-800);
    // 10 minutes at 800 W = 133 Wh, more than 121 Wh.
    expect((await at(10)).record).toMatchObject({
      sp: 0,
      how: 'lading staat stil (handelen)',
    });
  });

  it('review: a discharge of the weekly schedule is not watched (as 0.4.29)', async () => {
    const w = world();
    const p = plan(q0, [
      ['D800', false],
      ['D800', false],
    ]);
    for (const min of [0, 5, 10, 15, 20, 25]) {
      const r = await w.run(q0 + 90_000 + min * 60_000, p, 60);
      expect(r.record!.sp).toBe(-800);
      expect(r.record!.how).toBe('ontladen (schema)');
    }
  });

  it('Shadow only writes it down', () => {
    const paper = new PaperExec(CFG);
    const out = paper.run({
      nowMs: q0 + 90_000,
      plan: plan(q0, [['D800', true]]),
      battery: { mode: 'device', targetPower: 0, soc: 60, dataAgeS: 5 },
      p1W: 400,
      socketW: -400,
      pvW: 0,
    });
    expect(out.record).toMatchObject({
      a: 'D800',
      m: 'H',
      sp: -800,
      how: 'verkopen (handelen)',
    });
  });
});

describe('review: a sale whose charge hangs (watchSale)', () => {
  const T = Date.parse('2026-12-21T17:00:00Z');
  const base = { sale: true, selling: true, w: 800, capKwh: 7.2 };
  const step = (
    prev: Parameters<typeof watchSale>[0],
    min: number,
    soc: number | null,
    over: Partial<typeof base> = {}
  ) => watchSale(prev, { ...base, ...over, nowMs: T + min * 60_000, soc });

  it('counts only the time the battery was asked to sell, at one charge', () => {
    let r = step(null, 0, 50);
    expect(r).toEqual({ watch: { soc: 50, ms: 0, t: T }, hangs: false });
    r = step(r.watch, 5, 50);
    expect(r.watch!.ms).toBe(300_000);
    // Not selling (a hold in between): the time does not count.
    r = step(r.watch, 10, 50, { selling: false });
    expect(r.watch!.ms).toBe(300_000);
    r = step(r.watch, 15, 50);
    r = step(r.watch, 20, 50);
    expect(r.watch!.ms).toBe(900_000);
    // 3 × 5.4 min (1 % of 7.2 kWh at 800 W) = 16.2 min > 15.
    expect(r.hangs).toBe(false);
    r = step(r.watch, 22, 50);
    expect(r.hangs).toBe(true);
    // A charge that moves (down, or up: sun) starts again.
    expect(step(r.watch, 25, 49)).toMatchObject({ hangs: false });
    expect(step(r.watch, 25, 51).watch!.ms).toBe(0);
  });

  it('a big battery or a low power waits longer; at least 15 minutes', () => {
    expect(TRADE_HANG_MIN).toBe(15);
    const after = (min: number, over: Partial<typeof base>) =>
      step(step(null, 0, 50, over).watch, min, 50, over).hangs;
    expect(after(15, { w: 2400 })).toBe(true);
    expect(after(14.9, { w: 2400 })).toBe(false);
    // 20 kWh at 800 W: 1 % takes 15 min, so 45 min.
    expect(after(44, { capKwh: 20 })).toBe(false);
    expect(after(45, { capKwh: 20 })).toBe(true);
    // A power of 0 or unknown: the 15 minutes.
    expect(after(15, { w: 0 })).toBe(true);
  });

  it('nothing outside a sale, with an unknown charge or a clock going back', () => {
    const r = step(null, 0, 50);
    expect(step(r.watch, 5, 50, { sale: false })).toEqual({
      watch: null,
      hangs: false,
    });
    expect(step(r.watch, 5, null)).toEqual({ watch: null, hangs: false });
    expect(step(r.watch, 5, NaN)).toEqual({ watch: null, hangs: false });
    expect(step(r.watch, -5, 50).watch!.ms).toBe(0);
  });
});

describe('why the plan sells (reasons.ts)', () => {
  const t0 = Date.parse('2026-12-21T16:00:00Z');
  const rows = (tr: boolean): PlanRow[] =>
    [0, 1].map(i => ({
      t: t0 + i * Q,
      a: 'D800' as PlanAction,
      x: -800,
      soc: 50 - i * 3,
      p: 0.6,
      rw: 0,
      dw: 0,
      ...(tr ? { tr: 1 as const } : {}),
    }));
  const blocks: PlanBlock[] = [
    {
      a: 'D800',
      date: localTime(t0, AMS).date,
      startHm: '17:00',
      endHm: '17:30',
      n: 2,
      avgPrice: 0.6,
      socEnd: 47,
    },
  ];
  const why = (tr: boolean) =>
    blockReasons({
      rows: rows(tr),
      blocks,
      houseW: [400, 400],
      res: 30,
      rte: 0.83,
      zone: AMS,
      soc0: 53,
      floorPct: 10,
      battery: PLAN_B_CONFIG.battery,
    })[0];

  it('names the sale, and the schedule’s discharge as before', () => {
    expect(why(true)).toBe(
      'Verkopen aan het net levert in deze uren het meest op. De stroomprijs is dan gemiddeld € 0,60 per kWh.'
    );
    expect(why(false)).toBe(
      'Het weekschema vraagt om ontladen met een vast vermogen. Stroom kost dan gemiddeld € 0,60 per kWh.'
    );
  });
});

describe('the margin as a setting', () => {
  it('defaults to the margin of the comparison and stays within bounds', () => {
    const def = SETTING_DEFS.find(d => d.id === 'tradeMinEur')!;
    expect(def).toMatchObject({ group: 'plan', def: TRADE_MIN_EUR });
    expect(readPlanSettings({}).values.tradeMinEur).toBe(TRADE_MIN_EUR);
    const set = readPlanSettings({ tradeMinEur: 0.1 });
    expect(set.values.tradeMinEur).toBe(0.1);
    expect(set.changed).toEqual(['tradeMinEur']);
    const bad = readPlanSettings({ tradeMinEur: 0 });
    expect(bad.values.tradeMinEur).toBe(TRADE_MIN_EUR);
    expect(bad.notes).toHaveLength(1);
  });

  it('the days of the comparison stay valid with the default', () => {
    const c = PLAN_B_CONFIG;
    const m = {
      ...c.battery,
      reserveSoc: c.noodSoc,
      coldC: 10,
      coldW: 1600,
      chgTop: [],
    };
    const k = strategyKey(m, c, 800, null);
    expect(strategyKey(m, c, 800, null, TRADE_MIN_EUR)).toBe(k);
    expect(strategyKey(m, c, 800, null, 0.1)).toBe(`${k}|0.1`);
  });
});
