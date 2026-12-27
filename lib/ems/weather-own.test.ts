import { describe, expect, it } from 'vitest';
import type { WeatherNow } from '../solar/service';
import type { WeatherHour } from '../solar/weather';
import {
  outageNow,
  ownMessages,
  readWeatherState,
  snowSeen,
  type WeatherOwnInput,
  type WeatherState,
} from './weather-own';

/** 0.6.10: the messages about the weather that come by themselves. */

const HOUR = 3_600_000;
const ZONE = 'Europe/Amsterdam';
const at = (iso: string): number => Date.parse(`${iso}+01:00`);
const NOON = at('2026-12-24T13:00:00');

const hours = (f: (h: number) => Partial<WeatherHour>): WeatherHour[] =>
  Array.from({ length: 48 }, (_, h) => ({
    t: at('2026-12-24T00:00:00') + h * HOUR,
    temp: 5,
    cloud: 60,
    code: 3,
    rain: 0,
    ...f(h),
  }));
const weather = (more: Partial<WeatherNow> = {}): WeatherNow => ({
  hours: hours(() => ({})),
  days: [{ date: '2026-12-24', tMin: 0, tMax: 1, cloud: 30, rain: 0, code: 3 }],
  tomorrowKwh: 2,
  ratio: null,
  allMeasured: true,
  planesSet: 1,
  forecastAt: null,
  forecast: { okAt: 1, failure: null, retryAt: null },
  ...more,
});
const input = (
  now: number,
  more: Partial<WeatherOwnInput> = {}
): WeatherOwnInput => ({
  now,
  zone: ZONE,
  weather: weather(),
  state: { sent: {} },
  cellC: 12,
  low: null,
  zeroAt: null,
  soc: 50,
  maxSocPct: 100,
  manual: { coldC: 10, coldW: 1600, chargeW: 2400, capKwh: 7.2 },
  freeOut: true,
  reservePct: 0,
  capKwh: 7,
  panelsHeld: false,
  sunSoFar: () => null,
  ...more,
});
const ids = (i: WeatherOwnInput): string[] =>
  ownMessages(i, 'nl').send.map(m => m.id);
const first = (i: WeatherOwnInput): string | undefined =>
  ownMessages(i, 'nl').send[0]?.text;

describe('the sun of the last hour', () => {
  it('30 % off, once a day, and never at night', () => {
    const less = { weather: weather({ ratio: 0.5 }) };
    expect(first(input(NOON, less))).toContain('maar 50 % van de verwachting');
    expect(ids(input(NOON, { weather: weather({ ratio: 0.71 }) }))).toEqual([]);
    expect(ids(input(NOON, { weather: weather({ ratio: 1.3 }) }))).toEqual([
      'zon_meevaller',
    ]);
    const { state } = ownMessages(input(NOON, less), 'nl');
    expect(ids(input(NOON + HOUR, { ...less, state }))).toEqual([]);
    expect(ids(input(NOON + 24 * HOUR, { ...less, state }))).toEqual([
      'zon_valt_tegen',
    ]);
    for (const t of ['2026-12-24T22:00:00', '2026-12-24T06:55:00']) {
      expect(ids(input(at(t), less))).toEqual([]);
    }
  });
});

describe('frost and a battery below zero', () => {
  const frozen = weather({ hours: hours(h => ({ temp: h > 24 ? -3 : 2 })) });
  const EVE = at('2026-12-24T19:00:00');
  const low = { cellC: 4.5, t: at('2026-12-25T06:00:00'), socPct: 50 };

  it('a frosty night that cools the battery down', () => {
    const i = input(EVE, { weather: frozen, low });
    expect(first(i)).toBe(
      'Vannacht vriest het (−3 °C). De accu koelt af tot 4,5 °C rond 06:00 en laadt dan trager. 🥶'
    );
    expect(ids({ ...i, weather: weather() })).toEqual([]); // no frost
    expect(ids({ ...i, low: { ...low, cellC: 11 } })).toEqual([]);
    expect(ids({ ...i, cellC: 5 })).toEqual([]); // as cold already
    expect(ids(input(NOON, { weather: frozen, low }))).toEqual([]);
    expect(ids({ ...i, weather: weather({ hours: [] }) })).toEqual([]);
  });

  it('below zero, also at night; a day later at the earliest', () => {
    const night = at('2026-12-25T03:00:00');
    const zero = input(night, { cellC: -1.5 });
    expect(first(zero)).toContain('de accu is onder nul (−1,5 °C)');
    const later = input(EVE, {
      low: { ...low, cellC: -1.5 },
      zeroAt: at('2026-12-25T04:00:00'),
      weather: frozen,
    });
    const out = ownMessages(later, 'nl');
    // It says the frost as well: no second message about it.
    expect(out.send.map(m => m.id)).toEqual(['accu_onder_nul']);
    expect(out.send[0]!.text).toContain('zakt rond 04:00 onder nul (−1,5 °C)');
    expect(ids({ ...zero, state: out.state })).toEqual([]);
    expect(ids({ ...zero, now: EVE + 24 * HOUR, state: out.state })).toEqual([
      'accu_onder_nul',
    ]);
    expect(ids(input(night, { cellC: -0.02 }))).toEqual([]);
    expect(ids(input(night, { cellC: null }))).toEqual([]);
  });
});

describe('snow, heat and thunder', () => {
  const snowy = weather({
    hours: hours(h => ({ code: h === 5 ? 73 : 1, cloud: h < 8 ? 90 : 20 })),
  });
  const sunSoFar = () => ({ gotKwh: 0.2, wantKwh: 2.1 });
  const snow = input(NOON, {
    weather: snowy,
    state: { sent: {}, snowAt: at('2026-12-24T05:00:00') },
    sunSoFar,
  });

  it('snow on the panels: every condition counts', () => {
    expect(first(snow)).toContain(
      'Tot 13:00 kwam er maar 0,2 van de verwachte'
    );
    const not: Array<Partial<WeatherOwnInput>> = [
      { now: NOON - HOUR },
      { now: NOON + 2 * HOUR },
      { state: { sent: {} } },
      { state: { sent: {}, snowAt: NOON - 25 * HOUR } },
      { soc: 99.5 },
      { panelsHeld: true },
      { weather: { ...snowy, allMeasured: false } },
      { weather: { ...snowy, hours: hours(() => ({ cloud: 80 })) } },
      { weather: { ...snowy, days: [] } },
      { sunSoFar: () => null },
      { sunSoFar: () => ({ gotKwh: 1, wantKwh: 2.1 }) },
      { sunSoFar: () => ({ gotKwh: 0, wantKwh: 0.3 }) },
    ];
    for (const x of not)
      expect(ids({ ...snow, ...x }), JSON.stringify(x)).toEqual([]);
  });

  it('remembers the last hour with snow', () => {
    expect(snowSeen(snowy, NOON, undefined)).toBe(at('2026-12-24T05:00:00'));
    expect(snowSeen(weather(), NOON, 7)).toBe(7);
    // Snow that is still to come does not lie there yet.
    expect(snowSeen(snowy, at('2026-12-24T04:00:00'), undefined)).toBe(
      undefined
    );
  });

  it('heat: only when it holds the charging of this battery back', () => {
    const hot = weather({
      days: [
        { date: '2026-12-24', tMin: 20, tMax: 33, cloud: 0, rain: 0, code: 0 },
      ],
    });
    const small = { coldC: 10, coldW: 1600, chargeW: 2400, capKwh: 2.4 };
    const i = input(NOON, { weather: hot, cellC: 46, manual: small });
    expect(first(i)).toContain('Heet vandaag (33 °C): de accu is 46 °C');
    // Three packs still take all of it.
    expect(ids({ ...i, manual: { ...small, capKwh: 7.2 } })).toEqual([]);
    expect(ids({ ...i, cellC: 44 })).toEqual([]);
    expect(ids({ ...i, weather: weather() })).toEqual([]);
  });

  it('thunder within 12 hours, only with a backup reserve', () => {
    const w = weather({ hours: hours(h => ({ code: h === 16 ? 95 : 3 })) });
    const i = input(NOON, { weather: w, reservePct: 20 });
    expect(first(i)).toBe(
      'Onweer verwacht rond 16:00. Je noodstroomreserve staat op 20 % (1,4 kWh); de accu zit nu op 50 %. ⛈️'
    );
    expect(first({ ...i, soc: 15 })).toContain('onder je noodstroomreserve');
    expect(ids({ ...i, reservePct: 0 })).toEqual([]);
    expect(ids({ ...i, now: at('2026-12-24T17:00:00') })).toEqual([]);
  });

  it('two a day together, the most important first', () => {
    const i = input(NOON, {
      cellC: -1.5,
      reservePct: 20,
      weather: weather({
        ratio: 0.5,
        hours: hours(h => ({ code: h === 16 ? 95 : 3 })),
      }),
    });
    const out = ownMessages(i, 'nl');
    expect(out.send.map(m => m.id)).toEqual(['accu_onder_nul', 'onweer']);
    expect(ids({ ...i, now: NOON + HOUR, state: out.state })).toEqual([]);
  });
});

describe('no forecast', () => {
  const SINCE = at('2026-12-24T09:15:00');
  const FROM = at('2026-12-24T08:30:00');
  const failing = (
    kind: 'network' | 'http',
    forecastAt: number | null = FROM
  ) =>
    weather({
      forecastAt,
      forecast: {
        okAt: FROM,
        retryAt: null,
        failure: { kind, status: null, at: SINCE, text: '' },
      },
    });
  const step = (
    now: number,
    state: WeatherState,
    w = failing('network')
  ): ReturnType<typeof ownMessages> => {
    const out = outageNow(state.out, w);
    const { out: _old, ...rest } = state;
    return ownMessages(
      input(now, { weather: w, state: { ...rest, ...(out ? { out } : {}) } }),
      'nl'
    );
  };

  it('after an hour, and once more after a day; not again', () => {
    expect(step(SINCE + 0.5 * HOUR, { sent: {} }).send).toEqual([]);
    const one = step(SINCE + HOUR, { sent: {} });
    expect(one.send[0]!.text).toBe(
      'Geen weerbericht: Open-Meteo is sinds 09:15 niet bereikbaar. Het plan gebruikt de verwachting van 08:30. 📡'
    );
    // Also after a restart with the forecast gone.
    const gone = failing('network', null);
    expect(step(SINCE + 5 * HOUR, one.state, gone).send).toEqual([]);
    // The forecast is a day old, the outage of 09:15 not yet: "over 24 hours
    // … since yesterday 09:15" at 08:36 would not be true.
    expect(step(FROM + 24.1 * HOUR, one.state, gone).send).toEqual([]);
    const two = step(SINCE + 24 * HOUR, one.state, gone);
    expect(two.send[0]!.text).toContain(
      'sinds gisteren 09:15 niet bereikbaar. Het plan rekent nu zonder zon.'
    );
    expect(step(FROM + 50 * HOUR, two.state, gone).send).toEqual([]);
  });

  it('an error in the answer; no planes; back again', () => {
    const e = step(SINCE + 2 * HOUR, { sent: {} }, failing('http'));
    expect(e.send[0]!.text).toContain('geeft sinds 09:15 een fout');
    const none = { ...failing('network'), planesSet: 0 };
    expect(step(SINCE + 2 * HOUR, { sent: {} }, none).send).toEqual([]);
    const out = { since: SINCE, from: FROM, step: 1 };
    expect(outageNow(out, weather())).toBeUndefined();
    // Just started: nothing asked yet, so nothing is known.
    const start = weather({
      forecast: { okAt: null, failure: null, retryAt: null },
    });
    expect(outageNow(out, start)).toEqual(out);
  });
});

it('a damaged state is an empty one', () => {
  for (const raw of [null, '', 'x', '[]', 'null', '{"sent":3,"out":{}}']) {
    expect(readWeatherState(raw)).toEqual({ sent: {} });
  }
  const s: WeatherState = {
    sent: { onweer: 5 },
    snowAt: 3,
    morning: { date: '2026-12-24', soc: [null, 40] },
    out: { since: 1, from: null, step: 0 },
  };
  expect(readWeatherState(JSON.stringify(s))).toEqual(s);
});
