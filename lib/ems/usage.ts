import { localDateStart, nextLocalDayStart } from '../db/time';
import type { Aggregate, Storage } from '../db/types';
import { addDays } from '../roles/battery-periods';
import {
  EFF_BACK_DAYS,
  keptEffDays,
  measuredRestW,
} from './battery-efficiency';
import type { ApplianceDevice } from './appliances';
import { capEstimates } from './lamps';
import {
  NIGHT_QUARTERS,
  type DayLoad,
  type GapCause,
  type NightGaps,
} from './learner';
import { namedUse, type NamedUse, type PeakName } from './peak-names';
import { localTime } from './planner';
import { ACTUAL_LOG_KEY, PRICE_SOURCE, type LoggedPrices } from './price-log';
import { keptPeaks } from './unknown-peaks';
import { behindLines, type BehindLine } from './usage-behind';

/**
 * 0.4.14 (owner, 12-12, inspired by the Energie Dashboard app):
 * what the house always uses (sluipverbruik) and what each plug used.
 *
 * Sluipverbruik of a day = the mean of the QUIET_N quietest quarters of the
 * house between 00:00 and 06:00: at night there is no sun (no hanging solar
 * reading) and little cooking or washing. Over the last days the
 * middle night, so one odd night does not decide it; what was on comes
 * from that same night, so the parts add up to the number. Measured 10–12 Dec:
 * 142, 131 and 218 W; the plug Servers used 66 W on most nights and 148 W on
 * a few (Insights).
 *
 * 0.4.27 (owner, 15-12: 13-12 was missing, "een reden erbij zetten waarom
 * een dag niet vermeld wordt"): a night is judged on its own quarters, not
 * on the whole day. Until then a day with more than 6 missing quarters
 * vanished without a word (13-12: the battery's plug lost its power from
 * 04:26 to 07:50, 13 quarters; its night still had 18 of 24). The list is
 * now the last 7 calendar nights; one with too little says what was
 * missing (`gap`). Quarters in which the battery starts or stops charging
 * are left out when enough steady ones remain: such a quarter can be 171 W
 * off, and the quietest quarters pick exactly those that came out too low
 * (4-12: 111 W instead of 135 W).
 *
 * The house per quarter comes from the consumption profile (`learner.ts`:
 * grid counters, AC solar, battery socket, hanging solar filtered), the
 * plugs from their own quarter values, the prices from the real prices the
 * app keeps per day (`price-log.ts`). A plug that sits behind another
 * (`parent`) or is set to "Niet gebruiken" is left out, so nothing counts
 * twice. Reads only.
 *
 * 0.4.29: lamps without a meter of which the user filled in the watts
 * stand between the plugs, marked `est` (estimated); they only take from
 * what the plugs leave (`lamps.ts`).
 *
 * 0.6.10: a plug behind another one is still no row and in no sum; it is
 * named under the one in front (`usage-behind.ts`).
 */

export const USAGE_DAYS = 7;
const QUIET_N = 4;
/** A night needs this many quarters with a value. */
const MIN_NIGHT = 12;
/** 0.4.27: only the steady quarters, when there are at least this many. */
const MIN_STEADY = 8;
/** 0.4.27: a night that misses more than an hour says so. */
const FULL_NIGHT = 20;
/** 0.6.10: plugs that differ less than this (W) do not contradict. */
const BEHIND_SLACK_W = 1;
/** A day counts when the house has a value in this many quarters. */
const MIN_DAY = 88;
const QUARTER_H = 0.25;
const W_TO_KWH_YEAR = 8.76;

export interface UsagePlug {
  id: string;
  name: string;
  kwh: number;
  eur: number | null;
  /** Share of the house, %. */
  pct: number | null;
  /** 0.4.29: estimated (a lamp without a meter), not measured. */
  est?: true;
  /** 0.4.29: recognised by its power (a peak the user gave a name). */
  peak?: true;
  /** 0.7.2: of a plug that stopped then (epoch s): only recognised since. */
  lost?: number;
  /** 0.7.2: … until then: that plug measures it again (epoch s). */
  back?: number;
  /** 0.6.10: what sits behind it (kWh), in its own number already. */
  behind?: BehindLine[];
}

/** What was on in the quiet quarters of a night, W. */
export interface BasePart {
  name: string;
  w: number;
  /** 0.4.29: estimated, not measured. */
  est?: true;
  /** 0.6.10: what sits behind it (W), in its own number already. */
  behind?: BehindLine[];
}

export interface UsagePeriod {
  days: number;
  houseKwh: number;
  eur: number | null;
  plugs: UsagePlug[];
  restKwh: number;
  restPct: number | null;
  /**
   * 0.4.28: the amount for the rest: the total minus the plugs as
   * shown, so the card adds up; null when an amount is not known.
   */
  restEur?: number | null;
  /** 0.6.10: lines that cannot be right, of plugs too small for a row. */
  loose?: BehindLine[];
  /** 0.4.27: the day of `yesterday`: not always the day before today. */
  date?: string;
  /**
   * 0.4.28: of `week`: the first and the last day looked at, and the
   * days in between that do not count (under MIN_DAY quarters).
   */
  from?: string;
  to?: string;
  missing?: string[];
}

export interface UsageView {
  /** Nights with a number (at most USAGE_DAYS). */
  days: number;
  /** Sluipverbruik: the middle night of the last days, W. */
  baseW: number | null;
  baseKwhYear: number | null;
  baseEurYear: number | null;
  /** Mean import price of those days, € per kWh. */
  priceAvg: number | null;
  /** The night `baseW` is from (the middle one of the last days). */
  baseDate: string | null;
  /** The plugs at that night's quiet moments, W. */
  basePlugs: BasePart[];
  /** What no plug measures at those moments, W. */
  baseRestW: number | null;
  /**
   * Oldest first. 0.4.15 (owner, 12-12: "de dagen aanklikken"): per night
   * also what was on then (plugs ≥ 1 W, biggest first) and the rest.
   * 0.4.27: the last calendar nights; `gap` = what was missing: with a
   * number the night counts on `valid` of its 24 quarters, without one
   * (`baseW` null) it has too few.
   */
  perDay: Array<{
    date: string;
    baseW: number | null;
    plugs?: BasePart[];
    restW?: number;
    /** 0.6.10: as `UsagePeriod.loose`. */
    loose?: BehindLine[];
    gap?: GapCause;
    valid?: number;
  }>;
  yesterday: UsagePeriod | null;
  week: UsagePeriod | null;
  /** 0.5.4: the battery's own stand-by, a row of its own. */
  battery?: BatteryBase | null;
}

/** 0.6.10: a plug behind another one, per quarter (W). */
export interface BehindSeries {
  id: string;
  name: string;
  parent: string;
  w: ReadonlyArray<number | null>;
}

/** One completed day: the house and the plugs per quarter (W). */
export interface UsageDayInput {
  date: string;
  house: ReadonlyArray<number | null>;
  plugs: ReadonlyArray<{
    id: string;
    name: string;
    w: ReadonlyArray<number | null>;
    est?: true;
  }>;
  /** 0.6.10: the plugs behind another one: named there, never counted. */
  behind?: readonly BehindSeries[];
  /** 0.4.29: the peaks with a name; not in what is on at night. */
  named?: readonly NamedUse[];
  /** Import price per quarter, € per kWh; null when not known. */
  prices: ReadonlyArray<number | null> | null;
  /** 0.4.27: what the night missed, and its quarters that are not steady. */
  night?: NightGaps;
  unsteady?: readonly number[];
}

const r1 = (x: number): number => Math.round(x * 10) / 10;

/**
 * 0.6.0: the part of the always-on use that no plug measures ("niet
 * gemeten", "de rest"), W: the measured use minus all plugs, rounded once,
 * here. Tab Apparaten showed 29 W and the widget 30 W for the same night:
 * the widget subtracted the plugs after rounding each. `more` = plugs
 * that are counted with the rest because they are not shown apart (the
 * widget shows only the biggest few).
 */
export function baseRest(
  baseW: number,
  plugs: ReadonlyArray<{ w: number }>,
  more: ReadonlyArray<{ w: number }> = []
): number {
  const sum = (list: ReadonlyArray<{ w: number }>): number =>
    list.reduce((t, p) => t + p.w, 0);
  return Math.round(Math.max(0, baseW - sum(plugs)) + sum(more));
}
const r2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * The quarters (indexes) of the quietest night quarters, or null. 0.4.27:
 * out of the steady ones when there are enough (a battery that starts or
 * stops makes a quarter look too quiet), else out of all of them.
 */
export function quietQuarters(
  house: ReadonlyArray<number | null>,
  unsteady: readonly number[] = []
): number[] | null {
  const night: Array<[number, number]> = [];
  for (let k = 0; k < NIGHT_QUARTERS && k < house.length; k++) {
    const v = house[k];
    if (v !== null && v !== undefined && Number.isFinite(v)) night.push([k, v]);
  }
  if (night.length < MIN_NIGHT) return null;
  const steady = night.filter(x => !unsteady.includes(x[0]));
  return (steady.length >= MIN_STEADY ? steady : night)
    .sort((a, b) => a[1] - b[1] || a[0] - b[0])
    .slice(0, QUIET_N)
    .map(x => x[0]);
}

/** 0.4.27: what a night missed most, for the line on the page. */
export function mainGap(night: NightGaps): GapCause {
  let best: GapCause = 'battery';
  for (const k of Object.keys(night.no) as GapCause[]) {
    if (night.no[k] > night.no[best]) best = k;
  }
  return best;
}

/** The gap fields of a night in `perDay`, or none when it is whole. */
function gapFields(
  night: NightGaps | undefined
): { gap: GapCause; valid: number } | null {
  return night === undefined || night.valid >= FULL_NIGHT
    ? null
    : { gap: mainGap(night), valid: night.valid };
}

function mean(xs: readonly number[]): number | null {
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
}

/** kWh and € of one series of quarters (W), with the day's prices. */
function energy(
  w: ReadonlyArray<number | null>,
  prices: ReadonlyArray<number | null> | null,
  fallbackPrice: number | null
): { kwh: number; eur: number | null } {
  let kwh = 0;
  let eur = 0;
  let priced = true;
  w.forEach((v, k) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return;
    const e = (Math.max(0, v) * QUARTER_H) / 1000;
    kwh += e;
    const p = prices?.[k] ?? fallbackPrice;
    if (p === null || p === undefined) priced = false;
    else eur += e * p;
  });
  return { kwh, eur: priced ? eur : null };
}

/** 0.4.29: a mark on an estimated or recognised one, none on a measured one. */
const mark = (p: {
  est?: true;
  peak?: true;
  lost?: number;
  back?: number;
}): Pick<UsagePlug, 'est' | 'peak' | 'lost' | 'back'> => ({
  ...(p.est ? { est: true } : {}),
  ...(p.peak ? { peak: true } : {}),
  ...(p.lost !== undefined ? { lost: p.lost } : {}),
  ...(p.back !== undefined ? { back: p.back } : {}),
});

/** 0.6.10: the lines that cannot be right, of the plugs without a row. */
function looseLines(
  small: ReadonlyArray<{ behind?: BehindLine[] }>
): { loose: BehindLine[] } | null {
  const loose = small.flatMap(p => (p.behind ?? []).filter(l => l.odd));
  return loose.length === 0 ? null : { loose };
}

/** The use of some days together; null without a day. */
export function period(
  days: readonly UsageDayInput[],
  dayPrice: (d: UsageDayInput) => number | null
): UsagePeriod | null {
  if (days.length === 0) return null;
  let houseKwh = 0;
  let houseEur: number | null = 0;
  type Sum = UsagePlug & { eurOk: boolean };
  const plugs = new Map<string, Sum>();
  // 0.6.10: apart from the plugs, so no sum can take them along.
  const behind = new Map<string, Sum & { parent: string; seen: boolean }>();
  let quarters = 0;
  for (const d of days) {
    const fb = dayPrice(d);
    quarters += d.house.filter(v => v !== null).length;
    for (const p of d.behind ?? []) {
      const e = energy(p.w, d.prices, fb);
      const acc = behind.get(p.id) ?? {
        id: p.id,
        name: p.name,
        parent: p.parent,
        kwh: 0,
        eur: 0,
        pct: null,
        eurOk: true,
        seen: false,
      };
      acc.kwh += e.kwh;
      if (e.eur === null) acc.eurOk = false;
      else acc.eur = (acc.eur ?? 0) + e.eur;
      acc.seen ||= p.w.some(v => v !== null);
      behind.set(p.id, acc);
    }
    const h = energy(d.house, d.prices, fb);
    houseKwh += h.kwh;
    houseEur = houseEur === null || h.eur === null ? null : houseEur + h.eur;
    for (const p of [...d.plugs, ...(d.named ?? [])]) {
      const e = energy(p.w, d.prices, fb);
      const acc: Sum = plugs.get(p.id) ?? {
        id: p.id,
        name: p.name,
        kwh: 0,
        eur: 0,
        pct: null,
        eurOk: true,
      };
      // 0.7.2: measured first, and only recognised since: the mark as well.
      const marks = mark(p);
      if (marks.lost !== undefined) delete acc.back; // lost once more
      Object.assign(acc, marks);
      acc.kwh += e.kwh;
      if (e.eur === null) acc.eurOk = false;
      else acc.eur = (acc.eur ?? 0) + e.eur;
      plugs.set(p.id, acc);
    }
  }
  const lines = behindLines(
    [...plugs.values()].map(p => ({ id: p.id, name: p.name, v: p.kwh })),
    [...behind.values()].map(p => ({
      id: p.id,
      name: p.name,
      parent: p.parent,
      v: p.seen ? p.kwh : null,
      eur: p.eurOk && p.eur !== null ? r2(p.eur) : null,
    })),
    (BEHIND_SLACK_W * quarters * QUARTER_H) / 1000
  );
  const under = (id: string): Pick<UsagePlug, 'behind'> => {
    const of = lines.get(id);
    return of === undefined ? {} : { behind: of };
  };
  const list: UsagePlug[] = [...plugs.values()]
    .filter(p => p.kwh >= 0.005)
    .map(p => ({
      id: p.id,
      name: p.name,
      kwh: r2(p.kwh),
      eur: p.eurOk && p.eur !== null ? r2(p.eur) : null,
      pct: houseKwh > 0 ? Math.round((p.kwh / houseKwh) * 100) : null,
      ...mark(p),
      ...under(p.id),
    }))
    .sort((a, b) => b.kwh - a.kwh);
  const plugKwh = [...plugs.values()].reduce((s, p) => s + p.kwh, 0);
  const restKwh = Math.max(0, houseKwh - plugKwh);
  const restEur =
    houseEur === null || list.some(p => p.eur === null)
      ? null
      : r2(
          Math.max(
            0,
            list.reduce((s, p) => s - p.eur!, r2(houseEur))
          )
        );
  return {
    days: days.length,
    houseKwh: r2(houseKwh),
    eur: houseEur === null ? null : r2(houseEur),
    plugs: list,
    restKwh: r2(restKwh),
    restPct: houseKwh > 0 ? Math.round((restKwh / houseKwh) * 100) : null,
    restEur,
    ...looseLines(
      [...plugs.values()].filter(p => p.kwh < 0.005).map(p => under(p.id))
    ),
  };
}

/** Sluipverbruik and use per plug from completed days, oldest first. */
export function usageFrom(days: readonly UsageDayInput[]): UsageView {
  const used = days.slice(-USAGE_DAYS);
  const perDay: UsageView['perDay'] = [];
  // Each night with its own split, so the parts add up to its number.
  const nights: Array<{
    date: string;
    base: number;
    plugs: BasePart[];
  }> = [];
  const allPrices: number[] = [];
  for (const d of used) {
    for (const p of d.prices ?? []) {
      if (p !== null && Number.isFinite(p)) allPrices.push(p);
    }
    const qs = quietQuarters(d.house, d.unsteady);
    if (qs === null) {
      perDay.push({ date: d.date, baseW: null, ...gapFields(d.night) });
      continue;
    }
    const base = mean(qs.map(k => d.house[k]!))!;
    const quietW = (w: ReadonlyArray<number | null>): number | null =>
      mean(
        qs
          .map(k => w[k])
          .filter((v): v is number => v !== null && v !== undefined)
          .map(v => Math.max(0, v))
      );
    const lines = behindLines(
      d.plugs.map(p => ({ id: p.id, name: p.name, v: quietW(p.w) ?? 0 })),
      (d.behind ?? []).map(({ w, ...p }) => ({ ...p, v: quietW(w) })),
      BEHIND_SLACK_W
    );
    const night = {
      date: d.date,
      base,
      plugs: d.plugs.map((p): BasePart => {
        const behind = lines.get(p.id);
        return {
          name: p.name,
          w: quietW(p.w) ?? 0,
          ...mark(p),
          ...(behind === undefined ? {} : { behind }),
        };
      }),
    };
    nights.push(night);
    perDay.push({
      date: d.date,
      baseW: Math.round(base),
      plugs: night.plugs
        .map(p => ({ ...p, w: r1(p.w) }))
        .filter(p => p.w >= 1)
        .sort((a, b) => b.w - a.w),
      restW: baseRest(base, night.plugs),
      ...looseLines(night.plugs.filter(p => r1(p.w) < 1)),
      ...gapFields(d.night),
    });
  }
  // The middle night (the lower one of two): its number and what was on.
  const mid =
    nights.length === 0
      ? null
      : [...nights].sort(
          (a, b) => a.base - b.base || (a.date < b.date ? -1 : 1)
        )[Math.floor((nights.length - 1) / 2)]!;
  const baseW = mid === null ? null : mid.base;
  const priceAvg = mean(allPrices);
  const basePlugs = (mid?.plugs ?? [])
    .map(p => ({ ...p, w: r1(p.w) }))
    .filter(p => p.w >= 1)
    .sort((a, b) => b.w - a.w);
  const baseRestW = mid === null ? null : baseRest(mid.base, mid.plugs);
  const dayPrice = (d: UsageDayInput): number | null => {
    const ps = (d.prices ?? []).filter(
      (p): p is number => p !== null && Number.isFinite(p)
    );
    return mean(ps) ?? priceAvg;
  };
  const complete = used.filter(
    d => d.house.filter(v => v !== null).length >= MIN_DAY
  );
  const last = complete[complete.length - 1];
  const week = period(complete, dayPrice);
  return {
    days: nights.length,
    baseW: baseW === null ? null : Math.round(baseW),
    baseKwhYear: baseW === null ? null : Math.round(baseW * W_TO_KWH_YEAR),
    baseEurYear:
      baseW === null || priceAvg === null
        ? null
        : Math.round(baseW * W_TO_KWH_YEAR * priceAvg),
    priceAvg: priceAvg === null ? null : Math.round(priceAvg * 1000) / 1000,
    baseDate: mid?.date ?? null,
    basePlugs,
    baseRestW,
    perDay,
    yesterday: last ? { ...period([last], dayPrice)!, date: last.date } : null,
    week:
      week === null
        ? null
        : {
            ...week,
            from: used[0]!.date,
            to: used[used.length - 1]!.date,
            missing: used.filter(d => !complete.includes(d)).map(d => d.date),
          },
  };
}

/**
 * 0.4.27: the last USAGE_DAYS calendar nights up to `last`, one entry per
 * date, from the app's own days. A date without a record gets an empty day
 * ("the app recorded nothing"); nights before the first one the app
 * recorded anything in are left out (it was not installed yet).
 */
function lastNights(own: readonly DayLoad[], last: string): DayLoad[] {
  const first = [...own]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .find(d => !d.night || d.night.no.app < NIGHT_QUARTERS)?.date;
  if (first === undefined) return [];
  const byDate = new Map(own.map(d => [d.date, d]));
  const out: DayLoad[] = [];
  for (let i = USAGE_DAYS - 1; i >= 0; i--) {
    const date = addDays(last, -i);
    if (date < first) continue;
    out.push(
      byDate.get(date) ?? {
        date,
        wd: '',
        load: [],
        fallbackQuarters: 0,
        badQuarters: 0,
        source: 'quarters',
        night: {
          valid: 0,
          no: { battery: 0, grid: 0, solar: 0, bad: 0, app: NIGHT_QUARTERS },
        },
      }
    );
  }
  return out;
}

/** A recorded device of which the use is shown. */
export type UseSource = Pick<ApplianceDevice, 'id' | 'name' | 'signalId'>;

/** The plugs that count: not behind another one, not "Niet gebruiken". */
export function countedPlugs(
  plugs: readonly ApplianceDevice[]
): ApplianceDevice[] {
  return plugs.filter(p => p.role !== 'off' && p.parent === null);
}

/**
 * 0.6.10: the plugs behind another one. One on "Niet gebruiken" stays in the
 * list, to know what is in front of what, but is not read (`usePerBehind`).
 */
export function plugsBehind(
  plugs: readonly ApplianceDevice[]
): ApplianceDevice[] {
  return plugs.filter(p => p.parent !== null);
}

/** 0.6.10: the plugs behind another one, of one day per quarter. */
export function usePerBehind(
  behind: readonly ApplianceDevice[],
  rows: readonly Aggregate[],
  timeZone: string
): BehindSeries[] {
  const read = behind.filter(p => p.role !== 'off');
  const use = new Map(
    usePerDevice([], read, [], rows, timeZone).map(p => [p.id, p.w] as const)
  );
  return behind.map(p => ({
    id: p.id,
    name: p.name,
    parent: p.parent!,
    w: use.get(p.id) ?? [],
  }));
}

/**
 * The plugs and (0.4.29) the lamps of one day per quarter, from the quarter
 * values of their signals. The lamps fit in what the plugs leave.
 */
export function usePerDevice(
  house: UsageDayInput['house'],
  plugs: readonly UseSource[],
  lamps: readonly UseSource[],
  rows: readonly Aggregate[],
  timeZone: string
): UsageDayInput['plugs'] {
  const w = new Map<number, Array<number | null>>();
  const empty = (): Array<number | null> => Array<number | null>(96).fill(null);
  for (const a of rows) {
    if (a.n <= 0 || a.mean === null) continue;
    const slot = localTime(a.ts * 1000, timeZone).slot;
    const list = w.get(a.signalId) ?? empty();
    if (slot >= 0 && slot < 96) list[slot] = a.mean;
    w.set(a.signalId, list);
  }
  const one = (p: UseSource) => ({
    id: p.id,
    name: p.name,
    w: w.get(p.signalId) ?? empty(),
  });
  const measured = plugs.map(one);
  const asked = lamps.map(one);
  const fit = capEstimates(
    house,
    measured.map(p => p.w),
    asked.map(p => p.w)
  );
  return [
    ...measured,
    ...asked.map((p, i) => ({ ...p, w: fit[i]!, est: true as const })),
  ];
}

/**
 * Reads what `usageFrom` needs: per completed day of the profile (the
 * app's own quarters, not Insights hours) the plugs' quarter values, one
 * read per day, and the kept real prices. 0.4.27: `short` = the own days
 * the profile left out (too few quarters), `today` = the local date the
 * days were read on (without it, up to the newest day). 0.4.29: `lamps` =
 * the recorded lamps that count, `names` = the peaks the user gave a name.
 */
export function usageView(
  storage: Storage,
  learned: readonly DayLoad[],
  plugs: readonly ApplianceDevice[],
  timeZone: string,
  short: readonly DayLoad[] = [],
  today: string | null = null,
  lamps: readonly UseSource[] = [],
  names: readonly PeakName[] = []
): UsageView {
  const all = [...learned.filter(d => d.source === 'quarters'), ...short];
  const newest = all.reduce((m, d) => (d.date > m ? d.date : m), '');
  const own =
    all.length === 0
      ? []
      : lastNights(all, today === null ? newest : addDays(today, -1));
  const counted = countedPlugs(plugs);
  const behind = plugsBehind(plugs);
  const ids = [...counted, ...behind, ...lamps].map(p => p.signalId);
  const firstS = own.length > 0 ? localDateStart(own[0]!.date, timeZone) : null;
  const lastS =
    own.length > 0 ? localDateStart(own[own.length - 1]!.date, timeZone) : null;
  const prices =
    firstS !== null && lastS !== null
      ? keptPrices(storage, firstS, lastS)
      : new Map<string, Array<number | null>>();
  const peaks =
    names.length > 0 && firstS !== null && lastS !== null
      ? keptPeaks(storage, firstS, lastS + 1)
      : null;
  const days: UsageDayInput[] = [];
  for (const d of own) {
    const start = localDateStart(d.date, timeZone);
    if (start === null) continue;
    const end = nextLocalDayStart(start, timeZone);
    // A night without a number needs no plugs: its day is not complete either.
    const some = ids.length > 0 && quietQuarters(d.load) !== null;
    const rows = some
      ? storage.readAggregatesFor('quarter', ids, start, end)
      : [];
    const use = usePerDevice(d.load, counted, lamps, rows, timeZone);
    const seen = peaks?.get(d.date) ?? [];
    const named = namedUse(d.load, use, seen, names, timeZone);
    days.push({
      date: d.date,
      house: d.load,
      plugs: use,
      ...(behind.length > 0
        ? { behind: usePerBehind(behind, rows, timeZone) }
        : {}),
      ...(named.length > 0 ? { named } : {}),
      prices: prices.get(d.date) ?? null,
      ...(d.night ? { night: d.night } : {}),
      ...(d.unsteady ? { unsteady: d.unsteady } : {}),
    });
  }
  return usageFrom(days);
}

/**
 * The real import prices per quarter the app kept (`price-log.ts`), per
 * local date, for the days starting in [firstS, lastS]. A row is kept the
 * afternoon before its day, hence the look back.
 */
export function keptPrices(
  storage: Storage,
  firstS: number,
  lastS: number
): Map<string, Array<number | null>> {
  return keptLog(storage, firstS, lastS, v => v.prices);
}

/**
 * 0.4.22: the market prices per quarter the app kept, per
 * local date (rows from 0.4.22 on; older rows have none).
 */
export function keptSpots(
  storage: Storage,
  firstS: number,
  lastS: number
): Map<string, Array<number | null>> {
  return keptLog(storage, firstS, lastS, v => v.spots);
}

function keptLog(
  storage: Storage,
  firstS: number,
  lastS: number,
  pick: (v: LoggedPrices) => unknown
): Map<string, Array<number | null>> {
  const out = new Map<string, Array<number | null>>();
  for (const row of storage.readContextFor(
    [PRICE_SOURCE],
    firstS - 3 * 86400,
    lastS + 86400,
    ACTUAL_LOG_KEY
  )) {
    try {
      const v = JSON.parse(row.value ?? '') as LoggedPrices;
      const list = typeof v?.date === 'string' ? pick(v) : undefined;
      // The newest row of a date wins (rows come oldest first).
      if (Array.isArray(list)) out.set(v.date, list as Array<number | null>);
    } catch {
      // a damaged row: that day without prices
    }
  }
  return out;
}

// --- 0.5.4: the battery itself as a row of Sluipverbruik ---------

/**
 * The battery's own use: always on, also when it does nothing. With a meter
 * at its socket the house is measured without it (`apart`): then it is a
 * row of its own, not part of the number at the top. Without such a meter
 * the app takes the battery's own power, and the stand-by ends up in the
 * house. The watts: measured while standing still (`measuredRestW`), else
 * the setting "own use" on tab Instellingen (`measured` false, ◐). Per year
 * by the same rule as `baseKwhYear` and `baseEurYear`.
 */
export interface BatteryBase {
  /** W, one decimal. */
  w: number;
  measured: boolean;
  apart: boolean;
  kwhYear: number;
  eurYear: number | null;
}

export function batteryBase(
  restW: number | null,
  ownW: number | null | undefined,
  priceAvg: number | null,
  apart: boolean
): BatteryBase | null {
  const ok = (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v > 0;
  const measured = ok(restW);
  const w = measured ? restW : ok(ownW) ? ownW : null;
  if (w === null) return null;
  return {
    w: Math.round(w * 10) / 10,
    measured,
    apart,
    kwhYear: Math.round(w * W_TO_KWH_YEAR),
    eurYear:
      typeof priceAvg === 'number' && Number.isFinite(priceAvg)
        ? Math.round(w * W_TO_KWH_YEAR * priceAvg)
        : null,
  };
}

/**
 * The usage view with the battery's row: its stand-by from the kept days of
 * the efficiency (`battery-efficiency.ts`, as tab Accu), the price of the
 * view. `apart` = a meter at the battery's socket (tab Bronnen).
 */
export function withBatteryBase(
  view: UsageView,
  storage: Pick<Storage, 'readContextFor'>,
  batteryId: string,
  ownW: number | null | undefined,
  nowS: number,
  apart: boolean
): UsageView {
  const days =
    batteryId === ''
      ? []
      : keptEffDays(
          storage as Storage,
          batteryId,
          nowS - (EFF_BACK_DAYS + 1) * 86_400,
          nowS
        );
  return {
    ...view,
    battery: batteryBase(measuredRestW(days), ownW, view.priceAvg, apart),
  };
}
