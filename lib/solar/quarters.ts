import { mixValue, type ModelValues } from './learn';
import type { ModelSeries, SolarModel } from './open-meteo';

/**
 * From the hourly sun per model to watts per quarter for the planner
 * (0.3.1). Each hour is the weighted mix of the models (factor and weight
 * as learned, `learn.ts`), × kWp. An hourly value is the mean of the hour
 * before its timestamp, so it belongs to the middle of that hour; quarters
 * are interpolated between those middles (PBTH shifts by half an hour for
 * the same reason).
 */

const HOUR_MS = 3_600_000;
const QUARTER_MS = 900_000;

/** Mean power (W) of one hour of one plane; null when no model has one. */
export function mixedHourW(
  series: ModelSeries,
  i: number,
  kwp: number,
  mix: ReadonlyArray<{ m: SolarModel; f: number; w: number }>
): number | null {
  const values: ModelValues = {};
  for (const [m, list] of Object.entries(series.values) as Array<
    [SolarModel, Array<number | null>]
  >) {
    values[m] = list[i] ?? null;
  }
  const v = mixValue(values, mix);
  return v === null ? null : v * kwp; // W/m² ÷ 1000 × kWp × 1000 = W
}

/**
 * Mean power (W) per hour of one plane; null where no model has a value.
 * 0.4.27: `position` = the factor per hour for the sun's position.
 */
export function mixedHourlyW(
  series: ModelSeries,
  kwp: number,
  mix: ReadonlyArray<{ m: SolarModel; f: number; w: number }>,
  position: readonly number[] | null = null
): Array<number | null> {
  return series.t.map((_, i) => {
    const w = mixedHourW(series, i, kwp, mix);
    return w === null || position === null ? w : w * (position[i] ?? 1);
  });
}

/**
 * Watts per quarter from `startMs` (a quarter start), `n` quarters:
 * linear between the middles of the hours, 0 outside the series.
 */
export function hourlyToQuarters(
  t: readonly number[],
  watts: ReadonlyArray<number | null>,
  startMs: number,
  n: number
): number[] {
  const centre = t.map(x => x - HOUR_MS / 2);
  const out: number[] = [];
  let k = 0;
  for (let i = 0; i < n; i++) {
    const m = startMs + i * QUARTER_MS + QUARTER_MS / 2;
    while (k + 1 < centre.length && centre[k + 1]! <= m) k++;
    if (centre.length === 0 || m < t[0]! - HOUR_MS || m >= t[t.length - 1]!) {
      out.push(0);
      continue;
    }
    const a = watts[k] ?? 0;
    if (m < centre[k]!) {
      out.push(Math.max(0, a)); // first half of the first hour
      continue;
    }
    if (k + 1 >= centre.length) {
      out.push(Math.max(0, a)); // second half of the last hour
      continue;
    }
    const b = watts[k + 1] ?? 0;
    const x = (m - centre[k]!) / (centre[k + 1]! - centre[k]!);
    out.push(Math.max(0, a + (b - a) * x));
  }
  return out;
}

/** kWh of the hours whose mean lies inside [startMs, endMs). */
export function energyKwh(
  t: readonly number[],
  watts: ReadonlyArray<number | null>,
  startMs: number,
  endMs: number
): number | null {
  let sum = 0;
  let n = 0;
  t.forEach((x, i) => {
    if (x - HOUR_MS < startMs || x > endMs) return;
    const w = watts[i];
    if (w === null || w === undefined) return;
    sum += w / 1000;
    n++;
  });
  return n === 0 ? null : sum;
}
