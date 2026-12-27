import { messageHead } from '../app-name';
import { OWN_APP, P1METER, type RoleRef, type Roles } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';
import { localTime } from './planner';
import { pick, type TextLang } from './text-lang';
import { wattText } from './words';

/**
 * 0.5.0: a second (or third) grid meter as a backup.
 *
 * The grid role holds up to three meters. The app reads the first one; it
 * takes the next healthy one only when the meter in use gives no reading
 * (device gone or unavailable, no value, not updated for minutes) or keeps
 * exactly the same value for a long time while another meter moves. A
 * difference between the meters is never a reason: two meters on the same
 * smart meter differ by a few watts all day. It goes back to an earlier
 * meter only after that one has been healthy without a break for a while,
 * and not sooner than a minimum time after the last switch (no flapping).
 *
 * Every reader of the grid meter (plan, house load, minute checks, the
 * paper execution, "Nu", the learner and the day counters) gets its meter
 * from `activeGrid`, through `pickSources` (shadow.ts). With one meter, or
 * a healthy first meter, the choice is the first meter: as in 0.4.29.
 *
 * The meter in use, since when and why is kept in the meta table (key
 * `gridFailover`), so a restart does not switch back at once. What the app
 * saw per meter (last value, since when healthy) lives in memory only: after
 * a restart it is counted again, which only delays a switch. Review:
 * and a switch back, which waits until the app watched the earlier
 * meter for HANG_MS (else a meter that still hangs looks healthy again).
 *
 * The check runs at every plan run (5 min) and, in Off with a shared group,
 * when the group guard's meters are read. In the first ten minutes after
 * the app starts it only watches (a Homey restart).
 *
 * Pure: no Homey, no clock; the database only through getMeta/setMeta and
 * the summaries passed in.
 */

export const GRID_FAILOVER_META = 'gridFailover';

/**
 * A reading Homey has not updated for this long is no reading. A grid meter
 * reports every 1 to 10 s and its power moves by a few watts all the time;
 * ten minutes keeps a quiet night (a meter that reports in 10 W steps) far
 * from a switch. Two plan runs at most.
 */
export const STALE_MS = 10 * 60_000;
/**
 * Exactly the same value for this long, while another meter moved in that
 * time, is a hanging reading (as the solar guard's 30 minutes, PV_STALE_MS).
 */
export const HANG_MS = 30 * 60_000;
/**
 * Unavailable or without a value: only after this long, so that one missed
 * reading (a restart of the meter's app, a short wifi gap) is no switch. At
 * a plan run every 5 minutes: two runs in a row.
 */
export const NO_VALUE_CONFIRM_MS = 4 * 60_000;
/**
 * After the app starts it only watches this long before it leaves a meter:
 * Homey restarts every week (back-up), and the apps of other meters may
 * need minutes before their first value; until then Homey shows the time
 * of a value from before the restart (stale).
 */
export const START_GRACE_MS = 10 * 60_000;
/** 0.7.2: a number is the same all the time only when looked at so often. */
const LOOK_GAP_MS = 20 * 60_000;
/** Back to an earlier meter only after it was healthy this long, unbroken. */
export const RECOVER_MS = 15 * 60_000;
/**
 * 0.7.2: a number older than this is not one of now: it proves nothing about
 * what the battery does. For the plan it counts on until STALE_MS. Less than the
 * time between two plan runs, for two in a row are what counts as proof; not
 * less than it has to be, for a meter in steps of 10 W may stand still a while.
 */
const NOW_MS = 4 * 60_000;
/** And never sooner than this after the last switch. */
export const MIN_DWELL_MS = 30 * 60_000;
/**
 * The history (learner, day counters, evaluation) follows a backup only
 * when its power has been recorded at least this long: a week is the
 * learner's half-life. Else it stays on the first meter, whose past is in
 * the database; a plan without a full day of history would stop.
 */
export const HISTORY_MIN_S = 7 * 86400;
/**
 * Review: tab Bronnen shows a switch back as such for a day;
 * after that just the meter in use.
 */
export const BACK_SHOWN_MS = 24 * 3600_000;
/** Review (devices): a battery's own grid reading in a message. */
export const BATTERY_GRID_LABEL = 'netmeting van de thuisaccu';
/** 0.5.8: the same label in an English message. */
export const BATTERY_GRID_LABEL_EN = 'grid reading of the home battery';

export type GridProblem = 'unavailable' | 'no_value' | 'stale' | 'hanging';

/** One meter as Homey shows it now. */
export interface MeterSample {
  available: boolean;
  value: number | null;
  /** Homey's time of the last update (epoch ms), null when not given. */
  updatedMs: number | null;
  /** The counters (kWh), when the device has them. */
  consumed: number | null;
  returned: number | null;
}

/** What the app makes of one meter at a check. */
export interface MeterHealth {
  problem: GridProblem | null;
  /** Since when the problem is there (epoch ms); null when healthy. */
  sinceMs: number | null;
  /** Bad long enough to leave it. */
  failed: boolean;
  /** Healthy without a break since (epoch ms); null when not healthy. */
  goodSinceMs: number | null;
  /**
   * Review: since when the app watches this meter (epoch ms): the
   * hang test needs HANG_MS of watching. Absent: watched long enough.
   */
  watchedSinceMs?: number;
}

/** 0.7.2: one grid meter at the last check, for `no-grid.ts`. */
export interface MeterNow {
  /** Its device. */
  id: string;
  /** What the battery itself reads from the grid meter. */
  battery: boolean;
  name: string | null;
  problem: GridProblem | null;
  sinceMs: number | null;
  /** Bad long enough to leave it. */
  failed: boolean;
  /** The number it shows (W). */
  w: number | null;
  updatedMs: number | null;
  /** Since when it shows that number, as far as the app saw (epoch ms). */
  stillMs: number | null;
  /** It counts in steps of so many W, by what the app saw: 1, 10, 50, 100. */
  stepW: number;
}

/** Kept in the meta table: the meter in use and why. */
export interface FailoverState {
  /** "<device>/<capability>" of the meter in use; null = the first. */
  active: string | null;
  /** When the app last switched (epoch ms); null = never. */
  sinceMs: number | null;
  /** What was wrong with the meter it left; 'back' = back to an earlier one. */
  reason: GridProblem | 'back' | null;
  /** The meter it left ("<device>/<capability>"). */
  from: string | null;
  /** Since when that meter had the problem, or the earlier one was good. */
  problemSinceMs: number | null;
}

export const NO_FAILOVER: FailoverState = {
  active: null,
  sinceMs: null,
  reason: null,
  from: null,
  problemSinceMs: null,
};

/** The grid meter for the live readings and for the history. */
export interface GridChoice {
  /** Slot in use (0 = the first meter). */
  slot: number;
  live: RoleRef | null;
  history: RoleRef | null;
}

/** A switch, for the timeline (kind 'meter'). Slots count from 0. */
export interface GridEvent {
  kind: 'switch' | 'back';
  from: number;
  to: number;
  problem: GridProblem | null;
  /** Problem since (switch) or healthy since (back), epoch ms. */
  sinceMs: number;
  /** The hanging value (W), for the text. */
  value: number | null;
}

export interface StepResult {
  choice: GridChoice;
  events: GridEvent[];
  /** The message of each event, for the timeline (`gridEventText`). */
  texts: string[];
  /**
   * Set when the check failed (the choice is then the first meter), or
   * when the meter in use could not be kept in the database.
   */
  error?: string;
}

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

export interface MetaStore {
  getMeta(key: string): string | null;
  setMeta(key: string, value: string): void;
}

export const gridKey = (r: RoleRef): string => `${r.deviceId}/${r.capability}`;

const PROBLEMS: readonly string[] = [
  'unavailable',
  'no_value',
  'stale',
  'hanging',
];

const numOrNull = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;

/** The kept state, or none for anything that is not one (old or garbage). */
export function readFailover(raw: string | null | undefined): FailoverState {
  if (typeof raw !== 'string' || raw === '') return { ...NO_FAILOVER };
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return { ...NO_FAILOVER };
  }
  if (typeof v !== 'object' || v === null) return { ...NO_FAILOVER };
  const o = v as Record<string, unknown>;
  const active = typeof o.active === 'string' ? o.active : null;
  if (active === null) return { ...NO_FAILOVER };
  const reason =
    o.reason === 'back' || PROBLEMS.includes(o.reason as string)
      ? (o.reason as FailoverState['reason'])
      : null;
  return {
    active,
    sinceMs: numOrNull(o.sinceMs),
    reason,
    from: typeof o.from === 'string' ? o.from : null,
    problemSinceMs: numOrNull(o.problemSinceMs),
  };
}

/** A meter as Homey shows it now (no device = unavailable, no value). */
export function sampleOf(
  ref: RoleRef,
  devices: readonly DeviceSnapshot[]
): MeterSample {
  const d = devices.find(x => x.id === ref.deviceId);
  const cap = d?.capabilities[ref.capability];
  const at = cap?.lastUpdated ? Date.parse(cap.lastUpdated) : NaN;
  const counter = (id: string): number | null =>
    numOrNull(d?.capabilities[id]?.value);
  return {
    available: d !== undefined && d.available !== false,
    value: numOrNull(cap?.value),
    updatedMs: Number.isFinite(at) ? at : null,
    consumed: counter('meter_power.consumed'),
    returned: counter('meter_power.returned'),
  };
}

/** What the app saw of one meter over the checks (memory only). */
interface Track {
  v: number | null;
  /** When the value was last seen to change (or first seen), epoch ms. */
  changedMs: number;
  badSinceMs: number | null;
  goodSinceMs: number | null;
  /** When the app began to watch it (epoch ms). */
  seenMs: number;
}

type BaseProblem = Exclude<GridProblem, 'hanging'> | null;

/**
 * Review: exactly 0 W is never stale nor hanging. Zero on the meter
 * is what a home battery does all evening; a meter that reports in 10 W
 * steps, or a Homey whose `lastUpdated` is the time of the last *change*
 * (homey-api calls it `lastChanged`), then shows 0 W unchanged for long
 * while a backup with its own noise moves (as the solar guard: only a
 * reading above 0 W hangs). A meter that freezes at exactly 0 W is missed,
 * as in 0.4.29.
 */
const quietZero = (s: MeterSample): boolean => s.value === 0;

/** What is wrong with a meter by itself, now. */
export function baseProblem(s: MeterSample, nowMs: number): BaseProblem {
  if (!s.available) return 'unavailable';
  if (s.value === null) return 'no_value';
  if (s.updatedMs !== null && nowMs - s.updatedMs > STALE_MS && !quietZero(s)) {
    return 'stale';
  }
  return null;
}

/**
 * Health of each meter at this check; updates the tracks. Hanging: the
 * same value for HANG_MS while another meter without a problem changed
 * after it froze. Without a second moving meter nothing counts as hanging
 * (a quiet meter is not wrong on its own).
 */
export function assess(
  keys: readonly string[],
  samples: readonly MeterSample[],
  tracks: Map<string, Track>,
  nowMs: number
): MeterHealth[] {
  const ts = keys.map((k, i) => {
    const s = samples[i]!;
    const t = tracks.get(k);
    // Review: a track from the future (Homey's clock was set back)
    // would hold a meter as hanging, or keep it from counting as healthy,
    // until the clock caught up: start it again.
    const future =
      t !== undefined &&
      Math.max(
        t.changedMs,
        t.badSinceMs ?? -Infinity,
        t.goodSinceMs ?? -Infinity
      ) > nowMs;
    if (t === undefined || future) {
      const fresh: Track = {
        v: s.value,
        changedMs: nowMs,
        badSinceMs: null,
        goodSinceMs: null,
        seenMs: nowMs,
      };
      tracks.set(k, fresh);
      return fresh;
    }
    if (t.v !== s.value) {
      t.v = s.value;
      t.changedMs = nowMs;
    }
    return t;
  });
  const base = samples.map(s => baseProblem(s, nowMs));
  return keys.map((_k, i) => {
    const s = samples[i]!;
    const t = ts[i]!;
    let problem: GridProblem | null = base[i]!;
    // Review: the other meter must still move now (changed within
    // STALE_MS), not only once after this one froze: a backup that froze a
    // minute later is no proof, and the message says it "wel verandert".
    if (
      problem === null &&
      !quietZero(s) &&
      nowMs - t.changedMs >= HANG_MS &&
      ts.some(
        (o, j) =>
          j !== i &&
          base[j] === null &&
          o.changedMs > t.changedMs &&
          nowMs - o.changedMs <= STALE_MS
      )
    ) {
      problem = 'hanging';
    }
    if (problem === null) {
      t.badSinceMs = null;
      t.goodSinceMs ??= nowMs;
      return {
        problem,
        sinceMs: null,
        failed: false,
        goodSinceMs: t.goodSinceMs,
        watchedSinceMs: t.seenMs,
      };
    }
    t.goodSinceMs = null;
    t.badSinceMs ??= nowMs;
    const sinceMs =
      problem === 'stale'
        ? s.updatedMs!
        : problem === 'hanging'
          ? t.changedMs
          : t.badSinceMs;
    // Stale and hanging carry their own duration; the others must last.
    const failed =
      problem === 'stale' ||
      problem === 'hanging' ||
      nowMs - t.badSinceMs >= NO_VALUE_CONFIRM_MS;
    return {
      problem,
      sinceMs,
      failed,
      goodSinceMs: null,
      watchedSinceMs: t.seenMs,
    };
  });
}

/**
 * The meter to use after this check. Leaves the meter in use when it
 * failed, for the first healthy one (lowest slot first); stays when none is
 * healthy, or while the app has only just started (`settled` false). Goes
 * back to an earlier meter when it has been healthy for RECOVER_MS, watched
 * for HANG_MS, and the last switch is MIN_DWELL_MS ago.
 */
export function decide(
  state: FailoverState,
  keys: readonly string[],
  health: readonly MeterHealth[],
  samples: readonly MeterSample[],
  nowMs: number,
  settled = true
): { state: FailoverState; event: GridEvent | null } {
  if (keys.length < 2) {
    return { state: { ...NO_FAILOVER }, event: null };
  }
  let at = state.active === null ? 0 : keys.indexOf(state.active);
  let current = state;
  if (at < 0) {
    // The meter in use left the role (the user chose again): the first.
    at = 0;
    current = { ...NO_FAILOVER };
  } else if (at === 0 && state.active !== null) {
    // The user put the meter in use first: nothing to fall back from.
    current = { ...state, active: null };
  }
  if (current.sinceMs !== null && current.sinceMs > nowMs) {
    // Review: a switch kept "in the future" (Homey's clock was set
    // back) would hold the backup until the clock caught up: from now.
    current = { ...current, sinceMs: nowMs };
  }
  const h = health[at]!;
  if (h.failed) {
    if (!settled) return { state: current, event: null };
    const to = health.findIndex((x, j) => j !== at && x.problem === null);
    if (to < 0) return { state: current, event: null };
    return {
      state: {
        active: to === 0 ? null : keys[to]!,
        sinceMs: nowMs,
        reason: h.problem,
        from: keys[at]!,
        problemSinceMs: h.sinceMs,
      },
      event: {
        kind: 'switch',
        from: at,
        to,
        problem: h.problem,
        sinceMs: h.sinceMs ?? nowMs,
        value: h.problem === 'hanging' ? samples[at]!.value : null,
      },
    };
  }
  if (at > 0 && nowMs - (current.sinceMs ?? 0) >= MIN_DWELL_MS) {
    // Review: never back to a meter the app has not watched for
    // the time the hang test needs: after a restart a meter that still
    // hangs looks healthy (its value counts as new) until HANG_MS later.
    const watched = (x: MeterHealth): boolean =>
      x.watchedSinceMs === undefined || nowMs - x.watchedSinceMs >= HANG_MS;
    const to = health.findIndex(
      (x, j) =>
        j < at &&
        x.goodSinceMs !== null &&
        nowMs - x.goodSinceMs >= RECOVER_MS &&
        watched(x)
    );
    if (to >= 0) {
      return {
        state: {
          active: to === 0 ? null : keys[to]!,
          sinceMs: nowMs,
          reason: 'back',
          from: keys[at]!,
          problemSinceMs: health[to]!.goodSinceMs,
        },
        event: {
          kind: 'back',
          from: at,
          to,
          problem: null,
          sinceMs: health[to]!.goodSinceMs!,
          value: null,
        },
      };
    }
  }
  return { state: current, event: null };
}

/**
 * The one way to the grid meter: the live reading and the history, from
 * the choice of the last check. Without a choice, or with one that no
 * longer fits the roles, the first meter (as in 0.4.29).
 */
export function activeGrid(
  roles: Roles | null,
  choice?: GridChoice | null
): { live: RoleRef | null; history: RoleRef | null } {
  const refs = roles?.current.grid ?? [];
  const first = refs[0] ?? null;
  if (!choice) return { live: first, history: first };
  const known = (r: RoleRef | null): r is RoleRef =>
    r !== null &&
    refs.some(x => x.deviceId === r.deviceId && x.capability === r.capability);
  return {
    live: known(choice.live) ? choice.live : first,
    history: known(choice.history) ? choice.history : first,
  };
}

/** The history follows a backup only with enough of its past recorded. */
function historyRef(
  refs: readonly RoleRef[],
  slot: number,
  signals: ReadonlyArray<{ key: string; firstSeen: number }>,
  nowMs: number
): RoleRef | null {
  const first = refs[0] ?? null;
  const live = refs[slot];
  if (slot === 0 || live === undefined) return first;
  const row = signals.find(s => s.key === gridKey(live));
  return row !== undefined &&
    Math.floor(nowMs / 1000) - row.firstSeen >= HISTORY_MIN_S
    ? live
    : first;
}

// --- texts (0.5.8: Dutch or English, as every message of the app) -------------

/** Before "meter 1" in brackets a name reads well with "De" only like this. */
const nameTakesDe = (name: string): boolean =>
  /meter$/i.test(name) &&
  !/['’]/.test(name) &&
  !/^(de|het|een|mijn|onze|jouw|the|a|an|my|our|your|meter)\b/i.test(name);

/** "meter 2 (P1-meter)", or "meter 2" without a name. */
const meterName = (slot: number, name: string | null): string =>
  `meter ${slot + 1}${name ? ` (${name})` : ''}`;

/** At the start: "De P1-meter (meter 1)", "Meter 1 (netmeting …)", "Meter 1". */
function meterStart(slot: number, name: string | null, lang: TextLang): string {
  if (name !== null && nameTakesDe(name)) {
    return `${pick(lang, 'De', 'The')} ${name} (meter ${slot + 1})`;
  }
  const s = meterName(slot, name);
  return s[0]!.toUpperCase() + s.slice(1);
}

/** The message of a switch, in plain words, with the local time. */
export function gridEventText(
  e: GridEvent,
  names: readonly (string | null)[],
  timeZone: string,
  nowMs?: number,
  lang: TextLang = 'nl'
): string {
  // A problem that began on another day (a long outage, a restart) also
  // names the day, "16-12 om 22:00", so the time cannot be read as today.
  const at = localTime(e.sinceMs, timeZone);
  const sameDay =
    nowMs === undefined || localTime(nowMs, timeZone).date === at.date;
  const hm = sameDay
    ? at.hm
    : `${at.date.slice(8, 10)}-${at.date.slice(5, 7)} ${pick(lang, 'om', 'at')} ${at.hm}`;
  // The fixed label of a battery's own grid reading is Dutch in `names`
  // (the page shows it).
  const nameOf = (slot: number): string | null => {
    const n = names[slot];
    if (n === undefined || n === null || n === '') return null;
    return n === BATTERY_GRID_LABEL
      ? pick(lang, BATTERY_GRID_LABEL, BATTERY_GRID_LABEL_EN)
      : n;
  };
  const head = messageHead(null, lang);
  if (e.kind === 'back') {
    const m = meterStart(e.to, nameOf(e.to), lang);
    const other = `meter ${e.from + 1}`;
    return pick(
      lang,
      `${head}${m} werkt sinds ${hm} weer goed. De app gebruikt hem weer in plaats van ${other}.`,
      `${head}${m} has been working well again since ${hm}. The app uses it again instead of ${other}.`,
      `${head}${m} is sinds ${hm} weer helemaal van de partij. De app gebruikt hem weer; ${other} mag terug op de reservebank. 📡`,
      `${head}${m} has been back in the game since ${hm}. The app uses it again; ${other} may return to the bench. 📡`
    );
  }
  const m = meterStart(e.from, nameOf(e.from), lang);
  const to = meterName(e.to, nameOf(e.to));
  if (e.problem === 'hanging') {
    const w = e.value === null ? null : wattText(e.value, lang);
    return pick(
      lang,
      `${head}${m} ${w === null ? `geeft sinds ${hm} steeds dezelfde waarde` : `blijft sinds ${hm} hangen op ${w}`}. De app gebruikt nu ${to}.`,
      `${head}${m} ${w === null ? 'has kept giving the same value' : `has been stuck at ${w}`} since ${hm}. The app now uses ${to}.`,
      `${head}${m} ${w === null ? `zegt sinds ${hm} steeds hetzelfde` : `is sinds ${hm} blijven steken op ${w}`}. De app stapt daarom over op ${to}, die wel bij de les is. 📡`,
      `${head}${m} ${w === null ? 'has been repeating itself' : `has been stuck at ${w}`} since ${hm}. So the app is moving on to ${to}, which is paying attention. 📡`
    );
  }
  const what =
    e.problem === 'unavailable'
      ? pick(
          lang,
          `is sinds ${hm} niet bereikbaar`,
          `has not been reachable since ${hm}`,
          `is er sinds ${hm} even tussenuit (niet bereikbaar)`,
          `has been out for a stroll since ${hm} (cannot be reached)`
        )
      : e.problem === 'stale'
        ? pick(
            lang,
            `geeft sinds ${hm} geen nieuwe waarde`,
            `has given no new value since ${hm}`,
            `valt sinds ${hm} in herhaling: er komt geen nieuwe waarde`,
            `has had nothing new to say since ${hm}`
          )
        : pick(
            lang,
            `geeft sinds ${hm} geen waarde`,
            `has given no value since ${hm}`,
            `hult zich sinds ${hm} in stilzwijgen: er komt geen waarde`,
            `has been giving us the silent treatment since ${hm}: there is no value`
          );
  return pick(
    lang,
    `${head}${m} ${what}. De app gebruikt nu ${to}.`,
    `${head}${m} ${what}. The app now uses ${to}.`,
    `${head}${m} ${what}. Geen nood: de app kijkt nu op ${to}. 📡`,
    `${head}${m} ${what}. No worries: the app now reads ${to}. 📡`
  );
}

// --- the page (tab Bronnen) ---------------------------------------------------

export interface GridMeterView {
  slot: number;
  deviceId: string;
  capability: string;
  /**
   * Review (devices): the name the messages use (`GridFailover.names`,
   * never the name of this app's own battery), null when none.
   */
  name: string | null;
  /** The battery's own grid reading: it follows the meter the battery reads. */
  batteryGrid: boolean;
  /** At the last check (W). */
  w: number | null;
  problem: GridProblem | null;
  problemSinceMs: number | null;
  /** This meter minus meter 1 (W) at the last check; null for meter 1. */
  diffW: number | null;
  /** Mean of |this − meter 1| per quarter over the last 24 h (W). */
  avgDiffW: number | null;
  avgQuarters: number;
  /** Counters, this minus meter 1 (kWh), when both have them. */
  importDiffKwh: number | null;
  exportDiffKwh: number | null;
}

export interface GridView {
  /** Slot in use (0 = meter 1). */
  active: number;
  sinceMs: number | null;
  reason: GridProblem | 'back' | null;
  /** The slot it left, when it is still in the role. */
  fromSlot: number | null;
  problemSinceMs: number | null;
  /** Time of the last check (epoch ms); null before the first one. */
  checkedMs: number | null;
  meters: GridMeterView[];
}

/** The summaries the comparison reads (a part of Storage). */
export interface CompareStore {
  listSignals(): ReadonlyArray<{ key: string; id: number }>;
  readAggregatesFor(
    level: 'quarter',
    signalIds: readonly number[],
    fromS: number,
    toS: number
  ): ReadonlyArray<{ signalId: number; ts: number; mean: number | null }>;
}

const round = (x: number, d: number): number => {
  const f = 10 ** d;
  return Math.round(x * f) / f;
};

/** Mean |b − a| per quarter where both have a mean, last 24 h. */
export function meanAbsDiff(
  store: CompareStore | null,
  a: string,
  b: string,
  nowMs: number
): { w: number | null; n: number } {
  if (store === null) return { w: null, n: 0 };
  let read: {
    ia: number;
    ib: number;
    rows: ReturnType<CompareStore['readAggregatesFor']>;
  } | null;
  try {
    const ids = new Map(store.listSignals().map(s => [s.key, s.id]));
    const ia = ids.get(a);
    const ib = ids.get(b);
    const nowS = Math.floor(nowMs / 1000);
    read =
      ia === undefined || ib === undefined
        ? null
        : {
            ia,
            ib,
            rows: store.readAggregatesFor(
              'quarter',
              [ia, ib],
              nowS - 86400,
              nowS
            ),
          };
  } catch {
    // The page shows no number rather than no tab.
    read = null;
  }
  if (read === null) return { w: null, n: 0 };
  const { rows } = read;
  const of = (id: number): Map<number, number> =>
    new Map(
      rows
        .filter(r => r.signalId === id && numOrNull(r.mean) !== null)
        .map(r => [r.ts, r.mean!])
    );
  const ma = of(read.ia);
  const mb = of(read.ib);
  let sum = 0;
  let n = 0;
  for (const [ts, va] of ma) {
    const vb = mb.get(ts);
    if (vb === undefined) continue;
    sum += Math.abs(vb - va);
    n++;
  }
  return { w: n === 0 ? null : Math.round(sum / n), n };
}

/**
 * The failover of the grid meter, one instance per app: a check per plan
 * run (`step`), the view for tab Bronnen (`view`).
 */
export class GridFailover {
  private state: FailoverState = { ...NO_FAILOVER };
  private loaded = false;
  private written: string | null = null;
  private readonly tracks = new Map<string, Track>();
  /**
   * 0.7.2: the number of a meter at the last look (`atMs`), also at a minute
   * check, since when, and the steps it counts in.
   */
  private readonly seen = new Map<
    string,
    { w: number | null; ms: number; stepW: number; atMs: number }
  >();
  /** The first check after the start of the app (START_GRACE_MS). */
  private startMs: number | null = null;
  private last: {
    atMs: number;
    keys: string[];
    samples: MeterSample[];
    health: MeterHealth[];
    /** The names of the meters (`names`), for the page. */
    names: (string | null)[];
  } | null = null;

  private load(store: MetaStore | null): void {
    if (this.loaded || store === null) return;
    const raw = store.getMeta(GRID_FAILOVER_META);
    this.loaded = true;
    this.written = raw;
    // A switch made before the database was there wins.
    if (this.state.active === null) this.state = readFailover(raw);
  }

  private save(store: MetaStore | null): void {
    if (store === null) return;
    const json = this.state.active === null ? '' : JSON.stringify(this.state);
    if (json === (this.written ?? '')) return;
    store.setMeta(GRID_FAILOVER_META, json);
    this.written = json;
  }

  /**
   * 0.6.4: a meter was replaced (`device-replace.ts`): the meter in use, and
   * the one it left, go on under their new key ("<device>/<capability>"). What
   * was seen of the old one says nothing about the new: it is watched afresh.
   */
  rename(before: string, after: string): void {
    const to = (key: string | null): string | null =>
      key === before ? after : key;
    this.state = {
      ...this.state,
      active: to(this.state.active),
      from: to(this.state.from),
    };
    this.tracks.delete(before);
    this.seen.delete(before);
    // The kept state changed outside this class: write it at the next check.
    this.written = null;
    if (this.last !== null) {
      this.last = { ...this.last, keys: this.last.keys.map(k => to(k)!) };
    }
  }

  private choiceOf(
    roles: Roles | null,
    signals: ReadonlyArray<{ key: string; firstSeen: number }>,
    nowMs: number
  ): GridChoice {
    const refs = roles?.current.grid ?? [];
    const keys = refs.map(gridKey);
    const at = this.state.active === null ? 0 : keys.indexOf(this.state.active);
    const slot = at < 0 ? 0 : at;
    return {
      slot,
      live: refs[slot] ?? null,
      history: historyRef(refs, slot, signals, nowMs),
    };
  }

  /**
   * 0.7.2: the meter in use as of the last check, or as it was kept over a
   * restart; the first one when there was no check yet.
   */
  inUse(roles: Roles | null, store: MetaStore | null): RoleRef | null {
    this.load(store);
    return this.choiceOf(roles, [], 0).live;
  }

  /** 0.7.2: by the last check nothing usable came from this meter. */
  gaveNothing(key: string, nowMs: number): boolean {
    const l = this.last;
    if (l === null || Math.abs(nowMs - l.atMs) > 2 * STALE_MS) return false;
    return l.health[l.keys.indexOf(key)]?.failed === true;
  }

  /** One check: health of each meter, maybe a switch. Never throws. */
  step(input: {
    roles: Roles | null;
    devices: readonly DeviceSnapshot[];
    nowMs: number;
    store: MetaStore | null;
    /** The recorded signals with their first moment (epoch s). */
    signals?: ReadonlyArray<{ key: string; firstSeen: number }>;
    /** For the time in the messages (Homey's time zone). */
    timeZone?: string;
    /** 0.5.8: the language of the messages; Dutch when left out. */
    lang?: TextLang;
  }): StepResult {
    const { roles, devices, nowMs, store } = input;
    const refs = roles?.current.grid ?? [];
    try {
      this.load(store);
      const keys = refs.map(gridKey);
      const samples = refs.map(r => sampleOf(r, devices));
      refs.forEach((r, i) => this.saw(r, samples[i]!, nowMs));
      const health = assess(keys, samples, this.tracks, nowMs);
      for (const k of [...this.tracks.keys()]) {
        if (!keys.includes(k)) this.tracks.delete(k);
      }
      for (const k of [...this.seen.keys()]) {
        if (!keys.includes(k)) this.seen.delete(k);
      }
      this.last = { atMs: nowMs, keys, samples, health, names: [] };
      // Review: the clock set back counts as a new start.
      if (this.startMs === null || nowMs < this.startMs) this.startMs = nowMs;
      const next = decide(
        this.state,
        keys,
        health,
        samples,
        nowMs,
        nowMs - this.startMs >= START_GRACE_MS
      );
      this.state = next.state;
      const events = next.event === null ? [] : [next.event];
      const out: StepResult = {
        choice: this.choiceOf(roles, input.signals ?? [], nowMs),
        events,
        texts: [],
      };
      // The switch stands when its keeping or its message fails.
      try {
        this.save(store);
      } catch (error) {
        out.error = errorText(error);
      }
      try {
        const names = GridFailover.names(roles, devices);
        this.last.names = names;
        const zone = input.timeZone ?? 'UTC';
        out.texts = events.map(e =>
          gridEventText(e, names, zone, nowMs, input.lang ?? 'nl')
        );
      } catch (error) {
        out.error = errorText(error);
      }
      return out;
    } catch (error) {
      const first = refs[0] ?? null;
      return {
        choice: { slot: 0, live: first, history: first },
        events: [],
        texts: [],
        error: errorText(error),
      };
    }
  }

  private slotInUse(): number {
    const { active } = this.state;
    const at = active === null ? 0 : (this.last?.keys.indexOf(active) ?? 0);
    return Math.max(0, at);
  }

  /** 0.7.2: something is wrong with the meter in use, at the last check. */
  deaf(): boolean {
    return (this.last?.health[this.slotInUse()]?.problem ?? null) !== null;
  }

  /** 0.7.2: … or the number it gave then was not one of that moment. */
  aged(): boolean {
    const at = this.last?.samples[this.slotInUse()]?.updatedMs ?? null;
    return this.deaf() || (at !== null && this.last!.atMs - at > NOW_MS);
  }

  /**
   * 0.7.2: what a meter shows, also at a minute check. Only for `now`: whether
   * its number moves between two plan runs, and in which steps. The choice of
   * the meter does not look at it.
   */
  saw(
    ref: RoleRef,
    { value: w, updatedMs }: Pick<MeterSample, 'value' | 'updatedMs'>,
    nowMs: number
  ): void {
    const key = gridKey(ref);
    const was = this.seen.get(key);
    // Not looked for a while (Off, or Homey did not answer): it may have moved.
    const gap = Math.abs(nowMs - (was?.atMs ?? nowMs)) > LOOK_GAP_MS;
    if (was?.w === w && was.ms <= nowMs && !gap) {
      was.atMs = nowMs;
      return;
    }
    const step = [100, 50, 10].find(x => (w ?? 0) % x === 0) ?? 1;
    const stepW = Math.min(was?.stepW ?? 100, step);
    // Homey had this number before the app looked: since its own time.
    const ms = Math.min(nowMs, updatedMs ?? nowMs);
    this.seen.set(key, { w, ms, stepW, atMs: nowMs });
  }

  /** 0.7.2: the meters as the last check found them, in their order. */
  now(): MeterNow[] {
    const last = this.last;
    return (last?.keys ?? []).map((key, i) => {
      const { value, updatedMs } = last!.samples[i]!;
      const { problem, sinceMs, failed } = last!.health[i]!;
      const at = key.lastIndexOf('/');
      const seen = this.seen.get(key);
      return {
        id: key.slice(0, at),
        battery: key.slice(at + 1) === 'measure_power.grid',
        name: last!.names[i] ?? null,
        problem,
        sinceMs,
        failed,
        w: value,
        updatedMs,
        stillMs: seen?.ms ?? null,
        stepW: seen?.stepW ?? 100,
      };
    });
  }

  /**
   * The names of the meters for a message, from the devices. Review
   * (devices): never the Homey name of this app's own devices other than
   * its P1 meter: a battery paired before 0.5.0 still has its old default
   * name, which holds its serial. A battery's own grid
   * reading gets a fixed label; another own device no name ("meter 2").
   */
  static names(
    roles: Roles | null,
    devices: readonly DeviceSnapshot[]
  ): (string | null)[] {
    return (roles?.current.grid ?? []).map(r => {
      const d = devices.find(x => x.id === r.deviceId);
      if (d === undefined) return null;
      if (r.capability === 'measure_power.grid') return BATTERY_GRID_LABEL;
      const driver = d.driverId ?? '';
      if (driver.startsWith(OWN_APP) && driver !== `${OWN_APP}${P1METER}`) {
        return null;
      }
      return d.name ?? null;
    });
  }

  /** Tab Bronnen: which meter is in use, since when, and the comparison. */
  view(
    roles: Roles | null,
    store: (MetaStore & Partial<CompareStore>) | null,
    nowMs: number
  ): GridView {
    try {
      this.load(store);
    } catch {
      // Shown as the first meter.
    }
    const refs = roles?.current.grid ?? [];
    const keys = refs.map(gridKey);
    const choice = this.choiceOf(roles, [], nowMs);
    const last = this.last;
    const at = (k: string): number => (last ? last.keys.indexOf(k) : -1);
    const compare =
      store !== null &&
      typeof store.listSignals === 'function' &&
      typeof store.readAggregatesFor === 'function'
        ? (store as CompareStore)
        : null;
    const s0 = keys[0] === undefined ? -1 : at(keys[0]);
    const first = s0 < 0 ? null : last!.samples[s0]!;
    const diff = (
      a: number | null | undefined,
      b: number | null | undefined
    ) => (typeof a === 'number' && typeof b === 'number' ? a - b : null);
    const meters = refs.map((r, slot): GridMeterView => {
      const i = at(keys[slot]!);
      const s = i < 0 ? null : last!.samples[i]!;
      const h = i < 0 ? null : last!.health[i]!;
      const avg =
        slot === 0
          ? { w: null, n: 0 }
          : meanAbsDiff(compare, keys[0]!, keys[slot]!, nowMs);
      const kwh = (x: number | null): number | null =>
        x === null ? null : round(x, 3);
      return {
        slot,
        deviceId: r.deviceId,
        capability: r.capability,
        name: i < 0 ? null : (last!.names[i] ?? null),
        batteryGrid: r.capability === 'measure_power.grid',
        w: s?.value ?? null,
        problem: h?.problem ?? null,
        problemSinceMs: h?.sinceMs ?? null,
        diffW: slot === 0 ? null : diff(s?.value, first?.value),
        avgDiffW: avg.w,
        avgQuarters: avg.n,
        importDiffKwh:
          slot === 0 ? null : kwh(diff(s?.consumed, first?.consumed)),
        exportDiffKwh:
          slot === 0 ? null : kwh(diff(s?.returned, first?.returned)),
      };
    });
    const fromSlot =
      this.state.from === null ? -1 : keys.indexOf(this.state.from);
    // Review: a switch back stays on the page for a day.
    const switched =
      this.state.active !== null ||
      (this.state.reason === 'back' &&
        this.state.sinceMs !== null &&
        nowMs - this.state.sinceMs < BACK_SHOWN_MS);
    return {
      active: choice.slot,
      sinceMs: switched ? this.state.sinceMs : null,
      reason: switched ? this.state.reason : null,
      fromSlot: switched && fromSlot >= 0 ? fromSlot : null,
      problemSinceMs: switched ? this.state.problemSinceMs : null,
      checkedMs: last?.atMs ?? null,
      meters,
    };
  }
}
