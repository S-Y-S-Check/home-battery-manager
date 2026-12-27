import {
  decideExec,
  fastCheck,
  startActionOf,
  type ExecConfig,
  type ExecPlan,
  type ExecResult,
  type ExecState,
  type ExecWhy,
  type FastRecord,
} from './exec';
import { guardCheck, type GuardState } from './guard';
import { plainGuardIn } from './live-text';
import { inPlain, type TextLang } from './text-lang';
import { pricesRanOut, type PlanAction, type PlanResult } from './planner';

/**
 * Phase C, step 1 (0.3.9): the execution "on paper".
 * Every plan run the app decides what it would write to the battery, with
 * the rules of ems-exec v1.7 (`exec.ts`), and writes nothing. It keeps its
 * own virtual battery: the mode and setpoint the battery would have if the
 * app steered, so that "what would be written" follows the app's own
 * decisions and not the scripts'. The meters (grid, socket, DC solar) are
 * the real ones; safety net 3 only looks when the real battery is in
 * `device` too.
 *
 * Differences with the script on purpose:
 *  - The main switch "EMS" is the script's; on paper the app acts as if it
 *    were on.
 *  - The minute check runs at each plan run (every 5 min), not every
 *    minute; per minute comes with real steering.
 *  - The state lives in memory: after a restart the first run starts afresh
 *    (as the script after its globals were cleared).
 *
 * Each run is stored (context `ems:exec`, key `run`) as a small record, so
 * the Plan tab can set it against what the battery really did (0.4.19:
 * from the meters), quarter by quarter.
 *
 * The guard (`guard.ts`, ems-guard v2.3) runs after each decision, on the
 * virtual battery: only its checks of the plan, the battery data and the
 * steering itself; how the real battery follows (mode, socket, meter) is
 * checked once the app steers. When the shadow run fails there is no plan:
 * the run on paper then shows the safe state, as the script would.
 */

export const EXEC_SOURCE = 'ems:exec';
export const EXEC_RUN_KEY = 'run';

/** One run on paper, as stored. */
export interface PaperRecord {
  /** Quarter start (epoch s). */
  q: number;
  /** The plan's action in this quarter, '-' when none. */
  a: string;
  /** Decided mode: D = device (self-consumption), H = Homey control. */
  m: 'D' | 'H';
  /** Setpoint (W) under Homey control, else 0. */
  sp: number;
  why: ExecWhy;
  /** The writes it would make now, joined with " → ". */
  w?: string;
  /** Expected grid current (A) under Homey control. */
  i?: number;
  /** Setpoint with solar capture (only logged). */
  z?: number;
  /** Safety net 3: C/E seen (with the run count), C!/E! = hold begins, Z = holding. */
  vg?: string;
  /** Minute check: expected grid power (W) when it tripped. */
  f?: number;
  /** "vol houden" or "volgend kwartier als maat". */
  how?: string;
  soc?: number | null;
  /** The guard's first problem, when it sees one. */
  gp?: string;
  /** The guard would fall back to self-consumption now. */
  gt?: 1;
  /** 0.6.7: holding, and storing the sun meanwhile (`sun-hold.ts`). */
  sun?: 1;
  /**
   * 0.3.9 (measuring only): the second execution on paper, whose
   * plan starts from what its own battery is doing (so a switch in the
   * first quarter costs the switch penalty too): mode, setpoint, and 1
   * when it would write.
   */
  hm?: 'D' | 'H';
  hs?: number;
  hx?: 1;
}

export interface PaperInput {
  nowMs: number;
  /** null: the shadow run failed (no plan this time). */
  plan: PlanResult | null;
  /** The real battery now. */
  battery: {
    mode: string | null;
    targetPower: number | null;
    soc: number | null;
    dataAgeS: number | null;
  } | null;
  p1W: number | null;
  socketW: number | null;
  pvW: number | null;
  /**
   * Review: a grid reading exactly the same as at the last run is
   * no observation for safety net 3 (as `LiveRunInput.skipSameP1`).
   */
  skipSameP1?: boolean;
  /** 0.7.2: nor the last number of a meter that is silent (`LiveRunInput`). */
  oldP1?: boolean;
  /** 0.7.2: the solar panels of the house, for one with three phases (W). */
  roofW?: number | null;
  /** 0.6.7: the language of the guard's line (`gp`); Dutch without it. */
  lang?: TextLang;
}

/** The app's plan in the form the execution reads. */
export function execPlanOf(plan: PlanResult, createdMs: number): ExecPlan {
  return {
    createdMs,
    socPct: plan.inp.soc,
    safe: plan.safe,
    rows: plan.rows.map(r => ({
      t: r.t,
      a: r.a,
      x: r.x,
      soc: r.soc,
      dw: r.dw,
      ...(r.w !== undefined ? { w: r.w } : {}),
      ...(r.tr ? { tr: r.tr } : {}), // 0.5.0: a sale to the grid
    })),
  };
}

export class PaperExec {
  private state: ExecState | null = null;
  private fast: FastRecord | null = null;
  private vbat: { mode: string; tp: number } | null = null;
  private guard: GuardState | null = null;
  private lastSoc: number | null = null;
  /** Review: the grid reading of the last run (W). */
  private lastP1: number | null = null;

  constructor(private config: ExecConfig) {}

  setConfig(config: ExecConfig): void {
    this.config = config;
  }

  /** The last decision (for the page), or null before the first run. */
  last(): ExecState | null {
    return this.state;
  }

  /**
   * 0.4.27: the plan action the virtual battery is doing now: the
   * next plan starts from it (`startActionOf`).
   */
  currentAction(
    socPct: number | null,
    maxSocPct = 100
  ): PlanAction | undefined {
    return startActionOf(this.state, socPct, maxSocPct);
  }

  /**
   * A run without a plan (the shadow run failed): the last known battery,
   * its data of unknown age, no meters. The script would go to the safe
   * state.
   */
  runWithoutPlan(
    nowMs: number,
    lang?: TextLang
  ): {
    result: ExecResult;
    record: PaperRecord;
  } | null {
    if (this.vbat === null) return null;
    return this.run({
      nowMs,
      plan: null,
      battery: {
        mode: this.vbat.mode,
        targetPower: this.vbat.tp,
        soc: this.lastSoc,
        dataAgeS: null,
      },
      p1W: null,
      socketW: null,
      pvW: null,
      ...(lang ? { lang } : {}),
    });
  }

  run(input: PaperInput): { result: ExecResult; record: PaperRecord } {
    const real = input.battery;
    if (real !== null && real.soc !== null) this.lastSoc = real.soc;
    // The virtual battery starts where the real one is.
    if (this.vbat === null && real !== null) {
      this.vbat = {
        mode: real.mode ?? 'device',
        tp: Number.isFinite(Number(real.targetPower))
          ? Number(real.targetPower)
          : 0,
      };
    }
    const vb = this.vbat;
    const battery =
      real === null || vb === null
        ? null
        : {
            mode: vb.mode,
            targetPower: vb.tp,
            soc: real.soc,
            dataAgeS: real.dataAgeS,
          };
    // The minute check, here once per plan run.
    const fc = fastCheck(
      {
        nowMs: input.nowMs,
        p1W: input.p1W,
        socketW: input.socketW,
        ...(input.roofW === undefined ? {} : { roofW: input.roofW }),
        emsOn: true,
        mode: battery ? battery.mode : null,
      },
      this.state,
      this.fast,
      this.config
    );
    this.fast = fc.fast;
    if (fc.writes.length > 0 && vb) {
      vb.mode = 'device';
      vb.tp = 0;
      if (battery) {
        battery.mode = 'device';
        battery.targetPower = 0;
      }
    }
    // Review: the same grid reading as at the last run proves
    // nothing for safety net 3 (`skipSameP1`).
    const p1 =
      input.p1W !== null && Number.isFinite(input.p1W) ? input.p1W : null;
    const same =
      input.oldP1 === true ||
      (input.skipSameP1 === true && p1 !== null && p1 === this.lastP1);
    this.lastP1 = p1;
    const result = decideExec(
      {
        nowMs: input.nowMs,
        plan: input.plan ? execPlanOf(input.plan, input.nowMs) : null,
        battery,
        p1W: input.p1W,
        socketW: input.socketW,
        pvW: input.pvW,
        ...(input.roofW === undefined ? {} : { roofW: input.roofW }),
        emsOn: true,
        store: true,
        fast: this.fast,
        observe: real?.mode === 'device' && !same,
      },
      this.state,
      this.config
    );
    this.state = result.state;
    // The writes always land on the virtual battery.
    if (vb && result.writes.length > 0) {
      if (result.state.mode === 'homey') {
        vb.mode = 'homey';
        vb.tp = result.state.sp;
      } else {
        vb.mode = result.state.mode;
        vb.tp = 0;
      }
    }
    // The guard, after the steering, on the virtual battery.
    const g = guardCheck(
      {
        nowMs: input.nowMs,
        exec: result.state,
        plan: input.plan
          ? {
              createdMs: input.nowMs,
              safe: input.plan.safe && !pricesRanOut(input.plan), // as Live
              reason: input.plan.reason,
            }
          : null,
        battery:
          battery === null || vb === null
            ? null
            : { mode: vb.mode, soc: battery.soc, dataAgeS: battery.dataAgeS },
        emsOn: true,
        p1W: input.p1W,
        socketW: input.socketW,
        checkBattery: false,
        timeZone: this.config.timeZone,
      },
      this.guard
    );
    this.guard = g.state;
    const q0 = input.nowMs - (input.nowMs % 900_000);
    const row = input.plan?.rows.find(r => r.t === q0);
    const s = result.state;
    const vgTag =
      result.vgNew && result.vgDir
        ? `${result.vgDir}!`
        : s.why === 'Z'
          ? 'Z'
          : result.vgDir
            ? `${result.vgDir}${s.vg?.n ?? 1}`
            : '';
    const record: PaperRecord = {
      q: Math.floor(q0 / 1000),
      a: row ? row.a : '-',
      m: s.mode === 'homey' ? 'H' : 'D',
      sp: s.mode === 'homey' ? s.sp : 0,
      why: s.why ?? 'H',
      ...(result.writes.length > 0 ? { w: result.writes.join(' → ') } : {}),
      ...(result.iEst !== null ? { i: result.iEst } : {}),
      ...(result.spZ !== null ? { z: result.spZ } : {}),
      ...(vgTag ? { vg: vgTag } : {}),
      ...(fc.result === 'overload' && fc.est !== null ? { f: fc.est } : {}),
      ...(result.want && result.want.how && result.want.how !== 'dit kwartier'
        ? { how: result.want.how }
        : {}),
      soc: real?.soc ?? null,
      ...(g.problems.length > 0
        ? {
            // 0.6.10: kept in the database, so in the plain tone.
            gp: inPlain(() => plainGuardIn(g.problems[0]!, input.lang ?? 'nl')),
          }
        : {}),
      ...(g.trip ? { gt: 1 as const } : {}),
    };
    return { result, record };
  }
}

/**
 * 0.5.0: what a run says (`how`) while it sells to the grid
 * (exec.ts `saleFor`). The record keeps no `tr`; this text is how it knows.
 */
export const SALE_HOW = 'verkopen (handelen)';

/**
 * Every `how` a run writes in a quarter the plan sells in (row `tr`):
 * selling, or not (yet) at the reserve, an unknown or a hanging charge
 * (exec.ts `saleFor`, live.ts). A test checks the list against both.
 */
export const TRADE_HOWS: readonly string[] = [
  SALE_HOW,
  'reserve bereikt (handelen)',
  'lading onbekend (handelen)',
  'lading staat stil (handelen)',
];

/** The run sells to the grid now. */
export function sellsNow(r: Pick<PaperRecord, 'm' | 'sp' | 'how'>): boolean {
  return (
    r.m === 'H' && typeof r.sp === 'number' && r.sp < 0 && r.how === SALE_HOW
  );
}

/**
 * The plan sells in the quarter of this run (a `D<watt>` row with `tr`),
 * whatever the run did then. Records from before 0.5.0 never do.
 */
export function planSells(r: Pick<PaperRecord, 'a' | 'how'>): boolean {
  return (
    /^D\d+$/.test(String(r.a)) &&
    typeof r.how === 'string' &&
    TRADE_HOWS.includes(r.how)
  );
}

/** A sale in the words of the comparison (as the widgets: view.ts). */
export function saleText(w: number): string {
  return `verkopen aan het net (${Math.round(Math.abs(w))} W)`;
}

/** A stored record as a category and words (for the comparison). */
export function paperText(r: PaperRecord): {
  category: 'SELF' | 'HOLD' | 'CHARGE' | 'OTHER';
  text: string;
  w: number;
} {
  if (r.m === 'D') return { category: 'SELF', text: 'zelfconsumptie', w: 0 };
  // 0.4.1: discharging at a power (weekly schedule). 0.5.0: a sale
  // to the grid in its own words; the same kind for the counts.
  if (r.sp < 0) {
    return {
      category: 'OTHER',
      text: sellsNow(r) ? saleText(r.sp) : `ontladen ${-r.sp} W`,
      w: r.sp,
    };
  }
  if (r.sp > 0) {
    return { category: 'CHARGE', text: `laden ${r.sp} W`, w: r.sp };
  }
  return { category: 'HOLD', text: 'bewaren', w: 0 };
}
