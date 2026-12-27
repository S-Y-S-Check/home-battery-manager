// How often the P1 meter's web page is read (0.5.1, setting "Leesinterval").
//
// A smart meter sends a telegram every 10 s up to DSMR 4.2 and every second
// from DSMR 5.0 on; the reader passes them on to its page. Reading more often
// than the page changes adds nothing, reading less often misses values. The
// choice "auto" (the default) therefore reads every second when the meter
// says it is DSMR 5 or newer (`Meter_version`), or when its values are seen
// to change faster than every 10 s; else every 10 s, as before.
//
// Pure: no Homey, no clock, no I/O; `nowMs` comes in as an argument.

export const P1_READ_INTERVAL_CHOICES = [
  'auto',
  '1',
  '2',
  '5',
  '10',
  '30',
] as const;

export type P1ReadIntervalChoice = (typeof P1_READ_INTERVAL_CHOICES)[number];

/** The id of the device setting. */
export const P1_READ_INTERVAL_SETTING = 'read_interval';

/** Fast reads: what a DSMR 5 meter delivers. */
export const P1_FAST_INTERVAL_MS = 1_000;
/** Slow reads: what a DSMR 4.2 meter delivers (the only pace before 0.5.1). */
export const P1_SLOW_INTERVAL_MS = 10_000;
/** From this DSMR major version on a meter sends a telegram every second. */
export const P1_FAST_METER_MAJOR = 5;

/**
 * How long one look at the pace lasts, reading every second. A meter that
 * refreshes every 10 s changes at most 7 times in a minute (6 telegrams plus
 * the first value), one that refreshes every second up to 60 times.
 */
export const P1_PACE_WINDOW_MS = 60_000;
/**
 * At least this many changes in one window: the values change faster than
 * every 10 s (on average every 4 s or faster). Twice the 7 a 10 s meter can
 * make, so a page that updates its fields in two steps does not count as
 * fast.
 */
export const P1_FAST_CHANGES = 15;
/** When the last look found a slow pace, look again after this long. */
export const P1_PACE_RECHECK_MS = 6 * 3_600_000;

/** An unknown or old setting is "auto", the default. */
export function parseReadIntervalChoice(value: unknown): P1ReadIntervalChoice {
  const text = typeof value === 'number' ? String(value) : value;
  return (P1_READ_INTERVAL_CHOICES as readonly unknown[]).includes(text)
    ? (text as P1ReadIntervalChoice)
    : 'auto';
}

/**
 * The DSMR major version from `Meter_version`: "4.2" is 4 and "5.0" is 5.
 * DSMR itself writes the version without a dot ("42", "50"); two digits
 * without a dot are read that way. Null when there is no version.
 */
export function meterVersionMajor(version: string | null): number | null {
  if (version === null) return null;
  const match = /^(\d+)(?:\.(\d+))?/.exec(version.trim());
  if (match === null) return null;
  const whole = Number(match[1]);
  if (match[2] === undefined && whole >= 10 && whole < 100) {
    return Math.floor(whole / 10);
  }
  return whole;
}

/** Why the interval is what it is; for one log line when it changes. */
export type P1PaceReason =
  'setting' | 'meter_version' | 'seen_fast' | 'looking' | 'slow';

/**
 * Decides the pause between two reads. The poller tells it about every frame
 * the meter answered (`observe`) and asks for the pause (`intervalMs`).
 */
export class P1ReadPace {
  private choice: P1ReadIntervalChoice;
  private versionMajor: number | null = null;
  /** Seen to change faster than every 10 s in the last look. */
  private fast = false;
  /** The end of the current look at the pace (reading every second). */
  private windowEndMs: number | null = null;
  private changes = 0;
  private lastKey: string | null = null;
  /** When to start the next look; null = at the next frame. */
  private nextLookMs: number | null = null;

  constructor(choice: P1ReadIntervalChoice = 'auto') {
    this.choice = choice;
  }

  get setting(): P1ReadIntervalChoice {
    return this.choice;
  }

  /** The user changed the setting: an automatic look starts afresh. */
  setChoice(choice: P1ReadIntervalChoice): void {
    this.choice = choice;
    this.fast = false;
    this.windowEndMs = null;
    this.changes = 0;
    this.nextLookMs = null;
  }

  /**
   * One frame the meter answered. `key` stands for its values: two frames
   * with the same key are the same telegram. `version` is `Meter_version`.
   */
  observe(key: string, version: string | null, nowMs: number): void {
    this.versionMajor = meterVersionMajor(version);
    const changed = this.lastKey !== null && key !== this.lastKey;
    this.lastKey = key;
    if (this.choice !== 'auto' || this.byVersion()) return;

    if (this.windowEndMs !== null) {
      if (changed) this.changes += 1;
      if (nowMs < this.windowEndMs) return;
      // The look is over: fast keeps reading every second and looks again
      // right away, so a meter that slows down is noticed within a minute.
      this.fast = this.changes >= P1_FAST_CHANGES;
      this.windowEndMs = null;
      this.changes = 0;
      this.nextLookMs = this.fast ? nowMs : nowMs + P1_PACE_RECHECK_MS;
    }
    if (this.nextLookMs === null || nowMs >= this.nextLookMs) {
      this.windowEndMs = nowMs + P1_PACE_WINDOW_MS;
      this.changes = 0;
    }
  }

  /** The pause before the next read. */
  intervalMs(): number {
    if (this.choice !== 'auto') return Number(this.choice) * 1000;
    if (this.byVersion() || this.fast || this.windowEndMs !== null) {
      return P1_FAST_INTERVAL_MS;
    }
    return P1_SLOW_INTERVAL_MS;
  }

  /** Why intervalMs() is what it is now. */
  reason(): P1PaceReason {
    if (this.choice !== 'auto') return 'setting';
    if (this.byVersion()) return 'meter_version';
    if (this.fast) return 'seen_fast';
    if (this.windowEndMs !== null) return 'looking';
    return 'slow';
  }

  private byVersion(): boolean {
    return (
      this.versionMajor !== null && this.versionMajor >= P1_FAST_METER_MAJOR
    );
  }
}
