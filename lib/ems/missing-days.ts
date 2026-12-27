import { localDateStart, nextLocalDayStart } from '../db/time';

/**
 * 0.4.28: which of the last days do not count in a sum,
 * and why, so a card can say "6 van de 7 dagen" and name the seventh. The
 * page makes the words (settings.cost.miss_…).
 */

export type MissingWhy =
  /** Too few quarters measured (`quarters` of `of`). */
  | 'quarters'
  /** Measured, but the app did not plan the whole day. */
  | 'plan'
  /** No state of charge of the battery. */
  | 'charge'
  | 'prices'
  /** Not worked out; the app does not know more than that. */
  | 'none';

export interface MissingDay {
  date: string; // YYYY-MM-DD
  why: MissingWhy;
  quarters?: number;
  of?: number;
}

/** The quarters of a local day: 96, or 92 and 100 when the clock changes. */
export function quartersOfDay(date: string, zone: string): number {
  const start = localDateStart(date, zone);
  return start === null
    ? 96
    : Math.round((nextLocalDayStart(start, zone) - start) / 900);
}
