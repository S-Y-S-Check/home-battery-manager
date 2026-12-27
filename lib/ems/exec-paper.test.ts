import { describe, expect, it } from 'vitest';
import type { ContextRow } from '../db/types';
import type { Action } from './evaluate';
import { EXEC_CONFIG } from './exec';
import {
  execPlanOf,
  PaperExec,
  paperText,
  type PaperRecord,
} from './exec-paper';
import type { PlanResult } from './planner';
import { comparePaper } from './shadow-report';

const AMS = 'Europe/Amsterdam';
const Q = 900_000;
const q0 = Date.parse('2026-12-09T14:00:00Z'); // 15:00 local

/** A plan from q with these actions and SoC per quarter (2 decimals). */
function plan(from: number, acts: string[], soc: number[], soc0: number) {
  return {
    safe: false,
    reason: null,
    start: from,
    n: acts.length,
    rows: acts.map((a, i) => ({
      t: from + i * Q,
      a,
      x: /^G/.test(a) ? Number(a.slice(1)) : 0,
      soc: soc[i]!,
      p: 0.3,
      rw: 0,
      dw: 0,
    })),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: soc0, socAgeS: 5, houseNow: 300 },
  } as unknown as PlanResult;
}

const bat = (mode: string, tp = 0, soc = 40) => ({
  mode,
  targetPower: tp,
  soc,
  dataAgeS: 5,
});

describe('PaperExec', () => {
  it('follows its own decisions on a virtual battery, not the scripts', () => {
    const p = new PaperExec({ ...EXEC_CONFIG, liveNotBefore: 0 });
    const g = plan(q0, ['G1200', 'G1200'], [43.79, 47.58], 40);
    const r1 = p.run({
      nowMs: q0 + 90_000,
      plan: g,
      battery: bat('device'),
      p1W: 300,
      socketW: 37,
      pvW: 0,
    });
    expect(r1.record.m).toBe('H');
    expect(r1.record.why).toBe('Q');
    expect(r1.record.w).toBe(`target_power ${r1.record.sp} W → modus homey`);
    // 5 min later the scripts still hold the battery in device: the app's
    // own battery is already under Homey control, so at most a new setpoint
    // (the new plan starts from 41 % with 10 min left), never the mode.
    const r2 = p.run({
      nowMs: q0 + 390_000,
      plan: plan(q0, ['G1200', 'G1200'], [43.79, 47.58], 41),
      battery: bat('device', 0, 41),
      p1W: 300,
      socketW: 37,
      pvW: 0,
    });
    expect(r2.record.m).toBe('H');
    expect(r2.record.why).toBe('U');
    expect(r2.record.w).toBe(`target_power ${r2.record.sp} W`);
    // The same plan once more: nothing to write.
    const r3 = p.run({
      nowMs: q0 + 400_000,
      plan: plan(q0, ['G1200', 'G1200'], [43.79, 47.58], 41),
      battery: bat('device', 0, 41),
      p1W: 300,
      socketW: 37,
      pvW: 0,
    });
    expect(r3.record.w).toBeUndefined();
    // Someone else switching the real battery is no reason (X) on paper.
    expect(r2.record.why).not.toBe('X');
  });

  it('looks for a self-charging battery only when the real one is in device', () => {
    const run = (realMode: string) => {
      const p = new PaperExec({ ...EXEC_CONFIG, liveNotBefore: 0 });
      const self = plan(q0, ['SELF', 'SELF', 'SELF'], [40, 40, 40], 40);
      const out: PaperRecord[] = [];
      for (let k = 0; k < 3; k++) {
        out.push(
          p.run({
            nowMs: q0 + 90_000 + k * 300_000,
            plan: self,
            battery: bat(realMode),
            p1W: 2300,
            socketW: 2000,
            pvW: 0,
          }).record
        );
      }
      return out;
    };
    // Real battery in device, charging 2 000 W itself: net 3 after 2 runs.
    const dev = run('device');
    expect(dev.map(r => r.why)).toEqual(['Q', 'H', 'Z']);
    expect(dev[1]!.vg).toBe('C1');
    expect(dev[2]!.vg).toBe('C!'); // the hold begins (script: log field 20)
    expect(dev[2]!.m).toBe('H');
    // Real battery under Homey control (the scripts charge it): no net 3.
    const homey = run('homey');
    expect(homey.map(r => r.why)).toEqual(['Q', 'H', 'H']);
    expect(homey.every(r => r.vg === undefined)).toBe(true);
  });

  it('trips the minute check at a plan run and keeps device for the quarter', () => {
    const p = new PaperExec({ ...EXEC_CONFIG, liveNotBefore: 0 });
    const g = plan(q0, ['G2400', 'G2400'], [47.6, 55.2], 40);
    const r1 = p.run({
      nowMs: q0 + 90_000,
      plan: g,
      battery: bat('device'),
      p1W: 300,
      socketW: 37,
      pvW: 0,
    });
    expect(r1.record.m).toBe('H');
    // House − roof 5 000 W + 2 400 W + 37 W ≥ 7 245 W.
    const r2 = p.run({
      nowMs: q0 + 390_000,
      plan: g,
      battery: bat('device'),
      p1W: 5000 + 2438,
      socketW: 2438,
      pvW: 0,
    });
    expect(r2.record.f).toBe(7437);
    expect(r2.record.why).toBe('F');
    expect(r2.record.m).toBe('D');
  });

  it('without a plan shows the safe state, and the guard names why', () => {
    const p = new PaperExec({ ...EXEC_CONFIG, liveNotBefore: 0 });
    expect(p.runWithoutPlan(q0)).toBeNull(); // nothing known yet
    const g = plan(q0, ['G1200', 'G1200'], [43.79, 47.58], 40);
    const ok = p.run({
      nowMs: q0 + 90_000,
      plan: g,
      battery: bat('device'),
      p1W: 300,
      socketW: 37,
      pvW: 0,
    });
    expect(ok.record.gp).toBeUndefined();
    const out = p.runWithoutPlan(q0 + 390_000)!;
    expect(out.record).toMatchObject({
      a: '-',
      m: 'D',
      why: 'S',
      w: 'modus device → target_power 0 W',
      gp: 'er is geen plan',
    });
    // After the switch to device the guard has nothing to fall back from.
    expect(out.record.gt).toBeUndefined();
  });

  it('0.4.27: hands on what the group leaves in a quarter', () => {
    const row = { t: 0, a: 'G2400', x: 2400, soc: 41, p: 0.2, rw: 0, dw: 0 };
    const plan = {
      inp: { soc: 40 },
      safe: false,
      rows: [{ ...row, w: 0 }, row],
    };
    const rows = execPlanOf(plan as unknown as PlanResult, 0).rows;
    expect(rows.map(r => r.w)).toEqual([0, undefined]);
  });

  it('puts records in words', () => {
    const base = { q: 0, a: 'G1200', why: 'Q' as const };
    expect(paperText({ ...base, m: 'D', sp: 0 })).toEqual({
      category: 'SELF',
      text: 'zelfconsumptie',
      w: 0,
    });
    expect(paperText({ ...base, m: 'H', sp: 0 }).category).toBe('HOLD');
    expect(paperText({ ...base, m: 'H', sp: 1840 })).toEqual({
      category: 'CHARGE',
      text: 'laden 1840 W',
      w: 1840,
    });
  });
});

describe('comparePaper', () => {
  const qs = q0 / 1000;
  const row = (ts: number, r: Partial<PaperRecord>): ContextRow => ({
    ts,
    source: 'ems:exec',
    key: 'run',
    value: JSON.stringify({
      q: ts - (ts % 900),
      a: 'SELF',
      m: 'D',
      sp: 0,
      why: 'Q',
      ...r,
    }),
  });

  it('sets the first run of each quarter against what the battery did (0.4.19)', () => {
    const rows = [
      row(qs + 90, { m: 'H', sp: 2400, a: 'G2400', w: 'x' }),
      row(qs + 390, { m: 'D', why: 'V' }), // later in the quarter: not compared
      row(qs + 990, { m: 'H', sp: 1500, a: 'G2400', w: 'x' }),
      row(qs + 1890, { m: 'H', sp: 0, a: 'HOLD', why: 'O' }),
      row(qs + 2790, { m: 'D', why: 'F' }),
    ];
    // What the battery did per quarter (from the meters).
    const did = new Map<number, Action>([
      [qs, { kind: 'CHARGE', w: 2380 }],
      [qs + 900, { kind: 'CHARGE', w: 2400 }],
      [qs + 1800, { kind: 'SELF' }],
      [qs + 2700, { kind: 'SELF' }],
    ]);
    const [d] = comparePaper(rows, did, AMS);
    expect(d!.date).toBe('2026-12-09');
    expect(d!.quarters).toBe(4);
    expect(d!.same).toBe(3); // charge, charge, (hold ≠ self), self
    expect(d!.sameW).toBe(2); // 1 500 W against 2 400 W differs
    expect(d!.appWriteRuns).toBe(2);
    expect(d!.nets).toEqual({ O: 1, F: 1, Z: 0 });
    // App: 2400 → 1500 → hold → self = 3 changes; the battery: 2380 → 2400
    // (same within 100 W) → self → self = 1 change.
    expect(d!.appChanges).toBe(3);
    expect(d!.actualChanges).toBe(1);
    // 0.4.27: the stands over all runs, also within a quarter:
    // charge → self → charge → hold → self = 4; the battery charge → self.
    expect(d!.appSwitches).toBe(4);
    expect(d!.actualSwitches).toBe(1);
    expect(d!.differences.map(x => `${x.hm} ${x.app} / ${x.done}`)).toEqual([
      '15:15 laden 1500 W / laden 2400 W',
      '15:30 bewaren / zelfconsumptie',
    ]);
  });

  it('0.4.27: sees a switch there and back within one quarter', () => {
    const rows = [
      row(qs + 90, { m: 'H', sp: 0, a: 'HOLD' }),
      row(qs + 390, { m: 'D', why: 'V' }),
      row(qs + 990, { m: 'H', sp: 0, a: 'HOLD' }),
    ];
    const did = new Map<number, Action>([
      [qs, { kind: 'HOLD' }],
      [qs + 900, { kind: 'HOLD' }],
    ]);
    const [d] = comparePaper(rows, did, AMS);
    expect(d).toMatchObject({
      appSwitches: 2,
      appChanges: 0,
      actualSwitches: 0,
    });
  });

  it('skips quarters without a measurement and broken rows', () => {
    const rows = [
      row(qs + 90, {}),
      { ts: qs + 990, source: 'ems:exec', key: 'run', value: '{' },
    ];
    expect(comparePaper(rows, new Map(), AMS)).toEqual([]);
  });
});
