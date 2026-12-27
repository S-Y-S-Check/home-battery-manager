import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { costPeriods, type CostDay } from './cost-periods';
import { dueYear, readNotify, readSent } from './messages';
import { EVAL_SOURCE, evaluationRows } from './evaluate-day';
import { ENERGY_SOURCE, type EnergyDay } from './year-energy';
import {
  overviewYear,
  readYearOverview,
  YEAR_SOURCES,
  yearCard,
  yearOverview,
  yearReportText,
  yearTitle,
} from './year-overview';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';

/** The dates from `from` up to and including `to`. */
function dates(from: string, to: string): string[] {
  const out: string[] = [];
  for (
    let t = Date.parse(`${from}T12:00:00Z`);
    t <= Date.parse(`${to}T12:00:00Z`);
    t += 86_400_000
  ) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const energy = (date: string, over: Partial<EnergyDay> = {}): EnergyDay => ({
  v: 1,
  date,
  quarters: 96,
  houseKwh: 12.5,
  sunKwh: 0.5,
  sunOutKwh: 0.02,
  gridInKwh: 13.25,
  gridOutKwh: 0.06,
  batteryInKwh: 4,
  batteryOutKwh: 3,
  batteryDcKwh: 0.1,
  ...over,
});
const cost = (date: string, over: Partial<CostDay> = {}): CostDay => ({
  date,
  quarters: 96,
  planned: 96,
  measured: { net: 3.6 },
  actual: { net: 3.55 },
  app: { net: 3.4 },
  self: { net: 3.7 },
  none: { cost: 3.5 },
  houseKwh: 12,
  meanPrice: 0.28,
  ...over,
});

/** As in December 2026: recorded since 30-11, costs since 07-12. */
const ENERGY_2026 = [
  energy('2026-11-30', { quarters: 12, houseKwh: 1.5 }),
  ...dates('2026-12-01', '2026-12-31').map(d => energy(d)),
];
const COST_2026 = [
  // The first day with a plan for only half of it.
  cost('2026-12-06', { planned: 53 }),
  ...dates('2026-12-07', '2026-12-31').map(d =>
    cost(
      d,
      d === '2026-12-09'
        ? { measured: { net: 2.98 } }
        : d === '2026-12-14'
          ? { measured: { net: 5.41 }, houseKwh: 14 }
          : {}
    )
  ),
];

describe('the year overview (0.4.29)', () => {
  it('names the first day, and the days that do not count', () => {
    const o = yearOverview(2026, ENERGY_2026, COST_2026)!;
    expect(o).toMatchObject({
      year: 2026,
      from: '2026-11-30',
      whole: false,
      span: 32,
      complete: true,
      energy: {
        days: 32,
        houseKwh: 389,
        sunKwh: 16,
        sunUsedPct: 96,
        gridInKwh: 424,
        gridOutKwh: 1.9,
        batteryOutKwh: 96,
        batteryPct: 73, // 96 ÷ (128 + 3,2)
      },
      cost: {
        days: 25,
        missing: 7,
        houseKwh: 302,
        cheapest: { date: '2026-12-09', eur: 2.98 },
        dearest: { date: '2026-12-14', eur: 5.41, houseKwh: 14 },
      },
    });
  });

  it('has the totals of the year in "Wat kostte een kWh?"', () => {
    const o = yearOverview(2026, ENERGY_2026, COST_2026)!;
    const year = costPeriods(COST_2026, 'year')[0]!;
    expect(o.cost).toMatchObject({
      days: year.days,
      houseKwh: year.houseKwh,
      eur: year.measured,
      none: year.none,
    });
  });

  it('is one message in plain words', () => {
    const o = yearOverview(2026, ENERGY_2026, COST_2026)!;
    expect(yearReportText(o)).toBe(
      'Jaaroverzicht 2026, vanaf 30 november. ' +
        'Het huis gebruikte 389 kWh. ' +
        'De zon gaf 16,0 kWh; daarvan gebruikte je 96 % zelf. ' +
        'Je nam 424 kWh uit het net en leverde 1,9 kWh terug. ' +
        'De accu leverde 96,0 kWh. Dat is 73 % van wat erin ging, inclusief zijn eigen verbruik. ' +
        'Je betaalde € 91,19 voor 302 kWh, gemiddeld € 0,302 per kWh (gemeten). Dat is € 3,69 meer dan zonder accu (€ 87,50). ' +
        'De goedkoopste dag was woensdag 9 december (€ 2,98), de duurste maandag 14 december (€ 5,41). ' +
        'Dagen in de kosten: 25; 7 dagen tellen niet mee, omdat ze niet helemaal gemeten zijn of nog geen plan van de app hadden.'
    );
  });

  it('a whole year has no first day, and says when days were not measured', () => {
    const all = dates('2027-01-01', '2027-12-31');
    const o = yearOverview(
      2027,
      all.filter(d => d !== '2027-05-03').map(d => energy(d)),
      all.map(d => cost(d, { measured: { net: 3.1 } }))
    )!;
    expect(yearTitle(o)).toBe('Jaaroverzicht 2027');
    const text = yearReportText(o);
    expect(text).toContain('Jaaroverzicht 2027. Het huis gebruikte 4.550 kWh.');
    expect(text).toContain(
      'Deze cijfers zijn gemeten op 364 van de 365 dagen.'
    );
    expect(text).toContain('€ 146,00 minder dan zonder accu (€ 1.277,50).');
    expect(text).not.toContain('tellen niet mee');
    // The events keep 1 000 characters of a message.
    expect(text.length).toBeLessThan(900);
  });

  it('says only what it has', () => {
    const days = dates('2026-12-20', '2026-12-31');
    // No sun, no battery meter, no prices.
    const bare = yearReportText(
      yearOverview(
        2026,
        days.map(d =>
          energy(d, {
            sunKwh: 0,
            sunOutKwh: 0,
            batteryInKwh: 0,
            batteryOutKwh: 0,
            batteryDcKwh: 0,
          })
        ),
        []
      )!
    );
    expect(bare).toBe(
      'Jaaroverzicht 2026, vanaf 20 december. Het huis gebruikte 150 kWh. ' +
        'Je nam 159 kWh uit het net en leverde 0,7 kWh terug.'
    );
    // Only costs (no energy kept).
    const o = yearOverview(
      2026,
      [],
      days.map(d => cost(d))
    )!;
    expect(o.energy).toBeNull();
    expect(o.complete).toBe(false);
    expect(yearReportText(o)).toContain(', vanaf 20 december. Je betaalde');
    // Less than a week: nothing to look back on.
    expect(yearOverview(2026, ENERGY_2026.slice(-6), [])).toBeNull();
    expect(yearOverview(2025, ENERGY_2026, COST_2026)).toBeNull();
  });

  it('reads days kept by older versions', () => {
    // EVAL_VERSION 1 and 2 had no use of the house: such a day cannot count.
    const old = cost('2026-12-08');
    delete old.houseKwh;
    delete old.meanPrice;
    const days = COST_2026.map(d =>
      d.date === '2026-12-08'
        ? old
        : d.date === '2026-12-10'
          ? cost(d.date, { measured: null })
          : d
    );
    const o = yearOverview(2026, ENERGY_2026, days)!;
    expect(o.cost).toMatchObject({ days: 23, missing: 9 });
    expect(Number.isFinite(o.cost!.eur)).toBe(true);
  });
});

describe('when it comes', () => {
  const on = readNotify({});
  it('on 1 January from the report hour, once, with the week report', () => {
    expect(dueYear(on, {}, '2027-01-01', 6)).toBeNull();
    expect(dueYear(on, {}, '2027-01-01', 7)).toBe(2026);
    expect(dueYear(on, {}, '2027-01-01', 21)).toBe(2026);
    // Nothing worked on the 1st: still, for a week.
    expect(dueYear(on, {}, '2027-01-02', 7)).toBe(2026);
    expect(dueYear(on, {}, '2027-01-07', 23)).toBe(2026);
    expect(dueYear(on, {}, '2027-01-08', 7)).toBeNull();
    expect(dueYear(on, { year: '2026' }, '2027-01-02', 8)).toBeNull();
    expect(dueYear(on, {}, '2026-12-31', 7)).toBeNull();
    expect(dueYear(on, { year: '2026' }, '2027-01-01', 8)).toBeNull();
    expect(dueYear(on, { year: '2026' }, '2028-01-01', 8)).toBe(2027);
    const off = readNotify({ kinds: { week: { timeline: false } } });
    expect(dueYear(off, {}, '2027-01-01', 7)).toBeNull();
    // What 0.4.28 kept has no year in it.
    const old = readSent('{"day":"2026-12-31","week":"2026-12-28"}');
    expect(dueYear(on, old, '2027-01-01', 7)).toBe(2026);
  });

  it('the card is there in January only', () => {
    expect(overviewYear('2026-12-31')).toBeNull();
    expect(overviewYear('2027-01-31')).toBe(2026);
    expect(overviewYear('2027-02-01')).toBeNull();
    const s = new SqliteStorage(sqlite, null);
    const put = (source: string, date: string, row: object) =>
      s.writeContext([
        {
          ts: Date.parse(`${date}T00:00:00+01:00`) / 1000,
          source,
          key: 'day',
          value: JSON.stringify(row),
        },
      ]);
    for (const d of ENERGY_2026.slice(0, -1)) put(ENERGY_SOURCE, d.date, d);
    for (const d of COST_2026) put(EVAL_SOURCE, d.date, d);
    const card = (iso: string) => {
      const rows = s.readContextFor(YEAR_SOURCES, 0, 2e9, 'day');
      const days = evaluationRows(rows) as CostDay[];
      return yearCard(rows, days, Date.parse(iso) / 1000, AMS);
    };
    // 31 December is not worked out: not yet, from noon on all the same.
    expect(card('2026-12-31T23:10:00Z')).toBeNull();
    expect(card('2027-01-01T12:00:00Z')?.energy?.days).toBe(31);
    put(ENERGY_SOURCE, '2026-12-31', ENERGY_2026[31]!);
    const o = card('2026-12-31T23:20:00Z')!;
    expect(o.energy!.days).toBe(32);
    // The same as the message has.
    expect(o).toEqual(yearOverview(2026, ENERGY_2026, COST_2026));
    const now = Date.parse('2027-01-01T06:01:30Z') / 1000;
    expect(readYearOverview(s, 2026, now, AMS)).toEqual(o);
    expect(card('2027-01-31T22:00:00Z')).toEqual(o);
    expect(card('2027-01-31T23:10:00Z')).toBeNull();
  });
});
