import type { EnergyQuarter } from './day-energy';

/**
 * 0.4.29: what came from and went to the grid today, from the
 * counters of the grid meter (per quarter from `returned.ts`) instead of
 * the mean power: that loses short feed-in, because taking and giving back
 * within a quarter cancel out ("eruit 0,05 kWh" while the meter counted
 * 0,18). Only for the card "Vandaag tot nu"; the split of the flows and the
 * widgets stay on the means.
 *
 * The four tiles must add up: house = taken − returned + sun − battery. So
 * the house moves by as much as the net of the counters differs from that
 * of the means (a reading a minute against every second: some 0,0x kWh).
 *
 * Null = the means stay: no quarter with both counters, or counters that
 * tell another story than the power (a counter that runs an hour behind,
 * another meter).
 *
 * Pure: no Homey, no clock, no I/O.
 */

export interface MeterGrid {
  importKwh: number;
  exportKwh: number;
  houseKwh: number;
}

const KWH = 0.25 / 1000;
/** The net of counters and means may differ this much (kWh, and share). */
const MAX_DIFF_KWH = 0.3;
const MAX_DIFF_SHARE = 0.1;

const r2 = (x: number): number => Math.round(x * 100) / 100;

export function meterGrid(
  quarters: ReadonlyArray<EnergyQuarter | null>,
  taken: ReadonlyArray<number | null>,
  returned: ReadonlyArray<number | null>,
  /** The house by the means (kWh). */
  houseKwh: number
): MeterGrid | null {
  let imp = 0;
  let exp = 0;
  let meanNet = 0;
  let counted = 0;
  quarters.forEach((q, k) => {
    // A quarter without measurements is in none of the tiles.
    if (q === null) return;
    const mean = q.p1W * KWH;
    meanNet += mean;
    const t = taken[k] ?? null;
    const r = returned[k] ?? null;
    if (t === null || r === null) {
      imp += Math.max(0, mean);
      exp += Math.max(0, -mean);
      return;
    }
    counted++;
    imp += t;
    exp += r;
  });
  if (counted === 0) return null;
  const diff = imp - exp - meanNet;
  if (Math.abs(diff) > Math.max(MAX_DIFF_KWH, MAX_DIFF_SHARE * (imp + exp))) {
    return null;
  }
  return {
    importKwh: r2(imp),
    exportKwh: r2(exp),
    houseKwh: r2(Math.max(0, houseKwh + diff)),
  };
}
