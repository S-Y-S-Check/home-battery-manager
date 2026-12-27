import { describe, expect, it } from 'vitest';
import type { ApplianceView } from './appliances';
import {
  believedParents,
  DEFAULT_GROUP,
  doubted,
  doubtStep,
  groupLoad,
  type GroupDoubt,
  type GroupPlugReading,
} from './group-guard';
import { chargeRoom, groupPlan } from './group-plan';
import { groupStarts } from './group-start';
import { runLoad, type RunningRun, type RunLoad } from './run-load';

/**
 * 0.4.29: what looks ahead (the expected use, the cap on the group,
 * the start advice) counts plugs behind plugs as the group guard does, also
 * when the guard does not believe the setting.
 */

const Q = 900_000;
const T0 = Date.parse('2026-12-16T09:00:00Z');

/** mulberry32: the same numbers on every run. */
function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = rng(20261216);
const int = (n: number): number => Math.floor(rnd() * n);

function view(id: string, shape: number[], heat: boolean): ApplianceView {
  return {
    id,
    name: `naam ${id}`,
    role: rnd() < 0.9 ? 'shift' : 'fixed',
    parent: null,
    className: null,
    learn: {
      n: 5,
      kwh: rnd() < 0.05 ? 0 : 1 + rnd(),
      quarters: shape.length || 1 + int(6),
      shape,
      peakW: int(2500),
      ...(heat ? { heatW: shape.map(() => int(2500)) } : {}),
      startHours: Array<number>(24).fill(0),
      perWeek: 2,
      last: null,
    },
    advice: null,
    hours: null,
  };
}

interface World {
  ids: string[];
  views: ApplianceView[];
  running: RunningRun[];
  parents: Map<string, string>;
  t0: number;
  n: number;
}
function world(): World {
  const ids = Array.from({ length: 1 + int(6) }, (_, k) => `p${k}`);
  const views = ids.map(id =>
    view(
      id,
      Array.from({ length: int(8) }, () => (rnd() < 0.2 ? 0 : rnd() * 0.7)),
      rnd() < 0.7
    )
  );
  const running = ids
    .filter(() => rnd() < 0.8)
    .map(id => ({
      id,
      sinceMs: T0 + Math.round((rnd() * 10 - 5) * Q),
      ...(rnd() < 0.3 ? { planned: true } : {}),
    }));
  // Also past plugs that do not run, or are not on the group ("u0").
  const all = [...ids, 'u0'].sort(() => rnd() - 0.5);
  const parents = new Map<string, string>();
  all.forEach((id, k) => {
    if (k > 0 && rnd() < 0.6) parents.set(id, all[int(k)]!);
  });
  return { ids, views, running, parents, t0: T0, n: 1 + int(16) };
}

/** runLoad of 0.4.28, word for word: every run on its own. */
function before(
  running: readonly RunningRun[],
  views: readonly ApplianceView[],
  t0: number,
  n: number
): RunLoad {
  const w = Array<number>(n).fill(0);
  const runs: RunLoad['runs'] = [];
  const byId: Record<string, number[]> = {};
  const heatById: Record<string, number[]> = {};
  for (const r of running) {
    const v = views.find(x => x.id === r.id && x.role === 'shift');
    const l = v?.learn ?? null;
    if (!v || !l || !(l.quarters > 0) || !(l.kwh > 0)) continue;
    const shape =
      l.shape.length > 0
        ? l.shape
        : Array<number>(l.quarters).fill(l.kwh / l.quarters);
    let rest = 0;
    const own = Array<number>(n).fill(0);
    const heat = Array<number>(n).fill(0);
    const heatAt = (k: number): number =>
      k < 0 || k >= shape.length
        ? 0
        : Math.round(Math.max((shape[k] ?? 0) * 4000, l.heatW?.[k] ?? l.peakW));
    for (let i = 0; i < n; i++) {
      const j = Math.floor((t0 + i * Q + Q / 2 - r.sinceMs) / Q);
      const c = Math.floor((t0 + i * Q) / Q) - Math.floor(r.sinceMs / Q);
      heat[i] = Math.max(heatAt(j), heatAt(c));
      if (j < 0 || j >= shape.length) continue;
      const kwh = Math.max(0, shape[j] ?? 0);
      w[i] = (w[i] ?? 0) + kwh * 4000;
      own[i] = Math.round(kwh * 4000);
      rest += kwh;
    }
    if (rest > 0.005) {
      byId[r.id] = own;
      heatById[r.id] = heat;
      runs.push({
        name: v.name,
        restKwh: Math.round(rest * 100) / 100,
        endMs: r.sinceMs + shape.length * Q,
        ...(r.planned ? { startMs: r.sinceMs } : {}),
      });
    }
  }
  return {
    w: runs.length > 0 ? w.map(x => Math.round(x)) : [],
    runs,
    byId,
    heatById,
  };
}

/** Plugs in front that the guard does not believe, with other rows. */
const doubtOf = (ids: readonly string[], nowMs: number): GroupDoubt =>
  Object.fromEntries(
    ids.map(id => [
      id,
      // One that is over already, and one that only counts up.
      rnd() < 0.15
        ? { n: 0, low: null, until: nowMs - 1, kids: '' }
        : rnd() < 0.15
          ? { n: 3, low: 900, until: null, kids: '' }
          : { n: 0, low: null, until: nowMs + 60_000, kids: '' },
    ])
  );

describe('what looks ahead, at random (0.4.29)', () => {
  it('without parents: the expected use of 0.4.28, to the last digit', () => {
    let loads = 0;
    for (let k = 0; k < 3000; k++) {
      const x = world();
      const was = before(x.running, x.views, x.t0, x.n);
      if (was.w.length > 0) loads++;
      const elsewhere = new Map([
        ['u0', 'p0'],
        ['p1', 'u1'],
      ]);
      for (const parents of [undefined, new Map<string, string>(), elsewhere]) {
        expect(runLoad(x.running, x.views, x.t0, x.n, parents)).toEqual(was);
      }
    }
    expect(loads).toBeGreaterThan(1000);
  });

  it('with parents: never more than that, never less than one run shows', () => {
    let less = 0;
    for (let k = 0; k < 3000; k++) {
      const x = world();
      const was = before(x.running, x.views, x.t0, x.n);
      const r = runLoad(x.running, x.views, x.t0, x.n, x.parents);
      expect(r.byId).toEqual(was.byId);
      expect(r.heatById).toEqual(was.heatById);
      expect(r.w).toHaveLength(was.w.length);
      r.w.forEach((w, i) => {
        const top = Math.max(0, ...Object.values(r.byId).map(b => b[i]!));
        expect(w).toBeLessThanOrEqual(was.w[i]!);
        expect(w).toBeGreaterThanOrEqual(top);
        if (w < was.w[i]!) less++;
      });
      // Still named, and nothing new.
      expect(r.runs.length > 0).toBe(was.runs.length > 0);
      expect(was.runs).toEqual(expect.arrayContaining(r.runs));
    }
    expect(less).toBeGreaterThan(500);
  });

  it('without doubt: the setting itself, so plan and start advice as before', () => {
    for (let k = 0; k < 1500; k++) {
      const x = world();
      const heat = runLoad(x.running, x.views, x.t0, x.n).heatById;
      const runs = Object.entries(heat).map(([id, w]) => ({ id, name: id, w }));
      const group = {
        ...DEFAULT_GROUP,
        shared: true,
        plugs: x.ids.filter(() => rnd() < 0.8),
      };
      const starts = {
        views: x.views,
        plugs: group.plugs,
        limitW: 3680,
        prices: Array.from({ length: x.n }, () => 0.2 + rnd() * 0.2),
        quarterMs: x.t0,
        opt: {},
        chargeW: Array.from({ length: x.n }, () => int(2400)),
        seen: rnd() < 0.5,
        mayAct: rnd() < 0.5,
        busy: runs.map(r => ({ id: r.id, heatW: r.w })),
      };
      for (const parents of [undefined, x.parents]) {
        for (const doubt of [undefined, {}]) {
          const p = believedParents(parents, doubt, T0);
          expect(p).toEqual(parents ?? new Map());
          expect(groupPlan(group, runs, x.n, 2400, p)).toEqual(
            groupPlan(group, runs, x.n, 2400, parents)
          );
          expect(groupStarts({ ...starts, parents: p })).toEqual(
            groupStarts(parents ? { ...starts, parents } : starts)
          );
        }
      }
    }
  });

  it('the plan leaves what the guard would leave, also with a plug in doubt', () => {
    let caps = 0;
    for (let k = 0; k < 3000; k++) {
      const x = world();
      const w = new Map(
        x.ids.map(id => [id, rnd() < 0.3 ? 0 : int(2500)] as const)
      );
      const doubt = doubtOf(
        x.ids.filter(() => rnd() < 0.3),
        T0
      );
      const plugs: GroupPlugReading[] = x.ids.map(id => ({
        id,
        name: id,
        w: w.get(id)!,
      }));
      const guard = groupLoad(
        plugs,
        x.parents,
        () => 0,
        doubted(doubt, T0)
      ).othersW;
      const g = groupPlan(
        { ...DEFAULT_GROUP, shared: true, amps: 25, plugs: x.ids },
        x.ids.map(id => ({ id, name: id, w: [w.get(id)!] })),
        1,
        Infinity,
        believedParents(x.parents, doubt, T0)
      );
      if (guard === 0) expect(g).toBeNull();
      else {
        expect(g!.caps[0]).toBe(chargeRoom(25 * 230, guard));
        caps++;
      }
    }
    expect(caps).toBeGreaterThan(2000);
  });
});

describe('a wrong “Zit achter” (0.4.29)', () => {
  const wash = {
    ...view('wm', [0.6, 0.6, 0.1], false),
    role: 'shift' as const,
  };
  const dish = {
    ...view('dw', [0.5, 0.5, 0.1], false),
    role: 'shift' as const,
  };
  for (const v of [wash, dish]) v.learn!.kwh = 1.2;
  const set = new Map([['wm', 'dw']]); // the washing machine behind the other
  const group = { ...DEFAULT_GROUP, shared: true, plugs: ['wm', 'dw'] };
  const running = [
    { id: 'wm', sinceMs: T0 },
    { id: 'dw', sinceMs: T0 },
  ];

  it('counts once while the guard believes it, and twice from then on', () => {
    const load = (p: ReadonlyMap<string, string>) =>
      runLoad(running, [wash, dish], T0, 3, p);
    expect(load(set).w).toEqual([2400, 2400, 400]);
    // At the last quarter they are equal: the one in front is named too.
    expect(load(set).runs.map(r => r.name)).toEqual(['naam wm', 'naam dw']);
    expect(load(set).byId.dw).toEqual([2000, 2000, 400]);

    // The plug in front shows less than what is behind it, minutes long.
    let doubt: GroupDoubt | undefined;
    const minute = (k: number): number => T0 + k * 60_000;
    const step = (k: number): void => {
      doubt = doubtStep(
        [
          { id: 'wm', name: 'wm', w: 2300 },
          { id: 'dw', name: 'dw', w: 500 },
        ],
        set,
        doubt,
        minute(k)
      );
    };
    for (let k = 1; k <= 5; k++) step(k);
    expect(believedParents(set, doubt, minute(5))).toEqual(set);
    step(6);
    const now = believedParents(set, doubt, minute(6));
    expect(now.size).toBe(0);
    expect(load(now).w).toEqual([4400, 4400, 800]);
    // A day after the last time it counts once again.
    expect(believedParents(set, doubt, minute(6) + 86_400_000)).toEqual(set);
    const cap = (p: ReadonlyMap<string, string>) => {
      const heat = load(p).heatById;
      return groupPlan(
        group,
        Object.entries(heat).map(([id, w]) => ({ id, name: id, w })),
        3,
        2400,
        p
      )!.caps[0];
    };
    expect(cap(set)).toBeGreaterThan(0);
    expect(cap(now)).toBe(0);
  });

  it('a run seen only by the plug behind the other is still named', () => {
    const r = runLoad([running[0]!], [wash, dish], T0, 3, set);
    expect(r.w).toEqual([2400, 2400, 400]);
    expect(r.runs.map(x => x.name)).toEqual(['naam wm']);
  });
});
