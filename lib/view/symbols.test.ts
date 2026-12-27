import { describe, expect, it } from 'vitest';
import type { PriceSummary } from '../ems/price-summary';
import type { SolarStatus } from '../solar/service';
import {
  actionKind,
  isNight,
  priceDayAt,
  priceStep,
  PRICE_FLAT_EUR,
  sunStep,
  SUN_STEPS,
  viewSymbols,
  weatherKind,
} from './symbols';

const ZONE = 'Europe/Amsterdam';
/** A moment in Amsterdam (winter time, UTC+1): "2026-12-15T19:05". */
const ams = (local: string): number => Date.parse(`${local}:00+01:00`);

describe('the sun in four steps against a good day of its month', () => {
  const dec = [
    { date: '2026-12-01', meas: 2.0, pred: 1.7 },
    { date: '2026-12-02', meas: 0.4, pred: 0.6 },
    { date: '2026-12-03', meas: 1.5, pred: 1.6 },
  ];
  const step = (kwh: unknown, list: unknown = dec, date = '2026-12-15') =>
    sunStep(kwh, list, date);

  it('steps at a quarter, a half and 80 % of that day', () => {
    expect(SUN_STEPS).toEqual([0.25, 0.5, 0.8]);
    expect(step(0.3)).toEqual({ step: 1, good: 2, pct: 15 });
    expect(step(0.49)?.step).toBe(1);
    expect(step(0.5)?.step).toBe(2);
    expect(step(0.99)?.step).toBe(2);
    expect(step(1.0)?.step).toBe(3);
    expect(step(1.59)?.step).toBe(3);
    expect(step(1.6)?.step).toBe(4);
    expect(step(2.5)).toEqual({ step: 4, good: 2, pct: 125 });
    expect(step(0)?.step).toBe(1);
  });

  it('takes its own month, else every day of the look back', () => {
    const nov = [{ date: '2026-11-20', meas: 5, pred: 5 }];
    expect(step(1.0, [...nov, ...dec])?.good).toBe(2);
    // Two days of December are too few: then the whole look back counts.
    expect(step(1.0, [...nov, ...dec.slice(1)])?.good).toBe(5);
    // A day of January measures against all it has (no January yet).
    expect(sunStep(1.0, [...nov, ...dec], '2027-01-01')?.good).toBe(5);
  });

  it('uses the forecast of a day without a measurement', () => {
    const list = dec.map(d => ({ ...d, meas: null }));
    expect(step(0.9, list)).toEqual({ step: 3, good: 1.7, pct: 53 });
  });

  it('says nothing without numbers', () => {
    expect(step(null)).toBeNull();
    expect(step(Number.NaN)).toBeNull();
    expect(step(Number.POSITIVE_INFINITY)).toBeNull();
    expect(step(-1)).toBeNull();
    expect(step('0,3')).toBeNull();
    expect(sunStep(0.3, undefined, '2026-12-15')).toBeNull();
    expect(step(0.3, 'list')).toBeNull();
    expect(step(0.3, [])).toBeNull();
    expect(step(0.3, [{ date: '2026-12-01', meas: 'x' }, null, 7])).toBeNull();
    expect(step(0.3, [{ date: '2026-12-01', meas: -2, pred: -1 }])).toBeNull();
    expect(sunStep(0.3, dec, null)?.good).toBe(2);
    // A month of dark days gives no measure for "good".
    expect(
      step(
        0.01,
        dec.map(d => ({ ...d, meas: 0, pred: 0 }))
      )
    ).toBeNull();
  });
});

describe('the price in five steps within the day', () => {
  const day = { min: 0.279, max: 0.371 };
  const of = (rank: number) => priceStep({ price: 0.3, rank, of: 96 }, day);

  it('by its place among the quarters of the day, in fifths', () => {
    expect(
      [1, 20, 21, 39, 40, 58, 59, 77, 78, 96].map(r => of(r)?.step)
    ).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    expect(of(76)).toEqual({ step: 4, flat: false });
    // An hour price (24 a day) the same way.
    expect(priceStep({ rank: 24, of: 24 }, day)?.step).toBe(5);
    // Without the day's numbers the place alone decides.
    expect(priceStep({ price: 0.3, rank: 91, of: 96 }, null)?.step).toBe(5);
  });

  it('is “average” when the day differs less than 3 cents', () => {
    expect(PRICE_FLAT_EUR).toBe(0.03);
    const flat = { min: 0.3, max: 0.329 };
    expect(priceStep({ rank: 96, of: 96 }, flat)).toEqual({
      step: 3,
      flat: true,
    });
    expect(priceStep({ rank: 1, of: 96 }, { min: 0.3, max: 0.33 })).toEqual({
      step: 1,
      flat: false,
    });
  });

  it('says nothing without a place', () => {
    expect(priceStep(null, day)).toBeNull();
    expect(priceStep([1, 96], day)).toBeNull();
    expect(priceStep({ price: 0.3 }, day)).toBeNull();
    expect(priceStep({ price: 0.3, rank: 'x', of: 96 }, day)).toBeNull();
    expect(priceStep({ price: 0.3, rank: 1, of: 0 }, day)).toBeNull();
    // A rank out of range still lands on 1 … 5.
    expect(priceStep({ rank: 200, of: 96 }, day)?.step).toBe(5);
    expect(priceStep({ rank: -5, of: 96 }, day)?.step).toBe(1);
  });
});

describe('the day of the prices', () => {
  const day = (start: number, n = 96) => ({
    date: 'x',
    n,
    avg: 0.3,
    min: 0.2,
    minAt: '03:00',
    max: 0.4,
    maxAt: '18:00',
    start,
    q: Array<number>(n).fill(0.3),
  });
  const a = ams('2026-12-15T00:00');
  const b = ams('2026-12-16T00:00');
  const prices = (days: unknown[]): PriceSummary =>
    ({
      intervalMin: 15,
      formula: null,
      exportFormula: null,
      now: null,
      days,
    }) as PriceSummary;

  it('is the one that holds now, else the first', () => {
    const p = prices([day(a), day(b)]);
    expect(priceDayAt(p, a + 5 * 3_600_000)?.start).toBe(a);
    expect(priceDayAt(p, b + 60_000)?.start).toBe(b);
    expect(priceDayAt(p, b + 25 * 3_600_000)?.start).toBe(a);
    expect(priceDayAt(null, a)).toBeNull();
    expect(priceDayAt(prices([]), a)).toBeNull();
    expect(priceDayAt(prices([null, day(b)]), b)?.start).toBe(b);
    expect(priceDayAt(prices([7]), a)).toBeNull();
  });
});

describe('the weather in eight drawings', () => {
  it('groups the codes of Open-Meteo', () => {
    expect([0, 1, 2, 3, 45, 48].map(c => weatherKind(c))).toEqual([
      'clear',
      'clear',
      'partly',
      'cloudy',
      'fog',
      'fog',
    ]);
    expect([51, 57, 61, 67, 80, 82].map(c => weatherKind(c))).toEqual(
      Array(6).fill('rain')
    );
    expect([71, 77, 85, 86].map(c => weatherKind(c))).toEqual(
      Array(4).fill('snow')
    );
    expect([95, 96, 99].map(c => weatherKind(c))).toEqual(
      Array(3).fill('storm')
    );
  });

  it('a clear or half clouded sky at night is the night', () => {
    expect(weatherKind(0, true)).toBe('night');
    expect(weatherKind(1, true)).toBe('night');
    expect(weatherKind(2, true)).toBe('night');
    expect(weatherKind(3, true)).toBe('cloudy');
    expect(weatherKind(61, true)).toBe('rain');
  });

  it('nothing for a code it does not know', () => {
    for (const c of [null, undefined, 42, 50, 68, 100, '3', Number.NaN]) {
      expect(weatherKind(c)).toBeNull();
    }
  });

  it('knows the night from the height of the sun', () => {
    // Utrecht, 15-12: dark at 19:05, light at noon.
    expect(isNight(52.09, 5.12, ams('2026-12-15T19:05'))).toBe(true);
    expect(isNight(52.09, 5.12, ams('2026-12-15T12:30'))).toBe(false);
    // Unknown place or moment: never night.
    expect(isNight(null, 5.12, ams('2026-12-15T19:05'))).toBe(false);
    expect(isNight('52', '5', ams('2026-12-15T19:05'))).toBe(false);
    expect(isNight(52.09, 5.12, Number.NaN)).toBe(false);
  });
});

describe('what the battery does', () => {
  it('as the page and the widgets name it', () => {
    expect(actionKind('G1800', 50, 30)).toBe('charge');
    expect(actionKind('D800', 50, 30)).toBe('dis');
    expect(actionKind('SELF', 31, 30)).toBe('self');
    expect(actionKind('HOLD', 33, 30)).toBe('res');
    expect(actionKind('HOLD', 33.1, 30)).toBe('hold');
    expect(actionKind('HOLD', 60, 30)).toBe('hold');
    expect(actionKind('HOLD', 20, null)).toBe('hold');
    expect(actionKind('HOLD', null, 30)).toBe('hold');
    expect(actionKind(undefined, 50, 30)).toBe('hold');
    expect(actionKind('G', 50, 30)).toBe('hold');
    expect(actionKind(7, 10, 30)).toBe('res');
  });

  it('0.5.0: a D<watt> the plan sells to the grid is a sale', () => {
    expect(actionKind('D800', 50, 30, true)).toBe('sell');
    expect(actionKind('D800', 50, 30, false)).toBe('dis');
    // Only a discharge can be a sale; only true counts.
    for (const a of ['SELF', 'G2400', 'HOLD', 'D', '']) {
      expect(actionKind(a, 50, 30, true)).toBe(actionKind(a, 50, 30));
    }
    expect(
      actionKind('D800', 50, 30, 1 as unknown as boolean),
      'a truthy number is no sale'
    ).toBe('dis');
  });
});

describe('the steps for the page and the widgets', () => {
  const now = ams('2026-12-15T19:05');
  const midnight = ams('2026-12-15T00:00');
  const solar = {
    location: { source: 'homey', lat: 52.09, lon: 5.12 },
    planes: [
      { name: 'Dak', todayKwh: 0.19, tomorrowKwh: 1.5 },
      { name: 'Schuur', todayKwh: 0.11, tomorrowKwh: null },
    ],
    weather: {
      at: now,
      days: [
        { date: '2026-12-15', code: 3, tMin: 3.8, tMax: 7.9 },
        { date: '2026-12-16', code: 61, tMin: 3.5, tMax: 7.6 },
      ],
      hours: [
        { t: ams('2026-12-15T18:00'), code: 3 },
        { t: ams('2026-12-15T19:00'), code: 1 },
      ],
    },
    backtest: {
      list: [
        { date: '2026-12-01', meas: 2.1, pred: 1.7 },
        { date: '2026-12-02', meas: 0.4, pred: 0.6 },
        { date: '2026-12-03', meas: 1.5, pred: 1.6 },
      ],
    },
  } as unknown as SolarStatus;
  const prices = {
    intervalMin: 15,
    formula: null,
    exportFormula: null,
    now: { price: 0.349, rank: 76, of: 96 },
    days: [
      {
        date: '2026-12-15',
        n: 96,
        avg: 0.324,
        min: 0.279,
        minAt: '03:00',
        max: 0.371,
        maxAt: '18:00',
        start: midnight,
        // The quarter of now (19:00): 75 are cheaper.
        q: Array.from({ length: 96 }, (_, i) =>
          i === 76 ? 0.349 : i < 75 ? 0.3 : 0.37
        ),
      },
    ],
  } as PriceSummary;

  it('today and tomorrow, the price now and the weather of this hour', () => {
    expect(viewSymbols({ solar, prices, nowMs: now, timeZone: ZONE })).toEqual({
      days: [
        {
          date: '2026-12-15',
          sunKwh: 0.3,
          sun: { step: 1, good: 2.1, pct: 14 },
          code: 3,
          weather: 'cloudy',
        },
        {
          date: '2026-12-16',
          sunKwh: 1.5,
          sun: { step: 3, good: 2.1, pct: 71 },
          code: 61,
          weather: 'rain',
        },
      ],
      price: { step: 4, flat: false, avg: 0.324, spread: 0.092 },
      // Clear at 19:00, after dark: the night.
      weatherNow: 'night',
    });
  });

  it('tomorrow is the next date also around a change of the clock', () => {
    const day = (nowMs: number) =>
      viewSymbols({
        solar: null,
        prices: null,
        nowMs,
        timeZone: ZONE,
      }).days.map(d => d.date);
    // The night the clock goes back (25-10-2026) and forward (28-03-2027).
    expect(day(Date.parse('2026-10-24T22:30:00Z'))).toEqual([
      '2026-10-25',
      '2026-10-26',
    ]);
    expect(day(Date.parse('2027-03-27T22:30:00Z'))).toEqual([
      '2027-03-27',
      '2027-03-28',
    ]);
    expect(day(Date.parse('2027-03-28T21:59:00Z'))).toEqual([
      '2027-03-28',
      '2027-03-29',
    ]);
  });

  it('a flat day is "average", with its spread', () => {
    const flat = {
      ...prices,
      days: [{ ...prices.days[0]!, min: 0.31, max: 0.33 }],
    };
    expect(
      viewSymbols({ solar, prices: flat, nowMs: now, timeZone: ZONE }).price
    ).toEqual({ step: 3, flat: true, avg: 0.324, spread: 0.02 });
  });

  it('nothing known: no steps, no error', () => {
    const none = viewSymbols({
      solar: null,
      prices: null,
      nowMs: now,
      timeZone: ZONE,
    });
    expect(none.days.map(d => [d.sunKwh, d.sun, d.code, d.weather])).toEqual([
      [null, null, null, null],
      [null, null, null, null],
    ]);
    expect(none.price).toBeNull();
    expect(none.weatherNow).toBeNull();
    const odd = viewSymbols({
      solar: {
        planes: 'x',
        weather: { days: [null, 7], hours: [null, { t: 'x' }] },
        backtest: { list: null },
        location: null,
      } as unknown as SolarStatus,
      prices: { days: 'x', now: 'x' } as unknown as PriceSummary,
      nowMs: now,
      timeZone: 'Not/AZone',
    });
    expect(odd.days.every(d => d.sun === null && d.weather === null)).toBe(
      true
    );
    expect(odd.price).toBeNull();
    expect(odd.weatherNow).toBeNull();
  });

  it('the weather now without a place is the day kind, never the night', () => {
    const noPlace = { ...solar, location: null } as SolarStatus;
    expect(
      viewSymbols({ solar: noPlace, prices, nowMs: now, timeZone: ZONE })
        .weatherNow
    ).toBe('clear');
    // An hour that is not there yet: nothing.
    expect(
      viewSymbols({
        solar,
        prices,
        nowMs: ams('2026-12-15T21:30'),
        timeZone: ZONE,
      }).weatherNow
    ).toBeNull();
  });
});
