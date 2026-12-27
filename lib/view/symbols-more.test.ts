import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { SolarStatus } from '../solar/service';
import {
  pageSymbols,
  SYMBOL_WORDS,
  symbolWord,
  viewSymbols,
  weatherSymbols,
  type SymbolLang,
  type WeatherKind,
} from './symbols';

/**
 * 0.5.0 (D3b): the symbols in more places. The widgets get the word of a
 * step from the app (`symbolWord`), the same words as the settings page
 * (`settings.symbols` in the locales); tab Zon en weer gets the drawing of
 * every day and hour of the forecast (`weatherSymbols`), a clear hour after
 * dark being the night.
 */

const root = path.join(__dirname, '../..');
const locale = (lang: SymbolLang): Record<string, string> =>
  (
    JSON.parse(
      readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
    ) as { settings: { symbols: Record<string, string> } }
  ).settings.symbols;

/** A moment in Amsterdam (winter time, UTC+1). */
const ams = (local: string): number => Date.parse(`${local}:00+01:00`);
const KINDS: WeatherKind[] = [
  'clear',
  'partly',
  'cloudy',
  'fog',
  'rain',
  'snow',
  'storm',
  'night',
];

describe('the word next to a symbol', () => {
  it('is the word of the settings page, in both languages', () => {
    for (const lang of ['nl', 'en'] as const) {
      const t = locale(lang);
      expect(SYMBOL_WORDS[lang].sun).toEqual(
        [1, 2, 3, 4].map(k => t[`sun_${k}`])
      );
      expect(SYMBOL_WORDS[lang].price).toEqual(
        [1, 2, 3, 4, 5].map(k => t[`price_${k}`])
      );
      for (const k of KINDS) {
        expect(SYMBOL_WORDS[lang].wx[k], `${lang} ${k}`).toBe(t[`wx_${k}`]);
        expect(symbolWord('wx', k, lang)).toBe(t[`wx_${k}`]);
      }
      expect(symbolWord('sun', 3, lang)).toBe(t.sun_3);
      expect(symbolWord('price', 5, lang)).toBe(t.price_5);
    }
  });

  it('Dutch unless English is asked', () => {
    expect(symbolWord('sun', 1)).toBe('weinig');
    // 0.6.0: English says "expensive", not "dear" (wording changed on purpose).
    expect(symbolWord('price', 4, 'en')).toBe('expensive');
    expect(symbolWord('price', 4, 'de' as SymbolLang)).toBe('duur');
  });

  it('nothing for a step or kind it does not know', () => {
    for (const v of [0, 5, 1.5, -1, '2', null, undefined, Number.NaN]) {
      expect(symbolWord('sun', v), String(v)).toBeNull();
    }
    expect(symbolWord('price', 6)).toBeNull();
    expect(symbolWord('price', 0)).toBeNull();
    for (const v of ['hail', 'toString', 'constructor', '', 1, null]) {
      expect(symbolWord('wx', v), String(v)).toBeNull();
    }
  });
});

describe('the weather of each day and hour (Inzicht, Zon)', () => {
  const place = { source: 'homey', lat: 52.09, lon: 5.12 };
  const solar = (weather: unknown, location: unknown = place) =>
    ({ location, planes: [], weather }) as unknown as SolarStatus;
  const weather = {
    at: ams('2026-12-15T12:00'),
    days: [
      { date: '2026-12-15', code: 2 },
      { date: '2026-12-16', code: 61 },
      { date: '2026-12-17', code: 99 },
    ],
    hours: [
      // Daylight: the kind of the code.
      { t: ams('2026-12-15T12:00'), code: 0 },
      { t: ams('2026-12-15T13:00'), code: 2 },
      // After dark: a clear or half clouded sky is the night, the rest not.
      { t: ams('2026-12-15T19:00'), code: 1 },
      { t: ams('2026-12-15T20:00'), code: 2 },
      { t: ams('2026-12-15T21:00'), code: 3 },
      { t: ams('2026-12-15T22:00'), code: 63 },
      { t: ams('2026-12-15T23:00'), code: 4 },
    ],
  };

  it('a drawing per day (never the night) and per hour', () => {
    expect(weatherSymbols(solar(weather))).toEqual({
      days: [
        { date: '2026-12-15', kind: 'partly' },
        { date: '2026-12-16', kind: 'rain' },
        { date: '2026-12-17', kind: 'storm' },
      ],
      hours: [
        { t: ams('2026-12-15T12:00'), kind: 'clear' },
        { t: ams('2026-12-15T13:00'), kind: 'partly' },
        { t: ams('2026-12-15T19:00'), kind: 'night' },
        { t: ams('2026-12-15T20:00'), kind: 'night' },
        { t: ams('2026-12-15T21:00'), kind: 'cloudy' },
        { t: ams('2026-12-15T22:00'), kind: 'rain' },
        // A code it does not know: no drawing, the word stays.
        { t: ams('2026-12-15T23:00'), kind: null },
      ],
    });
  });

  it('sunset in December: dark at 17:00, light at 16:00', () => {
    const at = (hm: string) =>
      weatherSymbols(
        solar({ days: [], hours: [{ t: ams(`2026-12-15T${hm}`), code: 0 }] })
      ).hours[0]?.kind;
    expect(at('16:00')).toBe('clear');
    expect(at('17:00')).toBe('night');
    expect(at('08:00')).toBe('night');
    expect(at('09:00')).toBe('clear');
  });

  it('without a place never the night', () => {
    const noPlace = weatherSymbols(solar(weather, null));
    expect(noPlace.hours.map(h => h.kind)).toEqual([
      'clear',
      'partly',
      'clear',
      'partly',
      'cloudy',
      'rain',
      null,
    ]);
  });

  it('leaves out what is no day or hour; no forecast: empty lists', () => {
    expect(weatherSymbols(null)).toEqual({ days: [], hours: [] });
    expect(weatherSymbols(undefined)).toEqual({ days: [], hours: [] });
    expect(weatherSymbols(solar(null))).toEqual({ days: [], hours: [] });
    expect(weatherSymbols(solar({ days: 'x', hours: { t: 1 } }, 'x'))).toEqual({
      days: [],
      hours: [],
    });
    const odd = weatherSymbols(
      solar({
        days: [
          null,
          7,
          { code: 3 },
          { date: 20261215, code: 3 },
          { date: '2026-12-15' },
        ],
        hours: [
          null,
          { t: 'x', code: 0 },
          { t: Number.NaN },
          { code: 0 },
          { t: 0 },
        ],
      })
    );
    expect(odd).toEqual({
      days: [{ date: '2026-12-15', kind: null }],
      hours: [{ t: 0, kind: null }],
    });
  });
});

describe('what GET /ems/shadow sends the settings page', () => {
  it('the steps of the widgets and the weather of each day and hour', () => {
    const s = {
      location: null,
      planes: [{ todayKwh: 1, tomorrowKwh: 2 }],
      weather: {
        days: [{ date: '2026-12-15', code: 45 }],
        hours: [{ t: ams('2026-12-15T19:00'), code: 3 }],
      },
    } as unknown as SolarStatus;
    const i = {
      solar: s,
      prices: null,
      nowMs: ams('2026-12-15T19:05'),
      timeZone: 'Europe/Amsterdam',
    };
    const page = pageSymbols(i);
    const { weather, ...rest } = page;
    expect(rest).toEqual(viewSymbols(i));
    expect(weather).toEqual(weatherSymbols(s));
    expect(weather.days).toEqual([{ date: '2026-12-15', kind: 'fog' }]);
    // As plain data over the line.
    expect(JSON.parse(JSON.stringify(page))).toEqual(page);
  });
});
