import { createHash } from 'node:crypto';

/**
 * 0.5.0: the smart plugs a battery reports in every poll reply, under
 * `PlugInfoList` of `EnergyParameter`. Read-only: only what is already in
 * the frame, no extra request. Pure: no Homey, no clock, no I/O.
 *
 * What is known about the fields (vendor LAN document, and the names this
 * firmware sends as tab Systeem lists them):
 *  - `DevAddr`: the number the battery knows the plug by; the key.
 *  - `PlugStatus`: 0 = off, 1 = on.
 *  - `PlugActvePower`: watts. The document's units are not reliable (its
 *    own example voltage only makes sense in tenths of a volt), so this
 *    was checked on a real plug on 17-12 (0.5.1): a kettle of about
 *    1 980 W read as about 1 980, so the scale is 1.
 *  - `PlugVol`, `PlugCurrent`, `PlugElectricity`, `PlugRatePower`: units
 *    unverified, kept raw for tab Systeem and never shown as a capability.
 *  - `DataStale`, `DataAgeMs`: not in the document; read by their names
 *    (a flag, and an age in milliseconds). On 17-12 the check on them did
 *    not fire for a plug set to "http" in the vendor app, while its last
 *    values kept coming for minutes (◐: the battery repeats them).
 *    ../homey/plug-state.ts catches that from values that stand still.
 *  - `PlugSN`: the serial. It never leaves this module: only a short hash,
 *    enough to notice that another plug took the same DevAddr.
 */

export interface PlugRawValues {
  // 0.5.1: PlugActvePower exactly as sent, before the scale and the
  // rounding of powerW. The check for values that stand still compares
  // this, so a real change below a tenth of a watt still counts.
  activePower: number | null;
  // Units unverified: kept as sent.
  voltage: number | null;
  current: number | null;
  energy: number | null;
  ratedPowerW: number | null;
  // IsInterconnect / IsThirdParty on this firmware, lsInterconnect /
  // lsThirdParty in the vendor document.
  interconnect: number | null;
  thirdParty: number | null;
  fansDevType: number | null;
}

export interface PlugReading {
  devAddr: number;
  // hashPlugSerial(PlugSN), or null when the entry has no serial.
  snHash: string | null;
  on: boolean | null;
  powerW: number | null;
  stale: boolean | null;
  dataAgeMs: number | null;
  raw: PlugRawValues;
}

/**
 * Factor from `PlugActvePower` to watts: 1, confirmed with a kettle on a
 * real plug (17-12).
 */
export const PLUG_POWER_SCALE = 1;

/**
 * A 16 A plug at 250 V carries 4 000 W at most; anything beyond, either way,
 * is a garbage value and reads as no reading. Negative is allowed: a device
 * that feeds back behind the plug.
 */
export const PLUG_POWER_LIMIT_W = 4000;

/** A frame with more plugs than this is garbage beyond this point. */
export const MAX_PLUGS = 64;

/** Short, stable and not reversible by reading: the serial never shows. */
export function hashPlugSerial(serial: string): string {
  return createHash('sha256').update(serial.trim()).digest('hex').slice(0, 12);
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finite(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

/** A flag as the battery sends it: true/false, 1/0 or their text; else null. */
export function flag(value: unknown): boolean | null {
  if (value === true || value === 1 || value === '1' || value === 'true') {
    return true;
  }
  if (value === false || value === 0 || value === '0' || value === 'false') {
    return false;
  }
  return null;
}

/** PlugStatus is documented as 0/1 only; anything else is unknown. */
function status(value: unknown): boolean | null {
  return flag(value);
}

function devAddrOf(value: unknown): number | null {
  const num = finite(value);
  return num !== null && Number.isInteger(num) && num >= 0 ? num : null;
}

function powerOf(value: unknown): number | null {
  const num = finite(value);
  if (num === null) return null;
  const watts = Math.round(num * PLUG_POWER_SCALE * 10) / 10;
  return Math.abs(watts) <= PLUG_POWER_LIMIT_W ? watts : null;
}

function ageOf(value: unknown): number | null {
  const num = finite(value);
  return num !== null && num >= 0 ? num : null;
}

function serialHashOf(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return hashPlugSerial(value);
}

function readPlug(entry: Record<string, unknown>): PlugReading | null {
  const devAddr = devAddrOf(entry.DevAddr);
  if (devAddr === null) return null;
  return {
    devAddr,
    snHash: serialHashOf(entry.PlugSN),
    on: status(entry.PlugStatus),
    powerW: powerOf(entry.PlugActvePower),
    stale: flag(entry.DataStale),
    dataAgeMs: ageOf(entry.DataAgeMs),
    raw: {
      activePower: finite(entry.PlugActvePower),
      voltage: finite(entry.PlugVol),
      current: finite(entry.PlugCurrent),
      energy: finite(entry.PlugElectricity),
      ratedPowerW: finite(entry.PlugRatePower),
      interconnect: finite(entry.IsInterconnect ?? entry.lsInterconnect),
      thirdParty: finite(entry.IsThirdParty ?? entry.lsThirdParty),
      fansDevType: finite(entry.FansDevType),
    },
  };
}

/**
 * The plugs in one EnergyParameter reply, sorted by DevAddr. An entry
 * without a usable DevAddr cannot be linked to a device and is skipped; a
 * repeated DevAddr keeps its first entry. Anything that is not a list gives
 * an empty one, so a firmware without plugs reads as "no plugs".
 */
export function parsePlugs(frame: unknown): PlugReading[] {
  const list = asRecord(frame)?.PlugInfoList;
  if (!Array.isArray(list)) return [];
  const seen = new Set<number>();
  const plugs: PlugReading[] = [];
  for (const item of list.slice(0, MAX_PLUGS)) {
    const entry = asRecord(item);
    if (entry === null) continue;
    const plug = readPlug(entry);
    if (plug === null || seen.has(plug.devAddr)) continue;
    seen.add(plug.devAddr);
    plugs.push(plug);
  }
  return plugs.sort((a, b) => a.devAddr - b.devAddr);
}
