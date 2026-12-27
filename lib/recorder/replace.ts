import { createHash } from 'node:crypto';
import { localDate } from '../db/time';
import type { Storage } from '../db/types';
import type { ApplianceRole } from '../ems/appliances';
import {
  deviceOfTarget,
  metasAfterReplace,
  REPLACE_METAS,
  REPLACE_SETTINGS,
  settingsAfterReplace,
  type ReplaceTarget,
  type SettingsBag,
} from '../ems/device-replace';
import {
  keptSocketChecks,
  readSocketChecks,
  SOCKET_CHECK_META,
} from '../ems/socket-check';
import { energyAgainFrom } from '../ems/year-energy';
import { RENAMED_CAPABILITIES } from '../homey/capability-rename';
import { describeError } from '../logger';
import { BATTERY_METER, readRoles, ROLES_KEY } from '../roles/roles';
import { moveSignal, moveTexts, type SignalMove } from './merge-devices';

/**
 * 0.6.4: carrying out "Vervangen door…", so that a stop of the app halfway
 * does no harm. What has to be done is written down first (the journal, meta
 * `deviceReplace`); every step may be done again. After a stop the next start
 * finishes it before the first minute is recorded and before the first plan.
 *
 * The order: the measurements first, then the settings, then the small state.
 * The other way round a task would point at a plug without a past: no
 * consumption profile, so no plan. When already the very first value cannot
 * be moved nothing has changed, and nothing will. When a later one fails, the
 * settings follow all the same and the rest is tried at the next start.
 *
 * Synchronous: no plan run, no check of the group and no recorded minute can
 * come in between.
 */

export const REPLACE_META = 'deviceReplace';

/**
 * Homey may not have stored a setting yet when the app is killed right after
 * the last step: at a start this soon after it (s) the settings are looked at
 * once more.
 */
export const RECHECK_S = 600;

export type ReplaceStep = 'ready' | 'data' | 'settings' | 'done';

export interface ReplaceJournal {
  v: 1;
  from: string;
  to: string;
  fromName: string;
  toName: string;
  atS: number;
  cutS: number;
  /** So that finishing it needs no Homey. */
  target: ReplaceTarget;
  signals: SignalMove[];
  /** The old device is still in Homey. */
  paired: boolean;
  /** What kind of device the app took the old one for. */
  role: ApplianceRole | null;
  /** `ready`: nothing has moved; `data`: the measurements are moving. */
  step: ReplaceStep;
  /** The settings have moved; only measurements are left. */
  settled?: true;
  doneS?: number;
  /**
   * Per setting that was changed: what it was and what it became (hashes).
   * One that was set by anyone else since is taken off this list
   * (`settingSet`), so it is not put back at the next start.
   */
  set?: Record<string, [before: string, after: string]>;
}

export interface ReplaceOutcome {
  /**
   * `done`; `part`: some of it waits for the next start; `none`: nothing has
   * changed.
   */
  state: 'done' | 'part' | 'none';
  error: string | null;
  /** The settings that changed. */
  settings: string[];
}

export interface ReplaceSettings {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

export interface ReplaceRun {
  nowS: number;
  timeZone: string;
}

/** The app had no quiet moment in time (`ShadowService.betweenRuns`). */
export class GateBusy extends Error {
  constructor() {
    super('the app is busy');
    this.name = 'GateBusy';
  }
}

const STEPS: readonly string[] = ['ready', 'data', 'settings', 'done'];

/** The replacement written down, or null. */
export function readJournal(
  storage: Pick<Storage, 'getMeta'>
): ReplaceJournal | null {
  try {
    const j = JSON.parse(
      storage.getMeta(REPLACE_META) || 'null'
    ) as ReplaceJournal | null;
    return j?.v === 1 &&
      typeof j.from === 'string' &&
      typeof j.to === 'string' &&
      typeof j.cutS === 'number' &&
      typeof j.target?.id === 'string' &&
      Array.isArray(j.target.caps) &&
      Array.isArray(j.signals) &&
      STEPS.includes(j.step)
      ? j
      : null;
  } catch {
    return null;
  }
}

/** One that has begun and is not finished. */
export function openJournal(
  storage: Pick<Storage, 'getMeta'>
): ReplaceJournal | null {
  const j = readJournal(storage);
  return j === null || j.step === 'done' ? null : j;
}

function write(storage: Storage, journal: ReplaceJournal): void {
  storage.setMeta(REPLACE_META, JSON.stringify(journal));
}

function bagOf(settings: ReplaceSettings): SettingsBag {
  return Object.fromEntries(REPLACE_SETTINGS.map(k => [k, settings.get(k)]));
}

const hashOf = (value: unknown): string =>
  createHash('sha256')
    .update(JSON.stringify(value ?? null))
    .digest('hex')
    .slice(0, 16);

/**
 * A setting was set: by the user, by the app, or by the replacement itself
 * (Homey tells of all of them). One that is no longer what the replacement
 * made of it is left alone from here on, also when it is again what it was
 * before: the user may have put the old plug back.
 */
export function settingSet(
  storage: Pick<Storage, 'getMeta' | 'setMeta'>,
  key: string,
  value: unknown
): void {
  const j = readJournal(storage);
  const was = j?.set?.[key];
  if (!j?.set || was === undefined || hashOf(value) === was[1]) return;
  delete j.set[key];
  storage.setMeta(REPLACE_META, JSON.stringify(j));
}

/**
 * The settings and the small state; the values from before to an event.
 * `lost`: once more after a start, and then only the settings that are what
 * they were before the replacement and that nobody set since: those Homey did
 * not keep. The small state is in the database, which does keep it.
 */
function settle(
  storage: Storage,
  settings: ReplaceSettings,
  j: ReplaceJournal,
  nowS: number,
  lost = false
): string[] {
  const before = bagOf(settings);
  const next = settingsAfterReplace(before, j.from, j.target, nowS, {
    paired: j.paired,
    role: j.role,
  });
  const keys = Object.keys(next).filter(
    k => !lost || j.set?.[k]?.[0] === hashOf(before[k])
  );
  if (keys.length > 0 || j.settled !== true) {
    storage.writeEvent({
      ts: nowS,
      kind: 'replace',
      text: `${j.fromName} replaced by ${j.toName}`,
      data: JSON.stringify({
        from: j.from,
        to: j.to,
        cutS: j.cutS,
        // For help afterwards: what the settings were.
        before: Object.fromEntries(keys.map(k => [k, before[k] ?? null])),
      }),
    });
  }
  // Before the task moves: from the first check of the group on, the plug of
  // the battery is not believed on its word (`ems/socket-check.ts`). The check
  // of the plug of another battery goes on.
  if (keys.includes(ROLES_KEY)) {
    const raw = storage.getMeta(SOCKET_CHECK_META);
    const checks = readSocketChecks(raw);
    for (const key of Object.keys(checks)) {
      if (key.startsWith(`${j.from}/`)) delete checks[key];
    }
    for (const [role, refs] of Object.entries(
      readRoles(next[ROLES_KEY])?.current ?? {}
    )) {
      const ref = refs.find(r => r.deviceId === j.to);
      if (!ref || !role.startsWith(BATTERY_METER)) continue;
      const key = `${ref.deviceId}/${ref.capability}`;
      checks[key] = { key, battery: role.slice(BATTERY_METER.length) };
    }
    const kept = keptSocketChecks(checks);
    if (kept !== (raw ?? '')) storage.setMeta(SOCKET_CHECK_META, kept);
  }
  for (const key of keys) {
    settings.set(key, next[key]);
    j.set = {
      ...j.set,
      [key]: [hashOf(before[key]), hashOf(next[key])],
    };
  }
  if (lost) return keys;
  const metas = metasAfterReplace(
    Object.fromEntries(REPLACE_METAS.map(k => [k, storage.getMeta(k)])),
    j.from,
    j.to,
    j.signals.map(m => [m.from, m.to] as const)
  );
  for (const [key, value] of Object.entries(metas)) storage.setMeta(key, value);
  return keys;
}

/** The tasks whose meters are in the energy per day (`year-energy.ts`). */
const inEnergy = (role: string): boolean =>
  ['grid', 'pv_ac', 'pv_dc'].includes(role) || role.startsWith(BATTERY_METER);

/**
 * 0.7.2: the days from the cut on had been worked out without the meter that
 * stopped. May be done again after a stop.
 */
function energyAgain(
  storage: Storage,
  settings: ReplaceSettings,
  j: ReplaceJournal,
  timeZone: string
): void {
  const now = readRoles(settings.get(ROLES_KEY))?.current ?? {};
  const counts = Object.entries(now).some(
    ([role, refs]) => inEnergy(role) && refs.some(r => r.deviceId === j.to)
  );
  if (!counts || j.signals.length === 0) return;
  const cutS = Math.min(...j.signals.map(m => m.cutS));
  energyAgainFrom(storage, localDate(cutS, timeZone));
}

/**
 * Carries the journal out from the step it is at. Never throws. The journal
 * itself must have been written by the caller (`startReplace`).
 */
export function runReplace(
  storage: Storage,
  settings: ReplaceSettings,
  journal: ReplaceJournal,
  run: ReplaceRun
): ReplaceOutcome {
  const j = journal;
  let error: string | null = null;
  let changed: string[] = [];
  const failed = (e: unknown): void => {
    error ??= describeError(e);
  };
  try {
    if (j.step === 'ready' || j.step === 'data') {
      const known = new Set(storage.listSignals().map(s => s.key));
      let moved = j.step === 'data' || j.signals.some(m => !known.has(m.from));
      for (const move of j.signals) {
        try {
          moveSignal(storage, move, j.target, run.nowS, run.timeZone);
        } catch (e) {
          if (!moved) {
            // The files of the simplest storage have no way back: there it is
            // tried again. A database undid it, and what is written along with
            // the move as well: nothing has changed.
            if (storage.kind === 'sqlite') storage.setMeta(REPLACE_META, '');
            return { state: 'none', error: describeError(e), settings: [] };
          }
          failed(e);
        }
        if (!moved || j.step === 'ready') {
          moved = true;
          j.step = 'data';
          write(storage, j);
        }
      }
      try {
        moveTexts(
          storage,
          j.from,
          deviceOfTarget(j.target),
          RENAMED_CAPABILITIES
        );
      } catch (e) {
        failed(e);
      }
      if (error === null) {
        j.step = 'settings';
        write(storage, j);
      }
    }
    if (j.settled !== true) {
      changed = settle(storage, settings, j, run.nowS);
      j.settled = true;
    }
    energyAgain(storage, settings, j, run.timeZone);
    if (error === null) {
      j.step = 'done';
      j.doneS = run.nowS;
    }
    write(storage, j);
  } catch (e) {
    failed(e);
  }
  return {
    state: error === null ? 'done' : 'part',
    error,
    settings: changed,
  };
}

/**
 * At the start, right after the database opened: finishes what a stop cut
 * short. Null: there was nothing to do. Never throws.
 */
export function resumeReplace(
  storage: Storage,
  settings: ReplaceSettings,
  run: ReplaceRun
): (ReplaceOutcome & { journal: ReplaceJournal }) | null {
  try {
    const j = readJournal(storage);
    if (j === null) return null;
    if (j.step !== 'done') {
      return { ...runReplace(storage, settings, j, run), journal: j };
    }
    const again = run.nowS - (j.doneS ?? j.atS);
    const changed =
      again >= 0 && again < RECHECK_S
        ? settle(storage, settings, j, run.nowS, true)
        : [];
    storage.setMeta(REPLACE_META, '');
    return changed.length === 0
      ? null
      : { state: 'done', error: null, settings: changed, journal: j };
  } catch {
    return null;
  }
}
