import { localDate } from '../db/time';
import {
  chargeCapsW,
  dischargeCapsW,
  dischargeLeastW,
  packsOf,
  socBand,
} from './cell-map';
import type { ColdModel } from './evaluate';
import { DISCHARGE_DEFAULT_W } from './plan-settings';
import { PLAN_B_CONFIG } from './planner';

/**
 * 0.4.27 (owner, 15-12: "kunnen we niet meer temperatuurbanden
 * gebruiken?"): what the cold does to the charging, learned from the app's
 * own measurements, and per quarter of the plan instead of one number for
 * the whole horizon.
 *
 * Measured (25-11 … 13-12): a step, not a slope. Below 10 °C in the cells
 * the battery takes ± 1 590 W whatever is asked (4.8 … 10.2 °C on the
 * sensor, five dates), from 10 °C everything (2 400 W). So more bands give
 * no other number where there is data; they are here to learn what is not
 * measured yet (below 0 °C) and to show it. The gain is in the time: until
 * 0.4.26 the plan used the temperature of now for the whole night, so
 * 0.1 °C on the sensor moved the start by half an hour. Charging warms the
 * battery (± 2.3 °C per kW), so on most nights only the first quarters are
 * slow.
 *
 * Here, all pure (no Homey, no clock):
 *  1. bands: steady stretches of charging per cell temperature, and the
 *     limit the plan uses (measured, else the two settings);
 *  2. the battery temperature per quarter from now: it follows the room it
 *     stands in, plus the heat of charging and discharging; the room
 *     follows the outdoor temperature (Open-Meteo). From it the charge cap
 *     per quarter.
 * `cold-learn.ts` reads the database, `cold-plan.ts` makes the plan.
 *
 * Not here (decision for Live): the setpoint the app writes follows the
 * planned power, so in the cold it would ask ± 1 600 W and never see that
 * the battery can take more again.
 */

/** Sensor on the casing − this = the cells (°C). */
export const CELL_OFFSET_C = 0.3;
/** The two settings' defaults: another value is the user's own choice. */
export const COLD_DEFAULT_C = 10;
export const COLD_DEFAULT_W = 1600;
/** Cell temperature (°C) between the bands: 5 bands. */
export const COLD_EDGES: readonly number[] = [0, 5, 10, 15];

// --- 1. stretches and bands -------------------------------------------------

/** One recorded minute; null = not known. */
export interface ColdMinute {
  t: number; // epoch s
  w: number | null; // battery, + = charging
  sp: number | null; // setpoint (W); 0 or null = the battery steers itself
  soc: number | null;
  dc: number; // solar straight on the battery (W)
  sensor: number | null; // °C
}

export interface ColdStretch {
  t: number;
  min: number; // minutes
  w: number; // median
  /** Less than asked; else what it took is only a lower bound. */
  limited: boolean;
  lo: number; // cell °C, lowest and highest
  hi: number;
}

/** [W, minutes, local date] */
export type ColdSample = [number, number, string];

export interface ColdBand {
  /** Stretches in which the battery took less than asked. */
  lim: ColdSample[];
  /** Stretches in which it took what was asked (the highest are kept). */
  fol: ColdSample[];
}

export interface ThermalFit {
  tauH: number;
  offC: number; // warmer than its surroundings at rest
  chC: number; // per kW charging
  disC: number; // per kW discharging
  rmse: number;
  n: number; // quarters
  /** Against which sensor: the room it stands in, or outdoors. */
  via: 'ambient' | 'outdoor';
}

export interface RoomFit {
  tauH: number;
  offC: number;
  rmse: number;
  n: number;
}

/** Kept in the database (meta `cold_learned`). */
export interface ColdLearned {
  v: 1;
  at: number; // last daily pass, epoch ms
  until: number; // quarters read up to here, epoch s
  /** The history is still being read, a part per run. */
  busy: boolean;
  bands: ColdBand[];
  /** Warmest limited and coldest full-power cell temperature seen. */
  edge: { limited: number | null; full: number | null };
  thermal: ThermalFit | null;
  room: RoomFit | null;
}

/** The settings (tab Instellingen, group Kou) and the charging power. */
export interface ColdManual {
  coldC: number;
  coldW: number;
  chargeW: number;
  /**
   * 0.5.5: for Sunpura's table (`cell-map.ts`): the capacity (kWh,
   * gives the packs), the efficiencies (fractions) and the discharging
   * power (W). Without them the planner's defaults.
   */
  capKwh?: number;
  etaC?: number;
  etaD?: number;
  dischargeW?: number;
}

const MIN_W = 300;
const SOC_LO = 10;
const SOC_HI = 95; // above it the battery slows down near full
const DC_MAX_W = 50;
const SETTLE_S = 180; // after a new setpoint
const GAP_S = 120;
const STRETCH_MIN = 8;
const SPREAD_W = 60;
const LIMIT_GAP_W = 150; // this much under the setpoint = limited
const KEEP_SAMPLES = 12;
const FULL_SHARE = 0.95;
const ENOUGH_MIN = 30;

const r1 = (x: number): number => Math.round(x * 10) / 10;

export function bandOf(cellC: number): number {
  let i = 0;
  while (i < COLD_EDGES.length && cellC >= COLD_EDGES[i]!) i++;
  return i;
}

export function emptyCold(): ColdLearned {
  return {
    v: 1,
    at: 0,
    until: 0,
    busy: false,
    bands: Array.from({ length: COLD_EDGES.length + 1 }, () => ({
      lim: [],
      fol: [],
    })),
    edge: { limited: null, full: null },
    thermal: null,
    room: null,
  };
}

/** What was kept, or null when there is nothing usable. */
export function parseCold(raw: string | null): ColdLearned | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<ColdLearned> | null;
    return v?.v === 1 &&
      Array.isArray(v.bands) &&
      v.bands.length === COLD_EDGES.length + 1
      ? { ...emptyCold(), ...v }
      : null;
  } catch {
    return null;
  }
}

/**
 * Steady stretches of charging: at least 8 minutes within 60 W, in one
 * temperature band, at one setpoint (unchanged for 3 minutes), 10–95 %
 * charged and without sun on the battery. A setpoint that was itself the
 * limit (1 590 W asked, 1 590 W taken) proves nothing about more.
 */
export function coldStretches(minutes: readonly ColdMinute[]): ColdStretch[] {
  const out: ColdStretch[] = [];
  let ws: number[] = [];
  let cells: number[] = [];
  let head: { t: number; sp: number; band: number } | null = null;
  let prev: { t: number; sp: number } | null = null;
  let spSince = 0;
  const close = (): void => {
    if (head !== null && ws.length >= STRETCH_MIN) {
      const w = [...ws].sort((a, b) => a - b)[ws.length >> 1]!;
      out.push({
        t: head.t,
        min: ws.length,
        w,
        limited: head.sp >= MIN_W && head.sp - w >= LIMIT_GAP_W,
        lo: Math.min(...cells),
        hi: Math.max(...cells),
      });
    }
    head = null;
    ws = [];
    cells = [];
  };
  for (const m of minutes) {
    const sp = m.sp === null || m.sp < 0 ? 0 : m.sp;
    const gap = prev === null || m.t - prev.t > GAP_S;
    if (gap || prev!.sp !== sp) spSince = m.t;
    prev = { t: m.t, sp };
    if (
      m.w === null ||
      m.w < MIN_W ||
      m.soc === null ||
      m.soc < SOC_LO ||
      m.soc > SOC_HI ||
      m.dc >= DC_MAX_W ||
      m.sensor === null ||
      m.t - spSince < SETTLE_S
    ) {
      close();
      continue;
    }
    const cell = r1(m.sensor - CELL_OFFSET_C);
    const band = bandOf(cell);
    const h = head as { t: number; sp: number; band: number } | null;
    if (
      h === null ||
      gap ||
      h.sp !== sp ||
      h.band !== band ||
      Math.max(...ws, m.w) - Math.min(...ws, m.w) > SPREAD_W
    ) {
      close();
      head = { t: m.t, sp, band };
    }
    ws.push(m.w);
    cells.push(cell);
  }
  close();
  return out;
}

/** Add new stretches to what was learned (a copy). */
export function mergeCold(
  prev: ColdLearned,
  stretches: readonly ColdStretch[],
  chargeW: number,
  zone: string
): ColdLearned {
  const bands = prev.bands.map(b => ({ lim: [...b.lim], fol: [...b.fol] }));
  const edge = { ...prev.edge };
  for (const s of stretches) {
    const band = bands[bandOf(s.lo)]!;
    const sample: ColdSample = [Math.round(s.w), s.min, localDate(s.t, zone)];
    if (s.limited) {
      band.lim = [...band.lim, sample].slice(-KEEP_SAMPLES);
      edge.limited = Math.max(edge.limited ?? -Infinity, s.hi);
    } else {
      band.fol = [...band.fol, sample]
        .sort((a, b) => b[0] - a[0])
        .slice(0, KEEP_SAMPLES);
      if (s.w >= FULL_SHARE * chargeW) {
        edge.full = Math.min(edge.full ?? Infinity, s.lo);
      }
    }
  }
  return { ...prev, bands, edge };
}

const minutesOf = (s: readonly ColdSample[]): number =>
  s.reduce((t, x) => t + x[1], 0);
const datesOf = (s: readonly ColdSample[]): number =>
  new Set(s.map(x => x[2])).size;
const enough = (s: readonly ColdSample[]): boolean =>
  s.length > 0 && (minutesOf(s) >= ENOUGH_MIN || datesOf(s) >= 2);

/**
 * The limit in W: three quarters of the limited minutes took at most this.
 * Not the middle: a setpoint left over from Homey control while Sunpura AI
 * charges a little looks like a (too low) limit.
 */
function limitOf(s: readonly ColdSample[]): number | null {
  if (s.length === 0) return null;
  const list = [...s].sort((a, b) => a[0] - b[0]);
  const want = minutesOf(list) * 0.75;
  let sum = 0;
  for (const x of list) {
    sum += x[1];
    if (sum >= want) return Math.round(x[0] / 10) * 10;
  }
  return null;
}

const fullOf = (b: ColdBand, chargeW: number): ColdSample[] =>
  b.fol.filter(x => x[0] >= FULL_SHARE * chargeW);

/** Below which cell temperature the battery charges slower (°C). */
export function coldThreshold(
  learned: ColdLearned | null,
  m: ColdManual
): { c: number; measured: boolean } {
  const { limited, full } = learned?.edge ?? { limited: null, full: null };
  if (
    m.coldC !== COLD_DEFAULT_C ||
    limited === null ||
    full === null ||
    full < limited ||
    full - limited > 1
  ) {
    return { c: m.coldC, measured: false };
  }
  return { c: r1((limited + full) / 2), measured: true };
}

export type ColdFrom =
  | 'measured' // in this band
  | 'warmer' // the limit measured in a warmer band
  | 'setting'; // the two settings

/** The most the battery takes (W, AC side) at a cell temperature. */
export function coldLimit(
  cellC: number,
  learned: ColdLearned | null,
  m: ColdManual
): { w: number; from: ColdFrom } {
  const i = bandOf(cellC);
  const band = learned?.bands[i] ?? { lim: [], fol: [] };
  const own = {
    c: m.coldC !== COLD_DEFAULT_C,
    w: m.coldW !== COLD_DEFAULT_W,
  };
  const lim = enough(band.lim) ? limitOf(band.lim) : null;
  const full = fullOf(band, m.chargeW);
  if (cellC >= coldThreshold(learned, m).c) {
    // Warm: only a limit that was seen here and never exceeded.
    if (!own.c && lim !== null && full.length === 0) {
      return { w: lim, from: 'measured' };
    }
    return { w: Infinity, from: enough(full) ? 'measured' : 'setting' };
  }
  if (own.w) return { w: m.coldW, from: 'setting' };
  if (lim !== null) return { w: lim, from: 'measured' };
  if (!own.c && enough(full)) return { w: Infinity, from: 'measured' };
  for (let k = i + 1; k < (learned?.bands.length ?? 0); k++) {
    const b = learned!.bands[k]!;
    const w = enough(b.lim) ? limitOf(b.lim) : null;
    if (w !== null && w <= m.coldW) return { w, from: 'warmer' };
  }
  return { w: m.coldW, from: 'setting' };
}

/**
 * True when the learned numbers differ from the two settings enough to
 * matter (more than 50 W somewhere), for the comparison per day.
 */
export function coldDiffers(
  learned: ColdLearned | null,
  m: ColdManual
): boolean {
  if (learned === null) return false;
  for (let c = -10; c <= 25; c += 0.5) {
    const a = Math.min(m.chargeW, coldLimit(c, learned, m).w);
    const b = Math.min(m.chargeW, coldLimit(c, null, m).w);
    if (Math.abs(a - b) > 50) return true;
  }
  return false;
}

// --- 2. the temperature per quarter -----------------------------------------

/** One quarter of history, for the fits. */
export interface ThermalQuarter {
  t: number; // epoch s
  battery: number | null; // °C, the sensor
  ambient: number | null; // °C, the room
  outdoor: number | null; // °C
  kw: number | null; // battery, + = charging
}

/**
 * Fitted on 722 quarters of 4–13 December (free-running for 24 hours the
 * model stays within ± 0.35 °C); used until the app's own fit is there.
 */
export const DEFAULT_THERMAL: ThermalFit = {
  tauH: 0.75,
  offC: 3.8,
  chC: 2.3,
  disC: 1.8,
  rmse: 0.35,
  n: 0,
  via: 'ambient',
};

const Q_S = 900;
export const Q_H = 0.25;
const FIT_WINDOW = 96; // a day of quarters
const FIT_HOP = 8;
const FIT_MIN_QUARTERS = 5 * 96;
const FIT_MAX_RMSE = 1;
const TAU_BATTERY = [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3, 4, 6, 8, 12];
const TAU_ROOM = [1, 2, 4, 6, 8, 10, 12, 16, 20, 24, 30, 36, 48];

interface FitRow {
  y: number;
  drive: number;
  x: number[];
}

/** Gauss-Jordan for the few unknowns of the fit; null when singular. */
function solve(a: number[][], b: number[]): number[] | null {
  const n = b.length;
  const m = a.map((r, i) => [...r, b[i]!]);
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let j = i + 1; j < n; j++) {
      if (Math.abs(m[j]![i]!) > Math.abs(m[p]![i]!)) p = j;
    }
    [m[i], m[p]] = [m[p]!, m[i]!];
    if (Math.abs(m[i]![i]!) < 1e-9) return null;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const f = m[j]![i]! / m[i]![i]!;
      for (let k = i; k <= n; k++) m[j]![k]! -= f * m[i]![k]!;
    }
  }
  return m.map((r, i) => r[n]! / r[i]!);
}

/**
 * y follows drive + Σ c·x with time constant tau: for each tau of the grid
 * the numbers c that fit best when the model runs free for a day from many
 * starting points (linear least squares); the best tau wins.
 */
function freeRunFit(
  segments: ReadonlyArray<readonly FitRow[]>,
  taus: readonly number[]
): { tauH: number; c: number[]; rmse: number } | null {
  const k = segments[0]?.[0]?.x.length ?? 0;
  let best: { tauH: number; c: number[]; rmse: number } | null = null;
  for (const tauH of taus) {
    const a = 1 - Math.exp(-Q_H / tauH);
    const ata = Array.from({ length: k }, () => Array<number>(k).fill(0));
    const atb = Array<number>(k).fill(0);
    let yy = 0;
    let n = 0;
    for (const g of segments) {
      for (let st = 0; st < g.length - 4; st += FIT_HOP) {
        let z = g[st]!.y;
        const f = Array<number>(k).fill(0);
        const end = Math.min(g.length, st + FIT_WINDOW);
        for (let i = st + 1; i < end; i++) {
          const r = g[i]!;
          z += a * (r.drive - z);
          const e = r.y - z;
          for (let j = 0; j < k; j++) f[j]! += a * (r.x[j]! - f[j]!);
          for (let j = 0; j < k; j++) {
            atb[j]! += f[j]! * e;
            for (let l = 0; l < k; l++) ata[j]![l]! += f[j]! * f[l]!;
          }
          yy += e * e;
          n++;
        }
      }
    }
    const c = n > 0 ? solve(ata, atb) : null;
    if (c === null || c.some(x => !Number.isFinite(x))) continue;
    const sse = c.reduce((s, x, j) => s - x * atb[j]!, yy);
    const rmse = Math.sqrt(Math.max(0, sse) / n);
    if (best === null || rmse < best.rmse) best = { tauH, c, rmse };
  }
  return best;
}

/** Runs of consecutive quarters in which `row` gives a value. */
function segmentsOf(
  quarters: readonly ThermalQuarter[],
  row: (q: ThermalQuarter, prev: ThermalQuarter | null) => FitRow | null
): { list: FitRow[][]; n: number } {
  const list: FitRow[][] = [];
  let cur: FitRow[] | null = null;
  let prev: ThermalQuarter | null = null;
  let n = 0;
  for (const q of quarters) {
    const joined = prev !== null && q.t - prev.t === Q_S;
    const r = row(q, joined ? prev : null);
    prev = q;
    if (r === null) {
      cur = null;
      continue;
    }
    if (cur === null || !joined) {
      cur = [];
      list.push(cur);
    }
    cur.push(r);
    n++;
  }
  return { list, n };
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/**
 * How the battery's temperature follows its surroundings and its own work;
 * null when there is too little history or the numbers make no sense. The
 * heat counts half in the next quarter: the sensor is on the casing.
 */
export function fitThermal(
  quarters: readonly ThermalQuarter[],
  via: 'ambient' | 'outdoor' = 'ambient'
): ThermalFit | null {
  const { list, n } = segmentsOf(quarters, (q, p) => {
    const around = via === 'ambient' ? q.ambient : q.outdoor;
    if (q.battery === null || around === null || q.kw === null) return null;
    const kw = (q.kw + (p?.kw ?? q.kw)) / 2;
    return {
      y: q.battery,
      drive: around,
      x: [1, Math.max(0, kw), Math.max(0, -kw)],
    };
  });
  if (n < FIT_MIN_QUARTERS) return null;
  const f = freeRunFit(list, TAU_BATTERY);
  if (f === null) return null;
  const [offC, chC, disC] = f.c as [number, number, number];
  if (
    f.rmse > FIT_MAX_RMSE ||
    offC < 0 ||
    offC > 10 ||
    chC < 0 ||
    chC > 8 ||
    disC < 0 ||
    disC > 8
  ) {
    return null;
  }
  return {
    tauH: f.tauH,
    offC: r3(offC),
    chC: r3(chC),
    disC: r3(disC),
    rmse: r3(f.rmse),
    n,
    via,
  };
}

/** How the room follows the outdoor temperature; null as above. */
export function fitRoom(quarters: readonly ThermalQuarter[]): RoomFit | null {
  const { list, n } = segmentsOf(quarters, q =>
    q.ambient === null || q.outdoor === null
      ? null
      : { y: q.ambient, drive: q.outdoor, x: [1] }
  );
  if (n < FIT_MIN_QUARTERS) return null;
  const f = freeRunFit(list, TAU_ROOM);
  if (f === null || f.rmse > FIT_MAX_RMSE || Math.abs(f.c[0]!) > 15) {
    return null;
  }
  return { tauH: f.tauH, offC: r3(f.c[0]!), rmse: r3(f.rmse), n };
}

/** An hourly forecast as one value per quarter from now, between the hours. */
export function outdoorQuarters(
  hours: ReadonlyArray<{ t: number; temp: number | null }>,
  nowMs: number,
  n: number
): Array<number | null> {
  const list = hours.filter(
    (h): h is { t: number; temp: number } => h.temp !== null
  );
  const start = nowMs - (nowMs % (Q_S * 1000));
  const out: Array<number | null> = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const t = start + i * Q_S * 1000;
    while (k + 1 < list.length && list[k + 1]!.t <= t) k++;
    const a = list[k];
    const b = list[k + 1];
    out.push(
      a === undefined
        ? null
        : b === undefined || t <= a.t
          ? a.temp
          : a.temp + ((b.temp - a.temp) * (t - a.t)) / (b.t - a.t)
    );
  }
  return out;
}

/** What a plan run knows for the temperature per quarter. */
export interface ColdSources {
  /** The sensor on the battery now (°C). */
  sensorC: number | null;
  /** The room the battery stands in, now (°C). */
  ambientC: number | null;
  /** The outdoor sensor now (°C), to correct the forecast. */
  outdoorC: number | null;
  /** The outdoor forecast per quarter from now. */
  outdoor: ReadonlyArray<number | null> | null;
}

const BIAS_QUARTERS = 12 * 4; // a wrong forecast now fades in 12 hours

/**
 * The temperature around the battery per quarter, and the numbers that go
 * with it; null when it cannot be said (then the plan uses the temperature
 * of now, as before 0.4.27). The room follows the outdoor forecast only
 * when the app measured that it does: a heated room does not.
 */
export function surroundings(
  s: ColdSources,
  learned: ColdLearned | null,
  n: number
): { around: number[]; fit: ThermalFit } | null {
  if (s.sensorC === null) return null;
  const fit = learned?.thermal ?? null;
  const first = s.outdoor?.find(x => x !== null) ?? null;
  const bias = first === null || s.outdoorC === null ? 0 : s.outdoorC - first;
  let last = first;
  const outside =
    first === null
      ? null
      : Array.from({ length: n }, (_, i) => {
          last = s.outdoor![i] ?? last;
          return last! + bias * Math.max(0, 1 - i / BIAS_QUARTERS);
        });
  if (s.ambientC !== null) {
    const room = learned?.room ?? null;
    const a = room === null ? 0 : 1 - Math.exp(-Q_H / room.tauH);
    let t = s.ambientC;
    const around = Array.from({ length: n }, (_, i) => {
      if (i > 0 && room !== null && outside !== null) {
        t += a * (outside[i]! + room.offC - t);
      }
      return t;
    });
    return { around, fit: fit?.via === 'ambient' ? fit : DEFAULT_THERMAL };
  }
  if (fit?.via === 'outdoor' && outside !== null) {
    return { around: outside, fit };
  }
  return null;
}

/**
 * The battery sensor at the start of each quarter: now, then a step per
 * quarter. `firstH` = what is left of the current quarter (hours).
 */
export function expectedSensor(
  sensorC: number,
  around: readonly number[],
  kw: readonly number[],
  fit: ThermalFit,
  firstH = Q_H
): number[] {
  const out: number[] = [];
  let t = sensorC;
  for (let i = 0; i < around.length; i++) {
    out.push(t);
    const a = 1 - Math.exp(-(i === 0 ? firstH : Q_H) / fit.tauH);
    const now = kw[i] ?? 0;
    const p = (now + (i === 0 ? now : (kw[i - 1] ?? 0))) / 2;
    const heat = p >= 0 ? fit.chC * p : -fit.disC * p;
    t += a * (around[i]! + fit.offC + heat - t);
  }
  return out;
}

/** Predicted quarters in which charging warms it: the sensor lags behind. */
export const WARM_MARGIN_C = 0.5;
export const CHARGING_KW = 0.3;

/**
 * Per quarter the most the grid may put in (W, AC side), Infinity = no
 * limit by the cold. Sun straight on the battery uses the same cells.
 */
export function coldCaps(
  sensor: readonly number[],
  kw: readonly number[],
  dcW: readonly number[],
  learned: ColdLearned | null,
  m: ColdManual,
  dcShare: number
): number[] {
  return sensor.map((t, i) => {
    const warming = i > 0 && Math.max(kw[i] ?? 0, kw[i - 1] ?? 0) > CHARGING_KW;
    const cell = r1(t - CELL_OFFSET_C - (warming ? WARM_MARGIN_C : 0));
    const { w } = coldLimit(cell, learned, m);
    return w >= m.chargeW
      ? Infinity
      : Math.max(0, Math.round(w - (dcW[i] ?? 0) * dcShare));
  });
}

// --- for the card on tab Instellingen ---------------------------------------

export interface ColdBandView {
  lo: number | null; // cell °C
  hi: number | null;
  /** What was measured: nothing, a limit, full power, or less was asked. */
  seen: 'none' | 'limit' | 'full' | 'less';
  w: number | null;
  minutes: number;
  days: number;
  /** Enough measured to plan with. */
  enough: boolean;
  /** What the plan uses (W), null = no limit by the cold. */
  useW: number | null;
  from: ColdFrom;
}

export interface ColdView {
  /** A sensor on the battery was chosen (tab Bronnen). */
  sensor: boolean;
  /** The history is still being read. */
  busy: boolean;
  threshold: { c: number; measured: boolean };
  bands: ColdBandView[];
  /** The warm-up, when the surroundings are measured. */
  warm: {
    offC: number;
    /** Added by charging at full power (°C, once settled). */
    upC: number;
    /** Below this temperature around it, it stays slow all night. */
    slowBelowC: number | null;
    /**
     * 0.4.29: the same at the slower power of the cold, so that the
     * page can show the sum: threshold + sensor − offC − slowUpC.
     */
    slowUpC: number;
    /** The sensor on the battery shows this much more than is inside (°C). */
    sensorC: number;
    via: 'ambient' | 'outdoor';
    measured: boolean;
  } | null;
  /** 0.5.5: what Sunpura's table says for this battery. */
  map?: ColdMapView;
}

export function coldView(
  learned: ColdLearned | null,
  m: ColdManual,
  has: { sensor: boolean; ambient: boolean },
  seen: ColdSeen | null = null
): ColdView {
  const threshold = coldThreshold(learned, m);
  const bands = (learned ?? emptyCold()).bands.map((b, i): ColdBandView => {
    const lo = COLD_EDGES[i - 1] ?? null;
    const hi = COLD_EDGES[i] ?? null;
    // The first band is open downwards: take 1 °C under its edge.
    const use = coldLimit(lo ?? hi! - 1, learned, m);
    const full = fullOf(b, m.chargeW);
    const warm = lo !== null && lo >= threshold.c;
    const limited =
      b.lim.length > 0 &&
      !(full.length > 0 && (warm || (enough(full) && !enough(b.lim))));
    const list = limited ? b.lim : full.length > 0 ? full : b.fol;
    return {
      lo,
      hi,
      seen:
        list.length === 0
          ? 'none'
          : limited
            ? 'limit'
            : full.length > 0
              ? 'full'
              : 'less',
      w: limited ? limitOf(b.lim) : (b.fol[0]?.[0] ?? null),
      minutes: minutesOf(list),
      days: datesOf(list),
      enough: enough(list),
      useW: use.w >= m.chargeW ? null : use.w,
      from: use.from,
    };
  });
  const fit = learned?.thermal ?? (has.ambient ? DEFAULT_THERMAL : null);
  const cold = coldLimit(threshold.c - 0.1, learned, m).w;
  return {
    map: coldMapView(m, bands, seen),
    sensor: has.sensor,
    busy: learned === null || learned.busy,
    threshold,
    bands,
    warm:
      fit === null
        ? null
        : {
            offC: r1(fit.offC),
            upC: r1((fit.chC * m.chargeW) / 1000),
            slowBelowC:
              cold >= m.chargeW
                ? null
                : // 0.4.29: from the numbers as shown, so that the sum fits.
                  Math.round(
                    threshold.c +
                      CELL_OFFSET_C -
                      r1(fit.offC) -
                      r1((fit.chC * cold) / 1000)
                  ),
            slowUpC: r1((fit.chC * Math.min(cold, m.chargeW)) / 1000),
            sensorC: CELL_OFFSET_C,
            via: fit.via,
            measured: fit.n > 0,
          },
  };
}

// --- 3. 0.5.5: Sunpura's table ---------------------------------------
//
// The maker gave the data of the cells (`cell-map.ts`): how much current
// they take per cell temperature and charge. The plan counts with it; what
// the app measured itself (above) is now a check, not the source. The two
// settings of group Kou stay as an optional lower limit: only a number the
// user changed counts, and the lowest wins.

/**
 * ◐ Less than this below the charging power (W) is no limit: the table's
 * 48 V is nominal, and the planner marks a cap only from 50 W too.
 */
export const COLD_MARGIN_W = 50;

/** The battery as the table needs it. */
export interface MapBattery {
  packs: number;
  etaC: number; // fraction
  etaD: number;
  chargeW: number; // W, socket side
  dischargeW: number;
}

export function mapBattery(m: ColdManual): MapBattery {
  const b = PLAN_B_CONFIG.battery;
  return {
    packs: packsOf(m.capKwh ?? b.capKwh),
    etaC: m.etaC ?? b.etaC,
    etaD: m.etaD ?? b.etaD,
    chargeW: m.chargeW,
    dischargeW: m.dischargeW ?? DISCHARGE_DEFAULT_W,
  };
}

/** The user's own limit in the cold (W, socket side), Infinity = none. */
export function ownColdW(cellC: number, m: ColdManual): number {
  const own = m.coldC !== COLD_DEFAULT_C || m.coldW !== COLD_DEFAULT_W;
  return own && cellC < m.coldC ? m.coldW : Infinity;
}

/**
 * The most the battery takes from the socket at this cell temperature and
 * charge (W), and what holds it back: the inverter (the charging power),
 * the cold (the table) or the user's own lower limit.
 */
export function mapChargeW(
  cellC: number,
  socPct: number,
  m: ColdManual
): { w: number; by: 'inverter' | 'cold' | 'own' } {
  const bat = mapBattery(m);
  const cells = chargeCapsW(cellC, bat.packs)[socBand(socPct)]!;
  const table = Math.round(cells / bat.etaC);
  const cold = table >= bat.chargeW - COLD_MARGIN_W ? Infinity : table;
  const own = ownColdW(cellC, m);
  const w = Math.min(bat.chargeW, cold, own);
  return {
    w,
    by: w >= bat.chargeW ? 'inverter' : own <= cold ? 'own' : 'cold',
  };
}

/** The cell temperature the caps of quarter i count with (°C). */
export function capCellC(
  sensor: readonly number[],
  kw: readonly number[],
  i: number
): number {
  const warming = i > 0 && Math.max(kw[i] ?? 0, kw[i - 1] ?? 0) > CHARGING_KW;
  return r1(sensor[i]! - CELL_OFFSET_C - (warming ? WARM_MARGIN_C : 0));
}

/** Per quarter what the cold allows, for the planner. */
export interface CellLimits {
  /** Cell temperature per quarter (°C), as the caps count it. */
  cell: number[];
  /**
   * Per quarter, per 10 % of charge, the most the cells take (W at the
   * cells); null = never less than the battery charges with.
   */
  chg: Array<number[] | null>;
  /** The same for discharging; null = never less than it discharges. */
  dis: Array<number[] | null>;
  /**
   * The user's own lower limit per quarter (W, socket side, less the sun
   * straight on the battery), Infinity = none.
   */
  own: number[];
}

export function cellLimits(
  sensor: readonly number[],
  kw: readonly number[],
  dcW: readonly number[],
  m: ColdManual,
  bat: MapBattery,
  dcShare: number
): CellLimits {
  const cell = sensor.map((_, i) => capCellC(sensor, kw, i));
  // The same temperature gives the same list: one per temperature.
  const memo = new Map<string, number[] | null>();
  const list = (kind: 'c' | 'd', c: number): number[] | null => {
    const key = kind + c;
    if (!memo.has(key)) {
      const w =
        kind === 'c' ? chargeCapsW(c, bat.packs) : dischargeCapsW(c, bat.packs);
      const free =
        kind === 'c'
          ? w.every(x => x / bat.etaC >= bat.chargeW - COLD_MARGIN_W)
          : w.every(x => x * bat.etaD >= bat.dischargeW - COLD_MARGIN_W);
      memo.set(key, free ? null : w);
    }
    return memo.get(key)!;
  };
  return {
    cell,
    chg: cell.map(c => list('c', c)),
    dis: cell.map(c => list('d', c)),
    own: cell.map((c, i) => {
      const w = ownColdW(c, m);
      return w >= bat.chargeW
        ? Infinity
        : Math.max(0, Math.round(w - (dcW[i] ?? 0) * dcShare));
    }),
  };
}

/**
 * 0.5.5 (review): the cold for the comparison per day, the
 * strategies and the replay (`evaluate.ts` BatteryModel.coldMap): the
 * table and the user's own lower limit, as the plan counts them
 * (`cellLimits`, without the sun on the battery).
 */
export function coldModel(m: ColdManual): ColdModel {
  const bat = mapBattery(m);
  // The table has a row per 5 °C: one list per row.
  const memo = new Map<number, number[] | null>();
  const memoOut = new Map<number, number[] | null>();
  return {
    cells: c => {
      const key = Math.floor(c / 5);
      if (!memo.has(key)) {
        const w = chargeCapsW(c, bat.packs);
        const free = w.every(x => x / bat.etaC >= bat.chargeW - COLD_MARGIN_W);
        memo.set(key, free ? null : w);
      }
      return memo.get(key)!;
    },
    own: c => ownColdW(c, m),
    // 0.5.6: what the cells give, with the same "free" rule as
    // `cellLimits`.
    out: c => {
      const key = Math.floor(c / 5);
      if (!memoOut.has(key)) {
        const w = dischargeCapsW(c, bat.packs);
        const free = w.every(
          x => x * bat.etaD >= bat.dischargeW - COLD_MARGIN_W
        );
        memoOut.set(key, free ? null : w);
      }
      return memoOut.get(key)!;
    },
  };
}

/** True when the cold limits nothing in any quarter. */
export const limitsNothing = (l: CellLimits): boolean =>
  l.chg.every(x => x === null) &&
  l.dis.every(x => x === null) &&
  l.own.every(x => x === Infinity);

/**
 * Per quarter the most the grid may put in (W, socket side) at the charge
 * the battery has at the start of it; Infinity = no limit by the cold.
 */
export function capsAtSoc(
  l: CellLimits,
  socPct: readonly number[],
  dcW: readonly number[],
  bat: MapBattery,
  dcShare: number
): number[] {
  return l.cell.map((_, i) => {
    const cells = l.chg[i]?.[socBand(socPct[i] ?? 0)];
    const table =
      cells === undefined
        ? Infinity
        : Math.max(0, Math.round(cells / bat.etaC - (dcW[i] ?? 0) * dcShare));
    const w = Math.min(table, l.own[i]!);
    return w >= bat.chargeW - COLD_MARGIN_W ? Infinity : w;
  });
}

/** What the last plan run saw and expects, for the card. */
export interface ColdSeen {
  at: number; // epoch ms
  /** Now: the cell temperature (°C) and the charge (%). */
  cellC: number | null;
  socPct: number | null;
  /** The coldest cell temperature the plan expects in the next 24 hours. */
  low: { cellC: number; hm: string; i: number; socPct: number } | null;
}

export interface ColdMapView {
  packs: number;
  capKwh: number;
  /** Charging efficiency (%) from the cells to the socket (◐). */
  etaCPct: number;
  now: {
    cellC: number;
    socPct: number;
    w: number;
    by: 'inverter' | 'cold' | 'own';
  } | null;
  low: {
    cellC: number;
    hm: string;
    /** 0 = the current quarter. */
    i: number;
    socPct: number;
    w: number;
    by: 'inverter' | 'cold' | 'own';
  } | null;
  /** The cold never holds discharging back (this battery, its power). */
  disFree: boolean;
  /** The user's own lower limit is set. */
  own: boolean;
  /**
   * Per band of `bands`: true = what the app measured agrees with Sunpura
   * (within 15 %), false = it differs, null = nothing to compare.
   */
  check: Array<boolean | null>;
}

/** Within this share the app's own measurement agrees with the table. */
export const CHECK_SHARE = 0.15;
/** ◐ The charge the measurements are compared at (mostly 30–80 %). */
const CHECK_SOC = 50;

/**
 * The app's own measurements against the table: per band of 5 °C the
 * middle of it (the open bands: the 5 °C next to their edge), at half
 * full. Full power measured agrees when the table allows nearly full
 * power too.
 */
export function coldCheck(
  bands: readonly ColdBandView[],
  m: ColdManual
): Array<boolean | null> {
  return bands.map(b => {
    if (b.seen !== 'limit' && b.seen !== 'full') return null;
    if (b.w === null && b.seen === 'limit') return null;
    const c =
      b.lo === null
        ? b.hi! - 2.5
        : b.hi === null
          ? b.lo + 2.5
          : (b.lo + b.hi) / 2;
    const want = Math.min(m.chargeW, mapChargeWNoOwn(c, m));
    const got = b.seen === 'full' ? m.chargeW : b.w!;
    return Math.abs(got - want) <= CHECK_SHARE * want;
  });
}

/** The table alone (no own limit), W socket side, at most the inverter. */
function mapChargeWNoOwn(cellC: number, m: ColdManual): number {
  const bat = mapBattery(m);
  const cells = chargeCapsW(cellC, bat.packs)[socBand(CHECK_SOC)]!;
  return Math.min(bat.chargeW, Math.round(cells / bat.etaC));
}

export function coldMapView(
  m: ColdManual,
  bands: readonly ColdBandView[],
  seen: ColdSeen | null
): ColdMapView {
  const bat = mapBattery(m);
  const capKwh = m.capKwh ?? PLAN_B_CONFIG.battery.capKwh;
  const now =
    seen !== null && seen.cellC !== null && seen.socPct !== null
      ? {
          cellC: seen.cellC,
          socPct: seen.socPct,
          ...mapChargeW(seen.cellC, seen.socPct, m),
        }
      : null;
  const low =
    seen?.low != null
      ? { ...seen.low, ...mapChargeW(seen.low.cellC, seen.low.socPct, m) }
      : null;
  return {
    packs: bat.packs,
    capKwh,
    etaCPct: Math.round(bat.etaC * 100),
    now,
    low,
    // The cold side of the table: below 20 °C.
    disFree: dischargeLeastW(20, bat.packs) * bat.etaD >= bat.dischargeW,
    own: m.coldC !== COLD_DEFAULT_C || m.coldW !== COLD_DEFAULT_W,
    check: coldCheck(bands, m),
  };
}
