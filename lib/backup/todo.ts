import { AWAY_KEY, readAway } from '../ems/away';
import type { BatteryOn } from '../ems/battery-on';
import { EMPTY_BLOCK_KEY } from '../ems/empty-charge';
import { LATE_MS, PLANNED_KEY, readPlanned } from '../ems/planned-runs';
import { readTonight, TONIGHT_KEY, tonightSpan } from '../ems/tonight';
import type { Kept, SettingsOut } from './inside';
import type { BackupPowers, BackupTodo } from './types';

/**
 * 0.7.2: "Doe dit nog" (M177): what is left for the user after a back-up was
 * put back, or after he went to his other set of data. Only what counts for
 * him, in one fixed order. What the app can see for itself goes away by itself;
 * the other lines he can answer with "Hoeft niet".
 *
 * Pure: no Homey, no clock, no I/O.
 */

type K = BackupTodo['k'];

export interface TodoFacts {
  /** [S] What each battery does; null: the app steers, or gives it back. */
  batteries: readonly BatteryOn[] | null;
  /** [S] Batteries whose powers in Homey can be compared with those of then. */
  powers: ReadonlyArray<{
    name: string;
    was: BackupPowers;
    is: BackupPowers;
  }>;
  /** [S] What else was set at an own device then, and is not so now. */
  sets: ReadonlyArray<{ name: string; was: Array<[string, string]> }>;
  /** Own devices of then that are not there, nor replaced. */
  missing: readonly string[];
  /** Devices in use that Homey does not show the app, or has no longer. */
  hidden: readonly string[];
  gone: readonly string[];
  /** Ticked in the days of now and recorded no longer. */
  unrecorded: readonly string[];
  /** [S] It was on then, and is not now. */
  intervene: boolean;
  planned: { names: string[]; night: boolean; away: boolean } | null;
  /** Days still to be worked out again. */
  counting: number;
  /** Live was on then and is not now: when it may go on (null: now). */
  live: { fromMs: number | null } | null;
  /** Answered with "Hoeft niet". */
  off: ReadonlySet<K>;
}

/** So many names in one line; then "en nog 4". */
export const NAMES_SHOWN = 3;

const same = (a: BackupPowers, b: BackupPowers): boolean =>
  a.chargeW === b.chargeW && a.dischargeW === b.dischargeW;

export function todoOf(f: TodoFacts): BackupTodo[] {
  const out: BackupTodo[] = [];
  // Never two lines about the battery: a fixed order says more than "unknown".
  const fixed = f.batteries?.find(b => b.on === 'fixed');
  if (fixed !== undefined) {
    out.push({ k: 'battery', mode: 'fixed', watts: fixed.watts });
  } else if (f.batteries?.some(b => b.on === 'unknown')) {
    out.push({ k: 'battery', mode: 'unknown' });
  }
  for (const { name, was, is } of f.powers) {
    if (!same(was, is)) out.push({ k: 'limits', name, was, is });
  }
  for (const { name, was } of f.sets) out.push({ k: 'sets', name, was });
  for (const k of ['missing', 'hidden', 'gone'] as const) {
    if (f[k].length > 0) out.push({ k, names: [...f[k]] });
  }
  if (f.unrecorded.length > 0) {
    out.push({
      k: 'unrecorded',
      names: f.unrecorded.slice(0, NAMES_SHOWN),
      more: Math.max(0, f.unrecorded.length - NAMES_SHOWN),
    });
  }
  if (f.intervene) out.push({ k: 'intervene' });
  if (f.planned !== null) out.push({ k: 'planned', ...f.planned });
  if (f.counting > 0) out.push({ k: 'counting', days: f.counting });
  if (f.live !== null) out.push({ k: 'live', fromMs: f.live.fromMs });
  return out.filter(x => !f.off.has(x.k));
}

/** How many of them the user has to do; working out days goes by itself. */
export const openOf = (todo: readonly BackupTodo[]): number =>
  todo.filter(x => x.k !== 'counting').length;

/** Until when what was left behind counts (ms); 0: nothing of that kind. */
export interface PlannedEnds {
  runs: Record<string, number>;
  night: number;
  away: number;
}
/** Niet thuis without an end. */
export const NO_END = 8.64e15;

/**
 * When what `settingsAfter` left behind is over: after that nobody has to set
 * it ready again. From the settings it stood in: those of now, and Niet thuis
 * of the back-up as well.
 */
export function plannedEnds(
  planned: SettingsOut['planned'],
  now: Kept,
  back: Kept,
  nowMs: number,
  zone: string
): PlannedEnds | null {
  if (planned === null) return null;
  // One that was taken back ("Toch niet") is kept in that list as well.
  const runs = readPlanned(now[PLANNED_KEY])
    .filter(p => planned.ids.includes(p.id) && p.off !== true)
    .map(p => [p.id, p.startMs + LATE_MS]);
  const nights = [now[TONIGHT_KEY], now[EMPTY_BLOCK_KEY]].flatMap(raw => {
    const t = readTonight(raw);
    const span = t === null ? null : tonightSpan(t, zone);
    return span === null ? [] : [span.endMs];
  });
  const away = [now[AWAY_KEY], back[AWAY_KEY]]
    .flatMap(raw => readAway(raw, nowMs).periods)
    .map(p => p.untilMs ?? NO_END);
  return {
    runs: Object.fromEntries(runs) as Record<string, number>,
    night: planned.night ? Math.max(0, ...nights) : 0,
    away: planned.away ? Math.max(0, ...away) : 0,
  };
}

/** What of it is not over yet; null: nothing. */
export function plannedNow(
  ends: PlannedEnds | null,
  nowMs: number,
  nameOf: (id: string) => string
): TodoFacts['planned'] {
  if (ends === null) return null;
  const names = Object.entries(ends.runs)
    .filter(([, endMs]) => endMs > nowMs)
    .map(([id]) => nameOf(id));
  const night = ends.night > nowMs;
  const away = ends.away > nowMs;
  return names.length > 0 || night || away ? { names, night, away } : null;
}
