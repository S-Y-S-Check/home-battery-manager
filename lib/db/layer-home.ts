/**
 * 0.6.9: does the app run on the storage layer that holds its history?
 *
 * Until 0.6.8 a database that would not open at the start was replaced by
 * plain files without a word: the history out of sight, the plan learning
 * again, and tab System saying that all was well. This remembers which layer
 * the history is in, so the app can say it when it runs on another one
 * (`lib/view/app-faults.ts`).
 *
 * No false alarm for a new user, nor for a Homey without SQLite: there the
 * files are the home from the first start. An install from before 0.6.9 has
 * nothing remembered: a database file that was there before the start tells
 * that its history is in SQLite.
 *
 * Pure: no files, no clock, no settings.
 */

export type StorageLayer = 1 | 3;

/** The app setting it is kept in. */
export const LAYER_HOME_KEY = 'databaseLayer';

/** After this long on SQLite the plan has learned again: that is the home. */
export const LEARNED_AGAIN_MS = 14 * 86_400_000;

export interface LayerHome {
  /** Where the history is. */
  layer: StorageLayer;
  /** Since when the app runs on the other layer (ms). */
  awayMs?: number;
}

export interface LayerMoved {
  from: StorageLayer;
  to: StorageLayer;
  sinceMs: number;
}

function readHome(raw: unknown): LayerHome | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const { layer, awayMs } = raw as { layer?: unknown; awayMs?: unknown };
  if (layer !== 1 && layer !== 3) return null;
  return {
    layer,
    ...(typeof awayMs === 'number' && Number.isFinite(awayMs)
      ? { awayMs }
      : {}),
  };
}

export function layerHome(
  stored: unknown,
  now: {
    layer: StorageLayer;
    /** A database file with something in it was there before the start. */
    sqliteBefore: boolean;
    nowMs: number;
  }
): { home: LayerHome; moved: LayerMoved | null } {
  const known = readHome(stored);
  const home =
    known?.layer ?? (now.layer === 3 && now.sqliteBefore ? 1 : now.layer);
  if (home === now.layer) return { home: { layer: home }, moved: null };
  const sinceMs = Math.min(known?.awayMs ?? now.nowMs, now.nowMs);
  if (now.layer === 1 && now.nowMs - sinceMs >= LEARNED_AGAIN_MS) {
    return { home: { layer: 1 }, moved: null };
  }
  return {
    home: { layer: home, awayMs: sinceMs },
    moved: { from: home, to: now.layer, sinceMs },
  };
}
