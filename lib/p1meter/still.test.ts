import { describe, expect, it } from 'vitest';
import type { P1Counters, P1Reading } from './reading';
import { P1_STILL_GAP_MS, P1_STILL_MIN_MS, P1StillWatch } from './still';

/**
 * 0.6.9: a page that keeps the same telegram (P1-1). A false alarm is worse
 * than a late one, so most of this is about what must stay quiet.
 */

const counters = (over: Partial<P1Counters> = {}): P1Counters => ({
  consumed: 26867.448,
  returned: 4500.719,
  consumedT1: 13482.629,
  consumedT2: 13384.819,
  producedT1: 1211.021,
  producedT2: 3289.698,
  ...over,
});
const NONE: P1Counters = {
  consumed: null,
  returned: null,
  consumedT1: null,
  consumedT2: null,
  producedT1: null,
  producedT2: null,
};
const reading = (powerW: number, c = counters()): P1Reading => ({
  powerW,
  phasesW: [powerW, 0, 0],
  counters: c,
});

/** Minutes until the same frame is called still; null = never in a day. */
function stillAfterMin(r: P1Reading, everyMs = 10_000): number | null {
  const watch = new P1StillWatch();
  for (let t = 0; t <= 86_400_000; t += everyMs) {
    if (watch.see('same', r, t)) return t / 60_000;
  }
  return null;
}

describe('P1StillWatch: a page that hangs', () => {
  it.each([
    [2400, 2],
    [500, 2.5],
    [250, 4.8],
    [100, 12],
    [-500, 2.5],
  ])('%i W is noticed after about %f minutes', (w, min) => {
    expect(stillAfterMin(reading(w))).toBeCloseTo(min, 0);
    expect(stillAfterMin(reading(w), 1_000)).toBeCloseTo(min, 0);
    expect(stillAfterMin(reading(w), 30_000)).not.toBeNull();
  });

  it('stays so, also over a gap, until the page changes', () => {
    const watch = new P1StillWatch();
    let t = 0;
    while (!watch.see('a', reading(500), t)) t += 10_000;
    expect(watch.see('a', reading(500), t + 3_600_000)).toBe(true);
    expect(watch.see('b', reading(510), t + 3_610_000)).toBe(false);
    expect(watch.see('b', reading(510), t + 3_620_000)).toBe(false);
  });
});

describe('P1StillWatch: no false alarm', () => {
  it('a load that is exactly constant for six hours: its counter moves', () => {
    let alarms = 0;
    let frames = 0;
    for (const everyMs of [1_000, 10_000, 30_000]) {
      // What the counters show: per Wh, or per 10 or 100 Wh.
      for (const stepWh of [1, 10, 100]) {
        for (const w of [1, 5, 30, 100, 250, 2_780, 9_000, 17_000, -5, -600]) {
          const watch = new P1StillWatch();
          let wh = 26_867_448;
          for (let t = 0; t < 6 * 3_600_000; t += everyMs) {
            wh += (Math.abs(w) * everyMs) / 3_600_000;
            const kWh = (Math.floor(wh / stepWh) * stepWh) / 1000;
            const c = { ...NONE, [w > 0 ? 'consumed' : 'returned']: kWh };
            frames++;
            if (watch.see(`${w}/${kWh}`, reading(w, c), t)) alarms++;
          }
        }
      }
    }
    expect(frames).toBeGreaterThan(600_000);
    expect(alarms).toBe(0);
  });

  it('nothing to compare with: no power, no counter, or one that is not kept', () => {
    expect(stillAfterMin(reading(0))).toBeNull();
    expect(stillAfterMin(reading(500, NONE))).toBeNull();
    // One tariff counter alone may be the one that does not run now.
    expect(
      stillAfterMin(reading(500, { ...NONE, consumedT1: 13482.629 }))
    ).toBeNull();
    expect(
      stillAfterMin(
        reading(-500, counters({ returned: 0, producedT1: 0, producedT2: 0 }))
      )
    ).toBeNull();
    // A few watts say little: hours, not minutes.
    expect(stillAfterMin(reading(3))!).toBeGreaterThan(300);
  });

  it('a clock that jumps, and a page that was not read for a while', () => {
    for (const jump of [P1_STILL_GAP_MS, P1_STILL_GAP_MS + 1, 3_600_000, -5]) {
      const watch = new P1StillWatch();
      expect(watch.see('a', reading(9_000), 1_000_000)).toBe(false);
      expect(watch.see('a', reading(9_000), 1_000_000 + jump)).toBe(false);
      expect(watch.see('a', reading(9_000), 1_010_000 + jump)).toBe(false);
    }
    // Asked once a minute: never long enough in one go.
    expect(stillAfterMin(reading(9_000), 60_000)).toBeNull();
    expect(P1_STILL_MIN_MS).toBeGreaterThan(2 * P1_STILL_GAP_MS);
  });
});
