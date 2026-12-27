/**
 * 0.4.27: runs that are set ready for later. The
 * plan reckoned only with a run that had started (0.4.24); a washing
 * machine with a delayed start in the night is now known before it starts:
 *  - by its plug: a machine waiting for its delayed start draws a little
 *    all the time (the owner's washing machine 7–9 W against 0–1 W when off,
 *    13-12 from 23:23; `run-watch.ts`). When it will start is not known, so
 *    the start of the advice at that moment is taken;
 *  - by the button on tab Apparaten ("Ik zet hem klaar voor 04:15"), for a
 *    machine that shows nothing while it waits (his dishwasher).
 *
 * One list in the app settings (`emsPlanned`). It only changes the plan of
 * the app (extra load, and the room left on the group of the battery in
 * the fuse box); no message, and no plug is switched.
 * Pure: no Homey, no clock.
 */

export const PLANNED_KEY = 'emsPlanned';

const Q = 900_000;
/** A run that did not start this long after its time is forgotten. */
export const LATE_MS = 60 * 60_000;
/**
 * 0.4.27: after a restart of the app the run watch starts empty. Only after
 * this long is it sure that a machine is not waiting: it takes 10 minutes
 * of readings (WAIT_MS in `run-watch.ts`), and the first may come late.
 */
export const WATCH_MS = 20 * 60_000;

export interface PlannedRun {
  /** The device (its plug). */
  id: string;
  startMs: number;
  setAtMs: number;
  /** The button on the page, or seen on the plug. */
  src: 'page' | 'plug';
  /**
   * "Toch niet" while the plug still shows a waiting machine: kept, so it
   * is not found again, until the machine no longer waits.
   */
  off?: true;
}

const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

/** Only well-formed entries, at most one per device (the last one). */
export function readPlanned(raw: unknown): PlannedRun[] {
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, PlannedRun>();
  for (const v of raw as unknown[]) {
    if (typeof v !== 'object' || v === null) continue;
    const { id, startMs, setAtMs, src, off } = v as Record<string, unknown>;
    if (typeof id !== 'string' || !ID_RE.test(id)) continue;
    if (typeof startMs !== 'number' || !Number.isFinite(startMs)) continue;
    out.set(id, {
      id,
      startMs,
      setAtMs:
        typeof setAtMs === 'number' && Number.isFinite(setAtMs)
          ? setAtMs
          : startMs,
      src: src === 'plug' ? 'plug' : 'page',
      ...(off === true ? { off: true as const } : {}),
    });
  }
  return [...out.values()];
}

export interface PlannedInput {
  nowMs: number;
  /** How long the plugs are watched since the app started. */
  watchedMs: number;
  /** The devices that can wait (role 'shift'). */
  ids: readonly string[];
  running: (id: string) => { sinceMs: number; kwh?: number } | null;
  waiting: (id: string) => { sinceMs: number } | null;
  /** The start the advice gives now, or null without advice. */
  adviceStart: (id: string) => number | null;
}

/** From this much energy a run before its planned time is a real one. */
const REAL_KWH = 0.05;

/**
 * The list one step further: a run that started leaves it (the run watch
 * takes over; setting the delayed start on the machine is not a start), a machine still waiting after its time moves along, one that
 * did not start within an hour is forgotten, and a waiting plug not in the
 * list yet is added.
 */
export function plannedStep(
  list: readonly PlannedRun[],
  i: PlannedInput
): { list: PlannedRun[]; changed: boolean } {
  const out: PlannedRun[] = [];
  let changed = false;
  const started = (p: PlannedRun): boolean => {
    const r = i.running(p.id);
    if (r === null) return false;
    return i.nowMs >= p.startMs - Q || (r.kwh ?? REAL_KWH) >= REAL_KWH;
  };
  for (const p of list) {
    const waiting = i.waiting(p.id) !== null;
    const gone =
      !i.ids.includes(p.id) ||
      started(p) ||
      (!waiting &&
        i.watchedMs >= WATCH_MS &&
        (p.off === true || p.src === 'plug' || i.nowMs - p.startMs > LATE_MS));
    if (gone) {
      changed = true;
    } else if (p.off !== true && waiting && i.nowMs - p.startMs >= Q) {
      // Its time passed a quarter ago and it still waits: from now on.
      out.push({ ...p, startMs: i.nowMs - (i.nowMs % Q) });
      changed = true;
    } else {
      out.push(p);
    }
  }
  for (const id of i.ids) {
    if (out.some(p => p.id === id)) continue;
    if (i.running(id) !== null || i.waiting(id) === null) continue;
    const start = i.adviceStart(id);
    if (start === null) continue;
    out.push({
      id,
      startMs: Math.max(start, i.nowMs - (i.nowMs % Q)),
      setAtMs: i.nowMs,
      src: 'plug',
    });
    changed = true;
  }
  return { list: out, changed };
}
