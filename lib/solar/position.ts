import { verdict, type ErrorPair, type Verdict } from './verdict';

/**
 * 0.4.27: a correction per position of the sun. The
 * day factor (`learn.ts`) gets the total of a day right, but not where in
 * the day it falls: on the owner's Homey the roof gave 0 Wh between 08:00 and 10:00 on
 * 09–12 December, against 240 Wh expected (trees or houses in the morning).
 *
 * One small table per roof plane, on top of the day factor: per direction
 * of the sun (15°, about an hour) and per height band the ratio measured ÷
 * expected, pulled towards 1 while there is little to go on. The position
 * and not the clock: at 09:30 the sun stands at 5° in December and at 23°
 * in March, and shade follows the sun. The table is scaled so that it only
 * moves energy within the day; the day total stays the day factor's.
 */

const EL_EDGES = [5, 10, 20, 35, 50]; // degrees: six height bands
/** Degrees of direction per column: about one hour of sun. */
export const AZ_STEP = 15;
export const POS_WINDOW_DAYS = 28;
export const POS_MIN_DAYS = 5;
const HALF_LIFE_DAYS = 14;
const SHRINK_WH_PER_KWP = 40;
const C_MAX = 2.5;

/** Column (direction) and cell (direction × height) of a sun position. */
export function cellOf(az: number, el: number): { col: number; cell: number } {
  const col = Math.floor((((az % 360) + 360) % 360) / AZ_STEP);
  const band = EL_EDGES.filter(x => el >= x).length;
  return { col, cell: col * 10 + band };
}

/** One hour of one past day: forecast (as known then) and meter. */
export interface HourCell {
  az: number;
  el: number;
  predWh: number;
  measWh: number;
}

/** Per day the hours that count; null = not measured per hour that day. */
export type PositionDay = readonly HourCell[] | null;

export interface PositionModel {
  cols: Record<number, number>;
  cells: Record<number, number>;
  /** Days it was learned from. */
  days: number;
}

interface Sum {
  f: number;
  m: number;
  n: number;
}

function shrink(prior: number, s: Sum, k: number): number {
  if (s.f <= 0) return prior;
  const c = prior + (s.m / s.f - prior) * (s.f / (s.f + k)) * (s.n / (s.n + 1));
  return Math.min(C_MAX, Math.max(0, c));
}

/** Learned from the days before index `before`; null with too few. */
export function trainPosition(
  days: readonly PositionDay[],
  before: number,
  kwp: number
): PositionModel | null {
  const cols = new Map<number, Sum>();
  const cells = new Map<number, Sum>();
  const used: Array<{ w: number; hours: readonly HourCell[] }> = [];
  const add = (
    map: Map<number, Sum>,
    id: number,
    seen: Set<number>,
    x: HourCell,
    w: number
  ): void => {
    const s = map.get(id) ?? { f: 0, m: 0, n: 0 };
    s.f += w * x.predWh;
    s.m += w * x.measWh;
    if (!seen.has(id)) s.n += 1;
    seen.add(id);
    map.set(id, s);
  };
  const from = Math.max(0, before - POS_WINDOW_DAYS);
  for (let j = Math.min(before, days.length) - 1; j >= from; j--) {
    const hours = days[j];
    if (!hours) continue;
    const w = 0.5 ** ((before - 1 - j) / HALF_LIFE_DAYS);
    used.push({ w, hours });
    const seenCols = new Set<number>();
    const seenCells = new Set<number>();
    for (const x of hours) {
      const { col, cell } = cellOf(x.az, x.el);
      add(cols, col, seenCols, x, w);
      add(cells, cell, seenCells, x, w);
    }
  }
  if (used.length < POS_MIN_DAYS) return null;
  const k = SHRINK_WH_PER_KWP * kwp;
  const model: PositionModel = { cols: {}, cells: {}, days: used.length };
  for (const [id, s] of cols) model.cols[id] = shrink(1, s, k);
  for (const [id, s] of cells) {
    model.cells[id] = shrink(model.cols[Math.floor(id / 10)] ?? 1, s, k);
  }
  // The day factor keeps the level: the table only moves energy in the day.
  let num = 0;
  let den = 0;
  for (const { w, hours } of used) {
    for (const x of hours) {
      num += w * x.predWh;
      den += w * x.predWh * positionFactor(model, x.az, x.el);
    }
  }
  const g = den > 0 ? num / den : 1;
  for (const map of [model.cols, model.cells]) {
    for (const id of Object.keys(map).map(Number)) {
      map[id] = Math.round(Math.min(C_MAX, map[id]! * g) * 1000) / 1000;
    }
  }
  return model;
}

/** The factor for a sun position; never seen: its direction, else 1. */
export function positionFactor(
  m: PositionModel | null,
  az: number,
  el: number
): number {
  if (m === null) return 1;
  const { col, cell } = cellOf(az, el);
  return m.cells[cell] ?? m.cols[col] ?? 1;
}

export interface PositionPlane {
  kwp: number;
  /** Index-aligned over the planes: the same dates. */
  days: readonly PositionDay[];
}

/**
 * Looking back day by day: the error per hour (added up per day) without
 * and with the table that the days before gave, and the table of today.
 */
export function positionBacktest(
  planes: readonly PositionPlane[],
  wasUsed: boolean
): { verdict: Verdict; tables: Array<PositionModel | null> } {
  const n = planes[0]?.days.length ?? 0;
  const pairs: ErrorPair[] = [];
  const total: ErrorPair = { before: 0, after: 0 };
  for (let j = 0; j < n; j++) {
    if (planes.some(p => !p.days[j])) continue;
    const models = planes.map(p => trainPosition(p.days, j, p.kwp));
    if (models.every(m => m === null)) continue;
    const pair: ErrorPair = { before: 0, after: 0 };
    let meas = 0;
    let before = 0;
    let after = 0;
    planes.forEach((p, i) => {
      for (const x of p.days[j]!) {
        const y = x.predWh * positionFactor(models[i]!, x.az, x.el);
        pair.before += Math.abs(x.predWh - x.measWh) / 1000;
        pair.after += Math.abs(y - x.measWh) / 1000;
        meas += x.measWh;
        before += x.predWh;
        after += y;
      }
    });
    pairs.push(pair);
    total.before += Math.abs(before - meas) / 1000;
    total.after += Math.abs(after - meas) / 1000;
  }
  const perDay = (x: number): number => x / Math.max(1, pairs.length);
  return {
    verdict: verdict(pairs, wasUsed, undefined, {
      before: perDay(total.before),
      after: perDay(total.after),
    }),
    tables: planes.map(p => trainPosition(p.days, p.days.length, p.kwp)),
  };
}
