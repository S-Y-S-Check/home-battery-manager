import { QUARTER_S } from '../db/time';
import { localTime } from './planner';
import type { Peak } from './unknown-peaks';

/**
 * 0.4.29 (owner, 16-12: "die van 1 950 W is de waterkoker"): a name for the
 * peaks no plug explains. The user gives a group on the card a name; the app
 * keeps it with the power and the length of that group. From then on every
 * peak that looks like it belongs to the name, also the older ones.
 *
 * Recognised, not measured: another device of about the same power and
 * length is counted along, and the page says so. Only for the card and "Use
 * per device" (past days); the profile, the plan and the guard of the group
 * do not use it. Pure: no Homey, no I/O.
 *
 * 0.6.4: a new plug may be on that same device: from then on its use is
 * measured and the peaks are gone. When the figures say so the page asks it
 * (`explainedPeaks`), and only the user decides. "Yes" ends the name at the
 * first minute of the plug: the days before keep it, later peaks of that size
 * get no name any more. "No" is kept, so the same pair is not asked again.
 *
 * 0.7.2 (owner, 26-12): and the other way round: a plug measures nothing any
 * more, and its device goes on as a peak (`lost-plugs.ts`). "Yes" gives those
 * peaks the name of the plug from its last value on (`lost`, `from`), so the
 * use of that device goes on in one row. "No" is a row of its own, without a
 * name (`not`).
 */

/** App setting: a list of `PeakName`. */
export const PEAK_NAMES_KEY = 'peakNames';

/** Names that still count; the ended ones come on top. */
export const MAX_PEAK_NAMES = 10;
export const MAX_NAME_LENGTH = 40;
/** Ended names kept: the newest. The peaks are shown for 28 days only. */
export const MAX_ENDED_NAMES = 20;
/** Plugs kept per name the user said no to. */
const MAX_NO = 50;
/** 0.7.2: rows kept that say what a lost plug is not: the last ones. */
export const MAX_NOT = 50;

/** Alike: the power within 12 %, the length at most double or half. */
const LIKE_W = 0.12;

/** Power and length: of one peak, or what a group is recognised by. */
export interface PeakSize {
  w: number;
  minutes: number;
}
/** … of one peak, with its start (epoch s). */
export type PeakAt = PeakSize & { t: number };

export interface PeakName extends PeakSize {
  name: string;
  /** 0.6.4: ended: a plug measures it from here on (epoch s). */
  until?: number;
  /** 0.6.4: that plug (device id). */
  plug?: string;
  /** 0.6.4: plugs (device ids) the user said are another device. */
  no?: string[];
  /** 0.7.2: this plug (device id) measured it before, and stopped. */
  lost?: string;
  /** 0.7.2: its peaks from here on (epoch s): before, that plug measured it. */
  from?: number;
  /**
   * 0.7.2: no name (`name` is empty), but an answer: peaks of this size are
   * not the device of this plug (device id).
   */
  not?: string;
}

export const alike = (a: PeakSize, b: PeakSize): boolean =>
  Math.abs(a.w - b.w) <= LIKE_W * a.w &&
  b.minutes <= 2 * a.minutes &&
  a.minutes <= 2 * b.minutes;

/** Both as a part of what is allowed: 0 = the same, 1 = just alike. */
export const distance = (a: PeakSize, b: PeakSize): number =>
  Math.abs(a.w - b.w) / (LIKE_W * a.w) +
  Math.abs(Math.log2(b.minutes / a.minutes));

/**
 * Peaks that are alike together: each time the peak with the most others like
 * it (`ref`) takes those out. At most `rounds` groups.
 */
export function likeGroups<T extends PeakSize>(
  peaks: readonly T[],
  rounds: number
): Array<{ ref: T; list: T[] }> {
  let left = [...peaks];
  const out: Array<{ ref: T; list: T[] }> = [];
  while (left.length > 0 && out.length < rounds) {
    let list: T[] = [];
    let ref = left[0]!;
    for (const p of left) {
      const like = left.filter(x => alike(p, x));
      if (like.length > list.length) {
        list = like;
        ref = p;
      }
    }
    out.push({ ref, list });
    const used = new Set(list);
    left = left.filter(p => !used.has(p));
  }
  return out;
}

/** The hour it usually starts around, rounded; none when it varies. */
export function usualHours(
  peaks: ReadonlyArray<{ t: number }>,
  timeZone: string
): number[] {
  const n = Array<number>(24).fill(0);
  for (const p of peaks) {
    const hm = localTime(p.t * 1000, timeZone).hm;
    const h = Number(hm.slice(0, 2)) + Number(hm.slice(3, 5)) / 60;
    n[Math.round(h) % 24]! += 1;
  }
  const top = n
    .map((count, hour) => ({ count, hour }))
    .filter(x => x.count > 0)
    .sort((a, b) => b.count - a.count || a.hour - b.hour)
    .slice(0, 2);
  const share = top.reduce((s, x) => s + x.count, 0);
  return share * 2 < peaks.length
    ? []
    : top.map(x => x.hour).sort((a, b) => a - b);
}

/** As a name is stored: Homey also has "Waterkoker " as a device. */
const asName = (x: string): string => x.trim().slice(0, MAX_NAME_LENGTH);

const isId = (x: unknown): x is string => typeof x === 'string' && x !== '';

const isMoment = (x: unknown): x is number =>
  typeof x === 'number' && x > 0 && Number.isFinite(x);

/**
 * What is stored, as far as it is well formed: the names (of those that still
 * count each size once), and what was answered with "No" (0.7.2, `not`).
 */
export function readPeakRows(raw: unknown): PeakName[] {
  if (!Array.isArray(raw)) return [];
  const out: PeakName[] = [];
  for (const x of raw) {
    if (typeof x !== 'object' || x === null) continue;
    const { name, w, minutes, until, plug, no, lost, from, not } = x as Record<
      string,
      unknown
    >;
    if (typeof w !== 'number' || !(w > 0 && w <= 50_000)) continue;
    if (typeof minutes !== 'number' || !(minutes > 0 && minutes <= 1440)) {
      continue;
    }
    if (name === '' && isId(not)) {
      if (out.some(n => n.not === not && n.w === w && n.minutes === minutes)) {
        continue;
      }
      out.push({ name, w, minutes, not });
      continue;
    }
    if (typeof name !== 'string' || name.trim() === '') continue;
    const end = isMoment(until) ? until : undefined;
    if (
      out.some(
        n =>
          n.not === undefined &&
          n.w === w &&
          n.minutes === minutes &&
          n.until === end
      )
    ) {
      continue;
    }
    const open = out.filter(isOpen).length;
    if (end === undefined && open >= MAX_PEAK_NAMES) continue;
    const others = Array.isArray(no)
      ? [...new Set(no.filter(isId))].slice(-MAX_NO)
      : [];
    out.push({
      name: asName(name),
      w,
      minutes,
      ...(end !== undefined ? { until: end } : {}),
      ...(end !== undefined && isId(plug) ? { plug } : {}),
      ...(others.length > 0 ? { no: others } : {}),
      ...(isId(lost) && isMoment(from) ? { lost, from } : {}),
    });
  }
  return keptRows(out);
}

/** A name that still counts: not one that ended, and no "No". */
export const isOpen = (n: { until?: number; not?: string }): boolean =>
  n.until === undefined && n.not === undefined;

/** Of the names that ended, and of what was no, only the newest stay. */
export function keptRows<T extends { until?: number; not?: string }>(
  rows: readonly T[]
): T[] {
  const oldest = rows
    .flatMap(n => n.until ?? [])
    .sort((a, b) => b - a)
    .at(MAX_ENDED_NAMES);
  const more = rows.filter(n => n.not !== undefined).length - MAX_NOT;
  let left = more;
  return rows.filter(n => {
    if (n.not !== undefined) return left-- <= 0;
    return oldest === undefined || n.until === undefined || n.until > oldest;
  });
}

/** Only the names. */
export const readPeakNames = (raw: unknown): PeakName[] =>
  readPeakRows(raw).filter(n => n.not === undefined);

/**
 * The name a peak belongs to: the closest one it is alike, or null. An ended
 * name only for the peaks before its end (without `t`: now). The page puts a
 * name that ends last in the list, so what stands after it was named later:
 * that does not take its old peaks.
 */
export function nameOf(
  peak: PeakSize & { t?: number },
  names: readonly PeakName[]
): PeakName | null {
  let best: PeakName | null = null;
  let least = Infinity;
  let ended = false;
  for (const n of names) {
    if (n.not !== undefined) continue;
    if (n.until === undefined ? ended : (peak.t ?? Infinity) >= n.until) {
      continue;
    }
    // 0.7.2: before `from` a plug measured it: then it was something else.
    if (n.from !== undefined && (peak.t ?? Infinity) < n.from) continue;
    if (!alike(n, peak)) continue;
    if (n.until !== undefined) ended = true;
    const off = distance(n, peak);
    if (off < least) {
      least = off;
      best = n;
    }
  }
  return best;
}

// --- 0.6.4: a new plug that explains a named peak -------------------------

/** Only plugs first recorded this many days ago or less. */
export const NEW_PLUG_DAYS = 28;
/** The peaks before the plug: at least so many in so many days. */
export const BEFORE_DAYS = 14;
const BEFORE_MIN = 3;
/** Since the plug: over at least so many days, at most this part of it. */
const AFTER_MIN_DAYS = 3;
const AFTER_PART = 1 / 5;
/** Runs of the plug itself that are like the peaks. */
const RUNS_MIN = 2;
const DAY_S = 86_400;

/** A day that was looked at, [startS, endS), with the peaks found in it. */
export interface PeakSpan {
  startS: number;
  endS: number;
  peaks: readonly PeakAt[];
}

/** A recorded plug that counts in the use of the house. */
export interface NewPlug {
  id: string;
  name: string;
  /** Its first recorded minute, epoch s. */
  firstS: number;
  /** Its own runs since then; only asked for when the peaks went away. */
  runs: () => readonly PeakSize[];
}

/** "Is that the same device?", for the page. */
export interface PeakQuestion {
  /** The name as the user gave it. */
  name: string;
  /** The plug: device id and name. */
  plug: string;
  plugName: string;
  /** The first recorded minute of the plug: where the name would end. */
  since: number;
  /** Peaks with this name since then; 0 = not seen any more. */
  left: number;
  /** What the plug measured in the runs that are alike. */
  w: number;
  minFrom: number;
  minTo: number;
}

/**
 * This pair may be asked: the name still counts, the user did not say no to
 * the plug for it, and the plug is not another named device already.
 */
export const mayAsk = (
  names: readonly PeakName[],
  q: { name: string; plug: string }
): boolean =>
  names.some(n => n.name === q.name && n.until === undefined) &&
  !names.some(
    n =>
      n.plug === q.plug ||
      (n.name === q.name && n.no?.includes(q.plug) === true)
  );

const mean = (xs: readonly number[]): number =>
  xs.reduce((s, x) => s + x, 0) / xs.length;

/**
 * The new plugs that may be on a device the user gave a name as a peak, the
 * likeliest first: the peaks with that name (nearly) stopped when the plug
 * began, and the plug itself shows the same runs. Two sizes with one name
 * are one device. When in doubt nothing: nobody misses a question.
 */
export function explainedPeaks(
  names: readonly PeakName[],
  days: readonly PeakSpan[],
  plugs: readonly NewPlug[],
  nowS: number
): PeakQuestion[] {
  const sizes = new Map<string, PeakName[]>();
  for (const n of names) {
    if (isOpen(n)) sizes.set(n.name, [...(sizes.get(n.name) ?? []), n]);
  }
  const seen = days.flatMap(d =>
    d.peaks.flatMap(p => {
      const n = nameOf(p, names);
      return n === null || n.until !== undefined
        ? []
        : [{ t: p.t, name: n.name }];
    })
  );
  const out: Array<{ off: number; q: PeakQuestion }> = [];
  for (const plug of plugs) {
    const from = plug.firstS;
    if (nowS - from > NEW_PLUG_DAYS * DAY_S) continue;
    const first = from - BEFORE_DAYS * DAY_S;
    // Only the time that was looked at counts, not the days the app was off.
    const looked = (a: number, b: number): number =>
      days.reduce(
        (s, d) => s + Math.max(0, Math.min(d.endS, b) - Math.max(d.startS, a)),
        0
      );
    const beforeS = looked(first, from);
    const afterS = looked(from, Infinity);
    if (afterS < AFTER_MIN_DAYS * DAY_S) continue;
    for (const [name, like] of sizes) {
      if (!mayAsk(names, { name, plug: plug.id })) continue;
      const mine = seen.filter(p => p.name === name && p.t >= first);
      const left = mine.filter(p => p.t >= from).length;
      const before = mine.length - left;
      if (before < BEFORE_MIN) continue;
      if (left / afterS > (AFTER_PART * before) / beforeS) continue;
      const runs = plug.runs().filter(r => like.some(n => alike(n, r)));
      if (runs.length < RUNS_MIN) continue;
      const minutes = runs.map(r => r.minutes);
      const run = { w: mean(runs.map(r => r.w)), minutes: mean(minutes) };
      out.push({
        off: Math.min(...like.map(n => distance(n, run))),
        q: {
          name,
          plug: plug.id,
          plugName: plug.name,
          since: from,
          left,
          w: Math.round(run.w),
          minFrom: Math.min(...minutes),
          minTo: Math.max(...minutes),
        },
      });
    }
  }
  return out.sort((a, b) => a.off - b.off).map(x => x.q);
}

type Quarters = ReadonlyArray<number | null>;

/** The use of one name on one day, as a row beside the plugs. */
export interface NamedUse {
  id: string;
  name: string;
  /** W per quarter of the day. */
  w: number[];
  peak: true;
  /** 0.7.2: a plug measured it until then (epoch s); recognised since. */
  lost?: number;
  /** 0.7.2: … and from then on that plug measures it again (epoch s). */
  back?: number;
}

const sum = (xs: Quarters): number =>
  xs.reduce<number>((s, x) => s + Math.max(0, x ?? 0), 0);

/**
 * The named peaks of one day per quarter (W), one row per name. Together
 * never more than what the plugs and the lamps leave of the house that day.
 *
 * 0.7.2: the device of a plug that stopped goes on under the id of that plug,
 * so what it measured and what is recognised since are one row. Not when one
 * of the two got another name meanwhile: then the plug is on something else.
 */
export function namedUse(
  house: Quarters,
  plugs: ReadonlyArray<{ w: Quarters; id?: string; name?: string }>,
  peaks: readonly Peak[],
  names: readonly PeakName[],
  timeZone: string
): NamedUse[] {
  const rows = new Map<string, NamedUse>();
  for (const p of peaks) {
    const n = nameOf(p, names);
    if (n === null) continue;
    const { name, from, until } = n;
    const plug = names.find(
      x =>
        x.name === name &&
        x.lost !== undefined &&
        plugs.some(y => y.id === x.lost && asName(y.name ?? '') === name)
    )?.lost;
    const row: NamedUse = rows.get(name) ?? {
      id: plug ?? `peak:${name}`,
      name,
      w: Array<number>(96).fill(0),
      peak: true,
    };
    // Of the last time it was lost.
    if (from !== undefined && from >= (row.lost ?? 0)) {
      row.lost = from;
      if (until === undefined) delete row.back;
      else row.back = until;
    }
    rows.set(name, row);
    const end = p.t + p.minutes * 60;
    for (let t = p.t; t < end;) {
      const next = Math.min(end, t - (t % QUARTER_S) + QUARTER_S);
      const slot = localTime(t * 1000, timeZone).slot;
      // A quarter without the house is not in its total either.
      if ((house[slot] ?? null) !== null) {
        row.w[slot]! += (p.w * (next - t)) / QUARTER_S;
      }
      t = next;
    }
  }
  const out = [...rows.values()];
  const asked = out.reduce((s, r) => s + sum(r.w), 0);
  const rest = Math.max(
    0,
    plugs.reduce((s, p) => s - sum(p.w), sum(house))
  );
  const part = asked > rest ? rest / asked : 1;
  return out.map(r => ({ ...r, w: r.w.map(v => v * part) }));
}
