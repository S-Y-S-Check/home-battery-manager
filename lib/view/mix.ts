import type { Flow } from '../widgets/view';

/**
 * 0.5.4 (idea 6, "Stroommix-balken"): where the power of the house comes
 * from, and where the own sun goes, as shares of one bar of 100 %. The
 * settings page has the same rule in its own script (`mixShares`,
 * `mixFlowParts`; test/settings/now-mix.test.ts keeps both the same); the
 * widget "Energie nu" gets the shares from here. Pure: garbage in gives
 * an empty bar.
 */

export interface MixPart {
  key: string;
  /** The amount (W now, Wh for a day), never below 0. */
  v: number;
  /** Whole percent; the parts of one bar add up to exactly 100. */
  pct: number;
  /** More than 0, but its share rounds to 0 %: shown as "< 1 %". */
  tiny: boolean;
}

const amount = (v: unknown): number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0;

/**
 * The shares of the parts in whole percents that add up to 100: each part
 * rounded down, the percents left over to the biggest remainders (the
 * first part first on a tie). A part of 0, below 0 or without a number is
 * left out; nothing left gives an empty list.
 */
export function mixShares(
  parts: ReadonlyArray<{ key: string; v: number | null | undefined }>
): MixPart[] {
  const kept = parts
    .map(p => ({ key: p.key, v: amount(p.v) }))
    .filter(p => p.v > 0);
  const total = kept.reduce((s, p) => s + p.v, 0);
  if (!(total > 0)) return [];
  const exact = kept.map(p => (p.v / total) * 100);
  const pct = exact.map(x => Math.floor(x));
  let left = 100 - pct.reduce((s, x) => s + x, 0);
  const order = exact
    .map((x, k) => ({ k, rest: x - Math.floor(x) }))
    .sort((a, b) => b.rest - a.rest || a.k - b.k);
  for (const o of order) {
    if (left <= 0) break;
    pct[o.k]! += 1;
    left--;
  }
  return kept.map((p, k) => ({
    key: p.key,
    v: p.v,
    pct: pct[k]!,
    tiny: pct[k] === 0,
  }));
}

const toHouse = (to: string): boolean =>
  to === 'house' || to.startsWith('house:');
const fromSun = (from: string): boolean => from === 'sun' || from === 'sunDc';

/**
 * What the house runs on: the sun, the battery and the grid (`energyFlows`
 * now in W, or the flows of a day in Wh), in that order.
 */
export function houseMix(flows: readonly Flow[]): MixPart[] {
  const sum = { sun: 0, battery: 0, grid: 0 };
  for (const f of flows ?? []) {
    if (!f || !toHouse(String(f.to))) continue;
    const key = fromSun(f.from) ? 'sun' : f.from;
    if (key === 'sun' || key === 'battery' || key === 'grid') {
      sum[key] += amount(f.w);
    }
  }
  return mixShares([
    { key: 'sun', v: sum.sun },
    { key: 'battery', v: sum.battery },
    { key: 'grid', v: sum.grid },
  ]);
}

/**
 * Where the own sun (roof and the panels on the battery) went: the house,
 * the battery (its own use too) and the grid, in that order.
 */
export function sunMix(flows: readonly Flow[]): MixPart[] {
  const sum = { house: 0, battery: 0, grid: 0 };
  for (const f of flows ?? []) {
    if (!f || !fromSun(f.from)) continue;
    const to = String(f.to);
    const key = toHouse(to)
      ? 'house'
      : to === 'battery' || to === 'own'
        ? 'battery'
        : to === 'grid'
          ? 'grid'
          : null;
    if (key !== null) sum[key] += amount(f.w);
  }
  return mixShares([
    { key: 'house', v: sum.house },
    { key: 'battery', v: sum.battery },
    { key: 'grid', v: sum.grid },
  ]);
}

/**
 * 0.5.5 (owner, 18-12: 0,33 kWh went to the grid, but no bar showed it):
 * where the power out of the battery went: the house and the grid, in
 * that order. Its parts add up to the tile "Accu (eruit)".
 */
export function batteryMix(flows: readonly Flow[]): MixPart[] {
  const sum = { house: 0, grid: 0 };
  for (const f of flows ?? []) {
    if (!f || f.from !== 'battery') continue;
    const to = String(f.to);
    if (toHouse(to)) sum.house += amount(f.w);
    else if (to === 'grid') sum.grid += amount(f.w);
  }
  return mixShares([
    { key: 'house', v: sum.house },
    { key: 'grid', v: sum.grid },
  ]);
}
