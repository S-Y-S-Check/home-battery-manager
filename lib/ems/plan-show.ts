import {
  localTime,
  type PlanBlock,
  type PlannerBattery,
  type PlanResult,
  type PlanRow,
  type PlanTotals,
} from './planner';

/**
 * 0.6.9: what the plan is called on screen, apart from what it does. A plan
 * keeps "charge from the grid" (G<watt>) for the hours after the battery is
 * full: staying is free and charging a full battery costs what waiting
 * costs. On screen that read as eight hours of charging at 100 %. Those
 * quarters are "full" (`PlanRow.f`, `PlanBlock.full`), worked out here and
 * nowhere else.
 *
 * For showing only: `a`, `x` and the charge of a row stay as they are,
 * because the execution steers on those. Pure.
 */

/** Less than this going in (W, AC side) is not charging. */
export const FULL_W = 100;
/** A full battery: at the upper limit or 1 % below it. */
const NEAR_TOP_PCT = 1;

type Cells = Pick<PlannerBattery, 'capKwh' | 'minSoc' | 'etaC' | 'etaDC'>;

const charges = (a: string): boolean => /^G\d+$/.test(a);

/** The hours of row r: of the running quarter only what is still to come. */
const hours = (r: number, firstPart: number): number =>
  r === 0 ? 0.25 * firstPart : 0.25;

/**
 * What goes into a charging quarter from the grid and the roof (kWh, AC
 * side), out of the rise of the charge: a row has no power of its own. The
 * sun straight on the battery comes off first, as in the execution
 * (`exec.ts`). 0 for every other quarter.
 */
export function chargeKwh(
  rows: readonly PlanRow[],
  r: number,
  soc0: number,
  firstPart: number,
  b: Cells
): number {
  const row = rows[r]!;
  if (!charges(row.a)) return 0;
  // The planner starts at the lower limit when the battery is below it.
  const before = r > 0 ? rows[r - 1]!.soc : Math.max(soc0, b.minSoc * 100);
  const rise = (Math.max(0, row.soc - before) / 100) * b.capKwh;
  const sun = (((row.dw ?? 0) * hours(r, firstPart)) / 1000) * b.etaDC;
  return Math.max(0, rise - sun) / b.etaC;
}

/**
 * The plan as it is shown: the charging quarters in which the battery is
 * full carry `f`, and a block that gets full on the way is two blocks, the
 * second one `full`. A quarter that the group or the user's own limit holds
 * back is waiting, not full.
 */
export function showPlan(
  plan: PlanResult,
  b: Cells & Pick<PlannerBattery, 'maxSoc'>,
  firstPart: number,
  zone: string
): PlanResult {
  const { rows } = plan;
  const top = b.maxSoc * 100 - NEAR_TOP_PCT;
  const soc0 = plan.inp.soc ?? 0;
  const full = (r: number): boolean => {
    const row = rows[r]!;
    return (
      charges(row.a) &&
      row.w === undefined &&
      row.pk === undefined &&
      row.soc >= top &&
      chargeKwh(rows, r, soc0, firstPart, b) * 1000 <
        FULL_W * hours(r, firstPart)
    );
  };
  const mark = new Set<number>();
  const blocks: PlanBlock[] = [];
  let from = 0;
  for (const block of plan.blocks) {
    const to = Math.min(rows.length, from + block.n);
    // The full end of the block: once full, a charge stays full.
    let k = to;
    while (k > from && full(k - 1)) k--;
    for (let r = k; r < to; r++) mark.add(r);
    if (k === to) blocks.push(block);
    else if (k === from) blocks.push({ ...block, full: true });
    else {
      const hm = localTime(rows[k]!.t, zone).hm;
      const mean = (a: number, z: number): number =>
        rows.slice(a, z).reduce((s, r) => s + r.p, 0) / (z - a);
      // How many of its quarters are on a guessed price: per piece.
      const guessed = (a: number, z: number): { g?: number } => {
        const n = rows.slice(a, z).filter(r => r.g === 1).length;
        return n > 0 ? { g: n } : {};
      };
      const { g: _g, ...whole } = block;
      const { cap: _cap, lim: _lim, ...rest } = whole;
      blocks.push(
        {
          ...whole,
          ...guessed(from, k),
          endHm: hm,
          n: k - from,
          avgPrice: mean(from, k),
          socEnd: Math.round(rows[k - 1]!.soc * 10) / 10,
        },
        {
          ...rest,
          ...guessed(k, to),
          startHm: hm,
          n: to - k,
          avgPrice: mean(k, to),
          full: true,
        }
      );
    }
    from = to;
  }
  if (mark.size === 0) return plan;
  return {
    ...plan,
    rows: rows.map((row, r) => (mark.has(r) ? { ...row, f: 1 as const } : row)),
    blocks,
  };
}

/**
 * The net cost to show (€): what the plan costs, less what is left in the
 * battery. With a backup reserve the planner counts only the charge above
 * it, so filling the reserve looked like money lost (up to € 0,66), while
 * the text promises "the value of what is still in the battery". Here all
 * charge above the lower limit counts, for the plan and for its comparison
 * alike. Without a reserve it is the planner's own number.
 */
export function shownNet(
  plan: Pick<PlanResult, 'rows' | 'inp'>,
  totals: PlanTotals,
  config: {
    battery: Pick<PlannerBattery, 'capKwh' | 'minSoc' | 'etaD'>;
    endFactor?: number;
  }
): number {
  const { rows } = plan;
  if (plan.inp.rs === undefined || rows.length === 0) return totals.netEur;
  const { capKwh, minSoc, etaD } = config.battery;
  const mean = rows.reduce((s, r) => s + r.p, 0) / rows.length;
  const left = Math.max(0, totals.endKwh - capKwh * minSoc);
  return totals.costEur - left * etaD * mean * (config.endFactor ?? 0.9);
}
