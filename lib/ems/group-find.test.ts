import { describe, expect, it } from 'vitest';
import { findGroup, findOutages, outageMembers, type QN } from './group-find';

const Q = 900;
const s = (iso: string): number => Date.parse(`${iso}+01:00`) / 1000;
const FROM = s('2026-12-12T20:00:00');
const TO = s('2026-12-13T12:00:00');

/** Minutes with a reading per quarter; silent in the given spans. */
function minutes(
  silent: Array<[string, string]> = [],
  from = FROM,
  to = TO
): QN[] {
  const gaps = silent.map(([a, b]) => [s(a), s(b)] as const);
  const out: QN[] = [];
  for (let ts = from; ts < to; ts += Q) {
    let n = 0;
    for (let t = ts; t < ts + Q; t += 60) {
      if (!gaps.some(([a, b]) => t >= a && t < b)) n++;
    }
    out.push({ ts, n });
  }
  return out;
}

// The night of 13-12 as the app recorded it: the group out at 04:24.
const DAILY: [string, string] = ['2026-12-13T11:00:00', '2026-12-13T11:02:00'];
const BACK = '2026-12-13T07:51:00';
const p1 = minutes();
const socket = minutes([['2026-12-13T04:26:00', BACK]]);
const PLUGS = [
  { id: 'laptop', q: minutes([['2026-12-13T04:26:00', BACK]]) },
  { id: 'droger', q: minutes([['2026-12-13T04:34:00', BACK], DAILY]) },
  { id: 'vaatwasser', q: minutes([['2026-12-13T04:35:00', BACK], DAILY]) },
  { id: 'wasmachine', q: minutes([['2026-12-13T04:35:00', BACK], DAILY]) },
  { id: 'kitchen', q: minutes([['2026-12-13T04:35:00', BACK], DAILY]) },
  { id: 'schuur', q: minutes([['2026-12-13T04:35:00', BACK], DAILY]) },
  // Silent since the evening before: nothing to say about it.
  { id: 'carport', q: minutes([['2026-12-12T22:41:00', BACK]]) },
  // Silent too, but back while the group was still off: not on it.
  {
    id: 'lights',
    q: minutes([['2026-12-12T22:31:00', '2026-12-13T07:35:00']]),
  },
  { id: 'koelkast', q: minutes([DAILY]) },
];

describe('which plugs are on the group (0.4.27)', () => {
  it('the outage of 13-12: 04:26-07:51, six plugs with it', () => {
    const found = findOutages(socket, p1);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      fromS: s('2026-12-13T04:26:00'),
      toS: s(BACK),
    });
    expect(outageMembers(found[0]!, socket, p1, PLUGS)).toEqual({
      fromS: s('2026-12-13T04:26:00'),
      toS: s(BACK),
      sure: [
        'laptop',
        'droger',
        'vaatwasser',
        'wasmachine',
        'kitchen',
        'schuur',
      ],
      unsure: ['carport'],
    });
  });

  it('a test of half an hour is enough, whenever it starts', () => {
    for (const off of ['10:01', '10:07', '10:14']) {
      const a = s(`2026-12-13T${off}:00`);
      const iso = (x: number): string =>
        new Date((x + 3600) * 1000).toISOString().slice(0, 19);
      const gone = (after: number): Array<[string, string]> => [
        [iso(a + after * 60), iso(a + 31 * 60)],
      ];
      const sock = minutes(gone(2));
      const o = findOutages(sock, p1);
      expect(o).toHaveLength(1);
      const r = outageMembers(o[0]!, sock, p1, [
        { id: 'quick', q: minutes(gone(2)) },
        { id: 'slow', q: minutes(gone(11)) },
        { id: 'other', q: minutes([DAILY]) },
      ]);
      expect(r).toMatchObject({ sure: ['quick', 'slow'], unsure: [] });
    }
  });

  it('a short gap, or the app itself off, is no outage', () => {
    expect(findOutages(minutes([DAILY]), p1)).toEqual([]);
    expect(
      findOutages(minutes([['2026-12-13T10:00:00', '2026-12-13T10:12:00']]), p1)
    ).toEqual([]);
    // Everything silent: the app or Homey was off.
    expect(findOutages(socket, socket)).toEqual([]);
    // The plug was never there before it.
    expect(findOutages(minutes([['2026-12-12T20:00:00', BACK]]), p1)).toEqual(
      []
    );
    expect(findOutages([], p1)).toEqual([]);
  });

  it('takes the newest outage that other plugs went along with', () => {
    // On 13-12 at 10:00 only the battery's plug lost its Wi-Fi for an hour.
    const sock = minutes([
      ['2026-12-13T04:26:00', BACK],
      ['2026-12-13T10:00:00', '2026-12-13T11:00:00'],
    ]);
    expect(findOutages(sock, p1).map(o => o.fromS)).toEqual([
      s('2026-12-13T10:00:00'),
      s('2026-12-13T04:26:00'),
    ]);
    const rows = new Map([
      [1, sock],
      [2, p1],
      ...PLUGS.map((p, i) => [10 + i, p.q] as const),
    ]);
    const asked: Array<[number, number]> = [];
    const storage = {
      readAggregatesFor: (
        _l: string,
        ids: readonly number[],
        from: number,
        to: number
      ) => {
        if (ids[0]! >= 10) asked.push([ids.length, to - from]);
        return rows
          .get(ids[0]!)!
          .filter(q => q.ts >= from && q.ts < to)
          .map(q => ({ signalId: ids[0]!, ...q }));
      },
    } as unknown as Parameters<typeof findGroup>[0];
    const r = findGroup(
      storage,
      { socket: 1, p1: 2 },
      PLUGS.map((p, i) => ({ id: p.id, signalId: 10 + i })),
      TO
    );
    expect(r?.sure).toHaveLength(6);
    expect(r?.unsure).toEqual(['carport']);
    // One plug at a time, and only the hours around it.
    expect(Math.max(...asked.map(a => a[0]))).toBe(1);
    expect(Math.max(...asked.map(a => a[1]))).toBeLessThanOrEqual(13 * 3600);
    expect(findGroup(storage, { socket: 2, p1: 2 }, [], TO)).toBeNull();
  });
});
