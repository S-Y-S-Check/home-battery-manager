import type { SessionSnapshot } from '../session';

/**
 * What the battery itself says goes into and comes out of its cells (0.4.27;
 * owner, 15-12): two fields of the data the app reads
 * anyway (`TotalChargePower`, `TotalBatteryOutputPower`), kept per minute as
 * `app/cells_charge_w` and `app/cells_discharge_w`. Set against the socket
 * they may show the efficiency per power; or they turn out to be a fixed
 * factor, and then they go again.
 */

export interface CellPower {
  chargeW: number | null;
  dischargeW: number | null;
}

/** Older than this, a reading says nothing about this minute. */
export const CELLS_MAX_AGE_MS = 90_000;

/**
 * Several batteries are added up, as the signals are the app's own; a value
 * is null as soon as one battery does not report it (freshly), because part
 * of a sum would look like a real reading.
 */
export function cellPowerNow(
  batteries: ReadonlyArray<
    Pick<SessionSnapshot, 'telemetry' | 'lastGoodPollAtMs'>
  >,
  nowMs: number
): CellPower {
  const sum = (key: 'cellsChargeW' | 'cellsDischargeW'): number | null => {
    let total: number | null = null;
    for (const b of batteries) {
      const fresh =
        b.lastGoodPollAtMs !== null &&
        nowMs - b.lastGoodPollAtMs <= CELLS_MAX_AGE_MS;
      const w = fresh ? (b.telemetry?.[key] ?? null) : null;
      if (w === null) return null;
      total = (total ?? 0) + w;
    }
    return total;
  };
  return { chargeW: sum('cellsChargeW'), dischargeW: sum('cellsDischargeW') };
}
