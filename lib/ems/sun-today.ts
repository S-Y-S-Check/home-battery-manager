import type { Storage } from '../db/types';
import { readRoles } from '../roles/roles';
import { measuredSolarQuarters } from './pv-guard';

/**
 * 0.5.0: the sun measured so far today, per quarter,
 * for the chart Plan per kwartier on tab Overzicht. The same sources as the
 * widget Zon (the roles pv_ac and pv_dc) and the same guard (`pv-guard.ts`):
 * a reading in the dark or one that hangs does not count. The expected sun
 * the page draws next to it comes from the plan rows (rw + dw), as in the
 * widget Energieplan. Reads only; pure apart from the storage it reads.
 */

export interface SunQuarter {
  /** Start of the quarter (ms). */
  t: number;
  /** Roof and battery panels together (W). */
  w: number;
}

/** "<device>/<capability>" of the solar roles, roof first. */
export function solarKeys(rolesRaw: unknown): string[] {
  const roles = readRoles(rolesRaw);
  return [...(roles?.current.pv_ac ?? []), ...(roles?.current.pv_dc ?? [])].map(
    r => `${r.deviceId}/${r.capability}`
  );
}

/** The measured quarters over [fromS, toS); empty when nothing is known. */
export function sunToday(
  storage: Storage,
  rolesRaw: unknown,
  fromS: number,
  toS: number,
  dark?: (startS: number, endS: number) => boolean
): SunQuarter[] {
  const keys = solarKeys(rolesRaw);
  if (keys.length === 0) return [];
  return measuredSolarQuarters(storage, keys, fromS, toS, dark) ?? [];
}
