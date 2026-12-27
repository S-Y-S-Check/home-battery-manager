import { describe, expect, it } from 'vitest';
import { nextCounter, startCounter, type CounterTrack } from './counter';

const T0 = Date.UTC(2026, 11, 24, 1, 0, 0);
const POLL = 10_000;

/** One reading every 10 s; the total on the tile after each of them. */
function run(
  totals: readonly number[],
  start: CounterTrack = startCounter(null),
  everyMs = POLL
): (number | null)[] {
  let track = start;
  return totals.map((kWh, i) => {
    track = nextCounter(track, kWh, T0 + i * everyMs);
    return track.kWh;
  });
}
const times = (count: number, kWh: number): number[] =>
  Array<number>(count).fill(kWh);

describe('nextCounter', () => {
  it('a total that rises or stays goes on as it was read', () => {
    const rising = Array.from({ length: 500 }, (_, i) => 23.4 + i / 1000);
    expect(run(rising)).toEqual(rising);
    expect(run([5, 5, 5.001], startCounter(4.9))).toEqual([5, 5, 5.001]);
    // Any total after a restart: how long the app was away is not known.
    expect(run([900], startCounter(1))).toEqual([900]);
    // The largest use the plug can have, and a long time away.
    expect(run([5, 9, 13], startCounter(1), 3_600_000)).toEqual([5, 9, 13]);
    expect(run([5, 101], undefined, 24 * 3_600_000)).toEqual([5, 101]);
  });

  it('0 between two good totals never reaches Homey', () => {
    expect(run([23.437, 0, 23.44])).toEqual([23.437, 23.437, 23.44]);
    // Nor after a restart: what the tile had still counts.
    expect(run([0, 23.44], startCounter(23.437))).toEqual([23.437, 23.44]);
  });

  // Believed at once, it stayed in Homey for the five minutes of a lower one.
  it('one total that is higher than can be never reaches Homey', () => {
    expect(run([23.437, 99_999, ...times(40, 23.438)])).toEqual([
      23.437,
      23.437,
      ...times(40, 23.438),
    ]);
    // One that stays is taken over, as a lower one.
    expect(run([23.437, ...times(31, 50)]).indexOf(50)).toBe(30);
  });

  it('a clock that goes back holds up no ordinary total', () => {
    const track = nextCounter(startCounter(null), 23.437, T0);
    const back = nextCounter(track, 23.44, T0 - 3_600_000);
    expect(back.kWh).toBe(23.44);
    expect(nextCounter(back, 23.45, T0 - 3_590_000).kWh).toBe(23.45);
  });

  it('rounding is no lower total', () => {
    expect(run([23.437, ...times(60, 23.436), 23.438]).slice(-2)).toEqual([
      23.437, 23.438,
    ]);
  });

  it('a lower total that stays is taken over after 30 readings, 5 minutes', () => {
    const shown = run([23.437, ...times(31, 0.2)]);
    expect(shown.indexOf(0.2)).toBe(30);
    // Also when it rises meanwhile, as it does with 2 kW behind the plug.
    const used = Array.from({ length: 40 }, (_, i) => 0.2 + i * 0.0056);
    expect(run([23.437, ...used]).indexOf(used[29]!)).toBe(30);
    // Many readings within a moment are not five minutes.
    expect(run([23.437, ...times(31, 0.2)], undefined, 1_000).at(-1)).toBe(
      23.437
    );
  });

  it('exactly 0 is never taken over, the first use after it is', () => {
    expect(run([23.437, ...times(400, 0)]).at(-1)).toBe(23.437);
    expect(run([23.437, ...times(400, 0), 0.001]).at(-1)).toBe(0.001);
  });

  it('lower totals that do not agree with each other are never believed', () => {
    const odd = Array.from({ length: 200 }, (_, i) => [1, 9, 4][i % 3]!);
    expect(run([23.437, ...odd]).at(-1)).toBe(23.437);
    const jumping = Array.from({ length: 100 }, (_, i) => i / 5);
    expect(run([23.437, ...jumping]).at(-1)).toBe(23.437);
  });

  it('one good total in between starts the count again', () => {
    expect(
      run([23.437, ...times(29, 0.2), 23.437, ...times(29, 0.2)]).at(-1)
    ).toBe(23.437);
  });
});

it('startCounter takes only a number from the tile', () => {
  expect(startCounter(3.2)).toEqual({ kWh: 3.2, atMs: null, odd: null });
  for (const none of [null, undefined, '3', Number.NaN]) {
    expect(startCounter(none).kWh).toBeNull();
  }
});
