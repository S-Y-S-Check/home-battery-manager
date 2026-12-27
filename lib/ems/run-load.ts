import type { ApplianceView } from './appliances';
import { branch, groupTree, type PlugParents } from './group-tree';

/**
 * 0.4.24 (opzet 12-12): the plan reckons with a run in progress. When
 * the run watch (`run-watch.ts`, 0.4.16) sees a device that can wait run
 * (washing machine, dishwasher, dryer), what that run will still use goes
 * to the planner as extra load per quarter: the learned run (`learnRuns`:
 * kWh per quarter of a typical run) from the quarter it has reached on.
 * A run that lasts longer than the learned one adds nothing more. Without
 * a learned shape, the learned kWh spread evenly over its quarters.
 *
 * 0.4.27: a run set ready for later (a planned
 * run, `planned-runs.ts`) counts the same way from its start, and next to
 * the mean load there is the most the run may draw per quarter (`heatW`),
 * for the cap on the group in the fuse box.
 *
 * 0.4.29: a run that two plugs see, one behind the other ("Zit
 * achter"), is one use: per quarter the branch rule of `group-tree.ts`
 * counts it once. `byId` and `heatById` stay per plug: the group plan has
 * the same rule of its own.
 *
 * Pure: no Homey, no clock.
 */

const Q = 900_000;

export interface RunningRun {
  id: string;
  /** When the run began (ms), from the run watch. */
  sinceMs: number;
  /** 0.4.27: not started yet; sinceMs is then the planned start. */
  planned?: boolean;
}

export interface RunLoad {
  /** Extra load per planner quarter from t0 (W); empty when none. */
  w: number[];
  /**
   * Per run: what it still uses and when it should be done; 0.4.27: with
   * startMs for a run that is only planned.
   */
  runs: Array<{
    name: string;
    restKwh: number;
    endMs: number;
    startMs?: number;
  }>;
  /** 0.4.25: the extra load per quarter per device (W). */
  byId: Record<string, number[]>;
  /** 0.4.27: the most it may draw per quarter per device (W). */
  heatById: Record<string, number[]>;
}

export function runLoad(
  running: readonly RunningRun[],
  views: readonly ApplianceView[],
  t0: number,
  n: number,
  /** 0.4.29: per plug the one it sits behind. */
  parents?: PlugParents
): RunLoad {
  let w = Array<number>(n).fill(0);
  let runs: RunLoad['runs'] = [];
  const ids: string[] = []; // the device of each of `runs`
  const byId: Record<string, number[]> = {};
  const heatById: Record<string, number[]> = {};
  const exact = new Map<string, number[]>(); // W per quarter, not rounded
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
    const raw = Array<number>(n).fill(0);
    const heat = Array<number>(n).fill(0);
    /** The most the run draws in its quarter k (without heatW: its peak). */
    const heatAt = (k: number): number =>
      k < 0 || k >= shape.length
        ? 0
        : Math.round(Math.max((shape[k] ?? 0) * 4000, l.heatW?.[k] ?? l.peakW));
    for (let i = 0; i < n; i++) {
      // The quarter of the run that the middle of planner quarter i is in.
      const j = Math.floor((t0 + i * Q + Q / 2 - r.sinceMs) / Q);
      // Learned runs start at the quarter of the clock in which they began:
      // for the cap that quarter counts too, whichever is higher.
      const c = Math.floor((t0 + i * Q) / Q) - Math.floor(r.sinceMs / Q);
      heat[i] = Math.max(heatAt(j), heatAt(c));
      if (j < 0 || j >= shape.length) continue;
      const kwh = Math.max(0, shape[j] ?? 0);
      w[i] = (w[i] ?? 0) + kwh * 4000;
      raw[i] = kwh * 4000;
      own[i] = Math.round(kwh * 4000);
      rest += kwh;
    }
    exact.set(r.id, raw);
    if (rest > 0.005) {
      byId[r.id] = own;
      heatById[r.id] = heat;
      ids.push(r.id);
      runs.push({
        name: v.name,
        restKwh: Math.round(rest * 100) / 100,
        endMs: r.sinceMs + shape.length * Q,
        ...(r.planned ? { startMs: r.sinceMs } : {}),
      });
    }
  }
  // 0.4.29: only when one of them sits behind another; else the plain sum.
  const tree = groupTree([...exact.keys()], parents);
  if (tree.up.size > 0) {
    const seen = new Set<string>();
    w = w.map((_, i) => {
      const wOf = (id: string): number => exact.get(id)![i]!;
      return tree.roots.reduce((s, root) => {
        const b = branch(tree, root, wOf);
        for (const id of b.by) if (wOf(id) > 0) seen.add(id);
        return s + b.w;
      }, 0);
    });
    // What never counts is named nowhere: it is in the other one's run.
    runs = runs.filter((_, k) => seen.has(ids[k]!));
  }
  return {
    w: runs.length > 0 ? w.map(x => Math.round(x)) : [],
    runs,
    byId,
    heatById,
  };
}
