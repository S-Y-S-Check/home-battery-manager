import { describe, expect, it } from 'vitest';
import {
  meterVersionMajor,
  P1_FAST_CHANGES,
  P1_FAST_INTERVAL_MS,
  P1_PACE_RECHECK_MS,
  P1_PACE_WINDOW_MS,
  P1_SLOW_INTERVAL_MS,
  P1ReadPace,
  parseReadIntervalChoice,
} from './interval';

const T0 = Date.UTC(2026, 11, 17, 20, 0, 0);

/**
 * Feeds the pace one frame per read for `ms`, asking it for the pause each
 * time, as the poller does. `valueAt` gives the meter's value at a time:
 * a new value is a new telegram.
 */
function run(
  pace: P1ReadPace,
  fromMs: number,
  ms: number,
  valueAt: (t: number) => number,
  version: string | null = '4.2'
): { reads: number; endMs: number; pauses: number[] } {
  let t = fromMs;
  let reads = 0;
  const pauses: number[] = [];
  while (t < fromMs + ms) {
    pace.observe(String(valueAt(t)), version, t);
    reads += 1;
    const pause = pace.intervalMs();
    pauses.push(pause);
    t += pause;
  }
  return { reads, endMs: t, pauses };
}

/** A meter whose page changes every `periodS` seconds. */
const every =
  (periodS: number) =>
  (t: number): number =>
    Math.floor((t - T0) / (periodS * 1000));

describe('parseReadIntervalChoice', () => {
  it('reads the dropdown ids, also as numbers', () => {
    for (const id of ['auto', '1', '2', '5', '10', '30']) {
      expect(parseReadIntervalChoice(id)).toBe(id);
    }
    expect(parseReadIntervalChoice(5)).toBe('5');
  });

  it('is automatic for a device paired before the setting existed, or garbage', () => {
    for (const value of [undefined, null, '', '3', 0, 'fast', {}, []]) {
      expect(parseReadIntervalChoice(value)).toBe('auto');
    }
  });
});

describe('meterVersionMajor', () => {
  it('reads the DSMR version as the meter sends it', () => {
    expect(meterVersionMajor('4.2')).toBe(4);
    expect(meterVersionMajor('5.0')).toBe(5);
    expect(meterVersionMajor('5')).toBe(5);
    expect(meterVersionMajor(' 5.0.2 ')).toBe(5);
  });

  it('reads the DSMR telegram style without a dot (42, 50)', () => {
    expect(meterVersionMajor('42')).toBe(4);
    expect(meterVersionMajor('50')).toBe(5);
  });

  it('gives null without a version', () => {
    for (const v of [null, '', 'NULL', 'v5', '.5']) {
      expect(meterVersionMajor(v)).toBeNull();
    }
  });
});

describe('P1ReadPace', () => {
  it('reads at the chosen fixed interval, whatever the meter does', () => {
    for (const [choice, ms] of [
      ['1', 1_000],
      ['2', 2_000],
      ['5', 5_000],
      ['10', 10_000],
      ['30', 30_000],
    ] as const) {
      const pace = new P1ReadPace(choice);
      run(pace, T0, 120_000, every(1), '5.0');
      expect(pace.intervalMs()).toBe(ms);
      expect(pace.reason()).toBe('setting');
    }
  });

  it('reads every second for a DSMR 5 meter', () => {
    const pace = new P1ReadPace('auto');
    const { pauses } = run(pace, T0, 30 * 60_000, every(10), '5.0');
    expect(new Set(pauses)).toEqual(new Set([P1_FAST_INTERVAL_MS]));
    expect(pace.reason()).toBe('meter_version');
  });

  it('looks for a minute at a DSMR 4.2 meter, then reads every 10 s', () => {
    const pace = new P1ReadPace('auto');
    const first = run(pace, T0, P1_PACE_WINDOW_MS, every(10));
    // One read a second during the look.
    expect(first.reads).toBeGreaterThanOrEqual(60);
    expect(pace.reason()).toBe('looking');
    run(pace, first.endMs, 1_000, every(10));
    expect(pace.intervalMs()).toBe(P1_SLOW_INTERVAL_MS);
    expect(pace.reason()).toBe('slow');
  });

  it('looks again after 6 hours, not before', () => {
    const pace = new P1ReadPace('auto');
    const look = run(pace, T0, P1_PACE_WINDOW_MS + 1_000, every(10));
    const quiet = run(pace, look.endMs, P1_PACE_RECHECK_MS - 20_000, every(10));
    expect(new Set(quiet.pauses)).toEqual(new Set([P1_SLOW_INTERVAL_MS]));
    run(pace, quiet.endMs, 40_000, every(10));
    expect(pace.reason()).toBe('looking');
    expect(pace.intervalMs()).toBe(P1_FAST_INTERVAL_MS);
  });

  it('reads every second once the values change faster than every 10 s', () => {
    const pace = new P1ReadPace('auto');
    // No version (or an old one), but a new value every second.
    const look = run(pace, T0, P1_PACE_WINDOW_MS + 1_000, every(1), null);
    expect(pace.reason()).toBe('seen_fast');
    const after = run(pace, look.endMs, 10 * 60_000, every(1), null);
    expect(new Set(after.pauses)).toEqual(new Set([P1_FAST_INTERVAL_MS]));
  });

  it('goes back to 10 s within about a minute when the meter slows down', () => {
    const pace = new P1ReadPace('auto');
    const fast = run(pace, T0, 3 * 60_000, every(1), null);
    expect(pace.reason()).toBe('seen_fast');
    run(pace, fast.endMs, 2 * P1_PACE_WINDOW_MS + 2_000, every(10), null);
    expect(pace.reason()).toBe('slow');
    expect(pace.intervalMs()).toBe(P1_SLOW_INTERVAL_MS);
  });

  it('does not take a 10 s page that changes its fields in two steps for fast', () => {
    const pace = new P1ReadPace('auto');
    // Power at the telegram, the counters a second later: two changes per
    // 10 s, so at most 14 in a minute.
    const twoStep = (t: number): number => {
      const s = Math.floor((t - T0) / 1000);
      return Math.floor(s / 10) * 2 + (s % 10 >= 1 ? 1 : 0);
    };
    run(pace, T0, P1_PACE_WINDOW_MS + 2_000, twoStep);
    expect(pace.reason()).toBe('slow');
  });

  it('needs exactly P1_FAST_CHANGES changes in one look', () => {
    const changesIn = (count: number): string => {
      const pace = new P1ReadPace('auto');
      let t = T0;
      let value = 0;
      pace.observe('0', '4.2', t); // starts the look
      for (let i = 1; i <= 60; i += 1) {
        t += 1_000;
        if (i <= count) value += 1;
        pace.observe(String(value), '4.2', t);
      }
      return pace.reason();
    };
    expect(changesIn(P1_FAST_CHANGES - 1)).toBe('slow');
    expect(changesIn(P1_FAST_CHANGES)).toBe('seen_fast');
  });

  it('starts afresh when the setting changes', () => {
    const pace = new P1ReadPace('auto');
    run(pace, T0, P1_PACE_WINDOW_MS + 1_000, every(10));
    expect(pace.reason()).toBe('slow');
    pace.setChoice('2');
    expect(pace.intervalMs()).toBe(2_000);
    pace.setChoice('auto');
    expect(pace.setting).toBe('auto');
    // The next frame starts a new look at once.
    pace.observe('x', '4.2', T0 + 2 * P1_PACE_WINDOW_MS);
    expect(pace.reason()).toBe('looking');
  });
});
