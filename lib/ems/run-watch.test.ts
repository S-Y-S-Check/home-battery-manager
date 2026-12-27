import { describe, expect, it } from 'vitest';
import {
  doneText,
  isBlip,
  isWaiting,
  resumeRun,
  waitingSince,
  watchStep,
  type WatchState,
} from './run-watch';

const MIN = 60_000;
const T0 = Date.parse('2026-12-13T09:00:00Z');

/** Feeds one reading per minute; returns the runs that ended. */
function feed(watts: Array<number | null>) {
  let state: WatchState | undefined;
  const done = [];
  for (const [i, w] of watts.entries()) {
    const r = watchStep(state, w, T0 + i * MIN);
    state = r.state;
    if (r.done) done.push({ at: i, ...r.done });
  }
  return { state: state!, done };
}

describe('a run in progress at a restart of the app (0.4.27)', () => {
  // The washing machine began at 10:20, the app restarts at 11:01 and knows
  // the plugs at 11:05; in the database three completed quarters.
  const FROM = T0 + 65 * MIN;
  const last = {
    start: (T0 + 15 * MIN) / 1000,
    quarters: 3,
    kwh: 0.9,
    peakW: 2280,
    shape: [0.2, 0.5, 0.2],
    open: true,
  };

  /** One reading a minute from 11:05 on, as app.ts does it. */
  function watch(known: typeof last | null, watts: Array<number | null>) {
    let state: WatchState | undefined;
    const done = [];
    for (const [m, w] of watts.entries()) {
      const now = FROM + m * MIN;
      const from = resumeRun(state, known, w, now, m * MIN);
      const r = watchStep(from, w, now);
      state = r.state;
      if (r.done) done.push(r.done);
    }
    return { state: state!, done };
  }
  const wash = Array<number>(50).fill(300);
  const still = Array<number>(16).fill(1);

  it('goes on from what the database knows, and ends as one run', () => {
    // No reading at first, then the drum stands still for a moment.
    const r = watch(last, [null, null, 4, 4, ...wash, ...still]);
    expect(r.done).toHaveLength(1);
    expect(doneText('Wasmachine', r.done[0]!)).toBe(
      'Wasmachine is klaar. Hij draaide 1 u 44 min en gebruikte 1,15 kWh.'
    );
    // Before: a run of 50 minutes with 0,25 kWh.
    expect(watch(null, [...wash, ...still]).done[0]).toMatchObject({
      kwh: 0.25,
      minutes: 50,
    });
  });

  it('a wash after it is a new one, also before the app learned again', () => {
    const next = Array<number>(5).fill(500);
    const { state } = watch(last, [...wash, ...still, ...next]);
    expect(state.startMs).toBe(FROM + 66 * MIN);
    expect(state.kwh).toBeLessThan(0.1);
  });

  it('not when it is over, draws nothing, or was seen too long ago', () => {
    const begins = (known: typeof last, w: number) =>
      watch(known, [w]).state.startMs;
    expect(begins(last, 400)).toBe(last.start * 1000);
    expect(begins({ ...last, open: false }, 400)).toBe(FROM);
    expect(begins({ ...last, start: last.start - 2700 }, 400)).toBe(FROM);
    expect(begins(last, 8)).toBeNull();
  });
});

describe('run watch: "beurt klaar" (0.4.16)', () => {
  it('a wash of 90 min with a 10 min soak: one run, done 15 min after', () => {
    const wash = [
      ...Array<number>(40).fill(500),
      ...Array<number>(10).fill(2), // soaking: not the end
      ...Array<number>(40).fill(500),
      ...Array<number>(20).fill(1),
    ];
    const { done, state } = feed(wash);
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({
      at: 105, // 15 min after the power fell at minute 90
      minutes: 90,
      peakW: 500,
      endMs: T0 + 90 * MIN,
    });
    // 80 min at 500 W (+ the soak at 2 W) ≈ 0,67 kWh.
    expect(done[0]!.kwh).toBeCloseTo(0.67, 2);
    expect(state.on).toBe(false);
  });

  it('a blip is no run, and no reading changes nothing', () => {
    expect(
      feed([...Array<number>(3).fill(800), ...Array<number>(20).fill(0)]).done
    ).toEqual([]);
    const { state } = feed([600, null, null, 600]);
    expect(state.on).toBe(true);
  });

  it('0.4.27: setting the delayed start (33 W for a minute) is no run', () => {
    const { state } = feed([1, 33, 8, 9]);
    expect(state.on).toBe(true); // the watch still waits 15 minutes
    expect(isBlip(state)).toBe(true);
    expect(isBlip(feed([1, 33]).state)).toBe(false);
    // A soak in the middle of a run is not one.
    expect(isBlip(feed([...Array<number>(20).fill(500), 2, 2]).state)).toBe(
      false
    );
  });

  it('says it in plain words', () => {
    expect(
      doneText('Wasmachine', {
        startMs: 0,
        endMs: 0,
        kwh: 1.25,
        minutes: 92,
        peakW: 2400,
      })
    ).toBe(
      'Wasmachine is klaar. Hij draaide 1 u 32 min en gebruikte 1,25 kWh.'
    );
    expect(
      doneText('Droger', {
        startMs: 0,
        endMs: 0,
        kwh: 0.5,
        minutes: 45,
        peakW: 900,
      })
    ).toBe('Droger is klaar. Hij draaide 45 min en gebruikte 0,50 kWh.');
  });
});

describe('waiting for a delayed start (0.4.27)', () => {
  /** One reading per minute; the minute from which it counts, or null. */
  function waits(
    watts: Array<number | null>,
    idleW: number | null = 0,
    runEnd: number | null = null
  ) {
    let since: number | null = null;
    for (const [i, w] of watts.entries()) {
      const now = T0 + i * MIN;
      since = waitingSince(since, w, now, runEnd, idleW);
      if (isWaiting(since, now)) return { at: i, since: (since! - T0) / MIN };
    }
    return null;
  }

  it('7-9 W for ten minutes, as the washing machine on 13-12', () => {
    expect(waits([1, 33, 9, 9, 7, 7, 8, 9, 7, 8, 8, 9, 7])).toEqual({
      at: 12,
      since: 2,
    });
    // A missing reading changes nothing; off in between does.
    expect(waits([9, 9, null, 9, 8, 7, 8, 8, 8, 8, 8])).toEqual({
      at: 10,
      since: 0,
    });
    expect(waits([9, 9, 9, 9, 9, 0, 9, 9, 9, 9, 9, 9])).toBeNull();
  });

  it('0.4.27: a plug that fell silent waits no longer after 15 minutes', () => {
    const since = T0 - 60 * MIN;
    const silent = (m: number) =>
      waitingSince(since, null, T0 + m * MIN, null, 1, T0);
    expect(silent(10)).toBe(since);
    expect(silent(16)).toBeNull();
    // No reading at all yet (the app just started).
    expect(waitingSince(null, null, T0, null, 1, null)).toBeNull();
  });

  it('not after a run, not below 5 W, not for a plug that is never still', () => {
    const after = Array<number>(60).fill(8);
    expect(waits(after, 0, T0 - 5 * MIN)).toBeNull();
    expect(waits(Array<number>(60).fill(4))).toBeNull();
    expect(waits(after, 6)).toBeNull();
    expect(waits(after, null)).toBeNull();
  });
});
