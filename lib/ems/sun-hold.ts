/**
 * 0.6.7 (M8): store surplus solar while the plan holds the battery.
 *
 * Holding is Homey control at 0 W, and then the battery does not look at the
 * grid meter (read back on 22-12): what the roof makes more than the house
 * uses goes to the grid. With this option, off by default, the app puts the
 * battery on self-consumption without AI for as long as there is a surplus,
 * and back to holding after it. Not measured yet: whether the battery takes
 * up a roof surplus in that mode. The log below shows it on one sunny day.
 *
 * The rules, looked at once a minute:
 *  - only in a quarter the plan itself holds (`sunQuarters`): never in a
 *    charge, sale, discharge or self-consumption quarter, a quarter the week
 *    schedule fixes, one with nobody home, or under a ceiling of the group;
 *  - on: 100 W or more to the grid at every look for 2 minutes, from the
 *    sun and not from the battery, room in the battery, fresh readings;
 *    400 W next to the backup reserve, and when the last times cost charge;
 *    never under the reserve;
 *  - back after 2 minutes in which the house takes 50 W or more from the
 *    grid or the battery delivers as much; at once when the charge is 1 %
 *    under the highest since it began, near the backup reserve at the first
 *    look that the battery helps the house, when the readings are old or the
 *    battery's socket hangs, the battery is full or the group in the fuse
 *    box is nearly so;
 *  - at most 6 switches an hour, also those of the plan or the end of Live,
 *    and 5 minutes of holding after each time;
 *  - "back" is said again every minute until the battery is known to hold:
 *    read back, or answered twice when it cannot be read back;
 *  - a socket that hangs in the hold after it is no reading for the guard
 *    as long as the charge stays within 2 %, and the user is told.
 *
 * The group: the guard cannot lower a battery on self-consumption. While it
 * takes a surplus only, battery and house together use what the roof makes,
 * so the group carries at most the roof's power: 2,2 kW is 10 A. A bigger
 * roof, or a machine that starts before the battery follows the meter, could
 * pass a 16 A group; so it does not begin without room for the whole
 * surplus, and ends at the guard's own margin under the limit.
 *
 * Pure: no Homey, no clock, no I/O. `sun-hold-run.ts` keeps the state.
 */

import { STALE_MS } from './grid-failover';

export const SUN_HOLD_KEY = 'emsSunHold';
/** Off unless switched on: anything but true is off. */
export const readSunHold = (raw: unknown): boolean => raw === true;

/** To the grid at least this (W) before it begins … */
export const SUN_START_W = 100;
/**
 * … and this next to the reserve, where every mistake costs reserve, and
 * when the last times cost charge (`poorSun`).
 */
export const SUN_START_STRICT_W = 400;
/** The last times together cost at least this (Wh): the sun is too weak. */
export const SUN_POOR_WH = 30;
export const SUN_POOR_TIMES = 3;
/** So long an earlier time says something about the sun of now. */
const POOR_MS = 6 * 60 * 60_000;
/** From the grid, or out of the battery, at least this (W): a shortage. */
export const SUN_SHORT_W = 50;
/** So long in a row, for both. */
export const SUN_ROW_MS = 2 * 60_000;
/** The looks come a minute apart, now and then a moment sooner. */
const ROW_SLACK_MS = 5_000;
/** A longer gap between two looks breaks "in a row". */
export const SUN_GAP_MS = 150_000;
export const SUN_PAUSE_MS = 5 * 60_000;
export const SUN_MAX_SWITCHES = 6;
const HOUR_MS = 60 * 60_000;
/** Older readings are no readings (as DATA_MAX_S of exec.ts). */
export const SUN_OLD_S = 120;
/** A plan older than this no longer says "hold" (as exec.ts). */
export const SUN_PLAN_OLD_MS = 11 * 60_000;
/** The same grid reading so long, not near zero: the meter hangs. */
export const SUN_HANG_MS = 5 * 60_000;
/** On for so long and nothing taken up: it does not work now. */
export const SUN_NOTHING_MS = 10 * 60_000;
/** After that, not again for this long. */
export const SUN_NOTHING_PAUSE_MS = 60 * 60_000;
/** The app was away longer than this: begin again from holding. */
export const SUN_AWAY_MS = 15 * 60_000;
/** Said after this many tries to hold that were not confirmed. */
export const SUN_TELL_TRIES = 3;
/** A battery that cannot be read back may take 3,5 minutes to stand still. */
const SETTLE_MS = 4 * 60_000;
/** Nearly full: its own solar may flow on to the house in a hold (%). */
const NEAR_FULL_PCT = 97;
/** The socket within this of the battery's own use: it stands still (W). */
const REST_W = 100;
/** A battery that cannot be read back: so many holds it answered. */
export const SUN_HOLDS_ANSWERED = 2;
/**
 * The socket keeps the same value so long: it hangs. Standing still that
 * counts only while the sun is stored.
 */
export const SUN_PLUG_OLD_MS = 5 * 60_000;
/**
 * In the hold after it the charge fell by this (%): it does not hold. A rise
 * says nothing: solar panels on the battery itself charge it in a hold too.
 */
export const SUN_MOVED_PCT = 2;
/** So long in that hold an old value of the socket: the user is told. */
export const SUN_PLUG_TELL_MS = 15 * 60_000;
export const SUN_ROWS = 20;
export const SUN_DAYS = 14;

/** Why it ended, for the log on tab Systeem. */
export type SunEnd =
  | 'short' // the house took power from the grid, or the battery helped
  | 'charge' // the charge fell 1 % under the highest since it began
  | 'reserve' // next to the reserve the battery began to help
  | 'full'
  | 'plan' // the plan does something else now
  | 'group' // the group in the fuse box is nearly full
  | 'data' // a reading is missing or old, or the socket hangs
  | 'meter' // the grid meter keeps the same value
  | 'nothing' // the battery took nothing up
  | 'lost' // switching to self-consumption was not confirmed
  | 'off' // the option was switched off
  | 'other' // someone else gave the battery another mode
  | 'live' // the app stopped steering
  | 'restart'; // the app was away too long

const ENDS: readonly string[] = [
  'short',
  'charge',
  'reserve',
  'full',
  'plan',
  'group',
  'data',
  'meter',
  'nothing',
  'lost',
  'off',
  'other',
  'live',
  'restart',
];

/** One time the battery stored the sun; energies in Wh. */
export interface SunRow {
  /** From and until (epoch ms); `off` null while it goes on. */
  on: number;
  off: number | null;
  /** The surplus when it began (W). */
  w: number;
  soc: number | null;
  soc2: number | null;
  why: SunEnd | null;
  /** Into the battery, out of it, and still to the grid. */
  in: number;
  out: number;
  exp: number;
  /** On paper (Schaduw): worked out, nothing was written. */
  p?: 1;
}

/** Per local day, in Wh; `n` = how often it began, `held` in minutes. */
export interface SunDay {
  date: string;
  exp: number;
  in: number;
  out: number;
  n: number;
  held: number;
}

/**
 * `idle`: the battery does what the plan says. `on`: self-consumption for
 * the sun. `back`: it must hold, and is not known to do so yet.
 */
export type SunPhase = 'idle' | 'on' | 'back';

export interface SunState {
  phase: SunPhase;
  /** On paper: the battery was never told anything. */
  p?: 1;
  /** Surplus, and shortage, at every look since. */
  overMs: number | null;
  shortMs: number | null;
  /** The last look, and the last change of the grid reading. */
  lastMs: number | null;
  lastP1: number | null;
  sameMs: number | null;
  startMs: number | null;
  /** The highest charge since it began (%). */
  topSoc: number | null;
  /** The socket's last value (W), and since when it has it. */
  plugW: number | null;
  plugMs: number | null;
  /** When the battery last had to hold again after the sun, */
  endMs: number | null;
  /** what the socket said then (W): a bad one may jump back to it, */
  endW: number | null;
  /** and the charge once the battery had the time to stand still (%). */
  endSoc: number | null;
  /** Anything taken up since it began. */
  took: boolean;
  /** Phase `back`: since when, tries, the last write, and whether it was said. */
  backMs: number | null;
  tries: number;
  /** How many of those the battery answered. */
  oks: number;
  sentMs: number | null;
  sentOk: boolean;
  told: boolean;
  /** Self-consumption is being written; how it went is not known yet. */
  asking: boolean;
  /** Not again before. */
  freeMs: number | null;
  /** The switches of the last hour (epoch ms). */
  at: number[];
  /** Why it last ended. */
  end: SunEnd | null;
}

export const SUN_IDLE: SunState = {
  phase: 'idle',
  overMs: null,
  shortMs: null,
  lastMs: null,
  lastP1: null,
  sameMs: null,
  startMs: null,
  topSoc: null,
  plugW: null,
  plugMs: null,
  endMs: null,
  endW: null,
  endSoc: null,
  took: false,
  backMs: null,
  tries: 0,
  oks: 0,
  sentMs: null,
  sentOk: false,
  told: false,
  asking: false,
  freeMs: null,
  at: [],
  end: null,
};

/** What is kept in the meta table. */
export interface SunKept {
  st: SunState;
  /** The newest first. */
  rows: SunRow[];
  days: SunDay[];
}

export const SUN_NOTHING_KEPT: SunKept = { st: SUN_IDLE, rows: [], days: [] };

/** One look. Powers in W; the grid + = taken, the socket + = charging. */
export interface SunLook {
  nowMs: number;
  /** The local date (yyyy-mm-dd). */
  date: string;
  /** The option is on, and it may be used here. */
  enabled: boolean;
  /**
   * The plan holds: `yes`; `ending`: yes, for less than 5 minutes; `next`:
   * another quarter began and its plan run is still to come; `no`.
   */
  hold: 'yes' | 'ending' | 'next' | 'no';
  p1W: number | null;
  /** How old the grid reading is (s); null when Homey does not say. */
  p1AgeS: number | null;
  socketW: number | null;
  /** How old the socket's reading is (s); null when Homey does not say. */
  socketAgeS: number | null;
  ownW: number;
  soc: number | null;
  /** How old the battery's data are (s). */
  dataAgeS: number | null;
  maxSoc: number;
  /** The backup reserve or the lower limit, the higher (%). */
  floorPct: number;
  /** Room on the battery's group (W); null = no group to mind. */
  roomW: number | null;
  /** The app gave the last command, and it can be written now. */
  ready: boolean;
  /** The battery holds the last command: read back, null = not known. */
  holds: boolean | null;
}

export interface SunStep {
  kept: SunKept;
  /** Write: self-consumption without AI (`on`), or hold at 0 W (`back`). */
  act: 'none' | 'on' | 'back';
  /** Say that the battery does not confirm (`fail`), or did after all. */
  tell: 'fail' | 'ok' | null;
}

const num = (x: number | null | undefined): x is number =>
  typeof x === 'number' && Number.isFinite(x);
/**
 * A plan run counts from when it began, so a switch written meanwhile may
 * be a little later than its "now"; much later is a clock that was put back.
 */
const lastHour = (at: readonly number[], now: number): number[] =>
  at.filter(t => t - now <= SUN_GAP_MS && now - t < HOUR_MS);

/** The quarters (their start, ms) the plan holds in by its own choice. */
export function sunQuarters(
  rows: ReadonlyArray<{ t: number; a: string; tr?: 1 }>,
  constraints?: ReadonlyArray<{ kind: string; strategy?: string } | null>,
  awayW?: ReadonlyArray<number | null> | null
): number[] {
  return rows
    .filter((r, i) => {
      if (r.a !== 'HOLD' || r.tr === 1) return false;
      if (typeof awayW?.[i] === 'number') return false;
      const c = constraints?.[i] ?? null;
      // A power set by hand, or "hold" and "no discharging" asked for by the
      // user: those are kept to the letter.
      return (
        c === null ||
        (c.kind === 'strategy' &&
          c.strategy !== 'hold' &&
          c.strategy !== 'no_discharge')
      );
    })
    .map(r => r.t);
}

const Q = 900_000;

/** What the plan of `planMs` says about this moment (`SunLook.hold`). */
export function sunHoldNow(
  nowMs: number,
  planMs: number | null,
  quarters: readonly number[]
): SunLook['hold'] {
  if (planMs === null || nowMs - planMs > SUN_PLAN_OLD_MS) return 'no';
  const q = nowMs - (nowMs % Q);
  if (!quarters.includes(q)) return planMs < q ? 'next' : 'no';
  const soon = nowMs + SUN_PAUSE_MS;
  return quarters.includes(soon - (soon % Q)) ? 'yes' : 'ending';
}

/**
 * On paper the battery does something else, so the meters are turned into
 * what they would show: holding, or taking the surplus and helping the house
 * as self-consumption does.
 */
export function sunPaperLook(
  look: SunLook,
  phase: SunPhase,
  chargeW: number,
  dischargeW: number
): SunLook {
  if (!num(look.p1W) || !num(look.socketW)) return look;
  const net = look.p1W - look.socketW + look.ownW;
  const takes =
    phase === 'on' ? Math.max(-dischargeW, Math.min(chargeW, -net)) : 0;
  return {
    ...look,
    p1W: net + takes,
    socketW: look.ownW + takes,
    socketAgeS: null, // worked out just now
    holds: null,
  };
}

/**
 * Near 0 W the grid reading may stand still for minutes (that is what a
 * battery on self-consumption makes of it): there the longer time of
 * grid-failover.ts counts, and exactly 0 W is never old.
 */
const freshGrid = (l: SunLook): boolean => {
  if (!num(l.p1W) || !num(l.socketW)) return false;
  if (l.p1W === 0 || !num(l.p1AgeS)) return true;
  const most = Math.abs(l.p1W) < SUN_SHORT_W ? STALE_MS / 1000 : SUN_OLD_S;
  return l.p1AgeS <= most;
};
const freshBattery = (l: SunLook): boolean =>
  num(l.soc) && num(l.dataAgeS) && l.dataAgeS <= SUN_OLD_S;
/** Next to the reserve: whole percents, so one above it counts too. */
const nearReserve = (l: SunLook): boolean =>
  num(l.soc) && l.soc <= l.floorPct + 1;
const isShort = (l: SunLook): boolean =>
  (num(l.p1W) && l.p1W >= SUN_SHORT_W) ||
  (num(l.socketW) && l.socketW <= -SUN_SHORT_W);
const atRest = (l: Pick<SunLook, 'socketW' | 'ownW'>): boolean =>
  num(l.socketW) && Math.abs(l.socketW - l.ownW) < REST_W;

/**
 * Since when the socket has the value of this look. The same value told
 * again is no new one: a battery that passes its plug on may repeat the last
 * value for hours.
 */
function plugSince(
  s: SunState,
  l: SunLook
): Pick<SunState, 'plugW' | 'plugMs'> {
  if (!num(l.socketW) || l.socketW === s.plugW) {
    return { plugW: s.plugW, plugMs: s.plugMs };
  }
  return { plugW: l.socketW, plugMs: l.nowMs - (l.socketAgeS ?? 0) * 1000 };
}

/**
 * A socket that hangs is no reading. Following the meter its power moves all
 * the time, so 5 minutes of one value are enough, also near the battery's
 * own use: the socket may have hung since before it began, and the battery
 * feeds the house unseen. While a surplus still goes to the grid the battery
 * gives nothing, whatever the socket says.
 * In the hold after it the battery stands still, and near its own use one
 * value may stay for hours. A value from before it stood still says nothing
 * about that hold; nor does exactly the charge of the end, to which a bad
 * socket jumps back.
 */
export function sunPlugOld(
  s: SunState,
  l: Pick<SunLook, 'nowMs' | 'p1W' | 'socketW' | 'ownW'>
): boolean {
  if (!num(l.socketW)) return false;
  const on = s.phase === 'on';
  const rest = atRest(l);
  if (!on && s.endMs !== null && l.socketW === s.endW) {
    if (l.socketW - l.ownW >= REST_W) return true;
  }
  if (l.socketW !== s.plugW || s.plugMs === null) return false;
  if (rest && !on) return false;
  // Before it began, standing still was right.
  const since = rest ? Math.max(s.plugMs, s.startMs ?? 0) : s.plugMs;
  if (l.nowMs - since < SUN_PLUG_OLD_MS) return false;
  return on
    ? !(num(l.p1W) && l.p1W <= -SUN_START_W)
    : s.endMs !== null && s.plugMs <= s.endMs + SETTLE_MS;
}

/**
 * For the guard, in the hold after it: is the value of the socket no
 * reading? Only as long as the charge says that the battery holds. Without
 * that a hold the battery never did stayed unseen for hours.
 */
export function sunPlugBlind(
  s: SunState,
  l: Pick<SunLook, 'nowMs' | 'socketW' | 'ownW' | 'soc'>
): boolean {
  if (s.p === 1 || s.phase === 'on') return false;
  const moved =
    num(l.soc) && s.endSoc !== null && s.endSoc - l.soc >= SUN_MOVED_PCT;
  return !moved && sunPlugOld(s, { ...l, p1W: null });
}

/** Must it end now, and why? Null: it goes on. */
function endNow(
  s: SunState,
  l: SunLook,
  shortMs: number | null
): SunEnd | null {
  if (!l.enabled) return 'off';
  if (l.hold === 'no') return 'plan';
  if (l.holds === false) return 'lost';
  if (l.roomW !== null && l.roomW <= 0) return 'group';
  if (!freshGrid(l) || !freshBattery(l)) return 'data';
  if (s.topSoc !== null && l.soc! <= s.topSoc - 1) return 'charge';
  if (nearReserve(l) && isShort(l)) return 'reserve';
  if (l.soc! >= l.maxSoc) return 'full';
  if (shortMs !== null && l.nowMs - shortMs >= SUN_ROW_MS - ROW_SLACK_MS) {
    return 'short';
  }
  if (
    s.sameMs !== null &&
    Math.abs(l.p1W!) >= SUN_SHORT_W &&
    l.nowMs - s.sameMs >= SUN_HANG_MS
  ) {
    return 'meter';
  }
  if (
    !s.took &&
    s.startMs !== null &&
    l.nowMs - s.startMs >= SUN_NOTHING_MS &&
    l.p1W! <= -SUN_START_W
  ) {
    return 'nothing';
  }
  return null;
}

/**
 * The last times ended for want of sun, and together more went out of the
 * battery than in: a weak sun with clouds, where each cloud lets the battery
 * feed the house. Such a day would end with less charge than holding gives.
 */
function poorSun(rows: readonly SunRow[], nowMs: number): boolean {
  const last = rows
    .filter(
      r =>
        r.off !== null &&
        nowMs - r.off < POOR_MS &&
        (r.why === 'short' || r.why === 'charge' || r.why === 'reserve')
    )
    .slice(0, SUN_POOR_TIMES);
  return last.reduce((wh, r) => wh + r.out - r.in, 0) > SUN_POOR_WH;
}

/** A surplus of the sun at this look, big enough to begin for. */
function surplusNow(s: SunState, l: SunLook, rows: readonly SunRow[]): boolean {
  if (!l.enabled || !l.ready || !freshGrid(l) || !freshBattery(l)) return false;
  // Under the reserve one more mistake would come on top of the last.
  if (l.soc! < l.floorPct) return false;
  const least =
    nearReserve(l) || poorSun(rows, l.nowMs) ? SUN_START_STRICT_W : SUN_START_W;
  // The battery stands still, so what goes to the grid is not its own.
  if (l.p1W! > -least || !atRest(l)) return false;
  // Whole percents: one under the limit is below it; more once it was full.
  return l.soc! <= l.maxSoc - (s.end === 'full' ? 3 : 1);
}

function mayStart(s: SunState, l: SunLook, changed: boolean): boolean {
  return (
    changed && // the same value twice may be one that hangs
    l.hold === 'yes' &&
    (s.freeMs === null || l.nowMs >= s.freeMs) &&
    lastHour(s.at, l.nowMs).length + 2 <= SUN_MAX_SWITCHES &&
    (l.roomW === null || l.roomW + l.p1W! >= 0)
  );
}

const DAY0 = { exp: 0, in: 0, out: 0, n: 0, held: 0 };
const addDay = (
  days: readonly SunDay[],
  date: string,
  more: Partial<Omit<SunDay, 'date'>>
): SunDay[] => {
  const was = days.find(d => d.date === date) ?? { date, ...DAY0 };
  const next = {
    date,
    exp: was.exp + (more.exp ?? 0),
    in: was.in + (more.in ?? 0),
    out: was.out + (more.out ?? 0),
    n: was.n + (more.n ?? 0),
    held: was.held + (more.held ?? 0),
  };
  return [next, ...days.filter(d => d.date !== date)]
    .sort((a, b) => (a.date < b.date ? 1 : -1))
    .slice(0, SUN_DAYS);
};

/** What flowed since the last look, by the powers of this one. */
function count(kept: SunKept, l: SunLook): SunKept {
  const s = kept.st;
  const ms = s.lastMs === null ? 0 : l.nowMs - s.lastMs;
  if (ms <= 0 || ms > SUN_GAP_MS || !num(l.p1W)) return kept;
  const holding = s.phase !== 'idle' || l.hold !== 'no';
  const wh = (w: number): number => (Math.max(0, w) * ms) / HOUR_MS;
  const row = kept.rows[0];
  // A slow battery helps the house for minutes after it was told to hold.
  const tail =
    s.phase === 'idle' &&
    row !== undefined &&
    row.off !== null &&
    l.nowMs - row.off <= SETTLE_MS &&
    row.why !== 'plan' &&
    row.why !== 'live';
  const mine = row !== undefined && (s.phase !== 'idle' || tail);
  const flows = {
    exp: holding ? wh(-l.p1W) : 0,
    in: s.phase === 'on' && num(l.socketW) ? wh(l.socketW - l.ownW) : 0,
    out:
      mine && num(l.socketW) && l.socketW <= -SUN_SHORT_W ? wh(-l.socketW) : 0,
  };
  const rows = mine
    ? [
        {
          ...row,
          in: row.in + flows.in,
          out: row.out + flows.out,
          exp: row.exp + (s.phase === 'idle' ? 0 : flows.exp),
          soc2: s.phase === 'idle' ? row.soc2 : (l.soc ?? row.soc2),
        },
        ...kept.rows.slice(1),
      ]
    : kept.rows;
  return {
    st: s,
    rows,
    days: holding
      ? addDay(kept.days, l.date, { ...flows, held: ms / 60_000 })
      : flows.out > 0
        ? addDay(kept.days, l.date, { out: flows.out })
        : kept.days,
  };
}

const closeRow = (
  rows: readonly SunRow[],
  why: SunEnd,
  nowMs: number
): SunRow[] => {
  const row = rows[0];
  return row === undefined || row.off !== null
    ? [...rows]
    : [{ ...row, off: nowMs, why }, ...rows.slice(1)];
};

/** Into phase `back`: the battery must hold from now on. */
function toBack(kept: SunKept, why: SunEnd, nowMs: number): SunKept {
  const s = kept.st;
  return {
    ...kept,
    rows: closeRow(kept.rows, why, nowMs),
    st: {
      ...s,
      phase: 'back',
      overMs: null,
      shortMs: null,
      backMs: nowMs,
      tries: 0,
      oks: 0,
      sentMs: null,
      sentOk: false,
      told: false,
      asking: false,
      freeMs: nowMs + (why === 'nothing' ? SUN_NOTHING_PAUSE_MS : SUN_PAUSE_MS),
      endMs: nowMs,
      endW: s.plugW,
      endSoc: null,
      at: [...lastHour(s.at, nowMs), nowMs],
      end: why,
    },
  };
}

/** The battery is known to hold: 5 minutes at least from here. */
function settled(kept: SunKept, nowMs: number): SunKept {
  const s = kept.st;
  return {
    ...kept,
    // Still open only when the app stopped while it switched.
    rows: closeRow(kept.rows, 'restart', nowMs),
    st: {
      ...SUN_IDLE,
      ...(s.p ? { p: s.p } : {}),
      lastMs: s.lastMs,
      lastP1: s.lastP1,
      sameMs: s.sameMs,
      plugW: s.plugW,
      plugMs: s.plugMs,
      endMs: s.endMs,
      endW: s.endW,
      endSoc: s.endSoc,
      at: s.at,
      end: s.end,
      freeMs: Math.max(s.freeMs ?? 0, nowMs + SUN_PAUSE_MS),
    },
  };
}

/**
 * One look, once a minute. The write it asks for is done by the caller, who
 * says how it went (`sunWrote`); until then the state is `back`, so that an
 * app that stops in between comes back to "it must hold".
 */
export function sunStep(before: SunKept, look: SunLook): SunStep {
  const plug = { ...before.st, ...plugSince(before.st, look) };
  const l = sunPlugOld(plug, look) ? { ...look, socketW: null } : look;
  let kept = count({ ...before, st: plug }, l);
  let s = kept.st;
  const gap = s.lastMs === null || l.nowMs - s.lastMs > SUN_GAP_MS;
  const changed = num(l.p1W) && l.p1W !== s.lastP1;
  const inRow = (since: number | null, now: boolean): number | null =>
    !now ? null : gap || since === null ? l.nowMs : since;
  s = {
    ...s,
    lastMs: l.nowMs,
    lastP1: num(l.p1W) ? l.p1W : null,
    sameMs: changed || gap || !num(l.p1W) ? l.nowMs : s.sameMs,
    at: lastHour(s.at, l.nowMs),
    // By the highest, not by where it began: hours of storing must not be
    // given away again when the socket does not show it.
    topSoc:
      s.phase === 'on' && s.topSoc !== null && num(l.soc)
        ? Math.max(s.topSoc, l.soc)
        : s.topSoc,
    // A slow battery goes on for minutes: the highest charge after that.
    endSoc:
      s.endMs === null || !num(l.soc)
        ? s.endSoc
        : s.endSoc === null || l.nowMs - s.endMs <= SETTLE_MS
          ? l.soc
          : Math.max(s.endSoc, l.soc),
    took: s.took || (num(l.socketW) && l.socketW - l.ownW >= SUN_SHORT_W),
  };
  kept = { ...kept, st: s };
  const none = (k: SunKept): SunStep => ({ kept: k, act: 'none', tell: null });

  if (s.phase === 'on') {
    const shortMs = inRow(s.shortMs, isShort(l));
    const why = endNow(s, l, shortMs);
    if (why === null) return none({ ...kept, st: { ...s, shortMs } });
    return { kept: toBack(kept, why, l.nowMs), act: 'back', tell: null };
  }

  if (s.phase === 'back') {
    const still =
      !num(l.socketW) || atRest(l) || (num(l.soc) && l.soc >= NEAR_FULL_PCT);
    // It says it holds, but gives or takes power: a slow one gets the time,
    // then it is asked once more.
    if (
      s.sentMs !== null &&
      l.holds === true &&
      !still &&
      l.nowMs - s.sentMs < SETTLE_MS - ROW_SLACK_MS
    ) {
      return none(kept);
    }
    // Read back. A battery that cannot be: answered twice, and still. One
    // answer is not enough: it may not have done it, or not have begun yet,
    // and near 0 W or with a bad socket that looks like standing still.
    const done =
      s.sentMs !== null &&
      still &&
      (l.holds === true ||
        (l.holds === null && s.sentOk && s.oks >= SUN_HOLDS_ANSWERED));
    if (done) {
      return {
        kept: settled(kept, l.nowMs),
        act: 'none',
        tell: s.told ? 'ok' : null,
      };
    }
    // Only slow, as far as is known: no message in the first minutes.
    const slow =
      s.sentOk && l.holds === null && l.nowMs - (s.backMs ?? 0) < SETTLE_MS;
    const tell = !s.told && s.tries >= SUN_TELL_TRIES && !slow;
    return {
      kept: { ...kept, st: { ...s, told: s.told || tell } },
      act: 'back',
      tell: tell ? 'fail' : null,
    };
  }

  const overMs = inRow(s.overMs, surplusNow(s, l, kept.rows));
  if (
    overMs === null ||
    l.nowMs - overMs < SUN_ROW_MS - ROW_SLACK_MS ||
    !mayStart(s, l, changed)
  ) {
    return none({ ...kept, st: { ...s, overMs } });
  }
  const row: SunRow = {
    on: l.nowMs,
    off: null,
    w: Math.round(-l.p1W!),
    soc: l.soc,
    soc2: l.soc,
    why: null,
    in: 0,
    out: 0,
    exp: 0,
    ...(s.p ? { p: s.p } : {}),
  };
  return {
    kept: {
      st: {
        ...s,
        phase: 'back',
        overMs: null,
        shortMs: null,
        startMs: l.nowMs,
        topSoc: l.soc,
        endMs: null,
        endW: null,
        endSoc: null,
        took: false,
        backMs: l.nowMs,
        tries: 0,
        oks: 0,
        sentMs: null,
        sentOk: false,
        told: false,
        asking: true,
        freeMs: l.nowMs + SUN_PAUSE_MS,
        at: [...s.at, l.nowMs],
        end: null,
      },
      rows: [row, ...kept.rows].slice(0, SUN_ROWS),
      days: addDay(kept.days, l.date, { n: 1 }),
    },
    act: 'on',
    tell: null,
  };
}

/**
 * How a write went. Self-consumption that was not confirmed may be on the
 * battery all the same (a late answer): then it must hold.
 */
export function sunWrote(
  kept: SunKept,
  act: 'on' | 'back',
  ok: boolean,
  sentMs: number,
  nowMs: number
): SunKept {
  const s = kept.st;
  if (act === 'on') {
    if (!s.asking) return kept; // ended meanwhile
    if (!ok) return toBack(kept, 'lost', nowMs);
    return { ...kept, st: { ...s, phase: 'on', asking: false, backMs: null } };
  }
  if (s.phase !== 'back') return kept;
  return {
    ...kept,
    st: {
      ...s,
      tries: s.tries + 1,
      oks: s.oks + (ok ? 1 : 0),
      sentMs,
      sentOk: ok,
    },
  };
}

/**
 * Over without a command of its own: the battery does something else now.
 * That is a switch too, for the most of an hour.
 */
export function sunOver(kept: SunKept, why: SunEnd, nowMs: number): SunKept {
  if (kept.st.phase === 'idle') return kept;
  const row = kept.rows[0];
  const next = settled(kept, nowMs);
  return {
    ...next,
    rows: closeRow(kept.rows, why, nowMs),
    st: {
      ...next.st,
      at:
        kept.st.phase === 'on' || kept.st.asking
          ? [...lastHour(kept.st.at, nowMs), nowMs]
          : kept.st.at,
      // Only what was still going on ended for this reason.
      end: row !== undefined && row.off === null ? why : kept.st.end,
    },
  };
}

/** The plan run ends it with its own command to hold (`toBack`). */
export const sunEnds = toBack;

// --- the meta table ----------------------------------------------------------

const PHASES: readonly string[] = ['idle', 'on', 'back'];
const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const orNull = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;
const orZero = (x: unknown): number => orNull(x) ?? 0;
const endOf = (x: unknown): SunEnd | null =>
  typeof x === 'string' && ENDS.includes(x) ? (x as SunEnd) : null;

export const sunText = (kept: SunKept): string => {
  const r = (x: number): number => Math.round(x * 10) / 10;
  return JSON.stringify({
    st: kept.st,
    rows: kept.rows.map(x => ({
      ...x,
      in: r(x.in),
      out: r(x.out),
      exp: r(x.exp),
    })),
    days: kept.days.map(d => ({
      ...d,
      exp: r(d.exp),
      in: r(d.in),
      out: r(d.out),
      held: r(d.held),
    })),
  });
};

/** What was kept; nothing for anything that is no such text. */
export function readSun(raw: string | null | undefined): SunKept {
  let v: unknown;
  try {
    v = JSON.parse(raw ?? '');
  } catch {
    return SUN_NOTHING_KEPT;
  }
  if (!isObj(v) || !isObj(v.st)) return SUN_NOTHING_KEPT;
  const s = v.st;
  const list = (x: unknown): Record<string, unknown>[] =>
    Array.isArray(x) ? x.filter(isObj) : [];
  return {
    st: {
      phase: PHASES.includes(s.phase as string)
        ? (s.phase as SunPhase)
        : 'idle',
      ...(s.p === 1 ? { p: 1 as const } : {}),
      overMs: orNull(s.overMs),
      shortMs: orNull(s.shortMs),
      lastMs: orNull(s.lastMs),
      lastP1: orNull(s.lastP1),
      sameMs: orNull(s.sameMs),
      startMs: orNull(s.startMs),
      topSoc: orNull(s.topSoc),
      plugW: orNull(s.plugW),
      plugMs: orNull(s.plugMs),
      endMs: orNull(s.endMs),
      endW: orNull(s.endW),
      endSoc: orNull(s.endSoc),
      took: s.took === true,
      backMs: orNull(s.backMs),
      tries: orZero(s.tries),
      oks: orZero(s.oks),
      sentMs: orNull(s.sentMs),
      sentOk: s.sentOk === true,
      told: s.told === true,
      asking: s.asking === true,
      freeMs: orNull(s.freeMs),
      at: Array.isArray(s.at)
        ? s.at.filter((t): t is number => orNull(t) !== null)
        : [],
      end: endOf(s.end),
    },
    rows: list(v.rows)
      .filter(r => orNull(r.on) !== null)
      .slice(0, SUN_ROWS)
      .map(r => ({
        on: r.on as number,
        off: orNull(r.off),
        w: orZero(r.w),
        soc: orNull(r.soc),
        soc2: orNull(r.soc2),
        why: endOf(r.why),
        in: orZero(r.in),
        out: orZero(r.out),
        exp: orZero(r.exp),
        ...(r.p === 1 ? { p: 1 as const } : {}),
      })),
    days: list(v.days)
      .filter(d => typeof d.date === 'string')
      .slice(0, SUN_DAYS)
      .map(d => ({
        date: d.date as string,
        exp: orZero(d.exp),
        in: orZero(d.in),
        out: orZero(d.out),
        n: orZero(d.n),
        held: orZero(d.held),
      })),
  };
}
