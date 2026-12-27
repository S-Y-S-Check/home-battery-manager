import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileStorage } from '../db/file-storage';
import type { ContextRow } from '../db/types';
import { runsLabel } from './app-steered';
import { EVAL_KEY, EVAL_SOURCE } from './evaluate-day';
import { EXEC_RUN_KEY, EXEC_SOURCE } from './exec-paper';
import { shadowReport } from './shadow-report';

/**
 * 0.7.0: who steered on a day that nobody named. Until 0.6.11 such a day was
 * "andere sturing", also when the app itself steered it, while tab Vandaag
 * said "de app stuurde" of every day as soon as it was Live now.
 */

const ZONE = 'Europe/Amsterdam';
const DAY = 86_400;
/** Midnight of 10-12-2026 in Amsterdam (winter: UTC+1). */
const D10 = Date.parse('2026-12-09T23:00:00Z') / 1000;

const run = (ts: number, live: boolean): ContextRow => ({
  ts,
  source: EXEC_SOURCE,
  key: EXEC_RUN_KEY,
  value: JSON.stringify({
    q: ts,
    a: 'S',
    m: 'D',
    sp: 0,
    ...(live && { lv: 1 }),
  }),
});
/** A day of runs, every 5 minutes; live(minute of the day). */
const day = (startS: number, live: (min: number) => boolean): ContextRow[] =>
  Array.from({ length: 288 }, (_, i) => run(startS + i * 300, live(i * 5)));

/** The name of 10-12 from these runs. */
const named = (rows: ContextRow[]): string | null =>
  runsLabel(rows, [D10, D10 + DAY]);

describe('runsLabel: one day from its own runs', () => {
  it('Live all day, also with a restart or an hour without the battery', () => {
    expect(named(day(D10, () => true))).toBe('de app (Live)');
    expect(named(day(D10, m => m < 600 || m > 660))).toBe('de app (Live)');
  });
  it('switched on or off that day: both, in the command of the day', () => {
    expect(named(day(D10, m => m >= 750))).toBe(
      'andere sturing → de app (Live)'
    );
    expect(named(day(D10, m => m < 750))).toBe(
      'de app (Live) → andere sturing'
    );
  });
  it('on Uit there are no runs at all: that time the app did not steer', () => {
    // Uit from 14:00 on, and Uit until 14:00.
    expect(named(day(D10, () => true).filter((_, i) => i < 168))).toBe(
      'de app (Live) → andere sturing'
    );
    expect(named(day(D10, () => true).filter((_, i) => i >= 168))).toBe(
      'andere sturing → de app (Live)'
    );
    // Live for the last hour of a day on Uit is no day of the app.
    expect(named(day(D10, () => true).filter((_, i) => i >= 276))).toBeNull();
    // More runs in a row, after a choice, are no more time.
    const often = Array.from({ length: 200 }, (_, i) => run(D10 + i, true));
    expect(named(often)).toBeNull();
  });
  it('a day of 25 or 23 hours is as long as it is', () => {
    const hours = (n: number): string | null => {
      const rows = Array.from({ length: n * 12 }, (_, i) =>
        run(D10 + i * 300, true)
      );
      return runsLabel(rows, [D10, D10 + n * 3600]);
    };
    expect(hours(25)).toBe('de app (Live)');
    expect(hours(23)).toBe('de app (Live)');
  });
  it('not steered, a few minutes tried, no runs or broken rows: nothing', () => {
    expect(named(day(D10, () => false))).toBeNull();
    expect(named(day(D10, m => m < 60))).toBeNull();
    expect(named([])).toBeNull();
    expect(
      named([
        { ...run(D10, true), value: 'x' },
        { ...run(D10, true), value: null },
      ])
    ).toBeNull();
  });
});

describe('the report: who steered each evaluated day', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const date = (k: number): string => `2026-12-${10 + k}`;
  /** Four evaluated days, 10 to 13-12: Live from the 12th 12:30 on. */
  const storage = (): FileStorage => {
    const dir = mkdtempSync(path.join(tmpdir(), 'hbm-steered-'));
    dirs.push(dir);
    const s = new FileStorage(dir);
    const rows: ContextRow[] = [];
    for (let k = 0; k < 4; k++) {
      rows.push(...day(D10 + k * DAY, m => k * 1440 + m >= 2 * 1440 + 750));
      rows.push({
        ts: D10 + (k + 1) * DAY + 600,
        source: EVAL_SOURCE,
        key: EVAL_KEY,
        value: JSON.stringify({
          v: 6,
          date: date(k),
          quarters: 96,
          planned: 96,
          prices: 'x',
          measured: { net: 3 },
          actual: { net: 3 },
          app: { net: 3 },
          self: { net: 3 },
          none: { cost: 3 },
        }),
      });
    }
    s.writeContext(rows);
    return s;
  };
  const steerOf = (s: FileStorage, steering: unknown) =>
    shadowReport(
      s,
      null,
      (D10 + 4 * DAY + 3600) * 1000,
      ZONE,
      null,
      7,
      undefined,
      [],
      steering
    ).steerOf;

  it('nobody named a period: the app knows its own days', () => {
    const s = storage();
    expect(steerOf(s, null)).toEqual({
      [date(0)]: 'andere sturing',
      [date(1)]: 'andere sturing',
      [date(2)]: 'andere sturing → de app (Live)',
      [date(3)]: 'de app (Live)',
    });
    // A day that is over is read once: the report is made every 5 minutes.
    const read = vi.spyOn(s, 'readContextFor');
    const reads = (): number =>
      read.mock.calls.filter(c => c[0][0] === EXEC_SOURCE).length;
    steerOf(s, null);
    expect(reads()).toBe(1); // the runs of the last days, as before
  });

  it('a day that was named keeps its name', () => {
    expect(
      steerOf(storage(), [{ from: '2026-12-11 00:00', label: 'Sunpura AI' }])
    ).toEqual({
      [date(0)]: 'andere sturing',
      [date(1)]: 'Sunpura AI',
      [date(2)]: 'Sunpura AI',
      [date(3)]: 'Sunpura AI',
    });
  });
});
