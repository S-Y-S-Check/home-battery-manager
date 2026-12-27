import { describe, expect, it } from 'vitest';
import {
  AI_SWITCH_READ_MS,
  AFTER_MIDNIGHT_MS,
  FIRST_READ_DELAY_MS,
  midnightReadAfter,
  MIN_GAP_MS,
  nextControlRead,
  NO_ANSWER_PAUSE_MS,
  READ_EVERY_MS,
  readCadence,
  SAFETY_READ_MS,
  type ControlWatchTiming,
} from './control-watch';

/**
 * 0.5.2: when the app reads the battery's schedules by itself. All times in
 * Homey's zone; the test machine's own zone does not matter.
 */

const ZONE = 'Europe/Amsterdam';
const MIN = 60_000;
const HOUR = 60 * MIN;
// Fri 18-12-2026 14:00 in Amsterdam (UTC+1).
const T = Date.parse('2026-12-18T13:00:00Z');
const at = (iso: string): number => Date.parse(iso);

const never: ControlWatchTiming = { lastAttemptMs: null, noAnswerStreak: 0 };
const readAt = (ms: number, streak = 0): ControlWatchTiming => ({
  lastAttemptMs: ms,
  noAnswerStreak: streak,
});

describe('nextControlRead', () => {
  it('first read two minutes after the session is up', () => {
    expect(nextControlRead(never, T, T, ZONE)).toEqual({
      atMs: T + FIRST_READ_DELAY_MS,
      reason: 'first',
    });
    expect(FIRST_READ_DELAY_MS).toBe(2 * MIN);
  });

  it('nothing while the session is down', () => {
    expect(nextControlRead(never, null, T, ZONE)).toBeNull();
    expect(nextControlRead(readAt(T), null, T, ZONE)).toBeNull();
  });

  it('then every hour', () => {
    const last = T + 2 * MIN;
    expect(nextControlRead(readAt(last), T, last, ZONE)).toEqual({
      atMs: last + READ_EVERY_MS,
      reason: 'hourly',
    });
    expect(READ_EVERY_MS).toBe(HOUR);
  });

  it('plus one read at 00:10 local, when that comes before the hourly one', () => {
    // 23:30 Amsterdam = 22:30Z.
    const last = at('2026-12-18T22:30:00Z');
    expect(nextControlRead(readAt(last), T, last, ZONE)).toEqual({
      atMs: at('2026-12-18T23:10:00Z'),
      reason: 'midnight',
    });
    // After it, hourly again from 00:10.
    const midnight = at('2026-12-18T23:10:00Z');
    expect(nextControlRead(readAt(midnight), T, midnight, ZONE)).toEqual({
      atMs: midnight + HOUR,
      reason: 'hourly',
    });
    expect(AFTER_MIDNIGHT_MS).toBe(10 * MIN);
  });

  it('uses the zone it is given, not the machine', () => {
    const last = at('2026-12-18T23:30:00Z');
    expect(nextControlRead(readAt(last), T, last, 'UTC')).toEqual({
      atMs: at('2026-12-19T00:10:00Z'),
      reason: 'midnight',
    });
    expect(nextControlRead(readAt(last), T, last, 'America/New_York')).toEqual({
      atMs: last + HOUR,
      reason: 'hourly',
    });
  });

  it('never two reads within 15 minutes, also not for midnight', () => {
    // A read at 00:02 local: the midnight read would be 00:10.
    const last = at('2026-12-18T23:02:00Z');
    expect(nextControlRead(readAt(last), T, last, ZONE)).toEqual({
      atMs: last + MIN_GAP_MS,
      reason: 'midnight',
    });
    expect(MIN_GAP_MS).toBe(15 * MIN);
  });

  it('a restart keeps the gap: last read 5 minutes before, so not at +2 min', () => {
    const last = T - 5 * MIN;
    const up = T;
    expect(nextControlRead(readAt(last), up, up, ZONE)).toEqual({
      atMs: last + MIN_GAP_MS,
      reason: 'first',
    });
  });

  it('a restart long after the last read: two minutes after the start', () => {
    const last = T - 50 * MIN;
    expect(nextControlRead(readAt(last), T, T, ZONE)).toEqual({
      atMs: T + FIRST_READ_DELAY_MS,
      reason: 'first',
    });
  });

  it('after two reads in a row without an answer: six hours, then again', () => {
    const last = T + 2 * MIN;
    expect(nextControlRead(readAt(last, 1), T, last, ZONE)).toEqual({
      atMs: last + HOUR,
      reason: 'hourly',
    });
    expect(nextControlRead(readAt(last, 2), T, last, ZONE)).toEqual({
      atMs: last + NO_ANSWER_PAUSE_MS,
      reason: 'retry',
    });
    expect(NO_ANSWER_PAUSE_MS).toBe(6 * HOUR);
    // Still no answer after it: six hours again, no midnight read between.
    const retry = last + NO_ANSWER_PAUSE_MS;
    expect(nextControlRead(readAt(retry, 3), T, retry, ZONE)).toEqual({
      atMs: retry + NO_ANSWER_PAUSE_MS,
      reason: 'retry',
    });
  });

  it('the pause survives a restart, and still waits for the start delay', () => {
    const last = T - 5 * HOUR - 59 * MIN;
    const plan = nextControlRead(readAt(last, 2), T, T, ZONE);
    expect(plan).toEqual({
      atMs: T + FIRST_READ_DELAY_MS,
      reason: 'retry',
    });
    const longAgo = T - 10 * HOUR;
    expect(nextControlRead(readAt(longAgo, 2), T, T, ZONE)?.atMs).toBe(
      T + FIRST_READ_DELAY_MS
    );
  });

  it('a clock set back: a last read "in the future" counts as now', () => {
    const future = T + 3 * 24 * HOUR;
    const plan = nextControlRead(readAt(future), T - HOUR, T, ZONE);
    expect(plan?.atMs).toBeLessThanOrEqual(T + HOUR);
    expect(plan?.atMs).toBeGreaterThanOrEqual(T + MIN_GAP_MS);
  });

  it('garbage in the timing reads as no read yet', () => {
    expect(
      nextControlRead(
        { lastAttemptMs: Number.NaN, noAnswerStreak: 0 },
        T,
        T,
        ZONE
      )
    ).toEqual({ atMs: T + FIRST_READ_DELAY_MS, reason: 'first' });
    expect(nextControlRead(never, Number.NaN, T, ZONE)).toBeNull();
    // An unknown zone falls back to UTC rather than throwing.
    expect(() =>
      nextControlRead(readAt(T), T, T, 'Nowhere/City')
    ).not.toThrow();
  });
});

describe('midnightReadAfter', () => {
  it('is 00:10 local of the next day, or of today before 00:10', () => {
    expect(midnightReadAfter(at('2026-12-18T13:00:00Z'), ZONE)).toBe(
      at('2026-12-18T23:10:00Z')
    );
    expect(midnightReadAfter(at('2026-12-18T23:05:00Z'), ZONE)).toBe(
      at('2026-12-18T23:10:00Z')
    );
    expect(midnightReadAfter(at('2026-12-18T23:10:00Z'), ZONE)).toBe(
      at('2026-12-19T23:10:00Z')
    );
  });

  it('follows the clock change (25-10-2026, Amsterdam back to UTC+1)', () => {
    // Sat 24-10 12:00 local (UTC+2) -> Sun 25-10 00:10 local, still UTC+2.
    expect(midnightReadAfter(at('2026-10-24T10:00:00Z'), ZONE)).toBe(
      at('2026-10-24T22:10:00Z')
    );
    // Sun 25-10 12:00 local (UTC+1) -> Mon 26-10 00:10 local (UTC+1).
    expect(midnightReadAfter(at('2026-10-25T11:00:00Z'), ZONE)).toBe(
      at('2026-10-25T23:10:00Z')
    );
  });
});

describe('readCadence (0.6.1): how often, by the battery tile', () => {
  it('hourly on Sunpura AI, and when the tile is not known', () => {
    for (const tile of ['device', null, undefined, '']) {
      expect(readCadence(tile)).toEqual({
        everyMs: READ_EVERY_MS,
        reason: 'hourly',
      });
    }
  });

  it('six hours on any other mode (zelfconsumptie, Homey) without Live', () => {
    for (const tile of ['self', 'homey', 'standby-ish']) {
      expect(readCadence(tile)).toEqual({
        everyMs: SAFETY_READ_MS,
        reason: 'safety',
      });
    }
    expect(SAFETY_READ_MS).toBe(6 * HOUR);
  });

  it('hourly while Live steers, whatever the tile', () => {
    for (const tile of ['self', 'homey', 'device', null]) {
      expect(readCadence(tile, true)).toEqual({
        everyMs: READ_EVERY_MS,
        reason: 'hourly',
      });
    }
  });
});

describe('nextControlRead with the tile (0.6.1)', () => {
  it('not on Sunpura AI: six hours later, or 00:10 when that comes first', () => {
    const last = T + 2 * MIN;
    expect(
      nextControlRead(readAt(last), T, last, ZONE, { tile: 'self' })
    ).toEqual({ atMs: last + SAFETY_READ_MS, reason: 'safety' });
    // 21:00 Amsterdam: 00:10 comes before 03:00.
    const evening = at('2026-12-18T20:00:00Z');
    expect(
      nextControlRead(readAt(evening), T, evening, ZONE, { tile: 'homey' })
    ).toEqual({ atMs: at('2026-12-18T23:10:00Z'), reason: 'midnight' });
  });

  it('on Sunpura AI: hourly, as before', () => {
    const last = T + 2 * MIN;
    expect(
      nextControlRead(readAt(last), T, last, ZONE, { tile: 'device' })
    ).toEqual({ atMs: last + READ_EVERY_MS, reason: 'hourly' });
  });

  it('the tile went to Sunpura AI: one read three minutes later', () => {
    const last = T + 2 * MIN;
    const sw = last + 40 * MIN;
    expect(
      nextControlRead(readAt(last), T, sw, ZONE, {
        tile: 'device',
        aiSwitchAtMs: sw,
      })
    ).toEqual({ atMs: sw + AI_SWITCH_READ_MS, reason: 'ai_switch' });
    expect(AI_SWITCH_READ_MS).toBe(3 * MIN);
  });

  it('a switch right after a read still keeps the 15-minute gap', () => {
    const last = T + 2 * MIN;
    const sw = last + MIN;
    expect(
      nextControlRead(readAt(last), T, sw, ZONE, {
        tile: 'device',
        aiSwitchAtMs: sw,
      })
    ).toEqual({ atMs: last + MIN_GAP_MS, reason: 'ai_switch' });
  });

  it('a switch from before the last read is done', () => {
    const last = T + 30 * MIN;
    expect(
      nextControlRead(readAt(last), T, last, ZONE, {
        tile: 'device',
        aiSwitchAtMs: T + 10 * MIN,
      })
    ).toEqual({ atMs: last + READ_EVERY_MS, reason: 'hourly' });
  });

  it('no answer twice: the six-hour pause wins over a switch', () => {
    const last = T + 2 * MIN;
    expect(
      nextControlRead(readAt(last, 2), T, last, ZONE, {
        tile: 'device',
        aiSwitchAtMs: last + MIN,
      })
    ).toEqual({ atMs: last + NO_ANSWER_PAUSE_MS, reason: 'retry' });
  });
});
