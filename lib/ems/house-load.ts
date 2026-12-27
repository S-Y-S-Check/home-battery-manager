import { kindOfDay } from './holidays';
import { localTime, type PlannerConfig, type PlannerInput } from './planner';

/**
 * 0.5.6: the profile's part of the load in quarter `i` as the planner
 * counts it: the away load where nobody is home, then the share of
 * the outside temperature, never below 0. `profW`: the profile's
 * value of that quarter. Without those inputs: `profW` itself.
 */
export function profilePartW(
  input: Pick<PlannerInput, 'profileOverrideW' | 'loadAdjW'>,
  i: number,
  profW: number
): number {
  let w = profW;
  // 0.5.6: nobody home in this quarter, as in planner.ts.
  const ov = input.profileOverrideW?.[i];
  if (typeof ov === 'number' && Number.isFinite(ov) && ov >= 0) w = ov;
  // 0.5.6: the temperature's share, on the profile only, as there.
  const adj = input.loadAdjW?.[i];
  if (adj !== undefined && Number.isFinite(adj) && adj !== 0) {
    w = Math.max(0, w + adj);
  }
  return w;
}

/**
 * 0.4.28: the house load the planner counts with, per quarter (W): the
 * learned profile plus the runs (in progress and set ready for later), with
 * the load of this moment mixed into the first quarters. The planner does
 * not give it back; what the app says about the house and the battery
 * (reasons.ts) needs the same load, or it names less than the plan uses.
 *
 * The same sum as `loadW` in planner.ts, which stays as the script has it:
 * a change there belongs here too (house-load.test.ts compares them).
 *
 * Pure: no Homey, no clock. `times`: the start of each quarter (ms), from
 * the first quarter of the plan on.
 */
export function houseLoad(
  input: Pick<
    PlannerInput,
    | 'profile'
    | 'extraLoadW'
    | 'houseNowW'
    | 'weekendDates'
    | 'profileOverrideW'
    | 'loadAdjW'
  >,
  config: Pick<PlannerConfig, 'blend' | 'timeZone'>,
  times: readonly number[]
): number[] {
  const { profile, houseNowW } = input;
  const mean = (list: ReadonlyArray<number | null>): number => {
    const known = list.filter((x): x is number => x !== null);
    return known.reduce((s, x) => s + x, 0) / (known.length || 1);
  };
  const fallback = {
    werkdag: mean(profile.werkdag),
    weekend: mean(profile.weekend),
  };
  return times.map((t, i) => {
    const L = localTime(t, config.timeZone);
    const k = kindOfDay(L, input.weekendDates);
    const profW = profilePartW(input, i, profile[k][L.slot] ?? fallback[k]);
    const extra = input.extraLoadW?.[i] ?? 0;
    const extraW = Number.isFinite(extra) && extra > 0 ? extra : 0;
    const b = houseNowW === null ? 0 : (config.blend[i] ?? 0);
    return (1 - b) * (profW + extraW) + b * (houseNowW ?? 0);
  });
}

/**
 * How much of the running quarter is still to come (0.05 … 1): the planner
 * counts its first row for that part only (`frac0` in planner.ts).
 */
export function firstPart(nowMs: number): number {
  const Q = 900_000;
  return Math.max(0.05, 1 - (nowMs % Q) / Q);
}
