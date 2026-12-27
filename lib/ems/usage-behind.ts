import { groupTree } from './group-tree';

/**
 * 0.6.10 (owner, 24-12): what sits behind another plug, under that plug in
 * the two lists of tab Apparaten ("waarvan CV ketel 6 W"). Its use is in the
 * plug in front already, so it is no row and no part of a sum: this only
 * tells what the plug in front holds. When the plugs behind it together
 * measured more than the one in front, that cannot be right (`odd`).
 * Pure: no Homey, no clock, no I/O.
 */

/** A plug behind another one, with its use in the night or the days asked. */
export interface BehindUse {
  id: string;
  name: string;
  /** The plug it sits behind, as the user set it. */
  parent: string;
  /** W or kWh, not rounded; null = not measured, or "Niet gebruiken". */
  v: number | null;
  /** The amount, where there are amounts; null = not known. */
  eur?: number | null;
}

export interface BehindPart {
  id: string;
  name: string;
  /** W or kWh, three decimals. */
  v: number;
  eur?: number | null;
}

/** One line: what sits right behind `name`. */
export interface BehindLine {
  name: string;
  list: BehindPart[];
  /** Together more than `name` measured itself: this cannot be right. */
  odd?: true;
}

/** Two good plugs in a row differ by this much. */
const SLACK_SHARE = 0.05;

/**
 * Per plug in front (`fronts`: the rows) its lines: first what sits right
 * behind it, then what sits behind those. A plug in between without a value
 * is skipped: what is behind it hangs on the next one up. A plug that ends
 * at no row (a circle, a plug that is not recorded) gives nothing, as it is
 * not counted either. `slack`: the least difference that says something.
 */
export function behindLines(
  fronts: ReadonlyArray<{ id: string; name: string; v: number }>,
  kids: readonly BehindUse[],
  slack: number
): Map<string, BehindLine[]> {
  const out = new Map<string, BehindLine[]>();
  if (kids.length === 0) return out;
  const known = new Map<string, { name: string; v: number }>();
  for (const f of fronts) known.set(f.id, f);
  const parts = new Map<string, BehindPart>();
  for (const { id, name, v, eur } of kids) {
    if (v === null || known.has(id)) continue;
    known.set(id, { name, v });
    parts.set(id, {
      id,
      name,
      v: Math.round(v * 1000) / 1000,
      ...(eur === undefined ? {} : { eur }),
    });
  }
  const tree = groupTree(
    [...known.keys()],
    new Map(kids.map(k => [k.id, k.parent] as const))
  );
  const vOf = (id: string): number => known.get(id)!.v;
  const walk = (id: string, lines: BehindLine[]): BehindLine[] => {
    const right = tree.kids.get(id) ?? [];
    if (right.length === 0) return lines;
    const list = right.map(k => parts.get(k)!).sort((a, b) => b.v - a.v);
    // Only what this line names; what does not fit deeper says so there.
    const sum = right.reduce((s, k) => s + vOf(k), 0);
    const odd = sum - vOf(id) > Math.max(slack, vOf(id) * SLACK_SHARE);
    lines.push({
      name: known.get(id)!.name,
      list,
      ...(odd ? { odd: true as const } : {}),
    });
    for (const p of list) walk(p.id, lines);
    return lines;
  };
  for (const f of fronts) {
    const lines = walk(f.id, []);
    if (lines.length > 0) out.set(f.id, lines);
  }
  return out;
}
