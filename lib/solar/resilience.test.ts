import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { NOTHING_KEPT, packKept, readKept, SOLAR_KEPT_KEY } from './kept';
import { GTI, SOLAR_MODELS } from './open-meteo';
import { SOLAR_PLANES_KEY } from './planes';
import {
  BUSY_HOLD_MS,
  dueParts,
  failKindOf,
  failWords,
  holdAfter,
  kickWakeMs,
  newPlan,
  nextWakeMs,
  noSunNote,
  noteText,
  OpenMeteoError,
  parseRetryAfter,
  partFailed,
  partOk,
  partsToRun,
  partView,
  retryDelayMs,
  RUN_EVERY_MS,
  type PartFailure,
} from './resilience';
import {
  SolarService,
  type SolarFetch,
  type SolarFetchResponse,
} from './service';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const MIN = 60_000;
const H = 3_600_000;
// Thursday 17-12-2026 20:35 local (19:35 UTC): the restart of the owner.
const START = Date.parse('2026-12-17T19:35:00Z');
const LOC = { lat: 52.123456, lon: 5.187654 };
const PLANE = { name: 'Dak', kwp: 2, tilt: 45, compass: 180, kind: 'ac' };

const busy = (at: number): PartFailure => ({
  kind: 'busy',
  status: 503,
  at,
  text: 'Open-Meteo HTTP 503: The service is overloaded',
});

describe('resilience: when to ask Open-Meteo again (0.5.1)', () => {
  it('retries after 5, 10 and 15 minutes, then every half hour', () => {
    expect([1, 2, 3, 4, 9].map(n => retryDelayMs(n, 'network') / MIN)).toEqual([
      5, 10, 15, 30, 30,
    ]);
    // A busy answer never sooner than 5 minutes; Retry-After counts, up to
    // an hour.
    expect(retryDelayMs(1, 'busy')).toBe(BUSY_HOLD_MS);
    expect(retryDelayMs(1, 'limit', 12 * MIN)).toBe(12 * MIN);
    expect(retryDelayMs(1, 'limit', 10 * H)).toBe(60 * MIN);
    expect(retryDelayMs(3, 'busy', 1000)).toBe(15 * MIN);
  });

  it('names the kind of a failed request', () => {
    expect(failKindOf(503, false, null)).toBe('busy');
    expect(failKindOf(502, false, null)).toBe('busy');
    expect(failKindOf(504, false, null)).toBe('busy');
    expect(failKindOf(429, false, null)).toBe('limit');
    expect(failKindOf(400, false, null)).toBe('http');
    expect(failKindOf(null, true, null)).toBe('timeout');
    expect(failKindOf(null, false, 'ENOTFOUND')).toBe('network');
    expect(failKindOf(null, false, null)).toBe('answer');
  });

  it('reads Retry-After as seconds or as a date, and ignores garbage', () => {
    const now = Date.parse('2026-12-17T19:37:00Z');
    expect(parseRetryAfter('120', now)).toBe(120_000);
    expect(parseRetryAfter('Thu, 17 Dec 2026 19:47:00 GMT', now)).toBe(
      10 * MIN
    );
    expect(parseRetryAfter('Thu, 17 Dec 2026 19:00:00 GMT', now)).toBeNull();
    for (const x of [null, undefined, '', 'soon', '0', '-5']) {
      expect(parseRetryAfter(x, now)).toBeNull();
    }
  });

  it('keeps weather and forecast apart, and holds both after a busy answer', () => {
    let plan = newPlan(START, 2 * MIN);
    expect(dueParts(plan, START)).toEqual([]);
    expect(dueParts(plan, START + 2 * MIN)).toEqual(['weather', 'forecast']);
    const t = START + 2 * MIN;
    // The weather answers, the sun does not (a network error).
    plan = { ...plan, weather: partOk(t) };
    plan = {
      ...plan,
      forecast: partFailed(plan.forecast, { ...busy(t), kind: 'network' }, t),
    };
    expect(nextWakeMs(plan, t)).toBe(5 * MIN);
    expect(dueParts(plan, t + 5 * MIN)).toEqual(['forecast']);
    expect(partView(plan, 'weather')).toEqual({
      okAt: t,
      failure: null,
      retryAt: null,
    });
    expect(partView(plan, 'forecast').retryAt).toBe(t + 5 * MIN);
    // A 503: nothing to Open-Meteo for 5 minutes, also not after a kick.
    plan = holdAfter(plan, busy(t), t);
    expect(plan.holdUntil).toBe(t + BUSY_HOLD_MS);
    expect(partsToRun(plan, t + MIN, true)).toEqual([]);
    expect(kickWakeMs(plan, t + MIN, 5000)).toBe(4 * MIN);
    expect(partsToRun(plan, t + 5 * MIN, true)).toEqual([
      'weather',
      'forecast',
    ]);
    expect(kickWakeMs(newPlan(t, 0), t, 5000)).toBe(5000);
    // A failure that is not busy holds nothing.
    expect(holdAfter(plan, { ...busy(t), kind: 'timeout' }, t + H)).toBe(plan);
    // Back to normal after a good answer.
    expect(partOk(t).dueAt).toBe(t + RUN_EVERY_MS);
  });

  it('gives the plan the real cause instead of "dakvlakken bij Instellen, Meters en zon?"', () => {
    const retryAt = Date.parse('2026-12-17T19:42:00Z');
    const fail = (kind: PartFailure['kind'], status: number | null) => ({
      planesSet: 1,
      lastRunAt: START,
      forecastAt: null,
      fetch: {
        forecast: {
          okAt: null,
          failure: { ...busy(START), kind, status },
          retryAt,
        },
      },
    });
    expect(noSunNote(fail('busy', 503), START, AMS)).toBe(
      'geen eigen zonverwachting: Open-Meteo gaf geen antwoord (overbelast); de app probeert het om 20:42 opnieuw: plan zonder zon'
    );
    expect(noSunNote(fail('limit', 429), START, AMS)).toContain(
      'te veel vragen'
    );
    expect(noSunNote(fail('http', 400), START, AMS)).toContain('HTTP 400');
    expect(noSunNote(fail('location', null), START, AMS)).toContain(
      'Homey geeft geen locatie'
    );
    expect(
      noSunNote(
        { planesSet: 0, lastRunAt: START, forecastAt: null },
        START,
        AMS
      )
    ).toBe(
      'geen eigen zonverwachting: geen dakvlakken ingevuld (Instellen, Meters en zon): plan zonder zon'
    );
    expect(
      noSunNote({ planesSet: 1, lastRunAt: null, forecastAt: null }, START, AMS)
    ).toContain('2 minuten na het starten');
    expect(
      noSunNote(
        { planesSet: 1, lastRunAt: START, forecastAt: START - 25 * H },
        START,
        AMS
      )
    ).toContain('ouder dan 24 uur');
    // Without a solar service: the old text.
    expect(noSunNote(null, START, AMS)).toBe(
      'geen eigen zonverwachting (dakvlakken bij Instellen, Meters en zon?): plan zonder zon'
    );
    expect(failWords({ kind: 'timeout', status: null })).toBe(
      'Open-Meteo gaf geen antwoord binnen 20 s'
    );
  });
});

// --- what is kept for a restart ----------------------------------------------

function series(startMs: number, hours: number) {
  const t = Array.from({ length: hours }, (_, i) => startMs + (i + 1) * H);
  const values = Object.fromEntries(
    SOLAR_MODELS.map(m => [
      m,
      t.map(x => {
        const h = new Date(x).getUTCHours();
        return h >= 10 && h <= 14 ? 123.4 : 0;
      }),
    ])
  );
  return { t, values };
}

function hours(startMs: number, n: number) {
  return Array.from({ length: n }, (_, i) => ({
    t: startMs + i * H,
    temp: 4.2,
    cloud: 88,
    code: 3,
    rain: 0.1,
  }));
}

describe('kept forecast and weather (0.5.1)', () => {
  const at = START - 2 * H;
  const kept = {
    forecast: { at, key: 'k@52.12,5.19', series: [series(at, 72)] },
    weather: { at, loc: '52.12,5.19', hours: hours(at, 72) },
  };

  it('reads back what it wrote, each part while younger than 24 hours', () => {
    const raw = packKept(kept);
    expect(readKept(raw, START, 24 * H)).toEqual(kept);
    expect(readKept(raw, at + 25 * H, 24 * H)).toEqual(NOTHING_KEPT);
    // Small: one plane of three days and the weather, well under 20 kB.
    expect(raw.length).toBeLessThan(20_000);
  });

  it('leaves out a damaged or strange part, never all, and never throws', () => {
    const bad = JSON.parse(packKept(kept)) as {
      forecast: { series: Array<{ values: Record<string, unknown[]> }> };
    };
    bad.forecast.series[0]!.values.best_match = [1, 2];
    const r = readKept(JSON.stringify(bad), START, 24 * H);
    expect(r.forecast).toBeNull();
    expect(r.weather).toEqual(kept.weather);
    const odd = JSON.parse(packKept(kept)) as {
      forecast: { series: Array<{ values: Record<string, unknown[]> }> };
      weather: { at: number };
    };
    odd.forecast.series[0]!.values.best_match![11] = 'x';
    odd.forecast.series[0]!.values.best_match![12] = -5;
    odd.weather.at = START + H; // from the future
    const o = readKept(JSON.stringify(odd), START, 24 * H);
    expect(o.forecast!.series[0]!.values.best_match![11]).toBeNull();
    expect(o.forecast!.series[0]!.values.best_match![12]).toBe(0);
    expect(o.weather).toBeNull();
    for (const x of [
      null,
      undefined,
      '',
      '{',
      '[]',
      '{"v":2}',
      { v: 1, forecast: { at, key: 3, series: [] }, weather: 'x' },
      { v: 1, forecast: { at, key: 'k', series: [] }, weather: null },
      { v: 1, forecast: null, weather: { at, loc: 'x', hours: [{ t: 'a' }] } },
    ]) {
      expect(readKept(x, START, 24 * H)).toEqual(NOTHING_KEPT);
    }
  });
});

// --- the service: 503 after a restart, then recovery ---------------------------

const json = (status: number, body: unknown): SolarFetchResponse => ({
  ok: status === 200,
  status,
  json: async () => body,
});

/** Sun 10:00–15:00 UTC on every model; three days from midnight UTC. */
function sunAnswer(url: string): unknown {
  const q = new URL(url).searchParams;
  const from = q.get('start_date')
    ? Date.parse(`${q.get('start_date')}T00:00:00Z`)
    : Date.parse('2026-12-17T00:00:00Z');
  const to = q.get('end_date')
    ? Date.parse(`${q.get('end_date')}T00:00:00Z`) + 24 * H
    : from + 72 * H;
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

function weatherAnswer(): unknown {
  const from = Date.parse('2026-12-17T00:00:00Z') / 1000;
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

type Mode =
  'ok' | 'busy' | 'weather-busy' | 'sun-down' | 'weather-down' | 'archive-busy';

function rig(opts: {
  now: number;
  storage?: SqliteStorage;
  mode?: Mode;
  planes?: unknown;
  retryAfter?: string;
  /** 0.6.7: Homey's language; none = Dutch, as before. */
  language?: string;
}) {
  const storage = opts.storage ?? new SqliteStorage(sqlite, null);
  let clock = opts.now;
  let mode: Mode = opts.mode ?? 'ok';
  let noPlace = false;
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const urls: string[] = [];
  const errors: unknown[][] = [];
  const settings = new Map<string, unknown>([
    [SOLAR_PLANES_KEY, opts.planes ?? [PLANE]],
  ]);
  const overloaded = (): SolarFetchResponse => ({
    ...json(503, { error: true, reason: 'The service is overloaded' }),
    headers: {
      get: (n: string) =>
        n === 'retry-after' ? (opts.retryAfter ?? null) : null,
    },
  });
  const fetch: SolarFetch = async url => {
    urls.push(url);
    const isWeather = url.includes('temperature_2m');
    if (mode === 'busy') return overloaded();
    if (mode === 'weather-busy' && isWeather) return overloaded();
    if (mode === 'archive-busy' && url.includes('previous-runs')) {
      return overloaded();
    }
    if (mode === 'weather-down' && isWeather) {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNRESET' },
      });
    }
    if (mode === 'sun-down' && !isWeather) {
      throw Object.assign(new TypeError('fetch failed'), {
        cause: { code: 'ECONNRESET' },
      });
    }
    return json(200, isWeather ? weatherAnswer() : sunAnswer(url));
  };
  const { language } = opts;
  const service = new SolarService({
    ...(language === undefined ? {} : { language: () => language }),
    settings: () => ({ get: (k: string) => settings.get(k) }),
    storage: () => storage,
    location: () => {
      if (noPlace) throw new Error('geolocation not ready');
      return LOC;
    },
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
  /** Waits the pending timer out, runs it, and waits for the next one. */
  const fire = async (): Promise<number> => {
    const t = timers.shift();
    if (!t) throw new Error('no timer');
    clock += t.ms;
    t.fn();
    for (let i = 0; i < 200 && timers.length === 0; i++) {
      await new Promise(r => setImmediate(r));
    }
    return t.ms;
  };
  return {
    service,
    storage,
    urls,
    errors,
    timers,
    settings,
    fire,
    clock: () => clock,
    setMode: (m: Mode) => (mode = m),
    /** The location dep throws (an error outside the requests). */
    setNoPlace: (x: boolean) => (noPlace = x),
  };
}

const hm = (ms: number) =>
  new Date(ms).toLocaleTimeString('nl-NL', {
    timeZone: AMS,
    hour: '2-digit',
    minute: '2-digit',
  });

describe('SolarService after a restart with Open-Meteo overloaded (17-12)', () => {
  it('tries again after 5 and 10 minutes, and has the sun at 20:52 instead of 21:07', async () => {
    const r = rig({ now: START, mode: 'busy' });
    r.service.start();
    expect(r.timers[0]!.ms).toBe(2 * MIN);
    await r.fire(); // 20:37
    expect(hm(r.clock())).toBe('20:37');
    let st = r.service.status();
    expect(st.lastError).toBe('Open-Meteo HTTP 503: The service is overloaded');
    // One request: the 503 of the weather holds the sun (no hammering).
    expect(r.urls).toHaveLength(1);
    expect(st.notes).toEqual([]);
    expect(st.planesSet).toBe(1);
    expect(st.fetch!.forecast.failure!.kind).toBe('busy');
    expect(hm(st.fetch!.forecast.retryAt!)).toBe('20:42');
    expect(r.service.noSunNote(r.clock())).toBe(
      'geen eigen zonverwachting: Open-Meteo gaf geen antwoord (overbelast); de app probeert het om 20:42 opnieuw: plan zonder zon'
    );
    expect(r.timers[0]!.ms).toBe(5 * MIN);
    await r.fire(); // 20:42: still busy
    expect(r.urls).toHaveLength(2);
    expect(r.timers[0]!.ms).toBe(10 * MIN);
    r.setMode('ok');
    await r.fire(); // 20:52: back
    expect(hm(r.clock())).toBe('20:52');
    st = r.service.status();
    expect(st.lastError).toBeNull();
    expect(st.fetch!.forecast).toEqual({
      okAt: r.clock(),
      failure: null,
      retryAt: null,
    });
    expect(st.planes).toHaveLength(1);
    expect(st.weather!.days.length).toBeGreaterThan(0);
    expect(r.service.quarters(r.clock(), 4)).not.toBeNull();
    // Then the normal half hour.
    expect(r.timers[0]!.ms).toBe(30 * MIN);
    // The log names the failure once, not every retry.
    expect(
      r.errors.filter(e => e[0] === 'Solar forecast failed:')
    ).toHaveLength(1);
    expect(
      r.errors.filter(e => e[0] === 'Weather forecast failed:')
    ).toHaveLength(1);
  });

  it('honours Retry-After, also for a kick from Instellen, Meters en zon', async () => {
    const r = rig({ now: START, mode: 'busy', retryAfter: '900' });
    r.service.start();
    await r.fire();
    expect(r.timers[0]!.ms).toBe(15 * MIN);
    // Planes changed one minute later: still no request before 20:52.
    r.service.kick();
    expect(r.timers).toHaveLength(1);
    expect(r.timers[0]!.ms).toBe(15 * MIN);
  });

  it('a kick during a run is not lost', async () => {
    const r = rig({ now: START });
    const run = r.service.runOnce();
    r.service.kick();
    expect(r.timers[0]!.ms).toBe(5000);
    // The kick's timer while the run is still busy: it looks again.
    r.timers.shift()!.fn();
    expect(r.timers[0]!.ms).toBe(5000);
    await run;
    const before = r.urls.length;
    await r.fire();
    // Both parts again (planes or place changed), not only what is due.
    expect(r.urls.slice(before).some(u => u.includes('temperature_2m'))).toBe(
      true
    );
    expect(r.urls.slice(before).some(u => u.includes('tilt='))).toBe(true);
  });

  it('retries only the part that failed', async () => {
    const r = rig({ now: START, mode: 'sun-down' });
    r.service.start();
    await r.fire(); // weather fine, the sun not reachable
    let st = r.service.status();
    expect(st.fetch!.weather.failure).toBeNull();
    expect(st.fetch!.forecast.failure!.kind).toBe('network');
    expect(st.weather).not.toBeNull();
    const before = r.urls.length;
    r.setMode('ok');
    expect(r.timers[0]!.ms).toBe(5 * MIN);
    await r.fire();
    // No weather request: it is not due for 25 more minutes.
    expect(r.urls.slice(before).some(u => u.includes('temperature_2m'))).toBe(
      false
    );
    st = r.service.status();
    expect(st.fetch!.forecast.failure).toBeNull();
    expect(st.planes).toHaveLength(1);
    // The weather is due at 21:07, the sun at 21:12: the earlier one first.
    expect(r.timers[0]!.ms).toBe(25 * MIN);
    await r.fire();
    expect(r.urls[r.urls.length - 1]).toContain('temperature_2m');
  });

  it('a busy weather holds the sun too, the archive does not', async () => {
    const r = rig({ now: START, mode: 'weather-busy' });
    await r.service.runOnce();
    expect(r.urls).toHaveLength(1);
    expect(r.service.status().fetch!.forecast.failure!.kind).toBe('busy');
  });

  it('keeps the sun and the weather over a restart, for 24 hours', async () => {
    const a = rig({ now: START - 3 * H });
    await a.service.runOnce();
    expect(a.storage.getMeta(SOLAR_KEPT_KEY)).toContain('"forecast"');
    const was = a.service.status();
    // The app restarts; Open-Meteo is overloaded.
    const b = rig({ now: START, storage: a.storage, mode: 'busy' });
    const st = b.service.status();
    expect(st.forecastAt).toBe(START - 3 * H);
    expect(st.planes).toEqual(was.planes);
    expect(st.weather!.at).toBe(START - 3 * H);
    expect(st.weather!.days).toEqual(was.weather!.days);
    expect(b.service.outdoor(START, 4)).not.toBeNull();
    const q = b.service.quarters(START, 8)!;
    expect(q.route).toContain('verwachting van 17:35');
    b.service.start();
    await b.fire();
    const after = b.service.status();
    // The failure is named; what was kept stays.
    expect(after.lastError).toContain('503');
    expect(after.planes).toEqual(was.planes);
    expect(after.weather!.at).toBe(START - 3 * H);
    // Older than 24 hours: not used.
    const c = rig({ now: START + 22 * H, storage: a.storage, mode: 'busy' });
    expect(c.service.status().planes).toEqual([]);
    expect(c.service.status().weather).toBeNull();
    expect(c.service.quarters(START + 22 * H, 4)).toBeNull();
  });

  it('review 0.5.1: a forecast in memory older than 24 h is not shown as today', async () => {
    const r = rig({ now: START });
    await r.service.runOnce();
    expect(r.service.status().planes.length).toBeGreaterThan(0);
    // Open-Meteo stays busy; the app keeps running and only retries.
    r.setMode('busy');
    r.service.start();
    while (r.clock() - START <= 24 * H) await r.fire();
    const st = r.service.status();
    expect(st.forecastAt).toBe(START);
    expect(st.planes).toEqual([]);
  });

  it('does not use a kept forecast for other planes, but keeps the weather', async () => {
    const a = rig({ now: START });
    await a.service.runOnce();
    const b = rig({
      now: START + H,
      storage: a.storage,
      mode: 'busy',
      planes: [{ ...PLANE, kwp: 3 }],
    });
    expect(b.service.status().planes).toEqual([]);
    expect(b.service.status().weather).not.toBeNull();
    expect(b.service.quarters(START + H, 4)).toBeNull();
  });

  // --- review (0.5.1) ---------------------------------------------------------

  it('the first plan after a restart has the kept sun (quarters first)', async () => {
    const a = rig({ now: START - 3 * H });
    await a.service.runOnce();
    // The plan run asks quarters() before anything else asks the status.
    const b = rig({ now: START, storage: a.storage, mode: 'busy' });
    const q = b.service.quarters(START, 8);
    expect(q).not.toBeNull();
    expect(q!.ac.some(w => w > 0) || q!.route.includes('17:35')).toBe(true);
    expect(b.urls).toHaveLength(0);
  });

  it('an error outside the requests never makes the timer spin', async () => {
    const r = rig({ now: START, mode: 'weather-down' });
    r.service.start();
    await r.fire(); // the weather not reachable, the sun fine
    expect(r.timers[0]!.ms).toBe(5 * MIN);
    r.setNoPlace(true);
    const before = r.urls.length;
    await r.fire(); // only the weather is due; the location dep throws
    expect(r.urls.length).toBe(before);
    const st = r.service.status();
    expect(st.fetch!.weather.failure!.kind).toBe('answer');
    // The weather waits its next step (10 min), not 5 s again and again.
    expect(r.timers[0]!.ms).toBe(10 * MIN);
  });

  it('a busy archive (other host) neither blocks the sun nor holds Open-Meteo', async () => {
    const r = rig({ now: START, mode: 'archive-busy' });
    r.service.start();
    await r.fire();
    const st = r.service.status();
    expect(r.urls.some(u => u.includes('previous-runs'))).toBe(true);
    expect(r.urls[r.urls.length - 1]).toContain('tilt=');
    expect(st.planes).toHaveLength(1);
    expect(st.lastError).toBeNull();
    expect(st.fetch!.forecast).toEqual({
      okAt: r.clock(),
      failure: null,
      retryAt: null,
    });
    // In words, as the error would be; not Open-Meteo's own English.
    expect(st.notes).toEqual([
      'terugrekenen: Open-Meteo gaf geen antwoord (overbelast)',
    ]);
    // 0.6.7: with Homey in English.
    const en = rig({ now: START, mode: 'archive-busy', language: 'en' });
    await en.service.runOnce();
    expect(en.service.status().notes).toEqual([
      'looking back: Open-Meteo gave no answer (overloaded)',
    ]);
    // No hold: the normal half hour.
    expect(r.timers[0]!.ms).toBe(30 * MIN);
  });

  it('a weather kept from yesterday starts at today', async () => {
    const a = rig({ now: START });
    await a.service.runOnce();
    expect(a.service.status().weather!.days[0]!.date).toBe('2026-12-17');
    const b = rig({ now: START + 20 * H, storage: a.storage, mode: 'busy' });
    const days = b.service.status().weather!.days;
    expect(days[0]!.date).toBe('2026-12-18');
    expect(days.map(d => d.date)).not.toContain('2026-12-17');
  });

  it('review: a note in words for a busy, slow or unreachable host only', () => {
    const e = (kind: 'busy' | 'limit' | 'timeout' | 'network' | 'http') =>
      new OpenMeteoError('Open-Meteo HTTP 400: bad', kind, 400);
    expect(noteText(e('busy'), 'x')).toBe(
      'Open-Meteo gaf geen antwoord (overbelast)'
    );
    expect(noteText(e('limit'), 'x')).toBe(
      'Open-Meteo weigerde even: te veel vragen'
    );
    expect(noteText(e('timeout'), 'x')).toContain('binnen 20 s');
    expect(noteText(e('network'), 'x')).toBe('Open-Meteo was niet bereikbaar');
    // Another error names what went wrong: as it is.
    expect(noteText(e('http'), 'Open-Meteo HTTP 400: bad')).toBe(
      'Open-Meteo HTTP 400: bad'
    );
    expect(noteText(new Error('database'), 'database')).toBe('database');
  });

  it('never puts the location in what it shows', async () => {
    const r = rig({ now: START, mode: 'sun-down' });
    await r.service.runOnce();
    const shown = JSON.stringify(r.service.status().fetch);
    expect(shown).not.toMatch(/52\.12|5\.19/);
  });
});
