import { flag } from './plugs';

/**
 * 0.6.7: what the battery itself says about its poll answer. Next to the
 * lists, the answer to `EnergyParameter` carries `DataStale`,
 * `DataUnavailable` and `DataAgeMs` (the maker's integration document of
 * 22-12-2026, page 4: "Use fresh, complete snapshots"; seen on a real
 * battery: false, false, 0).
 *
 * An answer the battery calls stale or unavailable is no measurement: the
 * session keeps the last good one and does not move its time, so that
 * everything that looks at the age of the data (the steering, the guard, the
 * plug) sees it grow. It is an answer all the same: the connection works, so
 * it never counts as a failed poll (session.ts).
 *
 * `DataAgeMs` decides nothing: only its name says what it is, and nobody has
 * seen it move yet. Its largest value is kept, so that can be learned.
 *
 * A battery without these fields: nothing changes. Pure: no clock, no I/O.
 */

export type OwnStaleReason = 'stale' | 'unavailable';

export interface OwnStaleStats {
  // Whether this battery sends one of the two flags at all.
  reported: boolean;
  // Flagged answers since the last fresh one; 0 while the data is fresh.
  streak: number;
  total: number;
  lastAtMs: number | null;
  lastReason: OwnStaleReason | null;
  // The largest DataAgeMs in any answer, flagged or not.
  maxAgeMs: number | null;
}

/** Why the battery calls this answer no fresh data, or null. */
export function ownStaleReason(
  raw: Record<string, unknown>
): OwnStaleReason | null {
  if (flag(raw.DataUnavailable) === true) return 'unavailable';
  if (flag(raw.DataStale) === true) return 'stale';
  return null;
}

/** Counts the flagged answers of one session. */
export class OwnStaleCounter {
  private state: OwnStaleStats = {
    reported: false,
    streak: 0,
    total: 0,
    lastAtMs: null,
    lastReason: null,
    maxAgeMs: null,
  };

  /** One poll answer; says why it is no fresh data, or null. */
  look(raw: Record<string, unknown>, nowMs: number): OwnStaleReason | null {
    const s = { ...this.state };
    s.reported ||=
      flag(raw.DataStale) !== null || flag(raw.DataUnavailable) !== null;
    const age = Number(raw.DataAgeMs ?? NaN);
    if (Number.isFinite(age) && age >= 0) {
      s.maxAgeMs = Math.max(s.maxAgeMs ?? 0, age);
    }
    const reason = ownStaleReason(raw);
    if (reason === null) {
      s.streak = 0;
    } else {
      s.streak += 1;
      s.total += 1;
      s.lastAtMs = nowMs;
      s.lastReason = reason;
    }
    this.state = s;
    return reason;
  }

  get stats(): OwnStaleStats {
    return this.state;
  }
}
