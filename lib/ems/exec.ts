import { localTime, type PlanAction } from './planner';

/**
 * The execution of the plan (phase C, step 1, 0.3.9): a port
 * of the decision part of the EMS script ems-exec v1.7 (the owner's
 * earlier Homey script), which stays the source of truth. Per plan run (every 5
 * minutes) it turns the plan's action for the current quarter into a mode
 * and a setpoint for the battery, with the script's rules:
 *
 *  - SELF → mode `device` (the battery follows the meter itself); HOLD →
 *    Homey control at 0 W; G600–G2400 → Homey control at the setpoint the
 *    plan computes for this quarter (from the rise of the charge, minus the
 *    DC solar); from 97 % in a charge quarter the charge step itself, all
 *    the way ("vol houden", v1.5).
 *  - Heavier (self → hold → charge) only at the first run in a new quarter;
 *    lighter at once; the same charge action: a new setpoint from 100 W
 *    difference.
 *  - Safe state (`device`) when the plan is missing, safe, older than
 *    10 min or has no row for this quarter, or the battery data are older
 *    than 120 s.
 *  - Safety net 1: expected grid current ≥ 31.5 A → setpoint down to
 *    ± 28 A, ceiling for the rest of the quarter. Safety net 2 (solar
 *    capture) is only logged, as in the script.
 *  - The minute check ("snel", `fastCheck`): expected grid power ≥ 7 245 W
 *    while charging → `device` until the next quarter.
 *  - Someone else switched the battery to `device` (the hand, the guard
 *    flow) → `device` until the next quarter.
 *  - Safety net 3 (v1.4): the battery charges from or delivers to the grid
 *    by itself while the decision is self-consumption (socket and meter both
 *    ≥ 500 W the same way, two plan runs in a row) → hold until the next
 *    whole hour; at most 6 a day.
 *
 * Not ported (not needed while the app only computes, "on paper"): the
 * writes themselves, their time-outs and error counter, and the timeline
 * texts. The state is the script's `ems.exec.state`, so the equality test
 * (test/fixtures/ems-exec.json, generated from the live script) compares it
 * field by field.
 *
 * Pure: no Homey, no clock, no I/O.
 */

export const EXEC_SCRIPT_VERSION = '1.7';

const Q = 15 * 60 * 1000;
const HR = 60 * 60 * 1000;

export interface ExecConfig {
  /** The battery as the planner models it (kWh, fractions). */
  capKwh: number;
  minSoc: number;
  maxSoc: number;
  etaC: number;
  etaDC: number;
  /** Own consumption of the battery on the socket (W). */
  ownW: number;
  /** Highest charge setpoint (W) = the app's maximum charge power. */
  spMaxW: number;
  /**
   * 0.4.1: highest discharge setpoint (W) for the schedule's "discharge".
   * 0.4.27: the lower of the plan's discharge power and the limit set on the
   * battery device, which would cut the setpoint without a word.
   */
  disMaxW?: number;
  /**
   * 0.5.0: a sale to the grid (strategy "trade", a plan row
   * with `tr`) asks at most this (W): the setting "Vermogen bij handelen",
   * at most the discharge power (`tradeWatts`: no longer a fixed
   * 800 W while the battery shares a group).
   */
  tradeMaxW?: number;
  /**
   * 0.5.0: a sale stops above this charge (%): the backup reserve;
   * the lower limit (`minSoc`) when that is higher.
   */
  tradeFloorPct?: number;
  timeZone: string;
  /** The script's start of live steering; the app passes 0. */
  liveNotBefore: number;
  /**
   * 0.7.2: the main fuse of the house, per phase (A), once the user gave it
   * (`mains.ts`). Absent: the script's 35 A.
   */
  mainA?: number;
  /** 0.7.2: that house has three phases: what the sun hides counts (`roofW`). */
  phases?: 3;
}

/** The script's constants (ems-exec v1.7 header). */
export const EXEC_CONFIG: ExecConfig = {
  capKwh: 7.2,
  minSoc: 0.1,
  maxSoc: 1.0,
  etaC: 0.91,
  etaDC: 0.95,
  ownW: 37,
  spMaxW: 2400,
  timeZone: 'Europe/Amsterdam',
  liveNotBefore: Date.parse('2026-10-31T07:00:00+01:00'),
};

const PLAN_MAX_AGE_MIN = 10;
const DATA_MAX_S = 120;
const SP_MIN_W = 100;
const SP_STEP_W = 100;
const SOC_TOP = 97;
const SP_TOL_W = 10;
const I_MAX_A = 31.5;
const I_BACK_A = 28;
const V_NOM = 230;
export const FAST_W = I_MAX_A * V_NOM; // 7 245 W
/**
 * 0.7.2: the same two for another main fuse: the script's 31.5 A and 28 A are
 * 90 % and 80 % of its 35 A.
 */
const iMaxA = (c: ExecConfig): number =>
  c.mainA === undefined ? I_MAX_A : Math.round(c.mainA * 9) / 10;
const iBackA = (c: ExecConfig): number =>
  c.mainA === undefined ? I_BACK_A : Math.round(c.mainA * 8) / 10;
/** What the minute check allows from the grid (W), for this connection. */
export const fastLimitW = (c: ExecConfig): number => iMaxA(c) * V_NOM;
/**
 * 0.7.2: a grid meter gives the sum of the three phases. Sun that comes in on
 * one of them hides there what the one of the battery carries: with 5 kW of sun
 * the app saw 1.8 kW, and that phase had 29 A over a fuse of 25 A (replayed). So
 * that sun is added again, as if all of it comes in on another phase.
 */
const hiddenW = (c: ExecConfig, roofW: number | null | undefined): number => {
  const w = c.phases === 3 ? numOr(roofW ?? null) : 0;
  return Number.isFinite(w) ? Math.max(0, w) : 0;
};
const EXPORT_W = 150;
const CAPTURE = false;
const VG_W = 500;
const VG_RUNS = 2;
const VG_GAP_MIN = 12;
const VG_SOC_MIN = 20;
const VG_MIN_HOLD_MIN = 15;
const VG_REPEAT_MIN = 30;
export const VG_MAX_DAY = 6;

/** The reasons, as the script's WHY. */
export type ExecWhy =
  | 'Q' // first run in the quarter: the plan taken over
  | 'V' // the plan steers lighter: followed at once
  | 'W' // the plan steers heavier: waits for the next quarter
  | 'U' // setpoint updated (≥ 100 W difference)
  | 'H' // unchanged
  | 'S' // safe state: plan missing, old or safe
  | 'D' // safe state: battery data too old
  | 'O' // safety net 1: overload, setpoint lowered
  | 'F' // minute check: overload measured, device until the next quarter
  | 'X' // someone else switched to device, device until the next quarter
  | 'Z' // safety net 3: the battery charged or delivered by itself
  | 'K' // 0.4.17: the group of the battery: charge power capped
  | 'P' // the user's own limit for the grid (`peak-shave.ts`)
  // Live (`live.ts`) stopped a sale of the strategy trade; never set
  // by the execution here (its results stay those of 0.4.29). Before, such a
  // stop said 'U' (or what the execution had decided), which told nothing.
  | 'R' // the charge is at the sale's stop, just above the reserve
  | 'T'; // the charge read stays the same while the battery sells

export interface ExecPlanRow {
  t: number; // quarter start, ms
  a: string; // SELF, HOLD, G600 … G2400
  x: number; // charge step (W)
  soc: number; // % at the end of the quarter
  dw: number; // DC solar used (W)
  /** 0.4.27: held back by the group in the fuse box to this power (W). */
  w?: number;
  /** 0.5.0: a sale to the grid (strategy "trade"). */
  tr?: 1;
}

export interface ExecPlan {
  createdMs: number;
  /** State of charge (%) the plan started from (`inp.soc`). */
  socPct: number | null;
  safe: boolean;
  rows: readonly ExecPlanRow[];
}

/** Safety net 3's memory (the script's field `vg`). */
export interface ExecVg {
  n?: number;
  dir?: string;
  t?: string;
  until?: number;
  hd?: string;
  hw?: number | null;
  from?: string;
  d?: string;
  k?: number;
  cm?: string;
}

/** The script's `ems.exec.state` (fields the decision reads or writes). */
export interface ExecState {
  v?: string;
  src?: string;
  t?: string;
  q: number | null;
  mode: string;
  sp: number;
  a: string;
  why?: ExecWhy;
  live?: boolean;
  wr?: { t?: string; ok?: unknown; w?: string; ms?: number };
  capQ?: number;
  cap?: number;
  blkQ?: number;
  vg?: ExecVg;
  // Kept as the script keeps them (timeline bookkeeping, not decided here).
  nt?: string;
  nq?: number;
  ns?: unknown;
}

/** The minute check's record (the script's `ems.exec.fast`). */
export interface FastRecord {
  q: number;
  t: string;
  p1: number | null;
  est: number;
  sp: number;
  live: boolean;
  ok: string | null;
  ms?: number;
}

export interface ExecBattery {
  /** target_power_mode: device, self, homey. */
  mode: string | null;
  /** target_power (W). */
  targetPower: number | null;
  /** State of charge (%). */
  soc: number | null;
  /** Age of the battery data (s), from battery_last_update. */
  dataAgeS: number | null;
}

export interface ExecInput {
  nowMs: number;
  plan: ExecPlan | null;
  /** null: the battery cannot be read. */
  battery: ExecBattery | null;
  /** Grid meter (W, + = import). */
  p1W: number | null;
  /** The battery's socket (W, + = charging). */
  socketW: number | null;
  /** DC solar into the battery (W); only for safety net 3 "delivering". */
  pvW: number | null;
  /** 0.7.2: the solar panels of the house (W), for `phases` (`hiddenW`). */
  roofW?: number | null;
  /** The script's main switch "EMS". */
  emsOn: boolean;
  /** A plan run (argument A/B): store and, when live, steer. */
  store: boolean;
  /** The last minute-check record, or null. */
  fast: FastRecord | null;
  /**
   * Extra condition for safety net 3's observation (default true). On
   * paper the app passes "the real battery is in device", because its own
   * battery is a virtual one.
   */
  observe?: boolean;
}

export interface ExecWant {
  a: string;
  mode: 'device' | 'homey';
  w: number;
  how: string;
}

export interface ExecResult {
  state: ExecState;
  /** The writes that would be needed, in the script's words and order. */
  writes: string[];
  /** Expected grid current (A) under Homey control, or null. */
  iEst: number | null;
  /** Setpoint with solar capture (only logged), or null. */
  spZ: number | null;
  /** 'M' mode changed, 'P' setpoint changed, '' none. */
  chg: '' | 'M' | 'P';
  firstInQ: boolean;
  want: ExecWant | null;
  /** Safety net 3 this run: C charges itself, E delivers itself. */
  vgDir: '' | 'C' | 'E';
  vgNew: boolean;
  vgCapHit: boolean;
}

export const rankOf = (a: string): number =>
  a === 'SELF'
    ? 0
    : a === 'HOLD'
      ? 1
      : /^G\d+$/.test(a) || /^D\d+$/.test(a) // 0.4.1: D = discharge (schedule)
        ? 2
        : -1;

const fin = (x: unknown): x is number =>
  typeof x === 'number' && Number.isFinite(x);
const numOr = (v: number | null | undefined): number =>
  v === null || v === undefined ? NaN : Number(v);
const iso = (t: number): string => new Date(t).toISOString();

/** Setpoint (W) the plan's model charges with in row i, or null. */
function spRow(
  plan: ExecPlan,
  i: number,
  frac0: number,
  c: ExecConfig
): number | null {
  const rows = plan.rows;
  const r = rows[i];
  if (!r) return null;
  const eMin = c.capKwh * c.minSoc;
  const eMax = c.capKwh * c.maxSoc;
  const clampE = (e: number): number => Math.max(eMin, Math.min(eMax, e));
  const first = i === 0;
  const h = first ? 0.25 * frac0 : 0.25;
  // As the script: Number(inp.soc), so a missing value counts as 0.
  const eStart = first
    ? clampE((c.capKwh * Number(plan.socPct)) / 100)
    : (c.capKwh * rows[i - 1]!.soc) / 100;
  const eEnd = (c.capKwh * r.soc) / 100;
  const dc = (((Number(r.dw) || 0) * h) / 1000) * c.etaDC;
  const e1 = Math.min(eMax, eStart + dc);
  const chg = Math.max(0, eEnd - e1) / c.etaC;
  return Number.isFinite(chg) ? (chg / h) * 1000 : null;
}

function spFor(
  plan: ExecPlan,
  i: number,
  frac0: number,
  soc: number,
  c: ExecConfig
): { w: number; how: string } {
  const r = plan.rows[i];
  if (!r || rankOf(r.a) !== 2) return { w: 0, how: '' };
  // 0.4.1: a discharge power from the weekly schedule, at most what the
  // battery can deliver (else the guard would see a deviation and fall back).
  if (/^D\d+$/.test(r.a)) {
    const out = Number(r.a.slice(1));
    // 0.5.0: a sale to the grid keeps the reserve (strategy trade).
    if (r.tr === 1) return saleFor(out, soc, c);
    // 0.4.27: at the discharge limit the battery gives nothing: ask nothing
    // then, or the guard sees a battery that does not follow.
    if (Number.isFinite(soc) && soc <= c.minSoc * 100 + 1) {
      return { w: 0, how: 'ontlaadgrens bereikt' };
    }
    return {
      w: -Math.round(
        Math.min(Number.isFinite(out) ? out : 0, c.disMaxW ?? 20000)
      ),
      how: 'ontladen (schema)',
    };
  }
  if (Number.isFinite(soc) && soc >= SOC_TOP) {
    const x = Number(r.x) > 0 ? Number(r.x) : Number(String(r.a).slice(1));
    return {
      w:
        Math.round(
          Math.max(
            0,
            Math.min(
              c.spMaxW,
              Number.isFinite(x) && x > 0 ? x : c.spMaxW,
              r.w ?? Infinity
            )
          ) / 10
        ) * 10,
      how: 'vol houden',
    };
  }
  // 0.4.27: a quarter the group holds back keeps its own power to the end.
  let w = r.w ?? spRow(plan, i, frac0, c);
  let how = 'dit kwartier';
  const next = plan.rows[1];
  if (i === 0 && frac0 < 0.5 && next && next.a === r.a && r.w === undefined) {
    w = spRow(plan, 1, frac0, c);
    how = 'volgend kwartier als maat';
  }
  let ww = Math.max(0, Math.min(c.spMaxW, w || 0));
  if (ww < SP_MIN_W) ww = 0;
  return { w: Math.round(ww / 10) * 10, how };
}

/**
 * 0.5.0: minutes of selling the stop above the reserve keeps in
 * hand: the next plan run comes after 5, one more for a late one, and the
 * battery's charge the run sees may be 2 minutes old (`DATA_MAX_S`; older
 * data stop the steering). Review: in Live the minute check also
 * stops a sale at this charge, and sends a stop the battery did not
 * confirm again a minute later (`LiveSteer.minute`), so a lost stop write
 * costs a minute of this margin, not five (scan in `sale-stop.test.ts`:
 * lowest charge 31.7 % with one lost write, 31.5 % with two, reserve 30 %).
 */
export const TRADE_STOP_MIN = 8;

/**
 * 0.5.0: the charge (%) at or below which a sale stops: the
 * floor (the reserve or the lower limit, the higher), plus 1 as the
 * discharge limit of the schedule (a charge read in whole percents), plus
 * what the sale takes until the next plan run. The plan stops its sales
 * there too (`trade.ts`), so it never plans one the execution refuses.
 */
export function saleStopPct(
  floorPct: number,
  capKwh: number,
  w: number
): number {
  const run = (((w / 1000) * TRADE_STOP_MIN) / 60 / capKwh) * 100;
  return floorPct + 1 + (Number.isFinite(run) && run > 0 ? run : 0);
}

/** The stop of a sale (%) for the execution's configuration. */
export function tradeStopPct(c: ExecConfig, w: number): number {
  return saleStopPct(
    Math.max(c.minSoc * 100, c.tradeFloorPct ?? 0),
    c.capKwh,
    w
  );
}

/**
 * 0.5.0: a quarter the plan sells to the grid in: the fixed
 * discharge of the schedule, at most the plan's power, the discharge power
 * and the trade cap (`tradeMaxW`). Nothing once the charge is near the
 * reserve, or when it is unknown.
 */
function saleFor(
  out: number,
  soc: number,
  c: ExecConfig
): { w: number; how: string } {
  const w = Math.max(
    0,
    Math.min(
      Number.isFinite(out) ? out : 0,
      c.disMaxW ?? 20000,
      c.tradeMaxW ?? 20000
    )
  );
  if (!Number.isFinite(soc)) {
    return { w: 0, how: 'lading onbekend (handelen)' };
  }
  if (soc <= tradeStopPct(c, w)) {
    return { w: 0, how: 'reserve bereikt (handelen)' };
  }
  const sp = Math.round(w);
  return { w: sp > 0 ? -sp : 0, how: 'verkopen (handelen)' };
}

/**
 * 0.4.27: the plan action the last decision stands for, so that the
 * next plan starts from what the battery does now (`PlannerInput.startAction`).
 * Undefined without a decision (after a start of the app): the plan then
 * starts from SELF, as the script's. Self-consumption for whatever reason
 * (plan, safe state, overload) = SELF; a charge the fuse or the group guard
 * cut down to 0 W is still that charge; a power fixed by the weekly schedule
 * counts as the nearest charge step. Charging with a full battery counts as
 * HOLD: else the plan would leave the charge setpoint standing for hours
 * (staying is free), while safety net 1 and the minute check reckon with it.
 */
export function startActionOf(
  s: ExecState | null,
  socPct: number | null,
  maxSocPct = 100
): PlanAction | undefined {
  if (s === null) return undefined;
  if (s.mode !== 'homey') return 'SELF';
  const g = /^G(\d+)$/.exec(s.a);
  if (g === null) return s.a as PlanAction; // HOLD, SELF (safety net 3), D…
  if (socPct !== null && socPct >= maxSocPct) return 'HOLD';
  const w = Math.min(2400, Math.max(600, Math.round(Number(g[1]) / 600) * 600));
  return `G${w}`;
}

const DEFAULT_PREV: ExecState = { mode: 'device', sp: 0, a: 'SELF', q: null };

/** One plan run of ems-exec v1.7: the decision and the state it keeps. */
export function decideExec(
  input: ExecInput,
  prevIn: ExecState | null,
  c: ExecConfig = EXEC_CONFIG
): ExecResult {
  const now = input.nowMs;
  const q0 = now - (now % Q);
  const date = localTime(now, c.timeZone).date;
  const bat = input.battery;
  const modeNow = bat ? bat.mode : null;
  const tpNow = bat ? numOr(bat.targetPower) : NaN;
  const soc = bat ? numOr(bat.soc) : NaN;
  const dataAgeS = bat ? bat.dataAgeS : null;
  const p1 = numOr(input.p1W);
  const sock = numOr(input.socketW);
  const d = Number.isFinite(p1) && Number.isFinite(sock) ? p1 - sock : null;
  const plan = input.plan;
  const planAgeMin = plan ? (now - plan.createdMs) / 60000 : null;
  const rows = plan ? plan.rows : [];
  const idx = rows.findIndex(r => r.t === q0);
  const frac0 = plan ? Math.max(0.05, (q0 + Q - plan.createdMs) / Q) : 1;

  const prev: ExecState = prevIn ?? DEFAULT_PREV;
  const firstInQ = prev.q !== q0;
  let tgt = { mode: prev.mode, sp: prev.sp, a: prev.a };
  if (prev.why === 'Z') tgt = { mode: 'device', sp: 0, a: prev.a };
  let why: ExecWhy = 'H';
  const row = idx >= 0 ? rows[idx]! : null;
  const want: ExecWant | null =
    row && plan
      ? {
          a: row.a,
          mode: rankOf(row.a) === 0 ? 'device' : 'homey',
          ...spFor(plan, idx, frac0, soc, c),
        }
      : null;

  if (
    !plan ||
    plan.safe ||
    planAgeMin === null ||
    planAgeMin > PLAN_MAX_AGE_MIN ||
    !want ||
    rankOf(want.a) < 0
  ) {
    tgt = { mode: 'device', sp: 0, a: 'SELF' };
    why = 'S';
  } else if (dataAgeS === null || dataAgeS > DATA_MAX_S) {
    tgt = { mode: 'device', sp: 0, a: 'SELF' };
    why = 'D';
  } else {
    const rw = rankOf(want.a);
    const rc = rankOf(tgt.a);
    if (firstInQ) {
      tgt = {
        mode: want.mode,
        sp: want.mode === 'homey' ? want.w : 0,
        a: want.a,
      };
      why = 'Q';
    } else if (rw < rc) {
      tgt = {
        mode: want.mode,
        sp: want.mode === 'homey' ? want.w : 0,
        a: want.a,
      };
      why = 'V';
    } else if (rw > rc) {
      why = 'W';
    } else if (rw === 2 && Math.abs(want.w - tgt.sp) >= SP_STEP_W) {
      tgt.sp = want.w;
      tgt.a = want.a;
      why = 'U';
    } else if (rw === 2) {
      tgt.a = want.a;
    }
  }

  // --- safety net 3 (v1.4) ---
  const vgP: ExecVg = prev.vg ?? {};
  const vgOn =
    input.emsOn &&
    now >= c.liveNotBefore &&
    bat !== null &&
    (input.store || prev.live === true);
  const vgSelf = why !== 'S' && why !== 'D' && rankOf(tgt.a) === 0;
  let vgUntil: number | null =
    vgOn && fin(vgP.until) && now < vgP.until ? vgP.until : null;
  const vgBlk = prev.blkQ === q0 || !!(input.fast && input.fast.q === q0);
  let vgDir: '' | 'C' | 'E' = '';
  let vgObsW: number | null = null;
  if (
    vgOn &&
    !vgUntil &&
    !vgBlk &&
    vgSelf &&
    prev.live === true &&
    prev.mode === 'device' &&
    modeNow === 'device' &&
    input.observe !== false &&
    Number.isFinite(sock) &&
    Number.isFinite(p1)
  ) {
    if (sock >= VG_W && p1 >= VG_W) {
      vgDir = 'C';
      vgObsW = Math.round(sock);
    } else if (sock <= -VG_W && p1 <= -VG_W) {
      const pvW = numOr(input.pvW);
      if (Number.isFinite(pvW) && -sock - Math.max(0, pvW) >= VG_W) {
        vgDir = 'E';
        vgObsW = Math.round(-sock - Math.max(0, pvW));
      }
    }
  }
  const vgGapOk = !!vgP.t && now - Date.parse(vgP.t) <= VG_GAP_MIN * 60000;
  const vgN = !vgDir
    ? 0
    : vgP.dir === vgDir && (vgP.n ?? 0) > 0 && vgGapOk
      ? (vgP.n ?? 0) + 1
      : 1;
  const vgK = vgP.d === date ? (vgP.k ?? 0) : 0;
  const vgRecent =
    fin(vgP.until) &&
    now >= vgP.until &&
    now - vgP.until < VG_REPEAT_MIN * 60000;
  const vgNeed = vgRecent ? 1 : VG_RUNS;
  const vgSocOk = vgDir === 'E' || (Number.isFinite(soc) && soc >= VG_SOC_MIN);
  let vgNew = false;
  let vgCapHit = false;
  if (!vgUntil && vgDir && vgN >= vgNeed && vgSocOk) {
    if (vgK >= VG_MAX_DAY) vgCapHit = true;
    else {
      vgUntil = now - (now % HR) + HR;
      if (vgUntil - now < VG_MIN_HOLD_MIN * 60000) vgUntil += HR;
      vgNew = true;
    }
  }
  const vgH = vgNew
    ? { hd: vgDir, hw: vgObsW, from: iso(now) }
    : { hd: vgP.hd, hw: vgP.hw, from: vgP.from };
  if (vgUntil && vgSelf) {
    tgt = { mode: 'homey', sp: 0, a: tgt.a };
    why = 'Z';
  }

  // --- safety nets 1 and 2 ---
  let iEst: number | null = null;
  let spZ: number | null = null;
  if (tgt.mode === 'homey' && d !== null) {
    const gridW = d + tgt.sp + c.ownW + hiddenW(c, input.roofW);
    iEst = Math.round((gridW / V_NOM) * 10) / 10;
    if (tgt.sp > 0 && iEst >= iMaxA(c)) {
      const cut = Math.ceil(((iEst - iBackA(c)) * V_NOM) / 100) * 100;
      tgt.sp = Math.max(0, tgt.sp - cut);
      why = 'O';
    }
    if (why !== 'O' && prev.capQ === q0 && fin(prev.cap) && tgt.sp > prev.cap) {
      tgt.sp = prev.cap;
      why = 'O';
    }
    const expW = -(d + tgt.sp + c.ownW);
    if (expW >= EXPORT_W) {
      spZ = Math.min(c.spMaxW, Math.round((tgt.sp + expW - 50) / 10) * 10);
    }
    if (CAPTURE && spZ !== null) tgt.sp = spZ;
  }

  // --- live, minute check, someone else ---
  const live =
    input.store && input.emsOn && now >= c.liveNotBefore && bat !== null;
  const prevLive = prev.live === true;
  const fastQ = !!(input.fast && input.fast.q === q0);
  let blkQ: number | null = prev.blkQ === q0 ? q0 : null;
  if (
    live &&
    prevLive &&
    !blkQ &&
    !fastQ &&
    prev.mode === 'homey' &&
    modeNow === 'device' &&
    prev.wr &&
    prev.wr.ok === true
  ) {
    blkQ = q0;
  }
  if (fastQ) {
    tgt = { mode: 'device', sp: 0, a: tgt.a };
    why = 'F';
  } else if (blkQ) {
    tgt = { mode: 'device', sp: 0, a: tgt.a };
    why = 'X';
  }
  if (tgt.mode !== 'homey') spZ = null;

  const chgMode = tgt.mode !== prev.mode;
  const chgSp = tgt.mode === 'homey' && (chgMode || tgt.sp !== prev.sp);
  const chg: '' | 'M' | 'P' = chgMode ? 'M' : chgSp ? 'P' : '';

  const needMode = modeNow !== tgt.mode;
  const needSp =
    tgt.mode === 'homey' &&
    !(Number.isFinite(tpNow) && Math.abs(tpNow - tgt.sp) < SP_TOL_W);
  const needZero =
    tgt.mode === 'device' &&
    (needMode || (Number.isFinite(tpNow) && tpNow !== 0));
  const writes: string[] = [];
  if (tgt.mode === 'homey') {
    if (needSp) writes.push(`target_power ${tgt.sp} W`);
    if (needMode) writes.push('modus homey');
  } else {
    if (needMode) writes.push('modus device');
    if (needZero) writes.push('target_power 0 W');
  }

  // --- the state the script keeps ---
  const capNew =
    why === 'O'
      ? { capQ: q0, cap: tgt.sp }
      : prev.capQ === q0
        ? { capQ: prev.capQ, cap: prev.cap }
        : {};
  const doWrite = live && writes.length > 0;
  const tIso = iso(now);
  const state: ExecState = {
    v: EXEC_SCRIPT_VERSION,
    src: 'B',
    t: tIso,
    q: q0,
    mode: tgt.mode,
    sp: tgt.sp,
    a: tgt.a,
    why,
    live,
    // The writes succeed (on paper there are none to fail).
    wr: !live
      ? { t: tIso, ok: 'schaduw' }
      : doWrite
        ? { t: tIso, ok: true, w: '', ms: 0 }
        : { t: tIso, ok: true },
    ...capNew,
    ...(blkQ ? { blkQ } : {}),
    ...(prev.nt ? { nt: prev.nt } : {}),
    ...(prev.nq ? { nq: prev.nq } : {}),
  };
  const vgS: ExecVg = {};
  if (live && vgN > 0) {
    vgS.n = vgN;
    vgS.dir = vgDir;
    vgS.t = tIso;
  }
  const vgU = vgNew ? vgUntil : vgP.until;
  if (live && fin(vgU) && now - vgU < VG_REPEAT_MIN * 60000) {
    vgS.until = vgU;
    vgS.hd = vgH.hd;
    vgS.hw = vgH.hw;
    vgS.from = vgH.from;
  }
  if (vgK + (vgNew ? 1 : 0) > 0) {
    vgS.d = date;
    vgS.k = vgK + (vgNew ? 1 : 0);
  }
  if (vgP.cm === date) vgS.cm = vgP.cm;
  // The script sends one timeline message a day at the cap (live only).
  if (live && vgCapHit && vgP.cm !== date) vgS.cm = date;
  if (Object.keys(vgS).length > 0) state.vg = vgS;

  return {
    state,
    writes,
    iEst,
    spZ,
    chg,
    firstInQ,
    want,
    vgDir,
    vgNew,
    vgCapHit,
  };
}

export interface FastInput {
  nowMs: number;
  p1W: number | null;
  socketW: number | null;
  /** 0.7.2: as in `ExecInput`. */
  roofW?: number | null;
  emsOn: boolean;
  /** The battery's mode now (null: not readable). */
  mode: string | null;
}

export interface FastResult {
  /** The new record, or the old one when nothing was recorded. */
  fast: FastRecord | null;
  /** 'none', 'done', 'missing', 'ok', 'overload'. */
  result: 'none' | 'done' | 'missing' | 'ok' | 'overload';
  est: number | null;
  /** The writes: mode device, then target power 0, when live under Homey control. */
  writes: string[];
}

/**
 * The minute check of ems-exec ('fast'): while charging, expected grid
 * power P1 − socket + setpoint + own use ≥ 7 245 W → back to `device` until
 * the next quarter (the plan run then sees reason F). 0.7.2: another limit for
 * another main fuse (`fastLimitW`).
 */
export function fastCheck(
  input: FastInput,
  state: ExecState | null,
  prevFast: FastRecord | null,
  c: ExecConfig = EXEC_CONFIG
): FastResult {
  const now = input.nowMs;
  const qF = now - (now % Q);
  const none = (result: FastResult['result'], est: number | null = null) => ({
    fast: prevFast,
    result,
    est,
    writes: [],
  });
  if (!state || state.mode !== 'homey' || !(Number(state.sp) > 0)) {
    return none('none');
  }
  if (prevFast && prevFast.q === qF) return none('done');
  const p1 = numOr(input.p1W);
  const sock = numOr(input.socketW);
  if (!Number.isFinite(p1) || !Number.isFinite(sock)) return none('missing');
  const est = Math.round(
    p1 - sock + Number(state.sp) + c.ownW + hiddenW(c, input.roofW)
  );
  if (est < fastLimitW(c)) return none('ok', est);
  const liveF = input.emsOn && now >= c.liveNotBefore;
  const rec: FastRecord = {
    q: qF,
    t: iso(now),
    p1: Math.round(p1),
    est,
    sp: Number(state.sp),
    live: liveF,
    ok: liveF ? null : 'schaduw',
  };
  const writes: string[] = [];
  if (liveF && input.mode === 'homey') {
    writes.push('modus device', 'target_power 0 W');
    rec.ok = 'ok';
    rec.ms = 0;
  } else if (liveF) {
    rec.ok = 'nvt';
  }
  return { fast: rec, result: 'overload', est, writes };
}
