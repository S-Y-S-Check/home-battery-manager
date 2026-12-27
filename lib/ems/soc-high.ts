import { atLimit, HIGH_PCT } from './soc-track';

/**
 * 0.6.7: was the battery above 80 % since it was last empty?
 *
 * For the words of "leeg om" on the page and in the widget, nothing else:
 * the plan and the steering never read it (a test holds that). After a
 * charge to a high level the battery gave 45 to 64 minutes longer than the
 * shown charge said (15-12 and 18-12), so then the time is "niet eerder dan
 * ±". Without such a charge the shown charge can be too high as well (21-12:
 * empty 51 minutes before that time), and "niet eerder dan" would be untrue.
 *
 * Kept in the database, because a restart in between would lose it. It is
 * only believed while it was looked at without a break: after an hour
 * without a reading the battery may have been empty or full unseen, and the
 * answer is null (not known) until the next empty or high moment.
 */

/** Where it is kept (table meta). */
export const SOC_HIGH_META = 'socHigh';
/** A longer time without a reading: not known any more. */
export const HIGH_TRUST_MS = 3600_000;
/** Written again after this long without a change, for the time in it. */
export const HIGH_SAVE_MS = 15 * 60_000;

export interface SocHigh {
  /** The battery it is about. */
  id: string;
  high: boolean;
  /** The last reading it was looked at with (ms). */
  at: number;
}

export interface SocHighInput {
  id: string;
  at: number;
  /** The charge the battery shows (%). */
  socPct: number | null;
  /** The lower limit the battery stops at (%). */
  floorPct: number | null;
}

/** What was kept, or null when it is not that. */
export function readSocHigh(raw: string | null): SocHigh | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<SocHigh> | null;
    return typeof v?.id === 'string' &&
      typeof v.high === 'boolean' &&
      typeof v.at === 'number' &&
      Number.isFinite(v.at)
      ? { id: v.id, high: v.high, at: v.at }
      : null;
  } catch {
    return null;
  }
}

/** One reading further; null = not known. */
export function nextSocHigh(
  prev: SocHigh | null,
  i: SocHighInput
): SocHigh | null {
  const age = prev === null ? NaN : i.at - prev.at;
  const known =
    prev !== null && prev.id === i.id && age >= 0 && age <= HIGH_TRUST_MS
      ? prev
      : null;
  if (i.socPct === null || !Number.isFinite(i.socPct)) return known;
  if (i.socPct > HIGH_PCT) return { id: i.id, high: true, at: i.at };
  if (atLimit(i.socPct, i.floorPct)) return { id: i.id, high: false, at: i.at };
  return known === null ? null : { ...known, at: i.at };
}

/** The part of the database it needs. */
export interface MetaStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
}

/** Remembers it from run to run, and over a restart. */
export class SocHighMemory {
  private last: SocHigh | null = null;
  private saved: SocHigh | null = null;
  private read = false;

  /** The answer with this reading: true, false or null (not known). */
  step(store: MetaStore, i: SocHighInput): boolean | null {
    if (!this.read) {
      this.last = this.saved = tryOr(
        () => readSocHigh(store.getMeta(SOC_HIGH_META)),
        null
      );
      this.read = true;
    }
    const next = (this.last = nextSocHigh(this.last, i));
    const was = this.saved;
    if (
      next !== null &&
      (was?.id !== next.id ||
        was.high !== next.high ||
        next.at - was.at >= HIGH_SAVE_MS)
    ) {
      // Only words hang on this: a full disk may not stop the run.
      tryOr(() => store.setMeta(SOC_HIGH_META, JSON.stringify(next)), null);
      this.saved = next;
    }
    return next === null ? null : next.high;
  }
}

function tryOr<T>(f: () => T, or: T): T {
  try {
    return f();
  } catch {
    return or;
  }
}
