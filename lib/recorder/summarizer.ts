import {
  DAY_S,
  HOUR_S,
  QUARTER_S,
  hourStart,
  localDayStart,
  nextLocalDayStart,
  quarterStart,
} from '../db/time';
import type { SignalKind, Storage } from '../db/types';
import { rollupAll, summarizeQuarter } from './summarize';

/**
 * Turns raw minutes into quarters, quarters into hours, hours into local
 * days, and drops raw minutes past their retention. Restart-safe: how far
 * each level got is kept in the database (meta), and every summary is
 * written with "insert or replace", so redoing one is harmless.
 */

export const META = {
  quarterNext: 'sum_quarter_next',
  hourNext: 'sum_hour_next',
  dayNext: 'sum_day_next',
  pruneDate: 'prune_last_day',
} as const;

// Per run, so a long catch-up (after the app was off for days) spreads
// over several minutes instead of holding up one.
export const MAX_QUARTERS_PER_RUN = 96;
export const MAX_HOURS_PER_RUN = 48;
export const MAX_DAYS_PER_RUN = 7;

export const DEFAULT_RAW_RETENTION_DAYS = 90;
export const MIN_RAW_RETENTION_DAYS = 1;
export const MAX_RAW_RETENTION_DAYS = 3650;

export interface SummaryRun {
  quarters: number;
  hours: number;
  days: number;
}

export interface PruneRun {
  before: number;
  raw: number;
  minutes: number;
}

/**
 * 0.6.4: per signal the quarter in which another device took over (meta,
 * {"<id>": epoch s}). A counter starts anew there: the reading of the old
 * plug before it is of another counter, and the difference would be energy
 * that never was.
 */
export const SIGNAL_BREAKS_META = 'signal_breaks';

export function readBreaks(
  storage: Pick<Storage, 'getMeta'>
): Map<number, number> {
  const out = new Map<number, number>();
  try {
    const raw: unknown = JSON.parse(storage.getMeta(SIGNAL_BREAKS_META) ?? '');
    if (typeof raw !== 'object' || raw === null) return out;
    for (const [id, ts] of Object.entries(raw)) {
      if (Number.isInteger(Number(id)) && typeof ts === 'number') {
        out.set(Number(id), ts);
      }
    }
  } catch {
    // none kept, or damaged: the counters go on
  }
  return out;
}

/** The breaks with `added`; those of quarters that are summarised already go. */
export function withBreaks(
  storage: Pick<Storage, 'getMeta'>,
  added: ReadonlyMap<number, number>
): string {
  const done = metaNumber(storage, META.quarterNext) ?? 0;
  const all = [...readBreaks(storage), ...added].filter(([, ts]) => ts >= done);
  return JSON.stringify(Object.fromEntries(all));
}

function metaNumber(
  storage: Pick<Storage, 'getMeta'>,
  key: string
): number | null {
  const value = storage.getMeta(key);
  if (value === null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function clampRetentionDays(raw: unknown): number {
  if (raw === null || raw === undefined || raw === '') {
    return DEFAULT_RAW_RETENTION_DAYS;
  }
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return DEFAULT_RAW_RETENTION_DAYS;
  return Math.min(MAX_RAW_RETENTION_DAYS, Math.max(MIN_RAW_RETENTION_DAYS, n));
}

export class Summarizer {
  private readonly storage: Storage;
  private readonly timeZone: () => string;

  constructor(storage: Storage, timeZone: () => string) {
    this.storage = storage;
    this.timeZone = timeZone;
  }

  private kinds(): Map<number, SignalKind> {
    return new Map(this.storage.listSignals().map(s => [s.id, s.kind]));
  }

  /** Summarises every period that is complete at `nowS`. */
  run(nowS: number): SummaryRun {
    const result: SummaryRun = { quarters: 0, hours: 0, days: 0 };
    const first = this.storage.firstMinuteFrom(0);
    if (first === null) return result;

    // The recorder samples minute m a few seconds after m starts and runs
    // this right after writing it, one minute at a time; so once the clock
    // is past a quarter's end, its last minute is in.
    const quarterLimit = quarterStart(nowS);
    let qNext =
      metaNumber(this.storage, META.quarterNext) ?? quarterStart(first);
    const kinds = this.kinds();
    const breaks =
      qNext < quarterLimit
        ? readBreaks(this.storage)
        : new Map<number, number>();
    while (qNext < quarterLimit && result.quarters < MAX_QUARTERS_PER_RUN) {
      const minutes = this.storage
        .readMinutes(qNext, qNext + QUARTER_S)
        .map(m => m.ts);
      if (minutes.length === 0) {
        // Skip a gap (app off) in one step instead of quarter by quarter.
        const next = this.storage.firstMinuteFrom(qNext + QUARTER_S);
        qNext =
          next === null
            ? quarterLimit
            : Math.max(qNext + QUARTER_S, quarterStart(next));
        continue;
      }
      const previous = new Map<number, number | null>(
        this.storage
          .readAggregates('quarter', qNext - QUARTER_S, qNext)
          .map(a => [a.signalId, a.last])
      );
      for (const [id, ts] of breaks) if (ts === qNext) previous.delete(id);
      const aggregates = summarizeQuarter({
        ts: qNext,
        minutes,
        raw: this.storage.readRaw(qNext, qNext + QUARTER_S),
        kinds,
        previous,
      });
      if (aggregates.length > 0) {
        this.storage.writeAggregates('quarter', aggregates);
      }
      qNext += QUARTER_S;
      result.quarters += 1;
    }
    this.storage.setMeta(
      META.quarterNext,
      String(Math.min(qNext, quarterLimit))
    );
    const quartersDone = Math.min(qNext, quarterLimit);

    let hNext = metaNumber(this.storage, META.hourNext) ?? hourStart(first);
    let hourSteps = 0;
    while (
      hNext + HOUR_S <= quartersDone &&
      hourSteps < MAX_HOURS_PER_RUN * 4
    ) {
      hourSteps += 1;
      const parts = this.storage.readAggregates(
        'quarter',
        hNext,
        hNext + HOUR_S
      );
      if (parts.length > 0) {
        this.storage.writeAggregates('hour', rollupAll(hNext, parts));
        result.hours += 1;
        if (result.hours >= MAX_HOURS_PER_RUN) {
          hNext += HOUR_S;
          break;
        }
      }
      hNext += HOUR_S;
    }
    this.storage.setMeta(META.hourNext, String(hNext));

    const zone = this.timeZone();
    let dNext =
      metaNumber(this.storage, META.dayNext) ?? localDayStart(first, zone);
    let dayEnd = nextLocalDayStart(dNext, zone);
    let daySteps = 0;
    while (dayEnd <= hNext && daySteps < MAX_DAYS_PER_RUN * 8) {
      daySteps += 1;
      const parts = this.storage.readAggregates('hour', dNext, dayEnd);
      if (parts.length > 0) {
        this.storage.writeAggregates('day', rollupAll(dNext, parts));
        result.days += 1;
      }
      dNext = dayEnd;
      dayEnd = nextLocalDayStart(dNext, zone);
      if (result.days >= MAX_DAYS_PER_RUN) break;
    }
    this.storage.setMeta(META.dayNext, String(dNext));
    return result;
  }

  /**
   * Once per local day: drops raw minutes older than the retention, but
   * never a minute that has not been summarised yet.
   */
  pruneIfDue(
    nowS: number,
    retentionDays: number,
    localDay: string
  ): PruneRun | null {
    if (this.storage.getMeta(META.pruneDate) === localDay) return null;
    const summarisedUntil = metaNumber(this.storage, META.quarterNext) ?? 0;
    const before = Math.min(nowS - retentionDays * DAY_S, summarisedUntil);
    const removed = this.storage.pruneRaw(before);
    this.storage.setMeta(META.pruneDate, localDay);
    return { before, ...removed };
  }
}
