// 0.6.9: the grid power for the minute check (`fastCheck`). Homey keeps the
// last value of a meter that is gone, and the failover (`grid-failover.ts`)
// only looks at a plan run: the overload check then kept an old 3000 W as
// "ok" for 6 to 10 minutes while the house drew 8000 W. For that minute the
// next meter of the role that is all right counts; without one, no reading.
//
// The meter in use is asked first and alone: while Homey has it available
// nothing changes. Pure: no Homey, no clock.
//
// 0.7.1: a meter that Homey no longer has for the app is away too (before, its
// answer, 404 or 403, ended the check), and the last meter to ask is the
// battery's own: it reads the grid meter by itself, not through Homey.

import type { RoleRef } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';
import { baseProblem, sampleOf } from './grid-failover';

/** The grid meters of the user in their order, then the battery's own. */
export const minuteMeters = (
  grid: readonly RoleRef[],
  batteryId: string | null
): readonly RoleRef[] =>
  batteryId === null || grid.some(r => r.deviceId === batteryId)
    ? grid
    : [...grid, { deviceId: batteryId, capability: 'measure_power.grid' }];

/** The value of a meter that is all right now, else null. */
function healthyW(
  ref: RoleRef,
  device: DeviceSnapshot | null,
  nowMs: number
): number | null {
  if (device === null) return null;
  const sample = sampleOf(ref, [device]);
  return baseProblem(sample, nowMs) === null ? sample.value : null;
}

/**
 * `meters`: the other grid meters in their order (`minuteMeters`), asked for
 * only when the meter in use is away or gives no value. `device` gives null for
 * one that Homey does not have; a read of the meter in use that fails (no
 * answer from Homey) throws, as it did: it says nothing about the meter.
 */
export async function minuteGridW(
  ref: RoleRef | null,
  meters: () => readonly RoleRef[],
  device: (id: string) => Promise<DeviceSnapshot | null>,
  nowMs: () => number
): Promise<number | null> {
  if (ref === null) return null;
  const inUse = await device(ref.deviceId);
  const value = inUse?.capabilities[ref.capability]?.value;
  // Homey gives null for a value that never came: that was 0 W here.
  if (inUse?.available && value !== null && Number.isFinite(Number(value))) {
    return Number(value);
  }
  for (const other of meters()) {
    // Two readings of one device: that device is what is away.
    if (other.deviceId === ref.deviceId) continue;
    const w = healthyW(
      other,
      await device(other.deviceId).catch(() => null),
      nowMs()
    );
    if (w !== null) return w;
  }
  return null;
}
