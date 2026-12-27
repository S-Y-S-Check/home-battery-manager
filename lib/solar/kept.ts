import { SOLAR_MODELS, type ModelSeries, type SolarModel } from './open-meteo';
import type { WeatherHour } from './weather';

/**
 * 0.5.1: the last good sun forecast and weather,
 * kept in the database's meta table, so a restart, an update or an
 * overloaded Open-Meteo does not wipe the sun from the plan and the page.
 * Loaded at start while younger than 24 hours (the same limit the planner
 * uses for a forecast it could not renew). Small: ± 4 kB per roof plane and
 * ± 5 kB of weather; written only after a good answer (every half hour).
 *
 * The forecast is kept with its key (planes and location, rounded to ± 1
 * km, as the look back in `SOLAR_META_KEY` already does): planes or a
 * place changed since then, and it is not used. Pure: no Homey, no I/O.
 */

export const SOLAR_KEPT_KEY = 'solar_kept';
const KEPT_V = 1;
/** A time this far ahead of the clock is not believed. */
const FUTURE_MS = 5 * 60_000;

export interface KeptForecast {
  at: number;
  /** `<planes>@<lat>,<lon>` as in `service.ts`. */
  key: string;
  series: ModelSeries[];
}

export interface KeptWeather {
  at: number;
  /** The rounded location it is for: `<lat>,<lon>`. */
  loc: string;
  hours: WeatherHour[];
}

export interface Kept {
  forecast: KeptForecast | null;
  weather: KeptWeather | null;
}

export const NOTHING_KEPT: Kept = { forecast: null, weather: null };

export function packKept(k: Kept): string {
  return JSON.stringify({
    v: KEPT_V,
    forecast: k.forecast,
    weather: k.weather,
  });
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const isNum = (x: unknown): x is number =>
  typeof x === 'number' && Number.isFinite(x);
const numOrNull = (x: unknown): number | null => (isNum(x) ? x : null);

function readSeries(x: unknown): ModelSeries | null {
  if (!isObj(x) || !Array.isArray(x.t) || !isObj(x.values)) return null;
  const t = x.t;
  if (t.length === 0 || !t.every(isNum)) return null;
  const values: ModelSeries['values'] = {};
  for (const m of SOLAR_MODELS) {
    const list = x.values[m];
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length !== t.length) return null;
    values[m as SolarModel] = list.map(v => (isNum(v) ? Math.max(0, v) : null));
  }
  return Object.keys(values).length === 0 ? null : { t: [...t], values };
}

function readHours(x: unknown): WeatherHour[] | null {
  if (!Array.isArray(x) || x.length === 0) return null;
  const out: WeatherHour[] = [];
  for (const h of x) {
    if (!isObj(h) || !isNum(h.t)) return null;
    out.push({
      t: h.t,
      temp: numOrNull(h.temp),
      cloud: numOrNull(h.cloud),
      code: numOrNull(h.code),
      rain: numOrNull(h.rain),
    });
  }
  return out;
}

const fresh = (at: unknown, nowMs: number, maxAgeMs: number): at is number =>
  isNum(at) && at <= nowMs + FUTURE_MS && nowMs - at <= maxAgeMs;

/**
 * What was kept and is still young enough; each part on its own: a damaged
 * or old part is left out, never the whole. Never throws.
 */
export function readKept(raw: unknown, nowMs: number, maxAgeMs: number): Kept {
  let x: unknown = raw;
  if (typeof raw === 'string') {
    try {
      x = JSON.parse(raw);
    } catch {
      return NOTHING_KEPT;
    }
  }
  if (!isObj(x) || x.v !== KEPT_V) return NOTHING_KEPT;
  let forecast: KeptForecast | null = null;
  const f = x.forecast;
  if (
    isObj(f) &&
    fresh(f.at, nowMs, maxAgeMs) &&
    typeof f.key === 'string' &&
    Array.isArray(f.series) &&
    f.series.length > 0
  ) {
    const series = f.series.map(readSeries);
    if (series.every((s): s is ModelSeries => s !== null)) {
      forecast = { at: f.at, key: f.key, series };
    }
  }
  let weather: KeptWeather | null = null;
  const w = x.weather;
  if (isObj(w) && fresh(w.at, nowMs, maxAgeMs) && typeof w.loc === 'string') {
    const hours = readHours(w.hours);
    if (hours !== null) weather = { at: w.at, loc: w.loc, hours };
  }
  return { forecast, weather };
}
