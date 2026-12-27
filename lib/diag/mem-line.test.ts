import { describe, expect, it } from 'vitest';
import type { Aggregate } from '../db/types';
import {
  HEAP_KEY,
  MEM_LINE_HOURS,
  memoryLine,
  PEAK_KEY,
  type MemLineSource,
} from './mem-line';

/** 0.6.1: the memory line of tab Systeem, from the quarter summaries. */

const NOW = Date.parse('2026-12-21T19:15:00Z') / 1000;

function agg(signalId: number, ts: number, v: Partial<Aggregate>): Aggregate {
  return {
    signalId,
    ts,
    n: 15,
    mean: null,
    min: null,
    max: null,
    first: null,
    last: null,
    delta: null,
    rise: null,
    ...v,
  };
}

function source(rows: Aggregate[], keys = [HEAP_KEY, PEAK_KEY]) {
  const asked: { ids: readonly number[]; fromS: number; toS: number }[] = [];
  const src: MemLineSource = {
    listSignals: () => [
      { id: 3, key: 'dev-1/measure_power' },
      ...keys.map((key, i) => ({ id: 10 + i, key })),
    ],
    readAggregatesFor: (level, ids, fromS, toS) => {
      expect(level).toBe('quarter');
      asked.push({ ids, fromS, toS });
      return rows.filter(r => ids.includes(r.signalId));
    },
  };
  return { src, asked };
}

describe('memoryLine', () => {
  it('heap by its mean, the peak by its highest, per quarter, oldest first', () => {
    const q = NOW - 3600;
    const { src, asked } = source([
      agg(11, q + 900, { mean: 136.34, max: 136.34 }),
      agg(10, q + 900, { mean: 25.06, max: 31 }),
      agg(10, q, { mean: 24.31, max: 29 }),
      agg(11, q, { mean: 134, max: 134.3 }),
      agg(3, q, { mean: 900 }),
    ]);
    const line = memoryLine(src, NOW);
    expect(line).toEqual({
      fromS: NOW - MEM_LINE_HOURS * 3600,
      toS: NOW,
      heap: [
        [q, 24.3],
        [q + 900, 25.1],
      ],
      peak: [
        [q, 134.3],
        [q + 900, 136.3],
      ],
    });
    // Only the two values, only the last 48 hours: one read.
    expect(asked).toEqual([
      { ids: [10, 11], fromS: NOW - 48 * 3600, toS: NOW },
    ]);
  });

  it('nothing recorded yet: null, and no read without the values', () => {
    const none = source([], []);
    expect(memoryLine(none.src, NOW)).toBeNull();
    expect(none.asked).toHaveLength(0);
    expect(memoryLine(source([]).src, NOW)).toBeNull();
  });

  it('a quarter without a value, or a broken one, is left out', () => {
    const q = NOW - 900;
    const line = memoryLine(
      source([
        agg(10, q, { mean: null }),
        agg(10, q - 900, { mean: Number.NaN }),
        agg(11, q, { max: 120 }),
      ]).src,
      NOW
    );
    expect(line?.heap).toEqual([]);
    expect(line?.peak).toEqual([[q, 120]]);
  });
});
