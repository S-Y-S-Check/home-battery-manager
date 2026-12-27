/**
 * 0.7.2: how the run of the app before this one ended, and Live off after
 * three stops in a day that nobody asked for.
 *
 * When the app stops, the battery goes on with its last order (measured on
 * 20-12-2026), charging as well. An app that stops again and again does that
 * every time: six times in two hours, Live stayed on and nobody heard of it
 * (replayed on the whole app).
 *
 * What does not count: an update, a restart of Homey or of its computer, and a
 * restart by the user. How each is told:
 *
 *  - update: another version runs now;
 *  - Homey: the computer started after the app did (`bootMs`), another process
 *    started this one (`ppid`, unless every app has a starter of its own), or
 *    the process numbers began again (`pid`: they only go up, and a container
 *    that starts begins at 1);
 *  - asked for, by the user, by an update or by Homey: the app was told to stop
 *    and left a note (`restart-watch.ts`).
 *
 * What counts: an error that ended it (it left a note of that too), and Homey
 * that ended it after its warnings for memory or processor. Athom: "the number
 * of warnings already sent" and "the number of maximum warnings until the app
 * is killed" (apps-sdk-v3.developer.homey.app/Homey.html). In which way it does
 * that is not written down: within a minute of the last warning a stop with a
 * note counts as well.
 *
 * And a stop without a word, but only when it is sure that Homey went on:
 *  - this Homey told the app to stop before (`tells`): not every one does
 *    (athombv/homey-apps-sdk-issues #259 and #451), and then a restart by the
 *    user looks the same;
 *  - it told it of a restart of its own as well (`loud`), and never restarted
 *    without a word (`quiet`): on the Self-Hosted Server the computer goes on
 *    when its container is stopped. The process numbers begin again then, but
 *    about where they were: half of the time the one of the app is higher than
 *    before, and four such restarts in a row looked like an app that is gone;
 *  - the apps share their process numbers and these went up. With a number of
 *    its own every time there is nothing to see it by.
 * What is not sure does not switch Live off.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** One run of the app, as it is kept from its start. */
export interface Run {
  atMs: number;
  version: string | null;
  pid: number | null;
  ppid: number | null;
  /** When the computer of Homey started; null: not known. */
  bootMs: number | null;
  /** Was it in Live, as far as it knew? Absent: not known. */
  live?: boolean;
}

/** What a run left behind for the next one. */
export interface RunNote {
  stop?: { atMs: number; how: 'asked' | 'crash' };
  /** The last warning of Homey. */
  warn?: Warning;
}

export type WarnKind = 'memory' | 'cpu';
export interface Warning {
  atMs: number;
  kind: WarnKind;
  /** Which one it was, and how many there can be; null: Homey did not say. */
  count: number | null;
  limit: number | null;
}

export type EndHow =
  /** There was no run before, or nothing is known of it. */
  | 'first'
  | 'update'
  | 'homey'
  | 'asked'
  /** By Homey, after its warnings. */
  | WarnKind
  | 'crash'
  /** Without a word, on a Homey that does tell. */
  | 'gone'
  /** Without a word, and this Homey may never tell. */
  | 'unknown';

const UNEXPECTED: ReadonlySet<EndHow> = new Set<EndHow>([
  'memory',
  'cpu',
  'crash',
  'gone',
]);

/** Nobody asked for this end. */
export const unexpected = (how: EndHow): boolean => UNEXPECTED.has(how);

export interface End {
  /** When the app was there again. */
  atMs: number;
  how: EndHow;
  /** It was in Live. */
  live: boolean;
}

/** What is kept between the runs (app setting). */
export interface Kept {
  run: Run | null;
  /**
   * Did this Homey tell the app that it had to stop, the last time that is
   * known? Null: not known yet.
   */
  tells: boolean | null;
  /** It told the app of a restart of Homey itself. */
  loud?: true;
  /** … and one was seen that the app was not told of. */
  quiet?: true;
  /** The last ones, the newest first. */
  ends: End[];
  /** When it was last told that Homey is about to stop the app (ms). */
  toldMs?: number;
}

export const RUNS_KEY = 'diagRuns';
export const NOTHING_KEPT: Kept = { run: null, tells: null, ends: [] };

/** So many … */
export const ENDS_MAX = 3;
/** … within this time: Live goes off. */
export const ENDS_WITHIN_MS = 24 * 3_600_000;
/** After its last warnings Homey stops an app; it may be away for a while. */
const WARN_FRESH_MS = 30 * 60_000;
/** A stop so soon after the last warning is Homey's, note or no note. */
const WARN_KILL_MS = 60_000;
/** The app keeps this many ends. */
const KEEP_ENDS = 12;
/** An app with a container of its own has a small number, every time. */
const PID_SHARED = 100;
/** A parent this close below it was started for this app alone. */
const OWN_STARTER = 20;
/** The start of the computer is worked out, a second or so off. */
const BOOT_SLACK_MS = 5_000;

const num = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;
const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

const HOWS: readonly string[] = [
  'first',
  'update',
  'homey',
  'asked',
  'memory',
  'cpu',
  'crash',
  'gone',
  'unknown',
] satisfies EndHow[];

/** The kept value; anything that is none is as if nothing was kept. */
export function readKept(raw: unknown): Kept {
  if (!isObj(raw)) return { ...NOTHING_KEPT, ends: [] };
  const r = isObj(raw.run) ? raw.run : null;
  const atMs = r === null ? null : num(r.atMs);
  return {
    run:
      r === null || atMs === null
        ? null
        : {
            atMs,
            version: typeof r.version === 'string' ? r.version : null,
            pid: num(r.pid),
            ppid: num(r.ppid),
            bootMs: num(r.bootMs),
            ...(typeof r.live === 'boolean' ? { live: r.live } : {}),
          },
    tells: typeof raw.tells === 'boolean' ? raw.tells : null,
    ...(raw.loud === true ? { loud: true as const } : {}),
    ...(raw.quiet === true ? { quiet: true as const } : {}),
    ends: (Array.isArray(raw.ends) ? raw.ends : [])
      .filter(isObj)
      .filter(e => num(e.atMs) !== null && HOWS.includes(e.how as string))
      .map(e => ({
        atMs: e.atMs as number,
        how: e.how as EndHow,
        live: e.live === true,
      }))
      .slice(0, KEEP_ENDS),
    ...(num(raw.toldMs) === null ? {} : { toldMs: raw.toldMs as number }),
  };
}

/** The note a run left; anything that is none says nothing. */
export function readNote(raw: unknown): RunNote {
  if (!isObj(raw)) return {};
  const s = isObj(raw.stop) ? raw.stop : {};
  const w = isObj(raw.warn) ? raw.warn : {};
  const sAt = num(s.atMs);
  const wAt = num(w.atMs);
  return {
    ...(sAt !== null && (s.how === 'asked' || s.how === 'crash')
      ? { stop: { atMs: sAt, how: s.how } }
      : {}),
    ...(wAt !== null && (w.kind === 'memory' || w.kind === 'cpu')
      ? {
          warn: {
            atMs: wAt,
            kind: w.kind,
            count: num(w.count),
            limit: num(w.limit),
          },
        }
      : {}),
  };
}

/**
 * The warnings are used up: one more and Homey stops the app. Whether Homey
 * counts from 0 or from 1 is not written down, so the last but one counts too.
 */
export const lastWarning = (w: Warning): boolean =>
  w.count !== null && w.limit !== null && w.limit > 1 && w.count >= w.limit - 1;

/** Did the computer of Homey start since the run before? */
const booted = (prev: Run, now: Run): boolean =>
  now.bootMs !== null && now.bootMs - BOOT_SLACK_MS > prev.atMs;

const ownStarter = (r: Run): boolean =>
  r.pid !== null &&
  r.ppid !== null &&
  r.pid > r.ppid &&
  r.pid - r.ppid <= OWN_STARTER;

/** Did the process numbers go up, or begin again? Null: not to be seen. */
function numbers(prev: Run, now: Run): 'up' | 'again' | null {
  if (prev.pid === null || now.pid === null) return null;
  if (prev.pid <= PID_SHARED || prev.pid === now.pid) return null;
  return now.pid > prev.pid ? 'up' : 'again';
}

/** Did Homey itself start since then, while its computer went on? */
const homeyAlone = (prev: Run, now: Run): boolean =>
  (prev.ppid !== null &&
    now.ppid !== null &&
    prev.ppid !== now.ppid &&
    !(ownStarter(prev) && ownStarter(now))) ||
  numbers(prev, now) === 'again';

/** It started since then, by itself or with its computer. */
const homeyToo = (prev: Run, now: Run): boolean =>
  booted(prev, now) || homeyAlone(prev, now);

/**
 * The note of the run before this one. The word of an older one says nothing of
 * it: a file that cannot be taken away would tell of the same error for ever.
 */
function noteOf(prev: Run | null, { stop, ...rest }: RunNote): RunNote {
  const old = prev !== null && stop !== undefined && stop.atMs < prev.atMs;
  return { ...rest, ...(stop === undefined || old ? {} : { stop }) };
}

/** How the run before this one ended. */
export function howItEnded(
  prev: Run | null,
  now: Run,
  note: RunNote,
  known: Pick<Kept, 'tells' | 'loud' | 'quiet'>
): EndHow {
  // A clock that was set back says nothing about what came first.
  if (prev === null || prev.atMs > now.atMs) return 'first';
  if (prev.version !== now.version) return 'update';
  const w = note.warn;
  const last =
    w !== undefined && lastWarning(w) && w.atMs >= prev.atMs ? w : null;
  if (note.stop?.how === 'asked') {
    return last !== null && note.stop.atMs - last.atMs <= WARN_KILL_MS
      ? last.kind
      : 'asked';
  }
  if (homeyToo(prev, now)) return 'homey';
  if (note.stop?.how === 'crash') return 'crash';
  if (last !== null && now.atMs - last.atMs <= WARN_FRESH_MS) return last.kind;
  return known.tells === true &&
    known.loud === true &&
    known.quiet !== true &&
    numbers(prev, now) === 'up'
    ? 'gone'
    : 'unknown';
}

export interface Begun {
  kept: Kept;
  /** The run before this one. */
  last: Run | null;
  how: EndHow;
  /** Unexpected ends in Live of the last day, this one with it. */
  count: number;
  /** Three of them: Live goes off now. */
  stopLive: boolean;
}

/** The app starts: how did it end, and may Live go on? */
export function beginRun(
  kept: Kept,
  now: Run,
  left: RunNote,
  live: boolean
): Begun {
  const note = noteOf(kept.run, left);
  const how = howItEnded(kept.run, now, note, kept);
  const loud =
    kept.loud === true ||
    (how === 'asked' && kept.run !== null && homeyToo(kept.run, now));
  const quiet =
    kept.quiet === true ||
    (how === 'homey' &&
      note.stop === undefined &&
      kept.run !== null &&
      !booted(kept.run, now));
  // An asked stop with a note: this Homey tells. An update of a version that
  // leaves notes, without one: it does not.
  const tells =
    note.stop?.how === 'asked'
      ? true
      : how === 'update' && kept.run?.pid != null
        ? false
        : kept.tells;
  const ends =
    how === 'first'
      ? kept.ends
      : [{ atMs: now.atMs, how, live }, ...kept.ends].slice(0, KEEP_ENDS);
  const count = ends.filter(
    e =>
      e.live &&
      unexpected(e.how) &&
      e.atMs <= now.atMs &&
      now.atMs - e.atMs < ENDS_WITHIN_MS
  ).length;
  const stopLive = live && unexpected(how) && count >= ENDS_MAX;
  return {
    kept: {
      run: { ...now, live: live && !stopLive },
      tells,
      ...(loud ? { loud } : {}),
      ...(quiet ? { quiet } : {}),
      // Live off: the count begins again. They stay in the list to be seen.
      ends: stopLive ? ends.map(e => ({ ...e, live: false })) : ends,
      ...(kept.toldMs === undefined ? {} : { toldMs: kept.toldMs }),
    },
    last: kept.run,
    how,
    count,
    stopLive,
  };
}
