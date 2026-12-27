import type { Storage } from '../db/types';
import type { WeatherNow } from '../solar/service';
import { dischargeLeastW } from './cell-map';
import {
  CELL_OFFSET_C,
  mapBattery,
  type ColdManual,
  type ColdSeen,
} from './cold';
import type { ColdRun } from './cold-plan';
import { firstPart, houseLoad } from './house-load';
import {
  localTime,
  type PlannerConfig,
  type PlannerInput,
  type PlanResult,
} from './planner';
import type { TempPlanDay } from './profile-temp';
import { measuredSolarKwh, measuredSolarQuarters } from './pv-guard';
import type { TextLang } from './text-lang';
import {
  outageNow,
  ownMessages,
  readWeatherState,
  snowSeen,
  type WeatherState,
} from './weather-own';
import {
  weatherLine,
  type DayLook,
  type WeatherLine,
  type WeatherPlanInput,
} from './weather-plan';

/**
 * 0.6.10: the weather in the messages, for the plan run (`shadow.ts`): the
 * sentence in the plan message and the messages of its own. It only reads
 * what the run already has; it asks nothing, changes nothing in the plan and
 * nobody waits for it. Without the data nothing is said.
 */

export const WEATHER_META = 'weatherSent';

/** What one plan run knows. */
export interface WeatherRunInput {
  now: number;
  zone: string;
  lang: TextLang;
  storage: Storage;
  weather: WeatherNow;
  plan: PlanResult;
  input: PlannerInput;
  config: PlannerConfig;
  cold: ColdRun | null;
  sensor: readonly number[] | null;
  seen: ColdSeen | null;
  manual: ColdManual;
  reservePct: number;
  tempDays: readonly TempPlanDay[];
  /** The user filled in what feeding in gives, or Homey Energie knows it. */
  exportKnown: boolean;
  /** "<device>/<capability>" of the panels. */
  solarKeys: readonly string[];
  dark: ((startS: number, endS: number) => boolean) | undefined;
  /** The sun expected of today, per quarter from `from` (W). */
  forecast: () => { from: number; w: number[] } | null;
  dayS: number;
}

const Q_MS = 900_000;

export function loadWeatherState(storage: Storage): WeatherState {
  return readWeatherState(storage.getMeta(WEATHER_META));
}

/** The charge the plan has at each hour of today; null before now. */
export function morningPath(
  plan: PlanResult,
  now: number,
  zone: string
): { date: string; soc: Array<number | null> } {
  const { date } = localTime(now, zone);
  const soc = Array<number | null>(25).fill(null);
  plan.rows.forEach((r, k) => {
    const L = localTime(r.t, zone);
    if (L.date !== date) return;
    const s = k === 0 ? plan.inp.soc : plan.rows[k - 1]!.soc;
    const h = Number(L.hm.slice(0, 2));
    if (L.hm.endsWith(':00') && s !== null) soc[h] = Math.round(s * 10) / 10;
    if (L.hm === '23:45') soc[24] = Math.round(r.soc * 10) / 10;
  });
  return { date, soc };
}

/** The charge this morning's plan had for now, or null. */
export function plannedNow(
  m: WeatherState['morning'],
  now: number,
  zone: string
): number | null {
  const L = localTime(now, zone);
  if (m === undefined || m.date !== L.date) return null;
  const h = Number(L.hm.slice(0, 2));
  const a = m.soc[h] ?? null;
  const b = m.soc[h + 1] ?? null;
  return a === null || b === null
    ? null
    : a + ((b - a) * Number(L.hm.slice(3, 5))) / 60;
}

/** The marks of this run: the plan of the morning, snow, no forecast. */
export function noteRun(state: WeatherState, x: WeatherRunInput): WeatherState {
  const { morning, out: before, snowAt: snowed, ...rest } = state;
  const L = localTime(x.now, x.zone);
  const isMorning = L.hm >= '05:00' && L.hm < '10:00' && !x.plan.safe;
  const path =
    isMorning && morning?.date !== L.date
      ? morningPath(x.plan, x.now, x.zone)
      : morning;
  const out = outageNow(before, x.weather);
  const snowAt = snowSeen(x.weather, x.now, snowed);
  return {
    ...rest,
    ...(path === undefined ? {} : { morning: path }),
    ...(out === undefined ? {} : { out }),
    ...(snowAt === undefined ? {} : { snowAt }),
  };
}

/** The sun of today until now; null when the meters missed a part of it. */
function sunSoFar(
  x: WeatherRunInput
): { gotKwh: number; wantKwh: number } | null {
  const f = x.forecast();
  if (f === null) return null;
  let wh = 0;
  const lit: number[] = [];
  f.w.forEach((w, k) => {
    const t = f.from + k * Q_MS;
    if (t + Q_MS > x.now || !(w > 0)) return;
    wh += w / 4;
    lit.push(t);
  });
  const nowS = Math.floor(x.now / 1000);
  const known = new Set(
    (
      measuredSolarQuarters(x.storage, x.solarKeys, x.dayS, nowS, x.dark) ?? []
    ).map(q => q.t)
  );
  const seen = lit.filter(t => known.has(t)).length;
  if (lit.length === 0 || seen < 0.75 * lit.length) return null;
  const got = measuredSolarKwh(x.storage, x.solarKeys, x.dayS, nowS, x.dark);
  return got === null ? null : { gotKwh: got, wantKwh: wh / 1000 };
}

/** A sentence of today went out: the next plan message has another one. */
export function toldNow(storage: Storage, id: string, date: string): void {
  const state = loadWeatherState(storage);
  const ids = state.told?.date === date ? state.told.ids : [];
  storage.setMeta(
    WEATHER_META,
    JSON.stringify({ ...state, told: { date, ids: [...ids, id] } })
  );
}

/** The sentence for the plan message; `day`: only after sunset. */
export function planWeather(
  x: WeatherRunInput,
  day: { gotKwh: number; wantKwh: number } | null
): WeatherLine | null {
  const { plan, config, now, zone, weather } = x;
  const today = localTime(now, zone).date;
  const state = loadWeatherState(x.storage);
  const dates = weather.days.filter(d => d.date > today);
  const next = plan.rows
    .map(r => localTime(r.t, zone).date)
    .find(d => d > today);
  const temp = x.tempDays.find(d => d.date === next);
  const look: DayLook | null =
    day === null
      ? null
      : {
          ...day,
          socNow: plan.inp.soc,
          socPlanned: plannedNow(state.morning, now, zone),
        };
  const i: WeatherPlanInput = {
    now,
    zone,
    plan,
    battery: config.battery,
    firstPart: firstPart(now),
    chargeW: x.manual.chargeW,
    cold: x.cold,
    houseW: houseLoad(
      x.input,
      config,
      plan.rows.map(r => r.t)
    ),
    // While net metering lasts a kWh fed in is worth what it costs: that is
    // no price of its own, so none is named.
    exportEur: plan.rows.map((r, k) =>
      localTime(r.t, zone).date < config.salderingEnd || !x.exportKnown
        ? null
        : (x.input.exportPrices?.[k] ?? config.exportEur)
    ),
    hours: weather.hours,
    tomorrowKwh: weather.tomorrowKwh,
    cloudTomorrow: dates.find(d => d.date === next)?.cloud ?? null,
    tempTomorrow: temp ? { tempC: temp.tempC, kwh: temp.kwh } : null,
    day: look,
    told: state.told?.date === today ? state.told.ids : [],
  };
  return weatherLine(i, x.lang);
}

/**
 * The marks of this run and the messages that are due. They are kept before
 * the first one goes out, so none comes twice after a restart.
 */
export function weatherMessages(
  x: WeatherRunInput,
  send: (text: string) => void
): void {
  const { plan, now, zone, manual } = x;
  const raw = x.storage.getMeta(WEATHER_META);
  const noted = noteRun(readWeatherState(raw), x);
  const low = x.seen?.low ?? null;
  const zero = (x.sensor ?? []).findIndex(
    (c, k) => k < 96 && k < plan.rows.length && c - CELL_OFFSET_C < 0
  );
  const bat = mapBattery(manual);
  const due = ownMessages(
    {
      now,
      zone,
      weather: x.weather,
      state: noted,
      cellC: x.seen?.cellC ?? null,
      low:
        low === null
          ? null
          : {
              cellC: low.cellC,
              t: plan.rows[low.i]!.t,
              socPct: low.socPct,
            },
      zeroAt: zero < 0 ? null : plan.rows[zero]!.t,
      soc: plan.inp.soc,
      maxSocPct: x.config.battery.maxSoc * 100,
      manual,
      freeOut: dischargeLeastW(20, bat.packs) * bat.etaD >= bat.dischargeW,
      reservePct: x.reservePct,
      capKwh: x.config.battery.capKwh,
      panelsHeld: (plan.rows[0]?.p ?? 1) <= 0,
      sunSoFar: () => sunSoFar(x),
    },
    x.lang
  );
  const text = JSON.stringify(due.state);
  if (text !== raw && !(raw === null && text === '{"sent":{}}')) {
    x.storage.setMeta(WEATHER_META, text);
  }
  for (const m of due.send) send(m.text);
}
