import type { Aggregate, RawRow, SignalKind } from '../db/types';

/**
 * Pure summary arithmetic, no storage. The recorder writes a raw value only
 * when it changed, and always at the first recorded minute of a quarter
 * (see recorder.ts). A quarter is therefore self-contained: within it, the
 * value of a signal at a recorded minute is the last raw value written at
 * or before that minute. A null raw value means "unknown from here on".
 */

/** Plain numbers from recorded minutes, in time order. */
export function minuteValues(
  minutes: readonly number[],
  rows: readonly RawRow[]
): number[] {
  const sorted = [...rows].sort((a, b) => a.ts - b.ts);
  const values: number[] = [];
  let pointer = 0;
  let current: number | null | undefined;
  for (const minute of minutes) {
    while (pointer < sorted.length) {
      const row = sorted[pointer];
      if (row === undefined || row.ts > minute) break;
      current = row.value;
      pointer += 1;
    }
    if (typeof current === 'number') values.push(current);
  }
  return values;
}

function round(value: number): number {
  // Twelve significant digits: hides float noise from the averaging and
  // the counter sums without touching real resolution (Wh on a kWh meter).
  return Number(value.toPrecision(12));
}

export function summarizeValues(
  signalId: number,
  ts: number,
  kind: SignalKind,
  values: readonly number[],
  previous: number | null
): Aggregate {
  const aggregate: Aggregate = {
    signalId,
    ts,
    n: values.length,
    mean: null,
    min: null,
    max: null,
    first: null,
    last: null,
    delta: null,
    rise: null,
  };
  if (values.length === 0) return aggregate;

  let sum = 0;
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    sum += v;
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const first = values[0] as number;
  const last = values[values.length - 1] as number;
  aggregate.mean = round(sum / values.length);
  aggregate.min = min;
  aggregate.max = max;
  aggregate.first = first;
  aggregate.last = last;

  if (kind === 'counter') {
    const start = previous ?? first;
    aggregate.delta = round(last - start);
    let rise = 0;
    let before = start;
    for (const v of values) {
      if (v > before) rise += v - before;
      before = v;
    }
    aggregate.rise = round(rise);
  }
  return aggregate;
}

export interface QuarterInput {
  ts: number;
  // Recorded minutes of this quarter.
  minutes: readonly number[];
  // Raw rows of this quarter, any order, any signal.
  raw: readonly RawRow[];
  kinds: ReadonlyMap<number, SignalKind>;
  // Per signal, the last value of the quarter before (counters start from
  // it, so no energy falls between two quarters).
  previous: ReadonlyMap<number, number | null>;
}

export function summarizeQuarter(input: QuarterInput): Aggregate[] {
  const bySignal = new Map<number, RawRow[]>();
  for (const row of input.raw) {
    const list = bySignal.get(row.signalId) ?? [];
    list.push(row);
    bySignal.set(row.signalId, list);
  }
  const out: Aggregate[] = [];
  for (const [signalId, rows] of [...bySignal].sort((a, b) => a[0] - b[0])) {
    const kind = input.kinds.get(signalId) ?? 'gauge';
    out.push(
      summarizeValues(
        signalId,
        input.ts,
        kind,
        minuteValues(input.minutes, rows),
        input.previous.get(signalId) ?? null
      )
    );
  }
  return out;
}

/**
 * Quarters into an hour, or hours into a day, for one signal. Means are
 * weighted by their number of minutes; counter deltas and rises add up.
 */
export function rollup(
  signalId: number,
  ts: number,
  parts: readonly Aggregate[]
): Aggregate {
  const sorted = [...parts].sort((a, b) => a.ts - b.ts);
  const result: Aggregate = {
    signalId,
    ts,
    n: 0,
    mean: null,
    min: null,
    max: null,
    first: null,
    last: null,
    delta: null,
    rise: null,
  };
  let weighted = 0;
  for (const part of sorted) {
    result.n += part.n;
    if (part.mean !== null && part.n > 0) weighted += part.mean * part.n;
    if (part.min !== null) {
      result.min =
        result.min === null ? part.min : Math.min(result.min, part.min);
    }
    if (part.max !== null) {
      result.max =
        result.max === null ? part.max : Math.max(result.max, part.max);
    }
    if (result.first === null && part.first !== null) result.first = part.first;
    if (part.last !== null) result.last = part.last;
    if (part.delta !== null)
      result.delta = round((result.delta ?? 0) + part.delta);
    if (part.rise !== null) result.rise = round((result.rise ?? 0) + part.rise);
  }
  if (result.n > 0) result.mean = round(weighted / result.n);
  return result;
}

/** Rolls up every signal found in `parts` into periods starting at `ts`. */
export function rollupAll(
  ts: number,
  parts: readonly Aggregate[]
): Aggregate[] {
  const bySignal = new Map<number, Aggregate[]>();
  for (const part of parts) {
    const list = bySignal.get(part.signalId) ?? [];
    list.push(part);
    bySignal.set(part.signalId, list);
  }
  return [...bySignal]
    .sort((a, b) => a[0] - b[0])
    .map(([signalId, list]) => rollup(signalId, ts, list));
}
