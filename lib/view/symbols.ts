import {
  pricesAt,
  type PriceDay,
  type PriceSummary,
} from '../ems/price-summary';
import { localDate, nextLocalDayStart } from '../db/time';
import type { SolarStatus } from '../solar/service';
import { DARK_BELOW_DEG, sunElevation } from '../solar/sun';

/**
 * 0.5.0: which symbol fits the data, for the settings page and
 * the widgets alike, so both show the same step for the same numbers. The
 * drawings themselves are in `settings/symbols.js` (plain JavaScript, one
 * set for the page and the widgets); here only the choice: the sun in four
 * steps, the price in five, the weather as one of eight drawings and what
 * the battery does. Pure: no Homey, no clock; garbage in gives null.
 */

/** Sun of a day against a good day of its month: < ¼ little, < ½ some, < 80 % good, else plenty. */
export const SUN_STEPS: readonly number[] = [0.25, 0.5, 0.8];
/**
 * A month needs this many days with a number, else the whole look back of
 * the solar forecast (35 days) is the measure (owner, 17-12: else a
 * December day is always "little").
 */
export const SUN_MIN_DAYS = 3;
/** A "good day" of less than this (kWh) is no measure: a month of dark days. */
export const SUN_MIN_GOOD_KWH = 0.05;
/**
 * A day whose prices differ less than this (€/kWh) is "average" all day:
 * which quarter you pick then hardly matters (3 cents is about the loss of
 * storing a kWh at these prices).
 */
export const PRICE_FLAT_EUR = 0.03;

export type SunLevel = 1 | 2 | 3 | 4;
export type PriceLevel = 1 | 2 | 3 | 4 | 5;
export type WeatherKind =
  'clear' | 'partly' | 'cloudy' | 'fog' | 'rain' | 'snow' | 'storm' | 'night';
/**
 * What the battery does, as the colours of the page; 0.5.0:
 * `sell` = a sale to the grid (strategy trade), purple as a discharge.
 */
export type ActKind = 'self' | 'charge' | 'hold' | 'res' | 'dis' | 'sell';

export interface SunStep {
  step: SunLevel;
  /** The good day it is measured against (kWh). */
  good: number;
  /** The day as a share of that good day (%, whole). */
  pct: number;
}

export interface PriceStep {
  step: PriceLevel;
  /** The day differs less than PRICE_FLAT_EUR: "average" whatever the place. */
  flat: boolean;
}

const num = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;
const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/**
 * The sun of a day (kWh) in four steps against the best day of its month in
 * the look back of the solar forecast (measured, else forecast), or of the
 * whole look back when the month has fewer than SUN_MIN_DAYS days. Null
 * without numbers.
 */
export function sunStep(
  kwh: unknown,
  list: unknown,
  date: unknown
): SunStep | null {
  const k = num(kwh);
  if (k === null || k < 0 || !Array.isArray(list)) return null;
  const val = (d: unknown): number | null => {
    if (!isObj(d)) return null;
    const v = num(d.meas) ?? num(d.pred);
    return v !== null && v >= 0 ? v : null;
  };
  const all = list.filter(d => val(d) !== null) as Array<
    Record<string, unknown>
  >;
  const month = typeof date === 'string' ? date.slice(0, 7) : '';
  const mine = all.filter(d => String(d.date).slice(0, 7) === month);
  const good = (mine.length >= SUN_MIN_DAYS ? mine : all).reduce(
    (m, d) => Math.max(m, val(d)!),
    0
  );
  if (!(good > SUN_MIN_GOOD_KWH)) return null;
  const pct = k / good;
  let step = SUN_STEPS.length + 1;
  for (let i = 0; i < SUN_STEPS.length; i++) {
    if (pct < SUN_STEPS[i]!) {
      step = i + 1;
      break;
    }
  }
  return { step: step as SunLevel, good, pct: Math.round(pct * 100) };
}

/**
 * The price of a quarter in five steps by its place in the day (rank 1 =
 * cheapest of `of`), in fifths; "average" when the day hardly differs.
 */
export function priceStep(now: unknown, day: unknown): PriceStep | null {
  if (!isObj(now)) return null;
  const rank = num(now.rank);
  const of = num(now.of);
  if (rank === null || of === null || of < 1) return null;
  if (isObj(day)) {
    const lo = num(day.min);
    const hi = num(day.max);
    if (lo !== null && hi !== null && hi - lo < PRICE_FLAT_EUR) {
      return { step: 3, flat: true };
    }
  }
  const k = Math.floor(((rank - 1) / of) * 5);
  return { step: Math.max(1, Math.min(5, k + 1)) as PriceLevel, flat: false };
}

/**
 * 0.5.4: the step of every quarter of a day within that day, by the rule
 * of `priceStep` (rank 1 = cheapest, an equal price shares its rank), for
 * the price bars in the five colours of the coin (tab Prijzen en kosten,
 * widget Stroomprijs; the page has a copy, `pqSteps`, kept equal by
 * test/settings/price-ruler-page.test.ts). Null for a flat day (less than
 * PRICE_FLAT_EUR between cheapest and dearest: every quarter "average",
 * grey) and for garbage.
 */
export function dayPriceSteps(list: unknown): PriceLevel[] | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const q: number[] = [];
  for (const v of list as unknown[]) {
    const x = num(v);
    if (x === null) return null;
    q.push(x);
  }
  const sorted = [...q].sort((a, b) => a - b);
  if (sorted[sorted.length - 1]! - sorted[0]! < PRICE_FLAT_EUR) return null;
  // Rank = 1 + the number of cheaper quarters (the first index of p).
  const below = (p: number): number => {
    let a = 0;
    let b = sorted.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if (sorted[m]! < p) a = m + 1;
      else b = m;
    }
    return a;
  };
  return q.map(
    p => priceStep({ rank: 1 + below(p), of: q.length }, null)!.step
  );
}

/** The day of the prices that holds this moment, else the first one. */
export function priceDayAt(
  prices: PriceSummary | null | undefined,
  nowMs: number
): PriceDay | null {
  const days = Array.isArray(prices?.days) ? prices.days : [];
  const len = (num(prices?.intervalMin) || 15) * 60_000;
  for (const d of days) {
    if (
      isObj(d) &&
      num(d.start) !== null &&
      Array.isArray(d.q) &&
      nowMs >= d.start &&
      nowMs < d.start + d.q.length * len
    ) {
      return d;
    }
  }
  const first = days[0];
  return isObj(first) ? first : null;
}

/**
 * Open-Meteo's weather code (WMO) as one of eight drawings; a clear or half
 * clouded sky at night is the night. Null for a code it does not know.
 */
export function weatherKind(code: unknown, night = false): WeatherKind | null {
  const c = num(code);
  if (c === null) return null;
  let k: WeatherKind | null = null;
  if (c === 0 || c === 1) k = 'clear';
  else if (c === 2) k = 'partly';
  else if (c === 3) k = 'cloudy';
  else if (c === 45 || c === 48) k = 'fog';
  else if ((c >= 51 && c <= 67) || (c >= 80 && c <= 82)) k = 'rain';
  else if ((c >= 71 && c <= 77) || c === 85 || c === 86) k = 'snow';
  else if (c >= 95 && c <= 99) k = 'storm';
  if (night && (k === 'clear' || k === 'partly')) k = 'night';
  return k;
}

/**
 * Night: the sun below the height where panels give nothing (`sun.ts`) at
 * this moment and place. Unknown place: not night.
 */
export function isNight(lat: unknown, lon: unknown, ms: number): boolean {
  const a = num(lat);
  const o = num(lon);
  if (a === null || o === null || !Number.isFinite(ms)) return false;
  return sunElevation(a, o, ms / 1000) < DARK_BELOW_DEG;
}

/**
 * What the battery does for a plan code (SELF, HOLD, G2400, D800): a hold
 * at most 3 % above the backup reserve is "the reserve". The same rule as
 * the page (`actKind`) and the widgets (`actCode`). 0.5.0: `sale`
 * = the plan sells to the grid there (`PlanRow.tr`): a `D<watt>` is then
 * `sell`, not a discharge of the weekly schedule.
 */
export function actionKind(
  code: unknown,
  soc: unknown,
  res: unknown,
  sale = false
): ActKind {
  const a = typeof code === 'string' ? code : '';
  if (/^G\d+$/.test(a)) return 'charge';
  if (/^D\d+$/.test(a)) return sale === true ? 'sell' : 'dis';
  if (a === 'SELF') return 'self';
  const s = num(soc);
  const r = num(res);
  if (s !== null && r !== null && s <= r + 3) return 'res';
  return 'hold';
}

/** Today or tomorrow: its sun and weather, each with its step. */
export interface DaySymbols {
  date: string;
  /** The sun the forecast expects that day (all planes, kWh), or null. */
  sunKwh: number | null;
  sun: SunStep | null;
  /** The weather code of the day (08–18 h) and its drawing (no night). */
  code: number | null;
  weather: WeatherKind | null;
}

export interface ViewSymbols {
  /** Today and tomorrow, in Homey's time zone. */
  days: DaySymbols[];
  /** The price of the quarter that runs now. */
  price:
    | (PriceStep & {
        /** The day's average and its spread (max − min), €/kWh. */
        avg: number | null;
        spread: number | null;
      })
    | null;
  /** The weather of the current hour; the night when the sun is down. */
  weatherNow: WeatherKind | null;
}

export interface SymbolsInput {
  solar: SolarStatus | null | undefined;
  prices: PriceSummary | null | undefined;
  nowMs: number;
  timeZone: string;
}

const r2 = (x: number): number => Math.round(x * 100) / 100;
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;

/** The steps the page and the widgets show for today, tomorrow and now. */
export function viewSymbols(i: SymbolsInput): ViewSymbols {
  const nowS = Math.floor(i.nowMs / 1000);
  const dates = [
    localDate(nowS, i.timeZone),
    localDate(nextLocalDayStart(nowS, i.timeZone), i.timeZone),
  ];
  const solar = isObj(i.solar) ? i.solar : null;
  const planes = Array.isArray(solar?.planes) ? solar.planes : [];
  const list = solar?.backtest?.list ?? null;
  const wDays = Array.isArray(solar?.weather?.days) ? solar.weather.days : [];
  const days = dates.map((date, k): DaySymbols => {
    let kwh: number | null = null;
    for (const p of planes) {
      const v = isObj(p) ? num(k === 0 ? p.todayKwh : p.tomorrowKwh) : null;
      if (v !== null) kwh = (kwh ?? 0) + v;
    }
    const wd = wDays.find(d => isObj(d) && d.date === date);
    const code = wd ? num(wd.code) : null;
    return {
      date,
      sunKwh: kwh === null ? null : r2(kwh),
      sun: sunStep(kwh, list, date),
      code,
      weather: weatherKind(code),
    };
  });
  const p = pricesAt(i.prices, i.nowMs, i.timeZone); // 0.6.9: as it is now
  const day = priceDayAt(p, i.nowMs);
  const step = priceStep(p?.now, day);
  const lo = num(day?.min);
  const hi = num(day?.max);
  const hours = Array.isArray(solar?.weather?.hours) ? solar.weather.hours : [];
  const hour = hours.find(
    h =>
      isObj(h) &&
      num(h.t) !== null &&
      h.t <= i.nowMs &&
      i.nowMs < h.t + 3_600_000
  );
  const loc = solar?.location ?? null;
  return {
    days,
    price:
      step === null
        ? null
        : {
            ...step,
            avg: num(day?.avg),
            spread: lo !== null && hi !== null ? r4(hi - lo) : null,
          },
    weatherNow: hour
      ? weatherKind(hour.code, isNight(loc?.lat, loc?.lon, i.nowMs))
      : null,
  };
}

// --- 0.5.0 (D3b): more places ------------------------------------------

/** The languages of the widgets (`WidgetLang`). */
export type SymbolLang = 'nl' | 'en';

/**
 * The word next to a sun, price or weather symbol, for the widgets; the
 * settings page has the same words in `locales/*.json` (`settings.symbols`),
 * a test keeps both the same.
 */
export const SYMBOL_WORDS: Readonly<
  Record<
    SymbolLang,
    {
      sun: readonly string[];
      price: readonly string[];
      wx: Readonly<Record<WeatherKind, string>>;
    }
  >
> = {
  nl: {
    sun: ['weinig', 'matig', 'goed', 'volop'],
    price: ['heel goedkoop', 'goedkoop', 'gemiddeld', 'duur', 'heel duur'],
    wx: {
      clear: 'helder',
      partly: 'half bewolkt',
      cloudy: 'bewolkt',
      fog: 'mist',
      rain: 'regen',
      snow: 'sneeuw',
      storm: 'onweer',
      night: 'nacht (helder)',
    },
  },
  en: {
    sun: ['little', 'some', 'good', 'plenty'],
    price: ['very cheap', 'cheap', 'average', 'expensive', 'very expensive'],
    wx: {
      clear: 'clear',
      partly: 'partly cloudy',
      cloudy: 'cloudy',
      fog: 'fog',
      rain: 'rain',
      snow: 'snow',
      storm: 'thunderstorm',
      night: 'night (clear)',
    },
  },
};

/** The word of a step (sun 1–4, price 1–5) or weather kind; null when unknown. */
export function symbolWord(
  kind: 'sun' | 'price' | 'wx',
  value: unknown,
  lang?: SymbolLang
): string | null {
  const w = SYMBOL_WORDS[lang === 'en' ? 'en' : 'nl'];
  if (kind === 'wx') {
    return typeof value === 'string' && Object.hasOwn(w.wx, value)
      ? w.wx[value as WeatherKind]
      : null;
  }
  const list = kind === 'sun' ? w.sun : w.price;
  return typeof value === 'number' && Number.isInteger(value)
    ? (list[value - 1] ?? null)
    : null;
}

/** Every day and hour of the weather forecast as its drawing. */
export interface WeatherSymbols {
  days: Array<{ date: string; kind: WeatherKind | null }>;
  hours: Array<{ t: number; kind: WeatherKind | null }>;
}

/**
 * The drawing of each day (its weather of 08–18 h, never the night) and
 * each hour of the forecast (Open-Meteo, at most 3 days and 48 hours) for
 * tab Zon en weer; an hour whose time is after dark at the place of the
 * forecast is the night. Garbage is left out.
 */
export function weatherSymbols(
  solar: SolarStatus | null | undefined
): WeatherSymbols {
  const s = isObj(solar) ? solar : null;
  const w = isObj(s?.weather) ? s.weather : null;
  const loc = isObj(s?.location) ? s.location : null;
  const days: WeatherSymbols['days'] = [];
  for (const d of Array.isArray(w?.days) ? w.days : []) {
    if (!isObj(d) || typeof d.date !== 'string') continue;
    days.push({ date: d.date, kind: weatherKind(d.code) });
  }
  const hours: WeatherSymbols['hours'] = [];
  for (const h of Array.isArray(w?.hours) ? w.hours : []) {
    const t = isObj(h) ? num(h.t) : null;
    if (t === null) continue;
    hours.push({
      t,
      kind: weatherKind(h.code, isNight(loc?.lat, loc?.lon, t)),
    });
  }
  return { days, hours };
}

/** What GET /ems/shadow sends the settings page: the steps and the weather. */
export interface PageSymbols extends ViewSymbols {
  weather: WeatherSymbols;
}

export function pageSymbols(i: SymbolsInput): PageSymbols {
  return { ...viewSymbols(i), weather: weatherSymbols(i.solar) };
}

// --- how dear a whole day is -----------------------------------

/**
 * A day's average price is compared with the average of every day in the
 * four weeks up to and including that day: every weekday counts four times
 * and a winter day is measured against other winter days.
 */
export const PRICE_DAY_WINDOW = 28;
/** Fewer days with a price in those four weeks: no step (a week at least). */
export const PRICE_DAY_MIN_DAYS = 7;
/**
 * A day counts when at least this share of 24 hours has a price (21.6 h):
 * an average without the evening peak would mislead. A whole day of summer
 * time (23 h, 92 quarters) or winter time (25 h, 100) counts.
 */
export const PRICE_DAY_MIN_SHARE = 0.9;
/**
 * The page lists days this far back (the costs per day: the last 14 days
 * evaluated, up to yesterday); older days are only compared with.
 */
export const PRICE_DAY_SHOWN_DAYS = 16;

export interface PriceDayStep extends PriceStep {
  date: string;
  /** The day's average price (€/kWh, with the user's formula). */
  avg: number;
  /** The days with a price it was compared with (itself included). */
  days: number;
  /** Dearest minus cheapest day average of those days (€/kWh). */
  spread: number;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A local date ("2026-12-17") moved by whole days; null for garbage. */
function shiftDate(date: string, days: number): string | null {
  if (!DATE_RE.test(date)) return null;
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

/**
 * The average of a day's prices, one per slot of `slotMin` minutes (null =
 * no price); null when less than PRICE_DAY_MIN_SHARE of 24 hours has one.
 * Negative prices count as they are.
 */
export function dayAverage(list: unknown, slotMin = 15): number | null {
  if (!Array.isArray(list) || !(slotMin > 0)) return null;
  let sum = 0;
  let n = 0;
  for (const v of list as unknown[]) {
    const x = num(v);
    if (x === null) continue;
    sum += x;
    n++;
  }
  if (n === 0 || n * slotMin < PRICE_DAY_MIN_SHARE * 24 * 60) return null;
  return r4(sum / n);
}

/**
 * The step of one day: the place of its average among the averages of the
 * PRICE_DAY_WINDOW days up to and including `windowEnd` (default: the day
 * itself, owner, 18-12: priceDays passes ONE shared end for all listed
 * days, so equal averages get the same word), in fifths (the rule of the
 * quarter step, `priceStep`); "average" when those days differ less than
 * PRICE_FLAT_EUR; null without its own average or with fewer than
 * PRICE_DAY_MIN_DAYS days. Days missing in between simply do not count.
 */
export function priceDayStep(
  date: string,
  averages: ReadonlyMap<string, number>,
  windowEnd: string = date
): PriceDayStep | null {
  const avg = averages.get(date);
  const end = DATE_RE.test(windowEnd) ? windowEnd : date;
  const first = shiftDate(end, 1 - PRICE_DAY_WINDOW);
  if (avg === undefined || !Number.isFinite(avg) || first === null) return null;
  const win: number[] = [];
  for (const [d, v] of averages) {
    if (DATE_RE.test(d) && d >= first && d <= end && Number.isFinite(v)) {
      win.push(v);
    }
  }
  // A listed day outside the shared window is still measured against it.
  if (date < first || date > end) win.push(avg);
  if (win.length < PRICE_DAY_MIN_DAYS) return null;
  const spread = r4(Math.max(...win) - Math.min(...win));
  const base = { date, avg, days: win.length, spread };
  if (spread < PRICE_FLAT_EUR) return { step: 3, flat: true, ...base };
  const rank = 1 + win.filter(x => x < avg).length;
  return { ...priceStep({ rank, of: win.length }, null)!, ...base };
}

export interface PriceDaysInput {
  /**
   * The import prices per quarter the app kept, per local date
   * (`keptPrices`, price-log.ts).
   */
  kept?: ReadonlyMap<string, ReadonlyArray<number | null>> | null;
  /**
   * Today and tomorrow as the page shows them (`PriceSummary`): their
   * average wins over a kept row of the same date.
   */
  prices?: PriceSummary | null;
  /** Only dates from this one on get a step; older ones are compared with. */
  from?: string;
}

/**
 * How dear each day is against the four weeks up to it, for tab Prijzen en
 * kosten (today, tomorrow when known, the costs per day), tab Plan and the
 * row Vandaag on Overzicht; oldest first. The same five steps and words as
 * the price of a quarter, which is measured within its own day instead.
 */
export function priceDays(i: PriceDaysInput): PriceDayStep[] {
  const avgs = new Map<string, number>();
  if (i.kept instanceof Map) {
    for (const [date, list] of i.kept) {
      const a = typeof date === 'string' ? dayAverage(list) : null;
      if (a !== null && DATE_RE.test(date)) avgs.set(date, a);
    }
  }
  const p = isObj(i.prices) ? i.prices : null;
  const slot = num(p?.intervalMin) || 15;
  for (const d of Array.isArray(p?.days) ? p.days : []) {
    if (!isObj(d) || typeof d.date !== 'string' || !DATE_RE.test(d.date)) {
      continue;
    }
    // A whole day only (Homey Energie gives whole days); its own average,
    // as the table of tab Prijzen en kosten shows it.
    const whole = dayAverage(d.q, slot);
    if (whole === null) continue;
    avgs.set(d.date, num(d.avg) ?? whole);
  }
  const from = typeof i.from === 'string' ? i.from : '';
  // Owner, 18-12: one shared window for every listed day, the four
  // weeks up to the newest day with prices.
  const dates = [...avgs.keys()].sort();
  const newest = dates[dates.length - 1] ?? '';
  return dates
    .filter(d => d >= from)
    .map(d => priceDayStep(d, avgs, newest))
    .filter((s): s is PriceDayStep => s !== null);
}
