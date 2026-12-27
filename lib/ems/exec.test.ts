import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  decideExec,
  EXEC_CONFIG,
  EXEC_SCRIPT_VERSION,
  fastCheck,
  startActionOf,
  type ExecInput,
  type ExecState,
  type FastRecord,
} from './exec';

// Equality test (phase C step 1): the earlier Homey script ems-exec ran on
// these inputs (synthetic: random plans, meters, interventions, self-charging
// batteries, heavy loads) with a battery that follows every write; its state
// after each plan run and its planned writes are stored with them. See the
// fixture's header for the script version and its sha256.
interface Fixture {
  version: string;
  sha256: string;
  cases: Array<{
    label: string;
    in: Omit<ExecInput, 'store'> & { prev: ExecState | null };
    out: {
      state: (ExecState & { wr: { ok: unknown } }) | null;
      writes: string[];
      iEst: number | null;
      spZ: number | null;
      chg: string;
    };
  }>;
  fast: Array<{
    label: string;
    in: {
      nowMs: number;
      state: ExecState;
      fast: FastRecord | null;
      p1W: number;
      socketW: number;
      emsOn: boolean;
      mode: string | null;
    };
    out: { fast: FastRecord | null; ret: string; mode: string; tp: number };
  }>;
}

const fixture = JSON.parse(
  readFileSync(join(__dirname, '../../test/fixtures/ems-exec.json'), 'utf8')
) as Fixture;

/** The fields the decision owns (timeline and write bookkeeping left out). */
function decided(s: ExecState) {
  return {
    src: s.src,
    q: s.q,
    mode: s.mode,
    sp: s.sp,
    a: s.a,
    why: s.why,
    live: s.live,
    ok: s.wr?.ok,
    capQ: s.capQ,
    cap: s.cap,
    blkQ: s.blkQ,
    vg: s.vg,
  };
}

describe('ems-exec equality (fixture)', () => {
  it('is generated from the version this port follows', () => {
    expect(fixture.version).toBe(`v${EXEC_SCRIPT_VERSION}`);
    expect(fixture.cases.length).toBeGreaterThan(1000);
    const whys = new Set(fixture.cases.map(c => c.out.state?.why));
    for (const w of ['Q', 'H', 'U', 'V', 'W', 'S', 'D', 'O', 'F', 'X', 'Z']) {
      expect(whys.has(w as ExecState['why'])).toBe(true);
    }
  });

  it('decides as the script in every plan run', () => {
    const failures: string[] = [];
    for (const [k, c] of fixture.cases.entries()) {
      const r = decideExec({ ...c.in, store: true }, c.in.prev);
      const want = c.out.state;
      if (want === null) {
        failures.push(`#${k}: script kept no state`);
        continue;
      }
      const a = JSON.stringify(decided(r.state));
      const b = JSON.stringify(decided(want));
      const same =
        a === b &&
        JSON.stringify(r.writes) === JSON.stringify(c.out.writes) &&
        r.iEst === c.out.iEst &&
        r.spZ === c.out.spZ &&
        r.chg === c.out.chg;
      if (!same && failures.length < 5) {
        failures.push(
          `#${k} (${c.label}): ${a} ≠ ${b}; writes ${JSON.stringify(r.writes)} ≠ ${JSON.stringify(c.out.writes)}; iEst ${r.iEst}/${c.out.iEst}; spZ ${r.spZ}/${c.out.spZ}; chg ${r.chg}/${c.out.chg}`
        );
      }
    }
    expect(failures).toEqual([]);
  });

  it('checks overload every minute as the script', () => {
    const failures: string[] = [];
    for (const [k, c] of fixture.fast.entries()) {
      const r = fastCheck(
        {
          nowMs: c.in.nowMs,
          p1W: c.in.p1W,
          socketW: c.in.socketW,
          emsOn: c.in.emsOn,
          mode: c.in.mode,
        },
        c.in.state,
        c.in.fast
      );
      const ret = c.out.ret;
      const result = /geen laadopdracht/.test(ret)
        ? 'none'
        : /al afgehandeld/.test(ret)
          ? 'done'
          : /meting ontbreekt/.test(ret)
            ? 'missing'
            : /^snel: ok/.test(ret)
              ? 'ok'
              : 'overload';
      const same =
        r.result === result &&
        JSON.stringify(r.fast) === JSON.stringify(c.out.fast) &&
        // The battery: switched to device by the check, or untouched.
        (r.writes.length > 0
          ? c.out.mode === 'device' && c.out.tp === 0
          : true);
      if (!same && failures.length < 5) {
        failures.push(
          `#${k}: ${r.result}/${result} ${JSON.stringify(r.fast)} ≠ ${JSON.stringify(c.out.fast)}`
        );
      }
    }
    expect(failures).toEqual([]);
  });
});

describe('decideExec by hand', () => {
  const Q = 15 * 60 * 1000;
  const q0 = Date.parse('2026-12-09T14:00:00Z'); // 15:00 local
  const plan = (a: string, soc: number[], createdMs: number) => ({
    createdMs,
    socPct: 40,
    safe: false,
    rows: soc.map((s, i) => ({
      t: q0 + i * Q,
      a: i === 0 ? a : 'SELF',
      x: /^G/.test(a) && i === 0 ? Number(a.slice(1)) : 0,
      soc: s,
      dw: 0,
    })),
  });
  const base = (over: Partial<ExecInput> = {}): ExecInput => ({
    nowMs: q0 + 60_000,
    plan: plan('G2400', [47.6, 47.6], q0 + 30_000),
    battery: { mode: 'device', targetPower: 0, soc: 40, dataAgeS: 5 },
    p1W: 300,
    socketW: 0,
    pvW: 0,
    emsOn: true,
    store: true,
    fast: null,
    ...over,
  });

  it('charges at the rise of the charge in this quarter', () => {
    const r = decideExec(base(), null);
    expect(r.state.mode).toBe('homey');
    expect(r.state.why).toBe('Q');
    // 0.076 × 7.2 kWh in 14.5 min ÷ 0.91 → ± 2 490 W, capped at 2 400 W.
    expect(r.state.sp).toBe(2400);
    expect(r.writes).toEqual(['target_power 2400 W', 'modus homey']);
  });

  it('keeps device when the battery data are old', () => {
    const r = decideExec(
      base({
        battery: { mode: 'device', targetPower: 0, soc: 40, dataAgeS: 300 },
      }),
      null
    );
    expect(r.state.why).toBe('D');
    expect(r.state.mode).toBe('device');
    expect(r.writes).toEqual([]);
  });

  it('waits for the next quarter before steering heavier', () => {
    const first = decideExec(
      base({ plan: plan('SELF', [40, 40], q0 + 30_000) }),
      null
    );
    expect(first.state.mode).toBe('device');
    const later = decideExec(
      base({
        nowMs: q0 + 6 * 60_000,
        plan: plan('G1200', [43, 43], q0 + 5 * 60_000),
      }),
      first.state
    );
    expect(later.state.why).toBe('W');
    expect(later.state.mode).toBe('device');
  });

  it('lowers the setpoint at 31.5 A expected', () => {
    // house − roof 5 000 W + 2 400 W + 37 W = 7 437 W ≈ 32.3 A.
    const r = decideExec(base({ p1W: 5000, socketW: 0 }), null);
    expect(r.state.why).toBe('O');
    expect(r.iEst).toBe(32.3);
    expect(r.state.sp).toBe(2400 - 1000);
    expect(r.state.capQ).toBe(q0);
  });

  it('0.4.1: discharges at the power of the schedule (D800)', () => {
    const p = plan('D800', [38, 38], q0 + 30_000);
    p.rows[0]!.x = -800;
    const r = decideExec(base({ plan: p }), null);
    expect(r.state).toMatchObject({ mode: 'homey', sp: -800, why: 'Q' });
    expect(r.writes).toEqual(['target_power -800 W', 'modus homey']);
    // Full battery: no "keep full" for a discharge.
    const full = decideExec(
      base({
        plan: p,
        battery: { mode: 'device', targetPower: 0, soc: 99, dataAgeS: 5 },
      }),
      null
    );
    expect(full.state.sp).toBe(-800);
  });

  it('0.4.27: a quarter the group holds back keeps its power to the end', () => {
    // 1 100 W now (the washing machine heats), 2 400 W from 15:15 on.
    const held = (createdMs: number, w?: number) => {
      const h = (q0 + Q - createdMs) / 3_600_000;
      const soc0 =
        Math.round((40 + ((1.1 * h * 0.91) / 7.2) * 100) * 100) / 100;
      const p = plan('G2400', [soc0, soc0 + 7.58], createdMs);
      p.rows[1] = { ...p.rows[0]!, ...p.rows[1]!, a: 'G2400', x: 2400 };
      return {
        ...p,
        rows: p.rows.map((r, i) =>
          i === 0 && w !== undefined ? { ...r, w } : r
        ),
      };
    };
    const at = (min: number, w?: number) =>
      decideExec(
        base({
          nowMs: q0 + min * 60_000 + 30_000,
          plan: held(q0 + min * 60_000, w),
        }),
        null
      ).state.sp;
    expect([1, 6, 11].map(m => at(m, 1100))).toEqual([1100, 1100, 1100]);
    // Without a cap: the next quarter as the measure, as the script.
    expect(at(11)).toBe(2400);
  });

  it('0.4.27: keeping it full stays under the cap of the group too', () => {
    const p = plan('G2400', [97, 97], q0 + 30_000);
    const battery = { mode: 'device', targetPower: 0, soc: 97, dataAgeS: 5 };
    expect(decideExec(base({ plan: p, battery }), null).state.sp).toBe(2400);
    const rows = p.rows.map((r, i) => (i === 0 ? { ...r, w: 0 } : r));
    expect(
      decideExec(base({ plan: { ...p, rows }, battery }), null).state.sp
    ).toBe(0);
  });

  it('uses the configured maximum charge power', () => {
    const r = decideExec(base(), null, { ...EXEC_CONFIG, spMaxW: 1800 });
    expect(r.state.sp).toBe(1800);
  });
});

// 0.4.27: what the last decision stands for, as the plan's start.
describe('startActionOf', () => {
  const s = (a: string, sp: number, over: Partial<ExecState> = {}) =>
    ({ mode: 'homey', sp, a, q: 0, ...over }) as ExecState;

  it('nothing known yet: no start action', () => {
    expect(startActionOf(null, 40)).toBeUndefined();
  });

  it('self-consumption, for whatever reason, is SELF', () => {
    expect(startActionOf(s('G1200', 0, { mode: 'device', why: 'F' }), 40)).toBe(
      'SELF'
    );
    expect(startActionOf(s('SELF', 0, { mode: 'device', why: 'S' }), 40)).toBe(
      'SELF'
    );
    expect(startActionOf(s('SELF', 0, { why: 'Z' }), 40)).toBe('SELF');
  });

  it('holding, charging and discharging as decided, not as the setpoint', () => {
    expect(startActionOf(s('HOLD', 0), 40)).toBe('HOLD');
    expect(startActionOf(s('G1800', 1640), 40)).toBe('G1800');
    expect(startActionOf(s('G2400', 0, { why: 'O' }), 40)).toBe('G2400');
    expect(startActionOf(s('G1000', 1000), 40)).toBe('G1200');
    expect(startActionOf(s('D800', -800), 40)).toBe('D800');
  });

  it('charging a full battery counts as holding', () => {
    expect(startActionOf(s('G2400', 2400), 98)).toBe('G2400');
    // At 99 % the battery still takes the last percent.
    expect(startActionOf(s('G2400', 2400), 99)).toBe('G2400');
    expect(startActionOf(s('G2400', 2400), 100)).toBe('HOLD');
    expect(startActionOf(s('G2400', 2400), 89, 90)).toBe('G2400');
    expect(startActionOf(s('G2400', 2400), 90, 90)).toBe('HOLD');
    expect(startActionOf(s('G2400', 2400), null)).toBe('G2400');
  });
});

describe('0.4.1: discharge within what the battery can deliver', () => {
  it('0.4.27: asks nothing at the discharge limit', () => {
    const q0 = Date.parse('2026-12-09T14:00:00Z');
    const at = (soc: number) =>
      decideExec(
        {
          nowMs: q0 + 60_000,
          plan: {
            createdMs: q0 + 30_000,
            socPct: soc,
            safe: false,
            rows: [{ t: q0, a: 'D800', x: -800, soc, dw: 0 }],
          },
          battery: { mode: 'homey', targetPower: -800, soc, dataAgeS: 5 },
          p1W: 300,
          socketW: 37,
          pvW: 0,
          emsOn: true,
          store: true,
          fast: null,
        },
        null,
        { ...EXEC_CONFIG, disMaxW: 800 }
      );
    expect(at(12).state.sp).toBe(-800);
    expect(at(11).state).toMatchObject({ mode: 'homey', sp: 0, a: 'D800' });
    expect(at(10).want?.how).toBe('ontlaadgrens bereikt');
  });

  it('limits a scheduled discharge to the discharge power', () => {
    const q0 = Date.parse('2026-12-09T14:00:00Z');
    const r = decideExec(
      {
        nowMs: q0 + 60_000,
        plan: {
          createdMs: q0 + 30_000,
          socPct: 60,
          safe: false,
          rows: [{ t: q0, a: 'D2000', x: -2000, soc: 55, dw: 0 }],
        },
        battery: { mode: 'device', targetPower: 0, soc: 60, dataAgeS: 5 },
        p1W: 300,
        socketW: 0,
        pvW: 0,
        emsOn: true,
        store: true,
        fast: null,
      },
      null,
      { ...EXEC_CONFIG, disMaxW: 1100 }
    );
    expect(r.state.sp).toBe(-1100);
  });
});
