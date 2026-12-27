import { describe, expect, it } from 'vitest';
import type { DayLoad, LearnResult } from './learner';
import { hourly, profileTune, profileView } from './profile-view';

const flat = (w: number | null): Array<number | null> =>
  Array<number | null>(96).fill(w);

function day(
  date: string,
  source: DayLoad['source'],
  load: Array<number | null>
): DayLoad {
  return {
    date,
    wd: 'Fri',
    load,
    fallbackQuarters: 0,
    badQuarters: 0,
    source,
  };
}

function learned(over: Partial<LearnResult> = {}): LearnResult {
  return {
    profile: { werkdag: flat(400), weekend: flat(null) },
    days: [day('2026-12-11', 'quarters', flat(300))],
    used: ['2026-12-11'],
    skipped: [],
    n: { werkdag: 1, weekend: 0 },
    short: [],
    ...over,
  };
}

describe('the consumption profile per hour (0.4.27)', () => {
  it('takes the mean of each hour, null for an hour without a value', () => {
    const q = flat(200);
    q[4] = 100;
    q[5] = 300;
    q[6] = null;
    q[7] = 800;
    for (const k of [8, 9, 10, 11]) q[k] = null;
    const h = hourly(q);
    expect(h).toHaveLength(24);
    expect(h.slice(0, 4)).toEqual([200, 400, null, 200]);
  });

  it('gives each kind of day its line and its kWh, none without days', () => {
    const v = profileView(learned())!;
    expect(v.werkdag![12]).toBe(400);
    expect(v.kwh).toEqual({ werkdag: 9.6, weekend: null });
    expect(v.weekend).toBeNull();
    expect(v.n).toEqual({ werkdag: 1, weekend: 0 });
    expect(profileView(learned({ used: [] }))).toBeNull();
  });

  it('shows the newest day the app measured itself, not one from Insights', () => {
    const v = profileView(
      learned({
        days: [
          day('2026-12-03', 'insights', flat(900)),
          day('2026-12-04', 'insights', flat(900)),
          day('2026-12-05', 'quarters', flat(500)),
          day('2026-12-06', 'quarters', flat(600)),
        ],
        used: ['2026-12-04', '2026-12-05', '2026-12-06'],
      })
    )!;
    expect(v.last).toEqual({
      date: '2026-12-06',
      load: Array<number>(24).fill(600),
    });
    // Of the two Insights days one counts in the profile.
    expect(v.insights).toBe(1);
    const only = profileView(
      learned({ days: [day('2026-12-04', 'insights', flat(900))] })
    )!;
    expect(only.last).toBeNull();
  });

  it('0.5.6: without a tuned profile the view is that of 0.5.5', () => {
    const v = profileView(learned())!;
    expect('tune' in v).toBe(false);
    expect(v.werkdag).toEqual(Array<number>(24).fill(400));
  });

  it('0.5.6: shows the tuned profile and what was done, with names', () => {
    const tune = profileTune(
      true,
      {
        cap: {
          on: true,
          why: 'ok',
          kwhPerDay: 0.8,
          gainPct: 4.1,
          testDays: 21,
        },
        runs: {
          on: true,
          why: 'ok',
          ids: ['p1', 'p2'],
          n: 9,
          kwhPerDay: 0.6,
          skipped: 2,
        },
      },
      id => (id === 'p1' ? 'Wasmachine' : undefined)
    );
    expect(tune.runs.names).toEqual(['Wasmachine', 'p2']);
    const v = profileView(learned(), {
      profile: { werkdag: flat(350), weekend: flat(null) },
      tune,
    })!;
    expect(v.werkdag).toEqual(Array<number>(24).fill(350));
    expect(v.kwh.werkdag).toBe(8.4);
    expect(v.tune).toEqual(tune);
    // The last measured day stays the measured one.
    expect(v.last!.load).toEqual(Array<number>(24).fill(300));
  });
});
