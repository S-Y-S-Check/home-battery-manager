import { describe, expect, it } from 'vitest';
import type { ContextRow } from '../db/types';
import { compileFormula, parseEnergyPrices } from '../webapi/homey-energy';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { ACTUAL_LOG_KEY, PRICE_SOURCE, type LoggedPrices } from './price-log';
import {
  chargePriceStale,
  isTaxChange,
  keptMeans,
  meanDayPrice,
  refreshPrices,
  reworkedPrices,
} from './price-rework';
import { keptPrices } from './usage';

/**
 * 0.6.9: kept prices after a change of the formula in Homey Energie. The
 * formulas: energy tax + a made-up markup of 2 ct, with VAT.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;
const AMS = 'Europe/Amsterdam';
const F26 = compileFormula('{{ (0.09161 + 0.02 + [[price]]) * 1.21 }}');
const F27 = compileFormula('{{ (0.08802 + 0.02 + [[price]]) * 1.21 }}');
const OTHER = compileFormula('{{ (0.09161 + 0.035 + [[price]]) * 1.21 }}');
const spotOf = (k: number): number => Math.round(k * 7.3) / 1e4 - 0.01;
const price = (f: typeof F26, k: number): number =>
  Math.round(f.apply({ price: spotOf(k) }) * 1e4) / 1e4;
const startMs = (date: string): number => Date.parse(`${date}T00:00:00+01:00`);

/** The prices of `date` as kept at 13:05 the day before. */
const row = (date: string, f = F26, spots = true): ContextRow => ({
  ts: startMs(date) / 1000 - 39_300,
  source: PRICE_SOURCE,
  key: ACTUAL_LOG_KEY,
  value: JSON.stringify({
    date,
    at: 1,
    prices: Array.from({ length: 96 }, (_, k) => price(f, k)),
    ...(spots
      ? { spots: Array.from({ length: 96 }, (_, k) => spotOf(k)) }
      : {}),
  }),
});
const dates = (rows: ContextRow[], f: typeof F26, today: string): string[] =>
  reworkedPrices(rows, f, today).map(x => x.date);

describe('prices worked out again from the kept market price', () => {
  it('today and tomorrow after any change, the days before not', () => {
    const rows = ['2026-12-14', '2026-12-15', '2026-12-16'].map(d => row(d));
    expect(dates(rows, OTHER, '2026-12-15')).toEqual([
      '2026-12-15',
      '2026-12-16',
    ]);
    expect(dates(rows, F26, '2026-12-15')).toEqual([]);
    const [today] = reworkedPrices(rows, OTHER, '2026-12-15');
    const v = JSON.parse(today!.row.value!) as { prices: number[] };
    expect(v.prices[40]).toBe(price(OTHER, 40));
    // In the place of the row it replaces: a second after it.
    expect(today!.row.ts).toBe(rows[1]!.ts + 1);
  });

  it('the energy tax of 2027, filled in on 5 January: from 1 January on', () => {
    const rows = ['2026-12-31', '2027-01-01', '2027-01-04', '2027-01-05'].map(
      d => row(d)
    );
    expect(dates(rows, F27, '2027-01-05')).toEqual([
      '2027-01-01',
      '2027-01-04',
      '2027-01-05',
    ]);
    // A cheaper supplier as well: from when, nobody can say.
    const both = compileFormula('{{ (0.08802 + 0.01 + [[price]]) * 1.21 }}');
    expect(dates(rows, both, '2027-01-05')).toEqual(['2027-01-05']);
  });

  it('filled in on 31 December: that day keeps the tax of 2026', () => {
    const rows = [row('2026-12-31'), row('2027-01-01')];
    expect(dates(rows, F27, '2026-12-31')).toEqual(['2027-01-01']);
  });

  it('without the market price, or damaged, a row stays as it is', () => {
    const rows = [
      row('2026-12-15', F26, false),
      { ...row('2026-12-16'), value: '{oops' },
    ];
    expect(dates(rows, OTHER, '2026-12-15')).toEqual([]);
  });

  it('the tax change is known by its size only', () => {
    expect(isTaxChange([-0.0043, -0.0044], 2027)).toBe(true);
    expect(isTaxChange([-0.0043, -0.01], 2027)).toBe(false);
    expect(isTaxChange([], 2027)).toBe(false);
    expect(isTaxChange([-0.0043], 2035)).toBe(false);
  });
});

describe('after a plan run', () => {
  const day = (date: string) =>
    parseEnergyPrices({
      pricesPerInterval: Array.from({ length: 96 }, (_, k) => ({
        periodStart: new Date(startMs(date) + k * 900_000).toISOString(),
        periodEnd: new Date(startMs(date) + (k + 1) * 900_000).toISOString(),
        value: spotOf(k),
      })),
    });
  const now = startMs('2027-01-05') + 10 * 3_600_000;
  const run = (s: SqliteStorage, formula: typeof F26): string[] =>
    refreshPrices(
      s,
      { days: [day('2027-01-05')], formula },
      '2027-01-05',
      now,
      AMS
    );
  const from = startMs('2026-12-31') / 1000;
  const to = startMs('2027-01-06') / 1000;

  it('readers find the new price, once, and hear which days changed', () => {
    const s = new SqliteStorage(sqlite, null);
    s.writeContext([row('2026-12-31'), row('2027-01-01'), row('2027-01-04')]);
    // The app was off when the prices of today came: kept now.
    expect(run(s, F26)).toEqual([]);
    expect(keptPrices(s, from, to).get('2027-01-05')![3]).toBe(price(F26, 3));
    // The user fills in the formula of 2027.
    expect(run(s, F27)).toEqual(['2027-01-01', '2027-01-04']);
    const kept = keptPrices(s, from, to);
    expect(kept.get('2026-12-31')![3]).toBe(price(F26, 3));
    for (const d of ['2027-01-01', '2027-01-04', '2027-01-05']) {
      expect(kept.get(d)![3], d).toBe(price(F27, 3));
    }
    const rows = s.readContextFor([PRICE_SOURCE], 0, 4e9).length;
    expect(run(s, F27)).toEqual([]);
    expect(s.readContextFor([PRICE_SOURCE], 0, 4e9)).toHaveLength(rows);
    s.close();
  });
});

// 0.7.2: the prices are kept from the first day on, the formula comes later.
describe('the first formula of somebody new', () => {
  const day = (date: string) =>
    parseEnergyPrices({
      pricesPerInterval: Array.from({ length: 96 }, (_, k) => ({
        periodStart: new Date(startMs(date) + k * 900_000).toISOString(),
        periodEnd: new Date(startMs(date) + (k + 1) * 900_000).toISOString(),
        value: spotOf(k),
      })),
    });
  const run = (
    s: SqliteStorage,
    today: string,
    formula: typeof F26 | null
  ): string[] =>
    refreshPrices(
      s,
      { days: [day(today)], formula },
      today,
      startMs(today) + 10 * 3_600_000,
      AMS
    );
  const kept = (s: SqliteStorage): Map<string, LoggedPrices> =>
    new Map(
      s
        .readContextFor([PRICE_SOURCE], 0, 2e9, ACTUAL_LOG_KEY)
        .map(r => JSON.parse(r.value!) as LoggedPrices)
        .map(v => [v.date, v])
    );

  it('counts for the days before it as well, once', () => {
    const s = new SqliteStorage(sqlite, null);
    s.writeContext([row('2026-12-13')]); // of before: with a formula
    for (const d of ['2026-12-14', '2026-12-15', '2026-12-16']) {
      expect(run(s, d, null)).toEqual([]);
    }
    const at = (date: string): number => kept(s).get(date)!.prices[40]!;
    expect(at('2026-12-15')).toBeCloseTo(spotOf(40), 6);
    expect(run(s, '2026-12-16', F26)).toEqual(['2026-12-14', '2026-12-15']);
    for (const d of ['2026-12-14', '2026-12-15', '2026-12-16']) {
      expect(at(d)).toBe(price(F26, 40));
    }
    // From now on it is a formula like any other: another one is not theirs.
    expect(run(s, '2026-12-16', OTHER)).toEqual([]);
    expect(at('2026-12-15')).toBe(price(F26, 40));
    expect(at('2026-12-16')).toBe(price(OTHER, 40));
    expect(at('2026-12-13')).toBe(price(F26, 40));
  });

  it('away for a day and back: that day gets it back', () => {
    const s = new SqliteStorage(sqlite, null);
    expect(run(s, '2026-12-14', F26)).toEqual([]);
    expect(run(s, '2026-12-14', null)).toEqual([]);
    expect(kept(s).get('2026-12-14')!.prices[40]).toBeCloseTo(spotOf(40), 6);
    expect(run(s, '2026-12-15', null)).toEqual([]);
    expect(run(s, '2026-12-15', F26)).toEqual(['2026-12-14']);
    expect(kept(s).get('2026-12-14')!.prices[40]).toBe(price(F26, 40));
  });
});

describe('the mean price the charge counts at', () => {
  it('of a whole day only', () => {
    expect(meanDayPrice([0.1, 0.3])).toBeCloseTo(0.2, 12);
    expect(meanDayPrice([])).toBeNull();
    const part = Array.from({ length: 96 }, (_, k) => (k < 80 ? 0.2 : null));
    expect(meanDayPrice(part)).toBeNull();
  });

  it('a day is done again when its price or that of the next day is another', () => {
    const s = new SqliteStorage(sqlite, null);
    s.writeContext([row('2026-12-15'), row('2026-12-16', OTHER)]);
    const means = keptMeans(
      s,
      startMs('2026-12-15') / 1000,
      startMs('2026-12-16') / 1000
    );
    const d = (dayP: number, nextP: number | null, date = '2026-12-15') =>
      chargePriceStale({ date, dayP, nextP }, means);
    const [a, b] = [means.get('2026-12-15')!, means.get('2026-12-16')!];
    expect(b - a).toBeCloseTo(0.015 * 1.21, 4);
    expect(d(a, b)).toBe(false);
    expect(d(Math.round(a * 1e6) / 1e6, Math.round(b * 1e6) / 1e6)).toBe(false);
    expect(d(a, null)).toBe(true); // came in later
    expect(d(a + 0.004, b)).toBe(true);
    expect(chargePriceStale({ date: '2026-12-15' }, means)).toBe(true);
    // The prices of the 17th are not kept: nothing better is known.
    expect(d(b, null, '2026-12-16')).toBe(false);
    s.close();
  });
});
