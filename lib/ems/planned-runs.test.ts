import { describe, expect, it } from 'vitest';
import {
  plannedStep,
  readPlanned,
  type PlannedInput,
  type PlannedRun,
  WATCH_MS,
} from './planned-runs';
import { isWaiting, waitingSince } from './run-watch';

const MIN = 60_000;
const T = Date.parse('2026-12-12T23:30:00+01:00');
const START = Date.parse('2026-12-13T04:15:00+01:00');

const run = (over: Partial<PlannedRun> = {}): PlannedRun => ({
  id: 'wm',
  startMs: START,
  setAtMs: T,
  src: 'page',
  ...over,
});

function step(list: PlannedRun[], over: Partial<PlannedInput> = {}) {
  return plannedStep(list, {
    nowMs: T,
    watchedMs: WATCH_MS,
    ids: ['wm', 'dw'],
    running: () => null,
    waiting: () => null,
    adviceStart: () => START,
    ...over,
  });
}
const wm = (x: { sinceMs: number; kwh?: number }) => (id: string) =>
  id === 'wm' ? x : null;

describe('runs set ready for later (0.4.27)', () => {
  it('keeps only well-formed entries, one per device', () => {
    expect(readPlanned(undefined)).toEqual([]);
    expect(readPlanned({ wm: 1 })).toEqual([]);
    expect(
      readPlanned([
        null,
        { id: 'bad id!', startMs: 1 },
        { id: 'wm', startMs: 'x' },
        { id: 'wm', startMs: 1 },
        { id: 'wm', startMs: START, setAtMs: T, src: 'plug', extra: 1 },
        { id: 'dw', startMs: 5, src: 'boss', off: true },
      ])
    ).toEqual([
      run({ src: 'plug' }),
      { id: 'dw', startMs: 5, setAtMs: 5, src: 'page', off: true },
    ]);
  });

  it('a waiting plug is added with the start of the advice, once', () => {
    const waiting = wm({ sinceMs: T - 10 * MIN });
    const a = step([], { waiting });
    expect(a).toEqual({ list: [run({ src: 'plug' })], changed: true });
    expect(step(a.list, { waiting, nowMs: T + 5 * MIN })).toEqual({
      list: a.list,
      changed: false,
    });
    // Set ready by hand wins; without an advice nothing is added.
    const own = [run({ startMs: START + 30 * MIN })];
    expect(step(own, { waiting }).list).toEqual(own);
    expect(step([], { waiting, adviceStart: () => null }).list).toEqual([]);
    // No longer waiting (switched off): gone.
    expect(step(a.list)).toEqual({ list: [], changed: true });
  });

  it('leaves the list when the run starts, not when the timer is set', () => {
    const list = [run()];
    const at = START + 2 * MIN;
    expect(step(list, { nowMs: at, running: wm({ sinceMs: at }) })).toEqual({
      list: [],
      changed: true,
    });
    // 33 W for a minute while the delayed start is set (12-12 23:22).
    expect(step(list, { running: wm({ sinceMs: T, kwh: 0 }) }).list).toEqual(
      list
    );
    // Started by hand earlier on: a real run.
    expect(step(list, { running: wm({ sinceMs: T, kwh: 0.3 }) }).list).toEqual(
      []
    );
  });

  it('still waiting after its time: moves along, at most once a quarter', () => {
    const waiting = wm({ sinceMs: T });
    const list = [run()];
    expect(step(list, { waiting, nowMs: START + 14 * MIN }).changed).toBe(
      false
    );
    const a = step(list, { waiting, nowMs: START + 16 * MIN });
    expect(a).toEqual({
      list: [run({ startMs: START + 15 * MIN })],
      changed: true,
    });
    expect(step(a.list, { waiting, nowMs: START + 21 * MIN }).changed).toBe(
      false
    );
  });

  it('shows nothing while it waits: forgotten an hour after its time', () => {
    const list = [run({ id: 'dw' })];
    expect(step(list, { nowMs: START + 59 * MIN }).list).toEqual(list);
    expect(step(list, { nowMs: START + 61 * MIN })).toEqual({
      list: [],
      changed: true,
    });
    // A device that no longer counts as one that can wait.
    expect(step(list, { ids: ['wm'] }).list).toEqual([]);
  });

  it('0.4.27: a restart of the app forgets neither "Toch niet" nor a waiting plug', () => {
    // 8 W on the plug all the time; the run watch starts at the first plan
    // run (minute 5 at most) and needs 10 minutes to see that it waits.
    for (const first of [0, 1, 4]) {
      for (const kept of [
        run({ off: true }),
        // Two hours after its time: an entry that is off never moves along.
        run({ off: true, startMs: T - 120 * MIN }),
        run({ src: 'plug' }),
      ]) {
        let since: number | null = null;
        let list = [kept];
        for (let m = first + 1; m <= 60; m++) {
          const nowMs = T + m * MIN;
          since = waitingSince(since, 8, nowMs, null, 1);
          if (m % 5 !== first) continue;
          const waits = isWaiting(since, nowMs);
          list = step(list, {
            nowMs,
            watchedMs: (m - first) * MIN,
            waiting: wm({ sinceMs: since ?? 0 }),
            ...(waits ? {} : { waiting: () => null }),
          }).list;
        }
        expect(list).toEqual([kept]);
      }
    }
    // Once the plug is watched for long enough it does not wait any more.
    const gone = step([run({ off: true })], { watchedMs: WATCH_MS });
    expect(gone.list).toEqual([]);
  });

  it('"Toch niet" holds as long as the plug shows it waiting', () => {
    const off = [run({ off: true })];
    const waiting = wm({ sinceMs: T });
    expect(step(off, { waiting, nowMs: START + 60 * MIN })).toEqual({
      list: off,
      changed: false,
    });
    expect(step(off)).toEqual({ list: [], changed: true });
  });
});
