import { localDateStart, nextLocalDayStart } from '../db/time';
import type { Aggregate, ContextRow, SignalRow, Storage } from '../db/types';
import {
  energyFinished,
  type EnergyKeys,
  type FinishedEnergy,
} from '../ems/day-energy';
import type { ExportWorth } from '../ems/feed-in';
import { capEstimates } from '../ems/lamps';
import { localTime } from '../ems/planner';
import { readTempLog, TEMP_LOG_KEY } from '../ems/profile-temp';
import { quietQuarters, type UseSource } from '../ems/usage';
import { dailyBalance } from '../roles/battery-balance';
import type { Flow } from '../widgets/view';

/**
 * 0.6.2: one compact row per finished day for the report (context, source
 * `report:day`), worked out from the quarter values, which are kept
 * forever. The report adds these rows up and never reads quarters itself.
 *
 * All quarters of a day are lists in time order (92, 96 or 100), so a price
 * always belongs to the quarter it is for, also when the clocks change;
 * only the 24 local hours are by the clock.
 *
 * A quarter counts when the grid, every battery and (by day) every roof
 * source have a value. What a
 * device used while the house was not measured is left out as well: the
 * devices are shares of the house.
 */

export const REPORT_SOURCE = 'report:day';
export const REPORT_KEY = 'day';
// 2 (0.6.9): the battery by its meter also while it did not answer itself,
// its own use without its own sun; without the meter its own reading.
export const REPORT_VERSION = 2;
/**
 * Meta: {v, from, to}, the first and last date kept, all in between too.
 * 0.6.9: with `old`, the same of the version before: those rows count until
 * each is done again, a day per plan run, so a report is never empty after
 * an update.
 */
export const REPORT_META = 'reportDays';
/** Devices with a row of their own; the others together in `uo`. */
export const REPORT_DEVICES = 30;

/** Signal id, name, kWh, euro (null = no price), 1 = estimated (a lamp). */
export type ReportUse =
  | [number, string, number, number | null]
  | [number, string, number, number | null, 1];

export interface ReportBattery {
  /** kWh at its meter (own use included); without one its own reading. */
  in: number;
  out: number;
  /** Its own panels (DC), kWh. */
  pv: number;
  /** Own use while standing still, W; null without a meter. */
  sb: number | null;
  /** Charge at the start and the end, the lowest and the highest, %. */
  s0: number | null;
  s1: number | null;
  lo: number | null;
  hi: number | null;
}

export interface ReportDay {
  v: number;
  date: string;
  /** Quarters measured, and quarters in the day. */
  q: number;
  of: number;
  /**
   * kWh: sun > house, sun > battery, sun > grid, battery > house, battery >
   * grid, grid > house, grid > battery. The battery's own use counts as
   * battery, its own panels (DC) as sun > battery.
   */
  fl: [number, number, number, number, number, number, number];
  /** Grid meter, kWh: taken and returned. */
  gi: number;
  go: number;
  /** Mean W of the house and of the sun per local hour (24). */
  h: Array<number | null>;
  s: Array<number | null>;
  /** Always-on use, W. */
  base: number | null;
  /** The quarter with the highest mean from the grid: W and "HH:MM". */
  pk: [number, string] | null;
  /** Prices of the day: mean, lowest + time, highest + time. */
  p: [number, number, string, number, string] | null;
  /** Euro: bought, value of returned. Null: no measured quarter has a price. */
  eur: [number, number] | null;
  /** Measured quarters with a price, and the kWh bought in them. */
  eq: number;
  ek: number;
  /** Sun expected just after midnight, kWh. */
  ex: number | null;
  /** Mean outdoor temperature. */
  t: number | null;
  b: ReportBattery | null;
  /** The (first) battery has a meter of its own; number of batteries. */
  bm: 0 | 1;
  nb: number;
  /** Devices, the biggest first, and those beyond: how many and kWh. */
  u: ReportUse[];
  uo: [number, number];
}

/** What one day is worked out from; the lists are per quarter of the day. */
export interface ReportDayInput {
  date: string;
  /** `batteryAc`: the first battery first. */
  keys: EnergyKeys;
  batteryId: string;
  batteryMeter: boolean;
  /** Counted only on days on which they were recorded. */
  batteryAcExtra: readonly string[];
  plugs: readonly UseSource[];
  lamps: readonly UseSource[];
  prices: ReadonlyArray<number | null> | null;
  /** Market prices, for power fed back after net metering. */
  spots: ReadonlyArray<number | null> | null;
  salderingEnd: string;
  worth: Pick<ExportWorth, 'at'>;
}

/**
 * The forecast row of `ems/shadow.ts` (SHADOW_SOURCE, FORECAST_KEY). Not
 * imported: that file imports this one. A test keeps them equal.
 */
export const FORECAST_ROW = { source: 'ems:shadow', key: 'forecast' } as const;

const QUARTER_S = 900;
const KWH = 0.25 / 1000;
const NIGHT_END_H = 6;
/** Below this a device is left out (as `usage.ts`). */
const MIN_KWH = 0.005;
/**
 * A night quarter in which the battery's meter moved more than this, or
 * missed more than two minutes, can make the house look too quiet. The same
 * bounds as the consumption profile (`learner.ts`), so tab Apparaten and the
 * report give the same always-on use.
 */
const UNSTEADY_W = 150;
const STEADY_MIN_N = 13;

const round =
  (digits: number) =>
  (x: number): number => {
    const f = 10 ** digits;
    return Math.round(x * f) / f;
  };
const r1 = round(1);
const r3 = round(3);
const r4 = round(4);

const num = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/**
 * The report rows among context rows, by date (the newest row of a date);
 * 0.6.9: also of an older version (see REPORT_META).
 */
export function reportDays(rows: readonly ContextRow[]): ReportDay[] {
  const byDate = new Map<string, ReportDay>();
  for (const r of rows) {
    if (r.source !== REPORT_SOURCE || r.key !== REPORT_KEY) continue;
    try {
      const d = JSON.parse(r.value ?? '') as ReportDay | null;
      if (d !== null && isReadable(d.v) && typeof d.date === 'string') {
        byDate.set(d.date, d);
      }
    } catch {
      // a damaged row: that day does not count
    }
  }
  return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** A version whose rows can still be added up with those of now. */
export const isReadable = (v: unknown): v is number =>
  typeof v === 'number' && v >= 1 && v <= REPORT_VERSION;

/**
 * The seven flows of `ReportDay.fl` in kWh, from flows in Wh. 0.7.7 (M178):
 * `digits`: of an hour more than of a day, so 24 of them still add up.
 */
export function reportFlows(
  flows: readonly Flow[],
  digits: (kwh: number) => number = r3
): ReportDay['fl'] {
  const sum = (from: readonly string[], to: readonly string[]): number =>
    digits(
      flows
        .filter(f => from.includes(f.from) && to.includes(f.to))
        .reduce((t, f) => t + f.w, 0) / 1000
    );
  const sun = ['sun', 'sunDc'];
  const battery = ['battery', 'own'];
  return [
    sum(sun, ['house']),
    sum(sun, battery),
    sum(sun, ['grid']),
    sum(['battery'], ['house']),
    sum(['battery'], ['grid']),
    sum(['grid'], ['house']),
    sum(['grid'], battery),
  ];
}

/** Mean per local hour: a double hour is averaged, a skipped one is null. */
function byHour(
  w: ReadonlyArray<number | null>,
  hours: readonly number[]
): Array<number | null> {
  const sum = Array<number>(24).fill(0);
  const n = Array<number>(24).fill(0);
  w.forEach((v, k) => {
    if (v === null) return;
    sum[hours[k]!]! += v;
    n[hours[k]!]! += 1;
  });
  return sum.map((s, i) => (n[i]! > 0 ? Math.round(s / n[i]!) : null));
}

/** Mean, lowest + time and highest + time; null without any price. */
export function priceRange(
  prices: ReadonlyArray<number | null> | null,
  hm: (k: number) => string
): ReportDay['p'] {
  let n = 0;
  let sum = 0;
  let low: [number, number] | null = null;
  let high: [number, number] | null = null;
  prices?.forEach((p, k) => {
    if (!num(p)) return;
    n++;
    sum += p;
    if (low === null || p < low[0]) low = [p, k];
    if (high === null || p > high[0]) high = [p, k];
  });
  const lo = low as [number, number] | null;
  const hi = high as [number, number] | null;
  return lo === null || hi === null
    ? null
    : [r4(sum / n), r4(lo[0]), hm(lo[1]), r4(hi[0]), hm(hi[1])];
}

/** What was expected of the sun on a day, kept between 00:20 and 01:00. */
export interface SunForecast {
  /** The first quarter of `w`, ms; null = not said. */
  from: number | null;
  /** Mean W per quarter, roof and battery's own panels apart. */
  roof: unknown[];
  dc: unknown[];
}

/** The last forecast kept for `date`, or null. */
export function keptForecast(
  storage: Storage,
  date: string,
  startS: number
): SunForecast | null {
  let out: SunForecast | null = null;
  for (const row of storage.readContextFor(
    [FORECAST_ROW.source],
    startS,
    startS + 2 * 3600,
    FORECAST_ROW.key
  )) {
    try {
      const v = JSON.parse(row.value ?? '') as {
        date?: unknown;
        from?: unknown;
        roof?: unknown;
        dc?: unknown;
      } | null;
      if (v?.date !== date || !Array.isArray(v.roof)) continue;
      out = {
        from: num(v.from) ? v.from : null,
        roof: v.roof as unknown[],
        dc: Array.isArray(v.dc) ? (v.dc as unknown[]) : [],
      };
    } catch {
      // a damaged row: no forecast
    }
  }
  return out;
}

/** The sun expected for `date`, kWh. */
function expectedSun(
  storage: Storage,
  date: string,
  startS: number
): number | null {
  const f = keptForecast(storage, date, startS);
  return f === null
    ? null
    : r3(
        [...f.roof, ...f.dc].reduce<number>(
          (s, w) => s + (num(w) ? w * KWH : 0),
          0
        )
      );
}

/**
 * What a quarter of a day cost and what was fed back in it was worth, €; null
 * when it was not measured or has no price. After net metering the power fed
 * back has a price of its own.
 */
export function quarterMoney(
  input: Pick<
    ReportDayInput,
    'date' | 'prices' | 'spots' | 'salderingEnd' | 'worth'
  >,
  e: Pick<FinishedEnergy, 'inKwh' | 'outKwh'>,
  startS: number
): (k: number) => { bought: number; returned: number } | null {
  const after = input.date >= input.salderingEnd;
  return k => {
    const kwhIn = e.inKwh[k] ?? null;
    const p = input.prices?.[k];
    if (kwhIn === null || !num(p)) return null;
    const value = after
      ? input.worth.at(
          input.spots?.[k] ?? null,
          (startS + k * QUARTER_S) * 1000
        )
      : p;
    return { bought: kwhIn * p, returned: (e.outKwh[k] ?? 0) * value };
  };
}

/** The further batteries that were recorded on that day. */
export function extraBatteries(
  signals: ReadonlyMap<string, SignalRow>,
  keys: readonly string[],
  startS: number,
  endS: number
): string[] {
  return keys.filter(key => {
    const s = signals.get(key);
    return s !== undefined && s.firstSeen < endS && s.lastSeen >= startS;
  });
}

/** One finished local day, or null when the date does not exist. */
export function reportDay(
  storage: Storage,
  input: ReportDayInput,
  timeZone: string,
  dark?: (startS: number, endS: number) => boolean
): ReportDay | null {
  const { date } = input;
  const startS = localDateStart(date, timeZone);
  if (startS === null) return null;
  const endS = nextLocalDayStart(startS, timeZone);
  const of = Math.round((endS - startS) / QUARTER_S);
  const local = Array.from({ length: of }, (_, k) =>
    localTime((startS + k * QUARTER_S) * 1000, timeZone)
  );
  const hours = local.map(l => Number(l.hm.slice(0, 2)));
  const hm = (k: number): string => local[k]?.hm ?? '';

  const signals = new Map(storage.listSignals().map(s => [s.key, s]));
  const extra = extraBatteries(signals, input.batteryAcExtra, startS, endS);
  const e = energyFinished(
    storage,
    { ...input.keys, batteryAc: [...input.keys.batteryAc, ...extra] },
    startS,
    endS,
    dark
  );

  // The devices, the battery's meter and its charge, in one read.
  const socketId = signals.get(input.keys.batteryAc[0] ?? '')?.id;
  const socId = signals.get(`${input.batteryId}/measure_battery`)?.id;
  const rows = new Map<number, Array<Aggregate | undefined>>();
  const ids = [
    ...[...input.plugs, ...input.lamps].map(d => d.signalId),
    socketId,
    socId,
  ].filter(num);
  for (const a of storage.readAggregatesFor('quarter', ids, startS, endS)) {
    const list = rows.get(a.signalId) ?? [];
    list[(a.ts - startS) / QUARTER_S] = a;
    rows.set(a.signalId, list);
  }
  const at = (id: number | undefined, k: number): Aggregate | undefined => {
    const a = id === undefined ? undefined : rows.get(id)?.[k];
    return a !== undefined && a.n > 0 ? a : undefined;
  };

  // Money: every measured quarter with a price.
  let bought = 0;
  let returned = 0;
  let eq = 0;
  let ek = 0;
  let peak: [number, number] | null = null;
  const price = (k: number): number | null => {
    const p = input.prices?.[k];
    return num(p) ? p : null;
  };
  const money = quarterMoney(input, e, startS);
  for (let k = 0; k < of; k++) {
    const kwhIn = e.inKwh[k] ?? null;
    if (kwhIn === null) continue;
    const w = Math.round(kwhIn / KWH);
    if (w > (peak?.[0] ?? 0)) peak = [w, k];
    const m = money(k);
    if (m === null) continue;
    eq++;
    ek += kwhIn;
    bought += m.bought;
    returned += m.returned;
  }

  // Always-on use: the quietest quarters before 06:00 on the clock.
  const unsteady = local.flatMap((_, k) => {
    if (socketId === undefined || hours[k]! >= NIGHT_END_H) return [];
    const a = at(socketId, k);
    const moved =
      a === undefined ||
      a.n < STEADY_MIN_N ||
      (a.min !== null && a.max !== null && a.max - a.min > UNSTEADY_W);
    return moved ? [k] : [];
  });
  const quiet = quietQuarters(
    e.houseW.map((w, k) => (hours[k]! < NIGHT_END_H ? w : null)),
    unsteady
  );

  // The devices, only while the house was measured.
  const watts = (id: number): Array<number | null> =>
    e.houseW.map((h, k) => (h === null ? null : (at(id, k)?.mean ?? null)));
  const plugW = input.plugs.map(d => watts(d.signalId));
  const lampW = capEstimates(
    e.houseW,
    plugW,
    input.lamps.map(d => watts(d.signalId))
  );
  const use = (
    d: UseSource,
    w: ReadonlyArray<number | null>,
    est: boolean
  ): ReportUse => {
    let kwh = 0;
    let eur = 0;
    let priced = false;
    w.forEach((v, k) => {
      if (v === null) return;
      const part = Math.max(0, v) * KWH;
      kwh += part;
      const p = price(k);
      if (p === null) return;
      priced = true;
      eur += part * p;
    });
    const euro = priced ? r4(eur) : null;
    return est
      ? [d.signalId, d.name, r3(kwh), euro, 1]
      : [d.signalId, d.name, r3(kwh), euro];
  };
  const used = [
    ...input.plugs.map((d, i) => use(d, plugW[i]!, false)),
    ...input.lamps.map((d, i) => use(d, lampW[i]!, true)),
  ]
    .filter(u => u[2] >= MIN_KWH)
    .sort((a, b) => b[2] - a[2] || a[0] - b[0]);
  const others = used.slice(REPORT_DEVICES);

  // The first battery.
  const balance = dailyBalance(
    storage,
    {
      meter: input.keys.batteryAc[0] ?? '',
      battery: `${input.batteryId}/measure_power`,
      soc: `${input.batteryId}/measure_battery`,
      pv: [...input.keys.pvDc],
    },
    startS,
    endS,
    timeZone
  )[0];
  const charge = local
    .flatMap((_, k) => {
      const a = at(socId, k);
      return [a?.min, a?.max];
    })
    .filter(num);

  const sum = (list: ReadonlyArray<number | null>): number =>
    list.reduce<number>((t, x) => t + (x ?? 0), 0);
  return {
    v: REPORT_VERSION,
    date,
    q: e.houseW.filter(w => w !== null).length,
    of,
    fl: reportFlows(e.flows),
    gi: r3(sum(e.inKwh)),
    go: r3(sum(e.outKwh)),
    h: byHour(e.houseW, hours),
    s: byHour(e.sunW, hours),
    base:
      quiet === null
        ? null
        : Math.round(sum(quiet.map(k => e.houseW[k]!)) / quiet.length),
    pk: peak === null ? null : [peak[0], hm(peak[1])],
    p: priceRange(input.prices, hm),
    eur: eq > 0 ? [r4(bought), r4(returned)] : null,
    eq,
    ek: r3(ek),
    ex: expectedSun(storage, date, startS),
    t: readTempLog(storage.getMeta(TEMP_LOG_KEY)).days.get(date) ?? null,
    b:
      balance === undefined
        ? null
        : {
            in: balance.meterInKwh,
            out: balance.meterOutKwh,
            pv: balance.pvDcKwh,
            sb:
              input.batteryMeter && balance.standbyW !== null
                ? r1(balance.standbyW)
                : null,
            s0: balance.socStart,
            s1: balance.socEnd,
            lo: charge.length > 0 ? Math.min(...charge) : null,
            hi: charge.length > 0 ? Math.max(...charge) : null,
          },
    bm: input.batteryMeter ? 1 : 0,
    nb: 1 + extra.length,
    u: used.slice(0, REPORT_DEVICES),
    uo: [others.length, r3(others.reduce((t, u) => t + u[2], 0))],
  };
}
