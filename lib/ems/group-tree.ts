import type { ApplianceSettings } from './appliances';

/**
 * 0.4.28: plugs behind other plugs on the group of the battery. The
 * reading of a plug holds the use of every plug behind it ("Zit achter" on
 * tab Apparaten), so adding both up counted that use twice: the group
 * looked fuller than it was and the battery charged slower than it had to.
 *
 * The plugs are seen as a forest. What a branch draws is the highest of the
 * plug's own power and the sum of the branches behind it: plugs report at
 * different moments, so the one in front may lag behind (or be silent)
 * while the one behind it already shows its load. That is never less than
 * any reading shows, and never more than adding all plugs up.
 *
 * Only a plug that is known to hold the others may do so (`holds`): for the
 * guard one with a reading of its own that does not contradict them. Else
 * what is plugged into it directly would be forgotten; then they are added
 * up, as before 0.4.28: too high is safe, too low is not.
 * Pure: no Homey, no clock.
 */

/** Per plug the one it sits behind, as the user set it (all plugs). */
export type PlugParents = ReadonlyMap<string, string>;

export function plugParents(settings: ApplianceSettings): PlugParents {
  const out = new Map<string, string>();
  for (const [id, s] of Object.entries(settings.devices)) {
    if (s.parent) out.set(id, s.parent);
  }
  return out;
}

export interface GroupTree {
  /** The plugs that sit behind no other plug of the list, in its order. */
  roots: string[];
  /** Per plug the plugs of the list right behind it. */
  kids: ReadonlyMap<string, readonly string[]>;
  /** Per plug the nearest one of the list that it sits behind. */
  up: ReadonlyMap<string, string>;
}

/**
 * The plugs `ids` as a forest. A plug in between that is not in the list is
 * skipped, and so is one that does not hold what is behind it; a plug in a
 * loop (A behind B behind A) sits behind nothing. Without parents every plug
 * is a root.
 */
export function groupTree(
  ids: readonly string[],
  parents: PlugParents = new Map(),
  holds: (id: string) => boolean = () => true
): GroupTree {
  const listed = new Set(ids);
  const up = new Map<string, string>();
  const kids = new Map<string, string[]>();
  const roots: string[] = [];
  for (const id of ids) {
    const seen = new Set<string>();
    let found: string | undefined;
    let p = parents.get(id);
    while (p !== undefined && p !== id && !seen.has(p)) {
      seen.add(p);
      if (found === undefined && listed.has(p) && holds(p)) found = p;
      p = parents.get(p);
    }
    if (found === undefined || p === id) {
      roots.push(id);
      continue;
    }
    up.set(id, found);
    const list = kids.get(found);
    if (list) list.push(id);
    else kids.set(found, [id]);
  }
  return { roots, kids, up };
}

/**
 * What a branch draws (W), and the plugs whose own power adds up to it:
 * none of those sits behind another, so together they name nothing twice.
 * `wOf` is the power of one plug (W, 0 or more).
 */
export function branch(
  tree: GroupTree,
  id: string,
  wOf: (id: string) => number
): { w: number; by: string[] } {
  const own = wOf(id);
  let w = 0;
  const by: string[] = [];
  for (const kid of tree.kids.get(id) ?? []) {
    const b = branch(tree, kid, wOf);
    w += b.w;
    by.push(...b.by);
  }
  return own >= w ? { w: own, by: [id] } : { w, by };
}

/** Every plug of the list behind this one, also further down the line. */
export function allBehind(tree: GroupTree, id: string): string[] {
  return (tree.kids.get(id) ?? []).flatMap(kid => [
    kid,
    ...allBehind(tree, kid),
  ]);
}

/** One of the two sits behind the other (also with a plug in between). */
export function sameLine(tree: GroupTree, a: string, b: string): boolean {
  const above = (from: string, to: string): boolean => {
    for (let p = tree.up.get(from); p !== undefined; p = tree.up.get(p)) {
      if (p === to) return true;
    }
    return false;
  };
  return above(a, b) || above(b, a);
}
