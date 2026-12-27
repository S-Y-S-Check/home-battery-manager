import type { ActKind } from './symbols';

/**
 * 0.5.4 (idea 2, "Nu-kaart"): does the battery now do what the plan of the
 * app says? The measured power of the battery (its socket, W, + = in)
 * against the kind of the plan's action now. The settings page has the
 * same rule in its own script (`nowMatch`; test/settings/now-mix.test.ts
 * keeps both the same); the widget "Thuisaccu nu" gets it from here.
 * Pure.
 */

/**
 * Within ± 50 W the battery stands still: its stand-by (± 36 W measured
 * on the socket) is no charging, a few watts out no delivering.
 */
export const DEAD_BAND_W = 50;

/**
 * P20: at the lower limit the socket takes its stand-by from the grid
 * (+25–31 W measured on 21-12). Up to this much intake, without a reading
 * of the cells, counts as stand-by; more is real charging (from the grid
 * at night, or by Sunpura AI), and then the battery is not "empty".
 */
export const STANDBY_W = 150;

/** What the battery does: delivers, takes in, or stands still. */
export type BatteryDoes = 'gives' | 'takes' | 'idle';

export function batteryDoes(w: unknown): BatteryDoes | null {
  if (typeof w !== 'number' || !Number.isFinite(w)) return null;
  if (w < -DEAD_BAND_W) return 'gives';
  if (w > DEAD_BAND_W) return 'takes';
  return 'idle';
}

/**
 * 0.6.9: a kind of the plan as it is shown: `full` = it charges from the
 * grid, but the battery is full (`plan-show.ts`).
 */
export type PlanKind = ActKind | 'full';

export interface NowMatchInput {
  /** The kind of the plan's action now; null = no plan (then no answer). */
  kind: PlanKind | null;
  /** The battery's socket now, W, + = in. */
  w: number | null;
  /** The grid meter now, W, + = taken from the grid. */
  gridW: number | null;
  socPct: number | null;
  /** The lower limit of the battery (%): at it, it cannot deliver. */
  minPct: number | null;
  /** 0.6.9: the upper limit (%), 100 when not known: at it, it is full. */
  maxPct?: number | null;
  /** The cells, W, + = charging; null without a separate reading. */
  cellsW?: number | null;
  /** 0.6.7: the panels straight on the battery (DC), W (`passesSunOn`). */
  pvDcW?: number | null;
}

export interface NowMatch {
  does: BatteryDoes;
  /** The battery's power, W (as measured, + = in). */
  w: number;
  /** It does what the plan says (`=`), or something else (`≠`). */
  same: boolean;
}

const num = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;

/**
 * 0.6.3 (measured on 22-12: 52 W at the lower limit, the cells still, and
 * "Nu" said "laadt 52 W uit het net", ≠): what the battery does, with its
 * stand-by at the lower limit read as standing still. There (`atFloor`: the
 * charge at the limit or 1 % above it, the cells within ± 50 W, or, without
 * a reading of the cells, the power coming from the grid) an intake up to
 * STANDBY_W is its own use, whatever the plan says. More, or cells that
 * charge, is charging. The page has the same rule (`nowDoesAt`).
 */
export function batteryDoesNow(
  i: Omit<NowMatchInput, 'kind'>
): BatteryDoes | null {
  const does = batteryDoes(i.w);
  if (does !== 'takes' || (num(i.w) ?? 0) > STANDBY_W) return does;
  const still = atFloor({
    kind: 'self',
    socPct: i.socPct,
    floorPct: i.minPct,
    cellsW: i.cellsW ?? null,
    socketW: i.w,
    gridW: i.gridW,
  });
  return still === null ? does : 'idle';
}

/**
 * The plan's action against what the battery does:
 * - charging from the grid: the battery takes in; 0.6.9: when it is full
 *   (at its upper limit or 1 % below it), standing still or passing its own
 *   sun on is the same: nothing more goes in;
 * - discharging or selling: it delivers;
 * - holding (also the reserve): it stands still, or the own sun charges
 *   it (the grid gives nothing then), or (0.6.7) it only passes the power
 *   of its own panels on while its cells give nothing (`passesSunOn`):
 *   its charge stays, as the plan wants;
 * - self-consumption: it delivers (0.7.4: most of it to the house: when
 *   something in the house goes off, a bit goes to the grid for some seconds,
 *   and that said "different, the app does not know why"), or the own sun
 *   charges it, or it stands still while the house needs nothing
 *   from the grid or the battery is empty.
 * Without a plan or a measured power: null (no sign at all).
 */
export function nowMatch(i: NowMatchInput): NowMatch | null {
  const w = num(i.w);
  const does = batteryDoesNow(i);
  if (i.kind === null || does === null || w === null) return null;
  const grid = num(i.gridW);
  const fromGrid = grid !== null && grid > DEAD_BAND_W;
  const toGrid =
    grid !== null && grid < -DEAD_BAND_W && -grid >= Math.abs(w) / 2;
  const soc = num(i.socPct);
  const min = num(i.minPct);
  const empty = soc !== null && min !== null && soc <= min + 1;
  const sunOn = passesSunOn({
    socketW: w,
    cellsW: i.cellsW ?? null,
    pvDcW: i.pvDcW ?? null,
  });
  const full =
    i.kind === 'full' || (soc !== null && soc >= (num(i.maxPct) ?? 100) - 1);
  let same: boolean;
  switch (i.kind) {
    case 'charge':
    case 'full':
      same = does === 'takes' || (full && (does === 'idle' || sunOn));
      break;
    case 'dis':
    case 'sell':
      same = does === 'gives';
      break;
    case 'hold':
    case 'res':
      same = does === 'idle' || (does === 'takes' && !fromGrid) || sunOn;
      break;
    default:
      same =
        does === 'gives'
          ? !toGrid
          : does === 'takes'
            ? !fromGrid
            : !fromGrid || empty;
  }
  return { does, w, same };
}

/**
 * 0.6.0: the battery "delivers" on its socket, but its cells give nothing:
 * it only passes the power of its own panels (DC) on to the house. Then
 * "levert 204 W aan het huis" is not true; the page says "geeft 204 W zon
 * door aan het huis". True when
 * - the socket gives (more than the dead band out),
 * - the cells do not discharge (standing still within the dead band, or
 *   charging), and
 * - the own panels cover what goes out (within the dead band: the two
 *   readings are not of the same second).
 * Without a separate reading of the socket, the cells or the panels: false
 * (then the page keeps "levert"). The settings page has the same rule in
 * its own script (`nowPassesSun`; test/settings/now-mix.test.ts keeps both
 * the same). Pure.
 */
export interface SunPassInput {
  /** The battery's socket (AC), W, + = in. */
  socketW: number | null;
  /** The cells of the battery, W, + = charging. */
  cellsW: number | null;
  /** The panels straight on the battery (DC), W. */
  pvDcW: number | null;
}

export function passesSunOn(i: SunPassInput): boolean {
  const socket = num(i.socketW);
  const cells = num(i.cellsW);
  const pv = num(i.pvDcW);
  if (socket === null || cells === null || pv === null) return false;
  if (batteryDoes(socket) !== 'gives') return false;
  if (cells < -DEAD_BAND_W) return false;
  return pv >= -socket - DEAD_BAND_W;
}

/**
 * 0.5.5 (owner, 18-12, screenshot "Nu" at 10 %: "App zou: leveren aan het
 * huis" while the battery stood at its lower limit): the plan says
 * self-consumption, but the battery is empty. At its lower limit (or 1 %
 * above it, as the label "accu is leeg" counts) it delivers nothing, so
 * the app's plan means standing still there. Not while it still delivers
 * (review): a battery that delivers is not empty, as the shown % is
 * rounded and its own cut-off lies below it; nor while it charges with its
 * own sun. That is self-consumption as it should be.
 */
export function selfEmpty(i: NowMatchInput): boolean {
  if (i.kind !== 'self') return false;
  const soc = num(i.socPct);
  const min = num(i.minPct);
  if (soc === null || min === null || soc > min + 1) return false;
  const does = batteryDoesNow(i);
  if (does === 'gives') return false;
  if (does === 'takes') {
    const grid = num(i.gridW);
    return grid !== null && grid > DEAD_BAND_W;
  }
  return true;
}

/**
 * 0.5.5: `nowMatch` with the plan read as it is meant: self-consumption
 * with an empty battery (`selfEmpty`) is standing still, so only standing
 * still is the same (charging from the grid there is not). `empty` says
 * the plan was read that way.
 */
export function planMatch(
  i: NowMatchInput
): (NowMatch & { empty: boolean }) | null {
  const m = nowMatch(i);
  if (m === null) return null;
  const empty = selfEmpty(i);
  return empty ? { ...m, same: m.does === 'idle', empty } : { ...m, empty };
}

/**
 * P20 (question A, "zelfconsumptie at 10 %"): one rule for "the battery
 * is empty", for every place that shows it (the label on tab Overzicht
 * and tab Plan, the sentence of tab Plan, "App zou", the widget "Thuisaccu
 * nu"). Empty when
 * - the plan (or the mode) is self-consumption,
 * - the charge is at the lower limit or 1 % above it, and
 * - the cells do not discharge: within ± 50 W, or, without a reading of
 *   the cells, the socket does not give (and takes in only its
 *   stand-by, at most STANDBY_W, from the grid, not from the own sun;
 *   more intake is real charging, not empty).
 * Without any reading of the battery only the charge counts (a plan
 * block that starts and stays at the limit). A battery that still
 * delivers is not empty: the shown % is rounded. The settings page has
 * the same rule in its own script (`nowAtFloor`; test/settings/
 * now-floor-page.test.ts keeps both the same). Display only: the plan
 * stays self-consumption, and so does what Live writes. Pure.
 */
export interface AtFloorInput {
  kind: PlanKind | null;
  socPct: number | null;
  /** The lower limit (%). */
  floorPct: number | null;
  /** The cells, W, + = charging; null without a separate reading. */
  cellsW?: number | null;
  /** The socket, W, + = in. */
  socketW?: number | null;
  /** The grid meter, W, + = taken from the grid. */
  gridW?: number | null;
}

export function atFloor(i: AtFloorInput): 'empty' | null {
  if (i.kind !== 'self') return null;
  const soc = num(i.socPct);
  const floor = num(i.floorPct);
  if (soc === null || floor === null || soc > floor + 1) return null;
  const cells = num(i.cellsW);
  if (cells !== null) return Math.abs(cells) <= DEAD_BAND_W ? 'empty' : null;
  const socket = batteryDoes(i.socketW);
  if (socket === 'gives') return null;
  if (socket === 'takes') {
    const grid = num(i.gridW);
    const w = num(i.socketW) ?? 0;
    return w <= STANDBY_W && grid !== null && grid > DEAD_BAND_W
      ? 'empty'
      : null;
  }
  return 'empty';
}

/**
 * P20 (question A, "leeg om"): when the battery reaches its lower limit
 * in the self-consumption it does now. The plan counts from the shown
 * charge, which can lag below about 25 % (`soc-track.ts`); the rows are
 * moved down by what the meters say is missing (shown − counted), so the
 * time comes from the lower of the two. `socEst` is there only when the
 * count is good for this (0.6.3: an empty moment since the battery was
 * last above 80 %); without it the shown charge counts. The end of the first quarter whose
 * charge (moved) is within half a % of the limit; null when the plan
 * does something else first, or stays above it. The page has the same
 * rule (`dsEmptyAt`); the widget "Thuisaccu nu" gets it from here. Pure.
 *
 * 0.6.7: `notBefore` = the battery was above 80 % since it was last empty
 * (`soc-high.ts`): after such a charge it gave 45 to 64 minutes longer than
 * the shown charge said (15-12 and 18-12), so the words are "niet eerder
 * dan ±" instead of "tot ±". Not when there is only no counted charge (a
 * restart of the app, a set of batteries): the time can then be too late.
 */
export interface EmptyAtInput {
  rows: ReadonlyArray<{ t: number; a: string; soc: number }>;
  nowMs: number;
  /** The shown charge the plan started from (%). */
  socPct: number | null;
  /** The counted charge of the same run (%), or null. */
  socEst: number | null;
  /** Above 80 % since it was last empty; null = not known. */
  highSinceEmpty: boolean | null;
  /** The lower limit (%); 10 when not known. */
  minPct: number | null;
}

export function emptyAt(
  i: EmptyAtInput
): { at: number; shift: number; notBefore: boolean } | null {
  const min = num(i.minPct) ?? 10;
  const soc = num(i.socPct);
  const est = num(i.socEst);
  const shift = soc !== null && est !== null && est < soc ? soc - est : 0;
  for (const row of i.rows) {
    const t = num(row?.t);
    const rs = num(Number(row?.soc));
    if (t === null || rs === null) continue;
    const tq = t < 1e11 ? t * 1000 : t;
    if (tq + 900_000 <= i.nowMs) continue;
    if (row.a !== 'SELF') return null;
    if (rs - shift <= min + 0.5) {
      return {
        at: tq + 900_000,
        shift: Math.round(shift * 10) / 10,
        notBefore: est === null && i.highSinceEmpty === true,
      };
    }
  }
  return null;
}
