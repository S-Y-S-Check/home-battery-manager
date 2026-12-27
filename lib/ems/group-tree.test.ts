import { describe, expect, it } from 'vitest';
import { readApplianceSettings } from './appliances';
import { groupLoad, type GroupPlugReading } from './group-guard';
import { branch, groupTree, plugParents, sameLine } from './group-tree';

/**
 * 0.4.28: what sits behind another plug counts once on the group of
 * the battery. The sum lowers the battery's charging, so next to the plain
 * cases there is a random test (fixed seed) against a second way to work it
 * out: the most that any set of plugs, none behind another, shows together.
 */

const parentsOf = (map: Record<string, string>): Map<string, string> =>
  new Map(Object.entries(map));

describe('plugs behind plugs (0.4.28)', () => {
  it('reads what sits behind what from the saved settings', () => {
    const p = plugParents(
      readApplianceSettings({
        devices: {
          a: { role: 'fixed', parent: 'b' },
          b: { role: 'fixed' },
          c: { parent: 'c' }, // behind itself: not kept
          d: { parent: '' },
        },
      })
    );
    expect([...p]).toEqual([['a', 'b']]);
    expect([...plugParents(readApplianceSettings(undefined))]).toEqual([]);
  });

  it('finds the nearest plug of the group, also past one that is not on it', () => {
    const t = groupTree(
      ['a', 'b', 'c', 'd'],
      parentsOf({ a: 'x', x: 'b', b: 'c', d: 'y' })
    );
    expect(t.roots).toEqual(['c', 'd']);
    expect([...t.up]).toEqual([
      ['a', 'b'],
      ['b', 'c'],
    ]);
    expect(sameLine(t, 'a', 'c')).toBe(true);
    expect(sameLine(t, 'c', 'a')).toBe(true);
    expect(sameLine(t, 'a', 'd')).toBe(false);
  });

  it('a loop sits behind nothing; what hangs on it still does', () => {
    const t = groupTree(
      ['a', 'b', 'c', 'd'],
      parentsOf({ a: 'b', b: 'a', c: 'a', d: 'x', x: 'y', y: 'x' })
    );
    expect(t.roots).toEqual(['a', 'b', 'd']);
    expect([...t.up]).toEqual([['c', 'a']]);
  });

  it('a branch is the highest of the plug and what is behind it', () => {
    const t = groupTree(['a', 'b', 'c'], parentsOf({ b: 'a', c: 'a' }));
    const of = (a: number, b: number, c: number) =>
      branch(t, 'a', id => ({ a, b, c })[id] ?? 0);
    expect(of(500, 300, 100)).toEqual({ w: 500, by: ['a'] });
    expect(of(60, 2000, 100)).toEqual({ w: 2100, by: ['b', 'c'] });
  });
});

describe('the sum of the group, at random (0.4.28)', () => {
  /** mulberry32: the same numbers on every run. */
  const rng = (seed: number) => (): number => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const rnd = rng(20261215);
  const int = (n: number): number => Math.floor(rnd() * n);

  interface World {
    plugs: GroupPlugReading[];
    parents: Map<string, string>;
    /** The last power of the silent plugs. */
    last: Map<string, number>;
  }
  function world(opt: { loops: boolean; decimals: boolean }): World {
    const num = (max: number): number =>
      opt.decimals ? rnd() * max : int(max + 1);
    const ids = Array.from({ length: 1 + int(8) }, (_, k) => `p${k}`);
    // With plugs that are not on the group in between.
    const all = [...ids, 'u0', 'u1', 'u2']
      .map(id => ({ id, at: rnd() }))
      .sort((a, b) => a.at - b.at)
      .map(x => x.id);
    const parents = new Map<string, string>();
    all.forEach((id, k) => {
      if (rnd() < 0.4) return;
      const p = opt.loops ? all[int(all.length)]! : k > 0 ? all[int(k)]! : id;
      if (p !== id) parents.set(id, p);
    });
    const last = new Map<string, number>();
    const plugs = ids.map(id => {
      const silent = rnd() < 0.25;
      if (silent && rnd() < 0.7) last.set(id, 50 + num(2400));
      const w = rnd() < 0.05 ? -num(300) : rnd() < 0.3 ? 0 : num(2500);
      return { id, name: id, w: silent ? null : w };
    });
    return { plugs, parents, last };
  }
  const own = (p: GroupPlugReading): number => Math.max(0, p.w ?? 0);
  const ownOrLast = (w: World) => (p: GroupPlugReading) =>
    p.w === null ? (w.last.get(p.id) ?? 0) : own(p);
  const load = (w: World, parents: Map<string, string> | undefined) =>
    groupLoad(w.plugs, parents, id => w.last.get(id) ?? 0);

  /** How 0.4.27 added up: every plug on its own. */
  function before(w: World): { othersW: number; silentW: number } {
    let othersW = 0;
    let silentW = 0;
    for (const p of w.plugs) {
      if (p.w !== null) othersW += Math.max(0, p.w);
      else silentW += w.last.get(p.id) ?? 0;
    }
    return { othersW, silentW };
  }
  /** Everything above a plug, worked out apart from group-tree.ts. */
  const above = (w: World, id: string): Set<string> => {
    const out = new Set<string>();
    for (let p = w.parents.get(id); p !== undefined && !out.has(p);) {
      out.add(p);
      p = w.parents.get(p);
    }
    return out;
  };
  /** Only a plug with a reading holds what is behind it. */
  const holds = (w: World, id: string): boolean =>
    w.plugs.some(p => p.id === id && p.w !== null);
  const apart = (w: World, a: string, b: string): boolean =>
    !(above(w, a).has(b) && holds(w, b)) &&
    !(above(w, b).has(a) && holds(w, a));
  /** The most that plugs which are not behind each other show together. */
  function proved(w: World, of: (p: GroupPlugReading) => number): number {
    let best = 0;
    const go = (k: number, set: string[], sum: number): void => {
      best = Math.max(best, sum);
      for (let i = k; i < w.plugs.length; i++) {
        const p = w.plugs[i]!;
        if (set.every(x => apart(w, x, p.id))) {
          go(i + 1, [...set, p.id], sum + of(p));
        }
      }
    };
    go(0, [], 0);
    return best;
  }

  it('without parents: to the last digit the sum of 0.4.27', () => {
    for (let k = 0; k < 2000; k++) {
      const w = world({ loops: false, decimals: true });
      const was = before(w);
      const elsewhere = parentsOf({ q: 'p0', p1: 'u9', u9: 'u8' });
      for (const parents of [undefined, new Map<string, string>(), elsewhere]) {
        const r = load(w, parents);
        expect(r.othersW).toBe(was.othersW);
        expect(r.silentW).toBe(was.silentW);
        expect(r.by.size).toBe(w.plugs.filter(p => p.w !== null).length);
        expect(r.silent.size).toBe(
          w.plugs.filter(p => p.w === null && w.last.has(p.id)).length
        );
      }
    }
  });

  it('never below what the readings prove, never above the old sum', () => {
    let once = 0;
    for (let k = 0; k < 3000; k++) {
      const w = world({ loops: k % 3 === 0, decimals: false });
      const r = load(w, w.parents);
      const was = before(w);
      const total = r.othersW + r.silentW;
      expect(r.silentW).toBeGreaterThanOrEqual(0);
      expect(r.othersW).toBeLessThanOrEqual(was.othersW);
      expect(total).toBeLessThanOrEqual(was.othersW + was.silentW);
      for (const p of w.plugs) {
        expect(r.othersW).toBeGreaterThanOrEqual(own(p));
        expect(total).toBeGreaterThanOrEqual(ownOrLast(w)(p));
      }
      // Never lower than the highest branch, and than all branches together.
      const t = groupTree(
        w.plugs.map(p => p.id),
        w.parents
      );
      const of = (id: string): number => own(w.plugs.find(p => p.id === id)!);
      const branches = w.plugs.map(p => branch(t, p.id, of).w);
      expect(r.othersW).toBeGreaterThanOrEqual(Math.max(...branches));
      if (k % 3 === 0) continue;
      // Without loops: exactly the most that can be proved.
      expect(r.othersW).toBe(proved(w, own));
      expect(total).toBe(proved(w, ownOrLast(w)));
      if (total < was.othersW + was.silentW) once++;
    }
    expect(once).toBeGreaterThan(500); // the test does see plugs behind plugs
  });

  it('names no power twice, and a higher reading never lowers the sum', () => {
    for (let k = 0; k < 2000; k++) {
      const w = world({ loops: false, decimals: false });
      const r = load(w, w.parents);
      const by = w.plugs.filter(p => r.by.has(p.id));
      for (const a of by) {
        for (const b of by) {
          expect(a === b || apart(w, a.id, b.id)).toBe(true);
        }
      }
      // What is named is exactly what is measured.
      expect(by.reduce((s, p) => s + own(p), 0)).toBe(r.othersW);

      // A plug that gets its reading back may hold others again: skip those.
      const i = int(w.plugs.length);
      if (w.plugs[i]!.w === null) continue;
      const more: World = {
        ...w,
        plugs: w.plugs.map((p, j) =>
          j === i ? { ...p, w: ownOrLast(w)(p) + int(1000) } : p
        ),
      };
      const m = load(more, w.parents);
      expect(m.othersW).toBeGreaterThanOrEqual(r.othersW);
      expect(m.othersW + m.silentW).toBeGreaterThanOrEqual(
        r.othersW + r.silentW
      );
    }
  });
});
