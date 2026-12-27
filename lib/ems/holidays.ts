import { localDate } from '../db/time';

/**
 * 0.4.29: Dutch public holidays. On those days a house is used like
 * in the weekend, so everything that tells a working day from a weekend day
 * for the USE OF THE HOUSE asks `dayKind` here: the learner (a past holiday
 * trains the weekend profile), the plan, the house load per row and the
 * hours per plug. Not the weekly schedule of the user (a block on Friday
 * stays Friday) and not the reports per week.
 *
 * Only the days on which most people are free. Good Friday is an ordinary
 * working day for most (no day off by law), so it is left out; 5 May is a
 * day off once in five years. Easter Sunday and Whit Sunday are Sundays.
 *
 * Only in the time zone Europe/Amsterdam: elsewhere there are none.
 *
 * Pure: no Homey, no clock.
 */

export const HOLIDAY_ZONE = 'Europe/Amsterdam';

export interface HolidayName {
  nl: string;
  en: string;
}

const NEW_YEAR = { nl: 'Nieuwjaarsdag', en: "New Year's Day" };
const EASTER_MONDAY = { nl: 'Tweede paasdag', en: 'Easter Monday' };
const KINGS_DAY = { nl: 'Koningsdag', en: "King's Day" };
const LIBERATION_DAY = { nl: 'Bevrijdingsdag', en: 'Liberation Day' };
const ASCENSION_DAY = { nl: 'Hemelvaartsdag', en: 'Ascension Day' };
const WHIT_MONDAY = { nl: 'Tweede pinksterdag', en: 'Whit Monday' };
const CHRISTMAS_DAY = { nl: 'Eerste kerstdag', en: 'Christmas Day' };
const BOXING_DAY = { nl: 'Tweede kerstdag', en: 'Boxing Day' };

const DAY_MS = 86_400_000;
const utcDay = (date: string): number => Date.parse(`${date}T12:00:00Z`);
const plus = (date: string, days: number): string =>
  new Date(utcDay(date) + days * DAY_MS).toISOString().slice(0, 10);
/** 0 = Sunday … 6 = Saturday. */
const weekdayOf = (date: string): number => new Date(utcDay(date)).getUTCDay();

/** Easter Sunday (YYYY-MM-DD), the Gregorian computation. */
export function easterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = b >> 2;
  const g = Math.floor((8 * b + 13) / 25);
  const h = (19 * a + b - d - g + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * (c >> 2) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const x = h + l - 7 * m + 114;
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${year}-${pad(Math.floor(x / 31))}-${pad((x % 31) + 1)}`;
}

function find(date: string): HolidayName | null {
  const year = Number(date.slice(0, 4));
  const day = date.slice(5);
  if (day === '01-01') return NEW_YEAR;
  if (day === '12-25') return CHRISTMAS_DAY;
  if (day === '12-26') return BOXING_DAY;
  if (day === '04-27' && weekdayOf(date) !== 0) return KINGS_DAY;
  if (day === '04-26' && weekdayOf(date) === 6) return KINGS_DAY;
  if (day === '05-05' && year % 5 === 0) return LIBERATION_DAY;
  // Easter Monday at the earliest 23 March, Whit Monday at the latest 14 June.
  if (day < '03-23' || day > '06-14') return null;
  const easter = easterSunday(year);
  if (date === plus(easter, 1)) return EASTER_MONDAY;
  if (date === plus(easter, 39)) return ASCENSION_DAY;
  if (date === plus(easter, 50)) return WHIT_MONDAY;
  return null;
}

/** The last answer: the callers walk through quarters, day after day. */
let memo: { date: string; name: HolidayName | null } | null = null;

/** The holiday on a date (YYYY-MM-DD) in this time zone, or null. */
export function holidayOn(date: string, timeZone: string): HolidayName | null {
  if (timeZone !== HOLIDAY_ZONE) return null;
  if (memo?.date !== date) memo = { date, name: find(date) };
  return memo.name;
}

export type DayKind = 'werkdag' | 'weekend';

/**
 * The kind of day for the use of the house. `weekendDates`: dates that count
 * as a weekend day as well (the plan gets them as input, like the script
 * that knows no holidays). `L` is what `localTime` (planner.ts) gives.
 */
export function kindOfDay(
  L: { date: string; wd: string },
  weekendDates?: ReadonlySet<string>
): DayKind {
  return L.wd === 'Sat' || L.wd === 'Sun' || weekendDates?.has(L.date) === true
    ? 'weekend'
    : 'werkdag';
}

/** The same, with the holidays of the time zone. */
export function dayKind(
  L: { date: string; wd: string },
  timeZone: string
): DayKind {
  return holidayOn(L.date, timeZone) !== null ? 'weekend' : kindOfDay(L);
}

/** A holiday on what would be a working day, for the page. */
export interface HolidayNote extends HolidayName {
  date: string;
  /** The plan reaches it. */
  inPlan: boolean;
}

/**
 * The holidays from today up to the end of the plan, and at least up to
 * tomorrow. One in the weekend changes nothing and is left out.
 */
export function holidayNotes(
  nowMs: number,
  planEndMs: number,
  timeZone: string
): HolidayNote[] {
  if (timeZone !== HOLIDAY_ZONE) return [];
  const today = localDate(Math.floor(nowMs / 1000), timeZone);
  const tomorrow = plus(today, 1);
  const last = localDate(Math.floor((planEndMs - 1) / 1000), timeZone);
  const out: HolidayNote[] = [];
  for (let d = today; d <= last || d <= tomorrow; d = plus(d, 1)) {
    const name = holidayOn(d, timeZone);
    const wd = weekdayOf(d);
    if (name === null || wd === 0 || wd === 6) continue;
    out.push({ date: d, ...name, inPlan: d <= last });
  }
  return out;
}

/**
 * For `PlannerInput.weekendDates`: the holidays in the time of the plan, or
 * undefined without one, so the input (and the plan) is as it was.
 */
export function holidayDates(
  fromMs: number,
  toMs: number,
  timeZone: string
): ReadonlySet<string> | undefined {
  const dates = holidayNotes(fromMs, toMs, timeZone)
    .filter(h => h.inPlan)
    .map(h => h.date);
  return dates.length > 0 ? new Set(dates) : undefined;
}
