import { describe, expect, it } from 'vitest';
import {
  checkStill,
  parseStillTrack,
  PLUG_STILL_MS,
  STILL_GAP_MS,
  type StillTrack,
} from './still';
import type { PlugMeasured } from './reading';

const MIN = 60_000;
const POLL = 10_000;
const T0 = Date.UTC(2026, 11, 22, 22, 0, 0);
const IDLE: PlugMeasured = {
  voltage: 244.7,
  current: 0,
  power: 0,
  usage: 0,
  total: 23.437,
};

const STANDS = { measured: IDLE, on: true };

/** One reading every 10 s; the track after each of them. */
function run(
  minutes: number,
  value: (i: number) => Partial<PlugMeasured>,
  track: StillTrack | null = null,
  from = T0,
  on: boolean | null = true
): (StillTrack | null)[] {
  return Array.from({ length: (minutes * MIN) / POLL + 1 }, (_, i) => {
    const measured = { ...IDLE, ...value(i) };
    return (track = checkStill(track, { measured, on }, from + i * POLL));
  });
}

describe('checkStill', () => {
  it('0 W and not even the voltage moves: hangs after ten minutes', () => {
    const steps = run(11, () => ({}));
    expect(PLUG_STILL_MS).toBe(10 * MIN);
    const first = steps.findIndex(step => step?.still);
    expect(first * POLL).toBe(10 * MIN);
    expect(steps[first]!.sinceMs).toBe(T0);
  });

  it('a real plug at 0 W: its voltage moves, so it is fine for hours', () => {
    // Measured: 244.5 to 244.7 V within 20 s.
    const steps = run(240, i => ({ voltage: [244.5, 244.7, 244.6][i % 3]! }));
    expect(steps.some(step => step?.still)).toBe(false);
    // Also when it changes only once every nine minutes.
    const slow = run(240, i => ({ voltage: 244 + (Math.floor(i / 54) % 2) }));
    expect(slow.some(step => step?.still)).toBe(false);
  });

  it('a load that hangs with everything else', () => {
    const steps = run(11, () => ({ power: 455.2, current: 1.9 }));
    expect(steps.at(-1)!.still).toBe(true);
  });

  it('is over with the first value that moves', () => {
    const stuck = run(11, () => ({})).at(-1)!;
    const next = checkStill(
      stuck,
      { measured: { ...IDLE, voltage: 244.6 }, on: true },
      T0 + 12 * MIN
    );
    expect(next).toMatchObject({ still: false, sinceMs: T0 + 12 * MIN });
  });

  it('without a voltage 0 W is never called stuck, a load is', () => {
    for (const voltage of [null, 0]) {
      expect(run(60, () => ({ voltage })).at(-1)).toBeNull();
      const loaded = run(11, () => ({ voltage, power: 60 }));
      expect(loaded.at(-1)!.still).toBe(true);
    }
  });

  // 0.6.9: unavailable, Homey blocks the button to turn it on again.
  it('off at 0 W is never called stuck, also when its voltage stands still', () => {
    expect(run(240, () => ({}), null, T0, false).at(-1)).toBeNull();
    // On again it is judged as before, from then on.
    const on = run(11, () => ({}), null, T0 + 240 * MIN);
    expect(on.findIndex(step => step?.still) * POLL).toBe(10 * MIN);
    // What hung before it was turned off does not keep it away either.
    const stuck = run(11, () => ({})).at(-1)!;
    expect(
      checkStill(stuck, { measured: IDLE, on: false }, T0 + 12 * MIN)
    ).toBeNull();
  });

  it('off with a rest below 1 W is off as well', () => {
    for (const power of [0.04, 0.3, -0.5]) {
      expect(run(60, () => ({ power }), null, T0, false).at(-1)).toBeNull();
      // On, it is a load.
      expect(run(11, () => ({ power })).at(-1)!.still).toBe(true);
    }
    expect(run(11, () => ({ power: 1 }), null, T0, false).at(-1)!.still).toBe(
      true
    );
  });

  it('off with a power that stands still hangs, and so does "unknown" at 0 W', () => {
    const load = run(11, () => ({ power: 455.2 }), null, T0, false);
    expect(load.at(-1)!.still).toBe(true);
    expect(run(11, () => ({}), null, T0, null).at(-1)!.still).toBe(true);
  });

  it('the same value after a time without readings starts again', () => {
    const before = run(8, () => ({})).at(-1)!;
    const later = before.seenMs + STILL_GAP_MS + 1;
    expect(checkStill(before, STANDS, later)).toMatchObject({
      still: false,
      sinceMs: later,
    });
    // What hung already still does, also after a restart.
    const stuck = run(11, () => ({})).at(-1)!;
    const kept = parseStillTrack(JSON.parse(JSON.stringify(stuck)));
    expect(checkStill(kept, STANDS, T0 + 300 * MIN)).toMatchObject({
      still: true,
      sinceMs: T0,
    });
  });

  it('starts again when the clock goes back', () => {
    const before = run(8, () => ({})).at(-1)!;
    expect(checkStill(before, STANDS, T0)?.sinceMs).toBe(T0);
    expect(checkStill(before, STANDS, T0 - 1)?.sinceMs).toBe(T0 - 1);
  });
});

it('parseStillTrack takes only a complete track that hung', () => {
  const track = { values: '{}', sinceMs: 1, seenMs: 2, still: true };
  expect(parseStillTrack(track)).toEqual(track);
  for (const bad of [
    undefined,
    null,
    'x',
    { ...track, still: false },
    { ...track, values: 1 },
    { ...track, sinceMs: '1' },
    { ...track, seenMs: undefined },
  ]) {
    expect(parseStillTrack(bad)).toBeNull();
  }
});
