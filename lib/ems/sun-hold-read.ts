import { parseLocalTimestamp } from '../db/time';
import type { RoleRef } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';
import { MARGIN_W, type GroupReading } from './group-guard';

/**
 * 0.6.7 (M8): the readings for a look of `sun-hold.ts`. A device that is
 * gone gives an error in Homey, not an empty answer; here it has no reading,
 * so that the look goes on and the battery is told to hold.
 */
export interface SunReadings {
  p1W: number | null;
  p1AgeS: number | null;
  socketW: number | null;
  socketAgeS: number | null;
  soc: number | null;
  dataAgeS: number | null;
}

const num = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;

export async function readForSun(
  refs: { p1: RoleRef | null; socket: RoleRef | null; soc?: RoleRef | null },
  device: (id: string) => Promise<DeviceSnapshot | null>,
  now: () => number,
  timeZone: string
): Promise<SunReadings> {
  const get = async (r: RoleRef | null | undefined) => {
    if (!r) return null;
    const d = await device(r.deviceId).catch(() => null);
    return d === null || d.available === false ? null : d;
  };
  const ageS = (at: number | null): number | null =>
    at === null || !Number.isFinite(at)
      ? null
      : Math.max(0, Math.round((now() - at) / 1000));
  const cap = (d: DeviceSnapshot | null, r: RoleRef | null | undefined) =>
    r ? d?.capabilities[r.capability] : undefined;
  const socket = await get(refs.socket);
  const battery = await get(refs.soc);
  // The grid last: the newest reading decides.
  const grid = await get(refs.p1);
  const p1 = cap(grid, refs.p1);
  const plug = cap(socket, refs.socket);
  const poll = battery?.capabilities.battery_last_update;
  return {
    p1W: num(p1?.value),
    p1AgeS: ageS(p1?.lastUpdated ? Date.parse(p1.lastUpdated) : null),
    socketW: num(plug?.value),
    socketAgeS: ageS(plug?.lastUpdated ? Date.parse(plug.lastUpdated) : null),
    soc: num(cap(battery, refs.soc)?.value),
    dataAgeS: ageS(
      poll?.lastUpdated
        ? Date.parse(poll.lastUpdated)
        : parseLocalTimestamp(poll?.value, timeZone)
    ),
  };
}

/** Older than this the group's reading says nothing (it comes every minute). */
const GROUP_OLD_MS = 3 * 60_000;

/**
 * Room on the group of the battery, the guard's own margin kept free; null
 * without a shared group. Nothing known, a ceiling or a group that is out:
 * no room.
 */
export function sunRoom(
  shared: boolean,
  group: { reading: GroupReading | null; cap: unknown; out: unknown } | null,
  nowMs: number
): number | null {
  if (!shared) return null;
  const r = group?.reading ?? null;
  if (group === null || r === null || r.groupW === null) return 0;
  if (group.cap !== null || group.out !== null) return 0;
  if (nowMs - r.at > GROUP_OLD_MS) return 0;
  return r.limitW - MARGIN_W - r.groupW;
}
