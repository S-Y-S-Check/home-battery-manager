import { afterEach, describe, expect, it } from 'vitest';
import { world } from '../../test/set-world';
import type { WeatherNow } from '../solar/service';
import type { WeatherHour } from '../solar/weather';
import { SHADOW_SOURCE } from './shadow';
import { setTone } from './text-lang';
import { morningPath, plannedNow, toldNow, WEATHER_META } from './weather-run';
import { readWeatherState } from './weather-own';

/** 0.6.10: the weather in the messages, as the service sends them. */

const HOUR = 3_600_000;
const ZONE = 'Europe/Amsterdam';
const ms = (iso: string): number => Date.parse(`${iso}+01:00`);

const hours = (code: (h: number) => number): WeatherHour[] =>
  Array.from({ length: 48 }, (_, h) => ({
    t: ms('2026-12-05T00:00:00') + h * HOUR,
    temp: 5,
    cloud: 60,
    code: code(h),
    rain: 0,
  }));
const WEATHER: WeatherNow = {
  hours: hours(() => 3),
  days: [],
  tomorrowKwh: null,
  ratio: null,
  allMeasured: true,
  planesSet: 1,
  forecastAt: null,
  forecast: null,
};

function setup(iso: string, weather: WeatherNow | null, language?: string) {
  const x = world(language === undefined ? {} : { language });
  x.w.now = ms(iso);
  x.settings.set('notifySettings', {
    kinds: { plan: { timeline: true, flow: false } },
    planHours: [17],
  });
  const plug = (): void => {
    const deps = (x.service as unknown as { deps: object }).deps;
    const night = (s: number): boolean =>
      s >= ms('2026-12-05T16:30:00') / 1000 ||
      s < ms('2026-12-05T08:30:00') / 1000;
    Object.assign(deps, {
      solar: () => ({
        quarters: () => null,
        isDark: night,
        ...(weather === null ? {} : { weatherNow: () => weather }),
      }),
    });
  };
  plug();
  const kind = (k: string): string[] =>
    x.said.filter(([y]) => y === k).map(([, t]) => t);
  return { x, plug, kind };
}

afterEach(() => void setTone('plain'));

describe('the sentence in the plan message', () => {
  const run = async (weather: WeatherNow | null) => {
    const w = setup('2026-12-05T17:05:30', weather);
    w.x.s.writeContext([
      {
        ts: ms('2026-12-05T00:20:00') / 1000,
        source: SHADOW_SOURCE,
        key: 'forecast',
        value: JSON.stringify({
          date: '2026-12-05',
          from: ms('2026-12-05T00:15:00'),
          roof: Array(40).fill(400),
          dc: [],
        }),
      },
    ]);
    await w.x.service.runOnce();
    expect(w.x.service.status().lastError).toBeNull();
    return w.kind('plan')[0]!;
  };

  it('the day looked back on comes instead of the sun of today', async () => {
    const plain = await run(WEATHER);
    expect(plain).toContain(
      'De zon viel vandaag tegen: 0,0 van de verwachte 4,0 kWh (0 %). ☁️ De app rekent mee'
    );
    expect(plain).not.toContain('De zon gaf vandaag');
    setTone('fun');
    // One emoji for the whole message.
    expect((await run(WEATHER)).match(/\p{Extended_Pictographic}/gu)).toEqual([
      '☁',
    ]);
  });

  it('the short tone has the sun in numbers, also when that sentence has it', async () => {
    setTone('short');
    const text = await run({ ...WEATHER, tomorrowKwh: 2.3 });
    expect(text).toContain(' Zon: vandaag 0,0 kWh, morgen 2,3 kWh. ');
    expect(text).not.toContain('viel vandaag tegen');
    expect(text).toContain('(Schaduw)');
  });

  it('without the weather the message is as it was', async () => {
    expect(await run(null)).toContain('De zon gaf vandaag 0,0 kWh: 0 %');
  });

  // Owner, 01-01-2027: who has no panels is told nothing about the sun.
  it('no panels in the app: not a word about the sun, in any tone', async () => {
    const none = async (planesSet: number): Promise<string> => {
      const w = setup('2026-12-05T17:05:30', { ...WEATHER, planesSet });
      const roles = structuredClone(w.x.settings.get('roles')) as {
        current: Record<string, unknown>;
      };
      delete roles.current.pv_ac;
      delete roles.current.pv_dc;
      w.x.settings.set('roles', roles);
      w.x.s.writeContext([
        {
          ts: ms('2026-12-05T00:20:00') / 1000,
          source: SHADOW_SOURCE,
          key: 'forecast',
          value: JSON.stringify({
            date: '2026-12-05',
            from: ms('2026-12-05T00:15:00'),
            roof: Array(40).fill(0),
            dc: Array(40).fill(0),
          }),
        },
      ]);
      await w.x.service.runOnce();
      expect(w.x.service.status().lastError).toBeNull();
      return w.kind('plan')[0]!;
    };
    for (const tone of ['plain', 'fun', 'short']) {
      setTone(tone);
      expect(await none(0)).not.toMatch(/[Zz]on(?:nestroom)?\b/);
    }
    // A roof plane without a meter: the forecast is told.
    setTone('short');
    expect(await none(1)).toContain(' Zon: vandaag 0,0 kWh verwacht. ');
  });
});

describe('a message of its own', () => {
  const storm = { ...WEATHER, hours: hours(h => (h === 16 ? 95 : 3)) };

  it('once a day, also after a restart, in the language of Homey', async () => {
    const { x, plug, kind } = setup('2026-12-05T12:05:30', storm, 'en');
    x.settings.set('planSettings', { reservePct: 20 });
    await x.run();
    expect(kind('weather')).toHaveLength(1);
    expect(kind('weather')[0]).toMatch(
      /^Thunderstorm expected around 16:00\. Your backup reserve is set to 20 % \(\d/
    );
    await x.run();
    x.restart();
    plug();
    await x.run();
    expect(kind('weather')).toHaveLength(1);
    const kept = readWeatherState(x.s.getMeta(WEATHER_META));
    expect(Object.keys(kept.sent)).toEqual(['onweer']);
  });

  it('is kept before it is sent: a stop in between never sends it twice', async () => {
    const { x, kind } = setup('2026-12-05T12:05:30', storm);
    x.settings.set('planSettings', { reservePct: 20 });
    const deps = (x.service as unknown as { deps: Record<string, unknown> })
      .deps;
    let kept: string | null = null;
    deps.message = async () => {
      kept = x.s.getMeta(WEATHER_META);
      throw new Error('Homey is away');
    };
    await x.service.runOnce();
    expect(readWeatherState(kept).sent.onweer).toBe(x.w.now);
    expect(x.service.status().lastError).toBeNull();
    expect(kind('weather')).toHaveLength(0);
  });

  it('the same plan and the same orders with and without the weather', async () => {
    const one = setup('2026-12-05T12:05:30', storm);
    const two = setup('2026-12-05T12:05:30', null);
    for (const { x } of [one, two]) {
      x.settings.set('planSettings', { reservePct: 20 });
      for (let k = 0; k < 4; k++) await x.run();
    }
    expect(one.kind('weather')).toHaveLength(1);
    expect(two.kind('weather')).toHaveLength(0);
    expect(one.x.stored()).toEqual(two.x.stored());
  });
});

it('the charge of the plan of this morning, for now', () => {
  const now = ms('2026-12-05T08:05:00');
  const rows = Array.from({ length: 96 }, (_, k) => ({
    t: ms('2026-12-05T08:00:00') + k * 900_000,
    soc: 40 + (k + 1) * 0.5,
  }));
  const plan = { rows, inp: { soc: 40 } } as unknown as Parameters<
    typeof morningPath
  >[0];
  const m = morningPath(plan, now, ZONE);
  expect(m.soc.slice(7, 11)).toEqual([null, 40, 42, 44]);
  expect(m.soc[24]).toBe(72);
  expect(plannedNow(m, ms('2026-12-05T09:30:00'), ZONE)).toBe(43);
  expect(plannedNow(m, ms('2026-12-05T07:30:00'), ZONE)).toBeNull();
  expect(plannedNow(m, ms('2026-12-06T09:30:00'), ZONE)).toBeNull();
  expect(plannedNow(undefined, now, ZONE)).toBeNull();
});

describe('one day with two plan messages', () => {
  it('a sentence about the weather comes once, also after a restart', () => {
    const { x } = setup('2026-12-05T17:00:30', WEATHER);
    toldNow(x.s, 'morgen_grijs', '2026-12-05');
    toldNow(x.s, 'koude_accu', '2026-12-05');
    const kept = (): unknown =>
      readWeatherState(x.s.getMeta(WEATHER_META)).told;
    expect(kept()).toEqual({
      date: '2026-12-05',
      ids: ['morgen_grijs', 'koude_accu'],
    });
    toldNow(x.s, 'morgen_grijs', '2026-12-06');
    expect(kept()).toEqual({ date: '2026-12-06', ids: ['morgen_grijs'] });
  });
});
