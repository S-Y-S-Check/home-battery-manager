import { describe, expect, it } from 'vitest';
import type { Aggregate, AggregateLevel, Storage } from '../db/types';
import {
  endedNames,
  lostQuestions,
  type LostPlug,
  mayAskLost,
  silentPlugs,
} from './lost-plugs';
import type { PeakAt, PeakName, PeakSpan } from './peak-names';

const AMS = 'Europe/Amsterdam';
const DAY = 86_400;
/** Day 0: Mon 2-11-2026, 00:00 local. */
const D0 = Date.parse('2026-11-01T23:00:00Z') / 1000;
/** The plug stops on day 28 at midnight. */
const LOST = D0 + 28 * DAY;
const day = (d: number): number => D0 + d * DAY;

/** A peak on day `d` at `h` hours. */
const at = (d: number, h: number, minutes: number, w: number): PeakAt => ({
  t: day(d) + Math.round(h * 60) * 60,
  minutes,
  w,
});
const range = (a: number, b: number, step = 1): number[] =>
  Array.from({ length: Math.ceil((b - a) / step) }, (_, i) => a + i * step);
/** A kettle: at breakfast and at dinner, a little different every time. */
const kettle = (days: readonly number[]): PeakAt[] =>
  days.flatMap(d => [
    at(d, 7.75 + (d % 3) / 10, 3 + (d % 3), 1920 + (d % 5) * 15),
    at(d, 18.1 + (d % 4) / 10, 2 + (d % 4), 1940 + (d % 4) * 15),
  ]);
/** A washing machine: twice on, with a pause, every third day. */
const washer = (days: readonly number[]): PeakAt[] =>
  days.flatMap(d => [
    at(d, 9.5, 8 + (d % 3), 2000 + (d % 4) * 10),
    at(d, 9.9, 20 + (d % 5), 2080 + (d % 4) * 10),
  ]);

/** The days as they were looked at, with what no plug explained. */
const spans = (loose: readonly PeakAt[], to: number): PeakSpan[] =>
  range(0, to).map(d => ({
    startS: day(d),
    endS: day(d + 1),
    peaks: loose.filter(p => p.t >= day(d) && p.t < day(d + 1)),
  }));
const plug = (
  seen: readonly PeakAt[],
  over: Partial<LostPlug> = {}
): LostPlug => ({
  id: 'plug-a',
  name: 'Waterkoker',
  signalId: 1,
  lostS: LOST,
  still: false,
  firstS: 0,
  seen,
  ...over,
});
/** Asked in the night after `to` days. */
const ask = (
  plugs: readonly LostPlug[],
  loose: readonly PeakAt[],
  to: number,
  names: readonly PeakName[] = []
) => lostQuestions(names, spans(loose, to), plugs, day(to) + 120, AMS);

describe('0.7.2: the device of a plug that stopped goes on as a peak', () => {
  const SEEN = kettle(range(0, 28));

  it('asks after three uses on three days, and says why', () => {
    const loose = kettle(range(28, 40));
    // Two days: two breakfasts and two dinners.
    expect(ask([plug(SEEN)], loose, 30)).toEqual([]);
    const [q, ...more] = ask([plug(SEEN)], loose, 31);
    expect(more).toEqual([]);
    expect(q).toEqual({
      plug: 'plug-a',
      plugName: 'Waterkoker',
      since: LOST,
      sizes: expect.any(Array),
      looks: [{ w: 1950, minFrom: 2, minTo: 5 }],
      n: 6,
      days: 3,
      hours: [8, 18],
    });
    // What a name is kept with covers all of them.
    expect(q!.sizes.length).toBeLessThanOrEqual(2);
  });

  it('not when the device left with its plug, whatever else is on', () => {
    // An oven, as it always was, and a coffee maker that is new.
    const oven = range(0, 56, 2).map(d => at(d, 17.8, 10, 2350));
    const coffee = range(28, 56).map(d => at(d, 7.6, 2, 1450));
    for (const to of range(29, 56)) {
      expect(ask([plug(SEEN)], [...oven, ...coffee], to), `${to}`).toEqual([]);
    }
  });

  it('not when peaks like it were there before as well', () => {
    // A second kettle, without a plug, all along: which one is it?
    const other = kettle(range(0, 56)).map(p => ({ ...p, t: p.t + 3600 }));
    expect(ask([plug(SEEN)], [...other, ...kettle(range(28, 40))], 40)).toEqual(
      []
    );
    // Once in four weeks says nothing.
    const once = [at(5, 12, 3, 1950)];
    expect(
      ask([plug(SEEN)], [...once, ...kettle(range(28, 40))], 40)
    ).toHaveLength(1);
  });

  it('not when the power, the length or the time of day is another', () => {
    const like = (f: (p: PeakAt) => PeakAt) =>
      ask([plug(SEEN)], kettle(range(28, 40)).map(f), 40);
    expect(like(p => p)).toHaveLength(1);
    // Each peak alone is alike (12 %), all together they are not: 8 % less.
    expect(like(p => ({ ...p, w: Math.round(p.w * 0.92) }))).toEqual([]);
    expect(like(p => ({ ...p, minutes: p.minutes + 20 }))).toEqual([]);
    // The same in all, but five hours earlier: in the night and at one.
    expect(like(p => ({ ...p, t: p.t - 5 * 3600 }))).toEqual([]);
    expect(like(p => ({ ...p, t: p.t - 3600 }))).toHaveLength(1);
  });

  // Attack 26-12: a tap that boils six times a day was "seen" on three days out
  // of ten, for another device was like it now and then.
  it('not when it is used far less or far more often than before', () => {
    const every = (n: number) => kettle(range(28, 56, n));
    expect(ask([plug(SEEN)], every(3), 44)).toHaveLength(1);
    expect(ask([plug(SEEN)], every(4), 56)).toEqual([]);
    // Once a week before, and every day now.
    const week = plug(kettle([1, 8, 15, 22]));
    expect(ask([week], every(5), 45)).toHaveLength(1);
    for (const to of range(31, 56)) {
      expect(ask([week], every(1), to), `${to}`).toEqual([]);
    }
  });

  it('two of three uses at the hours of before, not one of two', () => {
    // Each day at breakfast and at dinner, and twice at an hour it never was.
    const day2 = (d: number) => [at(d, 11.8, 3, 1950), at(d, 23.5, 3, 1950)];
    const both = [...kettle(range(28, 40)), ...range(28, 40).flatMap(day2)];
    expect(ask([plug(SEEN)], both, 40)).toEqual([]);
    const some = [...kettle(range(28, 40)), ...range(28, 40, 3).flatMap(day2)];
    expect(ask([plug(SEEN)], some, 40)).toHaveLength(1);
  });

  it('a plug it had for a week only: before that it was a peak itself', () => {
    const loose = [...kettle(range(0, 21)), ...kettle(range(28, 40))];
    const young = { seen: kettle(range(21, 28)), firstS: day(21) };
    expect(ask([plug([], young)], loose, 31)).toHaveLength(1);
    // Had it been there all along, they were of another device.
    expect(ask([plug(young.seen)], loose, 31)).toEqual([]);
  });

  it('a plug with something else on it every time has no look', () => {
    const hob = range(0, 28).map(d =>
      at(d, 18, [2, 6, 18][d % 3]!, Math.round(900 * 1.05 ** d))
    );
    const go = hob.map(p => ({ ...p, t: p.t + 28 * DAY }));
    for (const to of range(29, 56)) {
      expect(ask([plug(hob)], go, to), `${to}`).toEqual([]);
    }
  });

  it('a program with two peaks is one device, by the use', () => {
    const seen = washer(range(1, 28, 3));
    const loose = washer(range(28, 56, 3));
    const wash = plug(seen, { name: 'Wasmachine' });
    // Days 28, 31 and 34; the two peaks of one day are one use.
    expect(ask([wash], loose, 34)).toEqual([]);
    const [q] = ask([wash], loose, 35);
    expect(q).toMatchObject({
      n: 6,
      days: 3,
      looks: [
        { w: 2100, minFrom: 21, minTo: 24 },
        { w: 2000, minFrom: 9, minTo: 9 },
      ],
      hours: [10],
    });
    expect(q!.sizes).toHaveLength(2);
    // Only its first half: a device that is alike, not this one.
    expect(
      ask(
        [wash],
        loose.filter(p => p.minutes < 15),
        50
      )
    ).toEqual([]);
  });

  it('two plugs stopped: each peak counts for the one it is most like', () => {
    const a = plug(SEEN);
    const b = plug(
      SEEN.map(p => ({ ...p, w: Math.round(p.w * 1.1) })),
      { id: 'plug-b', name: 'Theepot' }
    );
    const loose = kettle(range(28, 40));
    expect(ask([a, b], loose, 40).map(q => q.plug)).toEqual(['plug-a']);
    expect(ask([b, a], loose, 40).map(q => q.plug)).toEqual(['plug-a']);
  });

  it('too few uses before, too long ago, or not a day yet: nothing', () => {
    const loose = kettle(range(28, 100));
    const now = kettle([28, 36, 44]);
    expect(ask([plug(kettle([3, 20]))], now, 45)).toEqual([]);
    expect(ask([plug(kettle([3, 12, 20]))], now, 45)).toHaveLength(1);
    // 56 days after it stopped it is over.
    expect(ask([plug(SEEN)], loose, 28 + 55)).toHaveLength(1);
    expect(ask([plug(SEEN)], loose, 28 + 57)).toEqual([]);
    const late = plug(SEEN, { lostS: day(30) + 20 * 3600 });
    expect(ask([late], loose, 31)).toEqual([]);
  });

  it('a plug that still says 0 W: only when it is silent longer than ever', () => {
    // Used every day, but once not for six days (day 10 to 16).
    const seen = kettle(range(0, 28).filter(d => d < 10 || d >= 16));
    const loose = kettle(range(28, 56));
    const still = plug(seen, { still: true });
    expect(ask([plug(seen)], loose, 31)).toHaveLength(1);
    expect(ask([still], loose, 37)).toEqual([]);
    expect(ask([still], loose, 38)).toHaveLength(1);
  });

  it('the days the app was off do not count as days without a peak', () => {
    const loose = kettle(range(28, 40));
    // Only two of the days before were looked at, both with such a peak.
    const days = spans([...loose, at(26, 8, 3, 1950), at(27, 8, 3, 1950)], 40);
    const some = days.filter(d => d.startS >= day(26));
    expect(lostQuestions([], some, [plug(SEEN)], day(40) + 120, AMS)).toEqual(
      []
    );
  });

  it('never again after "Ja" or "Nee"; a peak with a name is not asked', () => {
    const loose = kettle(range(28, 40));
    const [q] = ask([plug(SEEN)], loose, 40);
    const yes = q!.sizes.map(s => ({
      name: 'Waterkoker',
      ...s,
      lost: 'plug-a',
      from: LOST,
    }));
    const no = q!.sizes.map(s => ({ name: '', ...s, not: 'plug-a' }));
    expect(mayAskLost([], q!)).toBe(true);
    for (const names of [yes, no]) {
      expect(mayAskLost(names, q!)).toBe(false);
      expect(ask([plug(SEEN)], loose, 40, names)).toEqual([]);
    }
    // Nor when the same peaks give another size to know them by: 12 % of the
    // one is not 12 % of the other.
    const bigger = { plug: 'plug-a', sizes: [{ w: 2210, minutes: 3 }] };
    const less = [{ name: '', w: 1946, minutes: 3, not: 'plug-a' }];
    expect(mayAskLost(less, bigger)).toBe(false);
    // No to one plug says nothing about another.
    const other = plug(SEEN, { id: 'plug-b' });
    expect(ask([other], loose, 40, no)).toHaveLength(1);
    // The user gave them a name already.
    const own = q!.sizes.map(s => ({ name: 'Theepot', ...s }));
    expect(ask([plug(SEEN)], loose, 40, own)).toEqual([]);
    expect(mayAskLost(own, q!)).toBe(false);
  });
});

describe('0.7.2: a plug that is back ends the name', () => {
  const KETTLE = { name: 'Waterkoker', w: 1950, minutes: 3 };
  const long = { ...KETTLE, minutes: 7 };
  const link = { lost: 'plug-a', from: LOST };
  const oven = { name: 'Oven', w: 2400, minutes: 10 };

  it('at its first run like it, both sizes, and last in the list', () => {
    const names = [{ ...KETTLE, ...link }, { ...long, ...link }, oven];
    const back = [at(33, 8, 20, 2000), at(34, 8, 6, 1980), at(35, 8, 3, 1950)];
    expect(endedNames(names, () => back)).toEqual([
      oven,
      { ...KETTLE, ...link, until: back[1]!.t, plug: 'plug-a' },
      { ...long, ...link, until: back[1]!.t, plug: 'plug-a' },
    ]);
  });

  it('not while it is silent, or measures something else', () => {
    const names = [{ ...KETTLE, ...link }];
    expect(endedNames(names, () => [])).toBeNull();
    expect(endedNames(names, () => [at(33, 8, 60, 900)])).toBeNull();
    // What it measured before it stopped.
    expect(endedNames(names, () => [at(27, 8, 3, 1950)])).toBeNull();
    // Nor a name of the user, one that ended, or a "Nee".
    const others = [
      KETTLE,
      { ...KETTLE, ...link, until: day(30), plug: 'plug-a' },
      { ...KETTLE, name: '', not: 'plug-a' },
    ];
    expect(endedNames(others, () => [at(33, 8, 3, 1950)])).toBeNull();
  });
});

describe('0.7.2: which plugs measure nothing any more', () => {
  const Q = 900;
  type Row = [ts: number, min: number | null, max?: number];
  const agg = ([ts, min, max = min ?? 0]: Row): Aggregate => ({
    signalId: 1,
    ts,
    n: min === null ? 0 : 15,
    mean: min === null ? null : (min + max) / 2,
    min,
    max: min === null ? null : max,
    first: min,
    last: min,
    delta: null,
    rise: null,
  });
  /** The quarters of `days` days: `f` per quarter; the days made from them. */
  const store = (
    days: number,
    f: (ts: number, d: number) => Row | null,
    firstSeen = D0
  ) => {
    const quarters = range(0, days * 96).flatMap(i => {
      const row = f(D0 + i * Q, Math.floor(i / 96));
      return row === null ? [] : [agg(row)];
    });
    const daily = range(0, days).flatMap(d => {
      const of = quarters.filter(
        a => a.ts >= day(d) && a.ts < day(d + 1) && a.n > 0
      );
      return of.length === 0
        ? []
        : [
            agg([
              day(d),
              Math.min(...of.map(a => a.min!)),
              Math.max(...of.map(a => a.max!)),
            ]),
          ];
    });
    const reads: string[] = [];
    return {
      reads,
      listSignals: () => [
        { id: 1, firstSeen } as ReturnType<Storage['listSignals']>[number],
      ],
      readAggregatesFor: (
        level: AggregateLevel,
        ids: readonly number[],
        from: number,
        to: number
      ) => {
        reads.push(level);
        return (level === 'day' ? daily : quarters).filter(
          a => ids.includes(a.signalId) && a.ts >= from && a.ts < to
        );
      },
    };
  };
  const REF = { id: 'plug-a', name: 'Waterkoker', signalId: 1 };
  /** On from 08:00 to 08:15 every day, 0 W else. */
  const on = (ts: number): Row => [
    ts,
    0,
    (ts - D0) % DAY === 32 * Q ? 1980 : 0,
  ];
  /** Its last quarter: day 9, 08:00. */
  const LAST = day(9) + 33 * Q;
  const now = (d: number): number => day(d) + 120;

  it('gone, unreachable or not recorded: no value since', () => {
    const gone = store(20, (ts, d) => (d < 10 ? on(ts) : null));
    expect(silentPlugs(gone, [REF], now(12))).toEqual([
      { ...REF, lostS: LAST, still: false, firstS: D0 },
    ]);
    const empty = store(20, (ts, d) => (d < 10 ? on(ts) : [ts, null]));
    expect(silentPlugs(empty, [REF], now(12))).toEqual([
      { ...REF, lostS: LAST, still: false, firstS: D0 },
    ]);
  });

  it('since when it had its plug: the first minute with a value', () => {
    const from = (firstSeen: number) => {
      const s = store(
        20,
        (ts, d) => (d < 3 || d > 9 ? null : on(ts)),
        firstSeen
      );
      return silentPlugs(s, [REF], now(12)).map(p => p.firstS);
    };
    expect(from(day(3) + 9 * 3600)).toEqual([day(3) + 9 * 3600]);
    // Known for longer, or put in the place of another plug later on.
    expect(from(day(0))).toEqual([day(3)]);
    expect(from(day(8))).toEqual([day(3)]);
  });

  it('0 W since, or the same number all the time: it still gives one', () => {
    const zero = store(20, (ts, d) => (d < 10 ? on(ts) : [ts, 0]));
    expect(silentPlugs(zero, [REF], now(12))).toEqual([
      { ...REF, lostS: LAST, still: true, firstS: D0 },
    ]);
    // It hangs on what the kettle drew at that moment.
    const hangs = store(20, ts => (ts < LAST ? on(ts) : [ts, 1980]));
    expect(silentPlugs(hangs, [REF], now(12))).toEqual([
      { ...REF, lostS: LAST, still: true, firstS: D0 },
    ]);
  });

  it('not one that measures, and nothing but its days is read then', () => {
    const fine = store(20, on);
    expect(silentPlugs(fine, [REF], now(12))).toEqual([]);
    expect(fine.reads).toEqual(['day']);
    // The day after it stopped is too soon: it was on yesterday.
    const gone = store(20, (ts, d) => (d < 10 ? on(ts) : null));
    expect(silentPlugs(gone, [REF], now(10))).toEqual([]);
    expect(silentPlugs(gone, [REF], now(11))).toHaveLength(1);
    // More than 56 days ago: nothing is asked about it any more.
    expect(silentPlugs(gone, [REF], now(10 + 56))).toEqual([]);
  });

  it('not one that never drew 800 W, or on two days only', () => {
    const lamp = store(20, (ts, d) =>
      d < 10 ? [ts, 0, (ts - D0) % DAY === 0 ? 60 : 0] : null
    );
    expect(silentPlugs(lamp, [REF], now(12))).toEqual([]);
    expect(lamp.reads).toEqual(['day']);
    const twice = store(20, (ts, d) =>
      d < 10 ? (d < 8 ? [ts, 0, 5] : on(ts)) : null
    );
    expect(silentPlugs(twice, [REF], now(12))).toEqual([]);
    expect(silentPlugs(lamp, [], now(12))).toEqual([]);
  });
});
