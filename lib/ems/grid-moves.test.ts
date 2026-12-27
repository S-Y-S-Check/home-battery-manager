import { describe, expect, it } from 'vitest';
import type { Aggregate, RawRow, SignalRow } from '../db/types';
import { GridWatch, MOVES_W, type GridStore } from './grid-moves';

const KEY = 'bat/measure_power.grid';
const NOW = Date.parse('2026-12-17T12:00:00Z');
const S = NOW / 1000;

/** A recorder that keeps `quarters` and `raw` of the meter. */
function store(o: {
  quarters?: Array<[number, number, number]>; // minutes ago, min, max
  raw?: Array<[number, number | null]>; // minutes ago, W
}): GridStore & { reads: number } {
  const signal = {
    id: 7,
    key: KEY,
    firstSeen: S - 3 * 86_400,
    lastSeen: S,
  } as SignalRow;
  const self = {
    reads: 0,
    listSignals: () => [signal],
    readAggregatesFor: (_l: string, ids: readonly number[], from: number) => {
      self.reads++;
      return (o.quarters ?? [])
        .map(([ago, min, max]) => ({
          signalId: 7,
          ts: S - ago * 60,
          n: 15,
          min,
          max,
          last: max,
        }))
        .filter(a => ids.includes(7) && a.ts >= from) as Aggregate[];
    },
    readRaw: (from: number, to: number) =>
      (o.raw ?? [])
        .map(([ago, value]) => ({ signalId: 7, ts: S - ago * 60, value }))
        .concat([{ signalId: 8, ts: S - 60, value: 5000 }])
        .filter(r => r.ts >= from && r.ts < to) as RawRow[],
  };
  return self as unknown as GridStore & { reads: number };
}
/** Three hours is what counts: 12 quarters. */
const zeros = (n: number): Array<[number, number, number]> =>
  Array.from({ length: n }, (_, i) => [15 * (i + 1), 0, 0]);

describe('does the grid meter move', () => {
  it('no meter is chosen', () => {
    expect(new GridWatch().look(null, store({}), NOW).state).toBe('none');
  });

  it('a battery without a meter: 0 W all day', () => {
    expect(
      new GridWatch().look(
        KEY,
        store({ quarters: zeros(12), raw: [[1, 0]] }),
        NOW
      )
    ).toEqual({ state: 'still', w: 0, flat: true });
  });

  it('always the same number, also when it is not 0', () => {
    const same = zeros(12).map(
      ([a]) => [a, 413, 413] as [number, number, number]
    );
    expect(new GridWatch().look(KEY, store({ quarters: same }), NOW)).toEqual({
      state: 'still',
      w: 413,
      flat: true,
    });
  });

  it('a few watts of noise is no measuring', () => {
    const noise = zeros(12).map(
      ([a]) => [a, -3, 4] as [number, number, number]
    );
    expect(
      new GridWatch().look(KEY, store({ quarters: noise }), NOW).state
    ).toBe('still');
  });

  it('a real meter, also around 0 W with a battery that evens it out', () => {
    const q: Array<[number, number, number]> = zeros(12);
    q[8] = [135, -8, MOVES_W - 8];
    expect(new GridWatch().look(KEY, store({ quarters: q }), NOW).state).toBe(
      'moves'
    );
  });

  it('a meter that stopped this morning is none', () => {
    const q: Array<[number, number, number]> = [...zeros(12), [195, 0, 3000]];
    expect(new GridWatch().look(KEY, store({ quarters: q }), NOW).state).toBe(
      'still'
    );
    // Nor what the plan runs read before that.
    const w = new GridWatch();
    for (let min = 300; min >= 0; min -= 5) {
      w.saw(KEY, min > 190 ? 200 + min : 250, NOW - min * 60_000);
    }
    expect(w.look(KEY, null, NOW)).toEqual({
      state: 'still',
      w: 250,
      flat: true,
    });
  });

  it('the app was off all night: not seen yet is something else', () => {
    // The last quarter it has of the meter is of nine hours ago.
    const s = store({ quarters: [[540, 0, 900]], raw: [[1, 180]] });
    expect(new GridWatch().look(KEY, s, NOW)).toEqual({
      state: 'new',
      w: 180,
      flat: true,
    });
  });

  it('a quiet night with a battery that evens it out', () => {
    // As measured: 5 W up and down in a quarter, the fridge once in an hour.
    const q = zeros(12).map(
      ([a], i) => [a, -3, i % 4 === 0 ? 25 : 2] as [number, number, number]
    );
    expect(new GridWatch().look(KEY, store({ quarters: q }), NOW).state).toBe(
      'moves'
    );
  });

  it('who has just begun: a kettle is enough, within a minute', () => {
    const w = new GridWatch();
    const before = store({
      raw: [
        [4, 310],
        [3, 311],
      ],
    });
    expect(w.look(KEY, before, NOW)).toEqual({ state: 'new', w: 311 });
    const after = store({
      raw: [
        [4, 310],
        [3, 311],
        [1, 2350],
      ],
    });
    expect(w.look(KEY, after, NOW + 60_000).state).toBe('moves');
  });

  it('without the database: what the plan runs read themselves', () => {
    const w = new GridWatch();
    w.saw(KEY, 0, NOW - 600_000);
    w.saw(KEY, 0, NOW - 300_000);
    expect(w.look(KEY, null, NOW)).toEqual({ state: 'new', w: 0, flat: true });
    w.saw(KEY, null, NOW);
    w.saw(KEY, 900, NOW + 300_000);
    expect(w.look(KEY, null, NOW + 300_000).state).toBe('moves');
    // Another meter is chosen: that one has to prove itself.
    expect(w.look('p1/measure_power', null, NOW + 300_000).state).toBe('new');
  });

  it('a meter that moved is not read again for a quarter of an hour', () => {
    const s = store({ quarters: [[30, 0, 900]] });
    const w = new GridWatch();
    for (let i = 0; i < 29; i++) w.look(KEY, s, NOW + i * 30_000);
    expect(s.reads).toBe(1);
    w.look(KEY, s, NOW + 930_000);
    expect(s.reads).toBe(2);
  });
});
