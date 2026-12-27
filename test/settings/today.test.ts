import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openSettings } from './page-runner';

/**
 * 0.7.0 (settings/today.js): the day of the battery in one drawing; 0.7.2: low,
 * with what the battery does as a band at the top, the price behind the line of
 * the charge, and above it why the plan does this. Measured up to now, the plan
 * after it. Tested here on numbers:
 * nothing is ever drawn outside the drawing, whatever comes in; a day has as
 * many quarters as the clock gives it; what is not known is not drawn as if
 * it is; and every quarter can be told in words.
 */

interface Cell {
  t: number;
  past: boolean;
  now: boolean;
  by: 'measured' | 'plan' | null;
  kind: string | null;
  w: number | null;
  from: number | null;
  to: number | null;
  soc: number | null;
  p: number | null;
  est: boolean;
  use: number | null;
  sun: number | null;
  sunMeasured: boolean;
  next?: boolean;
}
interface Run {
  key: string;
  says?: string;
  tone?: string;
  past?: boolean;
  from: number;
  to: number;
  x0: number;
  x1: number;
}
interface Bar {
  i: number;
  x: number;
  y: number;
  w: number;
  h: number;
  est: boolean;
  past: boolean;
}
/** A lane: its top and its foot. */
interface Lane {
  top: number;
  base: number;
}
interface Layout {
  w: number;
  h: number;
  n: number;
  x0: number;
  x1: number;
  top: number;
  base: number;
  band: Lane;
  soc: Lane;
  power: Lane | null;
  runs: Run[];
  gaps: Run[];
  level: Array<{
    past: boolean;
    from: number;
    to: number;
    pts: Array<[number, number]>;
  }>;
  bars: Bar[];
  zero: number | null;
  lo: [number, number] | null;
  hi: [number, number] | null;
  flat: boolean;
  sun: { was: boolean; will: boolean } | null;
  suns: Array<{
    measured: boolean;
    from: number;
    to: number;
    pts: Array<[number, number]>;
  }>;
  use: Array<Array<[number, number]>>;
  useMax: number;
  now: number | null;
  night: number | null;
  full: number;
  empty: number;
  res: number | null;
  x: (i: number) => number;
  y: (soc: number) => number;
  at: (px: number) => number;
}
interface Notes {
  high: number;
  hooks: Array<{ x0: number; x1: number; tone: string }>;
  words: Array<{
    x: number;
    y: number;
    w: number;
    parts: Array<[string, boolean]>;
  }>;
  arrow: { x0: number; x1: number; y: number } | null;
  lead: { x: number; y0: number; y1: number } | null;
  said: string;
}
interface Today {
  Q: number;
  TONE: Record<string, string>;
  span: (
    now: number,
    k: number,
    iso: (ms: number) => string
  ) => { start: number; end: number; n: number };
  cells: (r: unknown, o: object) => Cell[];
  course: (cells: Cell[]) => Array<{
    kind: string | null;
    start: number;
    end: number;
    by: number;
    full: number | null;
    up: { by: number; end: number };
    down: { by: number; end: number };
  }>;
  layout: (cells: Cell[], box: object) => Layout;
  words: (
    p: object,
    c: Cell
  ) => { head: string; lines: string[]; sun: string; more: string };
  prices: (p: object, cells: Cell[]) => string;
  story: (p: object, cells: Cell[]) => string;
  later: (
    p: object,
    cells: Cell[]
  ) => { tone: string; says: string; text: string } | null;
  notes: (p: object, cells: Cell[], o: object) => Notes | null;
  reaches: (o: object) => boolean;
}

const s = openSettings();
const T = s.page.HbmToday as Today;
const Q = T.Q;
const plain = <V>(x: V): V => JSON.parse(JSON.stringify(x)) as V;
const iso = (ms: number): string => s.page.dsIso(new Date(ms)) as string;
const hm = (ms: number): string => s.page.hhmm(ms) as string;
const at = (d: string): number => new Date(d).getTime();

describe('the quarters of a day', () => {
  const span = (now: string, k = 0) => {
    const x = T.span(at(now), k, iso);
    return [iso(x.start), hm(x.start), x.n, iso(x.end - 1), hm(x.end)];
  };

  it('from midnight to midnight, at any moment of it', () => {
    for (const t of ['00:00', '00:14', '12:00', '23:45', '23:59'])
      expect(span(`2026-12-24T${t}`), t).toEqual([
        '2026-12-24',
        '00:00',
        96,
        '2026-12-24',
        '00:00',
      ]);
    expect(span('2026-12-31T18:00', 1)).toEqual([
      '2027-01-01',
      '00:00',
      96,
      '2027-01-01',
      '00:00',
    ]);
  });

  it('92 when the clock goes forward, 100 when it goes back', () => {
    expect(span('2027-03-28T01:30')[2]).toBe(92);
    expect(span('2027-03-28T12:00')[2]).toBe(92);
    expect(span('2026-10-25T00:00')[2]).toBe(100);
    expect(span('2026-10-25T23:59')[2]).toBe(100);
    // Seen from the day before, and from the day itself to the next.
    expect(span('2027-03-27T20:00', 1)).toEqual([
      '2027-03-28',
      '00:00',
      92,
      '2027-03-28',
      '00:00',
    ]);
    expect(span('2026-10-25T20:00', 1)[2]).toBe(96);
  });

  it('asks the page for the date: a day of another time zone', () => {
    // The Homey in Sydney, the phone here: midnight there.
    const sydney = (ms: number): string =>
      new Intl.DateTimeFormat('sv-SE', { timeZone: 'Australia/Sydney' }).format(
        new Date(ms)
      );
    const x = T.span(Date.UTC(2026, 11, 24, 16), 0, sydney);
    expect(new Date(x.start).toISOString()).toBe('2026-12-24T13:00:00.000Z');
    expect(x.n).toBe(96);
  });
});

/** An answer of the app for 24-12-2026, now 17:40, with parts to change. */
const DAY0 = at('2026-12-24T00:00');
const NOW = at('2026-12-24T17:40');
const q = (k: number): number => DAY0 + k * Q;
const kind = (row: { a: string; soc: number; f?: number }): string =>
  s.page.actKind(row.a, row.soc, null, row.f === 1) as string;
const opts = (over: object = {}) => ({
  start: DAY0,
  end: DAY0 + 96 * Q,
  now: NOW,
  kind,
  use: () => null,
  ...over,
});
const rows = (from: number, list: Array<[string, number, object?]>) =>
  list.map(([a, soc, more], i) => ({
    t: q(from + i),
    a,
    soc,
    p: 0.3,
    rw: 0,
    dw: 0,
    ...more,
  }));
const answer = (over: object = {}) => ({
  status: {
    last: { soc: 50, min: 10, max: 100 },
    plan: { rows: rows(70, [['SELF', 48]]) },
    prices: {
      intervalMin: 15,
      days: [{ start: DAY0, q: Array.from({ length: 96 }, () => 0.25) }],
    },
  },
  today: [],
  sun: [],
  ...over,
});
const cells = (r: unknown, over: object = {}): Cell[] =>
  T.cells(r, opts(over)) as Cell[];
const kinds = (r: unknown, from: number, to: number): Array<string | null> =>
  cells(r)
    .slice(from, to)
    .map(c => c.kind);

describe('what is known of a quarter', () => {
  it('before now what was measured, after it the plan', () => {
    const list = cells(
      answer({
        today: [
          { t: q(68), soc: 60, w: -500 },
          { t: q(69), soc: 56, w: -500 },
        ],
      })
    );
    expect(list).toHaveLength(96);
    expect(plain(list[69])).toMatchObject({
      past: true,
      now: false,
      by: 'measured',
      kind: 'self',
      w: -500,
      from: 60,
      to: 56,
      soc: 56,
    });
    // 17:30 to 17:45 is now: of the plan, from where the measurement ended.
    expect(plain(list[70])).toMatchObject({
      past: false,
      now: true,
      by: 'plan',
      kind: 'self',
      from: 56,
      to: 48,
    });
    expect(list.filter(c => c.now)).toHaveLength(1);
    expect(list[71]).toMatchObject({ by: null, kind: null, to: null });
  });

  it('a gap in the measurement stays a gap: an older plan is not what happened', () => {
    const list = cells(
      answer({
        status: {
          last: { soc: 50, min: 10 },
          plan: { rows: rows(20, Array(76).fill(['HOLD', 50])) },
        },
        today: [
          { t: q(10), soc: 40, w: 0 },
          { t: q(30), soc: 45, w: 0 },
        ],
      })
    );
    expect(list[20]).toMatchObject({ by: null, to: null });
    // After a gap it starts anew, not with a line from before it.
    expect(list[30]).toMatchObject({ by: 'measured', from: 45, to: 45 });
    // The last hour may not be summed up yet: then the plan, as the plan.
    expect(list.slice(65, 71).map(c => c.by)).toEqual([
      null,
      null,
      'plan',
      'plan',
      'plan',
      'plan',
    ]);
  });

  it('the power says what it did; its stand-by is no charging', () => {
    const today = [
      [20, 30],
      [-39, 30],
      [-41, 29],
      [150, 30],
      [151, 31],
      [0, 10],
      [30, 11],
      [0, 99],
      [null, 60],
      [null, 65],
      [null, 60],
    ].map(([w, soc], i) => ({ t: q(i), w, soc }));
    expect(kinds(answer({ today }), 0, 11)).toEqual([
      'hold',
      'hold',
      'self',
      'hold',
      'charge',
      'empty',
      'empty',
      'full',
      'self', // only the charge known, and it fell
      'charge',
      'self',
    ]);
  });

  it('the plan: the sun that charges, nothing to do, empty and full', () => {
    const r = answer({
      status: {
        last: { soc: 50, min: 10, max: 100 },
        plan: {
          rows: rows(70, [
            ['SELF', 48],
            ['SELF', 50, { dw: 400 }], // more than it gives: its own sun
            ['SELF', 50],
            ['HOLD', 50.1, { dw: 20 }], // a trifle of sun: it waits
            ['HOLD', 52, { dw: 400 }],
            ['G2400', 60],
            ['G2400', 100, { f: 1 }],
            ['SELF', 100],
            ['D800', 97],
            ['D2400', 90, { tr: 1 }],
            ['SELF', 10.5],
            ['SELF', 10.5],
          ]),
        },
      },
    });
    expect(kinds(r, 70, 82)).toEqual([
      'self',
      'sun',
      'idle',
      'hold',
      'sun',
      'charge',
      'full',
      'full',
      'dis',
      'sell',
      'self',
      'empty',
    ]);
    expect(cells(r)[78]!.w).toBe(800);
    expect(cells(r)[79]!.w).toBe(2400);
  });

  it('a fixed power gives nothing any more once the battery is empty', () => {
    // A block of the week schedule that lasts longer than the charge: the
    // plan goes on with D600, at 10 %.
    const r = answer({
      status: {
        last: { soc: 12, min: 10, max: 100 },
        plan: {
          rows: rows(70, [
            ['D600', 10.4],
            ['D600', 10],
            ['D600', 10],
            ['D600', 10, { dw: 90 }],
            ['D600', 12, { dw: 1400 }], // more sun than it gives
            ['D600', 12, { dw: 700 }], // as much: it gives, the sun fills up
            ['D800', 10, { tr: 1 }],
            ['D800', 10, { tr: 1 }],
          ]),
        },
      },
    });
    expect(kinds(r, 70, 78)).toEqual([
      'dis',
      'dis',
      'empty',
      'empty',
      'dis',
      'dis',
      'sell',
      'empty',
    ]);
  });

  it('a plan of hours ago does not make the sun shine now', () => {
    // Measured 40 %, while the plan of 14:00 thought 70 %.
    const r = answer({
      status: {
        last: { soc: 70 },
        plan: {
          rows: rows(69, [
            ['SELF', 71],
            ['SELF', 70],
          ]),
        },
      },
      today: [{ t: q(69), soc: 40, w: -100 }],
    });
    expect(cells(r)[70]).toMatchObject({ kind: 'self', from: 40, to: 70 });
  });

  it('the price: of the day, else of the plan, and then it may be a guess', () => {
    const r = answer({
      status: {
        last: {},
        plan: {
          rows: rows(70, [
            ['SELF', 48, { p: 0.4, g: 1 }],
            ['SELF', 48, { p: '0.41', g: 1 }],
            ['SELF', 48, { p: null }],
          ]),
        },
        prices: {
          intervalMin: 60,
          days: [null, { start: DAY0, q: Array(18).fill(0.2).concat('x') }],
        },
      },
    });
    const list = cells(r);
    // Prices per hour: four quarters each. A known one is no guess.
    expect(list[3]).toMatchObject({ p: 0.2, est: false });
    expect(list[70]).toMatchObject({ p: 0.2, est: false });
    expect(list[71]!.p).toBe(0.2);
    const none = cells(
      answer({ status: { ...(r.status as object), prices: null } })
    );
    expect(none[70]).toMatchObject({ p: 0.4, est: true });
    expect(none[71]).toMatchObject({ p: 0.41, est: true });
    expect(none[72]).toMatchObject({ p: null, est: false });
    expect(none[3]!.p).toBeNull();
  });

  it('a price day with a hole: every price at its own quarter', () => {
    // Homey gave no price of 03:45 to 04:00: 95 prices, and which each is.
    const at = Array.from({ length: 96 }, (_, i) => i).filter(i => i !== 15);
    const r = answer({
      status: {
        prices: {
          intervalMin: 15,
          days: [{ start: DAY0, q: at.map(i => 0.1 + i / 1000), at }],
        },
      },
    });
    const list = cells(r);
    expect(list[14]!.p).toBeCloseTo(0.114, 6);
    expect(list[15]!.p).toBeNull();
    expect(list[16]!.p).toBeCloseTo(0.116, 6);
    expect(list[95]!.p).toBeCloseTo(0.195, 6);
  });

  it('anything odd in the answer is nothing known', () => {
    for (const r of [
      null,
      {},
      { status: null },
      { status: { plan: { rows: [null, {}, { t: 'x' }] } }, today: 'x' },
      { today: [null, { t: q(3) }, { t: q(4), soc: 'x' }], sun: [{}] },
    ]) {
      const list = cells(r);
      expect(list).toHaveLength(96);
      expect(list.every(c => c.by === null && c.p === null)).toBe(true);
    }
  });
});

/** A source of numbers that is the same in every run. */
function random(seed: number): () => number {
  let x = seed;
  return () => {
    x = (x * 1103515245 + 12345) % 2147483648;
    return x / 2147483648;
  };
}

describe('nothing is ever drawn outside the drawing', () => {
  const KINDS = Object.keys(T.TONE);
  /** A day with holes, jumps and numbers that cannot be. */
  function odd(rnd: () => number, n: number): Cell[] {
    const pick = <V>(list: V[]): V => list[Math.floor(rnd() * list.length)]!;
    const wild = (): number => pick([0, 10, 100, -5, 140, rnd() * 100]);
    const money = pick([0.3, 0.02, 5]);
    const low = pick([0, -0.2, 0.1]);
    let level: number | null = null;
    return Array.from({ length: n }, (_, i): Cell => {
      const known = rnd() > 0.15;
      const to = known ? wild() : null;
      const from = to === null ? null : (level ?? to);
      level = to;
      return {
        t: DAY0 + i * Q,
        past: i < n / 2,
        now: i === Math.ceil(n / 2),
        by: known ? 'plan' : null,
        kind: known ? pick(KINDS) : null,
        w: null,
        from,
        to,
        soc: to,
        p: rnd() > 0.2 ? low + rnd() * money : null,
        est: rnd() > 0.8,
        use: rnd() > 0.2 ? rnd() * pick([0, 1000, 20_000]) : null,
        sun: rnd() > 0.2 ? rnd() * pick([0, 90, 6000, 90_000]) : null,
        sunMeasured: i < n / 2,
      };
    });
  }

  it('600 days of random numbers, of 92, 96 and 100 quarters, 280 to 700 wide', () => {
    const rnd = random(7);
    for (let day = 0; day < 600; day++) {
      const n = [92, 96, 100][day % 3]!;
      const list = odd(rnd, n);
      const box = {
        big: rnd() > 0.5,
        above: [0, 20, 34, 48][day % 4],
        w: 280 + Math.round(rnd() * 420),
        now: DAY0 + rnd() * n * Q,
        min: [undefined, 0, 10, -3][day % 4],
        max: [undefined, 100, 95, 130][day % 4],
        res: [null, 0, 30, 250][day % 4],
        left: 8 + 7 * (3 + (day % 4)),
        right: day % 2 ? 1 : 30,
        sunKwh: day % 2 ? 0.5 : null,
      };
      const g = T.layout(list, box);
      const inside = (x: number, y: number, what: string): void => {
        if (
          !(x >= 0 && x <= g.w && y >= 0 && y <= g.h) ||
          !Number.isFinite(x + y)
        )
          throw new Error(`day ${day}: ${what} at ${x}, ${y}`);
      };
      for (const r of g.level) {
        r.pts.forEach(([x, y]) => {
          inside(x, y, 'the charge');
          expect(y).toBeGreaterThanOrEqual(g.soc.top);
          expect(y).toBeLessThan(g.soc.base);
        });
        // It goes from left to right, a point per quarter.
        expect(r.pts).toHaveLength(r.to - r.from + 1);
        r.pts.reduce((a, b) => {
          expect(b[0]).toBeGreaterThan(a[0]);
          return b;
        });
      }
      for (const b of g.bars) {
        inside(b.x, b.y, 'a bar');
        inside(b.x + b.w, b.y + b.h, 'the end of a bar');
        // In the lane of the charge, and never up to its top.
        expect(b.y).toBeGreaterThan(g.soc.top + 10);
        expect(b.y + b.h).toBeLessThanOrEqual(g.soc.base + 0.02);
        expect(b.h).toBeGreaterThanOrEqual(1);
      }
      // The lanes stand under each other, and what is above them has its room.
      const lanes = [g.band, g.soc, g.power].filter(x => x !== null);
      lanes.reduce((a, b) => {
        expect(b.top).toBeGreaterThan(a.base);
        return b;
      });
      expect([g.top, g.base]).toEqual([g.band.top, lanes.at(-1)!.base]);
      expect(g.top).toBeGreaterThan(box.above!);
      // The sun and the use: in their own lane, clear of the others.
      for (const [x, y] of [...g.suns.flatMap(r => r.pts), ...g.use.flat()]) {
        inside(x, y, 'the sun or the use');
        expect(y).toBeGreaterThanOrEqual(g.power!.top);
        expect(y).toBeLessThanOrEqual(g.power!.base);
      }
      for (const y of [g.full, g.empty, g.res, g.zero, g.lo?.[1], g.hi?.[1]])
        if (typeof y === 'number') inside(g.x0, y, 'a line');
      inside(g.now!, g.top, 'now');
      // Every quarter once: in the shape, or in a gap.
      const seen = [...g.runs, ...g.gaps].flatMap(r =>
        Array.from({ length: r.to - r.from }, (_, i) => r.from + i)
      );
      expect(seen.sort((a, b) => a - b)).toEqual(
        Array.from({ length: n }, (_, i) => i)
      );
      // The quarter under a point, also under one beside the drawing.
      for (let i = 0; i < n; i += 7)
        expect(g.at((g.x(i) + g.x(i + 1)) / 2)).toBe(i);
      expect([g.at(-50), g.at(g.w + 50)]).toEqual([0, n - 1]);
    }
  });

  it('a day without anything: no shape, no bars, no error', () => {
    const g = T.layout([], { w: 343 });
    expect(plain([g.runs, g.gaps, g.bars, g.use, g.now, g.lo])).toEqual([
      [],
      [],
      [],
      [],
      null,
      null,
    ]);
  });
});

describe('the band, the charge and the bars', () => {
  const box = { w: 343, now: NOW, min: 10, max: 100 };
  const day = (f: (i: number) => Partial<Cell>): Cell[] =>
    Array.from({ length: 96 }, (_, i) => ({
      t: q(i),
      past: i < 70,
      now: i === 70,
      by: 'plan' as const,
      kind: 'hold',
      w: null,
      from: 50,
      to: 50,
      soc: 50,
      p: 0.25,
      est: false,
      use: null,
      sun: null,
      sunMeasured: false,
      ...f(i),
    }));

  it('one stretch per thing it does, and one break at now', () => {
    const g = T.layout(
      day(i => ({ kind: i < 20 ? 'charge' : i < 80 ? 'self' : 'sell' })),
      box
    );
    expect(g.runs.map(r => [r.key, r.from, r.to])).toEqual([
      ['in-past', 0, 20],
      ['out-past', 20, 70],
      ['out', 70, 80],
      ['sell', 80, 96],
    ]);
    // Next to each other without a hole.
    g.runs.reduce((a, b) => {
      expect(b.x0).toBe(a.x1);
      return b;
    });
    expect(g.runs[0]!.x0).toBe(g.x0);
    expect(g.runs.at(-1)!.x1).toBe(g.x1);
  });

  it('higher is fuller; an empty battery still shows as a thin line', () => {
    const g = T.layout(
      day(() => ({ from: 0, to: 0, soc: 0 })),
      { ...box, min: 0 }
    );
    expect(g.y(100)).toBe(g.soc.top);
    expect(g.y(100)).toBeLessThan(g.y(50));
    expect(g.level[0]!.pts[0]![1]).toBe(g.soc.base - 2);
    expect(g.empty).toBe(g.soc.base);
    // The band does not get lower with it: the plan stays in sight.
    expect(g.band.base - g.band.top).toBe(16);
    expect(
      T.layout(
        day(() => ({})),
        box
      ).empty
    ).toBe(g.y(10));
  });

  it('the bars: dearer is higher, below zero they hang down', () => {
    const g = T.layout(
      day(i => ({ p: i < 48 ? 0.1 + i / 480 : -0.05 })),
      box
    );
    const [first, dear, below] = [g.bars[0]!, g.bars[47]!, g.bars[60]!];
    expect(dear.h).toBeGreaterThan(first.h);
    expect(dear.y + dear.h).toBeCloseTo(g.zero!, 1);
    expect(below.y).toBeCloseTo(g.zero!, 1);
    expect(below.y + below.h).toBeCloseTo(g.empty, 1);
    // Without one below zero they all stand on the lower limit.
    const above = T.layout(
      day(i => ({ p: 0.1 + i / 960 })),
      box
    );
    expect(above.zero).toBeNull();
    for (const b of above.bars) expect(b.y + b.h).toBeCloseTo(above.empty, 1);
  });

  it('a day of one price has bars of one height', () => {
    const g = T.layout(
      day(() => ({ p: 0.27 })),
      box
    );
    expect(g.flat).toBe(true);
    expect(new Set(g.bars.map(b => b.h)).size).toBe(1);
    expect(g.bars[0]!.h).toBeGreaterThan(5);
    expect(g.bars[0]!.h).toBeLessThan(g.soc.base - g.soc.top);
  });

  it('now: where the day is; not on another day', () => {
    const list = day(() => ({}));
    const g = T.layout(list, box);
    const share = (NOW - DAY0) / (96 * Q);
    expect(g.now).toBeCloseTo(g.x0 + (g.x1 - g.x0) * share, 1);
    expect(T.layout(list, { ...box, now: DAY0 - 1 }).now).toBeNull();
    expect(T.layout(list, { ...box, now: DAY0 + 96 * Q }).now).toBeNull();
  });

  it('the bars stay low behind the line of a full battery', () => {
    // The dearest quarter of the day under a charge of 75 %, the cheapest
    // still a bar.
    const g = T.layout(
      day(i => ({ p: 0.15 + (0.3 * i) / 95 })),
      box
    );
    expect(Math.min(...g.bars.map(b => b.y))).toBeGreaterThanOrEqual(g.y(75));
    expect(Math.min(...g.bars.map(b => b.h))).toBeGreaterThan(6);
  });

  it('the line of an empty battery runs along the feet of the bars', () => {
    // As with the owner on 26-12-2026: at 10 % nearly all day. It ran through
    // them.
    for (const min of [10, 0, undefined]) {
      const soc = min ?? 0;
      const g = T.layout(
        day(() => ({ from: soc, to: soc, soc })),
        { ...box, min }
      );
      const line = g.level[0]!.pts[0]![1];
      for (const b of g.bars) {
        expect(b.y).toBeLessThan(line);
        expect(b.y + b.h - line).toBeLessThanOrEqual(2);
      }
    }
  });

  it('the reserve only when there is one', () => {
    const list = day(() => ({}));
    expect(T.layout(list, { ...box, res: 0 }).res).toBeNull();
    const g = T.layout(list, { ...box, res: 30 });
    expect(g.res).toBe(g.y(30));
  });
});

describe('a quarter in words', () => {
  const NBSP = /\u00a0/g;
  const text = (lang: string): Record<string, string> =>
    (
      JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: { day: Record<string, string> };
      }
    ).settings.day;
  const say = (lang: string, over: object = {}) => ({
    t: (k: string, map: Record<string, unknown> = {}) => {
      const x = text(lang)[k];
      if (x === undefined) throw new Error(`no text ${k} (${lang})`);
      return Object.entries(map).reduce(
        (a, [m, v]) => a.replaceAll(`{${m}}`, String(v)),
        x
      );
    },
    hm,
    eur: (v: number, d: number) =>
      `${v < 0 ? '−' : ''}€ ${Math.abs(v).toFixed(d).replace('.', ',')}`,
    watt: (w: number) => (s.page.ctW(w) as string).replace(NBSP, ' '),
    step: (_t: number, p: number) => ({ step: p > 0.3 ? 5 : 1, flat: false }),
    word: (n: number) => (n === 5 ? 'heel duur' : 'heel goedkoop'),
    steers: true,
    live: null,
    ...over,
  });
  const cell = (over: Partial<Cell>): Cell => ({
    t: q(74),
    past: false,
    now: false,
    by: 'plan',
    kind: 'self',
    w: null,
    from: 50,
    to: 48,
    soc: 48.4,
    p: 0.349,
    est: false,
    use: null,
    sun: null,
    sunMeasured: false,
    ...over,
  });
  const line = (c: Partial<Cell>, over: object = {}, lang = 'nl'): string => {
    const w = T.words(say(lang, over), cell(c));
    return [w.head, ...w.lines, w.sun, w.more].filter(Boolean).join(' | ');
  };

  it('what it will do, what it did, and in Schaduw what the app would do', () => {
    expect(line({})).toBe(
      '18:30: de accu levert aan het huis, 48 % vol | Stroom kost dan € 0,349 per kWh: heel duur.'
    );
    expect(
      line({ t: q(12), past: true, by: 'measured', kind: 'charge', w: 2310 })
    ).toBe(
      '03:00: de accu laadde met 2,3 kW, 48 % vol | Stroom kostte toen € 0,349 per kWh: heel duur.'
    );
    expect(line({}, { steers: false })).toBe(
      '18:30: de accu zou leveren aan het huis, 48 % vol | Stroom kost dan € 0,349 per kWh: heel duur.'
    );
    // A past quarter that is not summed up yet: not as if it was measured.
    expect(line({ past: true })).toContain('zou leveren');
  });

  it('empty and full are what it is, with the charge behind it', () => {
    expect(line({ kind: 'empty', soc: 10 })).toMatch(
      /^18:30: de accu is leeg \(10 %\)/
    );
    expect(
      line({ kind: 'full', soc: 100, by: 'measured', past: true, w: 0 })
    ).toMatch(/^18:30: de accu was vol \(100 %\)/);
  });

  it('now: the reading, not the plan', () => {
    const live = { text: 'laadt 1.094 W uit het net', soc: 27 };
    expect(line({ now: true }, { live })).toBe(
      'Nu: de accu laadt 1.094 W uit het net, 27 % vol | Stroom kost nu € 0,349 per kWh: heel duur.'
    );
    // Without a reading the plan of now.
    expect(line({ now: true })).toMatch(/^Nu: de accu levert aan het huis/);
  });

  it('a price below zero, an estimate, none', () => {
    expect(line({ p: -0.012 })).toContain(
      'Stroom kost dan −€ 0,012 per kWh: onder nul, je krijgt geld toe.'
    );
    expect(line({ est: true })).toContain(
      'Stroom kost dan naar schatting € 0,349 per kWh: heel duur.'
    );
    // Of now itself it says "nu", not "dan".
    expect(line({ est: true, now: true })).toContain(
      'Stroom kost nu naar schatting € 0,349 per kWh: heel duur.'
    );
    expect(line({ p: null })).toContain(
      'De stroomprijs van dit tijdstip is niet bekend.'
    );
    expect(line({}, { step: () => null })).toContain('€ 0,349 per kWh.');
  });

  it('nothing known: that, before now and after it', () => {
    const none = { by: null, kind: null, soc: null, from: null, to: null };
    expect(line({ ...none, past: true })).toMatch(/^18:30: geen meting/);
    expect(line(none)).toMatch(/^18:30: nog geen plan/);
    expect(line({ soc: null })).toMatch(
      /^18:30: de accu levert aan het huis \|/
    );
  });

  it('now: the sun as the meters give it, not as it was expected', () => {
    const c = { now: true, sun: 155 };
    expect(line(c)).toContain('| Zon 155 W (verwacht).');
    const live = { text: 'levert', soc: 50, sun: 1562 };
    expect(line(c, { live })).toContain('| Zon 1,6 kW (gemeten).');
    // Also none at all, by day; and nothing measured is no number.
    expect(line(c, { live: { ...live, sun: 0 } })).toContain(
      '| Zon 0 W (gemeten).'
    );
    expect(line(c, { live: { ...live, sun: null } })).toContain(
      '| Zon 155 W (verwacht).'
    );
    // In the dark there is nothing to tell.
    expect(
      line({ now: true, sun: 0 }, { live: { ...live, sun: 0 } })
    ).not.toMatch(/zon/i);
    // Only of now.
    expect(line({ sun: 155 }, { live })).toContain('| Zon 155 W (verwacht).');
  });

  it('the sun, and the use for who wants more', () => {
    expect(line({ use: 380, sun: 1200 })).toMatch(
      / \| Zon 1,2 kW \(verwacht\)\. \| Verwacht verbruik 380 W\.$/
    );
    expect(line({ sun: 0, sunMeasured: true })).toMatch(
      / \| Zon 0 W \(gemeten\)\.$/
    );
    expect(line({ sun: 0 })).not.toMatch(/zon/i);
  });

  it('every kind in every tense, in both languages, without a hole', () => {
    for (const lang of ['nl', 'en']) {
      for (const k of Object.keys(T.TONE))
        for (const steers of [true, false]) {
          const x = line({ kind: k, w: 800 }, { steers }, lang);
          expect(x, `${lang} ${k}`).not.toMatch(/[{}]|undefined|null|NaN/);
        }
      for (const k of ['charge', 'self', 'hold', 'empty', 'full'])
        for (const w of [800, null]) {
          const x = line({ kind: k, by: 'measured', past: true, w }, {}, lang);
          expect(x, `${lang} ${k}`).not.toMatch(/[{}]|undefined|null|NaN/);
        }
    }
  });

  describe('the whole day in words', () => {
    const day = (f: (i: number) => Partial<Cell>): Cell[] =>
      Array.from({ length: 96 }, (_, i) =>
        cell({
          t: q(i),
          past: i < 70,
          now: i === 70,
          by: i < 70 ? 'measured' : 'plan',
          ...f(i),
        })
      );

    it('stretch by stretch, then the cheapest and the dearest quarter', () => {
      const list = day(i => ({
        kind:
          i < 9
            ? 'empty'
            : i < 23
              ? 'charge'
              : i === 30
                ? 'self' // one quarter: goes with the rest
                : i < 40
                  ? 'hold'
                  : 'self',
        soc: i < 9 ? 10 : i < 40 ? 100 : 100 - (i - 39),
        p: i === 12 ? 0.145 : i === 70 ? 0.306 : 0.25,
      }));
      expect(T.story(say('nl'), list)).toBe(
        '00:00–02:15 was leeg (10 %); 02:15–05:45 laadde, naar 100 %; ' +
          '05:45–10:00 stond stil (100 %); 10:00–17:30 leverde, naar 70 %; ' +
          '17:30–24:00 levert aan het huis, naar 44 %. ' +
          'Stroom is het goedkoopst om 03:00 (€ 0,145) en het duurst om 17:30 (€ 0,306).'
      );
    });

    it('a sale with its power, also when a last quarter does something else', () => {
      const list = day(i => ({
        kind: i < 72 ? 'hold' : i < 80 ? 'sell' : i === 80 ? 'idle' : 'self',
        // The last quarter of the sale takes what is left.
        w: i >= 72 && i < 80 ? (i === 79 ? 300 : 800) : null,
        soc: i < 72 ? 90 : i < 81 ? 40 : 30,
        p: null,
      }));
      expect(T.story(say('nl'), list)).toContain(
        '; 18:00–20:15 verkoopt 800 W aan het net, naar 40 %; 20:15–24:00 '
      );
      const fixed = list.map(c =>
        c.kind === 'sell' ? { ...c, kind: 'dis' } : c
      );
      expect(T.story(say('nl', { steers: false }), fixed)).toContain(
        '; 18:00–20:15 zou 800 W leveren, naar 40 %; '
      );
    });

    it('quarters that change all the time: named by most of them, and never against the charge', () => {
      // An afternoon with clouds: it supplies the house for a moment, stores
      // the sun, is full. "Supplies the house, to 100 %" was said of that.
      const some = (from: number, list: Array<[string, number]>) => {
        let before = 60;
        return day(i => {
          const [kind, soc] = list[i - from] ?? ['hold', i < from ? 60 : NaN];
          const to = Number.isNaN(soc) ? list.at(-1)![1] : soc;
          const c = {
            kind,
            soc: to,
            to,
            from: before,
            by: 'plan' as const,
            past: false,
            w: null,
            p: null,
          };
          before = to;
          return c;
        });
      };
      const said = (list: Array<[string, number]>): string =>
        T.story(say('nl'), some(52, list)).split('; ')[1]!;
      expect(
        said([
          ['self', 59],
          ['sun', 62],
          ['full', 66],
          ['idle', 66],
        ])
      ).toBe('13:00–14:00 laadt met eigen zon, naar 66 %');
      expect(
        said([
          ['sun', 61],
          ['self', 58],
          ['sun', 59],
          ['self', 54],
        ])
      ).toBe('13:00–14:00 levert aan het huis, naar 54 %');
      // An hour that was not measured in it says nothing of the charge.
      const none = { by: null, kind: null, soc: null, to: null, from: null };
      const gaps = day(i =>
        i < 52
          ? { kind: 'hold', soc: 60, from: 60, to: 60 }
          : i === 52
            ? { kind: 'charge', soc: 64, from: 60, to: 64, past: true }
            : i === 53
              ? { kind: 'self', soc: 63, from: 64, to: 63, past: true }
              : i === 54
                ? { ...none, past: true }
                : { kind: 'hold', soc: 63, from: 63, to: 63 }
      );
      expect(T.story(say('nl'), gaps)).toContain('; 13:00–13:45 laadde;');
      // Most of them the same, and one that is not: no other name.
      expect(
        said([
          ['self', 58],
          ['self', 56],
          ['sun', 58],
          ['self', 56],
        ])
      ).toBe('13:00–14:00 levert aan het huis, naar 56 %');
    });

    it('the use the plan uses, and the night as far as it is drawn', () => {
      const list = day(i => ({ use: i === 74 ? 900 : 300, p: 0.25 }));
      expect(T.story(say('nl'), list)).toContain(
        ' Het plan verwacht het meeste verbruik om 18:30: 900 W. '
      );
      const night = Array.from({ length: 28 }, (_, i) =>
        cell({
          t: q(96 + i),
          kind: i < 11 ? 'empty' : 'charge',
          soc: i < 11 ? 10 : 10 + (i - 10) * 5,
          next: true,
          p: 0.01,
        })
      );
      const x = T.story(say('nl'), [...list, ...night]);
      expect(x).toContain(
        ' Na middernacht: 00:00–02:45 is leeg (10 %); 02:45–07:00 laadt uit het net, naar 95 %. '
      );
      expect(line({ next: true, t: q(107) })).toMatch(
        /^Morgen 02:45: de accu /
      );
    });

    it('from now to tomorrow: of both days, and it says which one', () => {
      const list = [
        ...day(i => ({ use: 300, p: i === 74 ? 0.4 : 0.3 })).slice(70),
        ...Array.from({ length: 96 }, (_, i) =>
          cell({
            t: q(96 + i),
            next: true,
            use: i === 80 ? 1500 : 300,
            p: i === 12 ? 0.1 : 0.3,
            sun: i === 50 ? 900 : 0,
          })
        ),
      ];
      const both = say('nl', {
        day: 'both',
        sunKwh: 2,
        kwh: (v: number) => `${v} kWh`,
      });
      const x = T.story(both, list);
      expect(x).toContain(
        ' Zon morgen over de hele dag: 2 kWh verwacht. De meeste zon die nog komt, wordt morgen om 12:30 verwacht: 900 W. '
      );
      expect(x).toContain(
        ' Het plan verwacht het meeste verbruik morgen om 20:00: 1,5 kW. '
      );
      // Not "the whole day": there are two, and of one a part.
      expect(x).toMatch(
        /is stroom het goedkoopst morgen om 03:00 \(€ 0,100\) en het duurst om 18:30 \(€ 0,400\)\.$/
      );
      const en = T.prices({ ...both, ...say('en'), day: 'both' }, list);
      expect(en).toContain('cheapest tomorrow at 03:00 (€ 0,100)');
      expect(en).toContain('most expensive at 18:30 (€ 0,400)');
    });

    it('what comes after midnight, in one line', () => {
      const morning = (f: (i: number) => Partial<Cell>): string | undefined =>
        T.later(
          say('nl'),
          Array.from({ length: 96 }, (_, i) =>
            cell({ t: q(96 + i), next: true, ...f(i) })
          )
        )?.text;
      // When it charges from the grid, that.
      expect(
        morning(i => ({
          kind: i < 5 ? 'self' : i < 11 ? 'empty' : i < 27 ? 'charge' : 'full',
          soc: i < 11 ? 10 : Math.min(100, 10 + (i - 10) * 6),
        }))
      ).toBe('Morgen 02:45–06:45: laadt, naar 100 %');
      // Else the first thing it does for an hour or more.
      expect(
        morning(i => ({
          kind: i < 5 ? 'self' : i < 24 ? 'res' : i < 26 ? 'sun' : 'self',
          soc: 30,
        }))
      ).toBe('Morgen 00:00–01:15: levert, naar 30 %');
      expect(morning(() => ({ kind: 'hold', soc: 80 }))).toBe(
        'Morgen 00:00–24:00: wacht (80 %)'
      );
      // Nothing known of it: nothing said.
      const none = { by: null, kind: null, soc: null, to: null, from: null };
      expect(morning(() => none)).toBeUndefined();
    });

    it('says a gap, and nothing of the time without a plan', () => {
      const none = { by: null, kind: null, soc: null, to: null, from: null };
      const list = day(i =>
        i < 20 || i >= 70 ? none : { kind: 'hold', soc: 40, p: 0.25 }
      );
      expect(T.story(say('nl'), list)).toMatch(
        /^00:00–05:00 geen meting; 05:00–17:30 stond stil \(40 %\)\./
      );
    });

    it('a flat day, a day of one price, no prices', () => {
      const of = (p: (i: number) => number | null): string =>
        T.prices(
          say('nl'),
          day(i => ({ p: p(i) }))
        );
      expect(of(i => 0.27 + i / 10_000)).toBe(
        'De stroomprijs is de hele dag bijna gelijk: van € 0,270 tot € 0,280 per kWh.'
      );
      expect(of(() => 0.27)).toBe(
        'De stroomprijs is de hele dag gelijk: € 0,270 per kWh.'
      );
      expect(of(() => null)).toBe('');
    });

    it('prices of a part of the day only: no claim on the whole day', () => {
      const of = (p: (i: number) => Partial<Cell>): string =>
        T.prices(say('nl'), day(p));
      // As with a price device: known from now on.
      expect(of(i => ({ p: i < 70 ? null : i === 80 ? 0.2 : 0.4 }))).toBe(
        'Voor zover de prijzen bekend zijn, is stroom het goedkoopst om 20:00 (€ 0,200) en het duurst om 17:30 (€ 0,400).'
      );
      expect(of(i => ({ p: i < 70 ? null : 0.45 }))).toBe(
        'Voor zover de prijzen bekend zijn, zijn ze gelijk: € 0,450 per kWh.'
      );
      expect(of(i => ({ p: i < 70 ? null : 0.27 + i / 10_000 }))).toMatch(
        /^Voor zover de prijzen bekend zijn, zijn ze bijna gelijk: van /
      );
      // One that is a guess is named as such.
      expect(of(i => ({ p: 0.2 + i / 1000, est: i > 80 }))).toMatch(
        /^Stroom is het goedkoopst om 00:00 .* Geschatte prijzen zijn meegeteld\.$/
      );
    });
  });
});

// 0.7.2: a sentence about the plan names the times of the drawing.
describe('the main line of a part of the plan', () => {
  const T = (openSettings().page as unknown as { HbmToday: Today }).HbmToday;
  const part = (n: number, kind: string, from: number, to: number): object[] =>
    Array.from({ length: n }, (_, i) => ({
      by: 'plan',
      past: false,
      kind,
      w: null,
      from: from + ((to - from) * i) / n,
      to: from + ((to - from) * (i + 1)) / n,
      soc: from + ((to - from) * (i + 1)) / n,
    }));
  const at = (cells: object[]): Cell[] =>
    cells.map((c, i) => ({ ...c, t: i * T.Q })) as Cell[];
  const q = (i: number): number => i * T.Q;

  it('the stretches of the story, each with how much fuller it gets', () => {
    const cells = at([
      ...part(3, 'sun', 92, 98),
      ...part(1, 'self', 98, 97.5),
      ...part(4, 'sun', 97.5, 100),
      ...part(8, 'full', 100, 100),
      ...part(12, 'self', 100, 40),
    ]);
    expect(T.course(cells)).toMatchObject([
      { kind: 'sun', start: q(0), end: q(8), by: 8, full: null },
      { kind: 'full', start: q(8), end: q(16), by: 0, full: q(9) },
      { kind: 'self', start: q(16), end: q(28), by: -60, full: null },
    ]);
  });

  it('how far it goes: a cloud does not end it, cooking is not the evening', () => {
    const cells = at([
      ...part(4, 'sun', 40, 42),
      ...part(2, 'self', 42, 41),
      ...part(6, 'sun', 41, 90),
      ...part(4, 'self', 90, 86),
      ...part(4, 'sun', 86, 100),
      ...part(12, 'self', 100, 40),
      ...part(2, 'charge', 40, 55),
    ]);
    const all = T.course(cells);
    expect(all.map(r => r.kind)).toEqual([
      'sun',
      'self',
      'sun',
      'self',
      'sun',
      'self',
      'charge',
    ]);
    // The small cloud does not end it, the cooking does (4 %).
    expect(all[0]!.up).toEqual({ by: 50, end: q(12) });
    expect(all.map(r => Math.round(r.up.by))).toEqual([
      50, 0, 49, 0, 14, 0, 15,
    ]);
    // The cooking at noon takes 4, the evening 60.
    expect(all.map(r => Math.round(r.down.by))).toEqual([0, 1, 0, 4, 0, 60, 0]);
    expect(all[5]!.down.end).toBe(q(32));
  });

  it('a bit of sun in the evening does not begin the next morning', () => {
    const cells = at([
      ...part(2, 'sun', 10, 10.6),
      ...part(20, 'empty', 10.6, 10.6),
      ...part(8, 'sun', 10.6, 80),
    ]);
    expect(T.course(cells).map(r => Math.round(r.up.by))).toEqual([1, 0, 69]);
  });

  it('full for one quarter: when that was', () => {
    const cells = at([
      ...part(4, 'sun', 80, 100),
      ...part(1, 'full', 100, 100),
      ...part(4, 'self', 100, 80),
    ]);
    expect(T.course(cells).map(r => [r.kind, r.full])).toEqual([
      ['sun', q(4)],
      ['self', null],
    ]);
  });

  it('nothing for nothing, and a charge that is not known is no change', () => {
    expect(T.course([])).toEqual([]);
    const cells = at(part(4, 'self', 60, 40)).map(c => ({
      ...c,
      from: null,
      to: null,
    }));
    expect(T.course(cells).map(r => r.by)).toEqual([0]);
  });
});

describe('why the plan does this: the arrow and the bracket', () => {
  const nl = (
    JSON.parse(readFileSync('locales/nl.json', 'utf8')) as {
      settings: { day: Record<string, string> };
    }
  ).settings.day;
  const p = (notes: unknown, over: object = {}) => ({
    t: (k: string, map: Record<string, unknown> = {}) => {
      if (nl[k] === undefined) throw new Error(`no text ${k}`);
      return Object.entries(map).reduce(
        (a, [m, v]) => a.replaceAll(`{${m}}`, String(v)),
        nl[k]
      );
    },
    eur: (v: number, d: number) => `€ ${v.toFixed(d).replace('.', ',')}`,
    num: (v: number, d: number) =>
      v.toFixed(d).replace('.', ',').replace('-', '−'),
    at: (ms: number) => (ms >= DAY0 + 96 * Q ? 'morgen ' : '') + hm(ms),
    notes,
    ...over,
  });
  // About as wide as the letters of the page.
  const size = (word: string, bold: boolean): number =>
    word.length * (bold ? 6.6 : 6.1);
  const box = (w = 343) => ({ size, x0: 40, x1: w - 34, w });
  /** From 13:00 on: charge until 15:00, full, supply 16:30-19:30, hold. */
  const kindAt = (i: number): string =>
    i < 52
      ? 'hold'
      : i < 60
        ? 'charge'
        : i < 66
          ? 'full'
          : i < 78
            ? 'self'
            : 'hold';
  const list = (n = 96, from = 0, f = kindAt): Cell[] =>
    Array.from({ length: n }, (_, k) => {
      const i = from + k;
      return {
        t: q(i),
        past: i < 52,
        now: i === 52,
        by: 'plan',
        kind: f(i),
        w: null,
        from: 50,
        to: 50,
        soc: 50,
        p: 0.3,
        est: false,
        use: null,
        sun: null,
        sunMeasured: false,
      };
    });
  const trade = {
    charge: { from: q(52), to: q(60), price: 0.2413 },
    use: { from: q(66), to: q(78), price: 0.4238 },
    lossCt: 5.01,
  };
  const hold = {
    from: q(78),
    to: q(96),
    socPct: 69.4,
    dear: { from: q(96 + 66), price: 0.52 },
  };
  const rows = (x: Notes): string[] =>
    x.words.map(o => o.parts.map(y => y[0]).join(''));
  /** Nothing outside, and no two words on top of each other. */
  function neat(x: Notes, w: number): void {
    for (const o of x.words) {
      expect(o.x, rows(x).join(' / ')).toBeGreaterThanOrEqual(1);
      expect(o.x + o.w).toBeLessThanOrEqual(w - 0.99);
      // Above the brackets, below the top of the strip.
      expect(o.y).toBeLessThan(-8);
      expect(-o.y + 9).toBeLessThanOrEqual(x.high);
    }
    x.words.forEach((a, i) =>
      x.words.slice(i + 1).forEach(b => {
        if (a.y === b.y)
          expect(a.x + a.w <= b.x || b.x + b.w <= a.x, rows(x).join()).toBe(
            true
          );
        else expect(Math.abs(a.y - b.y)).toBeGreaterThanOrEqual(14);
      })
    );
    for (const h of x.hooks) {
      expect(h.x1 - h.x0).toBeGreaterThanOrEqual(3.99);
    }
  }

  it('from the price it charges for to the price the house uses it at', () => {
    const x = T.notes(p({ trade, hold: null }), list(), box())!;
    expect(rows(x)).toEqual([
      '€ 0,241 laden',
      '€ 0,424 gebruiken',
      '18,3 ct verschil − 5,0 ct verlies = 13,3 ct per kWh',
    ]);
    // The arrow runs between the two prices, on their row.
    const [buys, uses] = x.words;
    expect(x.arrow!.x0).toBeGreaterThan(buys!.x + buys!.w);
    expect(x.arrow!.x1).toBeLessThan(uses!.x);
    expect(x.arrow!.x1 - x.arrow!.x0).toBeGreaterThanOrEqual(16);
    expect(x.arrow!.y).toBeLessThan(buys!.y);
    expect(uses!.y).toBe(buys!.y);
    // The brackets stand over the stretches, in their colours.
    const at = (i: number): number => 40 + ((343 - 34 - 40) * i) / 96;
    expect(x.hooks.map(h => h.tone)).toEqual(['in', 'out']);
    expect(x.hooks[0]!.x0).toBeCloseTo(at(52) + 1, 1);
    expect(x.hooks[0]!.x1).toBeCloseTo(at(60) - 1, 1);
    expect(x.hooks[1]!.x0).toBeCloseTo(at(66) + 1, 1);
    expect(x.hooks[1]!.x1).toBeCloseTo(at(78) - 1, 1);
    expect(x.said).toBe(
      '€ 0,241 laden, € 0,424 gebruiken: 18,3 ct verschil − 5,0 ct verlies = 13,3 ct per kWh.'
    );
    neat(x, 343);
  });

  it('a hold for a dearer hour: its words over its bracket', () => {
    const x = T.notes(p({ trade: null, hold }), list(), box())!;
    // Not "69 % for 16:30": that read as before that time.
    expect(rows(x)).toEqual([
      '69 % bewaren: vanaf morgen 16:30 kost stroom € 0,520',
    ]);
    expect(x.words[0]!.parts[0]).toEqual(['69 % bewaren: ', true]);
    expect(x.hooks.map(h => h.tone)).toEqual(['keep']);
    expect(x.high).toBeLessThanOrEqual(21);
    neat(x, 343);
    // An estimate says so.
    const guess = T.notes(
      p({ trade: null, hold: { ...hold, g: 1 } }),
      list(),
      box()
    )!;
    expect(rows(guess)[0]).toContain('kost stroom ± € 0,520');
  });

  it('both: the hold above the arrow, all of it in at most 50 px', () => {
    const x = T.notes(p({ trade, hold }), list(), box())!;
    expect(rows(x)).toHaveLength(4);
    expect(x.words.map(o => o.y)).toEqual([-10, -10, -24, -38]);
    expect(x.high).toBeLessThanOrEqual(50);
    neat(x, 343);
  });

  it('on the narrowest phone the sum takes two rows, and nothing gets lost', () => {
    const x = T.notes(p({ trade, hold }), list(), box(288))!;
    expect(rows(x)).toEqual([
      '€ 0,241 laden',
      '€ 0,424 gebruiken',
      '= 13,3 ct per kWh',
      '18,3 ct verschil − 5,0 ct verlies',
      // Fewer words, the same numbers; whole in the sentence that is read out.
      '69 % bewaren: vanaf morgen 16:30 € 0,520',
    ]);
    expect(x.said).toContain(
      '69 % bewaren: vanaf morgen 16:30 kost stroom € 0,520.'
    );
    neat(x, 288);
  });

  it('only of what is in sight', () => {
    // Tomorrow: neither the charge nor the use of today.
    const next = list(96, 96, () => 'hold');
    expect(T.notes(p({ trade, hold }), next, box())).toBeNull();
    expect(T.notes(p({ trade: null, hold: null }), list(), box())).toBeNull();
    expect(T.notes(p(null), list(), box())).toBeNull();
    expect(T.notes(p(undefined), [], box())).toBeNull();
    // Charged today, used tomorrow: the arrow points at the edge.
    const late = {
      ...trade,
      charge: { from: q(88), to: q(96), price: 0.2464 },
      use: { from: q(96 + 27), to: q(96 + 85), price: 0.3534 },
    };
    const f = (i: number): string => (i < 88 ? 'hold' : 'charge');
    const x = T.notes(p({ trade: late, hold: null }), list(96, 0, f), box())!;
    expect(rows(x).slice(0, 2)).toEqual([
      '€ 0,246 laden',
      'morgen € 0,353 gebruiken',
    ]);
    expect(x.hooks.map(h => h.tone)).toEqual(['in']);
    neat(x, 343);
    // Used in what is in sight, but charged before it: no arrow from nowhere.
    expect(
      T.notes(
        p({ trade: late, hold: null }),
        list(96, 96, () => 'self'),
        box()
      )
    ).toBeNull();
  });

  it('a bracket per stretch, and over midnight as long as nothing changes', () => {
    // It supplies this evening and tomorrow evening, and waits in between.
    const f = (i: number): string =>
      i >= 96 + 62 && i < 96 + 85 ? 'self' : i >= 96 + 85 ? 'hold' : kindAt(i);
    const long = {
      trade: { ...trade, use: { ...trade.use, to: q(96 + 85) } },
      hold,
    };
    const x = T.notes(p(long), list(140, 52, f), box())!;
    expect(x.hooks.map(h => h.tone)).toEqual(['in', 'out', 'out', 'keep']);
    const keep = x.hooks[3]!;
    // The plan has a block that ends at midnight; the wait goes on.
    expect(keep.x0).toBeCloseTo(x.hooks[1]!.x1 + 2, 1);
    expect(keep.x1).toBeCloseTo(x.hooks[2]!.x0 - 2, 1);
    neat(x, 343);
  });

  it('charging below zero, a loss that is larger, a guess', () => {
    const of = (over: object): string[] =>
      rows(
        T.notes(p({ trade: { ...trade, ...over }, hold: null }), list(), box())!
      );
    expect(of({ lossCt: -0.8 })[2]).toBe('= 19,1 ct per kWh');
    expect(of({ use: { ...trade.use, price: 0.25 } })[2]).toBe(
      '0,9 ct verschil − 5,0 ct verlies = −4,1 ct per kWh'
    );
    expect(of({ g: true }).join()).toContain('= 13,3 ct per kWh (geschat)');
  });

  it('1000 plans of random times and widths: never outside, never on top of each other', () => {
    const rnd = random(11);
    const KINDS = ['charge', 'self', 'hold', 'sun', 'empty', 'full', 'res'];
    for (let i = 0; i < 1000; i++) {
      const n = 40 + Math.floor(rnd() * 100);
      const cuts = Array.from({ length: 6 }, () => Math.floor(rnd() * n)).sort(
        (a, b) => a - b
      );
      const names = cuts.map(() => KINDS[Math.floor(rnd() * KINDS.length)]!);
      const f = (k: number): string =>
        names[cuts.filter(c => c <= k).length - 1] ?? 'hold';
      const [a, b, , d, e, g] = cuts as [
        number,
        number,
        number,
        number,
        number,
        number,
      ];
      const w = 288 + Math.floor(rnd() * 420);
      const x = T.notes(
        p({
          trade: {
            charge: { from: q(a), to: q(b + 1), price: rnd() * 0.4 },
            use: { from: q(b + 1), to: q(d + 2), price: rnd() * 0.7 },
            lossCt: rnd() * 8 - 1,
            g: rnd() > 0.7,
          },
          hold: {
            from: q(e),
            to: q(g + 1),
            socPct: rnd() * 100,
            dear: { from: q(g + 9), price: rnd() },
          },
        }),
        list(n, 0, f),
        box(w)
      );
      if (x) neat(x, w);
    }
  });
});

describe('both days in one drawing', () => {
  const o = (r: unknown, over: object = {}) => ({
    r,
    now: NOW,
    iso,
    kind,
    use: () => null,
    ...over,
  });

  it('is offered once an hour or more of tomorrow is known', () => {
    const plan = (n: number) => ({
      status: {
        plan: {
          rows: rows(
            70,
            Array.from({ length: n }, (): [string, number] => ['SELF', 50])
          ),
        },
      },
    });
    expect(T.reaches(o(plan(26)))).toBe(false);
    expect(T.reaches(o(plan(29)))).toBe(false);
    expect(T.reaches(o(plan(30)))).toBe(true);
    // Its prices alone will do too.
    const prices = {
      intervalMin: 15,
      days: [{ start: q(96), q: Array.from({ length: 96 }, () => 0.2) }],
    };
    expect(T.reaches(o({ status: { prices } }))).toBe(true);
    expect(T.reaches(o({}))).toBe(false);
  });
});

describe('the texts of tab Vandaag', () => {
  const texts = (lang: string): Record<string, string> =>
    (
      JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: { day: Record<string, string> };
      }
    ).settings.day;

  it('in Dutch and in English, with the same gaps, and all of them used', () => {
    const [nl, en] = [texts('nl'), texts('en')];
    expect(Object.keys(en)).toEqual(Object.keys(nl));
    const page = readFileSync('settings/index.html', 'utf8');
    for (const k of Object.keys(nl)) {
      const gaps = (x: string) => (x.match(/\{\w+\}/g) ?? []).sort();
      expect(gaps(en[k]!), k).toEqual(gaps(nl[k]!));
      // Kinds in three tenses are put together: will_, would_ and was_.
      if (/^(will|would|was)_/.test(k)) continue;
      // So are the names in the band and their short ones.
      if (/^(name|short)_/.test(k)) continue;
      expect(page.includes(`'${k}'`) || page.includes(`day.${k}"`), k).toBe(
        true
      );
    }
  });
});

describe('the colours', () => {
  it('each thing the battery does has one, in the drawing and the legend', () => {
    const css = readFileSync('settings/index.html', 'utf8');
    for (const tone of new Set(Object.values(T.TONE))) {
      // The own sun has stripes of its colour, a pattern of the drawing.
      expect(css).toContain(
        tone === 'sun' ? '.td-sun-1 {' : `.td-f.td-${tone} {`
      );
      expect(css).toContain(`.td-sw.td-${tone} {`);
      // Its own light and dark one.
      expect(css.split(`--td-${tone}:`)).toHaveLength(3);
    }
  });
});
