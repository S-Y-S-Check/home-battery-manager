import { localDayStart, nextLocalDayStart, safeTimeZone } from '../db/time';

/**
 * 0.5.2: WHEN the app reads the battery's own control settings (its
 * schedules) by itself, so the database shows whether the battery keeps
 * receiving schedules (for example once Sunpura AI is no longer used).
 *
 * Pure: no Homey, no clock, no I/O; times come in as epoch milliseconds.
 * The read itself is `Get: "EnergycontrolparametersList"` (a read, never a
 * Set) through the battery session's own queue: control-watch-runner.ts.
 *
 * The rules, and why:
 *  - first read FIRST_READ_DELAY_MS after the session is up: the session's
 *    own start-up reads and the first polls are out of the way;
 *  - then every READ_EVERY_MS, plus one read AFTER_MIDNIGHT_MS after local
 *    midnight (Homey's zone): a day schedule (PeriodValidTimestamp) is set
 *    for one day and changes then;
 *  - never two reads within MIN_GAP_MS, also across an app restart (the
 *    time of the last read is kept): an unanswered read holds the battery's
 *    only connection for up to 10 s, and a poll waits behind it;
 *  - after NO_ANSWER_LIMIT reads in a row without an answer, the next one
 *    only after NO_ANSWER_PAUSE_MS: a battery that does not answer this read
 *    should not cost the polls 10 s every hour;
 *  - nothing while the session is down (no upSinceMs).
 *
 * 0.6.1: how often depends on the battery tile (target_power_mode,
 * `readCadence`). Only on Sunpura AI ('device') does Sunpura send day
 * schedules, so only then every hour. On any other mode the 00:10 read
 * stays, plus one safety read every SAFETY_READ_MS. While Live steers
 * (steer mode live) always every hour: the tile is then written by the app
 * itself and says nothing of Sunpura AI, and the warning "the battery got
 * a schedule of Sunpura meanwhile" lives on these reads. A switch of the
 * tile to Sunpura AI (by the user, not by Live) brings one read
 * AI_SWITCH_READ_MS later (the schedule follows the switch), still never
 * within MIN_GAP_MS of the read before. Fewer reads hold the only
 * connection less often; each read stays a Get, never a Set.
 */

export const FIRST_READ_DELAY_MS = 2 * 60_000;
export const READ_EVERY_MS = 60 * 60_000;
export const MIN_GAP_MS = 15 * 60_000;
export const AFTER_MIDNIGHT_MS = 10 * 60_000;
export const NO_ANSWER_LIMIT = 2;
export const NO_ANSWER_PAUSE_MS = 6 * 60 * 60_000;
export const SAFETY_READ_MS = 6 * 60 * 60_000;
export const AI_SWITCH_READ_MS = 3 * 60_000;
/** The tile value of Sunpura AI (lib/homey/ems-command.ts MODE_SELF_AI). */
export const AI_TILE = 'device';

export interface ControlWatchTiming {
  // Epoch ms at which the last read was sent, answered or not; null before
  // the first read ever.
  lastAttemptMs: number | null;
  // Reads in a row without an answer.
  noAnswerStreak: number;
}

export type ControlReadReason =
  'first' | 'hourly' | 'safety' | 'ai_switch' | 'midnight' | 'retry';

/** How often the regular read comes, by the battery tile. */
export interface ReadCadence {
  everyMs: number;
  reason: 'hourly' | 'safety';
}

/**
 * The regular read by the battery tile (target_power_mode): every hour on
 * Sunpura AI ('device'); every six hours on any other known mode. An
 * unknown tile (no value yet, or no getter) keeps the hourly read of
 * before: the app cannot tell that Sunpura is off. While Live steers every
 * hour, whatever the tile says (the app sets it itself).
 */
export function readCadence(
  tile: string | null | undefined,
  liveSteers = false
): ReadCadence {
  if (
    liveSteers ||
    tile === null ||
    tile === undefined ||
    tile === '' ||
    tile === AI_TILE
  ) {
    return { everyMs: READ_EVERY_MS, reason: 'hourly' };
  }
  return { everyMs: SAFETY_READ_MS, reason: 'safety' };
}

/** What the plan knows of the battery tile. */
export interface ControlReadContext {
  // target_power_mode now; undefined = not known (no getter).
  tile?: string | null;
  // When the tile last switched to Sunpura AI (epoch ms), or null.
  aiSwitchAtMs?: number | null;
  // Live steers (steer mode live): hourly, whatever the tile.
  liveSteers?: boolean;
}

export interface ControlReadPlan {
  atMs: number;
  reason: ControlReadReason;
}

/** Epoch ms of the first local 00:10 strictly after `afterMs`. */
export function midnightReadAfter(afterMs: number, timeZone: string): number {
  const zone = safeTimeZone(timeZone);
  const afterS = Math.floor(afterMs / 1000);
  const today = localDayStart(afterS, zone) * 1000 + AFTER_MIDNIGHT_MS;
  if (today > afterMs) return today;
  return nextLocalDayStart(afterS, zone) * 1000 + AFTER_MIDNIGHT_MS;
}

/**
 * The next read: when and why. Null while the session is down. `nowMs` only
 * guards against a clock that was set back: a last read "in the future"
 * counts as a read now, so the watch never waits days for it.
 */
export function nextControlRead(
  timing: ControlWatchTiming,
  upSinceMs: number | null,
  nowMs: number,
  timeZone: string,
  context: ControlReadContext = {}
): ControlReadPlan | null {
  if (upSinceMs === null || !Number.isFinite(upSinceMs)) return null;
  const firstAt = upSinceMs + FIRST_READ_DELAY_MS;
  const rawLast = timing.lastAttemptMs;
  if (rawLast === null || !Number.isFinite(rawLast)) {
    return { atMs: firstAt, reason: 'first' };
  }
  const last = Math.min(rawLast, nowMs);
  if (timing.noAnswerStreak >= NO_ANSWER_LIMIT) {
    return {
      atMs: Math.max(last + NO_ANSWER_PAUSE_MS, firstAt),
      reason: 'retry',
    };
  }
  const notBefore = Math.max(last + MIN_GAP_MS, firstAt);
  let plan: ControlReadPlan;
  if (last < upSinceMs) {
    // A session that came up after the last read (app restart, battery
    // back after an outage): read again soon, within the minimum gap.
    plan = { atMs: firstAt, reason: 'first' };
  } else {
    const cadence = readCadence(context.tile, context.liveSteers === true);
    const regular = last + cadence.everyMs;
    const midnight = midnightReadAfter(last, timeZone);
    plan =
      midnight < regular
        ? { atMs: midnight, reason: 'midnight' }
        : { atMs: regular, reason: cadence.reason };
    // The tile went to Sunpura AI after the last read: read soon after.
    const switchAt = context.aiSwitchAtMs;
    if (
      typeof switchAt === 'number' &&
      Number.isFinite(switchAt) &&
      switchAt > last
    ) {
      const soon = switchAt + AI_SWITCH_READ_MS;
      if (soon < plan.atMs) plan = { atMs: soon, reason: 'ai_switch' };
    }
  }
  return { atMs: Math.max(plan.atMs, notBefore), reason: plan.reason };
}
