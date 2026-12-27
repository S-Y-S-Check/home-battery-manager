import type { EmsMode, LockCode } from '../ems/steer';

/**
 * 0.6.9: does the app steer the battery at this moment, and if Live is on
 * but it does not: what it waits for. For GET /ems/steer, which the page
 * asks after a save, so the confirmation can say whether the battery
 * notices anything (`save-effect.ts`).
 *
 * The mode is the SAVED one (app setting `emsMode`), never the one of the
 * last plan run: right after a start there is no run yet, and until 0.6.8
 * the page then said "Schaduw" while Live was on (owner, 23-12-2026).
 *
 * Pure: no Homey, no clock.
 */

/**
 * `start`: no plan run since the app started. `plan`: the last run made no
 * plan, so Live left the battery to itself.
 */
export type SteerWait = 'start' | 'battery' | 'lock' | 'plan';

export interface SteerNow {
  mode: EmsMode;
  /** Live, and it really steers (as `steeringNow` of the widgets). */
  steers: boolean;
  /** Only in Live that does not steer. */
  waits: SteerWait | null;
  /** The reasons of the safety lock in words, when it has any. */
  why: string | null;
  /** With `battery`: not connected since (ms), when known. */
  sinceMs: number | null;
}

/** What it needs of the status (`ShadowStatus`, all of it may be absent). */
export interface SteerSeen {
  lastRunAt?: number | null;
  lastError?: string | null;
  last?: { safe?: string } | null;
  steer?: {
    live?: {
      active?: boolean;
      awaySince?: number;
      interlock?: { ok: boolean; reasons: string[]; codes?: LockCode[] };
    };
  } | null;
}

/** Live is on, but the app has made no plan since it started. */
export function startingNow(
  mode: EmsMode | null | undefined,
  status: SteerSeen | null | undefined
): boolean {
  return mode === 'live' && (status?.lastRunAt ?? null) === null;
}

/** Live is on, but the last run made no plan to steer by. */
export function planFails(status: SteerSeen | null | undefined): boolean {
  return (status?.lastError ?? null) !== null || !!status?.last?.safe;
}

export function steerNow(
  mode: EmsMode,
  status: SteerSeen | null | undefined
): SteerNow {
  const quiet: SteerNow = {
    mode,
    steers: false,
    waits: null,
    why: null,
    sinceMs: null,
  };
  if (mode !== 'live') return quiet;
  const live = status?.steer?.live;
  if (live?.awaySince !== undefined) {
    return { ...quiet, waits: 'battery', sinceMs: live.awaySince };
  }
  if (live?.active === true) {
    return planFails(status)
      ? { ...quiet, waits: 'plan' }
      : { ...quiet, steers: true };
  }
  if (startingNow(mode, status)) return { ...quiet, waits: 'start' };
  const lock = live?.interlock;
  const reasons = lock && !lock.ok ? lock.reasons : [];
  // Only the battery is missing: that is said in its own words.
  if (reasons.length > 0 && lock?.codes?.every(c => c === 'no_battery')) {
    return { ...quiet, waits: 'battery' };
  }
  if (reasons.length === 0 && planFails(status)) {
    return { ...quiet, waits: 'plan' };
  }
  return {
    ...quiet,
    waits: 'lock',
    why: reasons.length > 0 ? reasons.join('; ') : null,
  };
}
