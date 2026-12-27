import type { DiffSplit } from '../ems/evaluate';

/**
 * 0.5.4 (idea 1, "Kostenbrug"): the difference with "no battery" as a
 * bridge of steps from 0, for the settings page (splitBlock, which carries
 * a copy of this in plain JavaScript: costBridge) and the widget "Wat
 * kostte een kWh". Each part of the split (lib/ems/evaluate.ts, DiffSplit)
 * is a step: what costs money goes up (+), what earns goes down (−);
 * "Samen" runs from 0 to the total. Pure: garbage in gives null.
 */

export type BridgePart = 'standby' | 'loss' | 'shift' | 'sun';

export interface BridgeStep {
  part: BridgePart;
  /** Its share of the difference (€): + costs money, − earns. */
  eur: number;
  /** Where the step starts and ends, from "no battery" = 0 (€). */
  from: number;
  to: number;
}

export interface CostBridge {
  /** The parts in their order; a part that rounds to € 0,00 is left out. */
  steps: BridgeStep[];
  /** Together against no battery (€): + dearer, − cheaper. */
  total: number;
  /**
   * The part that weighed most in the direction of the total: the biggest
   * cost when the battery cost money, the biggest gain when it earned;
   * null when the total is (about) 0. 0.7.2: a loss or the stand-by never
   * earned it: below 0 those are the meters' error.
   */
  main: BridgePart | null;
  /**
   * Only when shifting earned, but less than what the battery cost: what
   * it had to earn to break even (= what it earned + the total), what it
   * earned, and that as a whole percentage.
   */
  even: { need: number; got: number; pct: number } | null;
  /** The lowest and highest point of the bridge, 0 included (€). */
  lo: number;
  hi: number;
}

/** Below this an amount rounds to € 0,00: no step, no direction. */
export const BRIDGE_MIN_EUR = 0.005;

const r2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * The bridge of a split. `total` = measured − no battery (€); without it
 * the sum of the parts (they add up to it, apart from rounding).
 */
export function costBridge(
  split: DiffSplit | null | undefined,
  total?: number | null
): CostBridge | null {
  if (!split || typeof split !== 'object') return null;
  // What earns is a gain on the meter: shifting and the stored sun count
  // down from what the battery cost.
  const parts: Array<[BridgePart, unknown, number]> = [
    ['standby', split.standby, 1],
    ['loss', split.loss, 1],
    ['shift', split.shift, -1],
    ['sun', split.sun, -1],
  ];
  const nums: Array<[BridgePart, number]> = [];
  for (const [part, v, sign] of parts) {
    if (typeof v !== 'number' || !isFinite(v)) return null;
    nums.push([part, sign * v]);
  }
  const steps: BridgeStep[] = [];
  let at = 0;
  for (const [part, v] of nums) {
    const eur = r2(v);
    if (Math.abs(eur) < BRIDGE_MIN_EUR) continue;
    const to = r2(at + eur);
    steps.push({ part, eur, from: at, to });
    at = to;
  }
  const sum = r2(nums.reduce((s, [, v]) => s + v, 0));
  const tot = typeof total === 'number' && isFinite(total) ? r2(total) : sum;
  const dir = tot >= BRIDGE_MIN_EUR ? 1 : tot <= -BRIDGE_MIN_EUR ? -1 : 0;
  let main: BridgePart | null = null;
  let best = 0;
  for (const s of steps) {
    if (dir < 0 && (s.part === 'loss' || s.part === 'standby')) continue;
    if (dir !== 0 && s.eur * dir > best) {
      best = s.eur * dir;
      main = s.part;
    }
  }
  const shift = steps.find(s => s.part === 'shift');
  const got = shift && shift.eur < 0 ? -shift.eur : 0;
  const need = r2(got + tot);
  const even =
    got > 0 && dir === 1 && need > 0
      ? { need, got, pct: Math.round((got / need) * 100) }
      : null;
  const points = [0, tot];
  for (const s of steps) points.push(s.from, s.to);
  return {
    steps,
    total: tot,
    main,
    even,
    lo: Math.min(...points),
    hi: Math.max(...points),
  };
}
