/**
 * 0.5.5: how much current the cells of a Sunpura battery may take
 * and give, by cell temperature and charge, from the maker's own data.
 *
 * Source: the maker's mapping table, allowed by the maker 18-12-2026
 * (Hithium TI 50Ah, "Charge and Discharge Current-rate Mapping"). It may be
 * used in code and calculations, also in public source; the page never
 * shows the table or its values, only in words what the battery does.
 *
 * Per pack (15 cells in series, 50 Ah): a C-rate per cell temperature band
 * (tMin <= T < tMax, °C) and per 10 % of charge (0–10, …, 90–100; 100 %
 * belongs to the last band). 1C = 50 A.
 * ◐ Outside the listed temperatures: 0 (the safe side).
 * ◐ Packs = capacity / 2.4 kWh, rounded, at least 1; they work in parallel.
 * ◐ Pack voltage 48 V (15 × 3.2 V nominal): watts = C × 50 A × 48 V × packs,
 *   power at the cells, in the same kWh as the capacity.
 * Pure: no Homey, no clock.
 */

export const PACK_KWH = 2.4;
export const PACK_AH = 50;
/** ◐ 15 cells × 3.2 V nominal (LFP). */
export const PACK_V = 48;

interface MapRow {
  lo: number; // °C, from
  hi: number; // °C, below
  c: readonly number[]; // C per 10 % of charge
}

const row = (lo: number, c: readonly number[]): MapRow => ({
  lo,
  hi: lo + 5,
  c,
});
const flat = (lo: number, c: number): MapRow => row(lo, Array(10).fill(c));

/** Charging, −20 … 60 °C. */
const CHARGE: readonly MapRow[] = [
  row(-20, [0.05, 0.05, 0.03, 0.03, 0.03, 0.01, 0.01, 0.01, 0.01, 0.01]),
  row(-15, [0.05, 0.05, 0.03, 0.03, 0.03, 0.03, 0.01, 0.01, 0.01, 0.01]),
  row(-10, [0.2, 0.2, 0.1, 0.1, 0.1, 0.1, 0.05, 0.05, 0.05, 0.05]),
  row(-5, [0.3, 0.2, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.05, 0.05]),
  row(0, [0.3, 0.3, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.1]),
  row(5, [0.5, 0.5, 0.3, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2, 0.2]),
  row(10, [0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.3, 0.3]),
  row(15, [0.7, 0.7, 0.7, 0.7, 0.7, 0.7, 0.7, 0.7, 0.5, 0.5]),
  flat(20, 1),
  flat(25, 1),
  flat(30, 1),
  flat(35, 1),
  flat(40, 1),
  flat(45, 0.5),
  flat(50, 0.5),
  flat(55, 0.5),
];

/** Discharging, −30 … 60 °C. */
const DISCHARGE: readonly MapRow[] = [
  flat(-30, 0.5),
  flat(-25, 0.5),
  flat(-20, 0.5),
  flat(-15, 0.5),
  flat(-10, 0.5),
  flat(-5, 0.5),
  flat(0, 1),
  flat(5, 1),
  flat(10, 1),
  flat(15, 1),
  row(20, [1, 1, 1, 1, 2, 2, 2, 2, 2, 2]),
  row(25, [1, 1, 1, 1, 2, 2, 2, 2, 2, 2]),
  row(30, [1, 1, 1, 1, 1, 2, 2, 2, 2, 2]),
  row(35, [0.5, 0.5, 0.5, 0.5, 1, 1, 1, 1, 1, 1]),
  row(40, [0.5, 0.5, 0.5, 0.5, 0.5, 1, 1, 1, 1, 1]),
  flat(45, 0.5),
  flat(50, 0.5),
  flat(55, 0.5),
];

/** The packs in a battery of this capacity (◐ parallel), at least 1. */
export function packsOf(capKwh: number): number {
  return Number.isFinite(capKwh)
    ? Math.max(1, Math.round(capKwh / PACK_KWH))
    : 1;
}

/** The band of 10 % a charge belongs to (0 … 9); 100 % is in the last. */
export function socBand(socPct: number): number {
  if (!Number.isFinite(socPct)) return 0;
  return Math.max(0, Math.min(9, Math.floor(socPct / 10)));
}

const rowOf = (rows: readonly MapRow[], cellC: number): MapRow | null =>
  Number.isFinite(cellC)
    ? (rows.find(r => cellC >= r.lo && cellC < r.hi) ?? null)
    : null;

/** C-rate the cells may be charged with; 0 outside the table (◐). */
export function chargeC(cellC: number, socPct: number): number {
  return rowOf(CHARGE, cellC)?.c[socBand(socPct)] ?? 0;
}

/** C-rate the cells may be discharged with; 0 outside the table (◐). */
export function dischargeC(cellC: number, socPct: number): number {
  return rowOf(DISCHARGE, cellC)?.c[socBand(socPct)] ?? 0;
}

// Whole watts: the table's steps (0,01C) are 24 W a pack.
const watts = (c: number, packs: number): number =>
  Math.round(c * PACK_AH * PACK_V * Math.max(1, packs));

/** The most the cells take (W, at the cells). */
export function chargeCapW(
  cellC: number,
  socPct: number,
  packs: number
): number {
  return watts(chargeC(cellC, socPct), packs);
}

/** The most the cells give (W, at the cells). */
export function dischargeCapW(
  cellC: number,
  socPct: number,
  packs: number
): number {
  return watts(dischargeC(cellC, socPct), packs);
}

/** Per 10 % of charge the most the cells take (W, at the cells). */
export function chargeCapsW(cellC: number, packs: number): number[] {
  const r = rowOf(CHARGE, cellC);
  return Array.from({ length: 10 }, (_, k) => watts(r?.c[k] ?? 0, packs));
}

/** Per 10 % of charge the most the cells give (W, at the cells). */
export function dischargeCapsW(cellC: number, packs: number): number[] {
  const r = rowOf(DISCHARGE, cellC);
  return Array.from({ length: 10 }, (_, k) => watts(r?.c[k] ?? 0, packs));
}

/**
 * The least the cells give at any charge from the coldest temperature in
 * the table up to `upToC` (W, at the cells): when the inverter never asks
 * more, the cold never holds discharging back.
 */
export function dischargeLeastW(upToC: number, packs: number): number {
  let least = Infinity;
  for (const r of DISCHARGE) {
    if (r.lo >= upToC) continue;
    for (const c of r.c) least = Math.min(least, watts(c, packs));
  }
  return least;
}
