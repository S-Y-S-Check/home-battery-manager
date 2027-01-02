/**
 * 0.4.17: the group of the battery in the fuse box.
 *
 * In the night of 13-12 the battery charged 2 400 W while the washing
 * machine and the dishwasher heated on the same 16 A group (with the
 * kitchen corner, the shed and a living-room socket): 31 minutes at 1,29 ×
 * and 9 minutes at 1,38 × the breaker's current, and the group went out
 * (04:24, unnoticed for 3,5 hours). A breaker trips on heat (IEC 60898-1:
 * not within an hour at 1,13 ×, within an hour at 1,45 ×), so tens of
 * minutes of overload, not a short peak: a check every minute is in time.
 *
 * What this does, once a minute (pure; the service reads and writes):
 *  - the power of the group = the plugs the user put on it + the battery's
 *    own socket (+ = charging);
 *  - the battery's charging must never push the group over its breaker:
 *    while it charges and the group is over the limit, a ceiling for the
 *    charge power = limit − the other plugs − a margin (below 300 W: hold).
 *    The devices go on as they are. Lowered at once, raised at most every
 *    10 minutes, lifted once the others leave room for full charging for
 *    5 minutes (and the ceiling is 10 minutes old);
 *  - the ceiling is acted on while the app steers (Live), and also in
 *    Shadow / under Sunpura AI when the user chose so (option; off by
 *    default); otherwise a message (and the flow card) after 2 minutes;
 *  - 0.4.27, in Shadow: there the ceiling is written as a charge power, which
 *    also makes a battery charge that would not. So never more than it drew
 *    before, and lifted sooner: when it does not charge (any more), and
 *    after an hour as soon as it fits without the margin;
 *  - the group out: most of its plugs stop reporting within a few minutes
 *    while the other plugs still do → "the group seems out since …",
 *    and again when it is back.
 *
 * 0.4.28: a plug behind another plug of the group is in that one's
 * reading already and no longer counts twice (`group-tree.ts`).
 *
 * The devices alone over 16 A (washing machine and dishwasher together) are
 * not the battery's doing and were fine for years at the owner (13-12): no
 * message for that.
 */

import type { TextLang } from './text-lang';
import type { Tell } from './wording';
import {
  capRefusedText,
  capText,
  groupOnText,
  groupOutText,
  notFollowingText,
  overText,
  wText,
  type NamedW,
  type OverFacts,
} from './group-text';
import { allBehind, branch, groupTree, type PlugParents } from './group-tree';

export { wText };

export const GROUP_KEY = 'emsGroup';

/** Breakers offered on the page (A). */
export const GROUP_AMPS: readonly number[] = [10, 13, 16, 20, 25];

export interface GroupSettings {
  /** The battery shares its group with other devices. */
  shared: boolean;
  /** The group's breaker (A). */
  amps: number;
  /** The plugs on that group (device ids), the battery's socket apart. */
  plugs: string[];
  /** Also act while the app does not steer (Off, Shadow, Sunpura AI). */
  intervene: boolean;
}

export const DEFAULT_GROUP: GroupSettings = {
  shared: false,
  amps: 16,
  plugs: [],
  intervene: false,
};

/** Only well-formed settings; anything else is the default. */
export function readGroupSettings(raw: unknown): GroupSettings {
  const out: GroupSettings = { ...DEFAULT_GROUP, plugs: [] };
  if (typeof raw !== 'object' || raw === null) return out;
  const r = raw as Record<string, unknown>;
  if (typeof r.shared === 'boolean') out.shared = r.shared;
  if (typeof r.amps === 'number' && GROUP_AMPS.includes(r.amps)) {
    out.amps = r.amps;
  }
  if (Array.isArray(r.plugs)) {
    out.plugs = [
      ...new Set(
        r.plugs.filter(
          (x): x is string => typeof x === 'string' && x.length > 0
        )
      ),
    ];
  }
  if (typeof r.intervene === 'boolean') out.intervene = r.intervene;
  return out;
}

/** The nominal voltage the limit is computed with. */
export const GROUP_V = 230;
/** Kept free under the limit (W). */
export const MARGIN_W = 200;
/** The socket above this = the battery charges from the AC side (W). */
export const CHARGING_W = 150;
/** A ceiling below this = hold (W). */
export const MIN_CAP_W = 300;
/** A ceiling is raised at most this often, and kept at least this long. */
export const CAP_HOLD_MS = 10 * 60_000;
/** Room for full charging this long → the ceiling is lifted. */
export const ROOM_MS = 5 * 60_000;
/** Without acting: a message after this long over the limit … */
export const WARN_AFTER_MS = 2 * 60_000;
/** … and again at most this often while it lasts. */
export const WARN_REPEAT_MS = 30 * 60_000;
/** A plug that reported within this long and now not: "lost". */
const LOST_WINDOW_MS = 20 * 60_000;
/** 0.4.27: a silent plug counts with its last power at most this long. */
const SILENT_MAX_MS = 2 * 60 * 60_000;
/** … and only when that was at least this (W). */
const SILENT_MIN_W = 50;
/** 0.4.28: a plug in front shows this much less than what is behind it … */
const DOUBT_MIN_W = 50;
const DOUBT_SHARE = 0.05;
/** … for more minutes than plugs lag behind: it cannot hold that. */
const DOUBT_AFTER_MIN = 5;
/** And then it is not believed for a day after the last time. */
const DOUBT_KEEP_MS = 24 * 60 * 60_000;
/** 0.4.27, shadow: a ceiling this old is lifted without the margin free. */
const CAP_LONG_MS = 60 * 60_000;

export const groupLimitW = (s: Pick<GroupSettings, 'amps'>): number =>
  s.amps * GROUP_V;

export interface GroupPlugReading {
  id: string;
  name: string;
  /** W now; null = no fresh reading (unavailable, or none for 5 min). */
  w: number | null;
  /**
   * 0.7.1: Homey has no such plug for the app any more (removed, or the user
   * does not let the app see it). It counts as a silent one, but is no sign
   * that the group went out.
   */
  gone?: true;
}

export interface GroupInput {
  nowMs: number;
  /** Local "hh:mm" of a moment (the service knows the time zone). */
  hmOf: (ms: number) => string;
  settings: GroupSettings;
  /** The battery's socket (W, + = charging); null = no reading. */
  batteryW: number | null;
  /**
   * 0.7.8: Homey cannot reach that socket, and `batteryW` is what the battery
   * itself says. It answers on its own cells as well, so for an outage the
   * socket is silent; only while it charges there is power on the group.
   */
  plugAway?: boolean;
  /** The battery's socket by name (for the outage message). */
  batteryName: string;
  plugs: readonly GroupPlugReading[];
  /**
   * 0.4.28: per plug the one it sits behind, also plugs that are not
   * on the group. Absent = not known: every plug counts on its own.
   */
  parents?: PlugParents;
  /** The grid meter (W), for the moment of an outage. */
  p1W: number | null;
  /** Plugs not on the group: with a reading / in total (a radio glitch). */
  others: { withValue: number; total: number };
  /** The app may write: Live, or the option while nobody else steers. */
  mayAct: boolean;
  /** Why it may not, in words, when the option is on (for the message). */
  whyNot?: string | null;
  /**
   * 0.6.10: it may not because the battery runs itself (Live on
   * self-consumption): the message says that in its own words.
   */
  selfNow?: boolean;
  /** 0.6.0: the language of the messages; Dutch when left out. */
  lang?: TextLang;
  /** 0.6.11: other words for a message that comes again (`wording.ts`). */
  tell?: Tell;
  /** The highest charge setpoint (W). */
  fullW: number;
  /**
   * 0.4.27, a ceiling in shadow: what the battery drew by itself when it was
   * set (W). Null/absent without a ceiling, and in Live.
   */
  wasW?: number | null;
}

export interface GroupReading {
  at: number;
  limitW: number;
  batteryW: number | null;
  /** The other plugs on the group, those with a reading (W). */
  othersW: number;
  /** Plugs on the group without a reading now. */
  missing: string[];
  /** Others + the battery's socket (W); null without the socket. */
  groupW: number | null;
  amps: number | null;
  pct: number | null;
  /** 0.4.27: the battery charges and the group is over its limit. */
  over: boolean;
}

export interface GroupCap {
  w: number;
  sinceMs: number;
  /** Last time the ceiling changed. */
  changedMs: number;
}

export interface GroupOutage {
  /** Best guess of when it went out (ms). */
  atMs: number;
  names: string[];
  /** The fall of the grid meter at that moment (W), if seen. */
  dropW: number | null;
}

export interface GroupState {
  cap: GroupCap | null;
  roomSince: number | null;
  overSince: number | null;
  lastWarnMs: number | null;
  /** Last time each plug of the group (and the socket) had a reading. */
  seen: Record<string, number>;
  /** 0.4.27: the last reading of each plug: [ms, W]. */
  lastW?: Record<string, [number, number]>;
  /** 0.4.28: plugs in front that show less than what is behind them. */
  doubt?: GroupDoubt;
  /** The grid meter per minute, the last 20 minutes: [ms, W]. */
  p1: Array<[number, number]>;
  out: GroupOutage | null;
  /** The last overload, for the page. */
  lastOver: { atMs: number; amps: number; capW: number | null } | null;
}

export const GROUP_IDLE: GroupState = {
  cap: null,
  roomSince: null,
  overSince: null,
  lastWarnMs: null,
  seen: {},
  p1: [],
  out: null,
  lastOver: null,
};

/**
 * `again` (0.4.27): the battery charges above the ceiling it was given:
 * write it once more. `idle`: lifted because it does not charge any more.
 */
export type GroupAction =
  { kind: 'cap'; w: number; again?: true } | { kind: 'release'; why?: 'idle' };

export interface GroupOverload {
  amps: number;
  watts: number;
  batteryW: number;
  devices: string;
  text: string;
}

export interface GroupResult {
  state: GroupState;
  reading: GroupReading;
  action: GroupAction | null;
  /** For the timeline (kind 'group'). */
  message: string | null;
  /**
   * 0.6.10: instead of `message` when the ceiling of this minute does not
   * get through: that message would say that the battery obeys.
   */
  refused?: string;
  /** For the flow card "the group of the battery is overloaded". */
  overload: GroupOverload | null;
}

const floor50 = (w: number): number => Math.floor(w / 50) * 50;

const hasReading = (p: GroupPlugReading): boolean =>
  p.w !== null && Number.isFinite(p.w);

const readings = (plugs: readonly GroupPlugReading[]): Map<string, number> =>
  new Map(
    plugs.filter(hasReading).map(p => [p.id, Math.max(0, p.w!)] as const)
  );

/**
 * 0.4.28: plugs in front that cannot hold what is behind them: they
 * show clearly less than those together, for minutes. Then "Zit achter" is
 * set wrongly, the plug measures only a part, or its value is frozen.
 */
export type GroupDoubt = Record<
  string,
  {
    /**
     * Minutes that contradict it. Counted, not timed: an oven that switches
     * on and off never contradicts it for long. Back to 0 only when the plug
     * in front shows as much as `low`: then it can hold it.
     */
    n: number;
    /** The least that was behind it in those minutes (W). */
    low: number | null;
    /** Not believed up to here. */
    until: number | null;
    /** All that is behind it: after a change of the setting it starts afresh. */
    kids: string;
  }
>;

const doubtMargin = (w: number): number =>
  Math.max(DOUBT_MIN_W, w * DOUBT_SHARE);

/** One minute further: who cannot hold what is behind it. */
export function doubtStep(
  plugs: readonly GroupPlugReading[],
  parents: PlugParents | undefined,
  prev: GroupDoubt | undefined,
  nowMs: number
): GroupDoubt {
  const read = readings(plugs);
  const tree = groupTree(
    plugs.map(p => p.id),
    parents
  );
  const out: GroupDoubt = {};
  for (const [id, kids] of tree.kids) {
    const key = allBehind(tree, id).join();
    const was = prev?.[id]?.kids === key ? prev[id] : undefined;
    let n = was?.n ?? 0;
    let low = was?.low ?? null;
    let until = was?.until != null && was.until > nowMs ? was.until : null;
    const own = read.get(id);
    const behind = kids.reduce(
      (s, kid) => s + branch(tree, kid, k => read.get(k) ?? 0).w,
      0
    );
    if (own !== undefined && behind > own + doubtMargin(behind)) {
      n++;
      low = Math.min(low ?? behind, behind);
      if (n > DOUBT_AFTER_MIN) until = nowMs + DOUBT_KEEP_MS;
    } else if (
      own !== undefined &&
      low !== null &&
      own + doubtMargin(low) >= low
    ) {
      n = 0;
      low = null;
    }
    if (n > 0 || until !== null) out[id] = { n, low, until, kids: key };
  }
  return out;
}

/** The plugs in front that are not believed now. */
export const doubted = (
  doubt: GroupDoubt | undefined,
  nowMs: number
): Set<string> =>
  new Set(
    Object.entries(doubt ?? {})
      .filter(([, d]) => d.until !== null && d.until > nowMs)
      .map(([id]) => id)
  );

/**
 * The setting without the plugs in doubt: what is behind those hangs on
 * nothing, also not on a plug further up the line.
 */
const believed = (
  parents: PlugParents | undefined,
  doubt: ReadonlySet<string>
): PlugParents =>
  new Map([...(parents ?? [])].filter(([, front]) => !doubt.has(front)));

/**
 * 0.4.29: the same for what looks ahead (`run-load.ts`,
 * `group-plan.ts`, `group-start.ts`): a run behind a plug in doubt counts
 * beside it there too. Without doubt: the setting itself.
 */
export const believedParents = (
  parents: PlugParents | undefined,
  doubt: GroupDoubt | undefined,
  nowMs: number
): PlugParents => believed(parents, doubted(doubt, nowMs));

export interface GroupLoad {
  /** What the plugs draw by their readings (W). */
  othersW: number;
  /** What the silent plugs may draw on top of that (W). */
  silentW: number;
  /** The plugs that make up `othersW`, none behind another. */
  by: Set<string>;
  /** The silent plugs that make up `silentW`. */
  silent: Set<string>;
}

/**
 * 0.4.28: the plugs of the group together, what is behind another
 * plug counted once. Without parents the plain sum, as before. A plug in
 * front without a reading, or one in `doubt`, holds nothing: what is behind
 * it counts beside it, as before, because what is plugged into it directly
 * may go on unseen. `lastOf` is the last power of a plug without a reading
 * (W, 0 = does not count).
 */
export function groupLoad(
  plugs: readonly GroupPlugReading[],
  parents?: PlugParents,
  lastOf: (id: string) => number = () => 0,
  doubt: ReadonlySet<string> = new Set()
): GroupLoad {
  const read = readings(plugs);
  const tree = groupTree(
    plugs.map(p => p.id),
    believed(parents, doubt),
    id => read.has(id)
  );
  const out: GroupLoad = {
    othersW: 0,
    silentW: 0,
    by: new Set(),
    silent: new Set(),
  };
  for (const root of tree.roots) {
    const now = branch(tree, root, id => read.get(id) ?? 0);
    const all = branch(tree, root, id => read.get(id) ?? lastOf(id));
    const extra = Math.max(0, all.w - now.w);
    out.othersW += now.w;
    out.silentW += extra;
    for (const id of now.by) if (read.has(id)) out.by.add(id);
    // A silent plug behind one that shows its load adds (almost) nothing.
    if (extra >= SILENT_MIN_W) {
      for (const id of all.by) if (!read.has(id)) out.silent.add(id);
    }
  }
  return out;
}

/** 0.4.28: a plug of the group for the page. */
export interface GroupPlugView extends GroupPlugReading {
  /** It sits behind this plug of the group and is in its reading. */
  behind: { id: string; name: string } | null;
  /** Its own reading is part of the sum of the group. */
  counts: boolean;
  /** Set behind this plug, but that one shows less: both count. */
  odd: { id: string; name: string } | null;
}

export function groupPlugViews(
  plugs: readonly GroupPlugReading[],
  parents?: PlugParents,
  doubt: ReadonlySet<string> = new Set()
): GroupPlugView[] {
  const { by } = groupLoad(plugs, parents, undefined, doubt);
  const byId = new Map(plugs.map(p => [p.id, p] as const));
  const ids = [...byId.keys()];
  const set = groupTree(ids, parents);
  const held = groupTree(ids, believed(parents, doubt), id =>
    hasReading(byId.get(id)!)
  );
  const named = (
    id: string | undefined
  ): { id: string; name: string } | null =>
    id === undefined ? null : { id, name: byId.get(id)!.name };
  return plugs.map(p => {
    const front = set.up.get(p.id);
    return {
      ...p,
      behind: named(held.up.get(p.id)),
      counts: by.has(p.id),
      odd: named(front !== undefined && doubt.has(front) ? front : undefined),
    };
  });
}

/** The reading of the group now. */
export function groupReading(
  input: GroupInput,
  doubt?: ReadonlySet<string>
): GroupReading {
  const limitW = groupLimitW(input.settings);
  const { othersW } = groupLoad(input.plugs, input.parents, undefined, doubt);
  const missing = input.plugs.filter(p => !hasReading(p)).map(p => p.name);
  const b = input.batteryW;
  const groupW =
    b === null || !Number.isFinite(b) ? null : Math.round(othersW + b);
  return {
    at: input.nowMs,
    limitW,
    batteryW: b === null || !Number.isFinite(b) ? null : Math.round(b),
    othersW: Math.round(othersW),
    missing,
    groupW,
    amps: groupW === null ? null : Math.round((groupW / GROUP_V) * 10) / 10,
    pct: groupW === null ? null : Math.round((groupW / limitW) * 100),
    over: groupW !== null && b! > CHARGING_W && groupW > limitW,
  };
}

/** The biggest plugs on the group now, at most three. */
function bigOnes(plugs: readonly GroupPlugReading[]): NamedW[] {
  return plugs
    .filter(p => p.w !== null && p.w >= 50)
    .sort((a, b) => b.w! - a.w!)
    .slice(0, 3)
    .map(p => ({ name: p.name, w: p.w! }));
}

/** One minute of the group guard. */
export function groupStep(
  input: GroupInput,
  prev: GroupState | null
): GroupResult {
  const now = input.nowMs;
  // 0.6.0: only chooses the words of the messages below.
  const lang: TextLang = input.lang ?? 'nl';
  const s: GroupState = {
    ...(prev ?? GROUP_IDLE),
    seen: { ...(prev?.seen ?? {}) },
    lastW: { ...(prev?.lastW ?? {}) },
    p1: [...(prev?.p1 ?? [])],
  };
  // 0.4.28: a plug in front that shows less than what is behind it.
  s.doubt = doubtStep(input.plugs, input.parents, prev?.doubt, now);
  const doubt = doubted(s.doubt, now);
  const reading = groupReading(input, doubt);
  // 0.4.27: a machine whose plug falls silent may well go on.
  for (const p of input.plugs) {
    if (hasReading(p)) s.lastW![p.id] = [now, p.w!];
  }
  const lastOf = (id: string): number => {
    const [at, w] = s.lastW![id] ?? [0, 0];
    return now - at <= SILENT_MAX_MS && w >= SILENT_MIN_W ? w : 0;
  };
  const load = groupLoad(input.plugs, input.parents, lastOf, doubt);
  const { silentW } = load;
  // 0.4.28: the message names no power twice: the plug in front, or those
  // behind it while they show more (it lags behind, or holds nothing).
  const named = input.plugs.filter(p => load.by.has(p.id));
  const silent = input.plugs
    .filter(p => load.silent.has(p.id))
    .map(p => ({ name: p.name, w: lastOf(p.id) }));
  reading.over =
    reading.groupW !== null &&
    reading.batteryW! > CHARGING_W &&
    reading.groupW + silentW > reading.limitW;
  const hm = input.hmOf(now);
  const none = (message: string | null = null): GroupResult => ({
    state: s,
    reading,
    action: null,
    message,
    overload: null,
  });
  if (!input.settings.shared) {
    // Not shared (or not set): nothing to guard; a ceiling still on is lifted.
    const had = s.cap !== null;
    const fresh: GroupState = { ...GROUP_IDLE };
    return {
      state: fresh,
      reading,
      action: had ? { kind: 'release' } : null,
      message: null,
      overload: null,
    };
  }

  // --- the group out ------------------------------------------------------
  if (input.p1W !== null && Number.isFinite(input.p1W)) {
    s.p1.push([now, input.p1W]);
  }
  s.p1 = s.p1.filter(([t]) => now - t <= LOST_WINDOW_MS);
  const away = input.plugAway === true;
  const charges = away && (input.batteryW ?? 0) > CHARGING_W;
  const members = [
    {
      id: '__socket',
      name: input.batteryName,
      w: away ? null : input.batteryW,
    },
    ...input.plugs.filter(p => p.gone !== true),
  ];
  for (const m of members) {
    if (m.w !== null && Number.isFinite(m.w)) s.seen[m.id] = now;
  }
  const known = members.filter(
    m => s.seen[m.id] !== undefined && now - s.seen[m.id]! <= LOST_WINDOW_MS
  );
  const lost = known.filter(m => s.seen[m.id]! < now);
  const othersUp =
    input.others.total === 0 ||
    input.others.withValue >= input.others.total / 2;
  let outMessage: string | null = null;
  if (s.out === null) {
    if (
      !charges &&
      members.length >= 2 &&
      known.length >= 2 &&
      lost.length >= Math.max(2, Math.ceil(known.length * 0.75)) &&
      othersUp
    ) {
      // When: the biggest fall of the grid meter within the window, else
      // the minute after the first plug fell silent.
      let drop: { at: number; w: number } | null = null;
      for (let k = 1; k < s.p1.length; k++) {
        const d = s.p1[k - 1]![1] - s.p1[k]![1];
        if (d >= 300 && (drop === null || d > drop.w)) {
          drop = { at: s.p1[k]![0], w: d };
        }
      }
      const firstLost = Math.min(...lost.map(m => s.seen[m.id]!)) + 60_000;
      s.out = {
        atMs: drop?.at ?? firstLost,
        names: lost.map(m => m.name),
        dropW: drop?.w ?? null,
      };
      outMessage = outageText(hm, s.out, input.hmOf(s.out.atMs), lang);
    }
  } else {
    const back = members.filter(
      m => m.w !== null && Number.isFinite(m.w)
    ).length;
    if (charges || back >= Math.ceil(members.length / 2)) {
      outMessage = groupOnText(hm, now - s.out.atMs, lang);
      s.out = null;
      // 0.7.8: the plugs are still silent: no new outage when the charge ends.
      if (charges) s.seen = {};
    }
  }
  if (s.out !== null) {
    // No group, no battery on it: nothing more to guard now.
    return none(outMessage);
  }

  // --- the battery's charging against the limit ---------------------------
  const limitW = reading.limitW;
  const b = reading.batteryW;
  const freeW = limitW - reading.othersW - silentW;
  const room = floor50(freeW - MARGIN_W);
  const wasW = input.wasW ?? null;
  const fullW =
    wasW === null
      ? input.fullW
      : Math.min(input.fullW, Math.max(MIN_CAP_W, wasW));
  const capWant = room < MIN_CAP_W ? 0 : Math.min(room, fullW);
  let action: GroupAction | null = null;
  let message: string | null = outMessage;
  let overload: GroupOverload | null = null;
  const big = bigOnes(named);
  // For the flow card: "Vaatwasser 2 490 W, Wasmachine 133 W".
  const devices = big.map(d => `${d.name} ${wText(d.w, lang)}`).join(', ');
  const ampsNow = reading.amps ?? 0;
  const facts: OverFacts = {
    hm,
    amps: ampsNow,
    withSilentA:
      Math.round((((reading.groupW ?? 0) + silentW) / GROUP_V) * 10) / 10,
    limitA: input.settings.amps,
    batteryW: b ?? 0,
    devices: big,
    silent,
  };

  if (s.cap !== null) {
    // Shadow: under a ceiling the battery never gives power, so it was
    // changed in its own app; and when it takes none it is full. Then no new
    // charge power, only back to what it did.
    const gives = wasW !== null && b !== null && b < -CHARGING_W;
    const idle =
      gives ||
      (wasW !== null && s.cap.w >= MIN_CAP_W && b !== null && b < CHARGING_W);
    // A ceiling is on: lower at once, raise now and then, lift when there
    // is room for full charging.
    if (!input.mayAct) {
      s.cap = null;
      s.roomSince = null;
      action = { kind: 'release' };
    } else if (capWant <= s.cap.w - 100 && !gives) {
      s.cap = { ...s.cap, w: capWant, changedMs: now };
      action = { kind: 'cap', w: capWant };
    } else if (reading.over && now - s.cap.changedMs >= WARN_AFTER_MS) {
      // The battery does not follow its ceiling (a lost write, or changed
      // outside Homey): write it again, and say so now and then.
      s.cap = { ...s.cap, changedMs: now };
      s.roomSince = null;
      action = { kind: 'cap', w: s.cap.w, again: true };
      if (s.lastWarnMs === null || now - s.lastWarnMs >= WARN_REPEAT_MS) {
        s.lastWarnMs = now;
        s.lastOver = { atMs: now, amps: ampsNow, capW: s.cap.w };
        const text = notFollowingText(facts, s.cap.w, lang);
        message = message ? `${message}\n${text}` : text;
        overload = {
          amps: ampsNow,
          watts: reading.groupW!,
          batteryW: b!,
          devices,
          text,
        };
      }
    } else {
      const enough =
        idle ||
        room >= floor50(fullW) ||
        (wasW !== null && now - s.cap.sinceMs >= CAP_LONG_MS && freeW >= wasW);
      s.roomSince = enough ? (s.roomSince ?? now) : null;
      if (
        s.roomSince !== null &&
        now - s.roomSince >= ROOM_MS &&
        now - s.cap.sinceMs >= CAP_HOLD_MS
      ) {
        s.cap = null;
        s.roomSince = null;
        action = {
          kind: 'release',
          ...(idle && room < floor50(fullW) ? { why: 'idle' as const } : {}),
        };
      } else if (
        !gives &&
        capWant < fullW &&
        capWant >= s.cap.w + MIN_CAP_W &&
        now - s.cap.changedMs >= CAP_HOLD_MS
      ) {
        s.cap = { ...s.cap, w: capWant, changedMs: now };
        action = { kind: 'cap', w: capWant };
      }
    }
    return { state: s, reading, action, message, overload };
  }

  if (!reading.over) {
    s.overSince = null;
    return { state: s, reading, action: null, message, overload: null };
  }

  s.overSince = s.overSince ?? now;
  if (input.mayAct) {
    s.cap = { w: capWant, sinceMs: now, changedMs: now };
    s.roomSince = null;
    s.overSince = null;
    s.lastWarnMs = now;
    s.lastOver = { atMs: now, amps: ampsNow, capW: capWant };
    action = { kind: 'cap', w: capWant };
    const text = capText(facts, capWant, lang, input.tell);
    const no = capRefusedText(facts, capWant, lang);
    const refused = message ? `${message}\n${no}` : no;
    message = message ? `${message}\n${text}` : text;
    overload = {
      amps: ampsNow,
      watts: reading.groupW!,
      batteryW: b!,
      devices,
      text,
    };
    return { state: s, reading, action, message, refused, overload };
  }
  // Not acting: a message after 2 minutes, then at most every 30 minutes.
  if (
    now - s.overSince >= WARN_AFTER_MS &&
    (s.lastWarnMs === null || now - s.lastWarnMs >= WARN_REPEAT_MS)
  ) {
    s.lastWarnMs = now;
    s.lastOver = { atMs: now, amps: ampsNow, capW: null };
    const why = input.selfNow ? { self: true as const } : input.whyNot;
    const text = overText(facts, why ?? null, lang);
    message = message ? `${message}\n${text}` : text;
    overload = {
      amps: ampsNow,
      watts: reading.groupW!,
      batteryW: b!,
      devices,
      text,
    };
  }
  return { state: s, reading, action: null, message, overload };
}

/** "04:35 – De groep van de accu lijkt om 04:24 uitgevallen: …" */
export const outageText = (
  hm: string,
  out: GroupOutage,
  atHm: string,
  lang: TextLang = 'nl'
): string => groupOutText(hm, out.names, atHm, lang);
