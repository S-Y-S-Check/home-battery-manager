import {
  localDate,
  localDateStart,
  localDayStart,
  MINUTE_S,
  nextLocalDayStart,
  QUARTER_S,
} from '../db/time';
import type { Aggregate, Storage } from '../db/types';
import { META } from '../recorder/summarizer';
import { addDays } from '../roles/battery-periods';
import type { LearnKeys } from './learner';
import {
  endedNames,
  enoughUses,
  LOST_DAYS,
  type LostPlug,
  type LostQuestion,
  lostQuestions,
  mayAskLost,
  measuresAgain,
  type PlugRef,
  SEEN_DAYS,
  type SilentPlug,
  silentPlugs,
} from './lost-plugs';
import {
  BEFORE_DAYS,
  explainedPeaks,
  isOpen,
  likeGroups,
  mayAsk,
  nameOf,
  NEW_PLUG_DAYS,
  type PeakAt,
  type PeakName,
  type PeakQuestion,
  type PeakSize,
  type PeakSpan,
  usualHours,
} from './peak-names';
import {
  HANG_WINDOW_Q,
  hangingQuarters,
  meterKeyOf,
  pvGuard,
} from './pv-guard';

/**
 * 0.4.29: the short peaks no plug explains. Two thirds
 * of what is not measured sits in 5 % of the minutes, so the house per
 * quarter does not show it; here the minutes of yesterday are looked at
 * once, after midnight, and the peaks are kept per day (context table).
 *
 * House = grid + AC solar − the battery's AC side, as the profile
 * (`learner.ts`), minus the counted plugs and lamps. A peak = at least two
 * minutes in a row with 800 W or more that is left over. What only looks
 * like one (seen in the exports of 4 to 16 December):
 *  - a plug that reports late or drops out for a minute (a hob: 14 W while
 *    the house drew 2 200 W): it shows about that power within 3 minutes;
 *  - a step of the battery: its meter and the grid meter are not read at the
 *    same moment, which gives one or two wrong minutes;
 *  - solar from a cloud service comes in steps of 5 minutes and late
 *    (11-12: 775 W for minutes after the sun was gone), so the lowest of
 *    the step itself and the ones beside it counts; dark or hanging = 0;
 *  - a meter without a value, or a plug that was lost while it drew power:
 *    that minute does not count; a grid meter that repeats its last value
 *    (offline) makes no peak either.
 * When in doubt it is not a peak: a missed one costs nothing, a wrong one
 * sends the user looking for a device that does not exist.
 *
 * Reads only; memory: one day per run, raw rows per quarter and only of the
 * quarters in which the house can have drawn that much.
 */

export const PEAK_MIN_W = 800;
export const PEAK_MIN_MINUTES = 2;
export const PEAK_SOURCE = 'ems:peaks';
export const PEAK_KEY = 'day';
/** Days kept and shown. Raise the version when the detector changes. */
export const PEAK_DAYS = 28;
const PEAK_VERSION = 1;
/** A day with more than this says nothing any more (a missing plug). */
const MAX_PER_DAY = 40;

/** A plug may be this many minutes off. */
const PLUG_SHIFT = 3;
/** How near a plug must come to explain a minute: 15 %, at least 150 W. */
const NEAR_PART = 0.15;
const NEAR_W = 150;
/** A lost plug that drew this much before makes the minute unusable. */
const LOST_W = 200;
/** How far back and ahead the step beside a solar reading is looked for. */
const PV_STEP_MIN = 15;

export interface PeakMinutes {
  /** Minute i of the arrays starts at `startS` + 60 i; NaN = no value. */
  startS: number;
  grid: Float32Array;
  /** Hanging and dark quarters are 0 already. */
  pv: readonly Float32Array[];
  battery: readonly Float32Array[];
  /** The counted plugs, and the lamps with a number. */
  plugs: readonly Float32Array[];
}

export interface Peak {
  /** Start, epoch s. */
  t: number;
  minutes: number;
  /** Mean power no plug explains, W. */
  w: number;
  kwh: number;
}

/** The lowest of a stepwise reading: this step, the one before and after. */
function lowStep(a: Float32Array, i: number): number {
  const v = a[i]!;
  let low = v;
  for (const dir of [-1, 1]) {
    for (let k = 1; k <= PV_STEP_MIN; k++) {
      const x = a[i + dir * k];
      if (x === undefined) break;
      if (Number.isNaN(x) || x === v) continue;
      low = Math.min(low, x);
      break;
    }
  }
  return low;
}

/** Per minute what no plug explains (W); NaN where it cannot be said. */
export function unexplained(m: PeakMinutes): Float32Array {
  const n = m.grid.length;
  const out = new Float32Array(n).fill(NaN);
  const known = new Float32Array(m.plugs.length); // last value of the day
  for (let i = 0; i < n; i++) {
    let u = m.grid[i]!;
    for (const b of m.battery) u -= b[i]!;
    for (const p of m.pv) u += lowStep(p, i);
    for (const [k, p] of m.plugs.entries()) {
      const v = p[i]!;
      if (!Number.isNaN(v)) {
        known[k] = v;
        u -= v;
      } else if (known[k]! >= LOST_W) u = NaN;
    }
    out[i] = u;
  }
  return out;
}

/** One plug shows about this power within a few minutes of minute i. */
function latePlug(m: PeakMinutes, i: number, w: number): boolean {
  const tol = Math.max(NEAR_W, NEAR_PART * w);
  return m.plugs.some(p => {
    const now = p[i]!;
    const base = Number.isNaN(now) ? 0 : now;
    for (let k = -PLUG_SHIFT; k <= PLUG_SHIFT; k++) {
      const v = p[i + k];
      if (v !== undefined && Math.abs(v - base - w) <= tol) return true;
    }
    return false;
  });
}

/** The battery settles on another level around a run of 1 or 2 minutes. */
function batteryStep(
  m: PeakMinutes,
  from: number,
  to: number,
  w: number
): boolean {
  if (to - from + 1 > 2) return false;
  const level = (b: Float32Array, a: number, z: number): number => {
    const xs = [b[a], b[z]].filter(
      (x): x is number => x !== undefined && !Number.isNaN(x)
    );
    return xs.reduce((s, x) => s + x, 0) / xs.length; // NaN without any
  };
  return m.battery.some(
    b =>
      Math.abs(level(b, to + 1, to + 2) - level(b, from - 2, from - 1)) >= w / 2
  );
}

/**
 * The grid meter gave the same number all along: it hangs. Not when it is
 * 0 W while the battery moves: a battery that follows the house well.
 */
function gridHangs(m: PeakMinutes, from: number, to: number): boolean {
  const still = (a: Float32Array): boolean => {
    for (let i = from; i <= to; i++) if (a[i] !== a[from]) return false;
    return true;
  };
  return (
    to - from + 1 >= 3 &&
    still(m.grid) &&
    (m.grid[from] !== 0 || m.battery.every(still))
  );
}

export function findPeaks(m: PeakMinutes): Peak[] {
  const u = unexplained(m);
  const out: Peak[] = [];
  let from = -1;
  for (let i = 0; i <= u.length; i++) {
    if (i < u.length && u[i]! >= PEAK_MIN_W) {
      if (from < 0) from = i;
      continue;
    }
    if (from < 0) continue;
    const a = from;
    const n = i - a;
    from = -1;
    if (n < PEAK_MIN_MINUTES) continue;
    let sum = 0;
    let late = 0;
    for (let k = a; k < i; k++) {
      sum += u[k]!;
      if (latePlug(m, k, u[k]!)) late += 1;
    }
    // More than half of it is a plug that reports late: not unknown.
    if (late * 2 > n || batteryStep(m, a, i - 1, sum / n)) continue;
    if (gridHangs(m, a, i - 1)) continue;
    out.push({
      t: m.startS + a * MINUTE_S,
      minutes: n,
      w: Math.round(sum / n),
      kwh: Math.round(sum / 60) / 1000,
    });
  }
  return out;
}

// --- the minutes of one day from the database ---------------------------

export interface PeakIds {
  grid: number;
  pv: readonly number[];
  /** Their energy meters, for a hanging reading; undefined = not recorded. */
  pvMeter: ReadonlyArray<number | undefined>;
  battery: readonly number[];
  plugs: readonly number[];
}

/**
 * The quarters in which the house can have drawn `PEAK_MIN_W`, with the one
 * before and after (late plugs, solar steps): the raw rows of the others
 * are not read.
 */
function busyQuarters(
  rows: readonly Aggregate[],
  ids: PeakIds,
  startS: number,
  endS: number
): number[] {
  const bat = new Set(ids.battery);
  const top = new Map<number, number>();
  for (const a of rows) {
    if (a.n <= 0 || a.max === null || a.min === null) continue;
    top.set(
      a.ts,
      (top.get(a.ts) ?? 0) + (bat.has(a.signalId) ? -a.min : a.max)
    );
  }
  const out = new Set<number>();
  for (const [q, w] of top) {
    if (w < PEAK_MIN_W) continue;
    for (const t of [q - QUARTER_S, q, q + QUARTER_S]) {
      if (t >= startS && t < endS) out.add(t);
    }
  }
  return [...out].sort((a, b) => a - b);
}

/**
 * The minutes of the local day [startS, endS), or null without a meter.
 * 0.7.2: `only`: of these quarters, for the runs of one plug.
 */
export function readPeakMinutes(
  storage: Pick<Storage, 'readAggregatesFor' | 'readMinutes' | 'readRaw'>,
  ids: PeakIds,
  startS: number,
  endS: number,
  dark?: (startS: number, endS: number) => boolean,
  only?: ReadonlySet<number>
): PeakMinutes | null {
  const rows = storage.readAggregatesFor(
    'quarter',
    [ids.grid, ...ids.battery, ...ids.pv],
    startS,
    endS
  );
  if (!rows.some(a => a.signalId === ids.grid && a.n > 0)) return null;
  const hanging = ids.pv.map((id, i) => {
    const meter = ids.pvMeter[i];
    if (meter === undefined) return new Set<number>();
    const both = storage.readAggregatesFor(
      'quarter',
      [id, meter],
      startS - HANG_WINDOW_Q * QUARTER_S, // a hang shows after an hour
      endS
    );
    const found = hangingQuarters(
      both.filter(a => a.signalId === id),
      both.filter(a => a.signalId === meter)
    );
    // It is recognised after an hour; afterwards that hour hung as well.
    return new Set(
      [...found].flatMap(q =>
        Array.from({ length: HANG_WINDOW_Q }, (_, k) => q - k * QUARTER_S)
      )
    );
  });
  const zero = pvGuard(hanging, dark);
  const length = Math.round((endS - startS) / MINUTE_S);
  const signals = [ids.grid, ...ids.battery, ...ids.pv, ...ids.plugs];
  const at = new Map(signals.map((id, k) => [id, k]));
  const series = signals.map(() => new Float32Array(length).fill(NaN));
  const firstPv = 1 + ids.battery.length;
  const last = new Float32Array(signals.length);
  for (const q of busyQuarters(rows, ids, startS, endS)) {
    if (only?.has(q) === false) continue;
    const noSun = ids.pv.map((_, i) => zero(i, q));
    // Every quarter starts with a value of each signal (recorder.ts).
    last.fill(NaN);
    const raw = storage.readRaw(q, q + QUARTER_S);
    let r = 0;
    for (const { ts } of storage.readMinutes(q, q + QUARTER_S)) {
      for (; r < raw.length && raw[r]!.ts <= ts; r++) {
        const k = at.get(raw[r]!.signalId);
        if (k !== undefined) last[k] = raw[r]!.value ?? NaN;
      }
      const i = Math.round((ts - startS) / MINUTE_S);
      for (const [k, s] of series.entries()) {
        s[i] = noSun[k - firstPv] === true ? 0 : last[k]!;
      }
    }
  }
  return {
    startS,
    grid: series[0]!,
    battery: series.slice(1, firstPv),
    pv: series.slice(firstPv, firstPv + ids.pv.length),
    plugs: series.slice(firstPv + ids.pv.length),
  };
}

/**
 * 0.6.4: the quarters read at most for the runs of one plug: a day of
 * heating. A plug that is on longer than that is no kettle.
 */
const MAX_RUN_QUARTERS = 96;

/**
 * 0.6.4: the runs of one plug in [fromS, toS), as peaks are counted: at least
 * two minutes in a row with 800 W or more. Only the quarters in which it drew
 * that much are read, and only the first of them (`MAX_RUN_QUARTERS`). A
 * run still on at the last minute read is left out: its length is not known.
 */
export function plugRuns(
  storage: Pick<Storage, 'readAggregatesFor' | 'readMinutes' | 'readRaw'>,
  signalId: number,
  fromS: number,
  toS: number
): PeakSize[] {
  const out: PeakSize[] = [];
  let run: number[] = [];
  let last = 0;
  const end = (): void => {
    if (run.length >= PEAK_MIN_MINUTES) {
      const w = run.reduce((s, x) => s + x, 0) / run.length;
      out.push({ w: Math.round(w), minutes: run.length });
    }
    run = [];
  };
  const busy = storage
    .readAggregatesFor('quarter', [signalId], fromS - QUARTER_S, toS)
    .filter(a => a.n > 0 && (a.max ?? 0) >= PEAK_MIN_W)
    .slice(0, MAX_RUN_QUARTERS);
  for (const { ts: q } of busy) {
    // Every quarter starts with a value of each signal (recorder.ts).
    let w = NaN;
    const raw = storage
      .readRaw(q, q + QUARTER_S)
      .filter(r => r.signalId === signalId);
    let r = 0;
    for (const { ts } of storage.readMinutes(q, q + QUARTER_S)) {
      for (; r < raw.length && raw[r]!.ts <= ts; r++) w = raw[r]!.value ?? NaN;
      // A quarter or a minute that was not read ends it as well.
      if (ts - last > 1.5 * MINUTE_S) end();
      last = ts;
      if (w >= PEAK_MIN_W) run.push(w);
      else end();
    }
  }
  return out;
}

/**
 * 0.7.2: the quarters in which one plug drew `PEAK_MIN_W`, in [fromS, toS):
 * the last of them (`MAX_RUN_QUARTERS`), oldest first.
 */
const heavyQuarters = (
  storage: Pick<Storage, 'readAggregatesFor'>,
  signalId: number,
  fromS: number,
  toS: number
): number[] =>
  storage
    .readAggregatesFor('quarter', [signalId], fromS, toS)
    .filter(a => a.n > 0 && (a.max ?? 0) >= PEAK_MIN_W)
    .slice(-MAX_RUN_QUARTERS)
    .map(a => a.ts);

/**
 * 0.7.2: the peaks the smart meter saw while one plug ran: what `findPeaks`
 * makes of those days without that plug, as far as at least half of it is the
 * plug's own. So a device looks before its plug stopped as it does after,
 * also when the plug reads more than the meter. Only these quarters are read
 * (`heavyQuarters`), with the one before and after.
 */
export function seenPeaks(
  storage: Pick<Storage, 'readAggregatesFor' | 'readMinutes' | 'readRaw'>,
  ids: PeakIds,
  signalId: number,
  quarters: readonly number[],
  timeZone: string,
  dark?: (startS: number, endS: number) => boolean
): Peak[] {
  const only = new Set(
    quarters.flatMap(q => [q - QUARTER_S, q, q + QUARTER_S])
  );
  const plugs = [...ids.plugs.filter(id => id !== signalId), signalId];
  const days = new Set(quarters.map(q => localDayStart(q, timeZone)));
  return [...days].flatMap(startS => {
    const endS = nextLocalDayStart(startS, timeZone);
    const all = { ...ids, plugs };
    const m = readPeakMinutes(storage, all, startS, endS, dark, only);
    if (m === null) return [];
    const own = m.plugs.at(-1)!;
    return findPeaks({ ...m, plugs: m.plugs.slice(0, -1) }).filter(p => {
      const at = Math.round((p.t - startS) / MINUTE_S);
      const w = own
        .slice(at, at + p.minutes)
        .reduce((s, x) => s + (Number.isNaN(x) ? 0 : x), 0);
      return w * 2 >= p.w * p.minutes;
    });
  });
}

// --- one day per run, kept in the context table --------------------------

interface PeakDay {
  v: number;
  date: string;
  /** [start, minutes, W, kWh] */
  p: Array<[number, number, number, number]>;
}

function keptPeakDays(
  storage: Storage,
  fromS: number,
  toS: number
): Map<string, PeakDay> {
  const out = new Map<string, PeakDay>();
  for (const row of storage.readContextFor(
    [PEAK_SOURCE],
    fromS,
    toS,
    PEAK_KEY
  )) {
    try {
      const d = JSON.parse(row.value ?? '') as PeakDay;
      if (d?.v === PEAK_VERSION && typeof d.date === 'string') {
        if (Array.isArray(d.p)) out.set(d.date, d);
      }
    } catch {
      // a damaged row: the day is looked at again
    }
  }
  return out;
}

const peaksOf = (d: PeakDay): Peak[] =>
  d.p.map(([t, minutes, w, kwh]) => ({ t, minutes, w, kwh }));

/** The kept peaks per local date, for the days starting in [fromS, toS). */
export function keptPeaks(
  storage: Storage,
  fromS: number,
  toS: number
): Map<string, Peak[]> {
  return new Map(
    [...keptPeakDays(storage, fromS, toS)].map(([date, d]) => [
      date,
      peaksOf(d),
    ])
  );
}

/** The same with the span of each day, for what is asked about them. */
function peakSpans(
  storage: Storage,
  fromS: number,
  toS: number,
  timeZone: string
): PeakSpan[] {
  return [...keptPeakDays(storage, fromS, toS)].flatMap(([date, d]) => {
    const startS = localDateStart(date, timeZone);
    if (startS === null) return [];
    const endS = nextLocalDayStart(startS, timeZone);
    return { startS, endS, peaks: peaksOf(d) };
  });
}

/** The signals of these meters, or null as long as one is not recorded. */
function peakIds(
  storage: Pick<Storage, 'listSignals'>,
  keys: Pick<LearnKeys, 'gridPower' | 'pvAc' | 'batteryAc'>,
  plugs: readonly number[]
): PeakIds | null {
  const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const grid = keys.gridPower === null ? undefined : byKey.get(keys.gridPower);
  const pv = keys.pvAc.map(k => byKey.get(k));
  const battery = keys.batteryAc.map(k => byKey.get(k));
  const whole = (xs: Array<number | undefined>): xs is number[] =>
    xs.every(x => x !== undefined);
  if (grid === undefined || !whole(pv) || !whole(battery)) return null;
  const pvMeter = keys.pvAc.map(k => byKey.get(meterKeyOf(k)));
  return { grid, pv, pvMeter, battery, plugs };
}

/** Start of the first day looked at: yesterday and the days before it. */
const firstDay = (today: string): string => addDays(today, -PEAK_DAYS);

/**
 * Looks at the newest day that was not looked at yet: one day per call.
 * Returns its date, or null when there is nothing (more) to do today.
 */
export function fillPeakDay(
  storage: Storage,
  keys: Pick<LearnKeys, 'gridPower' | 'pvAc' | 'batteryAc'>,
  plugIds: readonly number[],
  nowS: number,
  timeZone: string,
  dark?: (startS: number, endS: number) => boolean
): string | null {
  const ids = peakIds(storage, keys, plugIds);
  if (ids === null) return null;
  const today = localDate(nowS, timeZone);
  const todayS = localDayStart(nowS, timeZone);
  const first = firstDay(today);
  const kept = keptPeakDays(
    storage,
    localDateStart(first, timeZone) ?? todayS - PEAK_DAYS * 86_400,
    todayS
  );
  for (let date = addDays(today, -1); date >= first; date = addDays(date, -1)) {
    const startS = kept.has(date) ? null : localDateStart(date, timeZone);
    if (startS === null) continue;
    const endS = nextLocalDayStart(startS, timeZone);
    // Not installed yet, switched off all day, or older than the minutes.
    const minute = storage.firstMinuteFrom(startS);
    if (minute === null || minute >= endS) continue;
    const m = readPeakMinutes(storage, ids, startS, endS, dark);
    if (m === null) continue;
    const day: PeakDay = {
      v: PEAK_VERSION,
      date,
      p: findPeaks(m)
        .slice(0, MAX_PER_DAY)
        .map(x => [x.t, x.minutes, x.w, x.kwh]),
    };
    storage.writeContext([
      {
        ts: startS,
        source: PEAK_SOURCE,
        key: PEAK_KEY,
        value: JSON.stringify(day),
      },
    ]);
    return date;
  }
  return null;
}

// --- for the page --------------------------------------------------------

export interface PeakGroup {
  /** Rounded to 50 W. */
  w: number;
  minFrom: number;
  minTo: number;
  n: number;
  kwh: number;
  /** The one or two usual hours (0–23), or none when it varies. */
  hours: number[];
  /** The peak all of them are alike: what a name for this group is kept with. */
  ref: PeakSize;
}

/** The peaks of one name the user gave; `n` 0 = none in these days. */
export interface NamedPeaks extends PeakName {
  n: number;
  kwh: number;
  /** Their mean power, rounded to 50 W. */
  meanW: number;
}

export interface PeakView {
  /** The days looked at: how many, the first and the last. */
  days: number;
  from: string;
  to: string;
  n: number;
  kwh: number;
  /** The names the user gave, the most kWh first. */
  named: NamedPeaks[];
  /** The peaks without a name, alike ones together. */
  groups: PeakGroup[];
  /** Peaks that are in none of the groups shown and have no name. */
  other: number;
  /** The newest peaks, newest first. */
  last: Array<Peak & { name?: string }>;
  /** 0.6.4: one question: is that plug the same device? */
  ask?: PeakQuestion;
  /** 0.7.2: or: is this the device of a plug that measures nothing now? */
  lost?: LostQuestion;
}

const MAX_GROUPS = 5;
const MAX_LAST = 6;
/** The groups with the most peaks; after these the rest is loose ends. */
const MAX_ROUNDS = 10;

/** Mean power, rounded to 50 W. */
const meanW = (peaks: readonly Peak[]): number =>
  Math.round(
    peaks.reduce((s, p) => s + p.w * p.minutes, 0) /
      peaks.reduce((s, p) => s + p.minutes, 0) /
      50
  ) * 50;
const totalKwh = (peaks: readonly Peak[]): number =>
  Math.round(peaks.reduce((s, p) => s + p.kwh, 0) * 100) / 100;

/**
 * Peaks of about the same power and length belong together: each time the
 * peak with the most others like it starts a group.
 */
export function groupPeaks(
  peaks: readonly Peak[],
  timeZone: string
): PeakGroup[] {
  return likeGroups(peaks, MAX_ROUNDS)
    .map(({ ref, list }) => ({
      w: meanW(list),
      minFrom: Math.min(...list.map(p => p.minutes)),
      minTo: Math.max(...list.map(p => p.minutes)),
      n: list.length,
      kwh: totalKwh(list),
      hours: usualHours(list, timeZone),
      ref: { w: ref.w, minutes: ref.minutes },
    }))
    .sort((a, b) => b.kwh - a.kwh);
}

/** What the kept days show, for the card on tab Apparaten; null = none yet. */
export function peakView(
  storage: Storage,
  nowS: number,
  timeZone: string,
  rows: readonly PeakName[] = []
): PeakView | null {
  const names = rows.filter(n => n.not === undefined);
  const first = firstDay(localDate(nowS, timeZone));
  const fromS = localDateStart(first, timeZone);
  if (fromS === null) return null;
  const kept = [...keptPeakDays(storage, fromS, nowS).values()].sort((a, b) =>
    a.date < b.date ? -1 : 1
  );
  if (kept.length === 0) return null;
  const peaks = kept.flatMap(peaksOf);
  // First the names, then the groups of what is left.
  const byName = new Map<PeakName, Peak[]>(names.map(n => [n, []]));
  const nameless: Peak[] = [];
  for (const p of peaks) {
    const n = nameOf(p, names);
    (n === null ? nameless : byName.get(n)!).push(p);
  }
  const shown = groupPeaks(nameless, timeZone).slice(0, MAX_GROUPS);
  return {
    days: kept.length,
    from: kept[0]!.date,
    to: kept[kept.length - 1]!.date,
    n: peaks.length,
    kwh: totalKwh(peaks),
    named: [...byName]
      .map(([n, ps]) => ({
        ...n,
        n: ps.length,
        kwh: totalKwh(ps),
        meanW: ps.length > 0 ? meanW(ps) : Math.round(n.w / 50) * 50,
      }))
      .sort((a, b) => b.kwh - a.kwh),
    groups: shown,
    other: nameless.length - shown.reduce((s, g) => s + g.n, 0),
    last: [...peaks]
      .sort((a, b) => b.t - a.t)
      .slice(0, MAX_LAST)
      .map(p => {
        const n = nameOf(p, names);
        return n === null ? p : { ...p, name: n.name };
      }),
  };
}

/** 0.7.2: so many quarters of a plug per plan run, and then its whole day. */
const RUN_QUARTERS = 8;
/** 0.7.2: a plug that is back shows it within so many days. */
const BACK_DAYS = 3;

/** Keeps what the plan run and the page need: one day per run, one view. */
export class UnknownPeaks {
  /** Nothing more to do until this local date is over. */
  private done: string | null = null;
  private cache: { key: string; view: PeakView | null } | null = null;
  /** 0.6.4: what may be asked, worked out on this local date. */
  private asks: { date: string; list: PeakQuestion[] } | null = null;
  /** 0.7.2: the plugs that stopped: still to read, read, and what is asked. */
  private lost: {
    date: string;
    todo: Array<{ plug: SilentPlug; quarters: number[]; seen: PeakAt[] }>;
    ready: LostPlug[];
    list: LostQuestion[];
  } | null = null;

  /**
   * Called on every plan run; does one day, or nothing. Returns the date of
   * that day, or null.
   */
  step(
    storage: Storage,
    keys: Pick<LearnKeys, 'gridPower' | 'pvAc' | 'batteryAc'>,
    plugIds: readonly number[],
    nowS: number,
    timeZone: string,
    dark?: (startS: number, endS: number) => boolean
  ): string | null {
    const today = localDate(nowS, timeZone);
    if (this.done === today) return null;
    // Wait for the last quarter of yesterday.
    const until = Number(storage.getMeta(META.quarterNext) ?? 0);
    if (!(until >= localDayStart(nowS, timeZone))) return null;
    this.done = today; // also when it fails: tomorrow again
    const day = fillPeakDay(storage, keys, plugIds, nowS, timeZone, dark);
    if (day !== null) {
      this.done = null; // an older day on the next run
      this.cache = null;
    }
    return day;
  }

  /**
   * 0.6.4: once a day, when all days are looked at: which new plugs may be on
   * a device with a name (`explainedPeaks`). Reads only.
   */
  explain(
    storage: Storage,
    names: readonly PeakName[],
    plugs: ReadonlyArray<{ id: string; name: string; signalId: number }>,
    nowS: number,
    timeZone: string
  ): void {
    const today = localDate(nowS, timeZone);
    if (this.done !== today || this.asks?.date === today) return;
    this.asks = { date: today, list: [] }; // also when it fails: tomorrow again
    if (names.length === 0) return;
    const since = nowS - NEW_PLUG_DAYS * 86_400;
    const firstS = new Map(storage.listSignals().map(s => [s.id, s.firstSeen]));
    const fresh = plugs.flatMap(p => {
      const first = firstS.get(p.signalId) ?? 0;
      if (first < since) return [];
      let runs: PeakSize[] | null = null;
      return {
        id: p.id,
        name: p.name,
        firstS: first,
        runs: () => (runs ??= plugRuns(storage, p.signalId, first, nowS)),
      };
    });
    if (fresh.length === 0) return;
    const days = peakSpans(
      storage,
      since - (BEFORE_DAYS + 1) * 86_400,
      nowS,
      timeZone
    );
    this.asks.list = explainedPeaks(names, days, fresh, nowS);
  }

  /**
   * 0.7.2: once a day, when all days are looked at: which plugs measure
   * nothing any more while their device goes on as a peak (`lost-plugs.ts`).
   * `plugs`: those that may be asked about; `plugIds`: all that count, as in
   * `step`. Per plan run no more is read than for one day (`RUN_QUARTERS`).
   * Returns the names as they are from now on when a plug measures the device
   * of one of them again, else null. Reads only.
   */
  missing(
    storage: Storage,
    keys: Pick<LearnKeys, 'gridPower' | 'pvAc' | 'batteryAc'>,
    names: readonly PeakName[],
    plugs: readonly PlugRef[],
    plugIds: readonly number[],
    nowS: number,
    timeZone: string,
    dark?: (startS: number, endS: number) => boolean
  ): PeakName[] | null {
    const today = localDate(nowS, timeZone);
    if (this.done !== today) return null;
    const fresh = this.lost?.date !== today;
    if (!fresh && this.lost!.todo.length === 0) {
      // A plug that measures a device again today is no question any more.
      const { list, ready } = this.lost!;
      const from = localDayStart(nowS, timeZone);
      this.lost!.list = list.filter(q => {
        const { signalId } = ready.find(p => p.id === q.plug)!;
        return !measuresAgain(storage, signalId, from, nowS);
      });
      return null;
    }
    const old = this.lost?.ready ?? [];
    if (fresh) this.lost = { date: today, todo: [], ready: [], list: [] };
    const work = this.lost!; // also when it fails: tomorrow again
    const ids = peakIds(storage, keys, plugIds);
    if (ids === null) return null;
    const read = (signalId: number, quarters: readonly number[]): Peak[] =>
      seenPeaks(storage, ids, signalId, quarters, timeZone, dark);
    const first = nowS - (LOST_DAYS + SEEN_DAYS + 1) * 86_400;
    const days = (): PeakSpan[] => peakSpans(storage, first, nowS, timeZone);
    if (fresh) {
      // Not once more after "Ja": its device has a name by now.
      const mine = (p: PlugRef): boolean =>
        names.some(n => n.lost === p.id && isOpen(n));
      const ask = plugs.filter(p => !mine(p));
      // Nor when too little is left over since it stopped: a machine that is
      // not used for a week is silent as well.
      const loose = days()
        .flatMap(d => d.peaks)
        .filter(p => nameOf(p, names) === null);
      const silent = silentPlugs(storage, ask, nowS).filter(plug =>
        enoughUses(
          loose.filter(p => p.t >= plug.lostS),
          timeZone
        )
      );
      work.todo = silent.map(plug => {
        // What it did before it stopped does not change any more.
        const { signalId, lostS } = plug;
        const was = old.find(p => p.id === plug.id && p.lostS === lostS);
        const from = lostS - SEEN_DAYS * 86_400;
        return was !== undefined
          ? { plug, quarters: [], seen: [...was.seen] }
          : {
              plug,
              quarters: heavyQuarters(storage, signalId, from, lostS),
              seen: [],
            };
      });
      return endedNames(names, (id, fromS) => {
        const signalId = plugs.find(p => p.id === id)?.signalId;
        if (signalId === undefined) return [];
        const since = Math.max(fromS, nowS - BACK_DAYS * 86_400);
        const quarters = heavyQuarters(storage, signalId, since, nowS);
        return read(signalId, quarters.slice(0, RUN_QUARTERS));
      });
    }
    const { plug, quarters, seen } = work.todo[0]!;
    const some: number[] = [];
    while (quarters.length > 0 && some.length < RUN_QUARTERS) {
      const day = localDayStart(quarters.at(-1)!, timeZone);
      while (quarters.length > 0 && quarters.at(-1)! >= day) {
        some.push(quarters.pop()!);
      }
    }
    seen.push(...read(plug.signalId, some));
    if (quarters.length > 0) return null;
    work.ready.push({ ...plug, seen });
    work.todo.shift();
    if (work.todo.length > 0) return null;
    work.list = lostQuestions(names, days(), work.ready, nowS, timeZone);
    return null;
  }

  /** 0.6.4: a plug has another id now: work the question out again. */
  askAgain(): void {
    this.asks = null;
    this.lost = null;
  }

  view(
    storage: Storage,
    nowS: number,
    timeZone: string,
    names: readonly PeakName[] = []
  ): PeakView | null {
    const key = `${localDate(nowS, timeZone)} ${JSON.stringify(names)}`;
    if (this.cache?.key !== key) {
      this.cache = { key, view: peakView(storage, nowS, timeZone, names) };
    }
    const { view } = this.cache;
    // One at a time; not the ones answered since they were worked out.
    const ask = this.asks?.list.find(q => mayAsk(names, q));
    if (view === null || ask !== undefined) return view && { ...view, ask };
    const lost = this.lost?.list.find(q => mayAskLost(names, q));
    return lost === undefined ? view : { ...view, lost };
  }
}
