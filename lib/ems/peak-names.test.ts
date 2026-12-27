import { describe, expect, it } from 'vitest';
import {
  explainedPeaks,
  mayAsk,
  nameOf,
  namedUse,
  readPeakNames,
  readPeakRows,
  type NewPlug,
  type PeakName,
  type PeakSize,
  type PeakSpan,
} from './peak-names';
import type { Peak } from './unknown-peaks';

const AMS = 'Europe/Amsterdam';
const KETTLE: PeakName = { name: 'Waterkoker', w: 1950, minutes: 3 };
const at = (hm: string): number =>
  Date.parse(`2026-12-14T${hm}:00+01:00`) / 1000;
const peak = (hm: string, minutes: number, w: number): Peak => ({
  t: at(hm),
  minutes,
  w,
  kwh: (minutes * w) / 60_000,
});

describe('a name for the peaks no plug explains (0.4.29)', () => {
  it('reads the setting: at most 10 names of 40 characters', () => {
    expect(readPeakNames(undefined)).toEqual([]);
    expect(readPeakNames({ name: 'x' })).toEqual([]);
    expect(
      readPeakNames([
        { name: ' Waterkoker ', w: 1950, minutes: 3, more: 'x' },
        { name: 'Again', w: 1950, minutes: 3 },
        { name: ' ', w: 1950, minutes: 5 },
        { name: 'No power', w: '1950', minutes: 5 },
        { name: 'No length', w: 1950, minutes: 0 },
        { name: 'x'.repeat(60), w: 900, minutes: 4 },
        null,
      ])
    ).toEqual([KETTLE, { name: 'x'.repeat(40), w: 900, minutes: 4 }]);
    const many = Array.from({ length: 14 }, (_, i) => ({
      name: `n${i}`,
      w: 1000 + i,
      minutes: 3,
    }));
    expect(readPeakNames(many)).toHaveLength(10);
  });

  it('belongs to a name within 12 % and a factor 2; the closest wins', () => {
    const of = (w: number, minutes: number, names = [KETTLE]) =>
      nameOf({ w, minutes }, names)?.name ?? null;
    expect(of(1950 * 1.12, 3)).toBe('Waterkoker');
    expect(of(1950 * 1.13, 3)).toBeNull();
    expect(of(1950 * 0.87, 3)).toBeNull();
    expect(of(1950, 6)).toBe('Waterkoker');
    expect(of(1950, 7)).toBeNull();
    expect(of(1950, 1)).toBeNull();
    expect(of(1950, 3, [])).toBeNull();
    const dryer = { name: 'Föhn', w: 2150, minutes: 5 };
    expect(of(2000, 3, [dryer, KETTLE])).toBe('Waterkoker');
    expect(of(2100, 5, [KETTLE, dryer])).toBe('Föhn');
  });

  it('as power per quarter, split over the quarters it runs in', () => {
    const house = Array<number | null>(96).fill(1000);
    const peaks = [peak('17:58', 5, 1950), peak('08:00', 15, 1000)];
    const [row, ...more] = namedUse(house, [], peaks, [KETTLE], AMS);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ name: 'Waterkoker', peak: true });
    expect(row!.w[71]).toBeCloseTo((1950 * 2) / 15, 9);
    expect(row!.w[72]).toBeCloseTo((1950 * 3) / 15, 9);
    expect(row!.w.filter(v => v > 0)).toHaveLength(2);
    // Two groups under one name are one row; none without a peak.
    const both = [KETTLE, { name: 'Waterkoker', w: 1000, minutes: 15 }];
    expect(namedUse(house, [], peaks, both, AMS)).toHaveLength(1);
    expect(namedUse(house, [], [], both, AMS)).toEqual([]);
    // A quarter the house is not known of does not count.
    house[72] = null;
    expect(namedUse(house, [], peaks, [KETTLE], AMS)[0]!.w[72]).toBe(0);
  });

  it('never more than the plugs leave of that day', () => {
    const house = Array<number>(96).fill(200);
    const kwh = (w: readonly number[]): number =>
      w.reduce((s, v) => s + v * 0.25, 0) / 1000;
    const peaks = [peak('08:00', 3, 1950), peak('17:00', 3, 1950)];
    const left = (plugW: number): number =>
      kwh(
        namedUse(
          house,
          [{ w: Array<number>(96).fill(plugW) }],
          peaks,
          [KETTLE],
          AMS
        )[0]!.w
      );
    expect(left(150)).toBeCloseTo(0.195, 9);
    // 5 W × 24 h is left: 0,12 kWh, not 0,195.
    expect(left(195)).toBeCloseTo(0.12, 9);
    expect(left(230)).toBe(0);
  });
});

describe('0.6.4: a name that ended, because a plug measures it now', () => {
  const END = at('12:00');
  const ended: PeakName = { ...KETTLE, until: END, plug: 'plug-a' };

  it('reads the new fields, and a setting of before as it was', () => {
    const old = [KETTLE, { name: 'Oven', w: 2500, minutes: 20 }];
    expect(readPeakNames(old)).toEqual(old);
    expect(Object.keys(readPeakNames(old)[0]!)).toEqual([
      'name',
      'w',
      'minutes',
    ]);
    expect(
      readPeakNames([
        { ...ended, no: ['plug-b', 'plug-b', 7, ''] },
        // Without an end there is no plug that measures it.
        { ...KETTLE, minutes: 4, plug: 'plug-a', until: 'x', no: 'x' },
        { ...KETTLE, minutes: 5, until: Infinity, no: [] },
      ])
    ).toEqual([
      { ...ended, no: ['plug-b'] },
      { ...KETTLE, minutes: 4 },
      { ...KETTLE, minutes: 5 },
    ]);
  });

  it('does not count for the maximum of 10; the newest 20 are kept', () => {
    const open = Array.from({ length: 12 }, (_, i) => ({
      name: `n${i}`,
      w: 1000 + i,
      minutes: 3,
    }));
    const over = Array.from({ length: 25 }, (_, i) => ({
      name: `e${i}`,
      w: 1000 + i,
      minutes: 3,
      until: END + i,
    }));
    const read = readPeakNames([...over, ...open]);
    // The same size once ended and once not: two names.
    expect(read.filter(n => n.until === undefined)).toEqual(open.slice(0, 10));
    expect(read.filter(n => n.until !== undefined)).toEqual(over.slice(5));
  });

  it('old days keep the name, later peaks get none', () => {
    const early = peak('08:00', 3, 1950);
    const late = peak('17:00', 3, 1950);
    expect(nameOf(early, [ended])).toBe(ended);
    expect(nameOf(late, [ended])).toBeNull();
    expect(nameOf({ ...early, t: END }, [ended])).toBeNull();
    // Without a moment: now.
    expect(nameOf({ w: 1950, minutes: 3 }, [ended])).toBeNull();
    const house = Array<number>(96).fill(1000);
    const [row, ...more] = namedUse(house, [], [early, late], [ended], AMS);
    expect(more).toEqual([]);
    expect(row!.w.flatMap((w, i) => (w > 0 ? [i] : []))).toEqual([32]);
  });

  it('a name given after it ended does not take its old peaks', () => {
    const coffee = { name: 'Koffie', w: 1990, minutes: 3 };
    const early = peak('08:00', 3, 1990);
    const late = peak('17:00', 3, 1990);
    const later = [ended, coffee];
    expect(nameOf(early, later)?.name).toBe('Waterkoker');
    expect(nameOf(late, later)?.name).toBe('Koffie');
    // One that was there already keeps its own.
    expect(nameOf(early, [coffee, ended])?.name).toBe('Koffie');
  });
});

describe('0.7.2: the name of a plug that stopped, and what is not it', () => {
  const FROM = at('12:00');
  const link = { lost: 'plug-a', from: FROM };
  const mine: PeakName = { ...KETTLE, ...link };
  const no: PeakName = { ...KETTLE, name: '', not: 'plug-a' };

  it('reads them; a "No" is a row, but no name', () => {
    const rows = [KETTLE, { ...mine, w: 2100 }, no];
    expect(readPeakRows(rows)).toEqual(rows);
    expect(readPeakNames(rows)).toEqual(rows.slice(0, 2));
    // Of the same size as a name: both stay. Twice the same: once.
    expect(readPeakRows([no, KETTLE, no, { ...no, not: 'plug-b' }])).toEqual([
      no,
      KETTLE,
      { ...no, not: 'plug-b' },
    ]);
    // Half of a link is none, and without a plug an empty name is nothing.
    expect(
      readPeakRows([
        { ...KETTLE, lost: 'plug-a' },
        { ...KETTLE, w: 2000, from: FROM },
        { ...KETTLE, name: '', not: '' },
        { ...KETTLE, name: ' ', not: 'plug-a' },
      ])
    ).toEqual([KETTLE, { ...KETTLE, w: 2000 }]);
  });

  it('a "No" takes no place of a name; the last 50 are kept', () => {
    const open = Array.from({ length: 12 }, (_, i) => ({
      name: `n${i}`,
      w: 1000 + i,
      minutes: 3,
    }));
    const nos = Array.from({ length: 55 }, (_, i) => ({ ...no, w: 1000 + i }));
    expect(readPeakRows([...nos, ...open])).toEqual([
      ...nos.slice(5),
      ...open.slice(0, 10),
    ]);
  });

  it('peaks before it stopped are something else; a "No" names nothing', () => {
    const early = peak('08:00', 3, 1950);
    const late = peak('17:00', 3, 1950);
    expect(nameOf(early, [mine])).toBeNull();
    expect(nameOf(late, [mine])).toBe(mine);
    expect(nameOf({ ...early, t: FROM }, [mine])).toBe(mine);
    // Without a moment: now.
    expect(nameOf({ w: 1950, minutes: 3 }, [mine])).toBe(mine);
    expect(nameOf(late, [no])).toBeNull();
    expect(nameOf(late, [no, KETTLE])).toBe(KETTLE);
  });

  it('goes on in the row of that plug, as long as both have one name', () => {
    const house = Array<number>(96).fill(1000);
    const w = Array<number>(96).fill(0);
    const plug = { id: 'plug-a', name: 'Waterkoker', w };
    const late = peak('17:00', 3, 1950);
    const rows = (names: PeakName[], plugs = [plug]) =>
      namedUse(house, plugs, [late, peak('18:00', 6, 1950)], names, AMS);
    const long = { ...mine, minutes: 6 };
    const [row, ...more] = rows([mine, long]);
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      id: 'plug-a',
      name: 'Waterkoker',
      peak: true,
      lost: FROM,
    });
    // Not when the plug got another name (it is on something else), when the
    // user gave the peak another one, or without that plug.
    expect(rows([mine], [{ ...plug, name: 'Lamp' }])[0]!.id).toBe(
      'peak:Waterkoker'
    );
    expect(rows([{ ...mine, name: 'Theepot' }])[0]).toMatchObject({
      id: 'peak:Theepot',
      lost: FROM,
    });
    expect(rows([mine], [])[0]!.id).toBe('peak:Waterkoker');
    // One the user gave himself has no such mark.
    expect(rows([KETTLE])[0]).not.toHaveProperty('lost');
  });
});

describe('0.6.4: a new plug explains a peak with a name', () => {
  const DAY = 86_400;
  const D0 = Date.parse('2026-11-20T00:00:00Z') / 1000;
  const NOW = D0 + 30 * DAY;
  /** The plug begins on day 20, at noon. */
  const BEGIN = D0 + 20 * DAY + DAY / 2;
  /** One peak on each of these days, at 08:00. */
  const spans = (
    peaks: Record<number, PeakSize>,
    from = 0,
    to = 24
  ): PeakSpan[] =>
    Array.from({ length: to - from }, (_, k) => {
      const d = from + k;
      const startS = D0 + d * DAY;
      const p = peaks[d];
      return {
        startS,
        endS: startS + DAY,
        peaks: p ? [{ ...p, t: startS + 8 * 3600 }] : [],
      };
    });
  const times = (days: number[], p: PeakSize = KETTLE) =>
    Object.fromEntries(days.map(d => [d, p]));
  const plug = (over: Partial<NewPlug> = {}): NewPlug => ({
    id: 'plug-a',
    name: 'Keuken',
    firstS: BEGIN,
    runs: () => [
      { w: 2000, minutes: 3 },
      { w: 1960, minutes: 2 },
      { w: 900, minutes: 30 },
    ],
    ...over,
  });
  const SEEN = times([10, 12, 14, 16, 18]);
  const ask = (
    names: PeakName[] = [KETTLE],
    days = spans(SEEN),
    plugs = [plug()],
    now = NOW
  ) => explainedPeaks(names, days, plugs, now);

  it('found: the peaks stopped, and the plug shows the same runs', () => {
    expect(ask()).toEqual([
      {
        name: 'Waterkoker',
        plug: 'plug-a',
        plugName: 'Keuken',
        since: BEGIN,
        left: 0,
        w: 1980,
        minFrom: 2,
        minTo: 3,
      },
    ]);
  });

  it('not with fewer than 3 days looked at since the plug', () => {
    // Day 20 from noon, and two more: 2,5 days.
    expect(ask([KETTLE], spans(SEEN, 0, 23))).toEqual([]);
    expect(ask([KETTLE], spans(SEEN, 0, 24))).toHaveLength(1);
    // Days on which the app was off do not count.
    const gap = spans(SEEN, 0, 27).filter(
      d => d.startS < D0 + 21 * DAY || d.startS >= D0 + 25 * DAY
    );
    expect(ask([KETTLE], gap)).toEqual([]);
  });

  it('not with fewer than 3 peaks in the 14 days before it', () => {
    expect(ask([KETTLE], spans(times([16, 18])))).toEqual([]);
    // Day 6 at 08:00 is more than 14 days before.
    expect(ask([KETTLE], spans(times([6, 16, 18])))).toEqual([]);
    expect(ask([KETTLE], spans(times([7, 16, 18])))).toHaveLength(1);
  });

  it('at most a fifth of the peaks may be left', () => {
    const before = [7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20];
    // 1 a day before; since then 1 in 5,5 days, or 2.
    const one = ask([KETTLE], spans(times([...before, 22]), 0, 26));
    expect(one).toMatchObject([{ left: 1 }]);
    expect(ask([KETTLE], spans(times([...before, 22, 24]), 0, 26))).toEqual([]);
  });

  it('the plug itself must show such a run at least twice', () => {
    const runs = (list: PeakSize[]) =>
      ask([KETTLE], spans(SEEN), [plug({ runs: () => list })]);
    expect(runs([])).toEqual([]);
    expect(runs([{ w: 2000, minutes: 3 }])).toEqual([]);
    const other = { w: 2000, minutes: 30 };
    expect(runs([{ w: 2000, minutes: 3 }, other, other])).toEqual([]);
  });

  it('only a plug of the last 28 days, and its runs only when needed', () => {
    const late = BEGIN + 28 * DAY;
    expect(ask([KETTLE], spans(SEEN), [plug()], late)).toHaveLength(1);
    expect(ask([KETTLE], spans(SEEN), [plug()], late + 60)).toEqual([]);
    const runs = (): PeakSize[] => {
      throw new Error('read for nothing');
    };
    expect(ask([KETTLE], spans({}), [plug({ runs })])).toEqual([]);
    expect(ask([], spans(SEEN), [plug({ runs })])).toEqual([]);
  });

  it('never again after “Nee” for the same pair, nor after "Ja"', () => {
    expect(ask([{ ...KETTLE, no: ['plug-a'] }])).toEqual([]);
    const other = plug({ id: 'plug-b', name: 'Schuur' });
    expect(
      ask([{ ...KETTLE, no: ['plug-a'] }], spans(SEEN), [plug(), other])
    ).toMatchObject([{ plug: 'plug-b' }]);
    // Two sizes with one name: the user sees one name, so no is no for both.
    const long = { ...KETTLE, minutes: 6 };
    expect(ask([{ ...KETTLE, no: ['plug-a'] }, long])).toEqual([]);
    expect(ask([{ ...KETTLE, until: BEGIN, plug: 'plug-a' }])).toEqual([]);
    // The plug is the kettle: it is not the iron as well.
    const iron = { name: 'Strijkijzer', w: 1900, minutes: 3 };
    expect(ask([{ ...iron, until: BEGIN, plug: 'plug-a' }, KETTLE])).toEqual(
      []
    );
    expect(mayAsk([KETTLE], { name: 'Waterkoker', plug: 'plug-a' })).toBe(true);
    expect(mayAsk([KETTLE], { name: 'Oven', plug: 'plug-a' })).toBe(false);
  });

  it('the closest pair first', () => {
    const near = plug({
      id: 'plug-b',
      name: 'Schuur',
      runs: () => [
        { w: 1950, minutes: 3 },
        { w: 1950, minutes: 3 },
      ],
    });
    const far = plug({
      runs: () => [
        { w: 2100, minutes: 2 },
        { w: 2100, minutes: 2 },
      ],
    });
    expect(
      ask([KETTLE], spans(SEEN), [far, near]).map(q => q.plugName)
    ).toEqual(['Schuur', 'Keuken']);
    // Two names on one plug: the one that is most like it.
    const oven = { name: 'Oven', w: 2150, minutes: 3 };
    const both = spans({ ...SEEN, ...times([9, 11, 13], oven) });
    expect(ask([oven, KETTLE], both, [near]).map(q => q.name)).toEqual([
      'Waterkoker',
      'Oven',
    ]);
  });
});
