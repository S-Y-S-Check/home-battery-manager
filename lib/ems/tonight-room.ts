import { cellCaps } from './cold-plan';
import type { CellLimits } from './cold';
import { houseLoad } from './house-load';
import type { PlannerConfig, PlannerInput } from './planner';

/**
 * 0.6.9: how much the battery may charge per quarter, as the last plan
 * counted it: the group in the fuse box (a washing machine that runs), the
 * cold, and the user's own limit for the grid. For the estimate of "Laad
 * vannacht" (`tonight.ts`) only; the plan and the guards hold the battery
 * back by themselves.
 *
 * After the last quarter of the plan (tomorrow's prices are not there yet):
 * no run on the group, the cold as in the last quarter, and the use of the
 * house of a day earlier.
 *
 * Pure: no Homey, no clock.
 */
export function chargeRoom(
  input: PlannerInput,
  config: PlannerConfig,
  cold: CellLimits | null
): (t: number, socPct: number) => number {
  const Q = 900_000;
  const t0 = input.nowMs - (input.nowMs % Q);
  const n = input.prices.length;
  const { etaC, ownW } = config.battery;
  const load =
    input.shaveRoomW === undefined
      ? []
      : houseLoad(
          input,
          config,
          Array.from({ length: n }, (_, i) => t0 + i * Q)
        );
  const last = n - 1;
  return (t, socPct) => {
    const i = Math.max(0, Math.floor((t - t0) / Q));
    if (n === 0) return Infinity;
    const group = input.chargeCapW?.[i];
    let w = typeof group === 'number' && group >= 0 ? group : Infinity;
    if (cold !== null) {
      const cells = cellCaps(cold, Math.min(i, last), 0, etaC);
      const k = Math.max(0, Math.min(9, Math.floor(socPct / 10 + 1e-9)));
      if (cells !== null) w = Math.min(w, (cells[k] ?? Infinity) / etaC);
    }
    if (input.shaveRoomW !== undefined) {
      const j = i <= last ? i : i - 96 <= last && i >= 96 ? i - 96 : last;
      w = Math.min(w, input.shaveRoomW((load[j] ?? 0) + ownW));
    }
    return w;
  };
}
