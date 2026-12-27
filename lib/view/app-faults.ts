import type { LayerMoved } from '../db/layer-home';
import type { EmsMode } from '../ems/steer';
import type { StatusCode } from '../ems/profile-wait';

/**
 * 0.6.9: what is wrong with the app itself, for the list "Moet ik iets
 * doen?" on tab Overview and "Werkt de app?" on tab System. One rule for
 * both: until 0.6.8 tab System alone knew that recording had stopped, and a
 * plan run that kept failing after an earlier good one was on neither.
 *
 * One missed minute or run says nothing: recording may be silent for 15
 * minutes, the plan for 20. Both are counted from the start of the app at
 * the earliest, or from the last moment it was switched off, so a start is
 * no fault. A plug that is out of reach is none either: the app names that
 * device itself (`stale-devices.ts`), and only a minute in which no device
 * at all could be read counts as not recorded.
 *
 * Without prices no plan can be made, and nobody can do anything about it:
 * the app goes on by itself once they are there. That is said calmly
 * (`prices`), never as a fault. When Homey itself gives nothing, recording
 * and plan fail together: one line (`homey`), not two.
 *
 * Pure: no Homey, no clock.
 */

/** Recording without a good minute for this long is a fault. */
export const REC_LATE_MS = 15 * 60_000;
/** No good plan for this long is a fault. */
export const PLAN_LATE_MS = 20 * 60_000;

export type AppFaultCode =
  | 'store' // the database did not open
  | 'store_files' // plain files instead of it: the history is out of sight
  | 'store_new' // a database instead of plain files: the same (calm)
  | 'rec_off' // recording is switched off: no fault, but said (calm)
  | 'rec_none' // on, and not one minute since the start
  | 'rec_failed' // every device fails
  | 'rec_old' // no minute any more
  | 'plan' // no good plan any more, or none since the start
  | 'prices' // the same, because there are no prices (calm)
  | 'homey'; // rec_failed and plan for one reason: Homey gives no devices

export interface AppFault {
  code: AppFaultCode;
  /** Red (a fault), or a calm line (a choice of the user). */
  bad: boolean;
  /** The last good moment (ms); null: not since the app started. */
  sinceMs: number | null;
  /** What the app itself says about it. */
  text: string | null;
}

/** `RecorderService.recorderBrief()`; times in ms, the minutes in s. */
export interface RecorderBrief {
  startedAt: number | null;
  /** Why the database did not open, or null. */
  storageError: string | null;
  /** Another storage layer than the history is in, with SQLite's words. */
  layerMoved?: (LayerMoved & { error: string | null }) | null;
  enabled: boolean;
  /** When recording was last seen switched off. */
  offMs: number | null;
  lastTs: number | null;
  /** The last minute in which at least one device was read. */
  lastGoodTs: number | null;
}

/** What it needs of `ShadowStatus`. */
export interface PlanSeen {
  lastRunAt: number | null;
  lastOkAt?: number | null;
  lastOffAt?: number | null;
  lastError: string | null;
  errorCode?: StatusCode | null;
  /** Hardly any prices left: an empty plan (`ShadowStatus.pricesShort`). */
  pricesShort?: boolean;
}

export interface FaultInput {
  nowMs: number;
  mode: EmsMode;
  /** Null: the recorder is not there (yet). */
  recorder: RecorderBrief | null;
  /** Null: the part that plans is not there (yet). */
  plan: PlanSeen | null;
}

const latest = (...times: Array<number | null | undefined>): number =>
  Math.max(0, ...times.map(t => t ?? 0));

/** The web API of Homey itself did not answer (`describeError`). */
const HOMEY_DOWN =
  /\/api\/manager\/devices\b|(address|token) of Homey: no answer/;

export function appFaults(i: FaultInput): AppFault[] {
  const out: AppFault[] = [];
  const r = i.recorder;
  // Not started: nothing is late yet.
  if (r === null || r.startedAt === null) return out;
  if (r.storageError !== null) {
    // Without it nothing is recorded and no plan is made: one line.
    return [{ code: 'store', bad: true, sinceMs: null, text: r.storageError }];
  }
  if (r.layerMoved) {
    // The app works, so what else is wrong is told as well.
    const files = r.layerMoved.to === 3;
    out.push({
      code: files ? 'store_files' : 'store_new',
      bad: files,
      sinceMs: r.layerMoved.sinceMs,
      text: r.layerMoved.error,
    });
  }
  if (!r.enabled) {
    out.push({ code: 'rec_off', bad: false, sinceMs: null, text: null });
  } else {
    const good = r.lastGoodTs === null ? null : r.lastGoodTs * 1000;
    if (i.nowMs - latest(r.startedAt, r.offMs, good) > REC_LATE_MS) {
      const last = r.lastTs === null ? null : r.lastTs * 1000;
      out.push({
        code:
          last === null
            ? 'rec_none'
            : i.nowMs - last > REC_LATE_MS
              ? 'rec_old'
              : 'rec_failed',
        bad: true,
        sinceMs: last !== null && i.nowMs - last > REC_LATE_MS ? last : good,
        text: null,
      });
    }
  }
  const p = i.plan;
  const why = p?.errorCode ?? null;
  // The wait for the first full day is no fault (P20): the app says when.
  if (i.mode !== 'off' && why !== 'profile_wait') {
    const good = p?.lastOkAt ?? null;
    const late = i.nowMs - latest(r.startedAt, p?.lastOffAt, good);
    const rec = out.findIndex(f => f.code === 'rec_failed');
    if (late > PLAN_LATE_MS && (why === 'no_prices' || p?.pricesShort)) {
      out.push({ code: 'prices', bad: false, sinceMs: good, text: null });
    } else if (
      late > PLAN_LATE_MS &&
      rec >= 0 &&
      HOMEY_DOWN.test(p?.lastError ?? '')
    ) {
      out[rec] = { ...out[rec]!, code: 'homey' };
    } else if (late > PLAN_LATE_MS) {
      out.push({
        code: 'plan',
        // Never a plan, and a step of the setup is still to do: calm.
        bad: good !== null || why === null,
        sinceMs: good,
        text: p?.lastError ?? null,
      });
    }
  }
  return out;
}
