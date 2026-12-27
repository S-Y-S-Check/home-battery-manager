import { HOUR_S, QUARTER_S, localDate, nextLocalDayStart } from '../db/time';
import type { Storage } from '../db/types';
import { hangingQuarters } from '../ems/pv-guard';

/**
 * Measured solar energy per local day, for learning and looking back
 * (0.3.1). The app's own quarter summaries first (since it records); for
 * the days before, Homey Insights blocks (per hour, else per 6 hours), as
 * the backfill of 0.2.4–0.2.5 stored them. A day counts only when at least
 * 90 % of it is covered.
 *
 * Two faults are known from the earlier scripts: a meter that
 * hangs at night (39 W from the Zonneplan cloud) and a spike far above the
 * peak power (25 000 W). Power in a block where no weather model saw any
 * sun counts as 0; a block above `maxW` makes the day unusable.
 */

export interface MeasuredDay {
  date: string;
  kwh: number;
  source: 'quarters' | 'insights';
}

export interface MeasureOptions {
  timeZone: string;
  /** Above this (W) a block is a faulty reading: the day does not count. */
  maxW: number;
  /** True when no model saw sun in [startS, endS): the meter is ignored. */
  dark?: (startS: number, endS: number) => boolean;
  minCoverage?: number;
  /**
   * 0.4.4: the source's energy meter (`meter_power`); a quarter in
   * which the power reading hangs while the meter stands still counts as
   * 0 (`lib/ems/pv-guard.ts`), also by day.
   */
  meterKey?: string;
  /**
   * 0.4.27: hours (start, epoch s) that count on neither side
   * (`curtailed.ts`). A day known per 6 hours only does not count at all
   * when one of its hours by day is in here.
   */
  skip?: ReadonlySet<number>;
}

export interface MeasuredResult {
  days: Map<string, MeasuredDay>;
  /**
   * 0.4.27: per date the Wh per hour (start, epoch s), for the
   * hours measured in full; a date known per 6 hours only has none.
   */
  hours: Map<string, Map<number, number>>;
  /** Dates left out because of a faulty reading. */
  faulty: string[];
}

/** Minutes with a value a quarter needs to count on its own. */
const MIN_MINUTES = 8;

interface Block {
  ts: number;
  len: number;
  w: number;
}

/**
 * 0.4.27: an hour by day that does not count, inside a block of 6 hours: it
 * cannot be taken out of the measured sun, only out of the expected sun.
 */
function mixed(b: Block, opts: MeasureOptions): boolean {
  if (b.len <= HOUR_S) return false;
  for (let t = b.ts; t < b.ts + b.len; t += HOUR_S) {
    if (opts.skip?.has(t) && !opts.dark?.(t, t + HOUR_S)) return true;
  }
  return false;
}

function energy(
  blocks: readonly Block[],
  opts: MeasureOptions
): { kwh: number; faulty: boolean; hours: Map<number, number> } {
  let kwh = 0;
  let faulty = false;
  const sums = new Map<number, { wh: number; s: number }>();
  for (const b of blocks) {
    const hour = b.ts - (b.ts % HOUR_S);
    if (b.len <= HOUR_S && opts.skip?.has(hour)) continue;
    const dark = opts.dark?.(b.ts, b.ts + b.len) ?? false;
    if (!dark && b.w > opts.maxW) faulty = true;
    const wh = dark ? 0 : (Math.max(0, b.w) * b.len) / 3600;
    kwh += wh / 1000;
    if (b.len > HOUR_S) continue;
    const h = sums.get(hour) ?? { wh: 0, s: 0 };
    h.wh += wh;
    h.s += b.len;
    sums.set(hour, h);
  }
  const hours = new Map<number, number>();
  for (const [t, h] of sums) if (h.s >= HOUR_S) hours.set(t, h.wh);
  return { kwh, faulty, hours };
}

export function measuredDays(
  storage: Storage,
  signalKey: string,
  fromS: number,
  toS: number,
  opts: MeasureOptions
): MeasuredResult {
  const days = new Map<string, MeasuredDay>();
  const faulty: string[] = [];
  const hoursOfDay = new Map<string, Map<number, number>>();
  const signal = storage.listSignals().find(s => s.key === signalKey);
  if (!signal) return { days, hours: hoursOfDay, faulty };
  const tz = opts.timeZone;
  const minCov = opts.minCoverage ?? 0.9;

  const quarters = new Map<string, Block[]>();
  const meter =
    opts.meterKey === undefined
      ? undefined
      : storage.listSignals().find(s => s.key === opts.meterKey);
  const rows = storage.readAggregatesFor(
    'quarter',
    meter ? [signal.id, meter.id] : [signal.id],
    fromS - 3600,
    toS
  );
  const power = rows.filter(a => a.signalId === signal.id);
  const hanging = meter
    ? hangingQuarters(
        power,
        rows.filter(a => a.signalId === meter.id)
      )
    : new Set<number>();
  for (const a of power) {
    if (a.ts < fromS || a.n <= 0 || a.mean === null) continue;
    const d = localDate(a.ts, tz);
    const list = quarters.get(d) ?? [];
    list.push({ ts: a.ts, len: QUARTER_S, w: hanging.has(a.ts) ? 0 : a.mean });
    quarters.set(d, list);
  }

  // Insights only for the days the app has too few quarters of: they lie
  // before its own recording, so one read up to the last such day.
  const spans: Array<{ date: string; start: number; end: number }> = [];
  for (let d = fromS; d < toS; d = nextLocalDayStart(d, tz)) {
    spans.push({
      date: localDate(d, tz),
      start: d,
      end: nextLocalDayStart(d, tz),
    });
  }
  const need = spans.filter(
    s =>
      (quarters.get(s.date)?.length ?? 0) * QUARTER_S <
      minCov * (s.end - s.start)
  );
  const hours = new Map<string, Block[]>();
  const sixes = new Map<string, Block[]>();
  if (need.length > 0) {
    const lastEnd = need[need.length - 1]!.end;
    // 0.3.5: this signal only (was: every signal).
    for (const r of storage.readInsightsFor(
      [signal.id],
      need[0]!.start,
      lastEnd
    )) {
      const target =
        r.res === HOUR_S ? hours : r.res === 6 * HOUR_S ? sixes : null;
      if (target === null) continue;
      const d = localDate(r.ts, tz);
      const list = target.get(d) ?? [];
      list.push({ ts: r.ts, len: r.res, w: r.value });
      target.set(d, list);
    }
  }

  for (const s of spans) {
    const len = s.end - s.start;
    const covered = (list: Block[] | undefined): boolean =>
      list !== undefined &&
      list.reduce((sum, b) => sum + b.len, 0) >= minCov * len;
    let picked: { blocks: Block[]; source: MeasuredDay['source'] } | null =
      null;
    const q = quarters.get(s.date);
    if (covered(q)) picked = { blocks: q!, source: 'quarters' };
    else if (covered(hours.get(s.date)))
      picked = { blocks: hours.get(s.date)!, source: 'insights' };
    else if (covered(sixes.get(s.date)))
      picked = { blocks: sixes.get(s.date)!, source: 'insights' };
    if (picked === null) continue;
    if (picked.blocks.some(b => mixed(b, opts))) continue;
    const e = energy(picked.blocks, opts);
    if (e.faulty) {
      faulty.push(s.date);
      continue;
    }
    days.set(s.date, {
      date: s.date,
      kwh: Math.round(e.kwh * 1000) / 1000,
      source: picked.source,
    });
    if (e.hours.size > 0) hoursOfDay.set(s.date, e.hours);
  }
  return { days, hours: hoursOfDay, faulty };
}

/** A measured roof plane, for `measuredQuartersW`. */
export interface QuarterSource {
  key: string;
  /** Above this (W) a quarter is a faulty reading. */
  maxW: number;
  /** Quarters (start, epoch s) that do not count (`curtailed.ts`). */
  skip?: ReadonlySet<number>;
}

/**
 * 0.4.27: what the panels gave per quarter (W, all sources
 * together) from `fromS`, for steering by the last hour. Null where that is
 * not known for sure: a quarter not (fully) recorded, one that does not
 * count, a faulty reading, or a power reading that did not move for an hour
 * (it may hang; real sun always moves a little). In the dark: 0.
 */
export function measuredQuartersW(
  storage: Storage,
  sources: readonly QuarterSource[],
  fromS: number,
  n: number,
  dark?: (startS: number, endS: number) => boolean
): Array<number | null> {
  const none = (): Array<number | null> => Array<null>(n).fill(null);
  const ids = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const known = sources.map(s => ids.get(s.key));
  if (sources.length === 0 || known.some(id => id === undefined)) return none();
  const rows = storage.readAggregatesFor(
    'quarter',
    known as number[],
    fromS - 3 * QUARTER_S,
    fromS + n * QUARTER_S
  );
  const perSource = sources.map((s, i) => {
    const own = rows.filter(a => a.signalId === known[i]);
    const flat = new Map<number, number>();
    for (const a of own) {
      if (a.n > 0 && a.min !== null && a.min === a.max) flat.set(a.ts, a.min);
    }
    const byTs = new Map(own.map(a => [a.ts, a]));
    return (t: number): number | null => {
      if (dark?.(t, t + QUARTER_S)) return 0;
      const a = byTs.get(t);
      if (!a || a.n < MIN_MINUTES || a.mean === null) return null;
      if (s.skip?.has(t) || a.mean > s.maxW) return null;
      const w = flat.get(t);
      const stuck =
        w !== undefined &&
        w > 0 &&
        [1, 2, 3].every(k => flat.get(t - k * QUARTER_S) === w);
      return stuck ? null : Math.max(0, a.mean);
    };
  });
  return none().map((_, i) => {
    const parts = perSource.map(f => f(fromS + i * QUARTER_S));
    return parts.some(x => x === null)
      ? null
      : parts.reduce<number>((s, x) => s + x!, 0);
  });
}
