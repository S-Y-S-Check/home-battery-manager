/**
 * Peak shaving (M71): the user sets a limit for what the house takes from
 * the grid, 3 000 W for instance. Off by default.
 *
 * A. For real, in Live: a ceiling for charging from the grid. Charging and
 *    the house together stay under the limit less 200 W, in the way of the
 *    group guard: down at once, up at most every 10 minutes, under 300 W no
 *    charging. The plan reckons with the same ceiling beforehand
 *    (`shaveRoom` in `planner.ts`). A charge power the user fixed himself is
 *    left alone. A ceiling can only lower what the plan asks.
 * B. On paper only in this version, never a command: the battery that waits
 *    would help above the limit, on self-consumption. The rules:
 *     - on when the house is over the limit at 2 looks in a row, in a
 *       quarter the plan holds in by its own choice (`sunQuarters`);
 *     - off when it is 300 W or more under it at 2 looks, and at once near
 *       the reserve, on old readings, another plan or a full group;
 *     - 5 minutes of rest after it, and with `sun-hold.ts` together at most
 *       6 switches an hour.
 *
 * "The house" is the grid meter without what the battery takes or gives. The
 * two readings do not change at the same moment: right after a new charge
 * power the meter may show it and the plug of the battery not yet, which
 * looks like a peak of the house. So for as long as the battery follows a new
 * power the house is known between two bounds: the ceiling goes down by the
 * lowest and up by the highest.
 *
 * It is no protection of a fuse: a look every minute, and a battery that
 * takes a minute or more to follow.
 *
 * Pure: no Homey, no clock, no I/O. `peak-shave-run.ts` keeps the state.
 */

import { CAP_HOLD_MS, MARGIN_W, MIN_CAP_W, ROOM_MS } from './group-guard';

/** Three settings, each saved by itself: an old open page that changes one
 * cannot put the others back. */
export const SHAVE_KEY = 'emsShave';
export const SHAVE_W_KEY = 'emsShaveW';
export const SHAVE_HELP_KEY = 'emsShaveHelp';
export const SHAVE_W = 3000;
export const SHAVE_MIN_W = 1500;
export const SHAVE_MAX_W = 17_000;
export const SHAVE_STEP_W = 100;

export interface ShaveSettings {
  on: boolean;
  limitW: number;
  /** Also help while holding (on paper). */
  help: boolean;
}

/** The limit within its range, in whole steps (down); null: no number. */
export function shaveLimit(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  const w = Math.floor(raw / SHAVE_STEP_W) * SHAVE_STEP_W;
  return Math.min(SHAVE_MAX_W, Math.max(SHAVE_MIN_W, w));
}

export const readShave = (get: (key: string) => unknown): ShaveSettings => ({
  on: get(SHAVE_KEY) === true,
  limitW: shaveLimit(get(SHAVE_W_KEY)) ?? SHAVE_W,
  help: get(SHAVE_HELP_KEY) === true,
});

/** What may be charged with beside a house that takes `houseW` (0 = wait). */
export function shaveRoom(limitW: number, houseW: number): number {
  const room = Math.floor((limitW - MARGIN_W - houseW) / 50) * 50;
  return room < MIN_CAP_W ? 0 : room;
}

/** The middle one: what the house takes on an ordinary moment (W). */
export function middleOf(
  list: ReadonlyArray<number | null | undefined>
): number | null {
  const own = list.filter(num).sort((a, b) => a - b);
  return own.length === 0 ? null : Math.round(own[own.length >> 1]!);
}

/** A smaller change of the charge power than this is not worth a command. */
export const SHAVE_LESS_W = 100;
/** Less than this (W) is no charging (as exec.ts). */
const NO_CHARGE_W = 100;
/** A battery may take 3,5 minutes to follow a new power. */
export const SHAVE_SETTLE_MS = 4 * 60_000;
/** The plug within this of what was asked: the battery followed (W). */
const NEAR_W = 150;
/** Older readings are no readings (as exec.ts). */
const OLD_S = 120;
/** The same reading so long: the meter or the plug hangs. */
const HANG_MS = 5 * 60_000;
/** Near 0 W a reading may stand still. */
const STILL_W = 100;
/** A longer gap between two looks breaks "in a row". */
const GAP_MS = 150_000;
/** The app was away longer than this: what went on is over. */
const AWAY_MS = 15 * 60_000;
export const SHAVE_LOOKS = 2;
/** Under the limit by this (W) before the help stops. */
export const SHAVE_UNDER_W = 300;
export const SHAVE_REST_MS = 5 * 60_000;
export const SHAVE_MAX_SWITCHES = 6;
/** "The house is over the limit" at most this often. */
export const SHAVE_TELL_MS = 10 * 60_000;
const HOUR_MS = 60 * 60_000;
const Q_MS = 15 * 60_000;
/** A quarter counts for the month when this much of it was seen. */
const Q_SEEN_MS = 10 * 60_000;
export const SHAVE_ROWS = 20;
export const SHAVE_DAYS = 14;
export const SHAVE_MONTHS = 13;

/** Why it ended, for the log on tab Systeem. */
export type ShaveEnd =
  | 'room' // the house takes less again
  | 'plan' // the plan does something else
  | 'reserve'
  | 'group'
  | 'data' // a reading is missing, old or stuck
  | 'off'
  | 'live' // the app stopped steering
  | 'restart';

const ENDS: readonly string[] = [
  'room',
  'plan',
  'reserve',
  'group',
  'data',
  'off',
  'live',
  'restart',
];

/** One time: `less` charging (A), or `help` (B, always on paper). In Wh. */
export interface ShaveRow {
  k: 'less' | 'help';
  on: number;
  off: number | null;
  /** The most the house took (W). */
  top: number;
  /** How long until the battery did it (ms); null: not seen. */
  lag: number | null;
  /** Charging put off, or power given. */
  wh: number;
  /** Over the limit: without it, and with it. */
  o0: number;
  o1: number;
  why: ShaveEnd | null;
  /** On paper: nothing was written. */
  p?: 1;
}

/** Per local day; energies in Wh. */
export interface ShaveDay {
  date: string;
  /** How often the house came over the limit. */
  n: number;
  /** Charging put off, and what that took off above the limit. */
  less: number;
  cut: number;
  /** The same of the help, on paper: given, taken off, switches. */
  give: number;
  cutHelp: number;
  sw: number;
}

/** Per month the highest quarter of an hour (W, mean), in Live only. */
export interface ShaveMonth {
  month: string;
  /** On the meter, worked out without the ceiling, and with the help too. */
  w: number;
  w0: number;
  wh: number;
}

export interface ShaveCap {
  w: number;
  sinceMs: number;
  /** Last change, and the last time it was asked once more. */
  changedMs: number;
  askMs: number;
}

export interface ShaveState {
  lastMs: number | null;
  /** The last readings, and since when they are what they are. */
  p1: number | null;
  p1Ms: number | null;
  plug: number | null;
  plugMs: number | null;
  /** The power the app gives the battery, the one before it, since when. */
  sp: number | null;
  spWas: number | null;
  spMs: number | null;
  /** Looks in a row at which the battery did what was asked. */
  near: number;
  /** The last look with readings. */
  readMs: number | null;
  cap: ShaveCap | null;
  roomMs: number | null;
  /** Looks in a row with the house over the limit, and far enough under it. */
  hi: number;
  lo: number;
  over: boolean;
  toldMs: number | null;
  /** B: since when it would help, not again before, its switches. */
  helpMs: number | null;
  freeMs: number | null;
  at: number[];
  /** The battery would still help for a moment after its end. */
  tail: boolean;
  /** What the help took out of the battery on paper (Wh). */
  drain: number;
  q: {
    s: number;
    date: string;
    ms: number;
    w: number;
    w0: number;
    wh: number;
  } | null;
}

export const SHAVE_IDLE: ShaveState = {
  lastMs: null,
  p1: null,
  p1Ms: null,
  plug: null,
  plugMs: null,
  sp: null,
  spWas: null,
  spMs: null,
  near: 0,
  readMs: null,
  cap: null,
  roomMs: null,
  hi: 0,
  lo: 0,
  over: false,
  toldMs: null,
  helpMs: null,
  freeMs: null,
  at: [],
  tail: false,
  drain: 0,
  q: null,
};

export interface ShaveKept {
  st: ShaveState;
  /** The newest first. */
  rows: ShaveRow[];
  days: ShaveDay[];
  months: ShaveMonth[];
}

export const SHAVE_NOTHING: ShaveKept = {
  st: SHAVE_IDLE,
  rows: [],
  days: [],
  months: [],
};

/** What a plan run knows. Powers in W; grid + = taken, plug + = charging. */
export interface ShaveAsk {
  nowMs: number;
  limitW: number;
  p1W: number | null;
  socketW: number | null;
  ownW: number;
  /**
   * What the battery would charge with now but for this ceiling; 0: it does
   * not charge from the grid, or the user fixed the power himself.
   */
  wantW: number;
  /** The power the app gives the battery now; null: the app does not steer. */
  spW: number | null;
  /** On paper (Schaduw). */
  paper: boolean;
}

/** One look, once a minute. */
export interface ShaveLook extends ShaveAsk {
  /** The local date (yyyy-mm-dd). */
  date: string;
  on: boolean;
  /** How old the readings are (s); null when Homey does not say. */
  p1AgeS: number | null;
  socketAgeS: number | null;
  /** What it would charge with if the plan did not know the limit either. */
  freeW: number;
  /** B is switched on and may be used here. */
  help: boolean;
  /** The plan holds by its own choice, and the battery with it. */
  hold: boolean;
  soc: number | null;
  dataAgeS: number | null;
  /** The backup reserve or the lower limit, the higher (%). */
  floorPct: number;
  /** The most the battery gives (W), its size and its loss. */
  giveW: number;
  capKwh: number;
  etaD: number;
  /** The devices on its group leave the battery room to give power. */
  groupOk: boolean;
  /** The switches of `sun-hold.ts` in the last hour. */
  sunSwitches: number;
}

export interface ShaveStep {
  kept: ShaveKept;
  /** The ceiling now (W, 0 = no charging); null: none. */
  capW: number | null;
  /** The battery charges above it: ask once more. */
  again: boolean;
  /** The house came over the limit: its power (W), for the flow card. */
  overW: number | null;
}

const num = (x: number | null | undefined): x is number =>
  typeof x === 'number' && Number.isFinite(x);
const lastHour = (at: readonly number[], now: number): number[] =>
  at.filter(t => t - now <= GAP_MS && now - t < HOUR_MS);

/** The readings of this look, and since when they are the same. */
function follow(
  s: ShaveState,
  l: Pick<ShaveAsk, 'nowMs' | 'p1W' | 'socketW' | 'ownW' | 'spW'>
): ShaveState {
  const gap = s.lastMs === null || l.nowMs - s.lastMs > GAP_MS;
  const since = (
    v: number | null,
    was: number | null,
    ms: number | null
  ): number | null =>
    !num(v) ? null : gap || v !== was || ms === null ? l.nowMs : ms;
  const moved = l.spW !== s.sp;
  const near =
    num(l.spW) &&
    num(l.socketW) &&
    Math.abs(l.socketW - l.spW - l.ownW) <= NEAR_W;
  return {
    ...s,
    p1: num(l.p1W) ? l.p1W : null,
    p1Ms: since(l.p1W, s.p1, s.p1Ms),
    plug: num(l.socketW) ? l.socketW : null,
    plugMs: since(l.socketW, s.plug, s.plugMs),
    sp: l.spW,
    spWas: moved ? s.sp : s.spWas,
    spMs: moved ? l.nowMs : s.spMs,
    near: near ? (moved ? 1 : s.near + 1) : 0,
  };
}

/** The plug has said exactly this for 5 minutes: under a ceiling it hangs. */
export const shavePlugHangs = (
  s: ShaveState,
  socketW: number | null,
  nowMs: number
): boolean =>
  num(socketW) &&
  socketW === s.plug &&
  s.plugMs !== null &&
  nowMs - s.plugMs >= HANG_MS;

interface House {
  /** The least and the most the house may take now (W). */
  lo: number;
  hi: number;
  /** What the battery takes, its own use aside (W). */
  battery: number;
  /** The battery does what was asked, as far as that is known. */
  sure: boolean;
}

/** What the house takes, its battery's own use included; null: not known. */
function houseNow(
  s: ShaveState,
  l: ShaveAsk,
  p1AgeS: number | null,
  socketAgeS: number | null
): House | null {
  const hangs = (w: number, ms: number | null): boolean =>
    Math.abs(w) >= STILL_W && ms !== null && l.nowMs - ms >= HANG_MS;
  if (!num(l.p1W) || (num(p1AgeS) && p1AgeS > OLD_S)) return null;
  if (hangs(l.p1W, s.p1Ms)) return null;
  const asked = num(l.spW) ? l.spW + l.ownW : null;
  let plug =
    num(l.socketW) && !(num(socketAgeS) && socketAgeS > OLD_S)
      ? l.socketW
      : null;
  // A steady charge may read the same for long; another value than asked for
  // so long is one that hangs. Near 0 W too, while the battery must charge.
  if (plug !== null && s.plugMs !== null && l.nowMs - s.plugMs >= HANG_MS) {
    const odd =
      asked === null
        ? Math.abs(plug - l.ownW) >= STILL_W
        : Math.abs(plug - asked) > NEAR_W;
    if (odd) plug = null;
  }
  const b = plug ?? asked;
  if (b === null) return null;
  // A plug that does not move may be one that hangs: not sure yet.
  const moves = plug === null || l.nowMs - (s.plugMs ?? l.nowMs) < GAP_MS;
  const sure =
    asked === null ||
    s.spMs === null ||
    s.near >= 2 ||
    (moves && l.nowMs - s.spMs >= SHAVE_SETTLE_MS);
  const all = [
    b,
    ...(sure ? [] : [asked, ...(num(s.spWas) ? [s.spWas + l.ownW] : [])]),
  ];
  const of = (w: number): number => l.p1W! - w + l.ownW;
  return {
    lo: of(Math.max(...all)),
    hi: of(Math.min(...all)),
    battery: b - l.ownW,
    sure,
  };
}

/** The ceiling, one step; `why` when it ends. */
function capStep(
  s: ShaveState,
  l: ShaveAsk,
  h: House | null
): {
  cap: ShaveCap | null;
  roomMs: number | null;
  again: boolean;
  why: ShaveEnd | null;
} {
  const now = l.nowMs;
  const { cap } = s;
  const end = (why: ShaveEnd | null) => ({
    cap: null,
    roomMs: null,
    again: false,
    why,
  });
  if (l.wantW < NO_CHARGE_W) return end(cap === null ? null : 'plan');
  if (h === null) {
    // No protection: without a reading the plan goes on after a while.
    if (cap !== null && now - (s.readMs ?? 0) >= CAP_HOLD_MS)
      return end('data');
    return { cap, roomMs: null, again: false, why: null };
  }
  const down = shaveRoom(l.limitW, h.lo);
  if (cap === null) {
    if (down > l.wantW - SHAVE_LESS_W) return end(null);
    const next = { w: down, sinceMs: now, changedMs: now, askMs: now };
    return { cap: next, roomMs: null, again: false, why: null };
  }
  if (down <= cap.w - SHAVE_LESS_W) {
    const next = { ...cap, w: down, changedMs: now, askMs: now };
    return { cap: next, roomMs: null, again: false, why: null };
  }
  const up = shaveRoom(l.limitW, h.hi);
  const roomMs = up >= l.wantW ? (s.roomMs ?? now) : null;
  if (
    roomMs !== null &&
    now - roomMs >= ROOM_MS &&
    now - cap.changedMs >= CAP_HOLD_MS
  ) {
    return end('room');
  }
  if (
    roomMs === null &&
    up >= cap.w + MIN_CAP_W &&
    now - cap.changedMs >= CAP_HOLD_MS
  ) {
    const next = { ...cap, w: up, changedMs: now, askMs: now };
    return { cap: next, roomMs, again: false, why: null };
  }
  // It goes on charging with more: asked once more after the slowest answer.
  const again =
    num(l.spW) &&
    h.battery > cap.w + NEAR_W &&
    now - cap.askMs >= SHAVE_SETTLE_MS;
  return {
    cap: again ? { ...cap, askMs: now } : cap,
    roomMs,
    again,
    why: null,
  };
}

const closeRow = (
  rows: readonly ShaveRow[],
  why: ShaveEnd,
  nowMs: number
): ShaveRow[] => {
  const row = rows[0];
  return row === undefined || row.off !== null
    ? [...rows]
    : [{ ...row, off: nowMs, why }, ...rows.slice(1)];
};
const openRow = (
  rows: readonly ShaveRow[],
  row: Pick<ShaveRow, 'k' | 'on' | 'top'> & { p?: 1 }
): ShaveRow[] =>
  [
    { ...row, off: null, lag: null, wh: 0, o0: 0, o1: 0, why: null },
    ...rows,
  ].slice(0, SHAVE_ROWS);

/** The ceiling of this step put into what is kept. */
function withCap(kept: ShaveKept, l: ShaveAsk, h: House | null) {
  const c = capStep(kept.st, l, h);
  const had = kept.st.cap !== null;
  const rows = c.why
    ? closeRow(kept.rows, c.why, l.nowMs)
    : c.cap !== null && !had
      ? // The help on paper that still went on ends with it.
        openRow(closeRow(kept.rows, 'plan', l.nowMs), {
          k: 'less',
          on: l.nowMs,
          top: Math.round(h!.lo),
          ...(l.paper ? { p: 1 as const } : {}),
        })
      : kept.rows;
  return {
    again: c.again,
    kept: { ...kept, rows, st: { ...kept.st, cap: c.cap, roomMs: c.roomMs } },
  };
}

/** The app was away too long, or runs on from another mode: over. */
function afresh(kept: ShaveKept, nowMs: number): ShaveKept {
  const { lastMs } = kept.st;
  if (lastMs === null) return kept;
  const ms = nowMs - lastMs;
  return ms > AWAY_MS || ms < -GAP_MS
    ? shaveOver(kept, 'restart', nowMs)
    : kept;
}

/**
 * A plan run is about to give the battery `wantW`: the ceiling for it, by the
 * readings of the run. So a charge that begins beside a running oven begins
 * low, and not a minute later.
 */
export function shaveRun(
  before: ShaveKept,
  l: ShaveAsk
): { kept: ShaveKept; capW: number | null } {
  const from = afresh(before, l.nowMs);
  const h = houseNow(follow(from.st, l), l, null, null);
  const { kept } = withCap(from, l, h);
  return { kept, capW: kept.st.cap?.w ?? null };
}

const DAY0 = { n: 0, less: 0, cut: 0, give: 0, cutHelp: 0, sw: 0 };
type DayPart = Partial<Omit<ShaveDay, 'date'>>;
function addDay(
  days: readonly ShaveDay[],
  date: string,
  more: DayPart
): ShaveDay[] {
  const day = { ...(days.find(d => d.date === date) ?? { date, ...DAY0 }) };
  for (const k of Object.keys(more) as (keyof DayPart)[]) day[k] += more[k]!;
  return [day, ...days.filter(d => d.date !== date)]
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, SHAVE_DAYS);
}

/** A quarter is over: the highest of its month. */
function addQuarter(
  months: readonly ShaveMonth[],
  q: ShaveState['q']
): ShaveMonth[] {
  if (q === null || q.ms < Q_SEEN_MS) return [...months];
  const month = q.date.slice(0, 7);
  const was = months.find(m => m.month === month);
  const top = (k: 'w' | 'w0' | 'wh'): number =>
    Math.max(was?.[k] ?? 0, Math.round(q[k] / q.ms));
  return [
    { month, w: top('w'), w0: top('w0'), wh: top('wh') },
    ...months.filter(m => m.month !== month),
  ]
    .sort((a, b) => (a.month < b.month ? 1 : -1))
    .slice(0, SHAVE_MONTHS);
}

/** What flowed since the last look, by the powers of this one. */
function count(kept: ShaveKept, l: ShaveLook, h: House | null): ShaveKept {
  const s = kept.st;
  const ms = s.lastMs === null ? 0 : l.nowMs - s.lastMs;
  if (ms <= 0 || ms > GAP_MS || h === null) return { ...kept };
  const wh = (w: number): number => (Math.max(0, w) * ms) / HOUR_MS;
  const over = (w: number): number => wh(w - l.limitW);
  const asked = Math.min(l.wantW, s.cap?.w ?? Infinity);
  const meter = l.paper ? h.lo + asked : l.p1W!;
  // Not while the battery still takes it.
  const drawn = l.paper ? asked : Math.max(asked, h.battery);
  const less = l.wantW >= NO_CHARGE_W ? Math.max(0, l.freeW - drawn) : 0;
  const helping = s.helpMs !== null;
  // Its first minute the battery is still on its way; the last one it goes on.
  const gives = helping ? s.lastMs! > s.helpMs! : s.tail;
  const give = gives ? Math.min(l.giveW, Math.max(0, h.lo)) : 0;
  const mine: Omit<DayPart, 'n' | 'sw'> = {
    less: wh(less),
    cut: over(meter + less) - over(meter),
    give: wh(give),
    cutHelp: over(h.lo) - over(h.lo - give),
  };
  const row = kept.rows[0];
  const open =
    row !== undefined && (row.off === null || (s.tail && row.k === 'help'));
  const rows = !open
    ? kept.rows
    : [
        {
          ...row,
          top: Math.max(row.top, Math.round(h.lo)),
          lag:
            row.lag ??
            (row.k === 'help'
              ? gives
                ? s.lastMs! - row.on
                : null
              : !l.paper && s.cap !== null && h.battery <= s.cap.w + NEAR_W
                ? l.nowMs - row.on
                : null),
          wh: row.wh + (row.k === 'help' ? mine.give! : mine.less!),
          o0: row.o0 + over(row.k === 'help' ? h.lo : meter + less),
          o1: row.o1 + over(row.k === 'help' ? h.lo - give : meter),
        },
        ...kept.rows.slice(1),
      ];
  const any = Object.values(mine).some(x => x > 0);
  let { months } = kept;
  let { q } = s;
  if (!l.paper) {
    const start = Math.floor((l.nowMs - ms / 2) / Q_MS) * Q_MS;
    if (q === null || q.s !== start) {
      months = addQuarter(months, q);
      q = { s: start, date: l.date, ms: 0, w: 0, w0: 0, wh: 0 };
    }
    q = {
      ...q,
      ms: q.ms + ms,
      w: q.w + meter * ms,
      w0: q.w0 + (meter + less) * ms,
      wh: q.wh + (meter - give) * ms,
    };
  }
  return {
    rows,
    months,
    days: any ? addDay(kept.days, l.date, mine) : kept.days,
    st: {
      ...s,
      q,
      drain: l.wantW >= NO_CHARGE_W ? 0 : s.drain + mine.give! / (l.etaD || 1),
    },
  };
}

/** B, on paper: does it go on, and if not, why? */
function helpEnd(s: ShaveState, l: ShaveLook, h: House | null) {
  if (!l.help) return 'off';
  if (!l.hold) return 'plan';
  if (!l.groupOk) return 'group';
  if (h === null || !num(l.soc) || !num(l.dataAgeS) || l.dataAgeS > OLD_S) {
    return 'data';
  }
  // Whole percents: 1 above the reserve, less what it gave on paper.
  if (l.soc - s.drain / (l.capKwh * 10) <= l.floorPct + 1) return 'reserve';
  return s.lo >= SHAVE_LOOKS ? 'room' : null;
}

/** One look, once a minute. The caller gives the ceiling to the battery. */
export function shaveStep(before: ShaveKept, l: ShaveLook): ShaveStep {
  if (!l.on) {
    const kept = shaveOver(before, 'off', l.nowMs);
    return { kept, capW: null, again: false, overW: null };
  }
  let kept = afresh(before, l.nowMs);
  const gap = kept.st.lastMs === null || l.nowMs - kept.st.lastMs > GAP_MS;
  kept = { ...kept, st: follow(kept.st, l) };
  const h = houseNow(kept.st, l, l.p1AgeS, l.socketAgeS);
  kept = count(kept, l, h);
  let s = kept.st;
  const high = h !== null && h.lo > l.limitW;
  const low = h !== null && h.hi <= l.limitW - SHAVE_UNDER_W;
  s = {
    ...s,
    lastMs: l.nowMs,
    readMs: h === null ? s.readMs : l.nowMs,
    hi: high ? (gap ? 1 : s.hi + 1) : 0,
    lo: low ? (gap ? 1 : s.lo + 1) : 0,
    tail: false,
    at: lastHour(s.at, l.nowMs),
  };

  // The house over the limit. While someone else steers the battery its plug
  // may lag behind the meter, so then two looks.
  let overW: number | null = null;
  const over =
    high && (s.over || (l.spW !== null && h!.sure) || s.hi >= SHAVE_LOOKS);
  if (over && !s.over) {
    kept = { ...kept, days: addDay(kept.days, l.date, { n: 1 }) };
    if (s.toldMs === null || Math.abs(l.nowMs - s.toldMs) >= SHAVE_TELL_MS) {
      overW = Math.round(h!.lo);
      s = { ...s, toldMs: l.nowMs };
    }
  }
  // Without a reading nobody knows; it stays what it was.
  s = { ...s, over: h === null ? s.over : over };

  const c = withCap({ ...kept, st: s }, l, h);
  kept = c.kept;
  s = kept.st;

  if (s.helpMs !== null) {
    const why = helpEnd(s, l, h);
    if (why !== null) {
      const mine = kept.rows[0]?.k === 'help';
      kept = {
        ...kept,
        rows: mine ? closeRow(kept.rows, why, l.nowMs) : kept.rows,
        days: addDay(kept.days, l.date, { sw: 1 }),
        st: {
          ...s,
          helpMs: null,
          tail: h !== null,
          freeMs: l.nowMs + SHAVE_REST_MS,
          at: [...s.at, l.nowMs],
        },
      };
    }
  } else if (
    s.hi >= SHAVE_LOOKS &&
    (s.freeMs === null || l.nowMs >= s.freeMs) &&
    s.at.length + l.sunSwitches + 2 <= SHAVE_MAX_SWITCHES &&
    helpEnd(s, l, h) === null
  ) {
    kept = {
      ...kept,
      rows: openRow(kept.rows, {
        k: 'help',
        on: l.nowMs,
        top: Math.round(h!.lo),
        p: 1,
      }),
      days: addDay(kept.days, l.date, { sw: 1 }),
      st: { ...s, helpMs: l.nowMs, at: [...s.at, l.nowMs] },
    };
  }
  return { kept, capW: kept.st.cap?.w ?? null, again: c.again, overW };
}

/** Over, whatever went on: switched off, or the app does not steer. */
export function shaveOver(
  kept: ShaveKept,
  why: ShaveEnd,
  nowMs: number
): ShaveKept {
  const s = kept.st;
  return {
    ...kept,
    rows: closeRow(kept.rows, why, nowMs),
    st: {
      ...SHAVE_IDLE,
      toldMs: s.toldMs,
      freeMs: s.helpMs === null ? s.freeMs : nowMs + SHAVE_REST_MS,
      at: s.helpMs === null ? s.at : [...lastHour(s.at, nowMs), nowMs],
      drain: s.drain,
      q: s.q,
    },
  };
}

// --- the meta table ----------------------------------------------------------

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const orNull = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;
const orZero = (x: unknown): number => orNull(x) ?? 0;

const r1 = (x: number): number => Math.round(x * 10) / 10;
export const shaveText = (kept: ShaveKept): string => {
  const { q } = kept.st;
  return JSON.stringify({
    st: {
      ...kept.st,
      drain: r1(kept.st.drain),
      q: q && {
        ...q,
        w: Math.round(q.w),
        w0: Math.round(q.w0),
        wh: Math.round(q.wh),
      },
    },
    rows: kept.rows.map(r => ({
      ...r,
      wh: r1(r.wh),
      o0: r1(r.o0),
      o1: r1(r.o1),
    })),
    days: kept.days.map(d => ({
      ...d,
      less: r1(d.less),
      cut: r1(d.cut),
      give: r1(d.give),
      cutHelp: r1(d.cutHelp),
    })),
    months: kept.months,
  });
};

/** What was kept; nothing for anything that is no such text. */
export function readShaveKept(raw: string | null | undefined): ShaveKept {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '');
  } catch {
    return SHAVE_NOTHING;
  }
  if (!isObj(v) || !isObj(v.st)) return SHAVE_NOTHING;
  const s = v.st;
  const list = (x: unknown): Record<string, unknown>[] =>
    Array.isArray(x) ? x.filter(isObj) : [];
  const cap =
    isObj(s.cap) && orNull(s.cap.w) !== null && orNull(s.cap.sinceMs) !== null
      ? {
          w: s.cap.w as number,
          sinceMs: s.cap.sinceMs as number,
          changedMs: orNull(s.cap.changedMs) ?? (s.cap.sinceMs as number),
          askMs: orNull(s.cap.askMs) ?? (s.cap.sinceMs as number),
        }
      : null;
  return {
    st: {
      lastMs: orNull(s.lastMs),
      p1: orNull(s.p1),
      p1Ms: orNull(s.p1Ms),
      plug: orNull(s.plug),
      plugMs: orNull(s.plugMs),
      sp: orNull(s.sp),
      spWas: orNull(s.spWas),
      spMs: orNull(s.spMs),
      near: orZero(s.near),
      readMs: orNull(s.readMs),
      cap,
      roomMs: orNull(s.roomMs),
      hi: orZero(s.hi),
      lo: orZero(s.lo),
      over: s.over === true,
      toldMs: orNull(s.toldMs),
      helpMs: orNull(s.helpMs),
      freeMs: orNull(s.freeMs),
      at: Array.isArray(s.at)
        ? s.at.filter((t): t is number => orNull(t) !== null)
        : [],
      tail: s.tail === true,
      drain: orZero(s.drain),
      q:
        isObj(s.q) && orNull(s.q.s) !== null && typeof s.q.date === 'string'
          ? {
              s: s.q.s as number,
              date: s.q.date,
              ms: orZero(s.q.ms),
              w: orZero(s.q.w),
              w0: orZero(s.q.w0),
              wh: orZero(s.q.wh),
            }
          : null,
    },
    rows: list(v.rows)
      .filter(r => orNull(r.on) !== null)
      .slice(0, SHAVE_ROWS)
      .map(r => ({
        k: r.k === 'help' ? ('help' as const) : ('less' as const),
        on: r.on as number,
        off: orNull(r.off),
        top: orZero(r.top),
        lag: orNull(r.lag),
        wh: orZero(r.wh),
        o0: orZero(r.o0),
        o1: orZero(r.o1),
        why:
          typeof r.why === 'string' && ENDS.includes(r.why)
            ? (r.why as ShaveEnd)
            : null,
        ...(r.p === 1 ? { p: 1 as const } : {}),
      })),
    days: list(v.days)
      .filter(d => typeof d.date === 'string')
      .slice(0, SHAVE_DAYS)
      .map(d => ({
        date: d.date as string,
        n: orZero(d.n),
        less: orZero(d.less),
        cut: orZero(d.cut),
        give: orZero(d.give),
        cutHelp: orZero(d.cutHelp),
        sw: orZero(d.sw),
      })),
    months: list(v.months)
      .filter(m => typeof m.month === 'string')
      .slice(0, SHAVE_MONTHS)
      .map(m => ({
        month: m.month as string,
        w: orZero(m.w),
        w0: orZero(m.w0),
        wh: orZero(m.wh),
      })),
  };
}
