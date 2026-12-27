import { describe, expect, it } from 'vitest';
import {
  DOT_CHAR_W,
  DOT_MAX_TICKS,
  DOT_MIN_SPAN,
  dotRowLayout,
  dotScale,
  dotX,
  type DotLabel,
  type DotRowIn,
} from './dot-row';

/**
 * 0.5.4 (idee 7): a row per day with dots on a euro axis. The scale over
 * all days, where an amount lands, and labels that never run into a dot,
 * the line "zonder accu", the line to a dot or each other.
 */

const W = 200;
const PAD = 10;
const LANES = [10, 22, 34];

/** The row as the page draws it: Gemeten in the middle, App above, … */
function row(
  none: number | null,
  measured: number | null,
  more: { app?: number; self?: number } = {},
  scale = { lo: 2.3, hi: 3.66 }
): DotRowIn {
  const lab = (v: number | null | undefined) =>
    typeof v === 'number' ? v.toFixed(2).replace('.', ',') : null;
  return {
    scale,
    width: W,
    pad: PAD,
    lanes: LANES,
    line: { v: none, label: lab(none) },
    marks: [
      {
        key: 'measured',
        v: measured,
        lane: 1,
        r: 5.5,
        label: lab(measured),
        join: true,
      },
      ...(more.app === undefined
        ? []
        : [{ key: 'app', v: more.app, lane: 0, r: 4.5, label: lab(more.app) }]),
      ...(more.self === undefined
        ? []
        : [
            { key: 'self', v: more.self, lane: 2, r: 5, label: lab(more.self) },
          ]),
    ],
  };
}

/** No label overlaps another in its lane or sticks out of the row. */
function clean(labels: DotLabel[], width = W): void {
  const span = (l: DotLabel): [number, number] => {
    const w = l.text.length * DOT_CHAR_W;
    return l.anchor === 'start' ? [l.x, l.x + w] : [l.x - w, l.x];
  };
  for (const l of labels) {
    const [a, b] = span(l);
    expect(a, l.key).toBeGreaterThanOrEqual(0);
    expect(b, l.key).toBeLessThanOrEqual(width);
  }
  for (const p of labels) {
    for (const q of labels) {
      if (p === q || p.y !== q.y) continue;
      const [a, b] = span(p);
      const [c, d] = span(q);
      expect(b <= c || a >= d, `${p.key} / ${q.key}`).toBe(true);
    }
  }
}

describe('the axis over all days', () => {
  it('from the lowest to the highest amount, with round numbers', () => {
    // The days of 14 to 17-12 (sketch): 2,30 … 3,66.
    const s = dotScale([2.3, 3.16, 2.51, 2.54, 3.22, 3.23, 3.18, 3.66])!;
    expect(s.lo).toBe(2.3);
    expect(s.hi).toBe(3.66);
    expect(s.ticks).toEqual([2.5, 3, 3.5]);
  });

  it('a few cents apart: at least 20 cents wide, around the middle', () => {
    const s = dotScale([3.22, 3.23, 3.18])!;
    expect(s.hi - s.lo).toBeCloseTo(DOT_MIN_SPAN, 9);
    expect((s.lo + s.hi) / 2).toBeCloseTo(3.205, 9);
    expect(s.ticks).toEqual([3.15, 3.2, 3.25, 3.3]);
    // One amount alone: the same.
    const one = dotScale([1])!;
    expect(one.lo).toBeCloseTo(0.9, 9);
    expect(one.hi).toBeCloseTo(1.1, 9);
    expect(one.ticks).toEqual([0.9, 1, 1.1]);
  });

  it('never more than 4 numbers, never fewer than 2 over a wider span', () => {
    for (let lo = -3; lo < 4; lo += 0.37) {
      for (const span of [0.21, 0.5, 0.9, 1.3, 2.2, 4.7, 9, 23, 61]) {
        const s = dotScale([lo, lo + span])!;
        expect(s.ticks.length, `${lo} ${span}`).toBeLessThanOrEqual(
          DOT_MAX_TICKS
        );
        expect(s.ticks.length, `${lo} ${span}`).toBeGreaterThanOrEqual(2);
        for (const t of s.ticks) {
          expect(t).toBeGreaterThanOrEqual(s.lo - 1e-9);
          expect(t).toBeLessThanOrEqual(s.hi + 1e-9);
        }
      }
    }
  });

  it('negative amounts (a sunny day that earned money) count as they are', () => {
    const s = dotScale([-0.8, 0.4, -0.1])!;
    expect(s.lo).toBe(-0.8);
    expect(s.hi).toBe(0.4);
    expect(s.ticks).toEqual([-0.5, 0]);
  });

  it('skips what is not an amount; nothing at all gives null', () => {
    expect(dotScale([null, undefined, NaN, 'x', Infinity])).toBeNull();
    expect(dotScale([])).toBeNull();
    expect(dotScale([null, 2, 'x', 3])).toMatchObject({ lo: 2, hi: 3 });
  });
});

describe('where an amount lands', () => {
  it('from pad to width − pad, on 0,1 px', () => {
    const s = { lo: 2, hi: 4 };
    expect(dotX(s, W, PAD, 2)).toBe(10);
    expect(dotX(s, W, PAD, 4)).toBe(190);
    expect(dotX(s, W, PAD, 3)).toBe(100);
    expect(dotX(s, W, PAD, 2.333)).toBe(40);
    // A scale without width does not divide by 0.
    expect(dotX({ lo: 3, hi: 3 }, W, PAD, 3)).toBe(10);
  });
});

describe('one row', () => {
  it('wo 16-12: the dot right of the line, its label further right', () => {
    const r = dotRowLayout(row(2.3, 3.16));
    expect(r.lineX).toBe(10);
    expect(r.marks).toEqual([{ key: 'measured', x: 123.8, y: 22 }]);
    const m = r.labels.find(l => l.key === 'measured')!;
    expect(m).toMatchObject({ text: '3,16', anchor: 'start', y: 22 });
    expect(m.x).toBeGreaterThan(123.8 + 5.5);
    // The line's label in an empty lane (the top), away from the dot: no
    // room on the left at 10 px, so on the right.
    const n = r.labels.find(l => l.key === 'none')!;
    expect(n).toMatchObject({ text: '2,30', y: 10, anchor: 'start' });
    clean(r.labels);
  });

  it('a dot left of the line (cheaper): its label on the left', () => {
    const r = dotRowLayout(row(3.22, 2.9));
    const m = r.labels.find(l => l.key === 'measured')!;
    expect(m.anchor).toBe('end');
    expect(m.x).toBeLessThan(r.marks[0]!.x);
    // The line's label away from the dot: right of the line.
    const n = r.labels.find(l => l.key === 'none')!;
    expect(n.anchor).toBe('start');
    expect(n.x).toBeGreaterThan(r.lineX!);
    clean(r.labels);
  });

  it('at the right edge, with the line to it on the left: just above the dot', () => {
    const r = dotRowLayout(row(3.0, 3.66));
    const dot = r.marks[0]!;
    const m = r.labels.find(l => l.key === 'measured')!;
    // No room right of 190 px, the line to the dot on the left: in the
    // lane above, ending at the dot's right edge.
    expect(m).toMatchObject({ y: 10, anchor: 'end', x: dot.x + 5.5 });
    // The line's label still fits in that lane, on the other side.
    expect(r.labels.find(l => l.key === 'none')).toMatchObject({ y: 10 });
    clean(r.labels);
    // Without the line to the dot it stays in its lane, on the left.
    const free = row(3.0, 3.66);
    free.marks = [{ ...free.marks[0]!, join: false }];
    const f = dotRowLayout(free).labels.find(l => l.key === 'measured')!;
    expect(f).toMatchObject({ anchor: 'end', y: 22 });
    clean(dotRowLayout(free).labels);
  });

  it('all three dots: each label in its own lane, the line label where it fits', () => {
    const r = dotRowLayout(row(2.9, 3.16, { app: 2.51, self: 2.54 }));
    expect(r.marks.map(m => [m.key, m.y])).toEqual([
      ['measured', 22],
      ['app', 10],
      ['self', 34],
    ]);
    expect(r.labels.map(l => l.key).sort()).toEqual([
      'app',
      'measured',
      'none',
      'self',
    ]);
    clean(r.labels);
  });

  it('no room for the line label (every lane taken near it): left out', () => {
    // wo 16-12 with all three: the line at the left end, App and
    // Zelfconsumptie just right of it, the line to Gemeten in the middle.
    const r = dotRowLayout(row(2.3, 3.16, { app: 2.51, self: 2.54 }));
    expect(r.labels.map(l => l.key).sort()).toEqual([
      'app',
      'measured',
      'self',
    ]);
    clean(r.labels);
  });

  it('the same amount as the line: the dot on it, labels still apart', () => {
    const r = dotRowLayout(row(3.0, 3.0, { app: 3.0, self: 3.0 }));
    expect(new Set(r.marks.map(m => m.x))).toEqual(new Set([r.lineX]));
    clean(r.labels);
  });

  it('without a line (no amount without a battery): dots only', () => {
    const r = dotRowLayout(row(null, 3.16));
    expect(r.lineX).toBeNull();
    expect(r.marks).toHaveLength(1);
    expect(r.labels.map(l => l.key)).toEqual(['measured']);
  });

  it('a dot without an amount (no meter) is not drawn', () => {
    const r = dotRowLayout(row(2.3, null, { app: 2.51 }));
    expect(r.marks.map(m => m.key)).toEqual(['app']);
    clean(r.labels);
  });

  it('without labels: the places only (the dumbbell)', () => {
    const r = dotRowLayout({
      scale: { lo: 2.3, hi: 3.66 },
      width: W,
      pad: PAD,
      lanes: [16],
      line: { v: 3.03 },
      marks: [
        { key: 'actual', v: 3.62, lane: 0, r: 5.5 },
        { key: 'app', v: 3.34, lane: 0, r: 5 },
      ],
    });
    expect(r.marks.map(m => m.x)).toEqual([
      dotX({ lo: 2.3, hi: 3.66 }, W, PAD, 3.62),
      dotX({ lo: 2.3, hi: 3.66 }, W, PAD, 3.34),
    ]);
    expect(r.labels).toEqual([]);
  });

  it('a lane that does not exist draws nothing', () => {
    const r = dotRowLayout({
      ...row(2.3, 3.16),
      marks: [{ key: 'x', v: 3, lane: 5, r: 4, label: '3,00' }],
    });
    expect(r.marks).toEqual([]);
    expect(r.labels.map(l => l.key)).toEqual(['none']);
  });

  it('many rows of random days: never an overlap, never outside the row', () => {
    let seed = 7;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 400; i++) {
      const v = () => Math.round((1 + rnd() * 3) * 100) / 100;
      const days = [v(), v(), v(), v()];
      const s = dotScale(days)!;
      const r = dotRowLayout(
        row(days[0]!, days[1]!, { app: days[2]!, self: days[3]! }, s)
      );
      clean(r.labels);
      // A label never covers the line.
      for (const l of r.labels) {
        const w = l.text.length * DOT_CHAR_W;
        const [a, b] = l.anchor === 'start' ? [l.x, l.x + w] : [l.x - w, l.x];
        expect(b <= r.lineX! - 2 || a >= r.lineX! + 2, l.key).toBe(true);
      }
    }
  });
});
