import { describe, expect, it } from 'vitest';
import {
  addsUp,
  dayRow,
  evalDay,
  FIXTURE_2,
  madeUpDay,
} from '../../test/report-rows';
import { addDays } from '../roles/battery-periods';
import type { WeekStart } from '../week';
import type { ReportDay } from './day';
import {
  Accumulator,
  comparable,
  comparableCosts,
  daysBeforeDay,
  daysIn,
  listPeriods,
  monthSlices,
  periodAt,
  periodOf,
  prevPeriod,
  sameLastYear,
  type ReportData,
  type ReportEval,
  type ReportKind,
} from './period';

const FINISH = {
  prev: null,
  lastYear: null,
  app: '0.6.2',
  madeAt: 1,
  weekStart: 1 as WeekStart,
  capKwh: 7.2,
  names: new Map<number, string>(),
};

function report(
  kind: ReportKind,
  key: string,
  days: readonly ReportDay[],
  evals: readonly ReportEval[] = [],
  last?: string,
  over: Partial<typeof FINISH> = {}
): ReportData | null {
  const p = periodOf(kind, key)!;
  const a = new Accumulator(p, last ?? p.to);
  for (const d of days) a.addDay(d);
  for (const e of evals) a.addEval(e);
  const data = a.finish({ ...FINISH, ...over });
  if (data !== null) addsUp(data);
  return data;
}
const pct = (parts: ReadonlyArray<{ pct: number }>) => parts.map(p => p.pct);

describe('the periods', () => {
  it('weeks run from Monday to Sunday, 2026 has a week 53', () => {
    expect(periodOf('week', '2026-W50')).toEqual({
      kind: 'week',
      key: '2026-W50',
      from: '2026-12-07',
      to: '2026-12-13',
    });
    expect(periodOf('week', '2026-W53')).toMatchObject({
      from: '2026-12-28',
      to: '2027-01-03',
    });
    expect(periodOf('week', '2027-W01')).toMatchObject({
      from: '2027-01-04',
      to: '2027-01-10',
    });
    expect(periodAt('week', '2027-01-01').key).toBe('2026-W53');
    expect(prevPeriod(periodOf('week', '2027-W01')!).key).toBe('2026-W53');
    // The week of 1 January 2026 starts in 2025.
    expect(periodOf('week', '2026-W01')).toMatchObject({ from: '2025-12-29' });
  });

  it('months and years, also a leap year', () => {
    expect(periodOf('month', '2028-02')).toMatchObject({
      from: '2028-02-01',
      to: '2028-02-29',
    });
    expect(periodOf('month', '2026-12')).toMatchObject({ to: '2026-12-31' });
    expect(periodOf('year', '2026')).toMatchObject({
      from: '2026-01-01',
      to: '2026-12-31',
    });
    expect(prevPeriod(periodOf('month', '2027-01')!).key).toBe('2026-12');
    expect(prevPeriod(periodOf('year', '2027')!).key).toBe('2026');
    expect(sameLastYear(periodOf('month', '2027-01')!)?.key).toBe('2026-01');
    expect(sameLastYear(periodOf('year', '2027')!)).toBeNull();
    expect(sameLastYear(periodOf('week', '2027-W01')!)).toBeNull();
  });

  it.each([
    ['week', '2027-W53'],
    ['week', '2026-W00'],
    ['week', '2026-W54'],
    ['week', '2026-W5'],
    ['week', '2026-12'],
    ['month', '2026-13'],
    ['month', '2026-00'],
    ['month', '2026-1'],
    ['month', '2026-12-01'],
    ['month', '2026-12\n'],
    ['year', '26'],
    ['year', '1970'],
    ['year', '2026 '],
    // 0.7.7 (M178): a day that is no day.
    ['day', '2026-02-29'],
    ['day', '2026-04-31'],
    ['day', '2026-13-01'],
    ['day', '2026-12-10\n'],
    ['day', '2026-12'],
    ['day', 'all'],
    ['constructor', '2026'],
    ['', ''],
    [undefined, undefined],
    ['year', 2026],
  ])('refuses %s %j', (kind, key) => {
    expect(periodOf(kind, key)).toBeNull();
  });

  it('0.7.7: one day, and the seven before it', () => {
    const day = periodOf('day', '2028-02-29')!;
    expect(day).toEqual({
      kind: 'day',
      key: '2028-02-29',
      from: '2028-02-29',
      to: '2028-02-29',
    });
    expect(prevPeriod(periodAt('day', '2027-01-01')).key).toBe('2026-12-31');
    expect(daysBeforeDay(periodAt('day', '2027-01-03'))).toMatchObject({
      from: '2026-12-27',
      to: '2027-01-02',
    });
    expect(sameLastYear(day)).toBeNull();
    // The list of the app has no days: the page makes them (first to last).
    expect(Object.keys(listPeriods('2026-12-01', '2026-12-10'))).toEqual([
      'weeks',
      'months',
      'years',
    ]);
  });

  it('0.6.3: a week from Sunday has its own key and the same number', () => {
    expect(periodAt('week', '2026-12-13', 0)).toEqual({
      kind: 'week',
      key: '2026-S51',
      from: '2026-12-13',
      to: '2026-12-19',
    });
    // A key always gives the same days, whatever the setting is now.
    expect(periodOf('week', '2026-S51')).toEqual(
      periodAt('week', '2026-12-13', 0)
    );
    expect(periodOf('week', '2026-W51')).toMatchObject({ from: '2026-12-14' });
    // The one before is of the same kind, over the new year too.
    const first = periodOf('week', '2027-S01')!;
    expect(first).toMatchObject({ from: '2027-01-03', to: '2027-01-09' });
    expect(prevPeriod(first)).toMatchObject({
      key: '2026-S53',
      from: '2026-12-27',
    });
    expect(prevPeriod(periodOf('week', '2027-W01')!).key).toBe('2026-W53');
    expect(periodOf('week', '2027-S53')).toBeNull();
    // Months and years do not follow it.
    expect(periodAt('month', '2026-12-13', 0)).toEqual(
      periodAt('month', '2026-12-13')
    );
  });

  it('0.6.3: a report says where its weeks begin', () => {
    const SUNDAY = { weekStart: 0 as WeekStart };
    const d = [dayRow('2026-12-15', { fl: [0, 0, 0, 0, 0, 5, 0], gi: 5 })];
    // A week by its key, a month or year by the setting.
    expect(report('week', '2026-W51', d, [], undefined, SUNDAY)!.ws).toBe(1);
    expect(report('week', '2026-S51', d)!.ws).toBe(0);
    expect(report('month', '2026-12', d)!.ws).toBe(1);
    const sunday = report('month', '2026-12', d, [], undefined, SUNDAY)!;
    expect(sunday.ws).toBe(0);
    // The hours per weekday stay Monday first; only the drawing follows.
    expect(sunday.grid).toEqual(report('month', '2026-12', d)!.grid);
  });

  it('lists the weeks from Sunday when chosen', () => {
    const l = listPeriods('2026-12-12', '2026-12-22', 0);
    expect(l.weeks.map(w => [w.key, w.from, w.to, w.partial])).toEqual([
      ['2026-S52', '2026-12-20', '2026-12-26', true],
      ['2026-S51', '2026-12-13', '2026-12-19', false],
      ['2026-S50', '2026-12-06', '2026-12-12', false],
    ]);
    const m = listPeriods('2026-12-12', '2026-12-22');
    expect([l.months, l.years]).toEqual([m.months, m.years]);
  });

  it('lists every period with a day, newest first', () => {
    const l = listPeriods('2026-11-30', '2027-01-04');
    expect(l.years).toEqual([
      { key: '2027', from: '2027-01-01', to: '2027-12-31', partial: true },
      { key: '2026', from: '2026-01-01', to: '2026-12-31', partial: false },
    ]);
    expect(l.months.map(m => m.key)).toEqual(['2027-01', '2026-12', '2026-11']);
    expect(l.weeks.map(w => w.key)).toEqual([
      '2027-W01',
      '2026-W53',
      '2026-W52',
      '2026-W51',
      '2026-W50',
      '2026-W49',
    ]);
    expect(l.weeks.map(w => w.partial)).toEqual([
      true,
      ...Array<boolean>(5).fill(false),
    ]);
    // Yesterday was the last day of the month: it is over.
    expect(listPeriods('2026-12-01', '2026-12-31').months[0]!.partial).toBe(
      false
    );
    expect(listPeriods('2026-12-02', '2026-12-01').weeks).toEqual([]);
  });

  it('slices follow the calendar months', () => {
    expect(monthSlices('2026-12-28', '2027-01-03')).toEqual([
      { from: '2026-12-28', to: '2026-12-31' },
      { from: '2027-01-01', to: '2027-01-03' },
    ]);
    expect(monthSlices('2026-01-01', '2026-12-31')).toHaveLength(12);
    expect(monthSlices('2026-12-02', '2026-12-01')).toEqual([]);
    expect(daysIn('2026-10-24', '2026-10-26')).toBe(3);
    expect(daysIn('2026-10-26', '2026-10-24')).toBe(0);
  });
});

describe('fixture 2: three days of week 50', () => {
  const evals = [
    evalDay('2026-12-10', 1.8, 2.6),
    evalDay('2026-12-11', 3.4, 3.3),
  ];
  const week = () => report('week', '2026-W50', FIXTURE_2, evals)!;

  it('energy, percentages and the mean of the whole days', () => {
    const { tot, mix } = week();
    expect(tot).toMatchObject({
      days: 3,
      fullDays: 2,
      houseKwh: 28.3,
      sunKwh: 11,
      gridInKwh: 25.3,
      gridOutKwh: 4.1,
      housePerDay: 12.15,
      gridInPerDay: 11.15,
      gridOutPerDay: 1.8,
      ownPct: 21,
      sunUsedPct: 63,
    });
    const batIn = tot.fl[1]! + tot.fl[6]!;
    const batOut = tot.fl[3]! + tot.fl[4]!;
    expect(batIn).toBeCloseTo(10.1, 6);
    expect(batOut).toBeCloseTo(6.2, 6);
    expect(tot.gridInKwh + tot.sunKwh + batOut).toBeCloseTo(42.5, 6);
    expect(tot.houseKwh + tot.gridOutKwh + batIn).toBeCloseTo(42.5, 6);
    expect(pct(mix.house)).toEqual([16, 22, 62]);
    expect(pct(mix.sun)).toEqual([42, 21, 37]);
    expect(mix.devices.map(p => [p.key, p.pct])).toEqual([
      ['dev:0', 20],
      ['dev:1', 3],
      ['rest', 77],
    ]);
  });

  it('euros: the electricity and the battery apart', () => {
    const { tot, cost } = week();
    expect(tot).toMatchObject({
      buyEur: 6.99,
      sellEur: 1,
      netEur: 5.99,
      pricedDays: 3,
      partPricedDays: 0,
      // (1.89 + 3.30) / 2: the third day was not whole.
      netPerDay: 2.595,
      netDays: 2,
    });
    expect(tot.paidPerKwh).toBeCloseTo(0.276, 3);
    expect(cost).toEqual({
      none: 5.9,
      self: 5,
      measured: 5.2,
      days: 2,
      better: 1,
      worse: 1,
    });
    expect(cost!.none - cost!.measured).toBeCloseTo(0.7, 6);
  });

  it('days, columns, prices and records', () => {
    const d = week();
    expect(d.partial).toBe(false);
    expect(d.cover).toMatchObject({
      span: 7,
      full: 2,
      part: 1,
      empty: ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-13'],
      noPriceN: 0,
      evalDays: 2,
      noEvalN: 5,
    });
    expect(d.cols.map(c => c.k)[0]).toBe('2026-12-07');
    expect(d.cols[0]).toEqual({
      k: '2026-12-07',
      fl: null,
      gi: 0,
      go: 0,
      eur: null,
      p: null,
      t: null,
    });
    expect(d.cols[3]).toMatchObject({
      eur: 1.89,
      p: [0.2875, 0.2, 0.4],
      t: 4,
    });
    expect(d.cols.map(c => c.part)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      1,
      undefined,
    ]);
    expect(d.price).toEqual({
      mean: expect.closeTo(0.29375, 3) as number,
      low: [-0.01, '2026-12-11', '03:00'],
      high: [0.45, '2026-12-11', '18:00'],
      negDays: 1,
      days: 2,
    });
    // The day with holes had the highest quarter, but holds no record.
    expect(d.rec).toEqual({
      use: ['2026-12-10', 14.3],
      sun: ['2026-12-10', 9],
      cheap: ['2026-12-10', 1.89],
      dear: ['2026-12-11', 3.3],
      peak: ['2026-12-11', '18:15', 2000],
    });
    expect(d.base).toEqual({ w: 350, nights: 2 });
    expect(d.sunExp).toEqual({ days: 1, exp: 10, real: 9 });
    expect([d.hours, d.grid, d.cal]).toEqual([null, null, null]);
  });

  it('the battery: efficiency with the change of charge', () => {
    // Of the two whole days: 6.2 out + 35 % of 7.2 kWh stored, of 9.6 in.
    expect(week().bat).toEqual({
      inKwh: 10.1,
      outKwh: 6.2,
      pvKwh: 0,
      effPct: 91,
      ownW: 36,
      cycles: 0.9,
      capKwh: 7.2,
      lo: 30,
      hi: 70,
      fullDays: 2,
      meter: true,
      count: 1,
    });
  });

  it('a running period: up to and including yesterday', () => {
    const d = report('week', '2026-W50', FIXTURE_2, evals, '2026-12-11')!;
    expect(d).toMatchObject({ last: '2026-12-11', partial: true });
    expect(d.cover).toMatchObject({ span: 5, full: 2, part: 0, emptyN: 3 });
    expect(d.cols).toHaveLength(5);
    expect(d.tot.houseKwh).toBe(24.3);
  });
});

describe('special days', () => {
  it('days outside the period and a day given twice do not count', () => {
    const d = report('month', '2026-12', [
      madeUpDay('2026-11-30', 1),
      madeUpDay('2026-12-01', 2),
      madeUpDay('2026-12-01', 3),
      madeUpDay('2027-01-01', 4),
    ])!;
    expect(d.tot.days).toBe(1);
  });

  it('nothing measured: no report, though there were prices', () => {
    expect(report('month', '2026-12', [])).toBeNull();
    expect(
      report('month', '2026-12', [
        dayRow('2026-12-01', { q: 0, p: [0.3, 0.1, '03:00', 0.5, '18:00'] }),
      ])
    ).toBeNull();
  });

  it('no price: kWh count, euros are unknown and not 0', () => {
    const d = report('week', '2026-W50', [
      dayRow('2026-12-10', { fl: [0, 0, 0, 0, 0, 5, 0], gi: 5 }),
      dayRow('2026-12-11', {
        fl: [0, 0, 0, 0, 0, 5, 0],
        gi: 5,
        eur: [1, 0],
        eq: 50,
        ek: 2,
      }),
    ])!;
    expect(d.cover).toMatchObject({ noPrice: ['2026-12-10'], noPriceN: 1 });
    // The mean price of what had a price; no whole priced day for a mean.
    expect(d.tot).toMatchObject({
      houseKwh: 10,
      netEur: 1,
      pricedDays: 1,
      partPricedDays: 1,
      netDays: 0,
      paidPerKwh: 0.5,
      netPerDay: null,
    });
    expect([d.rec.cheap, d.price, d.cost]).toEqual([null, null, null]);
    const none = report('week', '2026-W50', [
      dayRow('2026-12-10', { fl: [0, 0, 0, 0, 0, 5, 0], gi: 5 }),
    ])!;
    expect(none.tot).toMatchObject({
      buyEur: null,
      sellEur: null,
      netEur: null,
    });
  });

  it('a day with holes in the battery meter does not count in its efficiency', () => {
    const b = (into: number, out: number, s0: number, s1: number) => ({
      in: into,
      out,
      pv: 0,
      sb: null,
      s0,
      s1,
      lo: null,
      hi: null,
    });
    const whole = Array.from({ length: 6 }, (_, k) =>
      dayRow(addDays('2026-12-07', k), {
        fl: [0, 0, 0, 0.6, 0, 5, 1.5],
        gi: 6.5,
        b: b(1.5, 0.6, 50, 50),
      })
    );
    // While it charged from 10 to 60 % its meter missed 20 quarters.
    const holes = dayRow('2026-12-13', {
      q: 76,
      fl: [0, 0, 0, 0.5, 0, 5, 1],
      gi: 6,
      b: b(1, 0.5, 10, 60),
    });
    expect(report('week', '2026-W50', whole)!.bat!.effPct).toBe(40);
    const d = report('week', '2026-W50', [...whole, holes])!;
    expect(d.bat).toMatchObject({ effPct: 40, inKwh: 10, outKwh: 4.1 });
    // Only days with holes: unknown.
    expect(report('week', '2026-W50', [holes])!.bat!.effPct).toBeNull();
  });

  it('no sun and no battery', () => {
    const d = report('week', '2026-W50', [
      dayRow('2026-12-10', { fl: [0, 0, 0, 0, 0, 5, 0], gi: 5 }),
    ])!;
    expect(d.tot).toMatchObject({ sunKwh: 0, sunUsedPct: null, ownPct: 0 });
    expect(d.mix.sun).toEqual([]);
    expect(d.rec.sun).toBeNull();
    expect(d.bat).toBeNull();
    expect(d.mix.devices).toEqual([]);
  });

  it('a battery without a meter: no efficiency and no own use', () => {
    const d = report(
      'week',
      '2026-W50',
      FIXTURE_2.map(x => ({ ...x, bm: 0 as const, nb: 2 }))
    )!;
    expect(d.bat).toMatchObject({
      meter: false,
      count: 2,
      effPct: null,
      ownW: null,
      outKwh: 6.2,
    });
  });

  it('the evaluation: every version, the newest, and why a day is out', () => {
    const d = report(
      'week',
      '2026-W50',
      [...FIXTURE_2, madeUpDay('2026-12-13', 1)],
      [
        evalDay('2026-12-10', 9, 1),
        evalDay('2026-12-10', 1.8, 2.6), // worked out again
        evalDay('2026-12-11', null, 3),
        evalDay('2026-12-12', 1, 1, { quarters: 40, planned: 40 }),
        evalDay('2026-12-13', 1, 1, { planned: 50 }),
        { date: '2026-12-09' } as ReportEval, // damaged
      ]
    )!;
    expect(d.cost).toMatchObject({ days: 1, none: 2.6, measured: 1.8 });
    expect(d.cover.noEval).toEqual([
      { date: '2026-12-07', why: 'none' },
      { date: '2026-12-08', why: 'none' },
      { date: '2026-12-09', why: 'none' },
      { date: '2026-12-11', why: 'charge' },
      { date: '2026-12-12', why: 'quarters', quarters: 40, of: 96 },
      { date: '2026-12-13', why: 'plan' },
    ]);
  });

  it('devices: by signal, the name of now, and more than fifteen', () => {
    const u = (from: number, n: number): ReportDay['u'] =>
      Array.from({ length: n }, (_, i) => [
        from + i,
        `old ${from + i}`,
        0.1,
        null,
      ]);
    const d = report(
      'week',
      '2026-W50',
      [
        dayRow('2026-12-10', {
          fl: [0, 0, 0, 0, 0, 20, 0],
          gi: 20,
          u: [[99, 'oven', 3, 1], ...u(1, 29)],
          uo: [4, 0.2],
        }),
        dayRow('2026-12-11', {
          fl: [0, 0, 0, 0, 0, 20, 0],
          gi: 20,
          u: [
            [99, 'oven new', 2, 0.5],
            [7, 'lamp', 1.5, 0.3, 1],
          ],
        }),
      ],
      [],
      undefined,
      { names: new Map([[7, 'Lamp hall']]) }
    )!;
    expect(d.dev).toHaveLength(15);
    expect(d.dev.slice(0, 2)).toEqual([
      { name: 'oven new', kwh: 5, eur: 1.5 },
      { name: 'Lamp hall', kwh: 1.6, eur: 0.3, est: 1 },
    ]);
    // 30 named that day and 4 beyond; 15 have a row of their own.
    expect(d.devOther).toEqual({ n: 19, kwh: 1.7 });
    expect(d.mix.devices.map(p => p.key)).toEqual([
      'dev:0',
      'dev:1',
      'dev:2',
      'dev:3',
      'others',
      'rest',
    ]);
  });

  it('plugs above the house: over, and no shares', () => {
    const d = report('week', '2026-W50', [
      dayRow('2026-12-10', {
        fl: [0, 0, 0, 0, 0, 5, 0],
        gi: 5,
        u: [[1, 'heat pump', 6, null]],
      }),
    ])!;
    expect(d).toMatchObject({ over: true, restKwh: 0 });
    expect(d.mix.devices).toEqual([]);
    expect(d.dev[0]).toEqual({ name: 'heat pump', kwh: 6, eur: null });
  });

  it('hours: Monday first, a skipped hour does not count as 0', () => {
    const h = (v: number): ReportDay['h'] => Array<number>(24).fill(v);
    const sunday = h(500);
    sunday[2] = null; // the clock went forward
    const d = report('month', '2027-03', [
      madeUpDay('2027-03-01', 1), // Monday
      dayRow('2027-03-28', { q: 92, of: 92, h: sunday, s: h(0) }),
      dayRow('2027-03-21', { h: h(300), s: h(100) }),
    ])!;
    expect(d.grid).toHaveLength(7);
    expect(d.grid![6]![2]).toBe(300);
    expect(d.grid![6]![3]).toBe(400);
    expect(d.grid![0]![0]).not.toBeNull();
    expect(d.grid![1]).toEqual(Array(24).fill(null));
    expect(d.hours!.sun[0]).toBe(33);
    expect(d.tot.fullDays).toBe(3);
  });

  it('compares only with enough whole days', () => {
    const t = (fullDays: number) =>
      ({ fullDays }) as unknown as ReportData['tot'];
    expect(comparable(t(2), 2)).toBe(false);
    expect(comparable(t(3), 3)).toBe(true);
    expect(comparable(t(5), 7)).toBe(false);
    expect(comparable(t(6), 7)).toBe(true);
    const costs = (netDays: number) =>
      ({ fullDays: 30, netDays }) as unknown as ReportData['tot'];
    expect(comparableCosts(costs(1), 30)).toBe(false);
    expect(comparableCosts(costs(23), 30)).toBe(false);
    expect(comparableCosts(costs(24), 30)).toBe(true);
  });
});

describe('a year', () => {
  const days = Array.from({ length: 365 }, (_, k) =>
    madeUpDay(addDays('2026-01-01', k), k)
  ).filter((_, k) => k % 17 !== 3);
  const evals = days.map((d, k) => evalDay(d.date, 1 + (k % 5) / 10, 1.25));

  it('is the sum of its months', () => {
    const year = report('year', '2026', days, evals)!;
    const months = Array.from({ length: 12 }, (_, m) =>
      report('month', `2026-${String(m + 1).padStart(2, '0')}`, days, evals)!
    );
    const total = (f: (d: ReportData) => number): number =>
      months.reduce((t, m) => t + f(m), 0);
    expect(total(m => m.tot.houseKwh)).toBeCloseTo(year.tot.houseKwh, 1);
    expect(total(m => m.tot.sunKwh)).toBeCloseTo(year.tot.sunKwh, 1);
    expect(total(m => m.tot.gridInKwh)).toBeCloseTo(year.tot.gridInKwh, 1);
    expect(total(m => m.tot.netEur!)).toBeCloseTo(year.tot.netEur!, 1);
    expect(total(m => m.cost!.measured)).toBeCloseTo(year.cost!.measured, 1);
    expect(total(m => m.bat!.outKwh)).toBeCloseTo(year.bat!.outKwh, 1);
    for (const f of [
      (m: ReportData) => m.tot.days,
      (m: ReportData) => m.tot.fullDays,
      (m: ReportData) => m.cover.emptyN,
      (m: ReportData) => m.cost!.better,
      (m: ReportData) => m.price!.negDays,
    ]) {
      expect(total(f)).toBe(f(year));
    }
    // Its columns are those months.
    months.forEach((m, i) => {
      const c = year.cols[i]!;
      expect(c.k).toBe(m.key);
      expect(c.eur).toBeCloseTo(m.tot.netEur!, 3);
      c.fl!.forEach((v, j) => expect(v).toBeCloseTo(m.tot.fl[j]!, 2));
      expect(c.p![0]).toBe(m.price!.mean);
      expect(c.part).toBe(1);
    });
    expect(year.cal).toHaveLength(365);
    expect(year.cal![3]).toBeNull();
    expect(year.cover.empty.length).toBeLessThanOrEqual(31);
    expect(year.cover.noEval.length).toBeLessThanOrEqual(31);
  });

  it('that runs: months up to yesterday, the calendar whole', () => {
    const d = report('year', '2026', days, evals, '2026-02-10')!;
    expect(d.cols.map(c => c.k)).toEqual(['2026-01', '2026-02']);
    expect(d.cal).toHaveLength(365);
    expect(d.cal!.slice(41).every(v => v === null)).toBe(true);
  });
});
