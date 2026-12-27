import { batteriesOf } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';

/**
 * 0.7.1: what the battery is on, per minute: charging, holding, delivering or
 * self-consumption, as the app knows it (the tile: the last order the battery
 * confirmed, whoever gave it). The powers alone do not say it: a battery that
 * holds and one that follows a house of 0 W look the same. Needed to judge
 * storing the sun while holding (`sun-hold.ts`), which switches between them.
 *
 * Kept as a word in the context table, only when it changes, so a day is a few
 * dozen rows; every minute in between has the word above it. In the export
 * "context": key `battery_state`; empty = not known (the battery is away).
 */

export const STATE_KEY = 'battery_state';

/** Null: not known now; undefined: no battery of this app. */
export function batteryState(
  device: DeviceSnapshot | null
): string | null | undefined {
  if (device === null || batteriesOf([device]).length === 0) return undefined;
  if (!device.available) return null;
  const mode = device.capabilities.target_power_mode?.value;
  if (mode === 'self') return 'self-consumption';
  if (mode === 'device') return 'self-consumption (AI)';
  const w = device.capabilities.target_power?.value;
  if (mode !== 'homey' || typeof w !== 'number' || !Number.isFinite(w)) {
    return null;
  }
  return w > 0 ? 'charging' : w < 0 ? 'delivering' : 'holding';
}
