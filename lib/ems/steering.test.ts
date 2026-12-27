import { describe, expect, it } from 'vitest';
import { localDateStart, nextLocalDayStart } from '../db/time';
import {
  CHECK_DAYS,
  DEFAULT_LABEL,
  dayLabel,
  fromText,
  labelsBetween,
  periodSummaries,
  readSteering,
  timedPeriods,
  type DayLike,
} from './steering';

const AMS = 'Europe/Amsterdam';
const range = (date: string): [number, number] => {
  const s = localDateStart(date, AMS)!;
  return [s, nextLocalDayStart(s, AMS)];
};

const NOW = Date.parse('2026-12-15T12:00:00Z') / 1000;

// The owner: the EMS scripts until 13-12 14:05, then Sunpura AI.
const PERIODS = timedPeriods(
  readSteering([
    { from: '2026-12-13 14:05', label: 'Sunpura AI' },
    { from: '2026-11-29 00:00', label: 'EMS-scripts' },
  ]),
  AMS
);

function day(
  date: string,
  measured: number | null,
  actual: number,
  app: number,
  over: Partial<DayLike> = {}
): DayLike {
  return {
    date,
    quarters: 96,
    planned: 96,
    measured: measured === null ? null : { net: measured },
    actual: { net: actual },
    app: { net: app },
    self: { net: actual + 0.3 },
    none: { cost: actual + 0.2 },
    ...over,
  };
}

describe('who steered (0.4.19)', () => {
  it('reads the periods, oldest first, and leaves out what is not a period', () => {
    expect(
      readSteering([
        { from: '2026-12-13T14:05', label: ' Sunpura AI ' },
        { from: '13-12-2026 14:05', label: 'x' },
        { from: '2026-11-29 00:00', label: '' },
        'nonsense',
        { from: '2026-11-29 00:00', label: 'EMS-scripts' },
      ])
    ).toEqual([
      { from: '2026-11-29 00:00', label: 'EMS-scripts' },
      { from: '2026-12-13 14:05', label: 'Sunpura AI' },
    ]);
    expect(readSteering(null)).toEqual([]);
    expect(fromText('2026-12-13 14:05')).toBe('13-12 14:05');
  });

  it('names a day by who steered it; 13-12 had both', () => {
    expect(dayLabel(PERIODS, range('2026-12-12'))).toBe('EMS-scripts');
    expect(dayLabel(PERIODS, range('2026-12-13'))).toBe(
      'EMS-scripts → Sunpura AI'
    );
    expect(dayLabel(PERIODS, range('2026-12-14'))).toBe('Sunpura AI');
    expect(labelsBetween(PERIODS, 0, 1)).toEqual([DEFAULT_LABEL]);
    expect(labelsBetween([], 0, 1)).toEqual([DEFAULT_LABEL]);
  });

  it('sums each period apart, leaves out mixed and incomplete days, and checks C1–C4', () => {
    const days: DayLike[] = [
      day('2026-12-07', 3.74, 3.84, 3.84),
      day('2026-12-08', 3.47, 3.54, 3.54),
      day('2026-12-09', 2.98, 2.98, 2.96),
      day('2026-12-10', 3.67, 3.62, 3.52),
      day('2026-12-11', 3.1, 3.2, 3.5), // app € 0,30 dearer: C3
      day('2026-12-12', 3.0, 3.0, 2.9, { quarters: 80 }), // incomplete
      day('2026-12-13', 3.3, 3.3, 3.1), // mixed
      day('2026-12-14', 2.5, 2.6, 2.4),
    ];
    const [ai, scripts] = periodSummaries(days, PERIODS, range, NOW);
    expect(ai).toMatchObject({
      label: 'Sunpura AI',
      from: '2026-12-13 14:05',
      to: null,
      dates: ['2026-12-14'],
      mixed: 1,
      actual: 2.6,
      app: 2.4,
      criteria: { c1: false, c2: true, c3: true, c4: true },
    });
    expect(scripts).toMatchObject({
      label: 'EMS-scripts',
      to: '2026-12-13 14:05',
      dates: [
        '2026-12-07',
        '2026-12-08',
        '2026-12-09',
        '2026-12-10',
        '2026-12-11',
      ],
      mixed: 1,
      measured: 16.96,
      actual: 17.18,
      app: 17.36,
      worseDays: ['2026-12-11'],
      criteria: { c1: true, c2: false, c3: false, c4: true },
    });
    // Mean |model − meter|: (0,10 + 0,07 + 0 + 0,05 + 0,10) ÷ 5.
    expect(scripts!.modelGap).toBe(0.06);
  });

  it('0.7.2: the checks are about the last 14 full days of a period', () => {
    const FROM = Date.parse('2025-11-20T12:00:00Z');
    const at = (i: number): string =>
      new Date(FROM + i * 86_400_000).toISOString().slice(0, 10);
    /** `n` full days, the app 10 cents cheaper but for `over[i from the end]`. */
    const run = (n: number, over: Record<number, number> = {}) =>
      periodSummaries(
        Array.from({ length: n }, (_, i) =>
          day(at(i), 3, 3, 3 + (over[n - 1 - i] ?? -0.1))
        ),
        [],
        range,
        NOW
      )[0]!;
    expect(CHECK_DAYS).toBe(14);
    // A new user: every day counts, and nothing is apart.
    const fresh = run(6, { 4: 0.3 });
    expect(fresh.criteria).toMatchObject({ c1: true, c2: true, c3: false });
    expect(fresh.recent).toBeUndefined();
    expect(run(14, { 13: 0.3 }).criteria.c3).toBe(false);
    expect(run(14).recent).toBeUndefined();
    // One dear day held it for as long as the period ran; now 14 days.
    for (const n of [15, 40, 400]) {
      const s = run(n, { 14: 0.3 });
      expect(s.dates).toHaveLength(n);
      expect(s.worseDays, 'in the figures of the period').toHaveLength(1);
      expect(s.recent).toEqual({
        days: 14,
        actual: 42,
        app: 40.6,
        worseDays: [],
        modelGap: 0,
      });
      expect(s.criteria).toEqual({ c1: true, c2: true, c3: true, c4: true });
      expect(run(n, { 13: 0.3 }).criteria.c3).toBe(false);
    }
    // Months in which the app was dearer: now it is cheaper, so it may.
    const months: Record<number, number> = {};
    for (let i = 14; i < 100; i++) months[i] = 0.2;
    const s = run(100, months);
    expect(s.app).toBeGreaterThan(s.actual);
    expect(s.criteria.c2).toBe(true);
    // And the other way round: it was cheaper, but not any more.
    const turned: Record<number, number> = {};
    for (let i = 0; i < 14; i++) turned[i] = 0.02;
    const t = run(100, turned);
    expect(t.app).toBeLessThan(t.actual);
    expect(t.criteria).toMatchObject({ c2: false, c3: true });
  });

  it('reads a day worked out before 0.4.19 by its scripts way', () => {
    const old: DayLike = {
      ...day('2026-12-10', 3.67, 0, 3.52),
      actual: undefined,
      scripts: { net: 3.62 },
    };
    const s = periodSummaries([old], PERIODS, range, NOW)[1];
    expect(s!.actual).toBe(3.62);
  });

  // 0.4.29: "Oude scripts" from 1-10 was silently left out.
  it('a period without a day says why', () => {
    const named = timedPeriods(
      readSteering([
        { from: '2026-10-01 00:00', label: 'Oude scripts' },
        { from: '2026-11-29 00:00', label: 'EMS-scripts' },
        { from: '2026-12-13 14:05', label: 'Sunpura AI' },
        { from: '2026-12-15 09:00', label: 'handmatig' },
        { from: '2026-12-19 00:00', label: 'de app (Live)' },
      ]),
      AMS
    );
    const days = [
      day('2026-12-04', 3, 3, 3, { planned: 20 }), // not a whole day
      day('2026-12-06', 3, 3, 3),
      day('2026-12-14', 3, 3, 3),
    ];
    const all = periodSummaries(days, named, range, NOW);
    expect(all.map(p => [p.label, p.dates.length, p.empty])).toEqual([
      ['de app (Live)', 0, 'future'],
      ['handmatig', 0, 'none'],
      ['Sunpura AI', 1, undefined],
      ['EMS-scripts', 1, undefined],
      ['Oude scripts', 0, 'before'],
    ]);
    expect(all[4]).toMatchObject({
      from: '2026-10-01 00:00',
      to: '2026-11-29 00:00',
      firstDay: '2026-12-06',
    });
    expect(all[0]).not.toHaveProperty('firstDay');
    // No day worked out at all: not "before", there is no first one.
    expect(periodSummaries([], named, range, NOW).map(p => p.empty)).toEqual([
      'future',
      'none',
      'none',
      'none',
      'none',
    ]);
    // Without names there is nothing to explain.
    expect(periodSummaries([], [], range, NOW)).toEqual([]);
  });

  // 0.5.4 (idee 7): "De app was … goedkoper, op 4 van de 4 dagen".
  it('counts the days on which the app was cheaper than the real steering', () => {
    const days: DayLike[] = [
      day('2026-12-14', 3.53, 3.62, 3.34),
      day('2026-12-15', 3.08, 3.16, 2.95),
      day('2026-12-16', 3.16, 2.91, 2.51),
      day('2026-12-17', 3.23, 3.66, 3.18),
      day('2026-12-18', 3.0, 3.0, 2.996), // half a cent: the same
      day('2026-12-19', 3.0, 3.0, 3.2), // dearer
      day('2026-12-20', 3.0, 3.0, 2.0, { quarters: 80 }), // incomplete
    ];
    const [s] = periodSummaries(days, [], range, NOW);
    expect(s!.dates).toHaveLength(6);
    expect(s!.betterDays).toBe(4);
    // A period without days: 0.
    const named = timedPeriods(
      readSteering([{ from: '2026-12-25 00:00', label: 'handmatig' }]),
      AMS
    );
    expect(periodSummaries([], named, range, NOW)[0]!.betterDays).toBe(0);
  });

  it('without periods everything is “andere sturing”', () => {
    const [s] = periodSummaries([day('2026-12-10', 3, 3, 2.8)], [], range, NOW);
    expect(s).toMatchObject({ label: DEFAULT_LABEL, dates: ['2026-12-10'] });
  });
});
