import { localTimestamp } from '../db/time';
import { slotPrices, type PriceSummary } from '../ems/price-summary';
import { dayAverage } from './symbols';

/**
 * 0.5.4 (idea 5, "Prijsliniaal"): can the battery earn anything on a day?
 * The difference between the cheapest and the dearest block of a day (as
 * long as the battery needs to charge), set against two marks from the
 * user's own settings:
 *  1. "laden loont": the loss of charging and discharging earned back,
 *     cheap price × (1 / round trip − 1);
 *  2. "de accu levert geld op": the stand-by as well, its own use all
 *     day at the day's average price, spread over the kWh it gives a day.
 * Blocks, not single quarters (judge): one dear quarter makes a day
 * look better than the battery can use. For tab Prijzen en kosten (today,
 * tomorrow and the days before, against what the meter said), the row
 * Vandaag on Overzicht and the band of "Wat kostte een kWh?". Pure: no
 * Homey, no clock; garbage in gives null.
 */

/** The block is at least this long (h): shorter looks too rosy. */
export const RULER_MIN_H = 1;
export const RULER_MAX_H = 8;
/** Days before today with a block spread (the costs per day: 14). */
export const RULER_BACK_DAYS = 14;
/** A day the battery gave less than this (kWh at its socket) it stood still. */
export const RULER_WORK_KWH = 0.5;
/** Fewer working days than this: a full battery a day counts. */
export const RULER_MIN_DAYS = 3;
/** The meter within half a cent of "no battery": the same. */
export const RULER_SAME_EUR = 0.005;
/**
 * 0.5.5 (screenshot 18-12: marks at 5,5 and 11,2 ct, dots at 6,3 and
 * 8,6 ct on a scale up to 30 ct): the scale of today and tomorrow ends
 * just above mark 2 × 1,25 and every dot + 2 ct, never below 5 ct.
 */
export const RULER_AXIS_MARK = 1.25;
export const RULER_AXIS_PAD_CT = 2;
export const RULER_AXIS_MIN_CT = 5;
/** 0.5.5: a measured round trip outside this (%) is not believed. */
export const RULER_RTE_MIN_PCT = 50;
/** 0.5.5: a measured stand-by of this or more (W) is not believed. */
export const RULER_REST_MAX_W = 1000;

export type RulerZone = 0 | 1 | 2;
export type RulerMeter = 'cheaper' | 'dearer' | 'same';

/** The battery as the plan counts it (`plannerConfig(values).battery`). */
export interface RulerBattery {
  capKwh: number;
  /** Fractions. */
  minSoc: number;
  maxSoc: number;
  /** Charging power (kW, AC). */
  pChgKw: number;
  etaC: number;
  etaD: number;
  /** Stand-by (W). */
  ownW: number;
}

export interface BlockSpread {
  /** Mean price of the cheapest and of the dearest block (€/kWh). */
  lo: number;
  hi: number;
  /** The first slot of each. */
  loK: number;
  hiK: number;
}

export interface RulerDay {
  date: string;
  lo: number;
  hi: number;
  /** hi − lo (€/kWh). */
  gap: number;
  /** Local start of the cheapest and dearest block ("03:00"), or null. */
  loAt: string | null;
  hiAt: string | null;
  /** 0 below mark 1, 1 up to mark 2, 2 from mark 2 on. */
  zone: RulerZone;
  /** Days before today: the meter against "no battery"; null = no meter. */
  meter: RulerMeter | null;
}

export interface PriceRuler {
  /** The block (h): what the battery needs to charge `shiftKwh`. */
  hours: number;
  /** Round trip and stand-by of the settings. */
  rtePct: number;
  ownW: number;
  /** kWh the battery gives a day, and where that number comes from. */
  shiftKwh: number;
  shiftBy: 'measured' | 'full';
  /** Working days the median was taken of (0 for a full battery). */
  shiftDays: number;
  /** The cheap price mark 1 is worked out at, and the day average (€/kWh). */
  atPrice: number;
  avgPrice: number;
  /** Mark 1 and mark 2 (€/kWh). */
  loss: number;
  back: number;
  today: RulerDay | null;
  tomorrow: RulerDay | null;
  /** Up to RULER_BACK_DAYS days before today, oldest first. */
  past: RulerDay[];
  /**
   * 0.5.5: where `rtePct` and `ownW` come from: what the app measured at
   * the battery's socket (tab Accu) or the settings (tab Instellingen).
   */
  rteBy: RulerBy;
  ownBy: RulerBy;
  /** 0.5.5: the scale of today and tomorrow (ct); null without either. */
  axis: RulerAxis | null;
}

/** 0.5.5: measured at the battery's socket, or the user's settings. */
export type RulerBy = 'measured' | 'settings';

/** 0.5.5: the end of a scale and the step of its ticks, in cents. */
export interface RulerAxis {
  max: number;
  step: number;
}

/**
 * 0.5.5: what the app measured of the battery itself, as tab Accu shows
 * it: there and back without the stand-by (`efficiencyView`, %) and the
 * stand-by at its socket while standing still (`measuredRestW`, W). A
 * missing or odd number: the settings instead.
 */
export interface RulerMeasured {
  rtePct?: number | null;
  restW?: number | null;
}

export interface RulerInput {
  /** Today and tomorrow as Homey Energie gives them. */
  prices: PriceSummary | null | undefined;
  /** The import prices per quarter the app kept, per local date. */
  kept: ReadonlyMap<string, ReadonlyArray<number | null>> | null | undefined;
  battery: RulerBattery;
  /** The evaluated days (EvalDay rows, newest first). */
  days: readonly unknown[];
  /** The local date of today ("2026-12-18"). */
  today: string;
  timeZone: string;
  /** 0.5.5: measured efficiency and stand-by; null = the settings. */
  measured?: RulerMeasured | null;
}

const num = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;
const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function shiftDate(date: string, days: number): string | null {
  if (!DATE_RE.test(date)) return null;
  const ms = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + days * 86_400_000).toISOString().slice(0, 10);
}

function median(list: readonly number[]): number {
  const s = [...list].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * The cheapest and the dearest run of `slots` slots in a row, by their
 * mean; a run with a slot without a price does not count. The first one
 * wins a tie. Null without such a run.
 */
export function blockSpread(list: unknown, slots: number): BlockSpread | null {
  if (!Array.isArray(list) || !Number.isInteger(slots) || slots < 1) {
    return null;
  }
  let lo = Infinity;
  let hi = -Infinity;
  let loK = -1;
  let hiK = -1;
  for (let k = 0; k + slots <= list.length; k++) {
    let sum = 0;
    let ok = true;
    for (let j = k; j < k + slots; j++) {
      const v = num(list[j]);
      if (v === null) {
        ok = false;
        break;
      }
      sum += v;
    }
    if (!ok) continue;
    const m = sum / slots;
    if (m < lo - 1e-12) {
      lo = m;
      loK = k;
    }
    if (m > hi + 1e-12) {
      hi = m;
      hiK = k;
    }
  }
  return loK < 0 ? null : { lo: r4(lo), hi: r4(hi), loK, hiK };
}

/** Where a difference (€/kWh) falls against the two marks. */
export function rulerZone(gap: number, loss: number, back: number): RulerZone {
  if (gap < loss - 1e-9) return 0;
  return gap < back - 1e-9 ? 1 : 2;
}

/**
 * kWh the battery gives a day: the middle of the days it worked (the
 * evaluated days, `store.outKwh`), at most a full battery; with fewer
 * than RULER_MIN_DAYS such days a full battery.
 */
export function rulerShift(
  days: readonly unknown[],
  full: number
): { kwh: number; by: 'measured' | 'full'; n: number } {
  const out: number[] = [];
  for (const d of Array.isArray(days) ? days.slice(0, RULER_BACK_DAYS) : []) {
    const v = isObj(d) && isObj(d.store) ? num(d.store.outKwh) : null;
    if (v !== null && v >= RULER_WORK_KWH) out.push(v);
  }
  if (out.length < RULER_MIN_DAYS) return { kwh: full, by: 'full', n: 0 };
  return { kwh: Math.min(full, median(out)), by: 'measured', n: out.length };
}

/** The meter of an evaluated day against "no battery", or null. */
function meterOf(d: unknown): RulerMeter | null {
  if (!isObj(d) || !isObj(d.measured) || !isObj(d.none)) return null;
  const me = num(d.measured.net);
  const none = num(d.none.cost);
  if (me === null || none === null) return null;
  if (me < none - RULER_SAME_EUR) return 'cheaper';
  return me > none + RULER_SAME_EUR ? 'dearer' : 'same';
}

interface DayCut {
  date: string;
  avg: number;
  spread: BlockSpread;
  loAt: string | null;
  hiAt: string | null;
}

/** A whole day's block spread; null for a part of a day or garbage. */
function cutDay(
  date: string,
  list: unknown,
  slotMin: number,
  hours: number,
  startMs: number | null,
  timeZone: string
): DayCut | null {
  const avg = dayAverage(list, slotMin);
  if (avg === null) return null;
  const slots = Math.max(1, Math.round((hours * 60) / slotMin));
  const spread = blockSpread(list, slots);
  if (spread === null) return null;
  const at = (k: number): string | null =>
    startMs === null
      ? null
      : localTimestamp(
          Math.floor((startMs + k * slotMin * 60_000) / 1000),
          timeZone
        ).slice(11, 16);
  return {
    date,
    avg,
    spread,
    loAt: at(spread.loK),
    hiAt: at(spread.hiK),
  };
}

/**
 * 0.5.5: the end of the scale of today and tomorrow (ct): a round number
 * just above mark 2 × RULER_AXIS_MARK and every dot + RULER_AXIS_PAD_CT,
 * in steps of 5 (10, 20 or 50 for a day with a wide difference). `back`
 * and `gaps` in €/kWh, as the ruler; what is not a number is skipped.
 */
export function rulerAxis(back: unknown, gaps: readonly unknown[]): RulerAxis {
  let top = RULER_AXIS_MIN_CT;
  const b = num(back);
  if (b !== null) top = Math.max(top, b * 100 * RULER_AXIS_MARK);
  for (const g of Array.isArray(gaps) ? gaps : []) {
    const v = num(g);
    if (v !== null) top = Math.max(top, v * 100 + RULER_AXIS_PAD_CT);
  }
  const step = top <= 20 ? 5 : top <= 40 ? 10 : top <= 100 ? 20 : 50;
  return { max: Math.ceil(top / step - 1e-9) * step, step };
}

/**
 * 0.5.5: the round trip and the stand-by the ruler reckons with: measured
 * at the battery's socket when the app has them (tab Accu, "Eigen meting
 * blijft leidend", the maker, 18-12), else the settings. A measured round trip
 * counts the same each way (as `efficiencyView`): η = √ round trip.
 */
export function rulerOwn(
  settings: { etaC: number; etaD: number; ownW: number },
  measured: unknown
): {
  rte: number;
  etaD: number;
  ownW: number;
  rteBy: RulerBy;
  ownBy: RulerBy;
} {
  const m = isObj(measured) ? measured : {};
  const rtePct = num(m.rtePct);
  const restW = num(m.restW);
  const rteOk = rtePct !== null && rtePct >= RULER_RTE_MIN_PCT && rtePct <= 100;
  const ownOk = restW !== null && restW > 0 && restW < RULER_REST_MAX_W;
  return {
    rte: rteOk ? rtePct / 100 : settings.etaC * settings.etaD,
    etaD: rteOk ? Math.sqrt(rtePct / 100) : settings.etaD,
    ownW: ownOk ? restW : settings.ownW,
    rteBy: rteOk ? 'measured' : 'settings',
    ownBy: ownOk ? 'measured' : 'settings',
  };
}

/**
 * The ruler: the block, the two marks and where today, tomorrow and the
 * days before fall. The marks are worked out once, at the cheap price and
 * the average of the days shown (today and tomorrow, else the days
 * before), so every dot is measured against the marks drawn. Null without
 * a usable battery or without a whole day of prices.
 */
export function priceRuler(i: RulerInput): PriceRuler | null {
  const b = isObj(i?.battery) ? i.battery : null;
  if (b === null) return null;
  const cap = num(b.capKwh);
  const minSoc = num(b.minSoc);
  const maxSoc = num(b.maxSoc);
  const kw = num(b.pChgKw);
  const etaC = num(b.etaC);
  const etaD = num(b.etaD);
  const ownW = num(b.ownW);
  if (
    cap === null ||
    minSoc === null ||
    maxSoc === null ||
    kw === null ||
    etaC === null ||
    etaD === null ||
    ownW === null ||
    !(cap > 0 && kw > 0 && maxSoc > minSoc && ownW >= 0) ||
    !(etaC > 0 && etaC <= 1 && etaD > 0 && etaD <= 1)
  ) {
    return null;
  }
  if (typeof i.today !== 'string' || !DATE_RE.test(i.today)) return null;
  // 0.5.5: measured when the app has it (tab Accu), else the settings.
  const own = rulerOwn({ etaC, etaD, ownW }, i.measured);
  const rte = own.rte;
  const full = cap * (maxSoc - minSoc) * own.etaD;
  const shift = rulerShift(Array.isArray(i.days) ? i.days : [], full);
  if (!(shift.kwh > 0)) return null;
  const raw = shift.kwh / rte / kw;
  const hours = Math.min(
    RULER_MAX_H,
    Math.max(RULER_MIN_H, Math.round(raw * 2) / 2)
  );
  const zone = typeof i.timeZone === 'string' ? i.timeZone : 'UTC';
  const tomorrowDate = shiftDate(i.today, 1);
  const firstPast = shiftDate(i.today, -RULER_BACK_DAYS)!;
  const kept = i.kept instanceof Map ? i.kept : null;

  // Today and tomorrow: Homey Energie's prices first, a kept row else.
  const p = isObj(i.prices) ? i.prices : null;
  const slot = num(p?.intervalMin) || 15;
  const shown = new Map<string, DayCut>();
  for (const d of Array.isArray(p?.days) ? p.days : []) {
    if (!isObj(d) || (d.date !== i.today && d.date !== tomorrowDate)) continue;
    // 0.7.0: by slot: behind an hour without a price every block stood an hour
    // too early, and it could lie across that hour.
    const list = slotPrices(d);
    const cut = cutDay(d.date, list, slot, hours, num(d.start), zone);
    if (cut !== null) shown.set(d.date, cut);
  }
  if (!shown.has(i.today) && kept?.has(i.today)) {
    const cut = cutDay(i.today, kept.get(i.today), 15, hours, null, zone);
    if (cut !== null) shown.set(i.today, cut);
  }
  const past: DayCut[] = [];
  if (kept !== null) {
    for (const [date, list] of kept) {
      if (typeof date !== 'string' || !DATE_RE.test(date)) continue;
      if (date < firstPast || date >= i.today) continue;
      const cut = cutDay(date, list, 15, hours, null, zone);
      if (cut !== null) past.push(cut);
    }
  }
  past.sort((a, c) => (a.date < c.date ? -1 : 1));
  const ref = shown.size > 0 ? [...shown.values()] : past;
  if (ref.length === 0) return null;
  const mean = (f: (c: DayCut) => number): number =>
    ref.reduce((s, c) => s + f(c), 0) / ref.length;
  const atPrice = mean(c => c.spread.lo);
  const avgPrice = mean(c => c.avg);
  const loss = Math.max(0, atPrice) * (1 / rte - 1);
  const standby =
    (((own.ownW * 24) / 1000) * Math.max(0, avgPrice)) / shift.kwh;
  const back = loss + standby;
  const meters = new Map<string, RulerMeter | null>();
  for (const d of Array.isArray(i.days) ? i.days : []) {
    if (isObj(d) && typeof d.date === 'string') {
      meters.set(d.date, meterOf(d));
    }
  }
  const dayOf = (c: DayCut, withMeter: boolean): RulerDay => {
    const gap = r4(c.spread.hi - c.spread.lo);
    return {
      date: c.date,
      lo: c.spread.lo,
      hi: c.spread.hi,
      gap,
      loAt: c.loAt,
      hiAt: c.hiAt,
      zone: rulerZone(gap, loss, back),
      meter: withMeter ? (meters.get(c.date) ?? null) : null,
    };
  };
  const todayCut = shown.get(i.today);
  const tomorrowCut =
    tomorrowDate === null ? undefined : shown.get(tomorrowDate);
  const todayDay = todayCut ? dayOf(todayCut, false) : null;
  const tomorrowDay = tomorrowCut ? dayOf(tomorrowCut, false) : null;
  return {
    hours,
    rtePct: Math.round(rte * 1000) / 10,
    ownW: Math.round(own.ownW * 10) / 10,
    shiftKwh: Math.round(shift.kwh * 10) / 10,
    shiftBy: shift.by,
    shiftDays: shift.n,
    atPrice: r4(atPrice),
    avgPrice: r4(avgPrice),
    loss: r4(loss),
    back: r4(back),
    today: todayDay,
    tomorrow: tomorrowDay,
    past: past.map(c => dayOf(c, true)),
    rteBy: own.rteBy,
    ownBy: own.ownBy,
    axis:
      todayDay === null && tomorrowDay === null
        ? null
        : rulerAxis(r4(back), [todayDay?.gap, tomorrowDay?.gap]),
  };
}
