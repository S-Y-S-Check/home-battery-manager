import { describe, expect, it } from 'vitest';
import { layerHome, LEARNED_AGAIN_MS, type StorageLayer } from './layer-home';

/** 0.6.9: when the app may say that its history is out of sight. */

const T = Date.parse('2026-12-24T07:00:00Z');
const at = (
  stored: unknown,
  layer: StorageLayer,
  sqliteBefore: boolean,
  nowMs = T
) => layerHome(stored, { layer, sqliteBefore, nowMs });

describe('layerHome', () => {
  it('says nothing to a new user, with or without SQLite', () => {
    expect(at(null, 1, false)).toEqual({ home: { layer: 1 }, moved: null });
    const files = at(null, 3, false);
    expect(files).toEqual({ home: { layer: 3 }, moved: null });
    // Nor at any later start of a Homey without SQLite.
    expect(at(files.home, 3, false).moved).toBeNull();
    expect(at(files.home, 3, true).moved).toBeNull();
  });

  it('files instead of the database: from then on, until it opens again', () => {
    const first = at({ layer: 1 }, 3, true);
    expect(first.moved).toEqual({ from: 1, to: 3, sinceMs: T });
    const later = at(first.home, 3, true, T + 30 * LEARNED_AGAIN_MS);
    expect(later.moved).toEqual({ from: 1, to: 3, sinceMs: T });
    expect(at(later.home, 1, true)).toEqual({
      home: { layer: 1 },
      moved: null,
    });
  });

  it('an install from before 0.6.9: the database file tells', () => {
    expect(at(null, 3, true).moved).toEqual({ from: 1, to: 3, sinceMs: T });
    expect(at(null, 1, true).moved).toBeNull();
  });

  it('a database instead of files: for two weeks', () => {
    const first = at({ layer: 3 }, 1, false);
    expect(first.moved).toEqual({ from: 3, to: 1, sinceMs: T });
    expect(at(first.home, 1, true, T + 86_400_000).moved).not.toBeNull();
    expect(at(first.home, 1, true, T + LEARNED_AGAIN_MS)).toEqual({
      home: { layer: 1 },
      moved: null,
    });
  });

  it('anything odd in the setting counts as nothing', () => {
    for (const odd of ['x', 5, [], {}, { layer: 2 }, { layer: '1' }]) {
      expect(at(odd, 1, true)).toEqual({ home: { layer: 1 }, moved: null });
    }
    // A clock that went back: not since the future.
    expect(at({ layer: 1, awayMs: T + 5 }, 3, true).moved!.sinceMs).toBe(T);
  });
});
