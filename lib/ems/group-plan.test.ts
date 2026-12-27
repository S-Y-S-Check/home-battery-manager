import { describe, expect, it } from 'vitest';
import { DEFAULT_GROUP } from './group-guard';
import { intText } from './amount';
import { groupPlan, groupPlanText } from './group-plan';

// The owner's group (13-12): 16 A = 3 680 W, washing machine and dishwasher on it.
const GROUP = {
  ...DEFAULT_GROUP,
  shared: true,
  amps: 16,
  plugs: ['wm', 'dw', 'kk'],
};

describe('the plan looks ahead on the group (0.4.25)', () => {
  it('caps charging while a run on the group draws power', () => {
    const g = groupPlan(
      GROUP,
      [{ id: 'wm', name: 'Wasmachine', w: [2300, 2300, 200, 0] }],
      4
    )!;
    // 3 680 − 2 300 − 200 = 1 180 → 1 150 W; 3 680 − 200 − 200 → 3 250 W.
    expect(g.caps).toEqual([1150, 1150, 3250, Infinity]);
    expect(g).toMatchObject({ quarters: 3, minW: 1150, names: ['Wasmachine'] });
    expect(groupPlanText(g)).toBe(
      '45 min langzamer laden, op zijn laagst 1.150 W (Wasmachine)'
    );
    // 0.6.7: with Homey in English.
    expect(groupPlanText(g, 'en')).toBe(
      '45 min of slower charging, down to 1,150 W (Wasmachine)'
    );
  });

  it('0.4.27: by the most a run draws; room for full charging is no cap', () => {
    // The owner's washing machine, three runs: per quarter the highest, with the
    // quarters next to it (`heatW`).
    const w = [1264, 2348, 2348, 2348, 956, 152, 152];
    const wm = [{ id: 'wm', name: 'Wasmachine', w }];
    expect(groupPlan(GROUP, wm, 7)!.caps).toEqual([
      2200, 1100, 1100, 1100, 2500, 3300, 3300,
    ]);
    const g = groupPlan(GROUP, wm, 7, 2400)!;
    expect(g.caps).toEqual([
      2200,
      1100,
      1100,
      1100,
      Infinity,
      Infinity,
      Infinity,
    ]);
    expect(g).toMatchObject({ quarters: 4, minW: 1100 });
    expect(
      groupPlan(GROUP, [{ id: 'wm', name: 'Wasmachine', w: [152] }], 1, 2400)
    ).toBeNull();
  });

  it('two heating runs together: no room, no charging', () => {
    const g = groupPlan(
      GROUP,
      [
        { id: 'wm', name: 'Wasmachine', w: [2300] },
        { id: 'dw', name: 'Vaatwasser', w: [2490] },
      ],
      1
    )!;
    expect(g.caps).toEqual([0]);
    expect(groupPlanText(g)).toBe(
      '15 min langzamer laden, soms even niet (Wasmachine, Vaatwasser)'
    );
    expect(groupPlanText(g, 'en')).toBe(
      '15 min of slower charging, at times not at all (Wasmachine, Vaatwasser)'
    );
  });

  it('0.4.28: a run seen by two plugs, one behind the other, counts once', () => {
    const runs = [
      { id: 'kk', name: 'Washok', w: [2350, 2000, 0] },
      { id: 'wm', name: 'Wasmachine', w: [2300, 2300, 0] },
      { id: 'dw', name: 'Vaatwasser', w: [0, 100, 0] },
    ];
    const g = groupPlan(GROUP, runs, 3, 2400, new Map([['wm', 'kk']]))!;
    // 3 680 − 2 350 − 200 → 1 100 W; 3 680 − 2 300 − 100 − 200 → 1 050 W.
    expect(g.caps).toEqual([1100, 1050, Infinity]);
    expect(g.names).toEqual(['Washok', 'Wasmachine', 'Vaatwasser']);
    const first = [runs[0]!, runs[1]!].map(r => ({ ...r, w: [r.w[0]!] }));
    expect(
      groupPlan(GROUP, first, 1, 2400, new Map([['wm', 'kk']]))!.names
    ).toEqual(['Washok']);
    // Not known what sits behind what: added up, as before.
    expect(groupPlan(GROUP, runs, 3, 2400)!.caps).toEqual([0, 0, Infinity]);
  });

  it('nothing on its own group, nothing running there: no caps', () => {
    const wm = [{ id: 'wm', name: 'Wasmachine', w: [2300] }];
    expect(groupPlan({ ...GROUP, shared: false }, wm, 1)).toBeNull();
    expect(groupPlan({ ...GROUP, plugs: ['dw'] }, wm, 1)).toBeNull();
    expect(
      groupPlan(GROUP, [{ id: 'wm', name: 'Wasmachine', w: [0, 0] }], 2)
    ).toBeNull();
  });

  it('writes watts as the app does', () => {
    expect(intText(1150, 'nl')).toBe('1.150');
    expect(intText(2400, 'en')).toBe('2,400');
    expect(intText(950, 'nl')).toBe('950');
    expect(intText(0, 'nl')).toBe('0');
  });
});
