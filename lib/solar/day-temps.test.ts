import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { readTempLog, TEMP_LOG_KEY } from '../ems/profile-temp';
import { GTI, SOLAR_MODELS } from './open-meteo';
import { SOLAR_PLANES_KEY } from './planes';
import { BUSY_HOLD_MS } from './resilience';
import { SolarService, type SolarFetch } from './service';
import { parseWeather, pastTempUrl, weatherUrl } from './weather';

// 0.5.6: the day temperatures for the consumption profile. No network:
// every answer here is made up.

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const MIN = 60_000;
const H = 3_600_000;
const DAY = 24 * H;
// Saturday 19-12-2026 10:00 local.
const START = Date.parse('2026-12-19T09:00:00Z');
const LOC = { lat: 52.123456, lon: 5.187654 };
const midnight = (ms: number): number => ms - (ms % DAY);

/** Three days from midnight GMT, 4 °C. */
function weatherAnswer(now: number): unknown {
  const from = midnight(now) / 1000;
  const time = Array.from({ length: 72 }, (_, i) => from + i * 3600);
  return {
    hourly: {
      time,
      temperature_2m: time.map(() => 4),
      cloud_cover: time.map(() => 90),
      weather_code: time.map(() => 3),
      precipitation: time.map(() => 0),
    },
  };
}

/** 31 days back and today from midnight GMT: day i back is −i/2 °C. */
function pastAnswer(now: number): unknown {
  const to = midnight(now) + DAY;
  const time: number[] = [];
  for (let t = to - 32 * DAY; t < to; t += H) time.push(t / 1000);
  return {
    hourly: {
      time,
      temperature_2m: time.map(
        s => -Math.floor((to - DAY - s * 1000 + DAY - 1) / DAY) / 2
      ),
    },
  };
}

/** Sun around noon on every model, for the dates asked or three days. */
function sunAnswer(url: string, now: number): unknown {
  const q = new URL(url).searchParams;
  const from = q.get('start_date')
    ? Date.parse(`${q.get('start_date')}T00:00:00Z`)
    : midnight(now);
  const to = q.get('end_date')
    ? Date.parse(`${q.get('end_date')}T00:00:00Z`) + DAY
    : from + 3 * DAY;
  const time: number[] = [];
  for (let t = from; t < to; t += H) time.push(t / 1000);
  const v = url.includes('previous-runs') ? `${GTI}_previous_day1` : GTI;
  const hourly: Record<string, unknown> = { time };
  for (const m of SOLAR_MODELS) {
    hourly[`${v}_${m}`] = time.map(x => {
      const h = new Date(x * 1000).getUTCHours();
      return h >= 11 && h <= 15 ? 100 : 0;
    });
  }
  return { hourly };
}

const PLANE = { name: 'Dak', kwp: 2, tilt: 45, compass: 180, kind: 'ac' };

type Mode =
  'ok' | 'past-busy' | 'past-down' | 'weather-down' | 'sun-busy' | 'sun-down';

function rig(
  opts: {
    tempLog?: boolean;
    storage?: SqliteStorage;
    planes?: unknown;
    /** False: nothing has read `dayTemps` yet (no plan run uses it). */
    read?: boolean;
  } = {}
) {
  const storage = opts.storage ?? new SqliteStorage(sqlite, null);
  let clock = START;
  let mode: Mode = 'ok';
  const urls: string[] = [];
  const errors: unknown[][] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const settings = new Map<string, unknown>([
    [SOLAR_PLANES_KEY, opts.planes ?? []],
  ]);
  const fetch: SolarFetch = async url => {
    urls.push(url);
    const past = url.includes('past_days');
    const sun = url.includes(GTI);
    if (sun && mode === 'sun-down') {
      throw Object.assign(new TypeError(`fetch failed ${url}`), {
        cause: { code: 'ECONNRESET' },
      });
    }
    if ((past && mode === 'past-busy') || (sun && mode === 'sun-busy')) {
      return {
        ok: false,
        status: 503,
        json: async () => ({
          error: true,
          reason: 'The service is overloaded',
        }),
      };
    }
    if ((past && mode === 'past-down') || (!past && mode === 'weather-down')) {
      throw Object.assign(new TypeError(`fetch failed ${url}`), {
        cause: { code: 'ECONNRESET' },
      });
    }
    return {
      ok: true,
      status: 200,
      json: async () =>
        sun
          ? sunAnswer(url, clock)
          : past
            ? pastAnswer(clock)
            : weatherAnswer(clock),
    };
  };
  const service = new SolarService({
    settings: () => ({ get: (k: string) => settings.get(k) }),
    storage: () => storage,
    location: () => LOC,
    ...(opts.tempLog === undefined ? {} : { tempLog: () => opts.tempLog! }),
    fetch,
    timeZone: () => AMS,
    now: () => clock,
    setTimeout: (fn, ms) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimeout: h => {
      const i = timers.indexOf(h as (typeof timers)[number]);
      if (i >= 0) timers.splice(i, 1);
    },
    log: () => undefined,
    error: (...a: unknown[]) => errors.push(a),
  });
  // As the plan run does: it reads the day temperatures.
  if (opts.read !== false) service.dayTemps();
  return {
    service,
    storage,
    urls,
    errors,
    timers,
    pastCalls: () => urls.filter(u => u.includes('past_days')).length,
    wait: (ms: number) => (clock += ms),
    setMode: (m: Mode) => (mode = m),
  };
}

describe('pastTempUrl', () => {
  it('asks the temperature only, 31 days back, at the rounded location', () => {
    expect(pastTempUrl(LOC)).toBe(
      'https://api.open-meteo.com/v1/forecast?latitude=52.12&longitude=5.19' +
        '&hourly=temperature_2m&past_days=31&forecast_days=1' +
        '&timezone=GMT&timeformat=unixtime'
    );
    // The same place as the weather request, nothing more precise.
    const place = (u: string) => u.slice(0, u.indexOf('&hourly'));
    expect(place(pastTempUrl(LOC))).toBe(place(weatherUrl(LOC)));
  });

  it('parseWeather reads an answer with the temperature only', () => {
    const hours = parseWeather(pastAnswer(START));
    expect(hours).toHaveLength(32 * 24);
    expect(hours[0]).toEqual({
      t: midnight(START) - 31 * DAY,
      temp: -15.5,
      cloud: null,
      code: null,
      rain: null,
    });
    expect(hours[hours.length - 1]!.temp).toBe(-0);
  });
});

describe('SolarService: day temperatures', () => {
  it('without the option nothing is kept or asked: as 0.5.5', async () => {
    for (const tempLog of [undefined, false]) {
      const r = rig({ tempLog });
      await r.service.runOnce();
      r.wait(30 * MIN);
      await r.service.runOnce();
      expect(r.urls).toEqual([weatherUrl(LOC), weatherUrl(LOC)]);
      expect(r.storage.getMeta(TEMP_LOG_KEY)).toBeNull();
      expect(r.service.dayTemps().size).toBe(0);
      expect(r.errors).toEqual([]);
    }
  });

  it('nothing reads the day temperatures: nothing kept or asked either', async () => {
    // A build without the plan's call (or before the first plan run).
    const r = rig({ tempLog: true, read: false });
    await r.service.runOnce();
    r.wait(30 * MIN);
    await r.service.runOnce();
    expect(r.urls).toEqual([weatherUrl(LOC), weatherUrl(LOC)]);
    expect(r.storage.getMeta(TEMP_LOG_KEY)).toBeNull();
    // From the first read on it is kept and asked.
    expect(r.service.dayTemps().size).toBe(0);
    r.wait(30 * MIN);
    await r.service.runOnce();
    expect(r.pastCalls()).toBe(1);
    expect(r.service.dayTemps().size).toBe(34);
  });

  it('asks the last 31 days once a day and keeps the day means', async () => {
    const r = rig({ tempLog: true });
    await r.service.runOnce();
    expect(r.urls).toEqual([weatherUrl(LOC), pastTempUrl(LOC)]);
    const temps = r.service.dayTemps();
    // 18 Nov has 23 local hours of the answer; today and the days ahead
    // come from the weather forecast and the past answer (today: 0 °C).
    expect(temps.get('2026-11-18')).toBe(-15.5);
    expect(temps.get('2026-12-18')).toBe(-0.5);
    expect(temps.get('2026-12-19')).toBe(0);
    expect(temps.get('2026-12-20')).toBe(4);
    expect(temps.get('2026-12-21')).toBe(4);
    expect(temps.size).toBe(34);
    const kept = readTempLog(r.storage.getMeta(TEMP_LOG_KEY));
    expect(kept.past).toBe('2026-12-19');
    expect(kept.days.size).toBe(34);
    expect(r.storage.getMeta(TEMP_LOG_KEY)!.length).toBeLessThan(1000);

    // The rest of the day: the weather only.
    for (let i = 0; i < 4; i++) {
      r.wait(30 * MIN);
      await r.service.runOnce();
    }
    expect(r.pastCalls()).toBe(1);
    expect(r.urls).toHaveLength(6);

    // After midnight (local): once again.
    r.wait(14 * H);
    await r.service.runOnce();
    r.wait(30 * MIN);
    await r.service.runOnce();
    expect(r.pastCalls()).toBe(2);
    expect(readTempLog(r.storage.getMeta(TEMP_LOG_KEY)).past).toBe(
      '2026-12-20'
    );
    expect(r.service.status().lastError).toBeNull();
    expect(r.errors).toEqual([]);
  });

  it('after a restart the kept days are there without a request', async () => {
    const first = rig({ tempLog: true });
    await first.service.runOnce();
    const again = rig({ tempLog: true, storage: first.storage });
    expect(again.service.dayTemps().size).toBe(34);
    expect(again.urls).toEqual([]);
    again.wait(30 * MIN);
    await again.service.runOnce();
    expect(again.pastCalls()).toBe(0);
  });

  it('Open-Meteo overloaded on the past days: the weather stays good, a hold, 6 hours', async () => {
    const r = rig({ tempLog: true });
    r.setMode('past-busy');
    await r.service.runOnce();
    const st = r.service.status();
    expect(st.lastError).toBeNull();
    expect(st.weather!.days.length).toBeGreaterThan(0);
    expect(st.fetch!.weather.failure).toBeNull();
    expect(st.fetch!.forecast.failure).toBeNull();
    expect(r.errors).toEqual([
      [
        'Past temperatures failed:',
        'Open-Meteo HTTP 503: The service is overloaded',
      ],
    ]);
    // The forecast's own days are kept all the same.
    expect(r.service.dayTemps().get('2026-12-20')).toBe(4);
    expect(readTempLog(r.storage.getMeta(TEMP_LOG_KEY)).past).toBeNull();
    // The hold: a busy answer on this request too keeps every request to
    // Open-Meteo back for 5 minutes. A kick (5 s without a hold) waits the
    // hold out, and the timer run inside the hold asks nothing.
    r.setMode('ok');
    r.wait(MIN);
    r.service.kick();
    expect(r.timers).toHaveLength(1);
    expect(r.timers[0]!.ms).toBe(BUSY_HOLD_MS - MIN);
    r.timers.shift()!.fn();
    for (let i = 0; i < 20; i++) await new Promise(x => setImmediate(x));
    expect(r.urls).toHaveLength(2);
    r.service.stop();
    r.wait(-MIN);
    // Not again within 6 hours, also when Open-Meteo is back.
    for (let i = 0; i < 11; i++) {
      r.wait(30 * MIN);
      await r.service.runOnce();
    }
    expect(r.pastCalls()).toBe(1);
    r.wait(30 * MIN);
    await r.service.runOnce();
    expect(r.pastCalls()).toBe(2);
    expect(r.service.dayTemps().get('2026-11-18')).toBe(-15.5);
    expect(r.errors).toHaveLength(1);
  });

  it('a network error: logged without the location, nothing else fails', async () => {
    const r = rig({ tempLog: true });
    r.setMode('past-down');
    await r.service.runOnce();
    expect(r.service.status().lastError).toBeNull();
    expect(r.errors).toHaveLength(1);
    const text = JSON.stringify(r.errors);
    expect(text).toContain('Past temperatures failed:');
    expect(text).not.toContain('52.12');
    expect(text).not.toContain('5.19');
  });

  it('no weather answer: the past days are not asked either', async () => {
    const r = rig({ tempLog: true });
    r.setMode('weather-down');
    await r.service.runOnce();
    expect(r.pastCalls()).toBe(0);
    expect(r.service.dayTemps().size).toBe(0);
    expect(r.storage.getMeta(TEMP_LOG_KEY)).toBeNull();
  });

  it('inside a hold the past days are not asked, after it they are', async () => {
    // The sun forecast got a busy answer: a hold of 5 minutes.
    const r = rig({ tempLog: true, planes: [PLANE] });
    r.setMode('sun-busy');
    await r.service.runOnce();
    expect(r.service.status().fetch!.forecast.failure).not.toBeNull();
    expect(r.pastCalls()).toBe(0);
    // A run by hand a minute later: weather and sun are good again, the
    // hold still runs, so the extra request waits.
    r.setMode('ok');
    r.wait(MIN);
    await r.service.runOnce();
    const st = r.service.status();
    expect(st.fetch!.weather.failure).toBeNull();
    expect(st.fetch!.forecast.failure).toBeNull();
    expect(r.pastCalls()).toBe(0);
    // The forecast's own days are kept all the same.
    expect(r.service.dayTemps().get('2026-12-20')).toBe(4);
    r.wait(BUSY_HOLD_MS);
    await r.service.runOnce();
    expect(r.pastCalls()).toBe(1);
    expect(r.service.dayTemps().get('2026-11-18')).toBe(-15.5);
  });

  it('the sun forecast fails (no hold): the past days wait for it', async () => {
    const r = rig({ tempLog: true, planes: [PLANE] });
    r.setMode('sun-down');
    await r.service.runOnce();
    const st = r.service.status();
    expect(st.fetch!.weather.failure).toBeNull();
    expect(st.fetch!.forecast.failure).not.toBeNull();
    expect(r.pastCalls()).toBe(0);
    expect(r.service.dayTemps().get('2026-12-20')).toBe(4);
    // No hold here: a kick runs after 5 s.
    r.service.kick();
    expect(r.timers[0]!.ms).toBe(5000);
    r.service.stop();
    r.setMode('ok');
    r.wait(MIN);
    await r.service.runOnce();
    expect(r.service.status().fetch!.forecast.failure).toBeNull();
    expect(r.pastCalls()).toBe(1);
  });
});
