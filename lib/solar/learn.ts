import type { ModelSeries, SolarModel } from './open-meteo';

/**
 * Learning the own solar forecast from the own meter (0.3.1,
 * steps 2–3), and looking back to see how good it would have been.
 *
 * Per plane and weather model a factor: measured ÷ forecast over the last
 * 14 days that were measured in full (raw forecast = sun on the plane
 * W/m² ÷ 1000 × kWp). It takes in what the weather models get wrong on
 * average, and what the panels lose (inverter, heat, dirt, shade): the
 * fixed 0.9 of the earlier scripts becomes a measured number per plane.
 *
 * Per model a weight: 1 ÷ its mean daily error after its factor, over the
 * same days (PV Forecast's "models that were right here count more").
 *
 * Looking back is walk-forward: each day is predicted with what was learned
 * from the days before it only, so the result is what the app would really
 * have known at the time.
 *
 * 0.4.27: on top of this a correction per sun position
 * (`position.ts`), steering by the last hour (`nowcast.ts`) and the low
 * value reached on 9 of 10 days (`advice.ts`); hours in which a full
 * battery or a negative price may have held the panels back count on
 * neither side (`curtailed.ts`). Not per weather type: over 41 autumn days
 * it gained nothing (15-12).
 */

export const LEARN_WINDOW_DAYS = 14;
export const LEARN_MIN_DAYS = 5;
/** ◐ Rule of thumb for panels (performance ratio) until learned. */
export const DEFAULT_FACTOR = 0.8;
const FACTOR_MIN = 0.1;
const FACTOR_MAX = 2;
const MAE_FLOOR = 0.05; // kWh: no model takes all the weight
const HOUR_MS = 3_600_000;

export type ModelValues = Partial<Record<SolarModel, number | null>>;
export type ModelNumbers = Partial<Record<SolarModel, number>>;

/**
 * Raw forecast per model for one local day (kWh): the hours whose mean
 * lies inside [dayStartMs, dayEndMs), × kWp ÷ 1000. Null for a model with
 * a gap in the day. 0.4.27: without the hours (start, epoch s) that `skip`
 * names.
 */
export function dailyRaw(
  series: ModelSeries,
  kwp: number,
  dayStartMs: number,
  dayEndMs: number,
  skip?: ReadonlySet<number>
): ModelValues {
  const out: ModelValues = {};
  const idx: number[] = [];
  series.t.forEach((t, i) => {
    if (t - HOUR_MS >= dayStartMs && t <= dayEndMs) idx.push(i);
  });
  const hoursInDay = Math.round((dayEndMs - dayStartMs) / HOUR_MS);
  for (const [m, values] of Object.entries(series.values) as Array<
    [SolarModel, Array<number | null>]
  >) {
    if (idx.length < hoursInDay) {
      out[m] = null;
      continue;
    }
    let sum = 0;
    let gap = false;
    for (const i of idx) {
      if (skip?.has((series.t[i]! - HOUR_MS) / 1000)) continue;
      const v = values[i];
      if (v === null || v === undefined) gap = true;
      else sum += v;
    }
    out[m] = gap ? null : (sum * kwp) / 1000;
  }
  return out;
}

export interface PlaneDay {
  date: string;
  /** Measured kWh; null when not measured in full (or no meter). */
  meas: number | null;
  raw: ModelValues;
}

export interface Trained {
  /** Per plane, per model: measured ÷ forecast. */
  factors: ModelNumbers[];
  /** Per model, together 1. */
  weights: ModelNumbers;
  /** Per model: mean daily error (kWh, all measured planes together). */
  mae: ModelNumbers;
  /** Days learned from. */
  days: number;
}

const clamp = (x: number): number =>
  Math.min(FACTOR_MAX, Math.max(FACTOR_MIN, x));

/**
 * The planes to learn from (indexes). 0.4.27: one with fewer than `minDays`
 * days that count is treated as not measured. A day counts only when every
 * measured plane has it, and the panels on a battery that is full by day
 * may have a few such days: they would take the roof's days away too.
 */
const measuredPlanes = (
  planes: readonly PlaneDay[][],
  minDays: number
): number[] =>
  planes.flatMap((p, i) =>
    p.filter(d => d.meas !== null).length >= Math.max(1, minDays) ? [i] : []
  );

/**
 * What can be learned from the days before index `before`. Planes are
 * index-aligned lists of the same dates. A plane without (enough) measured
 * days keeps the rule-of-thumb factor. Null with fewer than `minDays` days.
 */
export function train(
  planes: readonly PlaneDay[][],
  before: number,
  window = LEARN_WINDOW_DAYS,
  minDays = LEARN_MIN_DAYS
): Trained | null {
  const measured = measuredPlanes(planes, minDays);
  if (measured.length === 0) return null;
  const days: number[] = [];
  for (let j = Math.min(before, planes[0]!.length) - 1; j >= 0; j--) {
    if (measured.every(p => planes[p]![j]!.meas !== null)) days.push(j);
    if (days.length >= window) break;
  }
  if (days.length < minDays) return null;

  const models = new Set<SolarModel>();
  for (const p of planes)
    for (const j of days)
      for (const m of Object.keys(p[j]!.raw) as SolarModel[]) models.add(m);

  const factors: ModelNumbers[] = planes.map(() => ({}));
  const mae: ModelNumbers = {};
  for (const m of models) {
    let ok = true;
    for (let p = 0; p < planes.length; p++) {
      if (!measured.includes(p)) {
        factors[p]![m] = DEFAULT_FACTOR;
        continue;
      }
      let sr = 0;
      let sm = 0;
      let n = 0;
      for (const j of days) {
        const r = planes[p]![j]!.raw[m];
        if (r === null || r === undefined) continue;
        sr += r;
        sm += planes[p]![j]!.meas!;
        n++;
      }
      if (n < minDays || sr < 0.05) {
        ok = false;
        break;
      }
      factors[p]![m] = clamp(sm / sr);
    }
    if (!ok) {
      for (const f of factors) delete f[m];
      continue;
    }
    let err = 0;
    let n = 0;
    for (const j of days) {
      let pred = 0;
      let meas = 0;
      let gap = false;
      for (const p of measured) {
        const r = planes[p]![j]!.raw[m];
        if (r === null || r === undefined) gap = true;
        else pred += factors[p]![m]! * r;
        meas += planes[p]![j]!.meas!;
      }
      if (gap) continue;
      err += Math.abs(pred - meas);
      n++;
    }
    if (n === 0) {
      for (const f of factors) delete f[m];
      continue;
    }
    mae[m] = err / n;
  }
  const inv = (Object.entries(mae) as Array<[SolarModel, number]>).map(
    ([m, e]) => [m, 1 / Math.max(MAE_FLOOR, e)] as const
  );
  const total = inv.reduce((s, [, w]) => s + w, 0);
  if (total === 0) return null;
  const weights: ModelNumbers = {};
  for (const [m, w] of inv) weights[m] = w / total;
  return { factors, weights, mae, days: days.length };
}

/** The same factors with every model counting the same. */
export function equalWeights(t: Trained): Trained {
  const ms = Object.keys(t.weights) as SolarModel[];
  const weights: ModelNumbers = {};
  for (const m of ms) weights[m] = 1 / ms.length;
  return { ...t, weights };
}

/** Factor and weight per model for plane `p`: learned, or the rule of thumb. */
export function planeMix(
  trained: Trained | null,
  p: number,
  models: readonly SolarModel[]
): Array<{ m: SolarModel; f: number; w: number }> {
  if (trained === null) {
    return models.map(m => ({ m, f: DEFAULT_FACTOR, w: 1 / models.length }));
  }
  return models
    .filter(
      m =>
        trained.weights[m] !== undefined &&
        trained.factors[p]?.[m] !== undefined
    )
    .map(m => ({ m, f: trained.factors[p]![m]!, w: trained.weights[m]! }));
}

/** Weighted forecast of one value per model; null when no model has one. */
export function mixValue(
  values: ModelValues,
  mix: ReadonlyArray<{ m: SolarModel; f: number; w: number }>
): number | null {
  let num = 0;
  let den = 0;
  for (const { m, f, w } of mix) {
    const v = values[m];
    if (v === null || v === undefined) continue;
    num += w * f * v;
    den += w;
  }
  return den > 0 ? num / den : null;
}

export interface BacktestDay {
  date: string;
  meas: number;
  pred: number;
  /** The same with every model counting the same. */
  equal: number;
  /** Each model alone, after its own factor. */
  byModel: ModelNumbers;
  planes: Array<{ meas: number | null; pred: number | null }>;
}

export interface BacktestSummary {
  days: number;
  measKwh: number;
  predKwh: number;
  /** (predicted − measured) ÷ measured, %. */
  biasPct: number;
  /** Mean daily error, kWh. */
  mae: number;
  maeEqual: number;
  maeByModel: ModelNumbers;
}

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** Walk-forward look back over the days of `planes`. */
export function backtest(
  planes: readonly PlaneDay[][],
  window = LEARN_WINDOW_DAYS,
  minDays = LEARN_MIN_DAYS
): {
  list: BacktestDay[];
  summary: BacktestSummary | null;
  trained: Trained | null;
  /** 0.4.27: per day (index) what was known then, where it was predicted. */
  trainedBy: Array<Trained | null>;
} {
  const n = planes[0]?.length ?? 0;
  const list: BacktestDay[] = [];
  const trainedBy: Array<Trained | null> = Array<null>(n).fill(null);
  const measured = measuredPlanes(planes, minDays);
  for (let j = 0; j < n; j++) {
    if (measured.length === 0) break;
    if (measured.some(p => planes[p]![j]!.meas === null)) continue;
    const t = train(planes, j, window, minDays);
    if (t === null) continue;
    const models = Object.keys(t.weights) as SolarModel[];
    const eq = equalWeights(t);
    const perPlane = measured.map(p => ({
      meas: planes[p]![j]!.meas,
      pred: mixValue(planes[p]![j]!.raw, planeMix(t, p, models)),
      equal: mixValue(planes[p]![j]!.raw, planeMix(eq, p, models)),
    }));
    if (perPlane.some(x => x.pred === null || x.equal === null)) continue;
    trainedBy[j] = t;
    const byModel: ModelNumbers = {};
    for (const m of models) {
      let s = 0;
      let gap = false;
      for (const p of measured) {
        const r = planes[p]![j]!.raw[m];
        if (r === null || r === undefined) gap = true;
        else s += t.factors[p]![m]! * r;
      }
      if (!gap) byModel[m] = r3(s);
    }
    list.push({
      date: planes[0]![j]!.date,
      meas: r3(perPlane.reduce((s, x) => s + x.meas!, 0)),
      pred: r3(perPlane.reduce((s, x) => s + x.pred!, 0)),
      equal: r3(perPlane.reduce((s, x) => s + x.equal!, 0)),
      byModel,
      planes: planes.map((p, i) => {
        const k = measured.indexOf(i);
        return k < 0
          ? { meas: null, pred: null }
          : {
              meas: perPlane[k]!.meas,
              pred: r3(perPlane[k]!.pred!),
            };
      }),
    });
  }
  const trained = n > 0 ? train(planes, n, window, minDays) : null;
  if (list.length === 0) return { list, summary: null, trained, trainedBy };
  const meas = list.reduce((s, d) => s + d.meas, 0);
  const pred = list.reduce((s, d) => s + d.pred, 0);
  const mae = (f: (d: BacktestDay) => number | undefined): number | null => {
    const errs = list
      .map(d => {
        const v = f(d);
        return v === undefined ? null : Math.abs(v - d.meas);
      })
      .filter((x): x is number => x !== null);
    return errs.length === 0
      ? null
      : errs.reduce((s, e) => s + e, 0) / errs.length;
  };
  const maeByModel: ModelNumbers = {};
  const models = new Set<SolarModel>();
  for (const d of list)
    for (const m of Object.keys(d.byModel) as SolarModel[]) models.add(m);
  for (const m of models) {
    const v = mae(d => d.byModel[m]);
    if (v !== null) maeByModel[m] = r3(v);
  }
  return {
    list,
    trained,
    trainedBy,
    summary: {
      days: list.length,
      measKwh: r3(meas),
      predKwh: r3(pred),
      biasPct: meas > 0 ? Math.round(((pred - meas) / meas) * 1000) / 10 : 0,
      mae: r3(mae(d => d.pred)!),
      maeEqual: r3(mae(d => d.equal)!),
      maeByModel,
    },
  };
}
