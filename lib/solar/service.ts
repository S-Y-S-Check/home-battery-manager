import { localDate, localDayStart, nextLocalDayStart } from '../db/time';
import type { Storage } from '../db/types';
import { memProbe } from '../diag/mem-probe';
import { outdoorQuarters } from '../ems/cold';
import { localTime } from '../ems/planner';
import {
  dayMeanTemps,
  mergeTempLog,
  pastTempsDue,
  readTempLog,
  TEMP_LOG_KEY,
  type TempLog,
} from '../ems/profile-temp';
import { meterKeyOf } from '../ems/pv-guard';
import { errorIn, messageLang, pick, type TextLang } from '../ems/text-lang';
import { describeError } from '../logger';
import { solarShare, type SolarShare } from './advice';
import { curtailedQuarters, hoursOf, type SolarBattery } from './curtailed';
import {
  backtest,
  dailyRaw,
  planeMix,
  type BacktestDay,
  type BacktestSummary,
  type ModelNumbers,
  type ModelValues,
  type PlaneDay,
  type Trained,
} from './learn';
import {
  NOTHING_KEPT,
  packKept,
  readKept,
  SOLAR_KEPT_KEY,
  type KeptWeather,
} from './kept';
import { readOwnLocation, SOLAR_LOCATION_KEY } from './location';
import {
  measuredDays,
  measuredQuartersW,
  type QuarterSource,
} from './measured';
import {
  LIVE_KEY,
  NOW_LAST_Q,
  NOW_MIN_WH_PER_KWP,
  NOW_WINDOW_Q,
  nowcastDay,
  nowcastVerdict,
  nowFactor,
  nowRatio,
  parseLiveRow,
  SOLAR_SOURCE,
  type LiveRow,
} from './nowcast';
import {
  forecastUrl,
  GTI,
  GTI_DAY1,
  parseSeries,
  previousRunsUrl,
  roundLocation,
  SOLAR_MODELS,
  type Location,
  type ModelSeries,
  type SolarModel,
} from './open-meteo';
import {
  parsePlanes,
  planesKey,
  SOLAR_PLANES_KEY,
  type SolarPlane,
} from './planes';
import {
  positionBacktest,
  positionFactor,
  type HourCell,
  type PositionDay,
  type PositionModel,
} from './position';
import {
  energyKwh,
  hourlyToQuarters,
  mixedHourlyW,
  mixedHourW,
} from './quarters';
import {
  failKindOf,
  failureOf,
  FORECAST_MAX_AGE_MS,
  holdAfter,
  isBusy,
  kickWakeMs,
  newPlan,
  nextWakeMs,
  NO_PLANES_NOTE,
  noSunNote,
  noteText,
  OpenMeteoError,
  parseRetryAfter,
  partFailed,
  partOk,
  partsToRun,
  partView,
  runErrorText,
  SOLAR_PARTS,
  solarRoute,
  type FetchPartView,
  type FetchPlan,
  type PartFailure,
  type SolarPart,
} from './resilience';
import { darkBetween, sunPosition } from './sun';
import type { Verdict } from './verdict';
import {
  parseWeather,
  pastTempUrl,
  weatherDays,
  weatherUrl,
  type WeatherDay,
  type WeatherHour,
} from './weather';

/**
 * The app's own solar forecast (0.3.1): no other app, no
 * flow. Every 30 minutes one request per roof plane to Open-Meteo;
 * once a day a look back over the last 5 weeks with what the models said a
 * day ahead, against the app's own meter. From that look back the factors
 * and weights for the live forecast (`learn.ts`). Reads only; sends nothing
 * but the rounded location and the plane's tilt and direction.
 *
 * 0.3.2: the location is Homey's or the user's own (tab Bronnen), shown
 * there rounded to ± 1 km; with it, the weather forecast (`weather.ts`).
 * A forecast stays usable for 24 hours when Open-Meteo cannot be reached.
 *
 * 0.4.27: the look back also judges two corrections on top of the day
 * factor, each used only when it was better (`verdict.ts`): per position of
 * the sun (`position.ts`) and with the last hour (`nowcast.ts`, for which
 * the app now keeps its own forecast once an hour).
 */

export interface SolarFetchResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  /** 0.5.1: for Retry-After on 429/503. */
  headers?: { get(name: string): string | null };
}
export type SolarFetch = (
  url: string,
  init: { signal: AbortSignal }
) => Promise<SolarFetchResponse>;

export interface SolarDeps {
  settings: () => { get(key: string): unknown };
  storage: () => Storage | null;
  /** Homey's location, or null when unknown. */
  location: () => Location | null;
  /** 0.6.7: Homey's language, for the notes; without it Dutch. */
  language?: () => string;
  /** 0.4.27: the battery's charge, or null while not known. */
  battery?: () => SolarBattery | null;
  /**
   * 0.5.6: true while the consumption profile may look at the outside
   * temperature: the day means are kept (`dayTemps`) and once a day the
   * last 31 days are asked. Without it nothing is kept or asked.
   */
  tempLog?: () => boolean;
  fetch: SolarFetch;
  timeZone: () => string;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  log: (...args: unknown[]) => void;
  error: (...args: unknown[]) => void;
}

export interface SolarPlaneStatus {
  name: string;
  kwp: number;
  tilt: number;
  compass: number;
  kind: 'ac' | 'dc';
  measured: boolean;
  factors: ModelNumbers | null;
  todayKwh: number | null;
  tomorrowKwh: number | null;
}

/** 0.4.27: the corrections on top of the day factor. */
export interface SolarCorrection {
  /** Per position of the sun: judged, and the table per plane. */
  position: Verdict | null;
  tables: Array<PositionModel | null>;
  /** With the last hour. */
  now: Verdict | null;
  /** Sunny hours left out: the battery full, or a price of zero or lower. */
  maskedHours: number;
  /** False: worked out before the battery was known (done again). */
  battery: boolean;
}

export interface StoredBacktest {
  /** 0.4.27: how it was worked out; another version looks back again. */
  v?: number;
  correction?: SolarCorrection;
  at: number;
  key: string;
  from: string;
  to: string;
  planeNames: string[];
  list: BacktestDay[];
  summary: BacktestSummary | null;
  trained: Trained | null;
  /** Dates without a full measurement of every measured plane. */
  unmeasured: number;
  faulty: string[];
}

export interface SolarLocationStatus {
  source: 'homey' | 'own';
  /** Rounded to 2 decimals, as it goes to Open-Meteo. */
  lat: number;
  lon: number;
}

export interface SolarWeatherStatus {
  at: number;
  days: WeatherDay[];
  /** From the current hour, at most 48. */
  hours: WeatherHour[];
}

export interface SolarStatus {
  location: SolarLocationStatus | null;
  weather: SolarWeatherStatus | null;
  planes: SolarPlaneStatus[];
  notes: string[];
  lastRunAt: number | null;
  lastError: string | null;
  forecastAt: number | null;
  models: SolarModel[];
  weights: ModelNumbers | null;
  backtest: StoredBacktest | null;
  /**
   * 0.4.27: what corrects the forecast (the tables are in
   * `backtest.correction`), with the ratio of the last hour while it
   * steers, and how much of the expected sun came.
   */
  correction?:
    (Omit<SolarCorrection, 'tables'> & { ratio: number | null }) | null;
  share?: SolarShare | null;
  /**
   * 0.5.1: roof planes filled in on tab Bronnen (also while there
   * is no forecast), and per part what went wrong and when the app asks
   * Open-Meteo again (`resilience.ts`).
   */
  planesSet?: number;
  fetch?: { weather: FetchPartView; forecast: FetchPartView } | null;
}

/** 0.6.10: for the messages about the weather (`weatherNow`). */
export interface WeatherNow {
  /** From midnight (GMT) of the day it was fetched. */
  hours: readonly WeatherHour[];
  days: readonly WeatherDay[];
  /** Expected tomorrow, all roof planes together; null = not known. */
  tomorrowKwh: number | null;
  /** Measured ÷ expected of the last hour, while the plan counts with it. */
  ratio: number | null;
  /** Every roof plane has a meter. */
  allMeasured: boolean;
  planesSet: number | null;
  forecastAt: number | null;
  /** How the last requests for the sun went. */
  forecast: FetchPartView | null;
}

export interface SolarQuarters {
  ac: number[];
  dc: number[];
  route: string;
}

export const SOLAR_META_KEY = 'solar_backtest';
/** 2 (0.4.27): with the corrections. */
export const BACKTEST_VERSION = 2;
/** Least share of a day's expected sun that must count. */
const MIN_DAY_LEFT = 0.4;
const FIRST_RUN_MS = 2 * 60 * 1000;
const KICK_MS = 5 * 1000;
const BACKTEST_MAX_AGE_MS = 20 * 60 * 60 * 1000;
const FORECAST_FRESH_MS = 45 * 60 * 1000;
export const LOOKBACK_DAYS = 35;
const TIMEOUT_MS = 20 * 1000;

const meterOf = (p: SolarPlane): string | null =>
  p.measured === null
    ? null
    : `${p.measured.deviceId}/${p.measured.capability}`;
/** Above this (W) a plane's reading is faulty. */
const maxWOf = (p: SolarPlane): number => p.kwp * 1000 * 1.3;
const r2 = (x: number | null): number | null =>
  x === null ? null : Math.round(x * 100) / 100;
const utcDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** A fetch failure in words, with the network code when there is one. */
export function fetchErrorText(error: unknown, timedOut: boolean): string {
  if (timedOut)
    return `Open-Meteo: geen antwoord binnen ${TIMEOUT_MS / 1000} s`;
  const message = error instanceof Error ? error.message : String(error);
  const cause = (error as { cause?: { code?: unknown } } | null)?.cause;
  const code = typeof cause?.code === 'string' ? ` (${cause.code})` : '';
  return `${message}${code}`;
}

/** True when no model saw sun in [startS, endS) (night, for the meter). */
export function darkFrom(
  series: ModelSeries
): (a: number, b: number) => boolean {
  return (startS: number, endS: number): boolean => {
    let seen = false;
    for (let i = 0; i < series.t.length; i++) {
      const end = series.t[i]!;
      if (end - 3_600_000 >= endS * 1000 || end <= startS * 1000) continue;
      seen = true;
      for (const list of Object.values(series.values)) {
        const v = list?.[i];
        if (v !== null && v !== undefined && v > 1) return false;
      }
    }
    return seen;
  };
}

export class SolarService {
  private timer: unknown = null;
  private stopped = false;
  private running = false;
  private forecast: {
    at: number;
    key: string;
    planes: SolarPlane[];
    series: ModelSeries[];
    /** 0.4.27: per plane the factor per hour for the sun's position. */
    position: Array<number[] | null>;
  } | null = null;
  /** 0.4.27: the last hour's ratio, worked out once per quarter. */
  private ratio: { quarterMs: number; value: number | null } | null = null;
  /** 0.4.27: the hour (since 1970) whose forecast was kept last. */
  private liveHour = 0;
  private stored: StoredBacktest | null = null;
  private loadedMeta = false;
  /** 0.5.1: when to ask Open-Meteo again, per part (`resilience.ts`). */
  private plan: FetchPlan = newPlan(0, FIRST_RUN_MS);
  /** 0.5.1: planes or place changed: the next timer run fetches all. */
  private kicked = false;
  /** 0.5.1: the last good weather answer, kept for a restart (`kept.ts`). */
  private keptWeather: KeptWeather | null = null;
  /** 0.5.1: the kept forecast and weather were looked at. */
  private restored = false;
  /** 0.6.9: the local day (its start) `planes` of the status are about. */
  private describedDay: number | null = null;
  /** 0.5.6: the day temperatures as kept in the meta table. */
  private temps: { raw: string | null; log: TempLog } | null = null;
  /** 0.5.6: when the past days were last asked (also in vain). */
  private pastTriedAt: number | null = null;
  /** 0.5.6: `dayTemps` was read: only then is anything kept or asked. */
  private tempsRead = false;
  private state: SolarStatus = {
    location: null,
    weather: null,
    planes: [],
    notes: [],
    lastRunAt: null,
    lastError: null,
    forecastAt: null,
    models: [...SOLAR_MODELS],
    weights: null,
    backtest: null,
  };

  constructor(private readonly deps: SolarDeps) {}

  start(): void {
    this.stopped = false;
    this.plan = newPlan(this.deps.now(), FIRST_RUN_MS);
    this.schedule(FIRST_RUN_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.deps.clearTimeout(this.timer);
    this.timer = null;
  }

  /** After the planes or the location were changed on the Sources tab. */
  kick(): void {
    if (this.stopped) return;
    this.kicked = true;
    this.schedule(kickWakeMs(this.plan, this.deps.now(), KICK_MS));
  }

  status(): SolarStatus {
    this.restore();
    this.newDay();
    // Review 0.5.1 (page): a forecast older than the plan uses (24 h) is not
    // shown as today's sun either; the page then says why ("—").
    const s = this.state;
    if (
      s.forecastAt !== null &&
      s.planes.length > 0 &&
      this.deps.now() - s.forecastAt > FORECAST_MAX_AGE_MS
    ) {
      return { ...s, planes: [] };
    }
    return s;
  }

  /**
   * 0.6.9: "today" and "tomorrow" move on at midnight. They were worked out
   * only when the forecast was fetched: up to half an hour after midnight,
   * and for a day while Open-Meteo was away, "today" was yesterday. From the
   * same forecast, so nothing is asked and the plan (`quarters`) stays as is.
   */
  private newDay(): void {
    const now = this.deps.now();
    if (this.forecast === null || this.state.planes.length === 0) return;
    if (this.describedDay === this.dayOf(now)) return;
    try {
      const { planes } = this.describe(now);
      if (planes) this.state = { ...this.state, planes };
    } catch (error) {
      this.deps.error('Sun of the new day:', describeError(error));
    }
  }

  private dayOf(nowMs: number): number {
    return localDayStart(Math.floor(nowMs / 1000), this.deps.timeZone());
  }

  /** 0.5.1: the plan's note without own sun, with the cause. */
  noSunNote(nowMs: number): string {
    return noSunNote(this.status(), nowMs, this.deps.timeZone(), this.lang());
  }

  private lang(): TextLang {
    return messageLang(this.deps.language);
  }

  /**
   * 0.4.4: true when the sun is below the horizon at the panels
   * during [startS, endS) (`sun.ts`), at the location the forecast uses;
   * false while that is not known yet (the first run sets it).
   */
  isDark(startS: number, endS: number): boolean {
    this.restore();
    const loc = this.state.location;
    return loc !== null && darkBetween(loc.lat, loc.lon, startS, endS);
  }

  /**
   * 0.6.10: what the messages about the weather need (`weather-run.ts`).
   * Reads only what is there; asks nothing. The weather itself only while
   * younger than a day.
   */
  weatherNow(nowMs: number): WeatherNow {
    const s = this.status();
    const kept = this.keptWeather;
    const hours =
      kept !== null && nowMs - kept.at <= FORECAST_MAX_AGE_MS ? kept.hours : [];
    const tomorrow = s.planes.map(p => p.tomorrowKwh);
    // Only what the plan counted with (`quarters`); never worked out here.
    const r = this.ratio;
    const usable =
      r !== null &&
      nowMs - r.quarterMs < 1_800_000 &&
      s.forecastAt !== null &&
      nowMs - s.forecastAt <= FORECAST_MAX_AGE_MS;
    return {
      hours,
      days: weatherDays(hours, this.deps.timeZone()),
      tomorrowKwh:
        tomorrow.length === 0 || tomorrow.includes(null)
          ? null
          : tomorrow.reduce<number>((t, x) => t + (x ?? 0), 0),
      ratio: usable ? r.value : null,
      allMeasured: s.planes.length > 0 && s.planes.every(p => p.measured),
      planesSet: s.planesSet ?? null,
      forecastAt: s.forecastAt,
      forecast: s.fetch?.forecast ?? null,
    };
  }

  /** 0.4.27: the outdoor temperature forecast (°C) per quarter. */
  outdoor(nowMs: number, n: number): Array<number | null> | null {
    this.restore();
    const hours = this.state.weather?.hours ?? [];
    return hours.length === 0 ? null : outdoorQuarters(hours, nowMs, n);
  }

  /**
   * 0.5.6: the mean outside temperature per local date
   * (YYYY-MM-DD → °C), the last weeks and the days ahead, for the
   * consumption profile (`profile-temp.ts`). Empty while nothing is kept.
   * The first read switches the keeping on: a build in which nothing reads
   * this asks Open-Meteo nothing extra and writes nothing.
   */
  dayTemps(): ReadonlyMap<string, number> {
    this.tempsRead = true;
    const storage = this.deps.storage();
    if (storage === null) return this.temps?.log.days ?? new Map();
    return this.loadTemps(storage).log.days;
  }

  private loadTemps(storage: Storage): { raw: string | null; log: TempLog } {
    if (this.temps === null) {
      let raw: string | null = null;
      try {
        raw = storage.getMeta(TEMP_LOG_KEY);
      } catch {
        // an empty log
      }
      this.temps = { raw, log: readTempLog(raw) };
    }
    return this.temps;
  }

  private mergeTemps(
    storage: Storage,
    hours: readonly WeatherHour[],
    today: string,
    past: boolean
  ): void {
    const cur = this.loadTemps(storage);
    const raw = mergeTempLog(
      cur.raw,
      dayMeanTemps(hours, this.deps.timeZone()),
      today,
      past ? today : undefined
    );
    if (raw === cur.raw) return;
    storage.setMeta(TEMP_LOG_KEY, raw);
    this.temps = { raw, log: readTempLog(raw) };
  }

  /**
   * 0.5.6: after a good weather answer: its day means into the log,
   * and once a day one request for the last 31 days (temperature only).
   * That request never fails a part: a busy answer holds the next requests
   * (`holdAfter`), any failure waits 6 hours. Never throws.
   */
  private async keepTemps(
    loc: Location,
    hours: readonly WeatherHour[],
    now: number
  ): Promise<void> {
    if (!this.tempsRead || this.deps.tempLog?.() !== true) return;
    const storage = this.deps.storage();
    if (storage === null) return;
    try {
      const today = localTime(now, this.deps.timeZone()).date;
      this.mergeTemps(storage, hours, today, false);
      const past = this.loadTemps(storage).log.past;
      if (
        !pastTempsDue(past, today, this.pastTriedAt, now) ||
        now < this.plan.holdUntil ||
        this.plan.weather.failure !== null ||
        this.plan.forecast.failure !== null
      ) {
        return;
      }
      this.pastTriedAt = now;
      try {
        const answer = await this.getJson(pastTempUrl(loc), loc);
        this.mergeTemps(storage, parseWeather(answer), today, true);
      } catch (error) {
        const f = failureOf(error, now, describeError(error));
        this.deps.error('Past temperatures failed:', f.failure.text);
        this.plan = holdAfter(this.plan, f.failure, now, f.retryAfterMs);
      }
    } catch (error) {
      this.deps.error('Day temperatures not kept:', describeError(error));
    }
  }

  private schedule(ms: number): void {
    if (this.stopped) return;
    if (this.timer !== null) this.deps.clearTimeout(this.timer);
    this.timer = this.deps.setTimeout(() => {
      this.timer = null;
      // 0.5.1: a run still busy (a kick during it): look again shortly,
      // so the kick is not lost.
      if (this.running) {
        this.schedule(KICK_MS);
        return;
      }
      // 0.5.1: only the parts that are due (a failed one sooner),
      // all of them after a kick; nothing while Open-Meteo asked to wait.
      const parts = partsToRun(this.plan, this.deps.now(), this.kicked);
      if (parts.length === SOLAR_PARTS.length) this.kicked = false;
      void memProbe
        .runAsync('zon', () => this.runOnce(parts))
        .finally(() => {
          if (this.timer === null) {
            this.schedule(nextWakeMs(this.plan, this.deps.now()));
          }
        });
    }, ms);
  }

  private async getJson(url: string, loc: Location): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let failure: string;
    let status: number | null = null;
    let retryAfterMs: number | null = null;
    let networkCode: string | null;
    try {
      const res = await this.deps.fetch(url, { signal: controller.signal });
      if (!res.ok) {
        status = res.status;
        // 0.5.1: how long Open-Meteo asks to wait (429/503), when it says.
        retryAfterMs = parseRetryAfter(
          res.headers?.get('retry-after'),
          this.deps.now()
        );
        let reason = '';
        try {
          const body = (await res.json()) as { reason?: unknown };
          if (typeof body?.reason === 'string') reason = `: ${body.reason}`;
        } catch {
          // no JSON body
        }
        throw new Error(`Open-Meteo HTTP ${res.status}${reason}`);
      }
      return await res.json();
    } catch (error) {
      failure = fetchErrorText(error, controller.signal.aborted);
      const code = (error as { cause?: { code?: unknown } } | null)?.cause
        ?.code;
      networkCode =
        typeof code === 'string' || error instanceof TypeError
          ? String(code ?? 'fetch')
          : null;
    } finally {
      clearTimeout(timer);
    }
    // The location must never reach a log or the settings page: the
    // original error (which may quote the request) is not passed on.
    const r = roundLocation(loc);
    throw new OpenMeteoError(
      failure
        .split(r.lat.toFixed(2))
        .join('***')
        .split(r.lon.toFixed(2))
        .join('***')
        .slice(0, 200),
      failKindOf(status, controller.signal.aborted, networkCode),
      status,
      retryAfterMs
    );
  }

  private loadMeta(storage: Storage): void {
    if (this.loadedMeta) return;
    this.loadedMeta = true;
    try {
      const raw = storage.getMeta(SOLAR_META_KEY);
      if (raw) this.stored = JSON.parse(raw) as StoredBacktest;
    } catch {
      this.stored = null;
    }
  }

  /**
   * 0.5.1: once, as soon as the database is there: the last good
   * forecast and weather of before a restart (`kept.ts`), while younger
   * than 24 hours and for the same planes and place. Never throws.
   */
  private restore(): void {
    if (this.restored) return;
    const storage = this.deps.storage();
    if (storage === null) return;
    this.restored = true;
    try {
      const now = this.deps.now();
      const kept = memProbe.run('zon · bewaarde verwachting', () =>
        readKept(storage.getMeta(SOLAR_KEPT_KEY), now, FORECAST_MAX_AGE_MS)
      );
      const own = readOwnLocation(this.deps.settings().get(SOLAR_LOCATION_KEY));
      const loc = own ?? this.deps.location();
      const { planes } = parsePlanes(
        this.deps.settings().get(SOLAR_PLANES_KEY),
        this.lang()
      );
      this.state.planesSet ??= planes.length;
      if (loc === null) return;
      const rounded = roundLocation(loc);
      this.state.location ??= {
        source: own ? 'own' : 'homey',
        lat: rounded.lat,
        lon: rounded.lon,
      };
      const place = `${rounded.lat},${rounded.lon}`;
      if (this.keptWeather === null && kept.weather?.loc === place) {
        this.keptWeather = kept.weather;
        this.state.weather = this.weatherStatus(kept.weather, now);
      }
      const key = `${planesKey(planes)}@${place}`;
      const f = kept.forecast;
      if (
        this.forecast === null &&
        f !== null &&
        planes.length > 0 &&
        f.key === key &&
        f.series.length === planes.length
      ) {
        this.loadMeta(storage);
        this.forecast = {
          at: f.at,
          key,
          planes,
          series: f.series,
          position: [],
        };
        this.forecast.position = this.positionFactors(rounded);
        this.state = { ...this.state, ...this.describe(now) };
      }
    } catch (error) {
      this.deps.error('Solar forecast not restored:', describeError(error));
    }
  }

  private weatherStatus(k: KeptWeather, now: number): SolarWeatherStatus {
    const hourStart = now - (now % 3_600_000);
    // 0.5.1 (review): a weather kept from yesterday starts at today.
    const today = localTime(now, this.deps.timeZone()).date;
    return {
      at: k.at,
      days: weatherDays(k.hours, this.deps.timeZone()).filter(
        d => d.date >= today
      ),
      hours: k.hours.filter(h => h.t >= hourStart).slice(0, 48),
    };
  }

  /** 0.5.1: the last good answers, for after a restart. Never throws. */
  private saveKept(): void {
    const storage = this.deps.storage();
    if (storage === null) return;
    try {
      const f = this.forecast;
      storage.setMeta(
        SOLAR_KEPT_KEY,
        packKept({
          ...NOTHING_KEPT,
          forecast:
            f === null ? null : { at: f.at, key: f.key, series: f.series },
          weather: this.keptWeather,
        })
      );
    } catch (error) {
      this.deps.error('Solar forecast not kept:', describeError(error));
    }
  }

  /** 0.5.1: a part failed: try again sooner, hold after a busy answer. */
  private failed(
    part: SolarPart,
    f: { failure: PartFailure; retryAfterMs: number | null }
  ): void {
    const next = partFailed(
      this.plan[part],
      f.failure,
      this.deps.now(),
      f.retryAfterMs
    );
    this.plan = holdAfter(
      { ...this.plan, [part]: next },
      f.failure,
      this.deps.now(),
      f.retryAfterMs
    );
  }

  /**
   * One run: the weather, then look back when due, then the forecast.
   * 0.5.1: `parts` = what is due (the timer); all by default.
   * Never throws.
   */
  async runOnce(parts: readonly SolarPart[] = SOLAR_PARTS): Promise<void> {
    if (this.running || parts.length === 0) return;
    this.running = true;
    const now = this.deps.now();
    const notes: string[] = [];
    const forecastToo = parts.includes('forecast');
    // 0.5.1: a busy answer (429, 503) stops the rest of this run.
    let busy: { failure: PartFailure; retryAfterMs: number | null } | null =
      null;
    let keep = false;
    // 0.5.1 (review): the parts that got a new time in this run; any other
    // asked part fails with the error below (never due again at once).
    const settled = new Set<SolarPart>();
    // 0.5.6: a good weather answer, for the day temperatures.
    let temps: { loc: Location; hours: WeatherHour[] } | null = null;
    try {
      this.restore();
      const own = readOwnLocation(this.deps.settings().get(SOLAR_LOCATION_KEY));
      const loc = own ?? this.deps.location();
      if (loc === null) {
        throw new OpenMeteoError('Homey geeft geen locatie', 'location');
      }
      const rounded = roundLocation(loc);
      this.state.location = {
        source: own ? 'own' : 'homey',
        lat: rounded.lat,
        lon: rounded.lon,
      };
      if (parts.includes('weather')) {
        try {
          const hours = parseWeather(await this.getJson(weatherUrl(loc), loc));
          this.keptWeather = {
            at: now,
            loc: `${rounded.lat},${rounded.lon}`,
            hours,
          };
          this.state.weather = this.weatherStatus(this.keptWeather, now);
          this.plan = { ...this.plan, weather: partOk(now) };
          keep = true;
          temps = { loc, hours };
        } catch (error) {
          const f = failureOf(error, now, describeError(error));
          if (this.plan.weather.failures === 0) {
            this.deps.error('Weather forecast failed:', f.failure.text);
          }
          this.failed('weather', f);
          if (isBusy(f.failure.kind)) busy = f;
        }
        settled.add('weather');
      }
      if (!forecastToo) return;
      const lang = this.lang();
      const { planes, notes: planeNotes } = parsePlanes(
        this.deps.settings().get(SOLAR_PLANES_KEY),
        lang
      );
      notes.push(...planeNotes);
      this.state.planesSet = planes.length;
      if (planes.length === 0) {
        this.forecast = null;
        this.plan = { ...this.plan, forecast: partOk(now) };
        settled.add('forecast');
        keep = true;
        this.state = {
          ...this.state,
          planes: [],
          notes: [...notes, NO_PLANES_NOTE[lang]],
          lastRunAt: now,
          lastError: null,
          forecastAt: null,
          weights: null,
        };
        return;
      }
      if (busy !== null) {
        // Open-Meteo is busy: the sun waits for the same retry.
        const b: { failure: PartFailure; retryAfterMs: number | null } = busy;
        throw new OpenMeteoError(
          b.failure.text,
          b.failure.kind,
          b.failure.status,
          b.retryAfterMs
        );
      }
      const storage = this.deps.storage();
      // Learned for these planes at this place: either changes, look back.
      const key = `${planesKey(planes)}@${rounded.lat},${rounded.lon}`;
      if (storage !== null) {
        this.loadMeta(storage);
        const s = this.stored;
        // 0.4.8 (owner, 12-12: 11-12 was missing in the afternoon of 12-12):
        // also each night after 00:30, so yesterday is in by the morning.
        const tzNow = this.deps.timeZone();
        const dayStart = localDayStart(Math.floor(now / 1000), tzNow);
        const yesterday = localDate(dayStart - 3600, tzNow);
        const behind =
          s !== null &&
          s.to < yesterday &&
          Math.floor(now / 1000) - dayStart >= 1800;
        if (
          s === null ||
          s.key !== key ||
          s.v !== BACKTEST_VERSION ||
          // 0.4.27: the battery was not known yet (right after a start).
          (s.correction?.battery === false &&
            (this.deps.battery?.() ?? null) !== null) ||
          behind ||
          now - s.at > BACKTEST_MAX_AGE_MS
        ) {
          try {
            this.stored = await memProbe.runAsync('zon · terugrekenen', () =>
              this.lookBack(planes, key, loc, storage, now)
            );
            storage.setMeta(SOLAR_META_KEY, JSON.stringify(this.stored));
          } catch (error) {
            // Another host (the archive): the forecast itself still goes on.
            const why = noteText(
              error,
              errorIn(error, lang, describeError),
              lang
            );
            notes.push(
              pick(lang, `terugrekenen: ${why}`, `looking back: ${why}`)
            );
          }
        }
      } else {
        notes.push(
          pick(
            lang,
            'database niet gestart: niet geleerd',
            'database not started: nothing learned'
          )
        );
      }
      const series: ModelSeries[] = [];
      for (const p of planes) {
        series.push(
          parseSeries(await this.getJson(forecastUrl(loc, p), loc), GTI)
        );
      }
      this.forecast = { at: now, key, planes, series, position: [] };
      this.forecast.position = this.positionFactors(rounded);
      this.ratio = null;
      if (storage !== null) {
        memProbe.run('zon · verwachting bewaren', () =>
          this.keepLive(storage, now)
        );
      }
      this.plan = { ...this.plan, forecast: partOk(now) };
      settled.add('forecast');
      keep = true;
      this.state = {
        ...this.status(),
        ...this.describe(now),
        notes,
        lastRunAt: now,
        lastError: null,
      };
    } catch (error) {
      const message = describeError(error);
      const f = failureOf(error, now, message);
      // Each asked part not done yet fails with it (no location: both).
      for (const p of parts) if (!settled.has(p)) this.failed(p, f);
      const lang = this.lang();
      const shown = runErrorText(
        error,
        errorIn(error, lang, describeError),
        lang
      );
      if (this.state.lastError !== shown) {
        this.deps.error('Solar forecast failed:', message);
      }
      this.state = { ...this.state, notes, lastRunAt: now, lastError: shown };
    } finally {
      if (temps !== null) {
        const t: { loc: Location; hours: WeatherHour[] } = temps;
        await memProbe.runAsync('zon · temperaturen', () =>
          this.keepTemps(t.loc, t.hours, now)
        );
      }
      if (keep) memProbe.run('zon · bewaren', () => this.saveKept());
      this.state.fetch = {
        weather: partView(this.plan, 'weather'),
        forecast: partView(this.plan, 'forecast'),
      };
      this.running = false;
    }
  }

  private trained(): Trained | null {
    const f = this.forecast;
    const s = this.stored;
    return f !== null && s !== null && s.key === f.key ? s.trained : null;
  }

  /** 0.4.27: the judged corrections that belong to the forecast now. */
  private correction(): SolarCorrection | null {
    const f = this.forecast;
    const s = this.stored;
    return f !== null && s !== null && s.key === f.key
      ? (s.correction ?? null)
      : null;
  }

  /**
   * 0.4.27: per plane the factor per hour of the forecast, worked
   * out once per fetch; null where the table is not (yet) used.
   */
  private positionFactors(loc: Location): Array<number[] | null> {
    const f = this.forecast!;
    const c = this.correction();
    return f.planes.map((_, i) => {
      const table = c?.position?.used ? (c.tables[i] ?? null) : null;
      if (table === null) return null;
      return f.series[i]!.t.map(t => {
        // A value is the mean of the hour before its time: the middle.
        const at = sunPosition(loc.lat, loc.lon, t / 1000 - 1800);
        return at.el > 0 ? positionFactor(table, at.az, at.el) : 1;
      });
    });
  }

  /** Watts per quarter of one plane, before steering by the last hour. */
  private planeQuarters(
    i: number,
    trained: Trained | null,
    models: readonly SolarModel[],
    startMs: number,
    n: number
  ): number[] {
    const f = this.forecast!;
    const s = f.series[i]!;
    return hourlyToQuarters(
      s.t,
      mixedHourlyW(
        s,
        f.planes[i]!.kwp,
        planeMix(trained, i, models),
        f.position[i]
      ),
      startMs,
      n
    );
  }

  /** The same for the planes with a meter together. */
  private meteredQuarters(
    startMs: number,
    n: number
  ): { w: number[]; kwp: number } | null {
    const f = this.forecast!;
    const trained = this.trained();
    const models = this.models();
    const w = Array<number>(n).fill(0);
    let kwp = 0;
    f.planes.forEach((p, i) => {
      if (p.measured === null) return;
      kwp += p.kwp;
      this.planeQuarters(i, trained, models, startMs, n).forEach(
        (x, k) => (w[k] = w[k]! + x)
      );
    });
    return kwp > 0 ? { w, kwp } : null;
  }

  private models(): SolarModel[] {
    const f = this.forecast!;
    return SOLAR_MODELS.filter(m =>
      f.series.some(s => s.values[m] !== undefined)
    );
  }

  /**
   * 0.4.27: once an hour, while there is sun: what the app expects
   * now for the last hour and the next three, to judge the steering later.
   */
  private keepLive(storage: Storage, now: number): void {
    const hour = Math.floor(now / 3_600_000);
    if (hour === this.liveHour) return;
    const from = now - (now % 900_000) - NOW_WINDOW_Q * 900_000;
    const e = this.meteredQuarters(from, NOW_WINDOW_Q + NOW_LAST_Q);
    if (e === null) return;
    const lastHourWh = e.w
      .slice(0, NOW_WINDOW_Q)
      .reduce((s, x) => s + x / 4, 0);
    if (lastHourWh < NOW_MIN_WH_PER_KWP * e.kwp) return;
    this.liveHour = hour;
    const row: LiveRow = { from: from / 1000, e: e.w.map(Math.round) };
    storage.writeContext([
      {
        ts: Math.floor(now / 1000),
        source: SOLAR_SOURCE,
        key: LIVE_KEY,
        value: JSON.stringify(row),
      },
    ]);
  }

  /** The planes with a meter, for `measuredQuartersW`. */
  private sources(
    planes: readonly SolarPlane[],
    skip: { dc: ReadonlySet<number>; ac: ReadonlySet<number> }
  ): QuarterSource[] {
    return planes
      .filter(p => p.measured !== null)
      .map(p => ({ key: meterOf(p)!, maxW: maxWOf(p), skip: skip[p.kind] }));
  }

  /**
   * 0.4.27: measured ÷ expected over the last complete hour, or
   * null: not used (yet), hardly any sun, or the last hour not known.
   */
  private lastHourRatio(nowMs: number): number | null {
    if (!this.correction()?.now?.used) return null;
    const quarterMs = nowMs - (nowMs % 900_000);
    if (this.ratio?.quarterMs === quarterMs) return this.ratio.value;
    const storage = this.deps.storage();
    const fromMs = quarterMs - NOW_WINDOW_Q * 900_000;
    const e = this.meteredQuarters(fromMs, NOW_WINDOW_Q);
    let value: number | null = null;
    if (storage !== null && e !== null) {
      const fromS = fromMs / 1000;
      const skip = curtailedQuarters(
        storage,
        this.deps.battery?.() ?? null,
        fromS,
        quarterMs / 1000,
        this.deps.timeZone()
      );
      value = nowRatio(
        e.w,
        measuredQuartersW(
          storage,
          this.sources(this.forecast!.planes, skip),
          fromS,
          NOW_WINDOW_Q,
          (a, b) => this.isDark(a, b)
        ),
        e.kwp
      );
    }
    this.ratio = { quarterMs, value };
    if (this.state.correction) this.state.correction.ratio = value;
    return value;
  }

  private describe(now: number): Partial<SolarStatus> {
    const f = this.forecast!;
    this.describedDay = this.dayOf(now);
    const tz = this.deps.timeZone();
    const trained = this.trained();
    const nowS = Math.floor(now / 1000);
    const today = localDayStart(nowS, tz);
    const tomorrow = nextLocalDayStart(today, tz);
    const after = nextLocalDayStart(tomorrow, tz);
    const models = this.models();
    const correction = this.correction();
    return {
      correction:
        correction === null
          ? null
          : {
              position: correction.position,
              now: correction.now,
              maskedHours: correction.maskedHours,
              battery: correction.battery,
              ratio: this.ratio?.value ?? null,
            },
      share:
        this.stored !== null && this.stored.key === f.key
          ? solarShare(this.stored.list)
          : null,
      forecastAt: f.at,
      models: [...models],
      weights: trained?.weights ?? null,
      backtest:
        this.stored !== null && this.stored.key === f.key ? this.stored : null,
      planes: f.planes.map((p, i) => {
        const w = mixedHourlyW(
          f.series[i]!,
          p.kwp,
          planeMix(trained, i, models),
          f.position[i]
        );
        return {
          name: p.name,
          kwp: p.kwp,
          tilt: p.tilt,
          compass: p.compass,
          kind: p.kind,
          measured: p.measured !== null,
          factors: trained?.factors[i] ?? null,
          todayKwh: r2(
            energyKwh(f.series[i]!.t, w, today * 1000, tomorrow * 1000)
          ),
          // 0.6.9: a forecast of nearly a day old ends before tomorrow
          // does: not known, instead of its first hour as the whole day.
          tomorrowKwh:
            (f.series[i]!.t.at(-1) ?? 0) < after * 1000 - 7_200_000
              ? null
              : r2(energyKwh(f.series[i]!.t, w, tomorrow * 1000, after * 1000)),
        };
      }),
    };
  }

  /**
   * Watts per quarter from the quarter of `nowMs` for the planner: AC planes
   * and DC planes apart. Null without a recent forecast.
   */
  quarters(nowMs: number, n: number): SolarQuarters | null {
    // 0.5.1 (review): the plan asks this first after a restart.
    this.restore();
    const f = this.forecast;
    if (f === null || nowMs - f.at > FORECAST_MAX_AGE_MS) return null;
    const trained = this.trained();
    const start = nowMs - (nowMs % 900_000);
    const ac = Array<number>(n).fill(0);
    const dc = Array<number>(n).fill(0);
    const models = this.models();
    // 0.4.27: the last hour steers the next three, when it is better.
    const ratio = this.lastHourRatio(nowMs);
    f.planes.forEach((p, i) => {
      const q = this.planeQuarters(i, trained, models, start, n);
      const target = p.kind === 'dc' ? dc : ac;
      q.forEach((w, k) => (target[k] = target[k]! + w * nowFactor(ratio, k)));
    });
    return {
      ac,
      dc,
      route: solarRoute(
        {
          models: models.length,
          days: trained?.days ?? null,
          position: f.position.some(x => x !== null),
          ratio,
          // Open-Meteo not reached lately: say how old the forecast is.
          fromHm:
            nowMs - f.at > FORECAST_FRESH_MS
              ? localTime(f.at, this.deps.timeZone()).hm
              : null,
        },
        this.lang()
      ),
    };
  }

  /**
   * The look back: what the models said a day ahead for the last
   * LOOKBACK_DAYS days, against the meter of each plane.
   */
  private async lookBack(
    planes: SolarPlane[],
    key: string,
    loc: Location,
    storage: Storage,
    now: number
  ): Promise<StoredBacktest> {
    const tz = this.deps.timeZone();
    const nowS = Math.floor(now / 1000);
    const toS = localDayStart(nowS, tz); // up to and including yesterday
    const fromS = localDayStart(toS - LOOKBACK_DAYS * 86400 + 3600, tz);
    const series: ModelSeries[] = [];
    for (const p of planes) {
      const url = previousRunsUrl(
        loc,
        p,
        utcDate(fromS * 1000),
        utcDate(toS * 1000 - 1)
      );
      series.push(parseSeries(await this.getJson(url, loc), GTI_DAY1));
    }
    const spans: Array<{ date: string; start: number; end: number }> = [];
    for (let d = fromS; d < toS; d = nextLocalDayStart(d, tz)) {
      spans.push({
        date: localDate(d, tz),
        start: d,
        end: nextLocalDayStart(d, tz),
      });
    }
    const faulty = new Set<string>();
    // 0.4.27: hours in which the panels may have been held back.
    const battery = this.deps.battery?.() ?? null;
    const curtailed = curtailedQuarters(storage, battery, fromS, toS, tz);
    const skip = { dc: hoursOf(curtailed.dc), ac: hoursOf(curtailed.ac) };
    const hours: Array<Map<string, Map<number, number>>> = [];
    const days: PlaneDay[][] = planes.map((p, i) => {
      const meter = meterOf(p);
      const meas =
        meter === null
          ? null
          : measuredDays(storage, meter, fromS, toS, {
              timeZone: tz,
              maxW: maxWOf(p),
              dark: darkFrom(series[i]!),
              // 0.4.4: a reading that hangs in daylight too.
              meterKey: meterKeyOf(meter),
              skip: skip[p.kind],
            });
      meas?.faulty.forEach(d => faulty.add(d));
      hours.push(meas?.hours ?? new Map());
      return spans.map(s => {
        const raw = dailyRaw(
          series[i]!,
          p.kwp,
          s.start * 1000,
          s.end * 1000,
          skip[p.kind]
        );
        const enough =
          skip[p.kind].size === 0 ||
          leftOf(
            raw,
            dailyRaw(series[i]!, p.kwp, s.start * 1000, s.end * 1000)
          ) >= MIN_DAY_LEFT;
        return {
          date: s.date,
          meas: enough ? (meas?.days.get(s.date)?.kwh ?? null) : null,
          raw,
        };
      });
    });
    const result = backtest(days);
    const measuredIdx = planes
      .map((p, i) => (p.measured !== null ? i : -1))
      .filter(i => i >= 0);
    const unmeasured = spans.filter((_, j) =>
      measuredIdx.some(i => days[i]![j]!.meas === null)
    ).length;
    // 0.4.27: the same days per hour, with what was known then.
    const was = this.stored?.key === key ? this.stored.correction : undefined;
    const rounded = roundLocation(loc);
    const position = positionBacktest(
      measuredIdx.map(i => ({
        kwp: planes[i]!.kwp,
        days: spans.map((s, j): PositionDay => {
          const known = hours[i]!.get(s.date);
          const t = result.trainedBy[j];
          return known === undefined || !t
            ? null
            : hourCells(
                series[i]!,
                planes[i]!.kwp,
                planeMix(t, i, Object.keys(t.weights) as SolarModel[]),
                known,
                rounded
              );
        }),
      })),
      was?.position?.used ?? false
    );
    const correction: SolarCorrection = {
      position: position.verdict,
      tables: planes.map((_, i) => {
        const k = measuredIdx.indexOf(i);
        return k < 0 ? null : position.tables[k]!;
      }),
      now: this.judgeLive(
        storage,
        planes,
        spans,
        curtailed,
        was?.now?.used ?? false
      ),
      maskedHours: sunnyHours(skip, planes, series, fromS),
      battery: battery !== null || this.deps.battery === undefined,
    };
    return {
      v: BACKTEST_VERSION,
      correction,
      at: now,
      key,
      from: spans[0]?.date ?? '',
      to: spans[spans.length - 1]?.date ?? '',
      planeNames: planes.map(p => p.name),
      list: result.list,
      summary: result.summary,
      trained: result.trained,
      unmeasured,
      faulty: [...faulty].sort(),
    };
  }

  /** 0.4.27: the kept hours against what came, day by day. */
  private judgeLive(
    storage: Storage,
    planes: readonly SolarPlane[],
    spans: ReadonlyArray<{ date: string; start: number; end: number }>,
    curtailed: { dc: ReadonlySet<number>; ac: ReadonlySet<number> },
    wasUsed: boolean
  ): Verdict {
    const sources = this.sources(planes, curtailed);
    const kwp = planes.reduce((s, p) => s + (p.measured ? p.kwp : 0), 0);
    const first = spans[0]?.start ?? 0;
    const last = spans[spans.length - 1]?.end ?? 0;
    const rows = storage
      .readContextFor([SOLAR_SOURCE], first, last, LIVE_KEY)
      .map(r => parseLiveRow(r.value))
      .filter((r): r is LiveRow => r !== null);
    const days = spans.map(d => {
      const own = rows.filter(r => r.from >= d.start && r.from < d.end);
      if (own.length === 0) return null;
      // One day at a time: never 35 days of quarters in memory.
      const w = measuredQuartersW(
        storage,
        sources,
        d.start,
        Math.round((d.end - d.start) / 900),
        (a, b) => this.isDark(a, b)
      );
      return nowcastDay(own, t => w[(t - d.start) / 900] ?? null, kwp);
    });
    return nowcastVerdict(days, wasUsed);
  }
}

/** Share of a day's expected sun that is left (mean over the models). */
function leftOf(raw: ModelValues, full: ModelValues): number {
  let a = 0;
  let b = 0;
  for (const m of Object.keys(full) as SolarModel[]) {
    const x = raw[m];
    const y = full[m];
    if (typeof x !== 'number' || typeof y !== 'number') continue;
    a += x;
    b += y;
  }
  return b > 0 ? a / b : 1;
}

/** The measured hours of one day against the forecast, per sun position. */
function hourCells(
  series: ModelSeries,
  kwp: number,
  mix: ReadonlyArray<{ m: SolarModel; f: number; w: number }>,
  measured: ReadonlyMap<number, number>,
  loc: Location
): HourCell[] {
  const out: HourCell[] = [];
  series.t.forEach((t, i) => {
    const hour = t / 1000 - 3600;
    const measWh = measured.get(hour);
    if (measWh === undefined) return;
    const predWh = mixedHourW(series, i, kwp, mix); // one hour: W = Wh
    if (predWh === null || (predWh < 1 && measWh < 1)) return;
    out.push({ ...sunPosition(loc.lat, loc.lon, hour + 1800), predWh, measWh });
  });
  return out;
}

/** How many left-out hours had any expected sun (for the page). */
function sunnyHours(
  skip: { dc: ReadonlySet<number>; ac: ReadonlySet<number> },
  planes: readonly SolarPlane[],
  series: readonly ModelSeries[],
  fromS: number
): number {
  const out = new Set<number>();
  planes.forEach((p, i) => {
    if (p.measured === null) return;
    const dark = darkFrom(series[i]!);
    for (const t of skip[p.kind]) {
      if (t >= fromS && !out.has(t) && !dark(t, t + 3600)) out.add(t);
    }
  });
  return out.size;
}
