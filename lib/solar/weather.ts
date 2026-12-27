import { localTime } from '../ems/planner';
import { TextError } from '../ems/text-lang';
import { checkAnswer, roundLocation, type Location } from './open-meteo';

/**
 * The weather forecast (0.3.2, wish of the owner, 06-12: tab "Zon/Weer"): outdoor
 * temperature, cloud cover, the kind of weather and rain per hour, from
 * Open-Meteo (the same free source as the sun; `best_match`, in NL KNMI).
 * ✅ 06-12 at a neutral place (De Bilt): `temperature_2m` (°C),
 * `cloud_cover` (%), `weather_code` (WMO code), `precipitation` (mm), also
 * in the previous-runs archive. Homey's own weather is not readable for
 * apps (404).
 *
 * Use now: shown per day and per hour. Later: learning the solar
 * factor per kind of weather, the temperature in the shed for the charge
 * ceiling, consumption by outdoor temperature.
 */

const HOST = 'https://api.open-meteo.com/v1/forecast';
export const WEATHER_VARS = [
  'temperature_2m',
  'cloud_cover',
  'weather_code',
  'precipitation',
] as const;

export function weatherUrl(loc: Location, days = 3): string {
  const r = roundLocation(loc);
  return (
    `${HOST}?latitude=${r.lat.toFixed(2)}&longitude=${r.lon.toFixed(2)}` +
    `&hourly=${WEATHER_VARS.join(',')}` +
    `&forecast_days=${days}&timezone=GMT&timeformat=unixtime`
  );
}

/** 0.5.6: the days back the consumption profile asks (`past_days`). */
export const PAST_TEMP_DAYS = 31;

/**
 * 0.5.6: the outside temperature per hour of the last 31 days and
 * today, once a day, for the link between cold and the house's use
 * (`lib/ems/profile-temp.ts`). The same endpoint and rounded location as the
 * weather, temperature only. ✅ 19-12 in Open-Meteo's docs: `past_days` 0–92
 * on `/v1/forecast`; `parseWeather` reads the answer (the other columns
 * stay null).
 */
export function pastTempUrl(loc: Location, days = PAST_TEMP_DAYS): string {
  const r = roundLocation(loc);
  return (
    `${HOST}?latitude=${r.lat.toFixed(2)}&longitude=${r.lon.toFixed(2)}` +
    `&hourly=temperature_2m&past_days=${days}` +
    `&forecast_days=1&timezone=GMT&timeformat=unixtime`
  );
}

export interface WeatherHour {
  t: number; // ms
  temp: number | null; // °C
  cloud: number | null; // %
  code: number | null; // WMO
  rain: number | null; // mm in the hour before
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;

export function parseWeather(json: unknown): WeatherHour[] {
  checkAnswer(json);
  const h = json.hourly;
  if (!isObj(h) || !Array.isArray(h.time)) {
    throw new TextError(
      'Open-Meteo: geen uurreeks (weer)',
      'Open-Meteo: no hourly series (weather)'
    );
  }
  const col = (k: string): unknown[] => (Array.isArray(h[k]) ? h[k] : []);
  const temp = col('temperature_2m');
  const cloud = col('cloud_cover');
  const code = col('weather_code');
  const rain = col('precipitation');
  return h.time.map((x, i) => ({
    t: Number(x) * 1000,
    temp: num(temp[i]),
    cloud: num(cloud[i]),
    code: num(code[i]),
    rain: num(rain[i]),
  }));
}

export interface WeatherDay {
  date: string;
  tMin: number | null;
  tMax: number | null;
  /** Mean cloud cover 08:00–18:00 local, %. */
  cloud: number | null;
  rain: number | null; // mm, whole day
  /** The kind of weather most hours of the day (08–18) had. */
  code: number | null;
}

const r1 = (x: number): number => Math.round(x * 10) / 10;

/** Per local date: lowest and highest temperature, clouds, rain, weather. */
export function weatherDays(
  hours: readonly WeatherHour[],
  timeZone: string
): WeatherDay[] {
  const byDate = new Map<string, WeatherHour[]>();
  for (const h of hours) {
    const d = localTime(h.t, timeZone).date;
    const list = byDate.get(d) ?? [];
    list.push(h);
    byDate.set(d, list);
  }
  const out: WeatherDay[] = [];
  for (const [date, list] of byDate) {
    if (list.length < 20) continue; // a day cut off at the ends
    const temps = list.map(h => h.temp).filter((x): x is number => x !== null);
    const day = list.filter(h => {
      const hm = localTime(h.t, timeZone).hm;
      return hm >= '08:00' && hm <= '18:00';
    });
    const clouds = day.map(h => h.cloud).filter((x): x is number => x !== null);
    const rains = list.map(h => h.rain).filter((x): x is number => x !== null);
    const count = new Map<number, number>();
    for (const h of day) {
      if (h.code !== null) count.set(h.code, (count.get(h.code) ?? 0) + 1);
    }
    let code: number | null = null;
    for (const [c, n] of count) {
      const best = code === null ? -1 : count.get(code)!;
      if (n > best || (n === best && c > code!)) code = c;
    }
    out.push({
      date,
      tMin: temps.length ? r1(Math.min(...temps)) : null,
      tMax: temps.length ? r1(Math.max(...temps)) : null,
      cloud: clouds.length
        ? Math.round(clouds.reduce((s, x) => s + x, 0) / clouds.length)
        : null,
      rain: rains.length ? r1(rains.reduce((s, x) => s + x, 0)) : null,
      code,
    });
  }
  return out;
}
