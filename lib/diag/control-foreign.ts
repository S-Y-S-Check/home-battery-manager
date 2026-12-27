import type { ControlChange, ControlWatchRecord } from './control-history';
import {
  decodePeriod,
  decodeValidUntil,
  OWN_COMMAND_MODE,
} from './control-periods';

/**
 * 0.5.5 (the maker, mail of 18-12-2026): the
 * battery carries out the LAST valid plan it received; the Sunpura app and
 * Homey have no priority over each other. So while Live steers, a schedule
 * that Sunpura sends (Sunpura AI) takes the battery away from the app.
 *
 * The schedule watch of 0.5.2 (control-watch-runner.ts) reads the
 * battery's schedule (0.6.1: hourly on Sunpura AI, else every six hours;
 * always just after midnight; also the diagnostics button), and keeps each
 * change (control-history.ts). From those changes, here:
 *  - `scheduleNow`: which schedule the battery has by the newest read, for
 *    tab Sturing en schema;
 *  - `foreignChange`: a change the app did not cause: a new
 *    PeriodValidTimestamp with periods in use, or new periods in Sunpura
 *    AI's style (modes 0, 1 and 3: Piek, Dal, Slimme koppeling ◐; 0.6.7:
 *    also 2 and 4, Negatieve prijs and Bescherming ◐);
 *  - `foreignStep`: when Live steers, one warning per such change (not
 *    for a schedule whose validity is already over).
 *
 * The app itself never writes a schedule (it steers with the battery's
 * mode and power, `LiveBattery.apply`); `own` takes the signatures of
 * schedules it would write, so that one is never called foreign.
 *
 * A warning only: this changes neither the steering nor Live's lock.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/**
 * The modes of Sunpura AI's day schedule (control-periods.ts, ◐). 0.6.7:
 * every mode with a name there, so 2 and 4 of the maker's document too.
 */
export const SUNPURA_MODES: readonly number[] = [0, 1, 2, 3, 4];

/** A period in use (first value not 0) in Sunpura AI's style. */
export function sunpuraStyle(active: ReadonlyArray<[string, string]>): boolean {
  return active.some(([, raw]) => {
    const p = decodePeriod(raw);
    return p !== null && p.enabled && SUNPURA_MODES.includes(p.mode);
  });
}

/** The periods in use that read as periods. */
function inUse(active: ReadonlyArray<[string, string]>): number {
  return active.filter(([, raw]) => decodePeriod(raw)?.enabled === true).length;
}

/** The schedule by the newest read, for the page (`ShadowStatus`). */
export interface ScheduleStatus {
  /** When the app read it (ISO). */
  at: string;
  /** PeriodValidTimestamp as the battery gives it, or null. */
  until: string | null;
  /** Its validity is over (local now); null when it has none. */
  over: boolean | null;
  /** Periods in use. */
  n: number;
  /** In Sunpura AI's style (◐). */
  sunpura: boolean;
  /** While Live steers: the schedule Sunpura sent meanwhile, or null. */
  foreign: { at: string; until: string | null } | null;
}

/**
 * Whether a validity is over at the local time `nowLocal` ("YYYY-MM-DD
 * HH:MM", Homey's zone); null when it has none. The battery's clock is
 * taken as Homey's (no zone in it).
 */
export function validOver(
  raw: string | null,
  nowLocal: string
): boolean | null {
  const v = decodeValidUntil(raw);
  return v === null ? null : `${v.date} ${v.time}` <= nowLocal;
}

/** The schedule the battery has by the newest read, or null (none read). */
export function scheduleNow(
  record: ControlWatchRecord | null,
  nowLocal: string
): Omit<ScheduleStatus, 'foreign'> | null {
  const c = record?.changes[0];
  if (!c) return null;
  return {
    at: c.at,
    until: c.validUntil,
    over: validOver(c.validUntil, nowLocal),
    n: inUse(c.active),
    sunpura: sunpuraStyle(c.active),
  };
}

// 0.6.7: without the app's own command (mode 6): while Live steers its watts
// change every quarter, and a period of Sunpura that was left on beside it
// would count as a new schedule each time.
const notOwn = (c: ControlChange): ControlChange['active'] =>
  c.active.filter(([, raw]) => decodePeriod(raw)?.mode !== OWN_COMMAND_MODE);
const sameActive = (a: ControlChange, b: ControlChange): boolean =>
  JSON.stringify(notOwn(a)) === JSON.stringify(notOwn(b));

/**
 * Is this change (with the one before it, or null) a schedule the app did
 * not send? A new validity with periods in use, or new periods in Sunpura
 * AI's style. The very first read counts when it is in that style. An
 * empty schedule (all periods off, for instance once Sunpura AI was turned
 * off) is no plan to follow.
 */
export function isForeign(
  c: ControlChange,
  before: ControlChange | null,
  own: readonly string[] = []
): boolean {
  if (own.includes(c.sig)) return false;
  const sunpura = sunpuraStyle(c.active);
  if (before === null) return c.first && sunpura;
  if (
    c.validUntil !== null &&
    c.validUntil !== before.validUntil &&
    inUse(c.active) > 0
  ) {
    return true;
  }
  return sunpura && !sameActive(c, before);
}

/** What a look may know besides the record. */
export interface ForeignOptions {
  /** Signatures of schedules the app wrote itself (none so far). */
  own?: readonly string[];
  /** Local now ("YYYY-MM-DD HH:MM"): a schedule already over is no plan. */
  nowLocal?: string;
}

/** The newest change read after `afterMs` that is foreign, or null. */
export function foreignChange(
  record: ControlWatchRecord | null,
  afterMs: number,
  opts: ForeignOptions = {}
): ControlChange | null {
  const list = record?.changes ?? [];
  for (let i = 0; i < list.length; i++) {
    const c = list[i]!;
    const at = Date.parse(c.at);
    if (!Number.isFinite(at) || at <= afterMs) break;
    if (
      opts.nowLocal !== undefined &&
      validOver(c.validUntil, opts.nowLocal) === true
    ) {
      continue;
    }
    if (isForeign(c, list[i + 1] ?? null, opts.own)) return c;
  }
  return null;
}

/** What the app keeps between plan runs (meta table, over a restart). */
export interface ForeignMeta {
  /** Live steered at the last look. */
  live: boolean;
  /** The newest change already looked at (ISO), or null. */
  seen: string | null;
  /** The foreign schedule last told, while Live steers; else null. */
  told: { at: string; until: string | null } | null;
}

export const EMPTY_FOREIGN: ForeignMeta = {
  live: false,
  seen: null,
  told: null,
};

const isoOrNull = (v: unknown): string | null =>
  typeof v === 'string' && Number.isFinite(Date.parse(v)) ? v : null;

/** The kept state, or the empty one for anything else. */
export function readForeignMeta(raw: string | null | undefined): ForeignMeta {
  if (!raw) return { ...EMPTY_FOREIGN };
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const t = o.told as Record<string, unknown> | null | undefined;
    const at = t && typeof t === 'object' ? isoOrNull(t.at) : null;
    return {
      live: o.live === true,
      seen: isoOrNull(o.seen),
      told:
        at === null
          ? null
          : { at, until: typeof t!.until === 'string' ? t!.until : null },
    };
  } catch {
    return { ...EMPTY_FOREIGN };
  }
}

/**
 * One look per plan run. Live does not steer: nothing to tell, and what
 * was read so far is not judged later. Live just began: the schedule the
 * battery had before is not judged either (the app took over from it).
 * Live steers: a foreign change read since the last look is told once;
 * a newer change that is not foreign (an empty schedule) ends the warning.
 */
export function foreignStep(
  meta: ForeignMeta,
  record: ControlWatchRecord | null,
  live: boolean,
  opts: ForeignOptions = {}
): { meta: ForeignMeta; tell: ControlChange | null } {
  const newest = record?.changes[0]?.at ?? null;
  const seen = newest ?? meta.seen;
  if (!live) return { meta: { live: false, seen, told: null }, tell: null };
  if (!meta.live) {
    return { meta: { live: true, seen, told: null }, tell: null };
  }
  const after = meta.seen === null ? -Infinity : Date.parse(meta.seen);
  const c = foreignChange(record, after, opts);
  if (c !== null) {
    return {
      meta: { live: true, seen, told: { at: c.at, until: c.validUntil } },
      tell: c,
    };
  }
  const newer =
    newest !== null && Date.parse(newest) > after && newest !== meta.told?.at;
  return {
    meta: { live: true, seen, told: newer ? null : meta.told },
    tell: null,
  };
}
