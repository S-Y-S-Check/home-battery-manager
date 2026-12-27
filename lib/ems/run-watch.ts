import { messageHead } from '../app-name';
import { decimalText } from './amount';
import type { Run } from './appliances';
import { firstCapital, pick, type TextLang } from './text-lang';
import { usualWords, type Tell } from './wording';

/**
 * 0.4.16: "the washing machine is ready". Per device that can wait
 * (role 'shift' on tab Apparaten: dishwasher, washing machine, dryer) the
 * plug's power, once a minute: a run begins at ON_W or more, and it is
 * done once the plug stays below ON_W for QUIET_MS. A short dip (a washing
 * machine soaking, a dishwasher between phases) does not end it; a blip
 * (shorter than MIN_RUN_MS or less than MIN_RUN_KWH) is not a run.
 * Before 0.4.16 the app saw a run only in its quarter values, up to ± 20
 * minutes later. Pure: no Homey, no clock.
 */

/** From this many watts a device runs (as `detectRuns` in appliances.ts). */
export const ON_W = 10;
/** Below ON_W this long after a run = done. */
export const QUIET_MS = 15 * 60_000;
export const MIN_RUN_MS = 10 * 60_000;
export const MIN_RUN_KWH = 0.05;
/** A longer gap between two readings adds no energy (no reading). */
const MAX_STEP_MS = 5 * 60_000;

export interface WatchState {
  on: boolean;
  startMs: number | null;
  lastMs: number | null;
  lastW: number | null;
  kwh: number;
  peakW: number;
  /** Since when the plug is below ON_W during a run. */
  quietSince: number | null;
}

export interface RunDone {
  startMs: number;
  /** When the power fell (the start of the quiet), not when it was seen. */
  endMs: number;
  kwh: number;
  minutes: number;
  peakW: number;
}

export const IDLE: WatchState = {
  on: false,
  startMs: null,
  lastMs: null,
  lastW: null,
  kwh: 0,
  peakW: 0,
  quietSince: null,
};

/** One reading (W, null = none fresh) at `nowMs`. */
export function watchStep(
  prev: WatchState | undefined,
  w: number | null,
  nowMs: number
): { state: WatchState; done: RunDone | null } {
  const s: WatchState = { ...(prev ?? IDLE) };
  if (w === null || !Number.isFinite(w)) return { state: s, done: null };
  if (s.on && s.lastMs !== null && s.lastW !== null) {
    const dt = nowMs - s.lastMs;
    if (dt > 0 && dt <= MAX_STEP_MS) {
      s.kwh += (Math.max(0, s.lastW) * dt) / 3_600_000_000;
    }
  }
  s.lastMs = nowMs;
  s.lastW = w;
  if (!s.on) {
    if (w >= ON_W) {
      return {
        state: {
          ...s,
          on: true,
          startMs: nowMs,
          kwh: 0,
          peakW: w,
          quietSince: null,
        },
        done: null,
      };
    }
    return { state: s, done: null };
  }
  s.peakW = Math.max(s.peakW, w);
  if (w >= ON_W) {
    s.quietSince = null;
    return { state: s, done: null };
  }
  s.quietSince = s.quietSince ?? nowMs;
  if (nowMs - s.quietSince < QUIET_MS) return { state: s, done: null };
  const startMs = s.startMs ?? s.quietSince;
  const runMs = s.quietSince - startMs;
  const done: RunDone | null =
    runMs >= MIN_RUN_MS && s.kwh >= MIN_RUN_KWH
      ? {
          startMs,
          endMs: s.quietSince,
          kwh: Math.round(s.kwh * 100) / 100,
          minutes: Math.round(runMs / 60_000),
          peakW: Math.round(s.peakW),
        }
      : null;
  return { state: { ...IDLE, lastMs: nowMs, lastW: w }, done };
}

/** That long after a start of the app a run may be taken over. */
const RESUME_MS = 15 * 60_000;
/** The last quarter of that run is at most this old. */
const RESUME_AGE_MS = 45 * 60_000;

/**
 * 0.4.27: what the next reading goes on from: what the watch knows. After a
 * restart of the app during a run (an update, the backup of the server) it
 * knows nothing: then what the database has of that run (`learnRuns`, the
 * completed quarters), or it would begin at the restart with 0 kWh.
 * `watchedMs`: how long the watch runs since that restart.
 */
export function resumeRun(
  known: WatchState | undefined,
  last: Run | null,
  w: number | null,
  nowMs: number,
  watchedMs: number
): WatchState | undefined {
  if (known?.on === true || watchedMs >= RESUME_MS) return known;
  if (last === null || !last.open || w === null || !(w >= ON_W)) return known;
  const knownTo = (last.start + last.quarters * 900) * 1000;
  if (nowMs - knownTo > RESUME_AGE_MS) return known;
  return {
    ...IDLE,
    on: true,
    startMs: last.start * 1000,
    lastMs: nowMs,
    lastW: w,
    kwh: last.kwh,
    peakW: last.peakW,
  };
}

/**
 * 0.4.27: a reading that only looked like a start (33 W while
 * the delayed start was set, 12-12 23:22): the plug fell still again before
 * the energy of a run, so it is not (yet) a run in progress.
 */
export const isBlip = (s: WatchState): boolean =>
  s.quietSince !== null && s.kwh < MIN_RUN_KWH;

/** From this many watts (and below ON_W) a plug may show a waiting machine. */
export const WAIT_W = 5;
/** That long without a break = waiting for its delayed start. */
export const WAIT_MS = 10 * 60_000;
/** After a run a machine stays on for a while (3–4 W, up to 80 min). */
export const AFTER_RUN_MS = 90 * 60_000;
/** A plug that usually draws this or more when still says nothing. */
export const IDLE_MAX_W = 3;
/** A plug silent for longer no longer says that the machine waits. */
export const SILENT_MS = 15 * 60_000;

/**
 * 0.4.27: since when the plug shows a machine
 * that waits for its delayed start (the owner's washing machine: 7–9 W all the
 * time, 0–1 W when off), or null. `idleW` = what the plug draws when still
 * (`idlePower`, learned); unknown or 3 W and more: never. Counts as
 * waiting after WAIT_MS (`isWaiting`). One reading a minute, `prev` = the
 * answer of the minute before; no reading changes nothing, until the plug
 * is silent for SILENT_MS (`seenMs` = its last reading).
 */
export function waitingSince(
  prev: number | null,
  w: number | null,
  nowMs: number,
  lastRunEndMs: number | null,
  idleW: number | null,
  seenMs: number | null = nowMs
): number | null {
  if (idleW === null || idleW >= IDLE_MAX_W) return null;
  if (lastRunEndMs !== null && nowMs - lastRunEndMs < AFTER_RUN_MS) return null;
  if (w === null || !Number.isFinite(w)) {
    return seenMs !== null && nowMs - seenMs <= SILENT_MS ? prev : null;
  }
  return w >= WAIT_W && w < ON_W ? (prev ?? nowMs) : null;
}

export const isWaiting = (sinceMs: number | null, nowMs: number): boolean =>
  sinceMs !== null && nowMs - sinceMs >= WAIT_MS;

/** "Wasmachine is klaar. Hij draaide 1 u 32 min en gebruikte …". */
export function doneText(
  name: string,
  d: RunDone,
  lang: TextLang = 'nl',
  tell: Tell = usualWords
): string {
  const h = Math.floor(d.minutes / 60);
  const m = d.minutes % 60;
  const dur = h > 0 ? `${h} ${pick(lang, 'u', 'h')} ${m} min` : `${m} min`;
  const kwh = decimalText(d.kwh, 2, lang);
  const usual = pick(
    lang,
    `${name} is klaar. Hij draaide ${dur} en gebruikte ${kwh} kWh.`,
    `${name} is done. It ran for ${dur} and used ${kwh} kWh.`,
    `Ping! ${name} is klaar: ${dur} gedraaid op ${kwh} kWh. ✅`,
    `Ping! ${name} is done: ${dur} of hard work on ${kwh} kWh. ✅`
  );
  return `${messageHead(null, lang)}${firstCapital(tell('done.run', lang, usual, { name, dur, kwh }))}`;
}
