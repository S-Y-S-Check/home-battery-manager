import { DIAG_KEYS } from './diag/diag-store';
import { PLAN_SETTINGS_KEY } from './ems/plan-settings';
import { RESERVE_KEY } from './ems/reserve';
import { SCHEDULE_KEY } from './ems/schedule';
import { EMS_MODE_KEY } from './ems/steer';
import { DATABASE_NAME_KEY, SELECTION_KEY } from './recorder/selection';
import { ROLES_KEY } from './roles/roles';

/**
 * 0.7.2: did this app run on this Homey before? To be asked before the app
 * writes anything itself.
 *
 * Homey throws the settings away together with the app, so a new installation
 * has none. Every version so far wrote the first of these at each start, and
 * the next four soon after; the others are what its user chose. One of them is
 * enough: should some have got lost, then who had the app still keeps what he
 * had. A setting that cannot be read counts as a trace too.
 */
export const TRACES: readonly string[] = [
  DIAG_KEYS.appStart,
  DIAG_KEYS.selfTest,
  DATABASE_NAME_KEY,
  SELECTION_KEY,
  'planDefaultsV',
  ROLES_KEY,
  EMS_MODE_KEY,
  SCHEDULE_KEY,
  PLAN_SETTINGS_KEY,
  RESERVE_KEY,
];

export function ranBefore(get: (key: string) => unknown): boolean {
  try {
    return TRACES.some(key => (get(key) ?? null) !== null);
  } catch {
    return true;
  }
}
