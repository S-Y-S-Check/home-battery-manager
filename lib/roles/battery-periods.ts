import { localDate, localDateStart, nextLocalDayStart } from '../db/time';
import type { ContextRow, Storage } from '../db/types';
import { weekAt, type WeekStart } from '../week';
import {
  BALANCE_VERSION,
  correctedEfficiency,
  dailyBalance,
  socDelta,
  type BalanceDay,
  type BalanceKeys,
  type EfficiencyWhy,
} from './battery-balance';

/**
 * The battery balance per week, month and year (0.3.7, wish of the owner,
 * 08-12; 0.6.3: the week begins where the user chose, lib/week.ts). Finished days are worked out once from the quarters and
 * kept in the context table (source `balance:day`, key = battery id, ts = the
 * start of the local day); a week, month or year is the sum of its days. So
 * a page refresh never reads more than a fortnight of quarters.
 */

export const BALANCE_SOURCE = 'balance:day';
/** Days worked out per call while filling in the past. */
export const FILL_DAYS = 14;

export interface BalancePeriod {
  kind: 'week' | 'month' | 'year';
  from: string; // first local date of the period
  to: string; // last local date
  partial: boolean; // still running (today falls in it)
  days: number; // days with values
  meterInKwh: number;
  meterOutKwh: number;
  pvDcKwh: number;
  batteryInKwh: number;
  batteryOutKwh: number;
  standbyW: number | null; // mean over the days that had one
  socStart: number | null;
  socEnd: number | null;
  efficiency: number | null; // AC out ÷ (AC in + PV-DC), as per day
  /** 0.5.1: why `efficiency` is null. */
  effWhy?: EfficiencyWhy | null;
  /** 0.5.4: the measured quarters of its days, for the stand-by. */
  quarters?: number;
}

const round = (value: number, digits: number): number => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};

/** "2026-12-08" plus n days. */
export function addDays(date: string, n: number): string {
  const t = Date.parse(`${date}T12:00:00Z`) + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** 0 = Sunday … 6 = Saturday. */
export function weekday(date: string): number {
  return new Date(`${date}T12:00:00Z`).getUTCDay();
}

function monthRange(year: number, month: number): [string, string] {
  const first = `${year}-${String(month).padStart(2, '0')}-01`;
  const next =
    month === 12
      ? `${year + 1}-01-01`
      : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  return [first, addDays(next, -1)];
}

/** This and the previous week, month and year; only those with days. */
export function sumPeriods(
  days: readonly BalanceDay[],
  today: string,
  /** 0.5.1: the battery's capacity (tab Instellingen), for the efficiency. */
  capKwh?: number,
  /** 0.6.3: where a week begins. */
  start: WeekStart = 1
): BalancePeriod[] {
  const byDate = new Map<string, BalanceDay>();
  for (const d of days) if (d.quarters > 0) byDate.set(d.date, d);
  const all = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  const week = weekAt(today, start).from;
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const ranges: Array<[BalancePeriod['kind'], string, string]> = [
    ['week', week, addDays(week, 6)],
    ['week', addDays(week, -7), addDays(week, -1)],
    ['month', ...monthRange(year, month)],
    [
      'month',
      ...(month === 1 ? monthRange(year - 1, 12) : monthRange(year, month - 1)),
    ],
    ['year', `${year}-01-01`, `${year}-12-31`],
    ['year', `${year - 1}-01-01`, `${year - 1}-12-31`],
  ];
  const out: BalancePeriod[] = [];
  for (const [kind, from, to] of ranges) {
    const ds = all.filter(d => d.date >= from && d.date <= to);
    if (ds.length === 0) continue;
    const sum = (f: (d: BalanceDay) => number): number =>
      ds.reduce((s, d) => s + f(d), 0);
    const meterIn = sum(d => d.meterInKwh);
    const meterOut = sum(d => d.meterOutKwh);
    const pv = sum(d => d.pvDcKwh);
    const standby = ds.filter(d => d.standbyW !== null);
    // 0.5.1: the efficiency over the days with a charge at both
    // ends, with the change of charge summed over those days.
    const known = ds.filter(d => socDelta(d) !== null);
    const sumOf = (f: (d: BalanceDay) => number): number =>
      known.reduce((s, d) => s + f(d), 0);
    const eff = known.length
      ? correctedEfficiency(
          sumOf(d => d.meterInKwh),
          sumOf(d => d.meterOutKwh),
          sumOf(d => d.pvDcKwh),
          sumOf(d => socDelta(d)!),
          capKwh
        )
      : correctedEfficiency(meterIn, meterOut, pv, null, capKwh);
    out.push({
      kind,
      from,
      to,
      partial: today >= from && today <= to,
      days: ds.length,
      meterInKwh: round(meterIn, 3),
      meterOutKwh: round(meterOut, 3),
      pvDcKwh: round(pv, 3),
      batteryInKwh: round(
        sum(d => d.batteryInKwh),
        3
      ),
      batteryOutKwh: round(
        sum(d => d.batteryOutKwh),
        3
      ),
      standbyW: standby.length
        ? round(
            standby.reduce((s, d) => s + (d.standbyW as number), 0) /
              standby.length,
            1
          )
        : null,
      socStart: ds[0]!.socStart,
      socEnd: ds[ds.length - 1]!.socEnd,
      ...eff,
      quarters: sum(d => d.quarters),
    });
  }
  return out;
}

/**
 * The kept days of one battery (empty days included, as quarters 0). 0.6.9:
 * also those of an older version: they count until they are done again
 * (`keptDates`), so a year is never half empty after an update.
 */
export function keptDays(
  storage: Storage,
  batteryId: string,
  fromS: number,
  toS: number
): BalanceDay[] {
  const out: BalanceDay[] = [];
  for (const row of storage.readContextFor(
    [BALANCE_SOURCE],
    fromS,
    toS,
    batteryId
  )) {
    try {
      const d = JSON.parse(row.value ?? '') as BalanceDay;
      if (typeof d?.date === 'string') out.push(d);
    } catch {
      // a damaged row is worked out again
    }
  }
  return out;
}

const emptyDay = (date: string): BalanceDay => ({
  date,
  quarters: 0,
  meterInKwh: 0,
  meterOutKwh: 0,
  batteryInKwh: 0,
  batteryOutKwh: 0,
  pvDcKwh: 0,
  standbyW: null,
  socStart: null,
  socEnd: null,
  efficiency: null,
});

/** 0.6.9: the dates that need no work any more. */
export const keptDates = (days: readonly BalanceDay[]): Set<string> =>
  new Set(days.filter(d => d.v === BALANCE_VERSION).map(d => d.date));

/**
 * Works out up to FILL_DAYS finished days that are not kept yet, newest
 * first, back to `firstDate`, and keeps them. Returns the days it added.
 */
export function fillDays(
  storage: Storage,
  keys: BalanceKeys,
  batteryId: string,
  kept: ReadonlySet<string>,
  today: string,
  firstDate: string,
  timeZone: string
): BalanceDay[] {
  const missing: string[] = [];
  for (
    let d = addDays(today, -1);
    d >= firstDate && missing.length < FILL_DAYS;
    d = addDays(d, -1)
  ) {
    if (kept.has(d)) {
      if (missing.length > 0) break; // one unbroken stretch per call
      continue;
    }
    missing.push(d);
  }
  if (missing.length === 0) return [];
  const oldest = missing[missing.length - 1]!;
  const fromS = localDateStart(oldest, timeZone);
  const newestS = localDateStart(missing[0]!, timeZone);
  if (fromS === null || newestS === null) return [];
  const toS = nextLocalDayStart(newestS, timeZone);
  const found = new Map(
    dailyBalance(storage, keys, fromS, toS, timeZone).map(d => [d.date, d])
  );
  const rows: ContextRow[] = [];
  const added: BalanceDay[] = [];
  for (const date of missing) {
    const ts = localDateStart(date, timeZone);
    if (ts === null || localDate(ts, timeZone) !== date) continue;
    const day: BalanceDay = {
      v: BALANCE_VERSION,
      ...(found.get(date) ?? emptyDay(date)),
    };
    rows.push({
      ts,
      source: BALANCE_SOURCE,
      key: batteryId,
      value: JSON.stringify(day),
    });
    added.push(day);
  }
  if (rows.length) storage.writeContext(rows);
  return added;
}
