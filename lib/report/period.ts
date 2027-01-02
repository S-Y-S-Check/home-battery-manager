import { periodOfDay, whyNot, type CostDay } from '../ems/cost-periods';
import type { MissingDay } from '../ems/missing-days';
import { correctedEfficiency } from '../roles/battery-balance';
import { addDays, weekday } from '../roles/battery-periods';
import { mixShares, type MixPart } from '../view/mix';
import { startOfKey, weekOfKey, type WeekStart } from '../week';
import type { ReportDay } from './day';
import type { ReportDetail } from './hours';

/**
 * 0.6.2: a week (lib/week.ts), month, year or day of the report, added up
 * from the rows per day (`day.ts`) and the evaluated days (`ems:eval`). One
 * day at a time goes in, so a year never stands in memory; every figure of
 * the report is made here, the page only draws.
 *
 * Pure: no Homey, no clock, no storage.
 */

/** The kinds with a signal when they are ready (`ready.ts`). */
export type ReportKind = 'week' | 'month' | 'year';
/** 0.7.7 (M178): and one day, made only when somebody asks for it. */
export type AnyReportKind = ReportKind | 'day';

export interface ReportPeriod<K extends AnyReportKind = AnyReportKind> {
  kind: K;
  /** "2026-W50" ("2026-S50" from Sunday), "2026-12", "2026", "2026-12-10". */
  key: string;
  /** First and last date. */
  from: string;
  to: string;
}

export interface ReportTotals {
  /** Days with measurements, and those measured whole. */
  days: number;
  fullDays: number;
  /** The seven flows of `ReportDay.fl`, kWh. */
  fl: number[];
  houseKwh: number;
  sunKwh: number;
  gridInKwh: number;
  gridOutKwh: number;
  /** Means over the whole days. */
  housePerDay: number | null;
  sunPerDay: number | null;
  gridInPerDay: number | null;
  gridOutPerDay: number | null;
  buyEur: number | null;
  sellEur: number | null;
  netEur: number | null;
  /** Mean over the days measured whole, each quarter with a price. */
  netPerDay: number | null;
  /** The days behind `netPerDay`. */
  netDays: number;
  pricedDays: number;
  /** Of these: days on which part of the measured quarters has no price. */
  partPricedDays: number;
  /** Whole percents. `ownPct` is an estimate. */
  ownPct: number | null;
  sunUsedPct: number | null;
  paidPerKwh: number | null;
}

export interface ReportData {
  v: 1;
  kind: AnyReportKind;
  key: string;
  from: string;
  to: string;
  /** The last day in it: `to`, or yesterday while the period runs. */
  last: string;
  partial: boolean;
  /**
   * 0.6.3: the first day of a week: 0 Sunday, 1 Monday. A report of a week
   * has that of its key; a month or year that of the setting.
   */
  ws: WeekStart;
  /** Version of the app; `madeAt` in epoch milliseconds. */
  app: string;
  madeAt: number;
  /** Over the days `from` to `last`; lists of at most 31 dates. */
  cover: {
    span: number;
    full: number;
    part: number;
    empty: string[];
    emptyN: number;
    /** Measured, but without any price. */
    noPrice: string[];
    noPriceN: number;
    evalDays: number;
    noEval: MissingDay[];
    noEvalN: number;
  };
  tot: ReportTotals;
  /**
   * Null when it cannot be compared fairly (`comparable`). Of a day the seven
   * days before it: the day before says little.
   */
  prev: ReportTotals | null;
  /** The same month a year before; months only. */
  lastYear: ReportTotals | null;
  /**
   * kWh. House: sun, battery, grid. Sun: house, battery, grid. Devices:
   * "dev:0" to "dev:3" (their place in `dev`), "others", "rest" (not
   * measured); empty without devices, or when `over`.
   */
  mix: { house: MixPart[]; sun: MixPart[]; devices: MixPart[] };
  /**
   * Per day (week, month: date) or month (year: "2026-12"), up to `last`; of
   * one day per hour ("16:00", `hoursOf`), or empty (`day.hours`).
   * `fl` null = nothing measured; `part` = not measured whole.
   */
  cols: Array<{
    k: string;
    part?: 1;
    fl: number[] | null;
    gi: number;
    go: number;
    eur: number | null;
    /** Mean, lowest and highest price. */
    p: [number, number, number] | null;
    t: number | null;
  }>;
  price: {
    mean: number;
    /** Value, date, time. */
    low: [number, string, string];
    high: [number, string, string];
    negDays: number;
    /** Days with a price. */
    days: number;
  } | null;
  /** Net euros over the counted days of `ems:eval`. */
  cost: {
    none: number;
    self: number;
    measured: number;
    days: number;
    better: number;
    worse: number;
  } | null;
  /** The first battery, at its own meter when it has one. */
  bat: {
    inKwh: number;
    outKwh: number;
    /** Its own panels (DC). */
    pvKwh: number;
    effPct: number | null;
    ownW: number | null;
    cycles: number | null;
    capKwh: number;
    lo: number | null;
    hi: number | null;
    /** Days measured whole with battery figures. */
    fullDays: number;
    meter: boolean;
    /** Batteries in the flows. */
    count: number;
  } | null;
  /** The biggest first, at most 15. */
  dev: Array<{ name: string; kwh: number; eur: number | null; est?: 1 }>;
  /** `n`: at least so many (a day names 30 devices). */
  devOther: { n: number; kwh: number };
  restKwh: number;
  /** The devices together are above the house. */
  over: boolean;
  base: { w: number; nights: number } | null;
  /** Month and year: mean W per local hour of an average day; a day: its own. */
  hours: { house: Array<number | null>; sun: Array<number | null> } | null;
  /** Month and year: mean W of the house, Monday first, 7 x 24. */
  grid: Array<Array<number | null>> | null;
  /** Over the whole days with a forecast. */
  sunExp: { days: number; exp: number; real: number } | null;
  /** Only whole days: date (and time) and value; of one day only `peak`. */
  rec: {
    use: [string, number] | null;
    sun: [string, number] | null;
    cheap: [string, number] | null;
    dear: [string, number] | null;
    peak: [string, string, number] | null;
  };
  /** Year: kWh of the house per day, 1 January to 31 December. */
  cal: Array<number | null> | null;
  /** 0.7.7 (M178): one day only: its quarters. */
  day?: ReportDetail;
}

/** What the accumulator reads of an evaluated day (any version). */
export type ReportEval = Pick<
  CostDay,
  | 'date'
  | 'quarters'
  | 'planned'
  | 'measured'
  | 'app'
  | 'self'
  | 'none'
  | 'houseKwh'
>;

export const REPORT_LIST_MAX = 31;
export const REPORT_DEV_MAX = 15;
const DONUT_DEVICES = 4;
/** A whole day misses at most this many quarters. */
const MISS_MAX = 8;
/** Below this a day counts as neither better nor worse (€). */
const SAME_EUR = 0.005;
/** Fewer whole days are a first impression: nothing to compare. */
export const MIN_COMPARE_DAYS = 3;
const COMPARE_SHARE = 0.8;

const round =
  (digits: number) =>
  (x: number): number => {
    const f = 10 ** digits;
    return Math.round(x * f) / f || 0; // never -0
  };
const r1 = round(1);
const r2 = round(2);
const r3 = round(3);
const r4 = round(4);

const num = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

// --- periods ----------------------------------------------------------------

/** The period of a kind that holds a date. */
export const periodAt = <K extends AnyReportKind>(
  kind: K,
  date: string,
  start: WeekStart = 1
): ReportPeriod<K> =>
  kind === 'day'
    ? { kind, key: date, from: date, to: date }
    : { kind, ...periodOfDay(date, kind as ReportKind, start) };

/**
 * "week" + "2026-W50" or "2026-S50", "month" + "2026-12", "year" + "2026",
 * "day" + "2026-12-10"; else null. A key gives the same days whatever the
 * setting is now.
 */
export function periodOf(kind: unknown, key: unknown): ReportPeriod | null {
  if (typeof key !== 'string') return null;
  let date: string;
  if (kind === 'week') {
    const w = weekOfKey(key);
    return w && { kind, key: w.key, from: w.from, to: w.to };
  }
  if (kind === 'month') {
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(key)) return null;
    date = `${key}-01`;
  } else if (kind === 'year') {
    if (!/^20\d\d$/.test(key)) return null;
    date = `${key}-01-01`;
  } else if (kind === 'day') {
    // 31 February is no day.
    if (!/^20\d\d-\d\d-\d\d$/.test(key)) return null;
    const at = Date.parse(`${key}T12:00:00Z`);
    if (Number.isNaN(at) || addDays(key, 0) !== key) return null;
    date = key;
  } else {
    return null;
  }
  return periodAt(kind, date);
}

/** The one before; of a week the same kind of week. */
export const prevPeriod = <K extends AnyReportKind>(
  p: ReportPeriod<K>
): ReportPeriod<K> => periodAt(p.kind, addDays(p.from, -1), startOfKey(p.key));

/** 0.7.7 (M178): the seven days before a day, to set that day beside. */
export const daysBeforeDay = (p: ReportPeriod): ReportPeriod => ({
  ...p,
  from: addDays(p.from, -7),
  to: addDays(p.from, -1),
});

/** The same month a year before; null for any other kind. */
export function sameLastYear(p: ReportPeriod): ReportPeriod | null {
  if (p.kind !== 'month') return null;
  return periodAt(
    'month',
    `${Number(p.key.slice(0, 4)) - 1}${p.key.slice(4)}-01`
  );
}

export interface ListedPeriod {
  key: string;
  from: string;
  to: string;
  /** Still running. */
  partial: boolean;
  /**
   * 0.6.3: days measured whole; only counted where the choice the page
   * starts with needs it (`countWhole` in read.ts).
   */
  whole?: number;
}

/** Measured, and nearly every quarter of it. */
export const isWhole = (d: Pick<ReportDay, 'q' | 'of'>): boolean =>
  d.q > 0 && d.q >= d.of - MISS_MAX;

/** The periods with a day from `first` to `yesterday`, newest first. */
export function listPeriods(
  first: string,
  yesterday: string,
  start: WeekStart = 1
): { weeks: ListedPeriod[]; months: ListedPeriod[]; years: ListedPeriod[] } {
  const list = (kind: ReportKind): ListedPeriod[] => {
    const out: ListedPeriod[] = [];
    for (let d = yesterday; d >= first; d = addDays(out.at(-1)!.from, -1)) {
      const { key, from, to } = periodAt(kind, d, start);
      out.push({ key, from, to, partial: to > yesterday });
    }
    return out;
  };
  return { weeks: list('week'), months: list('month'), years: list('year') };
}

/** The dates `from` to `to` in pieces of one calendar month. */
export function monthSlices(
  from: string,
  to: string
): Array<{ from: string; to: string }> {
  const out: Array<{ from: string; to: string }> = [];
  for (let d = from; d <= to; d = addDays(out.at(-1)!.to, 1)) {
    const end = periodAt('month', d).to;
    out.push({ from: d, to: end < to ? end : to });
  }
  return out;
}

/** The number of days `from` to `to`, both included. */
export const daysIn = (from: string, to: string): number =>
  to < from
    ? 0
    : Math.round(
        (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) /
          86_400_000
      ) + 1;

const enough = (days: number, span: number): boolean =>
  days >= MIN_COMPARE_DAYS && days >= COMPARE_SHARE * span;
/** Enough whole days (of `span`) to set its mean day beside another. */
export const comparable = (t: ReportTotals, span: number): boolean =>
  enough(t.fullDays, span);
/** The same for the costs: enough whole days with their prices. */
export const comparableCosts = (t: ReportTotals, span: number): boolean =>
  enough(t.netDays, span);

// --- adding up --------------------------------------------------------------

/** A mean that is added to. */
class Mean {
  n = 0;
  sum = 0;
  add(v: number | null | undefined): void {
    if (!num(v)) return;
    this.n++;
    this.sum += v;
  }
  get(digits: (x: number) => number): number | null {
    return this.n === 0 ? null : digits(this.sum / this.n);
  }
}

const means = (n: number): Mean[] =>
  Array.from({ length: n }, () => new Mean());

/** Kept per date: small, a year is 366 of these. */
interface DateNote {
  measured: boolean;
  of: number;
  priced: boolean;
}

/** One column: a day or a month. */
class Column {
  readonly fl = Array<number>(7).fill(0);
  gi = 0;
  go = 0;
  days = 0;
  fullDays = 0;
  eur: number | null = null;
  readonly price = new Mean();
  low = Infinity;
  high = -Infinity;
  readonly temp = new Mean();
}

const houseOf = (fl: readonly number[]): number => fl[0]! + fl[3]! + fl[5]!;
const sunOf = (fl: readonly number[]): number => fl[0]! + fl[1]! + fl[2]!;
const pctOf = (x: number, of: number): number | null =>
  of > 0 ? Math.min(100, Math.max(0, Math.round((x / of) * 100))) : null;

export interface ReportFinish {
  prev: ReportTotals | null;
  lastYear: ReportTotals | null;
  app: string;
  madeAt: number;
  /** The first day of a week now (app setting). */
  weekStart: WeekStart;
  /** The capacity on tab Instellingen, kWh. */
  capKwh: number;
  /** The names now, by signal id; else the last name in the rows. */
  names: ReadonlyMap<number, string>;
}

export class Accumulator {
  private readonly dates = new Map<string, DateNote>();
  private readonly evals = new Map<string, ReportEval>();
  private readonly cols = new Map<string, Column>();

  private readonly fl = Array<number>(7).fill(0);
  private gi = 0;
  private go = 0;
  private days = 0;
  private fullDays = 0;
  private fullHouse = 0;
  private fullSun = 0;
  private fullIn = 0;
  private fullOut = 0;
  private buy = 0;
  private sell = 0;
  private boughtKwh = 0;
  private pricedDays = 0;
  private partPricedDays = 0;
  private readonly netDay = new Mean();

  private readonly priceMean = new Mean();
  private low: [number, string, string] | null = null;
  private high: [number, string, string] | null = null;
  private negDays = 0;

  private readonly dev = new Map<
    number,
    {
      id: number;
      name: string;
      at: string;
      kwh: number;
      eur: number | null;
      est: boolean;
    }
  >();
  private devMost = 0;
  private beyondKwh = 0;

  private readonly base = new Mean();
  private readonly hHouse = means(24);
  private readonly hSun = means(24);
  private readonly week = Array.from({ length: 7 }, () => means(24));
  private exp = { days: 0, exp: 0, real: 0 };
  private readonly rec: ReportData['rec'] = {
    use: null,
    sun: null,
    cheap: null,
    dear: null,
    peak: null,
  };
  private readonly cal = new Map<string, number>();

  private bat = {
    days: 0,
    fullDays: 0,
    in: 0,
    out: 0,
    pv: 0,
    lo: null as number | null,
    hi: null as number | null,
    meter: true,
    count: 1,
    // Over the whole days with a charge at both ends: `sumPeriods` (tab
    // Accu) also takes days with holes, on which the charge can rise
    // without the kWh that went in.
    known: { n: 0, in: 0, out: 0, pv: 0, delta: 0 },
  };
  private readonly ownW = new Mean();

  /**
   * `last`: the last finished day of the period (`to`, or yesterday).
   * `idOf` (0.6.4): whose row it is, when another plug took over; null =
   * nobody's (`alias.ts`).
   */
  constructor(
    private readonly period: ReportPeriod,
    private readonly last: string,
    private readonly idOf: (
      id: number,
      date: string,
      v?: number
    ) => number | null = id => id
  ) {}

  private holds(date: string): boolean {
    return date >= this.period.from && date <= this.last;
  }

  private columnKey(date: string): string {
    return this.period.kind === 'year' ? date.slice(0, 7) : date;
  }

  addDay(d: ReportDay): void {
    if (!this.holds(d.date) || this.dates.has(d.date)) return;
    const measured = d.q > 0;
    const full = isWhole(d);
    this.dates.set(d.date, { measured, of: d.of, priced: d.eur !== null });
    const key = this.columnKey(d.date);
    const col = this.cols.get(key) ?? new Column();
    this.cols.set(key, col);

    // Known without measurements too: the price and the weather.
    if (d.p !== null) {
      const [mean, low, lowAt, high, highAt] = d.p;
      this.priceMean.add(mean);
      col.price.add(mean);
      col.low = Math.min(col.low, low);
      col.high = Math.max(col.high, high);
      if (this.low === null || low < this.low[0]) {
        this.low = [low, d.date, lowAt];
      }
      if (this.high === null || high > this.high[0]) {
        this.high = [high, d.date, highAt];
      }
      if (low <= 0) this.negDays++;
    }
    col.temp.add(d.t);
    if (!measured) return;

    const house = houseOf(d.fl);
    const sun = sunOf(d.fl);
    this.days++;
    col.days++;
    d.fl.forEach((v, i) => {
      this.fl[i]! += v;
      col.fl[i]! += v;
    });
    this.gi += d.gi;
    this.go += d.go;
    col.gi += d.gi;
    col.go += d.go;
    this.cal.set(d.date, house);
    if (d.eur !== null) {
      const net = d.eur[0] - d.eur[1];
      this.pricedDays++;
      if (d.eq < d.q) this.partPricedDays++;
      this.buy += d.eur[0];
      this.sell += d.eur[1];
      this.boughtKwh += d.ek;
      col.eur = (col.eur ?? 0) + net;
    }
    if (full) {
      this.fullDays++;
      col.fullDays++;
      this.fullHouse += house;
      this.fullSun += sun;
      this.fullIn += d.gi;
      this.fullOut += d.go;
      this.records(d, house, sun);
      if (d.ex !== null) {
        this.exp.days++;
        this.exp.exp += d.ex;
        this.exp.real += sun;
      }
    }
    this.devices(d);
    this.battery(d, full);
    this.base.add(d.base);
    const weekHours = this.week[(weekday(d.date) + 6) % 7]!;
    for (let h = 0; h < 24; h++) {
      this.hHouse[h]!.add(d.h[h]);
      this.hSun[h]!.add(d.s[h]);
      weekHours[h]!.add(d.h[h]);
    }
  }

  /** Days come in any order; of two equal ones the first date stays. */
  private records(d: ReportDay, house: number, sun: number): void {
    const { rec } = this;
    const best = (
      old: [string, number] | null,
      v: number,
      sign: 1 | -1
    ): [string, number] =>
      old === null ||
      v * sign > old[1] * sign ||
      (v === old[1] && d.date < old[0])
        ? [d.date, v]
        : old;
    rec.use = best(rec.use, house, 1);
    if (sun > 0) rec.sun = best(rec.sun, sun, 1);
    if (d.eur !== null && d.eq >= d.of - MISS_MAX) {
      const net = d.eur[0] - d.eur[1];
      this.netDay.add(net);
      rec.cheap = best(rec.cheap, net, -1);
      rec.dear = best(rec.dear, net, 1);
    }
    if (d.pk !== null && (rec.peak === null || d.pk[0] > rec.peak[2])) {
      rec.peak = [d.date, d.pk[1], d.pk[0]];
    }
  }

  private devices(d: ReportDay): void {
    const ids = new Set<number>();
    for (const [rowId, name, kwh, eur, est] of d.u) {
      const id = this.idOf(rowId, d.date, d.v);
      // A plug that had stopped: what it showed was not used.
      if (id === null) continue;
      ids.add(id);
      const x = this.dev.get(id) ?? {
        id,
        name,
        at: d.date,
        kwh: 0,
        eur: null,
        est: false,
      };
      if (d.date >= x.at) {
        x.name = name;
        x.at = d.date;
      }
      x.kwh += kwh;
      if (eur !== null) x.eur = (x.eur ?? 0) + eur;
      x.est ||= est === 1;
      this.dev.set(id, x);
    }
    this.devMost = Math.max(this.devMost, ids.size + d.uo[0]);
    this.beyondKwh += d.uo[1];
  }

  private battery(d: ReportDay, full: boolean): void {
    this.bat.count = Math.max(this.bat.count, d.nb);
    if (d.b === null) return;
    const { b } = d;
    const t = this.bat;
    t.days++;
    if (full) t.fullDays++;
    t.in += b.in;
    t.out += b.out;
    t.pv += b.pv;
    if (d.bm === 0) t.meter = false;
    this.ownW.add(b.sb);
    if (b.lo !== null) t.lo = Math.min(t.lo ?? b.lo, b.lo);
    if (b.hi !== null) t.hi = Math.max(t.hi ?? b.hi, b.hi);
    if (full && b.s0 !== null && b.s1 !== null) {
      t.known.n++;
      t.known.in += b.in;
      t.known.out += b.out;
      t.known.pv += b.pv;
      t.known.delta += b.s1 - b.s0;
    }
  }

  /** The newest evaluation of a day last: it replaces the one before. */
  addEval(d: ReportEval): void {
    if (
      !this.holds(d.date) ||
      !num(d.quarters) ||
      !num(d.planned) ||
      !num(d.none?.cost) ||
      !num(d.self?.net) ||
      !num(d.app?.net)
    ) {
      return;
    }
    this.evals.set(d.date, {
      date: d.date,
      quarters: d.quarters,
      planned: d.planned,
      measured: num(d.measured?.net) ? { net: d.measured.net } : null,
      app: { net: d.app.net },
      self: { net: d.self.net },
      none: { cost: d.none.cost },
      ...(num(d.houseKwh) ? { houseKwh: d.houseKwh } : {}),
    });
  }

  totals(): ReportTotals {
    const [, sunBat, sunGrid, batHouse, , , gridBat] = this.fl as [
      number,
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    const house = houseOf(this.fl);
    const sun = sunOf(this.fl);
    const stored = sunBat + gridBat;
    const viaBattery = stored > 0 ? (batHouse * sunBat) / stored : 0;
    const priced = this.pricedDays > 0;
    const perDay = (x: number): number | null =>
      this.fullDays > 0 ? r3(x / this.fullDays) : null;
    return {
      days: this.days,
      fullDays: this.fullDays,
      fl: this.fl.map(r3),
      houseKwh: r3(house),
      sunKwh: r3(sun),
      gridInKwh: r3(this.gi),
      gridOutKwh: r3(this.go),
      housePerDay: perDay(this.fullHouse),
      sunPerDay: perDay(this.fullSun),
      gridInPerDay: perDay(this.fullIn),
      gridOutPerDay: perDay(this.fullOut),
      buyEur: priced ? r4(this.buy) : null,
      sellEur: priced ? r4(this.sell) : null,
      netEur: priced ? r4(this.buy - this.sell) : null,
      netPerDay: this.netDay.get(r4),
      netDays: this.netDay.n,
      pricedDays: this.pricedDays,
      partPricedDays: this.partPricedDays,
      ownPct: pctOf(this.fl[0]! + viaBattery, house),
      sunUsedPct: pctOf(sun - sunGrid, sun),
      paidPerKwh: this.boughtKwh > 0 ? r4(this.buy / this.boughtKwh) : null,
    };
  }

  private cover(): ReportData['cover'] {
    const empty: string[] = [];
    const noPrice: string[] = [];
    const noEval: MissingDay[] = [];
    const span = daysIn(this.period.from, this.last);
    for (let k = 0, d = this.period.from; k < span; k++, d = addDays(d, 1)) {
      const note = this.dates.get(d);
      if (!note?.measured) empty.push(d);
      else if (!note.priced) noPrice.push(d);
      const not = whyNot(d, this.evals.get(d), note?.of ?? 96);
      if (not !== null) noEval.push(not);
    }
    return {
      span,
      full: this.fullDays,
      part: this.days - this.fullDays,
      empty: empty.slice(0, REPORT_LIST_MAX),
      emptyN: empty.length,
      noPrice: noPrice.slice(0, REPORT_LIST_MAX),
      noPriceN: noPrice.length,
      evalDays: span - noEval.length,
      noEval: noEval.slice(0, REPORT_LIST_MAX),
      noEvalN: noEval.length,
    };
  }

  private columns(): ReportData['cols'] {
    const out: ReportData['cols'] = [];
    // 0.7.7 (M178): the hours of one day are not in its row (`hours.ts`).
    if (this.period.kind === 'day') return out;
    const year = this.period.kind === 'year';
    const spans = year
      ? monthSlices(this.period.from, this.last)
      : Array.from({ length: daysIn(this.period.from, this.last) }, (_, k) => {
          const d = addDays(this.period.from, k);
          return { from: d, to: d };
        });
    for (const s of spans) {
      const k = this.columnKey(s.from);
      const c = this.cols.get(k) ?? new Column();
      const whole = c.fullDays === daysIn(s.from, s.to);
      out.push({
        k,
        ...(c.days > 0 && !whole ? { part: 1 as const } : {}),
        fl: c.days > 0 ? c.fl.map(r3) : null,
        gi: r3(c.gi),
        go: r3(c.go),
        eur: c.eur === null ? null : r4(c.eur),
        p: c.price.n > 0 ? [c.price.get(r4)!, r4(c.low), r4(c.high)] : null,
        t: c.temp.get(r1),
      });
    }
    return out;
  }

  private costs(): ReportData['cost'] {
    const used = [...this.evals.values()].filter(
      d => whyNot(d.date, d, 96) === null
    );
    if (used.length === 0) return null;
    const sum = (f: (d: ReportEval) => number): number =>
      r2(used.reduce((t, d) => t + f(d), 0));
    const diff = (d: ReportEval): number => d.measured!.net - d.none.cost;
    return {
      none: sum(d => d.none.cost),
      self: sum(d => d.self.net),
      measured: sum(d => d.measured!.net),
      days: used.length,
      better: used.filter(d => diff(d) < -SAME_EUR).length,
      worse: used.filter(d => diff(d) > SAME_EUR).length,
    };
  }

  private batteryData(capKwh: number): ReportData['bat'] {
    const t = this.bat;
    if (t.days === 0) return null;
    // Without a meter the losses cannot be seen.
    const { efficiency } = correctedEfficiency(
      t.known.in,
      t.known.out,
      t.known.pv,
      t.known.n > 0 && t.meter ? t.known.delta : null,
      capKwh
    );
    return {
      inKwh: r3(t.in),
      outKwh: r3(t.out),
      pvKwh: r3(t.pv),
      effPct: efficiency === null ? null : Math.round(efficiency * 100),
      ownW: t.meter ? this.ownW.get(r1) : null,
      cycles: capKwh > 0 ? r1(t.out / capKwh) : null,
      capKwh,
      lo: t.lo,
      hi: t.hi,
      fullDays: t.fullDays,
      meter: t.meter,
      count: t.count,
    };
  }

  /** The report, or null when no day of the period was measured. */
  finish(o: ReportFinish): ReportData | null {
    if (this.days === 0) return null;
    const { kind, key, from, to } = this.period;
    const { fl } = this;
    const house = houseOf(fl);

    const all = [...this.dev.values()].sort(
      (a, b) => b.kwh - a.kwh || a.id - b.id
    );
    const top = all.slice(0, REPORT_DEV_MAX);
    const kwh = (list: ReadonlyArray<{ kwh: number }>): number =>
      list.reduce((t, x) => t + x.kwh, 0);
    const named = kwh(top);
    const other = kwh(all.slice(REPORT_DEV_MAX)) + this.beyondKwh;
    const over = named + other > house * 1.01;
    const rest = Math.max(0, house - named - other);
    const inDonut = top.slice(0, DONUT_DEVICES);

    const day = kind === 'day';
    const more = kind !== 'week';
    const rounded = (list: readonly Mean[]): Array<number | null> =>
      list.map(m => m.get(Math.round));
    const hours = {
      house: rounded(this.hHouse),
      sun: rounded(this.hSun),
    };
    const rec2 = (
      r: [string, number] | null,
      f: (x: number) => number
    ): [string, number] | null => (r === null ? null : [r[0], f(r[1])]);
    return {
      v: 1,
      kind,
      key,
      from,
      to,
      last: this.last,
      partial: this.last < to,
      ws: kind === 'week' ? startOfKey(key) : o.weekStart,
      app: o.app,
      madeAt: o.madeAt,
      cover: this.cover(),
      tot: this.totals(),
      prev: o.prev,
      lastYear: o.lastYear,
      mix: {
        house: shares([
          ['sun', fl[0]!],
          ['battery', fl[3]!],
          ['grid', fl[5]!],
        ]),
        sun: shares([
          ['house', fl[0]!],
          ['battery', fl[1]!],
          ['grid', fl[2]!],
        ]),
        devices:
          over || all.length === 0
            ? []
            : shares([
                ...inDonut.map((d, i): [string, number] => [`dev:${i}`, d.kwh]),
                ['others', named + other - kwh(inDonut)],
                ['rest', rest],
              ]),
      },
      cols: this.columns(),
      price:
        this.low === null || this.high === null
          ? null
          : {
              mean: this.priceMean.get(r4)!,
              low: this.low,
              high: this.high,
              negDays: this.negDays,
              days: this.priceMean.n,
            },
      cost: this.costs(),
      bat: this.batteryData(o.capKwh),
      dev: top.map(d => ({
        name: o.names.get(d.id) ?? d.name,
        kwh: r3(d.kwh),
        eur: d.eur === null ? null : r4(d.eur),
        ...(d.est ? { est: 1 as const } : {}),
      })),
      devOther: {
        n: Math.max(all.length, this.devMost) - top.length,
        kwh: r3(other),
      },
      restKwh: r3(rest),
      over,
      base:
        this.base.n === 0
          ? null
          : { w: this.base.get(Math.round)!, nights: this.base.n },
      hours: more ? hours : null,
      grid: more && !day ? this.week.map(rounded) : null,
      sunExp:
        this.exp.days === 0
          ? null
          : {
              days: this.exp.days,
              exp: r3(this.exp.exp),
              real: r3(this.exp.real),
            },
      rec: {
        // One day is always its own best and its own worst.
        use: day ? null : rec2(this.rec.use, r3),
        sun: day ? null : rec2(this.rec.sun, r3),
        cheap: day ? null : rec2(this.rec.cheap, r4),
        dear: day ? null : rec2(this.rec.dear, r4),
        peak: this.rec.peak,
      },
      cal:
        kind === 'year'
          ? Array.from({ length: daysIn(from, to) }, (_, k) => {
              const v = this.cal.get(addDays(from, k));
              return v === undefined ? null : r3(v);
            })
          : null,
    };
  }
}

/** Parts below half a Wh are rounding, not a slice. */
const shares = (parts: ReadonlyArray<[string, number]>): MixPart[] =>
  mixShares(parts.map(([key, v]) => ({ key, v: r3(v) })));
