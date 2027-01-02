// Pure pairing logic for the plug driver, kept out of driver.ts for the
// reason drivers/pv/driver-pairing.ts gives: driver.ts mixes
// `export default class` with Homey's `module.exports =`, which Vitest
// cannot import.

import { createHash } from 'node:crypto';
import { intText } from '../../lib/ems/amount';
import type { TextLang } from '../../lib/ems/text-lang';
import { batteryNameWithoutId } from '../../lib/homey/device-name';
import { storedHashes } from '../../lib/plug-direct/serial';
import { parsePlugSettings } from '../../lib/plug-direct/settings';
import type { PlugReading } from '../../lib/protocol/plugs';
import type { BatteryChoice } from '../pv/driver-pairing';

/**
 * 0.5.0: a smart plug coupled to a battery, read from the battery's
 * own poll frame. Pairing picks the battery, then one of the plugs in its
 * last frame. Nothing here contacts any hardware.
 */

export const PLUG_ID_PREFIX = 'plug:';

/**
 * 0.5.1: the name of a new device, in both languages (since 0.7.8 the list of
 * Homey, where a device is added, has the brand in front of it):
 * the product's own name, as the owner asked. Devices added before keep
 * their own name.
 */
export const PLUG_DEVICE_NAME = 'Smart Socket';

export interface PlugPairDevice {
  name: string;
  data: { id: string };
  store: {
    batteryDeviceId: string;
    devAddr: number;
    // Only to notice that another plug took this DevAddr; never the serial.
    plugSnHash: string | null;
  };
}

export interface PairedPlugDeviceLike {
  getName(): string;
  getStore(): unknown;
  getData(): unknown;
  /** Every Homey device has it; optional so a test double may leave it out. */
  getSettings?(): unknown;
}

export interface PlugOption {
  devAddr: number;
  // 1-based position in the battery's list, which is sorted by DevAddr.
  number: number;
  powerW: number | null;
  on: boolean | null;
  // Name of the device this plug was already added as, or null.
  addedAs: string | null;
}

export interface PlugLabelTexts {
  plug: string;
  now: string;
  on: string;
  off: string;
  // With {name} for the existing device's name.
  added: string;
  // 0.7.0: the sign between the thousands ("1.500 W"); Dutch without it.
  lang?: TextLang;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * A short hash for ids. The battery's data id is its serial number, so the
 * plug's own id carries only this, never the id itself.
 */
export function shortHash(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 12);
}

function devAddrFrom(value: unknown): number | null {
  if (typeof value === 'string' && value.trim() === '') return null;
  const num = typeof value === 'number' ? value : Number(value);
  return Number.isInteger(num) && num >= 0 ? num : null;
}

/** Battery id and DevAddr out of what the pair view emitted. */
export function parsePlugSelection(data: unknown): {
  batteryId: string;
  devAddr: number;
} {
  const record = asRecord(data);
  const batteryId = record.id;
  if (typeof batteryId !== 'string' || batteryId === '') {
    throw new Error('No battery was selected.');
  }
  const devAddr = devAddrFrom(record.devAddr);
  if (devAddr === null) throw new Error('No plug was selected.');
  return { batteryId, devAddr };
}

/** The name of the device already added for this plug, or null. */
export function findExistingPlug(
  devices: readonly PairedPlugDeviceLike[],
  batteryDeviceId: string,
  devAddr: number
): string | null {
  for (const device of devices) {
    const store = asRecord(device.getStore());
    if (
      store.batteryDeviceId === batteryDeviceId &&
      store.devAddr === devAddr
    ) {
      return device.getName();
    }
  }
  return null;
}

/**
 * 0.6.7: as findExistingPlug, only the devices that read it through the
 * battery: one that is read directly keeps its old place in its store.
 */
export function findPlugAtBattery(
  devices: readonly PairedPlugDeviceLike[],
  batteryDeviceId: string,
  devAddr: number
): string | null {
  return findExistingPlug(
    devices.filter(
      device => parsePlugSettings(device.getSettings?.()).route !== 'direct'
    ),
    batteryDeviceId,
    devAddr
  );
}

/** 0.6.7: the name of the device already added for this serial, or null. */
export function findPlugBySerial(
  devices: readonly PairedPlugDeviceLike[],
  snHashes: readonly string[]
): string | null {
  for (const device of devices) {
    const store = asRecord(device.getStore());
    if (storedHashes(key => store[key]).some(h => snHashes.includes(h))) {
      return device.getName();
    }
  }
  return null;
}

/** 0.6.7: as findPlugBySerial, only the devices that read it directly. */
export function findDirectPlug(
  devices: readonly PairedPlugDeviceLike[],
  snHashes: readonly string[]
): string | null {
  return findPlugBySerial(
    devices.filter(
      device => parsePlugSettings(device.getSettings?.()).route === 'direct'
    ),
    snHashes
  );
}

/**
 * The device already added for a plug of a battery: at this place, or 0.6.7
 * read directly (that one is not at a place of a battery). A device that is
 * read through the battery at another place does not count: a plug that was
 * coupled again may have moved, and can then be added again as before.
 */
export function findAddedPlug(
  devices: readonly PairedPlugDeviceLike[],
  batteryDeviceId: string,
  plug: Pick<PlugReading, 'devAddr' | 'snHash'>
): string | null {
  return (
    findExistingPlug(devices, batteryDeviceId, plug.devAddr) ??
    findDirectPlug(devices, plug.snHash === null ? [] : [plug.snHash])
  );
}

/** One row per plug in the battery's last frame. */
export function plugOptions(
  plugs: readonly PlugReading[] | undefined,
  existing: readonly PairedPlugDeviceLike[],
  batteryDeviceId: string
): PlugOption[] {
  return (plugs ?? []).map((plug, index) => ({
    devAddr: plug.devAddr,
    number: index + 1,
    powerW: plug.powerW,
    on: plug.on,
    addedAs: findAddedPlug(existing, batteryDeviceId, plug),
  }));
}

/**
 * The text of one row: a number, the power now and on/off, so a user with
 * several plugs can tell them apart by switching one. No DevAddr, no serial.
 */
export function plugLabel(
  // A plug that is read directly has no place at a battery.
  option: Omit<PlugOption, 'devAddr'> & { devAddr?: number },
  texts: PlugLabelTexts
): string {
  const parts = [`${texts.plug} ${option.number}`];
  const addedAs = option.addedAs;
  if (addedAs !== null) {
    // A function, so a "$" in the device name is not read as a pattern.
    parts.push(texts.added.replace('{name}', () => addedAs));
    return parts.join(' · ');
  }
  if (option.powerW !== null) {
    parts.push(
      `${texts.now} ${intText(Math.round(option.powerW) || 0, texts.lang ?? 'nl')} W`
    );
  }
  if (option.on !== null) parts.push(option.on ? texts.on : texts.off);
  return parts.join(' · ');
}

/**
 * The device handed to Homey. Like the solar device it has no settings:
 * the address comes from the battery device at runtime. data.id holds a
 * hash of the battery's id plus the DevAddr, so Homey's own duplicate check
 * refuses the same plug twice, and the name has no serial in it: neither
 * the plug's nor the battery's, which a default battery name contains.
 *
 * 0.5.1: the name is "Smart Socket", numbered when the battery reports
 * several; the battery's name goes in front only when there are several
 * batteries, to tell their sockets apart.
 */
export function buildPlugPairDevice(args: {
  battery: BatteryChoice;
  plug: PlugReading;
  number: number;
  count: number;
  batteryCount: number;
}): PlugPairDevice {
  const { battery, plug } = args;
  const batteryName =
    args.batteryCount > 1 ? batteryNameWithoutId(battery.name, battery.id) : '';
  const base =
    batteryName === ''
      ? PLUG_DEVICE_NAME
      : `${batteryName} ${PLUG_DEVICE_NAME}`;
  return {
    name: args.count > 1 ? `${base} ${args.number}` : base,
    data: {
      id: `${PLUG_ID_PREFIX}${shortHash(battery.id)}:${plug.devAddr}`,
    },
    store: {
      batteryDeviceId: battery.id,
      devAddr: plug.devAddr,
      plugSnHash: plug.snHash,
    },
  };
}
