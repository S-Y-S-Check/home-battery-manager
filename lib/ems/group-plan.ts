import {
  GROUP_V,
  MARGIN_W,
  MIN_CAP_W,
  type GroupSettings,
} from './group-guard';
import { branch, groupTree, type PlugParents } from './group-tree';
import { intText } from './amount';
import { pick, type TextLang } from './text-lang';
import { quartersDur } from '../view/quarter-text';

/**
 * 0.4.25 (part 2 of the group guard; owner, 13-12: "ga verder met deel
 * 2"): the plan looks ahead on the group of the battery in the fuse box. In a quarter where a run in progress on that group (washing
 * machine heating, dishwasher; `run-load.ts`) will draw power, the battery
 * may charge at most what is left under the breaker: limit − the run −
 * the margin (200 W, as the group guard), rounded down to 50 W; under
 * 300 W not at all. The planner then moves the charging that does not fit
 * to other quarters. The guard of 0.4.17 still watches every minute.
 *
 * 0.4.27: the cap reckons with the most a run
 * may draw per quarter (`RunLoad.heatById`), no longer with the mean
 * learned run: heating was smeared out, so on 13-12 at 03:45 the battery
 * kept 2 950 W next to a washing machine of 2 295 W (1,28 × the group).
 * Runs only planned (`planned-runs.ts`) count too. A quarter that still
 * leaves room for full charging (`fullW`) is no longer counted or named.
 *
 * 0.4.28: two runs of which one plug sits behind the other are the
 * same power seen twice: the highest counts, not the sum. That is too low
 * when the plug in front has a machine of its own plugged in directly and
 * both are big consumers; the guard per minute sees the real readings.
 * 0.4.29: a plug in front that the guard does not believe is left out
 * of `parents` by the caller (`believedParents`); then both count.
 *
 * Not done: the learned cooking hours (never next to charging on the owner's Homey,
 * and the guard reacts within a minute).
 * Pure: no Homey, no clock.
 */

export interface GroupPlan {
  /** Per planner quarter the charge cap (W), Infinity = none. */
  caps: number[];
  /** Quarters with a cap. */
  quarters: number;
  /** The lowest cap (W). */
  minW: number;
  /** The devices on the group whose runs set a cap. */
  names: string[];
}

const floor50 = (w: number): number => Math.floor(w / 50) * 50;

/** What is left to charge with next to `loadW` on the group (W; 0 = wait). */
export function chargeRoom(limitW: number, loadW: number): number {
  const room = floor50(limitW - loadW - MARGIN_W);
  return room < MIN_CAP_W ? 0 : room;
}

/**
 * The line on tab Plan, e.g. "1 u langzamer laden, op zijn laagst
 * 1 100 W (Wasmachine)". 0.4.27: "at the lowest", because the cap
 * now differs per quarter. 0.6.7: in the language of Homey.
 */
export function groupPlanText(g: GroupPlan, lang: TextLang = 'nl'): string {
  // 0.6.0: how long as a duration ("45 min"), not a number of quarters.
  const q = quartersDur(g.quarters, lang);
  const low =
    g.minW > 0
      ? pick(
          lang,
          `op zijn laagst ${intText(g.minW, lang)} W`,
          `down to ${intText(g.minW, lang)} W`
        )
      : pick(lang, 'soms even niet', 'at times not at all');
  return pick(
    lang,
    `${q} langzamer laden, ${low} (${g.names.join(', ')})`,
    `${q} of slower charging, ${low} (${g.names.join(', ')})`
  );
}

export function groupPlan(
  settings: GroupSettings,
  runs: ReadonlyArray<{ id: string; name: string; w: readonly number[] }>,
  n: number,
  /** 0.4.27: the highest charge power (W); room for that is no cap. */
  fullW = Infinity,
  /** 0.4.28: per plug the one it sits behind. */
  parents?: PlugParents
): GroupPlan | null {
  if (!settings.shared) return null;
  const onGroup = runs.filter(r => settings.plugs.includes(r.id));
  if (onGroup.length === 0) return null;
  const limitW = settings.amps * GROUP_V;
  const tree = groupTree(
    onGroup.map(r => r.id),
    parents
  );
  const caps = Array<number>(n).fill(Infinity);
  const names = new Set<string>();
  let quarters = 0;
  let minW = Infinity;
  for (let i = 0; i < n; i++) {
    const on = onGroup.filter(r => (r.w[i] ?? 0) > 0);
    if (on.length === 0) continue;
    const own = new Map(on.map(r => [r.id, r.w[i]!] as const));
    const parts = tree.roots.map(id => branch(tree, id, x => own.get(x) ?? 0));
    const load = parts.reduce((s, b) => s + b.w, 0);
    const cap = chargeRoom(limitW, load);
    if (cap >= fullW) continue;
    const by = new Set(parts.flatMap(b => b.by));
    for (const r of on) if (by.has(r.id)) names.add(r.name);
    caps[i] = cap;
    quarters++;
    minW = Math.min(minW, cap);
  }
  if (quarters === 0) return null;
  return { caps, quarters, minW, names: [...names] };
}
