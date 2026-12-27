// Pure logic for a Smart Socket that is read directly (0.6.7): which plugs
// were found on the home network, and the device to add. Out of driver.ts
// for the reason ./driver-pairing.ts gives.

import type { DiscoveredMeterEntry } from '../p1meter/driver-pairing';
import { PLUG_TYPE } from '../../lib/p1meter/identify';
import {
  PLUG_DEFAULT_PORT,
  plugAddress,
  type PlugAddress,
} from '../../lib/plug-direct/address';
import {
  serialHashes,
  type PlugDirectReading,
} from '../../lib/plug-direct/reading';
import { SN_HASH_KEY, SN_HASHES_KEY } from '../../lib/plug-direct/serial';
import {
  HOST_SETTING,
  PORT_SETTING,
  ROUTE_SETTING,
  SWITCH_SETTING,
} from '../../lib/plug-direct/settings';
import { PLUG_DEVICE_NAME, PLUG_ID_PREFIX } from './driver-pairing';

/** Key in the device's store: where the plug answered last. */
export const ADDRESS_KEY = 'directAddress';

export interface FoundPlug {
  address: PlugAddress;
  snHashes: readonly [string, ...string[]];
}

/** More plugs than this on one network are not all asked while pairing. */
const MAX_FOUND = 16;

/**
 * The plugs that announce themselves (only in their "http" mode). The port
 * in the announcement (8092) gives no answer and is not used.
 */
export function foundPlugs(
  entries: readonly DiscoveredMeterEntry[]
): FoundPlug[] {
  const found: FoundPlug[] = [];
  for (const { host, serial, deviceType } of entries) {
    if (deviceType !== PLUG_TYPE || serial === null) continue;
    const address = plugAddress(host, PLUG_DEFAULT_PORT);
    const [first, ...others] = serialHashes(serial);
    if (address === null || first === undefined) continue;
    if (found.some(plug => plug.address.host === address.host)) continue;
    found.push({ address, snHashes: [first, ...others] });
  }
  return found.slice(0, MAX_FOUND);
}

/** Where the plug with this serial announces itself, or null. */
export function findPlugAddress(
  found: readonly FoundPlug[],
  snHashes: readonly string[],
  port: unknown
): PlugAddress | null {
  const plug = found.find(({ snHashes: seen }) =>
    snHashes.some(hash => seen.includes(hash))
  );
  return plug === undefined ? null : plugAddress(plug.address.host, port);
}

export interface DirectPairDevice {
  name: string;
  data: { id: string };
  store: {
    [SN_HASH_KEY]: string;
    [SN_HASHES_KEY]: string[];
    [ADDRESS_KEY]: PlugAddress;
  };
  settings: Record<string, string | number | boolean>;
}

/**
 * The device to add. A typed address is kept in the settings; for a found
 * plug that field stays empty, so the app follows it to a new address.
 * Switching is off until the person turns it on.
 */
export function buildDirectPairDevice(
  reading: PlugDirectReading,
  address: PlugAddress,
  typed: boolean
): DirectPairDevice {
  const [snHash] = reading.snHashes;
  return {
    name: PLUG_DEVICE_NAME,
    data: { id: `${PLUG_ID_PREFIX}sn:${snHash}` },
    store: {
      [SN_HASH_KEY]: snHash,
      [SN_HASHES_KEY]: [...reading.snHashes],
      [ADDRESS_KEY]: address,
    },
    settings: {
      [ROUTE_SETTING]: 'direct',
      [HOST_SETTING]: typed ? address.host : '',
      [PORT_SETTING]: address.port,
      [SWITCH_SETTING]: false,
    },
  };
}

export type DirectSelection =
  | { kind: 'found'; key: string }
  | { kind: 'typed'; address: PlugAddress }
  | { kind: 'bad_address' }
  | { kind: 'none' };

/** What the pair view sent: a found plug, or an address. */
export function parseDirectSelection(data: unknown): DirectSelection {
  const record =
    typeof data === 'object' && data !== null
      ? (data as Record<string, unknown>)
      : {};
  if (typeof record.host === 'string' && record.host.trim() !== '') {
    const address = plugAddress(record.host, record.port);
    return address === null
      ? { kind: 'bad_address' }
      : { kind: 'typed', address };
  }
  return typeof record.key === 'string' && record.key !== ''
    ? { kind: 'found', key: record.key }
    : { kind: 'none' };
}
