/**
 * 0.6.3: where a week begins (Monday by default, Sunday when the user chose
 * it), in one place. Every week of the app (tab Accu, the costs, the reports,
 * the week report) comes from here.
 *
 * The number is always the ISO number of the Monday in that week, so six of
 * the seven days of a Sunday week have the number of the Dutch calendar. The
 * two kinds with the same number share those six days: what was sent is
 * therefore remembered by the number (`no`), never by the key of a kind.
 *
 * Pure: no Homey, no clock, no imports.
 */

/** App setting: 'mon' (default) or 'sun'. */
export const WEEK_START_KEY = 'weekStart';

/** The first day of a week, as Date.getUTCDay: 0 = Sunday, 1 = Monday. */
export type WeekStart = 0 | 1;

/** Only a real 'sun' is Sunday. */
export const readWeekStart = (raw: unknown): WeekStart =>
  raw === 'sun' ? 0 : 1;

export interface WeekSpan {
  /** First and last date. */
  from: string;
  to: string;
  /** The number, the same for both kinds: "2026-W51". */
  no: string;
  /** "2026-W51" from Monday, "2026-S51" from Sunday. */
  key: string;
}

const DAY_MS = 86_400_000;
const utc = (date: string): number => Date.parse(`${date}T00:00:00Z`);
const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** The first day of the week that holds the day `ms`. */
const firstDay = (ms: number, start: WeekStart): number =>
  ms - ((new Date(ms).getUTCDay() - start + 7) % 7) * DAY_MS;

/** ISO week of a calendar date: its year and number. */
export function isoWeek(date: string): { year: number; week: number } {
  const monday = firstDay(utc(date), 1);
  // The year of a week is the year of its Thursday; 4 January is in week 1.
  const year = new Date(monday + 3 * DAY_MS).getUTCFullYear();
  const week1 = firstDay(Date.UTC(year, 0, 4), 1);
  return { year, week: 1 + Math.round((monday - week1) / (7 * DAY_MS)) };
}

/** The week that holds a date. */
export function weekAt(date: string, start: WeekStart): WeekSpan {
  const first = firstDay(utc(date), start);
  const { year, week } = isoWeek(iso(start === 1 ? first : first + DAY_MS));
  const nn = String(week).padStart(2, '0');
  return {
    from: iso(first),
    to: iso(first + 6 * DAY_MS),
    no: `${year}-W${nn}`,
    key: `${year}-${start === 1 ? 'W' : 'S'}${nn}`,
  };
}

/** Where the week of a key begins; a key of a month or year: Monday. */
export const startOfKey = (key: string): WeekStart => (key[5] === 'S' ? 0 : 1);

/** The week of a key of either kind; null when there is no such week. */
export function weekOfKey(key: string): WeekSpan | null {
  const m = /^(20\d\d)-[WS](\d\d)$/.exec(key);
  if (m === null) return null;
  // 4 January is in week 1; its Monday is in the week of both kinds.
  const monday = firstDay(utc(`${m[1]}-01-04`), 1);
  const w = weekAt(
    iso(monday + 7 * (Number(m[2]) - 1) * DAY_MS),
    startOfKey(key)
  );
  return w.key === key ? w : null; // week 53 of a year with 52
}

/** The week before, of the same kind. */
export const prevWeek = (w: WeekSpan): WeekSpan =>
  weekAt(iso(utc(w.from) - DAY_MS), startOfKey(w.key));

/** The number of a key of either kind; any other key as it is. */
export const weekNo = (key: string): string => key.replace('S', 'W');
