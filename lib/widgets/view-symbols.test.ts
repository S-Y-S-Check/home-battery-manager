import { describe, expect, it } from 'vitest';
import type { ShadowStatus } from '../ems/shadow';
import type { SolarStatus } from '../solar/service';
import { viewSymbols } from '../view/symbols';
import {
  actCode,
  batteryWidget,
  pricesWidget,
  sunWidget,
  type ActCode,
  type WidgetInput,
} from './view';

/**
 * 0.5.0: the widgets take their steps from the same module as
 * the settings page (`lib/view/symbols.ts`), so both show the same symbol
 * for the same numbers.
 */

const AMS = 'Europe/Amsterdam';
// Saturday 12-12-2026 21:10 local (dark).
const NOW = Date.parse('2026-12-12T20:10:00Z');
const MIDNIGHT = Date.parse('2026-12-11T23:00:00Z');

const solar = {
  location: { source: 'homey', lat: 52.09, lon: 5.12 },
  planes: [
    { name: 'Dak', kind: 'ac', todayKwh: 0.71, tomorrowKwh: 0.85 },
    { name: 'Schuur', kind: 'dc', todayKwh: 0.46, tomorrowKwh: null },
  ],
  weather: {
    at: NOW,
    days: [
      { date: '2026-12-12', code: 2, tMin: 1, tMax: 5 },
      { date: '2026-12-13', code: 71, tMin: -1, tMax: 2 },
    ],
    hours: [{ t: Date.parse('2026-12-12T20:00:00Z'), code: 0 }],
  },
  backtest: {
    list: [
      { date: '2026-12-01', meas: 2, pred: 2 },
      { date: '2026-12-02', meas: 1, pred: 1 },
      { date: '2026-12-03', meas: 1.5, pred: 1.5 },
    ],
  },
} as unknown as SolarStatus;

const status = {
  enabled: true,
  lastRunAt: NOW - 60_000,
  lastError: null,
  notes: [],
  last: null,
  plan: null,
  sources: null,
  prices: {
    intervalMin: 15,
    formula: null,
    exportFormula: null,
    now: { price: 0.356, rank: 47, of: 96 },
    days: [
      {
        date: '2026-12-12',
        n: 96,
        avg: 0.36,
        min: 0.31,
        minAt: '23:45',
        max: 0.4,
        maxAt: '09:00',
        start: MIDNIGHT,
        // The quarter of NOW (21:00): 46 are cheaper.
        q: Array.from({ length: 96 }, (_, i) =>
          i === 84 ? 0.356 : i < 46 ? 0.31 : 0.4
        ),
      },
    ],
  },
} as unknown as ShadowStatus;

function input(over: Partial<WidgetInput> = {}): WidgetInput {
  return {
    nowMs: NOW,
    timeZone: AMS,
    status,
    now: null,
    measured: [],
    evaluation: [],
    solar,
    solarMeasuredKwh: null,
    ...over,
  };
}

describe('the widgets show the steps of the settings page', () => {
  const page = viewSymbols({
    solar,
    prices: status.prices,
    nowMs: NOW,
    timeZone: AMS,
  });

  it('Zon: the sun of today and tomorrow, the weather of the day and now', () => {
    const w = sunWidget(input());
    expect(w.steps).toEqual({
      today: { step: 3, good: 2, pct: 59 },
      tomorrow: { step: 2, good: 2, pct: 43 },
      weatherToday: 'partly',
      weatherTomorrow: 'snow',
      weatherNow: 'night',
    });
    expect(w.steps.today).toEqual(page.days[0]!.sun);
    expect(w.steps.tomorrow).toEqual(page.days[1]!.sun);
    // What was there stays the same.
    expect(w).toMatchObject({ todayKwh: 1.2, tomorrowKwh: 0.9 });
  });

  it('Stroomprijs: the price now in five steps', () => {
    const w = pricesWidget(input());
    expect(w.nowStep).toEqual({
      step: 3,
      flat: false,
      avg: 0.36,
      spread: 0.09,
    });
    expect(w.nowStep).toEqual(page.price);
    expect(w.now).toEqual({ price: 0.356, rank: 47, of: 96 });
  });

  it('without data: no steps, as before', () => {
    const none = input({ solar: null, status: null });
    expect(sunWidget(none).steps).toEqual({
      today: null,
      tomorrow: null,
      weatherToday: null,
      weatherTomorrow: null,
      weatherNow: null,
    });
    expect(pricesWidget(none).nowStep).toBeNull();
    expect(batteryWidget(none).action).toBeNull();
  });
});

describe('what the battery does: the same code as before 0.5.0', () => {
  /** actCode of 0.4.29, as it was written there. */
  function before(a: string, soc: number | null, res: number | null): ActCode {
    if (/^G\d+$/.test(a)) return 'c';
    if (/^D\d+$/.test(a)) return 'd';
    if (a === 'SELF') return 's';
    if (res !== null && soc !== null && soc <= res + 3) return 'r';
    return 'h';
  }

  it('for every kind of code, charge and reserve', () => {
    const codes = ['SELF', 'HOLD', 'G1800', 'G0', 'D800', 'D', 'G', 'x', ''];
    const socs = [null, 0, 10, 29.9, 33, 33.01, 60, 100, Number.NaN];
    const reserves = [null, 0, 10, 30, Number.NaN];
    let n = 0;
    for (const a of codes) {
      for (const soc of socs) {
        for (const res of reserves) {
          expect(actCode(a, soc, res)).toBe(before(a, soc, res));
          n++;
        }
      }
    }
    expect(n).toBe(405);
  });
});

describe('0.5.0 (D3b): the words of the steps, in the language of the widget', () => {
  it('Zon: the step and the weather of today, tomorrow and now', () => {
    expect(sunWidget(input()).stepWords).toEqual({
      today: 'goed',
      tomorrow: 'matig',
      weatherToday: 'half bewolkt',
      weatherTomorrow: 'sneeuw',
      weatherNow: 'nacht (helder)',
    });
    expect(sunWidget(input({ lang: 'en' })).stepWords).toEqual({
      today: 'good',
      tomorrow: 'some',
      weatherToday: 'partly cloudy',
      weatherTomorrow: 'snow',
      weatherNow: 'night (clear)',
    });
  });

  it('Stroomprijs: the word of the price now', () => {
    expect(pricesWidget(input()).nowWord).toBe('gemiddeld');
    expect(pricesWidget(input({ lang: 'en' })).nowWord).toBe('average');
    const dear = {
      ...status,
      prices: {
        ...status.prices!,
        days: status.prices!.days.map(d => ({
          ...d,
          q: d.q.map((_, i) => (i === 84 ? 0.4 : 0.31)),
        })),
      },
    } as ShadowStatus;
    expect(pricesWidget(input({ status: dear })).nowWord).toBe('heel duur');
  });

  it('no step, no word', () => {
    const none = input({ solar: null, status: null });
    expect(sunWidget(none).stepWords).toEqual({
      today: null,
      tomorrow: null,
      weatherToday: null,
      weatherTomorrow: null,
      weatherNow: null,
    });
    expect(pricesWidget(none).nowWord).toBeNull();
    // A weather forecast without a month of sun behind it: words only for
    // the weather.
    const fresh = { ...solar, backtest: null } as unknown as SolarStatus;
    expect(sunWidget(input({ solar: fresh })).stepWords).toMatchObject({
      today: null,
      tomorrow: null,
      weatherToday: 'half bewolkt',
    });
  });
});
