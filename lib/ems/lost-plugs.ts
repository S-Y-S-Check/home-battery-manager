import { localDate, QUARTER_S } from '../db/time';
import type { Aggregate, Storage } from '../db/types';
import {
  alike,
  distance,
  isOpen,
  likeGroups,
  nameOf,
  type PeakAt,
  type PeakName,
  type PeakSize,
  type PeakSpan,
  usualHours,
} from './peak-names';
import { localTime } from './planner';

/**
 * 0.7.2 (owner, 26-12: "stel dat er een stekker tussenuit is gehaald, dan zou
 * er toch een suggestie komen om een mogelijk device een naam te geven, mits
 * er genoeg data daarvoor is"): a plug that measures nothing any more, and
 * after it peaks without a plug that look like what it measured. Then the
 * page asks whether that is the same device. `peak-names.ts` has the other
 * way round: a new plug on a peak with a name.
 *
 * What the device looks like comes from the smart meter, not from the plug:
 * the peaks the meter shows while that plug ran (`seenPeaks`). In the exports
 * of December 2026 two plugs read 9 and 14 % more than the smart meter, so
 * compared with its own watts a dishwasher was not like itself.
 *
 * The limits come from those exports (17 days, four plugs that reach 800 W,
 * each pulled out on every day) and from two sets of made-up houses with 17
 * and 22 kinds of devices: the right question after three uses on three days,
 * a wrong one in 0.1 to 0.3 % of the cases when the device went along with its
 * plug, and in 1 to 2 % when another one came into use around that time. What
 * is left are devices that are alike.
 * A device under 800 W, one that is never on for two minutes, one that is
 * different every time (a hob) and one with a double in the house that never
 * had a plug are not recognised. When in doubt nothing: nobody misses a
 * question.
 *
 * Asks only. The plan, the guard and the group do not use these names, and
 * for them the plug counts 0 W, as before. Pure, apart from reading.
 */

const DAY_S = 86_400;
/** Asked at most this long after the plug stopped. */
export const LOST_DAYS = 56;
/** What a plug measured is looked at this far back. */
export const SEEN_DAYS = 28;
/** Uses on so many days: of the plug before, and of the peaks since. */
const MIN_USES = 3;
/** Peaks with less than this between them are one use: a program, a meal. */
const USE_GAP_S = 2 * 3600;
/** Peaks alike there were before as well: at most this part of now. */
const BEFORE_PART = 1 / 5;
/** So near, on average, must the power be. */
const NEAR_W = 0.05;
/** … and the kWh of one use: at most so many times as much, or as little. */
const NEAR_KWH = 1.6;
/** Two of three uses begin within this many hours of one before. */
const NEAR_HOURS = 2;
const HOURS_PART = 2 / 3;
/** Uses per day: at most so many times as often as before, or as seldom. */
const NEAR_OFTEN = 3;
/** At rest, or nothing in it (W). */
const QUIET_W = 2;
/** What only rests must be silent longer than it ever was, by this much. */
const LONGER = 1.5;
/** Draws this much (W) now and then: else it is never a peak. */
const HEAVY_W = 800;
/** A device has a look of at most so many sizes; more is a hob. */
const MAX_SIZES = 4;

/** A recorded plug that counts in the use of the house. */
export interface PlugRef {
  id: string;
  name: string;
  signalId: number;
}

/** A plug that measures nothing any more. */
export interface SilentPlug extends PlugRef {
  /** Its last value of a device (epoch s, end of that quarter). */
  lostS: number;
  /** Homey still gives a number: 0 W, or the same one all the time. */
  still: boolean;
  /** Since when it is recorded (epoch s): before that it had no plug. */
  firstS: number;
}

export interface LostPlug extends SilentPlug {
  /** What the smart meter saw while it ran, before `lostS`. */
  seen: readonly PeakAt[];
}

/** "Is that the same device?", for the page. */
export interface LostQuestion {
  /** The plug: device id and name. */
  plug: string;
  plugName: string;
  /** Its last value: from here on the peaks get its name (epoch s). */
  since: number;
  /** What a name for them is kept with: one peak per size. */
  sizes: PeakSize[];
  /** The same sizes in words, the most kWh first; W rounded to 50. */
  looks: Array<{ w: number; minFrom: number; minTo: number }>;
  /** The peaks since: how many, on how many days. */
  n: number;
  days: number;
  /** Their usual hours, as far as they were those of the plug as well. */
  hours: number[];
  /** It is still in Homey, but the user does not have it recorded any more. */
  off?: true;
  /** It is still in Homey, but the user does not share it with this app. */
  hidden?: true;
}

const mean = (xs: readonly number[]): number =>
  xs.reduce((s, x) => s + x, 0) / xs.length;
const median = (xs: readonly number[]): number => {
  const a = [...xs].sort((x, y) => x - y);
  return (a[(a.length - 1) >> 1]! + a[a.length >> 1]!) / 2;
};
const endOf = (p: PeakAt): number => p.t + p.minutes * 60;

/** The peaks by use, oldest first. */
function uses(peaks: readonly PeakAt[]): PeakAt[][] {
  const out: PeakAt[][] = [];
  for (const p of [...peaks].sort((a, b) => a.t - b.t)) {
    const last = out.at(-1);
    if (last && p.t - endOf(last.at(-1)!) < USE_GAP_S) last.push(p);
    else out.push([p]);
  }
  return out;
}

/** Three uses on three days: before that nothing is said of a device. */
export const enoughUses = (
  peaks: readonly PeakAt[],
  timeZone: string
): boolean =>
  uses(peaks).length >= MIN_USES &&
  new Set(peaks.map(p => localDate(p.t, timeZone))).size >= MIN_USES;

/** The hour of the day a use begins, 0–24. */
const hourOf = (use: readonly PeakAt[], timeZone: string): number => {
  const { hm } = localTime(use[0]!.t * 1000, timeZone);
  return Number(hm.slice(0, 2)) + Number(hm.slice(3, 5)) / 60;
};
const hoursApart = (a: number, b: number): number =>
  Math.min(Math.abs(a - b), 24 - Math.abs(a - b));

/** This pair may be asked: not answered, and the peaks have no name. */
export const mayAskLost = (
  names: readonly PeakName[],
  q: Pick<LostQuestion, 'plug' | 'sizes'>
): boolean =>
  !names.some(n => n.lost === q.plug && isOpen(n)) &&
  !names.some(
    n => n.not === q.plug && q.sizes.some(s => alike(n, s) || alike(s, n))
  ) &&
  q.sizes.some(s => nameOf(s, names) === null);

/**
 * The plugs of which the device seems to go on without them, the most peaks
 * first. `days`: every day that was looked at, with the peaks no plug
 * explains. Each limit by name above; what they let through is in the tests.
 */
export function lostQuestions(
  names: readonly PeakName[],
  days: readonly PeakSpan[],
  plugs: readonly LostPlug[],
  nowS: number,
  timeZone: string
): LostQuestion[] {
  const enough = (peaks: readonly PeakAt[]): boolean =>
    enoughUses(peaks, timeZone);
  // Only the time that was looked at counts, not the days the app was off.
  const looked = (a: number, b: number): number =>
    days.reduce(
      (s, d) => s + Math.max(0, Math.min(d.endS, b) - Math.max(d.startS, a)),
      0
    );
  const loose = days
    .flatMap(d => d.peaks)
    .filter(p => nameOf(p, names) === null);

  // What each plug looked like: the sizes that came back use after use.
  const looks = plugs.flatMap(plug => {
    const { lostS, still } = plug;
    if (nowS - lostS < DAY_S || nowS - lostS > LOST_DAYS * DAY_S) return [];
    // Before it had its plug the device was a peak as well.
    const from = Math.max(lostS - SEEN_DAYS * DAY_S, plug.firstS);
    const seen = plug.seen.filter(p => p.t >= from && p.t < lostS);
    if (!enough(seen)) return [];
    const all = uses(seen);
    if (still) {
      const pause = Math.max(
        ...all.slice(1).map((u, i) => u[0]!.t - endOf(all[i]!.at(-1)!))
      );
      if (nowS - lostS < LONGER * pause) return [];
    }
    const sizes = likeGroups(seen, MAX_SIZES).filter(g => enough(g.list));
    const known = all.filter(u =>
      u.some(p => sizes.some(g => alike(g.ref, p)))
    );
    // Something else almost every time (a hob, a power strip): no look.
    if (known.length * 2 < all.length) return [];
    return [{ plug, from, seen, all, sizes }];
  });

  /** The size of a plug a peak is most like, of all plugs that stopped. */
  const sizeOf = (p: PeakAt): object | null => {
    let best: object | null = null;
    let least = Infinity;
    for (const { plug, sizes } of looks) {
      if (p.t < plug.lostS) continue;
      for (const g of sizes) {
        const off = distance(g.ref, p);
        if (alike(g.ref, p) && off < least) {
          least = off;
          best = g;
        }
      }
    }
    return best;
  };
  const since = nowS - SEEN_DAYS * DAY_S;
  const after = loose
    .filter(p => p.t >= since)
    .map(p => ({ p, size: sizeOf(p) }));

  const out: LostQuestion[] = [];
  for (const { plug, from, seen, all, sizes } of looks) {
    const { lostS } = plug;
    const beforeS = looked(from, lostS);
    const afterS = looked(Math.max(lostS, since), nowS);
    if (beforeS <= 0 || afterS <= 0) continue;
    const back: Array<{ g: (typeof sizes)[number]; now: PeakAt[] }> = [];
    let missing = false;
    for (const g of sizes) {
      const like = seen.filter(p => alike(g.ref, p));
      const was = uses(
        loose.filter(p => p.t >= from && p.t < lostS && alike(g.ref, p))
      ).length;
      const now = after.filter(a => a.size === g).map(a => a.p);
      if (
        now.length > 0 &&
        was / beforeS <= (BEFORE_PART * uses(now).length) / afterS &&
        Math.abs(mean(now.map(p => p.w)) / mean(like.map(p => p.w)) - 1) <=
          NEAR_W
      ) {
        back.push({ g, now });
      } else if (
        // Half of its uses had it, and nothing else in the house does it.
        uses(like).length * 2 >= all.length &&
        was <= BEFORE_PART * uses(like).length
      ) {
        missing = true;
      }
    }
    const peaks = back.flatMap(b => b.now);
    if (missing || !enough(peaks)) continue;
    const old = uses(seen.filter(p => back.some(b => alike(b.g.ref, p))));
    const now = uses(peaks);
    const kwh = (u: readonly PeakAt[]): number =>
      u.reduce((s, p) => s + p.w * p.minutes, 0);
    const more = median(now.map(kwh)) / median(old.map(kwh));
    if (more > NEAR_KWH || more < 1 / NEAR_KWH) continue;
    const often = now.length / afterS / (old.length / beforeS);
    if (often > NEAR_OFTEN || often < 1 / NEAR_OFTEN) continue;
    const then = old.map(u => hourOf(u, timeZone));
    const near = (h: number, apart: number): boolean =>
      then.some(x => hoursApart(x, h) <= apart);
    if (
      now.filter(u => near(hourOf(u, timeZone), NEAR_HOURS)).length <
      HOURS_PART * now.length
    ) {
      continue;
    }
    const q: LostQuestion = {
      plug: plug.id,
      plugName: plug.name,
      since: lostS,
      sizes: back.map(({ g }) => ({ w: g.ref.w, minutes: g.ref.minutes })),
      looks: back
        .sort((a, b) => kwh(b.now) - kwh(a.now))
        .map(b => ({
          w: Math.round(mean(b.now.map(p => p.w)) / 50) * 50,
          minFrom: Math.min(...b.now.map(p => p.minutes)),
          minTo: Math.max(...b.now.map(p => p.minutes)),
        })),
      n: peaks.length,
      days: new Set(peaks.map(p => localDate(p.t, timeZone))).size,
      hours: usualHours(
        now.map(u => u[0]!),
        timeZone
      ).filter(h => near(h, 1)),
    };
    if (mayAskLost(names, q)) out.push(q);
  }
  return out.sort((a, b) => b.n - a.n);
}

/**
 * The names of a lost plug that end, because that plug measures the device
 * again: at its first run that is like it, and last in the list, as when the
 * user says so of a new plug (0.6.4). Null: nothing changes.
 */
export function endedNames(
  names: readonly PeakName[],
  /** What the smart meter saw while this plug ran, since then. */
  seen: (plug: string, fromS: number) => readonly PeakAt[]
): PeakName[] | null {
  const ends = new Map<PeakName, number>();
  for (const n of names) {
    const { lost, from } = n;
    if (!isOpen(n) || lost === undefined || from === undefined) continue;
    if (ends.has(n)) continue;
    // Two sizes with one name are one device.
    const same = names.filter(
      x => isOpen(x) && x.lost === lost && x.name === n.name
    );
    const back = seen(lost, from)
      .filter(p => p.t >= from && same.some(x => alike(x, p)))
      .map(p => p.t);
    if (back.length === 0) continue;
    const until = Math.min(...back);
    for (const x of same) ends.set(x, until);
  }
  return ends.size === 0
    ? null
    : [
        ...names.filter(n => !ends.has(n)),
        ...[...ends].map(([n, until]) => ({ ...n, until, plug: n.lost! })),
      ];
}

// --- which plugs are silent, from the summaries --------------------------------

/** Something that varies above 2 W: a device, and a plug that measures it. */
const lives = (a: Aggregate): boolean =>
  a.n > 0 && a.max !== null && a.max > QUIET_W && a.max !== a.min;

/** A plug that was silent until `fromS` measures a device again. */
export const measuresAgain = (
  storage: Pick<Storage, 'readAggregatesFor'>,
  signalId: number,
  fromS: number,
  toS: number
): boolean =>
  storage.readAggregatesFor('quarter', [signalId], fromS, toS).some(lives);

/**
 * The plugs that measured nothing all of yesterday, and drew 800 W or more on
 * a few days before: gone from Homey, unreachable, not recorded any more
 * (no value), or still there with 0 W or the same number all day. Reads a
 * row per day for every plug, and the quarters only of those that remain.
 */
export function silentPlugs(
  storage: Pick<Storage, 'readAggregatesFor' | 'listSignals'>,
  plugs: readonly PlugRef[],
  nowS: number
): SilentPlug[] {
  if (plugs.length === 0) return [];
  const seenS = new Map(storage.listSignals().map(s => [s.id, s.firstSeen]));
  const byPlug = new Map<number, Aggregate[]>(plugs.map(p => [p.signalId, []]));
  for (const a of storage.readAggregatesFor(
    'day',
    [...byPlug.keys()],
    nowS - (LOST_DAYS + SEEN_DAYS + 2) * DAY_S,
    nowS
  )) {
    byPlug.get(a.signalId)!.push(a);
  }
  return plugs.flatMap(plug => {
    const rows = byPlug.get(plug.signalId)!;
    const last = rows.filter(lives).at(-1);
    if (last === undefined || nowS - last.ts > (LOST_DAYS + 1) * DAY_S) {
      return [];
    }
    if (nowS - last.ts < 2 * DAY_S) return []; // today or yesterday
    const heavy = rows.filter(a => a.n > 0 && (a.max ?? 0) >= HEAVY_W);
    if (heavy.length < MIN_USES) return [];
    const quarters = storage.readAggregatesFor(
      'quarter',
      [plug.signalId],
      last.ts,
      nowS
    );
    // A number that stays the same to the end is the last one it gave.
    const newest = quarters.filter(a => a.n > 0).at(-1);
    const end = quarters
      .filter(
        a =>
          a.n > 0 &&
          (a.max ?? 0) > QUIET_W &&
          (a.max !== a.min || a.max !== newest?.last)
      )
      .at(-1);
    if (end === undefined || nowS - end.ts < DAY_S + QUARTER_S) return [];
    // The first day with a value; of that day from its first minute on, when
    // that is known (after "Vervangen door…" it may be of the new plug only).
    const dayS = rows.find(a => a.n > 0)!.ts;
    const seen = seenS.get(plug.signalId) ?? 0;
    return [
      {
        ...plug,
        lostS: end.ts + QUARTER_S,
        still: newest !== undefined && nowS - newest.ts < DAY_S,
        firstS: seen > dayS && seen < dayS + DAY_S ? seen : dayS,
      },
    ];
  });
}
