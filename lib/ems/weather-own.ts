import type { WeatherNow } from '../solar/service';
import { mapChargeW, type ColdManual } from './cold';
import { localTime } from './planner';
import type { TextLang } from './text-lang';
import {
  belowZeroText,
  frostText,
  heatText,
  lessSunText,
  moreSunText,
  noWeatherText,
  sinceText,
  snowText,
  stormText,
} from './weather-text';

/**
 * 0.6.10: the messages about the weather that come by themselves (kind
 * "weather"): each at most once a day, two a day together, not between 22:00
 * and 07:00 (only a battery below zero may come then). What was sent is kept
 * before it is sent (`weather-run.ts`), so a restart never sends it twice.
 *
 * Pure: no Homey, no clock.
 */

export const WEATHER_DAY_MAX = 2;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** The forecast fails this long before anybody hears of it. */
const OUT_MS = HOUR;
/** A forecast of up to this old is still a fresh one. */
const FRESH_MS = 45 * 60_000;

export interface WeatherState {
  /** When each message was sent last (epoch ms). */
  sent: Record<string, number>;
  /** The last hour with snow (epoch ms). */
  snowAt?: number;
  /** The charge this morning's plan had per hour of its day (%). */
  morning?: { date: string; soc: Array<number | null> };
  /** The sentences the plan messages of a day had (`weather-plan.ts`). */
  told?: { date: string; ids: string[] };
  /** No answer from Open-Meteo: since when, and what was said about it. */
  out?: { since: number; from: number | null; step: number };
}

export function readWeatherState(raw: string | null): WeatherState {
  const none: WeatherState = { sent: {} };
  if (!raw) return none;
  try {
    const v = JSON.parse(raw) as Partial<WeatherState> | null;
    if (typeof v !== 'object' || v === null) return none;
    const num = (x: unknown): x is number =>
      typeof x === 'number' && Number.isFinite(x);
    const sent: Record<string, number> = {};
    if (typeof v.sent === 'object' && v.sent !== null) {
      for (const [k, t] of Object.entries(v.sent)) if (num(t)) sent[k] = t;
    }
    const m = v.morning;
    const o = v.out;
    const p = v.told;
    return {
      sent,
      ...(p && typeof p.date === 'string' && Array.isArray(p.ids)
        ? {
            told: {
              date: p.date,
              ids: p.ids.filter(x => typeof x === 'string'),
            },
          }
        : {}),
      ...(num(v.snowAt) ? { snowAt: v.snowAt } : {}),
      ...(m && typeof m.date === 'string' && Array.isArray(m.soc)
        ? {
            morning: {
              date: m.date,
              soc: m.soc.map(x => (num(x) ? x : null)),
            },
          }
        : {}),
      ...(o && num(o.since) && num(o.step)
        ? {
            out: {
              since: o.since,
              from: num(o.from) ? o.from : null,
              step: o.step,
            },
          }
        : {}),
    };
  } catch {
    return none;
  }
}

/** Where the outage of the forecast stands after this run. */
export function outageNow(
  out: WeatherState['out'],
  w: Pick<WeatherNow, 'forecast' | 'forecastAt' | 'planesSet'>
): WeatherState['out'] {
  const f = w.forecast;
  // Without roof planes the plan uses no forecast.
  if (w.planesSet === 0) return undefined;
  if (f?.failure) {
    if (f.failure.kind === 'location') return undefined;
    return out === undefined
      ? { since: f.failure.at, from: w.forecastAt, step: 0 }
      : { ...out, from: w.forecastAt ?? out.from };
  }
  // Right after a start nothing was asked yet: the outage may go on.
  return f?.okAt == null ? out : undefined;
}

export interface WeatherOwnInput {
  now: number;
  zone: string;
  weather: WeatherNow;
  state: WeatherState;
  /** The cell temperature now, and the coldest of the plan's next 24 hours. */
  cellC: number | null;
  low: { cellC: number; t: number; socPct: number } | null;
  /** When the plan expects it below zero for the first time (epoch ms). */
  zeroAt: number | null;
  soc: number | null;
  maxSocPct: number;
  manual: ColdManual;
  /** The cold never holds the discharging of this battery back. */
  freeOut: boolean;
  reservePct: number;
  capKwh: number;
  /** A price of zero or lower now: some inverters switch off then. */
  panelsHeld: boolean;
  /**
   * The sun of today until now (kWh); asked only when snow may lie on the
   * panels. Null: not known, or not measured well enough.
   */
  sunSoFar: () => { gotKwh: number; wantKwh: number } | null;
}

export interface OwnMessage {
  id: string;
  text: string;
}

const isSnow = (c: number | null): boolean =>
  c !== null && ((c >= 71 && c <= 77) || c === 85 || c === 86);
const isStorm = (c: number | null): boolean => c !== null && c >= 95 && c <= 99;

/** The last hour with snow up to now, from the weather of today. */
export function snowSeen(
  w: Pick<WeatherNow, 'hours'>,
  now: number,
  before: number | undefined
): number | undefined {
  let at = before;
  for (const h of w.hours) {
    if (h.t <= now && isSnow(h.code) && h.t > (at ?? 0)) at = h.t;
  }
  return at;
}

function belowZero(i: WeatherOwnInput, lang: TextLang): string | null {
  const now = i.cellC !== null && i.cellC < 0;
  const later = !now && i.zeroAt !== null && i.low !== null && i.low.cellC < 0;
  if (!now && !later) return null;
  const c = now ? i.cellC! : i.low!.cellC;
  const soc = now ? i.soc : i.low!.socPct;
  if (soc === null || c > -0.05) return null; // it would read as 0,0
  const { w } = mapChargeW(c, soc, i.manual);
  if (!(w > 0) || w >= i.manual.chargeW) return null;
  return belowZeroText(
    {
      cellC: c,
      hm: now ? null : localTime(i.zeroAt!, i.zone).hm,
      w,
      free: i.freeOut,
    },
    lang
  );
}

function storm(i: WeatherOwnInput, lang: TextLang): string | null {
  if (!(i.reservePct > 0) || i.soc === null) return null;
  const h = i.weather.hours.find(
    x => x.t >= i.now && x.t <= i.now + 12 * HOUR && isStorm(x.code)
  );
  return h === undefined
    ? null
    : stormText(
        {
          hm: localTime(h.t, i.zone).hm,
          reservePct: i.reservePct,
          reserveKwh: (i.reservePct / 100) * i.capKwh,
          soc: i.soc,
        },
        lang
      );
}

/** The step (1, 2) that is due with its text, or null. */
export function outageStep(
  i: Pick<WeatherOwnInput, 'now' | 'zone' | 'weather' | 'state'>,
  lang: TextLang
): { step: number; text: string } | null {
  const o = i.state.out;
  const f = i.weather.forecast?.failure;
  if (o === undefined || !f || o.from === null) return null;
  if (i.now - o.since < OUT_MS) return null;
  const age = i.now - o.from;
  const step = age > DAY ? 2 : age > FRESH_MS ? 1 : 0;
  // The last forecast is a little older than the outage: "over 24 hours" only
  // once the time in the message is that long ago as well.
  if (step === 2 && i.now - o.since < DAY) return null;
  if (step <= o.step) return null;
  const at = (ms: number): string => sinceText(ms, i.now, i.zone, lang);
  return {
    step,
    text: noWeatherText(
      {
        since: at(o.since),
        from: step === 2 ? null : at(o.from),
        error: f.kind !== 'network' && f.kind !== 'timeout',
      },
      lang
    ),
  };
}

function frost(i: WeatherOwnInput, lang: TextLang): string | null {
  const hour = Number(localTime(i.now, i.zone).hm.slice(0, 2));
  if (hour < 17 || i.low === null || i.cellC === null || i.soc === null)
    return null;
  // The night of tonight: until 09:00 tomorrow.
  const until = i.now + (24 - hour + 9) * HOUR;
  const temps = i.weather.hours
    .filter(h => h.t >= i.now && h.t < until && h.temp !== null)
    .map(h => h.temp!);
  if (temps.length < 8) return null;
  const out = Math.min(...temps);
  const { cellC, t, socPct } = i.low;
  if (Math.round(out * 10) >= 0 || cellC >= 10 || t > until) return null;
  // "Koelt af", "laadt dan trager": only when both are so.
  if (cellC > i.cellC - 1) return null;
  const w = mapChargeW(cellC, socPct, i.manual).w;
  const wNow = mapChargeW(i.cellC, i.soc, i.manual).w;
  if (w >= i.manual.chargeW || w > wNow) return null;
  return frostText({ outC: out, cellC, hm: localTime(t, i.zone).hm }, lang);
}

function snow(i: WeatherOwnInput, lang: TextLang): string | null {
  const L = localTime(i.now, i.zone);
  if (L.hm < '13:00' || L.hm >= '15:00' || !i.weather.allMeasured) return null;
  const s = i.state.snowAt;
  if (s === undefined || i.now - s > DAY) return null;
  const day = i.weather.days.find(d => d.date === L.date);
  if (day === undefined || day.tMax === null || day.tMax > 2) return null;
  // The panels held back: a full battery, or a price of zero or lower.
  if (i.panelsHeld || i.soc === null || i.soc >= i.maxSocPct - 1) return null;
  const clouds = i.weather.hours
    .filter(h => {
      const x = localTime(h.t, i.zone);
      return x.date === L.date && x.hm >= '09:00' && h.t <= i.now;
    })
    .map(h => h.cloud)
    .filter((x): x is number => x !== null);
  if (clouds.length < 3) return null;
  if (clouds.reduce((t, x) => t + x, 0) / clouds.length >= 50) return null;
  const sun = i.sunSoFar();
  if (sun === null || sun.wantKwh < 0.5) return null;
  if (sun.gotKwh >= 0.2 * sun.wantKwh) return null;
  return snowText({ hm: L.hm, ...sun }, lang);
}

function heat(i: WeatherOwnInput, lang: TextLang): string | null {
  const L = localTime(i.now, i.zone);
  const day = i.weather.days.find(d => d.date === L.date);
  if (day?.tMax == null || day.tMax < 30) return null;
  if (i.cellC === null || i.cellC < 45 || i.soc === null) return null;
  const { w, by } = mapChargeW(i.cellC, i.soc, i.manual);
  return by === 'cold' && w > 0
    ? heatText({ outC: day.tMax, cellC: i.cellC, w }, lang)
    : null;
}

/** The app counts with a ratio between these two (`nowcast.ts`). */
const RATIO_LO = 0.3;
const RATIO_HI = 1.5;

function sunHour(
  i: WeatherOwnInput,
  more: boolean,
  lang: TextLang
): string | null {
  const r = i.weather.ratio;
  if (r === null || (more ? r < 1.3 : r > 0.7)) return null;
  const pct = r * 100;
  return more
    ? moreSunText({ pct, edge: r >= RATIO_HI - 0.005 }, lang)
    : lessSunText({ pct, edge: r <= RATIO_LO + 0.005 }, lang);
}

/**
 * What is to be sent now, the most important first, and the state with it
 * in: keep that one before sending.
 */
export function ownMessages(
  i: WeatherOwnInput,
  lang: TextLang
): { send: OwnMessage[]; state: WeatherState } {
  const L = localTime(i.now, i.zone);
  const quiet = L.hm >= '22:00' || L.hm < '07:00';
  const sentToday = (id: string): boolean => {
    const t = i.state.sent[id];
    return t !== undefined && localTime(t, i.zone).date === L.date;
  };
  let left =
    WEATHER_DAY_MAX - Object.keys(i.state.sent).filter(sentToday).length;
  const send: OwnMessage[] = [];
  let state = i.state;
  const say = (id: string, make: () => string | null): void => {
    if (left <= 0 || sentToday(id)) return;
    const text = make();
    if (text === null) return;
    left -= 1;
    send.push({ id, text });
    state = { ...state, sent: { ...state.sent, [id]: i.now } };
  };
  // Not at 20:00 "it will" and at 00:05 "it is": a whole day in between.
  const zero = i.state.sent.accu_onder_nul;
  if (zero === undefined || i.now - zero >= DAY) {
    say('accu_onder_nul', () => belowZero(i, lang));
  }
  if (quiet) return { send, state };
  say('onweer', () => storm(i, lang));
  const out = outageStep(i, lang);
  if (out !== null) {
    say('geen_weerbericht', () => out.text);
    if (state.sent.geen_weerbericht === i.now) {
      state = { ...state, out: { ...state.out!, step: out.step } };
    }
  }
  // Below zero says it all already.
  const zeroSaid = state.sent.accu_onder_nul;
  if (zeroSaid === undefined || i.now - zeroSaid >= DAY) {
    say('vorstnacht', () => frost(i, lang));
  }
  say('sneeuw', () => snow(i, lang));
  say('hitte', () => heat(i, lang));
  say('zon_valt_tegen', () => sunHour(i, false, lang));
  say('zon_meevaller', () => sunHour(i, true, lang));
  return { send, state };
}
