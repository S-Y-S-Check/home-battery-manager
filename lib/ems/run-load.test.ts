import { describe, expect, it } from 'vitest';
import type { ApplianceView } from './appliances';
import { DEFAULT_GROUP } from './group-guard';
import { groupPlan } from './group-plan';
import { runLoad } from './run-load';

const Q = 900_000;
const T0 = Date.parse('2026-12-13T09:00:00Z'); // a quarter start

function view(
  id: string,
  role: ApplianceView['role'],
  shape: number[],
  kwh = shape.reduce((s, x) => s + x, 0),
  quarters = shape.length
): ApplianceView {
  return {
    id,
    name: id === 'wm' ? 'Wasmachine' : id === 'dw' ? 'Vaatwasser' : id,
    role,
    parent: null,
    className: null,
    learn: {
      n: 5,
      kwh,
      quarters,
      shape,
      peakW: 2300,
      startHours: Array<number>(24).fill(0),
      perWeek: 2,
      last: null,
    },
    advice: null,
    hours: null,
  };
}

// A washing machine: heating first (0,6 kWh a quarter), then washing.
const WM = view('wm', 'shift', [0.6, 0.6, 0.05, 0.05, 0.1, 0.05]);

describe('run load (0.4.24)', () => {
  it('gives what a run still uses per quarter, from where it is now', () => {
    // Started 20 minutes before t0: quarter 0 is in its second quarter.
    const r = runLoad([{ id: 'wm', sinceMs: T0 - 20 * 60_000 }], [WM], T0, 8);
    expect(r.w).toEqual([2400, 200, 200, 400, 200, 0, 0, 0]);
    expect(r.runs).toEqual([
      { name: 'Wasmachine', restKwh: 0.85, endMs: T0 - 20 * 60_000 + 6 * Q },
    ]);
  });

  it('adds two runs; a run longer than the learned one adds nothing', () => {
    const DW = view('dw', 'shift', [0.1, 0.6, 0.6, 0.1]);
    const r = runLoad(
      [
        { id: 'wm', sinceMs: T0 },
        { id: 'dw', sinceMs: T0 - 4 * Q },
      ],
      [WM, DW],
      T0,
      3
    );
    expect(r.w).toEqual([2400, 2400, 200]);
    expect(r.runs.map(x => x.name)).toEqual(['Wasmachine']);
    expect(runLoad([{ id: 'dw', sinceMs: T0 - 5 * Q }], [DW], T0, 3)).toEqual({
      w: [],
      runs: [],
      byId: {},
      heatById: {},
    });
  });

  it('without a learned shape: the learned kWh spread over its quarters', () => {
    const flat = view('dr', 'shift', [], 2, 4);
    const r = runLoad([{ id: 'dr', sinceMs: T0 }], [flat], T0, 5);
    expect(r.w).toEqual([2000, 2000, 2000, 2000, 0]);
  });

  it('only devices that can wait, with a learned run', () => {
    const fixed = view('kk', 'fixed', [0.5]);
    const none = { ...view('x', 'shift', [0.5]), learn: null };
    expect(
      runLoad(
        [
          { id: 'kk', sinceMs: T0 },
          { id: 'x', sinceMs: T0 },
          { id: 'gone', sinceMs: T0 },
        ],
        [fixed, none],
        T0,
        4
      )
    ).toEqual({ w: [], runs: [], byId: {}, heatById: {} });
  });
});

describe('the most a run draws, and planned runs (0.4.27)', () => {
  // The owner's washing machine as learned before 13-12 (mean, and the most).
  const own = view(
    'wm',
    'shift',
    [0.285, 0.117, 0.575, 0.205, 0.02, 0.032, 0.028]
  );
  own.learn!.heatW = [1264, 2348, 2348, 2348, 956, 152, 152];
  const GROUP = { ...DEFAULT_GROUP, shared: true, amps: 16, plugs: ['wm'] };
  const caps = (sinceMs: number, t0: number, n: number) => {
    const r = runLoad([{ id: 'wm', sinceMs }], [own], t0, n);
    return groupPlan(
      GROUP,
      Object.entries(r.heatById).map(([id, w]) => ({ id, name: id, w })),
      n
    )!.caps;
  };

  it('the night of 13-12: at 03:45 at most 1 150 W to charge with', () => {
    // It began at 03:24 and drew 2 295 W from 03:45 to 04:00; with the mean
    // learned run the battery kept 2 950 W there.
    const since = Date.parse('2026-12-13T03:24:00+01:00');
    const t0 = Date.parse('2026-12-13T03:30:00+01:00');
    const c = caps(since, t0, 4);
    expect(c[1]).toBeLessThanOrEqual(1150);
    expect(c[1]! + 2295).toBeLessThan(16 * 230);
    // Learned runs start at the quarter of the clock: so 03:30 too.
    expect(c[0]).toBe(1100);
  });

  it('without learned heat (an older view): the peak of the run', () => {
    const r = runLoad([{ id: 'wm', sinceMs: T0 }], [WM], T0, 7);
    // Never below the mean (2 400 W in the first two quarters).
    expect(r.heatById.wm).toEqual([2400, 2400, 2300, 2300, 2300, 2300, 0]);
  });

  it('a run planned for later starts in its own quarter', () => {
    const r = runLoad(
      [{ id: 'wm', sinceMs: T0 + 2 * Q, planned: true }],
      [own],
      T0,
      10
    );
    expect(r.w.slice(0, 5)).toEqual([0, 0, 1140, 468, 2300]);
    expect(r.heatById.wm!.slice(0, 5)).toEqual([0, 0, 1264, 2348, 2348]);
    expect(r.runs).toEqual([
      {
        name: 'Wasmachine',
        restKwh: 1.26,
        startMs: T0 + 2 * Q,
        endMs: T0 + 9 * Q,
      },
    ]);
    // Beyond the known prices: nothing yet.
    expect(
      runLoad([{ id: 'wm', sinceMs: T0 + 20 * Q, planned: true }], [own], T0, 8)
        .runs
    ).toEqual([]);
  });
});
