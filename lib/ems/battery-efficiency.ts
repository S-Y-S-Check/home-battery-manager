import {
  localDate,
  localDateStart,
  localTimestamp,
  nextLocalDayStart,
  QUARTER_S,
} from '../db/time';
import type { Aggregate, ContextRow, Storage } from '../db/types';
import { IDLE_SUN_W } from '../roles/battery-balance';
import { addDays } from '../roles/battery-periods';
import { BATTERY_METER, type Roles } from '../roles/roles';

/**
 * How good the battery really is, from full to full (0.4.27; owner,
 * 12-12, 15-12). The plan reckons with 91 % for
 * charging and 91 % for discharging, an assumption. Between two moments at
 * 100 % the cells hold the same, so what went in and out at the socket in
 * between is the efficiency, whatever the battery reports itself.
 *
 * Measured on the owner's S2400 (RAW data of December, six-hour logs since
 * 3 October): nine such trips gave 91 to 94 % each way. A single day says
 * nothing: the stand-by weighs too much on a day with little through it.
 *
 * In the planner's own terms, with its stand-by `ownW` in every quarter:
 *   ((in − own·(rest + charging)) · η + ηdc · sun + ΔE) · η
 *     = out + own · discharging
 * with the same η for charging and discharging: the two cannot be told
 * apart without trusting the state of charge (whole percents). `ownW` is
 * the setting, not a measured or fixed number: the stand-by is not the same
 * in every mode (36 W under Homey control, ± 25 W while standing empty
 * under the Sunpura AI), and the plan needs the η that goes with its own.
 *
 * Every finished day is worked out once from its quarters and kept in the
 * context table (source `battery:eff`, key = battery id, ts = start of the
 * local day): its sums, and those sums at each moment it was full. So there
 * is no "trip in progress" to keep, and the page reads kept rows only.
 */

export const EFF_SOURCE = 'battery:eff';
/** Days kept with another version are worked out again. */
// 2 (0.6.9): the hours that say what the battery itself draws (`idle`).
export const EFF_VERSION = 2;
/** How far back the page looks, and the past is filled in. */
export const EFF_BACK_DAYS = 60;
/** Days worked out per call while filling in the past. */
export const EFF_FILL_DAYS = 14;
/** Less than this at the socket (either way) = standing still. */
export const REST_W = 70;
export const FULL_PCT = 99.5;
/** Less out than this: the trip runs on to the next time it is full. */
export const MIN_TRIP_KWH = 1.5;
/** More hours without a measurement: no number for that trip or day. */
export const MAX_GAP_H = 1;
/** A quarter with fewer measured minutes counts as not measured. */
export const MIN_MINUTES = 8;
/** The headline: the middle one of the last trips. */
export const HEAD_TRIPS = 5;
/** Without a trip: the last four weeks together, if enough went through. */
export const WINDOW_DAYS = 28;
export const WINDOW_MIN_KWH = 40;

const QH = QUARTER_S / 3600;

export interface EffKeys {
  /** Signal keys: power at the socket (+ = into the battery), charge (%). */
  meter: string;
  soc: string;
  /** Solar straight on the battery (DC), W. */
  pv: string[];
}

export interface EffQuarter {
  ts: number;
  /** Mean at the socket; null = not measured (a gap). */
  acW: number | null;
  pvW: number | null;
  /** State of charge at the start and at the end of the quarter. */
  soc0: number | null;
  soc1: number | null;
}

/** Energy (kWh) and hours added up. */
export interface EffSums {
  in: number;
  out: number;
  pv: number;
  /** Taken from the socket while standing still (part of `in`). */
  rest: number;
  hRest: number;
  hChg: number;
  hDis: number;
  hGap: number;
  /**
   * 0.6.9: of `rest` and `hRest` only the quarters that say what the battery
   * draws itself: a full one that passes its own sun on gives 0 W or less at
   * the socket, and one that is off exactly 0 W. The efficiency does not
   * count with these.
   */
  idle: number;
  hIdle: number;
}

export interface EffDay {
  v: number;
  date: string;
  tot: EffSums;
  soc0: number | null;
  soc1: number | null;
  /** Moments it was full and still, with the day's sums up to then. */
  full: Array<{ ts: number; at: EffSums }>;
}

export interface EffTrip {
  fromS: number;
  toS: number;
  sums: EffSums;
  /** Each way, without the stand-by; null = too little or not all measured. */
  eta: number | null;
}

/** The numbers of the plan (tab Instellingen) the measurement is set against. */
export interface EffPlan {
  etaC: number;
  etaD: number;
  etaDC: number;
  ownW: number;
  capKwh: number;
}

const SUM_KEYS = [
  'in',
  'out',
  'pv',
  'rest',
  'hRest',
  'hChg',
  'hDis',
  'hGap',
  'idle',
  'hIdle',
] as const;

const zero = (): EffSums => ({
  in: 0,
  out: 0,
  pv: 0,
  rest: 0,
  hRest: 0,
  hChg: 0,
  hDis: 0,
  hGap: 0,
  idle: 0,
  hIdle: 0,
});

function add(a: EffSums, b: EffSums, factor = 1): EffSums {
  const out = zero();
  for (const k of SUM_KEYS) out[k] = a[k] + factor * b[k];
  return out;
}

const round = (v: number, digits: number): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

function rounded(s: EffSums): EffSums {
  const out = zero();
  for (const k of SUM_KEYS) out[k] = round(s[k], 4);
  return out;
}

/** One local day from all its quarters (92, 96 or 100), gaps included. */
export function effDay(date: string, quarters: readonly EffQuarter[]): EffDay {
  const tot = zero();
  const full: EffDay['full'] = [];
  let soc0: number | null = null;
  let soc1: number | null = null;
  let wasFull = false;
  for (const q of quarters) {
    if (q.acW === null) {
      tot.hGap += QH;
      continue;
    }
    const kwh = (q.acW * QH) / 1000;
    const rest = Math.abs(q.acW) < REST_W;
    if (kwh > 0) tot.in += kwh;
    else tot.out -= kwh;
    tot.pv += (Math.max(q.pvW ?? 0, 0) * QH) / 1000;
    if (rest) {
      tot.hRest += QH;
      tot.rest += kwh;
      if (q.acW !== 0 && (q.pvW ?? 0) <= IDLE_SUN_W) {
        tot.hIdle += QH;
        tot.idle += kwh;
      }
    } else if (q.acW > 0) tot.hChg += QH;
    else tot.hDis += QH;
    soc0 ??= q.soc0;
    soc1 = q.soc1 ?? soc1;
    const at100 = q.soc1 !== null && q.soc1 >= FULL_PCT;
    // The first still quarter at 100 %: the charging is really done.
    if (at100 && rest && !wasFull) {
      full.push({ ts: q.ts + QUARTER_S, at: rounded(tot) });
      wasFull = true;
    } else if (!at100) wasFull = false;
  }
  return { v: EFF_VERSION, date, tot: rounded(tot), soc0, soc1, full };
}

/** The η (same each way) with which the plan would get `out` from `in`. */
export function etaEach(
  s: EffSums,
  ownW: number,
  etaDC: number,
  dEKwh = 0
): number | null {
  const own = ownW / 1000;
  const a = s.in - own * (s.hRest + s.hChg);
  const b = etaDC * s.pv + dEKwh;
  const c = s.out + own * s.hDis;
  const root = b * b + 4 * a * c;
  if (!(a > 0.3) || !(c > 0) || !(root >= 0)) return null;
  const eta = (-b + Math.sqrt(root)) / (2 * a);
  return eta > 0.6 && eta <= 1.02 ? eta : null; // else a wrong meter or role
}

/** The round trips between two moments of "full and still", oldest first. */
export function effTrips(
  days: readonly EffDay[],
  ownW: number,
  etaDC: number
): EffTrip[] {
  const out: EffTrip[] = [];
  let from: number | null = null;
  let sums = zero();
  let previous: string | null = null;
  for (const d of days) {
    // A day that is not there breaks the chain.
    if (previous !== null && addDays(previous, 1) !== d.date) from = null;
    previous = d.date;
    let used = zero();
    for (const f of d.full) {
      if (from !== null) {
        sums = add(sums, add(f.at, used, -1));
        used = f.at;
        if (sums.out < MIN_TRIP_KWH) continue; // runs on to the next time
        const eta = sums.hGap > MAX_GAP_H ? null : etaEach(sums, ownW, etaDC);
        out.push({ fromS: from, toS: f.ts, sums, eta });
      }
      from = f.ts;
      sums = zero();
      used = f.at;
    }
    if (from !== null) sums = add(sums, add(d.tot, used, -1));
  }
  return out;
}

/** The days together, corrected for a fuller or emptier battery at the end. */
export function effWindow(
  days: readonly EffDay[],
  plan: EffPlan
): { eta: number; days: number; outKwh: number } | null {
  const use = days.filter(
    d => d.soc0 !== null && d.soc1 !== null && d.tot.hGap <= MAX_GAP_H
  );
  let sums = zero();
  let dE = 0;
  for (const d of use) {
    sums = add(sums, d.tot);
    dE += ((d.soc0! - d.soc1!) * plan.capKwh) / 100;
  }
  if (sums.out < WINDOW_MIN_KWH) return null;
  const eta = etaEach(sums, plan.ownW, plan.etaDC, dE);
  return eta === null
    ? null
    : { eta, days: use.length, outKwh: round(sums.out, 1) };
}

function median(values: readonly number[]): number {
  const v = [...values].sort((a, b) => a - b);
  const k = v.length >> 1;
  return v.length % 2 === 1 ? v[k]! : (v[k - 1]! + v[k]!) / 2;
}

/** A local moment for the page: "2026-12-04" and "06:45". */
export interface EffMoment {
  date: string;
  hm: string;
}

export interface EffTripView {
  from: EffMoment;
  to: EffMoment;
  hours: number;
  restHours: number;
  inKwh: number;
  outKwh: number;
  pvKwh: number;
  /** Out ÷ in at the socket, the stand-by included (%). */
  socketPct: number;
  /** There and back without the stand-by (%), as the plan counts it. */
  rtePct: number;
  /** Where the difference went (kWh). */
  standbyKwh: number;
  lossKwh: number;
}

export interface EfficiencyView {
  /** What the plan reckons with now. */
  plan: { etaCPct: number; etaDPct: number; rtePct: number; ownW: number };
  /**
   * What was measured: the middle of the last trips, or the last weeks
   * together; null = too little measured yet. `etaPct` is each way.
   */
  measured: {
    by: 'trips' | 'window';
    etaPct: number;
    rtePct: number;
    /** Number of trips, or of days. */
    n: number;
  } | null;
  /** Newest first. */
  trips: EffTripView[];
  /** Trips left out: part of them was not measured. */
  skipped: number;
  /** Measured at the socket while standing still (W), for the note. */
  restW: number | null;
}

export function efficiencyView(
  days: readonly EffDay[],
  plan: EffPlan,
  timeZone: string
): EfficiencyView {
  const moment = (ts: number): EffMoment => {
    const text = localTimestamp(ts, timeZone);
    return { date: text.slice(0, 10), hm: text.slice(11, 16) };
  };
  const all = effTrips(days, plan.ownW, plan.etaDC);
  const good = all.filter(t => t.eta !== null);
  const pct = (x: number): number => round(x * 100, 1);
  let measured: EfficiencyView['measured'] = null;
  if (good.length > 0) {
    const last = good.slice(-HEAD_TRIPS);
    const eta = median(last.map(t => t.eta!));
    measured = {
      by: 'trips',
      etaPct: pct(eta),
      rtePct: pct(eta * eta),
      n: last.length,
    };
  } else {
    const w = effWindow(days.slice(-WINDOW_DAYS), plan);
    if (w !== null) {
      measured = {
        by: 'window',
        etaPct: pct(w.eta),
        rtePct: pct(w.eta * w.eta),
        n: w.days,
      };
    }
  }
  const rest = days.reduce((s, d) => s + d.tot.idle, 0);
  const restH = days.reduce((s, d) => s + d.tot.hIdle, 0);
  return {
    plan: {
      etaCPct: pct(plan.etaC),
      etaDPct: pct(plan.etaD),
      rtePct: pct(plan.etaC * plan.etaD),
      ownW: plan.ownW,
    },
    measured,
    trips: good
      .map(({ fromS, toS, sums, eta }): EffTripView => {
        const input = sums.in + sums.pv;
        const standby =
          (plan.ownW * (sums.hRest + sums.hChg + sums.hDis)) / 1000;
        return {
          from: moment(fromS),
          to: moment(toS),
          hours: round((toS - fromS) / 3600, 1),
          restHours: round(sums.hRest, 1),
          inKwh: round(sums.in, 2),
          outKwh: round(sums.out, 2),
          pvKwh: round(sums.pv, 2),
          socketPct: pct(sums.out / input),
          rtePct: pct(eta! * eta!),
          standbyKwh: round(standby, 2),
          lossKwh: round(Math.max(0, input - sums.out - standby), 2),
        };
      })
      .reverse(),
    skipped: all.length - good.length,
    restW: restH >= 24 ? round((rest * 1000) / restH, 0) : null,
  };
}

/** The batteries with an extra meter at the socket (tab Bronnen). */
export function effBatteries(
  roles: Roles | null
): Array<{ batteryId: string; keys: EffKeys }> {
  if (roles === null) return [];
  const pv = (roles.current.pv_dc ?? []).map(
    r => `${r.deviceId}/${r.capability}`
  );
  const out: Array<{ batteryId: string; keys: EffKeys }> = [];
  for (const [role, refs] of Object.entries(roles.current)) {
    const meter = refs[0];
    if (!role.startsWith(BATTERY_METER) || !meter) continue;
    const batteryId = role.slice(BATTERY_METER.length);
    out.push({
      batteryId,
      keys: {
        meter: `${meter.deviceId}/${meter.capability}`,
        soc: `${batteryId}/measure_battery`,
        pv,
      },
    });
  }
  return out;
}

/** The kept days of one battery since `fromS`, oldest first. */
export function keptEffDays(
  storage: Storage,
  batteryId: string,
  fromS: number,
  toS: number
): EffDay[] {
  const byDate = new Map<string, EffDay>();
  for (const row of storage.readContextFor(
    [EFF_SOURCE],
    fromS,
    toS,
    batteryId
  )) {
    try {
      const d = JSON.parse(row.value ?? '') as EffDay;
      if (d?.v === EFF_VERSION && typeof d.date === 'string') {
        byDate.set(d.date, d);
      }
    } catch {
      // a damaged row is worked out again
    }
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

function dayQuarters(
  storage: Storage,
  ids: { meter: number; soc: number; pv: number[] },
  startS: number,
  endS: number
): EffQuarter[] {
  const byTs = new Map<number, Map<number, Aggregate>>();
  for (const row of storage.readAggregatesFor(
    'quarter',
    [ids.meter, ids.soc, ...ids.pv],
    startS,
    endS
  )) {
    const at = byTs.get(row.ts) ?? new Map<number, Aggregate>();
    at.set(row.signalId, row);
    byTs.set(row.ts, at);
  }
  const out: EffQuarter[] = [];
  for (let ts = startS; ts < endS; ts += QUARTER_S) {
    const at = byTs.get(ts);
    const meter = at?.get(ids.meter);
    const soc = at?.get(ids.soc);
    out.push({
      ts,
      acW: meter && meter.n >= MIN_MINUTES ? meter.mean : null,
      pvW: ids.pv.reduce<number | null>((sum, id) => {
        const w = at?.get(id)?.mean ?? null;
        return w === null ? sum : (sum ?? 0) + Math.max(0, w);
      }, null),
      soc0: soc?.first ?? null,
      soc1: soc?.last ?? null,
    });
  }
  return out;
}

/**
 * Works out up to EFF_FILL_DAYS finished days that are not kept yet, newest
 * first, back to the first day both signals were recorded (at most
 * EFF_BACK_DAYS). Returns how many it did: fewer than EFF_FILL_DAYS means
 * the past is complete.
 */
export function fillEffDays(
  storage: Storage,
  batteryId: string,
  keys: EffKeys,
  today: string,
  timeZone: string
): number {
  const signals = new Map(storage.listSignals().map(s => [s.key, s]));
  const meter = signals.get(keys.meter);
  const soc = signals.get(keys.soc);
  if (!meter || !soc) return 0;
  const seen = localDate(Math.max(meter.firstSeen, soc.firstSeen), timeZone);
  const oldest = addDays(today, -EFF_BACK_DAYS);
  const first = seen > oldest ? seen : oldest;
  const firstS = localDateStart(first, timeZone);
  const todayS = localDateStart(today, timeZone);
  if (firstS === null || todayS === null) return 0;
  const kept = new Set(
    keptEffDays(storage, batteryId, firstS, todayS).map(d => d.date)
  );
  const ids = {
    meter: meter.id,
    soc: soc.id,
    pv: keys.pv
      .map(k => signals.get(k)?.id)
      .filter((id): id is number => id !== undefined),
  };
  const rows: ContextRow[] = [];
  for (
    let date = addDays(today, -1);
    date >= first && rows.length < EFF_FILL_DAYS;
    date = addDays(date, -1)
  ) {
    const startS = kept.has(date) ? null : localDateStart(date, timeZone);
    if (startS === null) continue;
    const endS = nextLocalDayStart(startS, timeZone);
    const day = effDay(date, dayQuarters(storage, ids, startS, endS));
    rows.push({
      ts: startS,
      source: EFF_SOURCE,
      key: batteryId,
      value: JSON.stringify(day),
    });
  }
  if (rows.length > 0) storage.writeContext(rows);
  return rows.length;
}

/**
 * 0.5.4: what the battery draws at its socket while standing still
 * (W, one decimal), from the kept days, as `restW` in `efficiencyView` (at
 * least 24 hours still); null with less, or without a meter there.
 */
export function measuredRestW(days: readonly EffDay[]): number | null {
  const rest = days.reduce((s, d) => s + d.tot.idle, 0);
  const restH = days.reduce((s, d) => s + d.tot.hIdle, 0);
  if (restH < 24) return null;
  const w = round((rest * 1000) / restH, 1);
  return w > 0 ? w : null;
}
