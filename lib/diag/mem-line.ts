import type { Aggregate, AggregateLevel } from '../db/types';

/**
 * 0.6.1: the memory of the last 48 hours for a small line on tab Systeem
 * (Database). From the quarter summaries of two values the app already
 * records each minute (recorder/service.ts `internalSamples`):
 *  - app/heap_used_mb: the JavaScript heap in use, the quarter's mean;
 *    it goes up and down, so it shows whether memory is freed;
 *  - app/max_rss_mb: the peak since the app started, the quarter's
 *    highest; it can only rise until a restart.
 * Two values × at most 192 quarters, read only when the page asks (the
 * recorder status, while tab Systeem or Accu is open), through api.ts's
 * cache. Pure: no Homey, no clock.
 */

export const MEM_LINE_HOURS = 48;
export const HEAP_KEY = 'app/heap_used_mb';
export const PEAK_KEY = 'app/max_rss_mb';

/** [quarter start (epoch s), MB] */
export type MemPoint = [number, number];

export interface MemLine {
  fromS: number;
  toS: number;
  heap: MemPoint[];
  peak: MemPoint[];
}

/** What it needs of the database (Storage has it). */
export interface MemLineSource {
  listSignals(): ReadonlyArray<{ id: number; key: string }>;
  readAggregatesFor(
    level: AggregateLevel,
    signalIds: readonly number[],
    fromS: number,
    toS: number
  ): Aggregate[];
}

const tenth = (v: number): number => Math.round(v * 10) / 10;

function points(
  rows: readonly Aggregate[],
  id: number,
  pick: (a: Aggregate) => number | null
): MemPoint[] {
  const out: MemPoint[] = [];
  for (const row of rows) {
    if (row.signalId !== id) continue;
    const v = pick(row);
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue;
    out.push([row.ts, tenth(v)]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

/**
 * The line up to `nowS`, or null when neither value was recorded in that
 * time (a new install, or the recorder off).
 */
export function memoryLine(
  source: MemLineSource,
  nowS: number
): MemLine | null {
  const toS = Math.floor(nowS);
  const fromS = toS - MEM_LINE_HOURS * 3600;
  let heapId: number | null = null;
  let peakId: number | null = null;
  for (const s of source.listSignals()) {
    if (s.key === HEAP_KEY) heapId = s.id;
    else if (s.key === PEAK_KEY) peakId = s.id;
  }
  const ids = [heapId, peakId].filter((v): v is number => v !== null);
  if (ids.length === 0) return null;
  const rows = source.readAggregatesFor('quarter', ids, fromS, toS);
  const heap = heapId === null ? [] : points(rows, heapId, a => a.mean);
  const peak = peakId === null ? [] : points(rows, peakId, a => a.max);
  if (heap.length === 0 && peak.length === 0) return null;
  return { fromS, toS, heap, peak };
}
