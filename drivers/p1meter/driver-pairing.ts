// Pure pairing logic for the P1 meter driver, kept out of driver.ts and
// device.ts for the same reason as the battery and PV drivers: those files
// mix `export default class` with a `module.exports =` reassignment for
// Homey's loader, and that combination crashes under Vitest the moment
// anything imports it.

import { isIPv4 } from 'node:net';
import type Homey from 'homey';
import { batteryNameWithoutId } from '../../lib/homey/device-name';
import { resolveHost, resolveSerial } from '../battery/driver-pairing';
import {
  normalizeP1Host,
  normalizeP1Port,
  P1_DEFAULT_PORT,
  sameHost,
  type P1Address,
  type P1ProbeOutcome,
} from '../../lib/p1meter/client';
import {
  isStorageType,
  P1_METER_TYPE,
  PLUG_TYPE,
  parseDeviceType,
  type PairedMeterLike,
} from '../../lib/p1meter/identify';

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

/** One entry of the `sunpura_mdns` discovery, as far as pairing needs it. */
export interface DiscoveredMeterEntry {
  host: string;
  serial: string | null;
  deviceType: number | null;
}

export function entryFromDiscovery(
  result: Homey.DiscoveryResultMDNSSD
): DiscoveredMeterEntry {
  const txt = asRecord(result.txt);
  return {
    host: resolveHost(txt, result.address),
    serial: resolveSerial(txt),
    deviceType: parseDeviceType(txt),
  };
}

/** The shape handed to Homey's pairing (list_devices and createDevice). */
export interface P1PairDevice {
  name: string;
  data: { id: string };
  /** The serial is only compared by the battery's pairing, never shown. */
  store: { serial: string | null };
  settings: { host: string; port: number };
}

/** The mDNS serial when known, else `p1-<host>`: never shown to the user. */
export function meterDeviceId(mdnsSerial: string | null, host: string): string {
  return mdnsSerial ?? `p1-${host}`;
}

/**
 * The device to add. Its name is a plain label ("P1 meter"), never the
 * serial number; the user can rename it.
 */
export function buildMeterPairDevice(
  input: {
    address: P1Address;
    mdnsSerial: string | null;
    frameSerial: string | null;
  },
  label: string
): P1PairDevice {
  return {
    name: label,
    data: { id: meterDeviceId(input.mdnsSerial, input.address.host) },
    store: { serial: input.mdnsSerial ?? input.frameSerial },
    settings: { host: input.address.host, port: input.address.port },
  };
}

/** The slice of a paired battery device this module needs. */
export interface PairedBatteryLike {
  getName(): string;
  getSettings(): unknown;
  /** Homey devices have both; optional so a test double may leave them out. */
  getData?(): unknown;
  getStoreValue?(key: string): unknown;
}

/** Shown instead of a battery name that held nothing but its serial. */
export const NAME_WITHOUT_ID_FALLBACK = '…';

/**
 * The battery's name for a message, without its serial: a battery added
 * from discovery before 0.5.0 is named "Thuisaccu <serial>" by default, its
 * data id being that serial. The stored serial is left out as well.
 */
export function batteryDisplayName(battery: PairedBatteryLike): string {
  let name = battery.getName();
  const ids = [
    asRecord(battery.getData?.()).id,
    battery.getStoreValue?.('serial'),
  ];
  for (const id of ids) {
    if (typeof id === 'string') name = batteryNameWithoutId(name, id);
  }
  return name === '' ? NAME_WITHOUT_ID_FALLBACK : name;
}

/** The name of a paired battery at this host (any port), or null. */
export function findBatteryAtHost(
  batteries: readonly PairedBatteryLike[],
  host: string
): string | null {
  for (const battery of batteries) {
    if (sameHost(asRecord(battery.getSettings()).host, host)) {
      return batteryDisplayName(battery);
    }
  }
  return null;
}

/** The name of a paired P1 meter at this address or with this id, or null. */
export function findPairedMeter(
  meters: readonly PairedMeterLike[],
  address: P1Address,
  id: string | null = null
): string | null {
  for (const meter of meters) {
    const settings = asRecord(meter.getSettings());
    const sameAddress =
      sameHost(settings.host, address.host) && settings.port === address.port;
    const sameId = id !== null && asRecord(meter.getData()).id === id;
    if (sameAddress || sameId) return meter.getName();
  }
  return null;
}

export interface PairingContext {
  batteries: readonly PairedBatteryLike[];
  meters: readonly PairedMeterLike[];
}

export type MeterListAction =
  'probe' | 'storage_type' | 'plug_type' | 'battery_host' | 'already_paired';

/**
 * Whether a discovered entry is worth one GET of its web page. A storage
 * type and the address of a paired battery are never touched: the battery
 * serves one connection at a time and must not be disturbed while pairing.
 */
export function meterListAction(
  entry: DiscoveredMeterEntry,
  context: PairingContext
): MeterListAction {
  if (isStorageType(entry.deviceType)) return 'storage_type';
  // 0.5.1: a Smart Socket in its "http" mode is no meter; 0.6.7: it has a
  // driver of its own that reads it (drivers/plug), so it is not asked here.
  if (entry.deviceType === PLUG_TYPE) return 'plug_type';
  if (findBatteryAtHost(context.batteries, entry.host) !== null) {
    return 'battery_host';
  }
  // Any port: a meter's web page is on 80, whatever was typed by hand.
  const pairedHere = context.meters.some(meter =>
    sameHost(asRecord(meter.getSettings()).host, entry.host)
  );
  const id = meterDeviceId(entry.serial, entry.host);
  const pairedById = context.meters.some(
    meter => asRecord(meter.getData()).id === id
  );
  return pairedHere || pairedById ? 'already_paired' : 'probe';
}

export interface MeterListResult {
  devices: P1PairDevice[];
  /** Entries per outcome, for one log line without addresses or serials. */
  counts: Record<MeterListAction | 'not_a_meter', number>;
}

/**
 * The P1 meters to offer: every discovered entry that may be probed and
 * whose web page answers like a meter. Probes run side by side, each with
 * its own time limit, so a list of five devices takes about as long as one.
 */
export async function listMeterDevices(
  entries: readonly DiscoveredMeterEntry[],
  context: PairingContext,
  probe: (address: P1Address) => Promise<P1ProbeOutcome>,
  label: string
): Promise<MeterListResult> {
  const counts: MeterListResult['counts'] = {
    probe: 0,
    storage_type: 0,
    plug_type: 0,
    battery_host: 0,
    already_paired: 0,
    not_a_meter: 0,
  };
  const seenHosts = new Set<string>();
  const toProbe: DiscoveredMeterEntry[] = [];
  for (const entry of entries) {
    const key = entry.host.trim().toLowerCase();
    if (seenHosts.has(key)) continue;
    seenHosts.add(key);
    const action = meterListAction(entry, context);
    counts[action] += 1;
    if (action === 'probe') toProbe.push(entry);
  }

  const outcomes = await Promise.all(
    toProbe.map(async entry => {
      const address = { host: entry.host, port: P1_DEFAULT_PORT };
      try {
        return { entry, address, outcome: await probe(address) };
      } catch {
        return {
          entry,
          address,
          outcome: { ok: false, reason: 'unreachable' } as P1ProbeOutcome,
        };
      }
    })
  );

  const devices: P1PairDevice[] = [];
  for (const { entry, address, outcome } of outcomes) {
    if (!outcome.ok) {
      counts.not_a_meter += 1;
      continue;
    }
    devices.push(
      buildMeterPairDevice(
        {
          address,
          mdnsSerial: entry.serial,
          frameSerial: outcome.frame.serial,
        },
        label
      )
    );
  }
  return { devices, counts };
}

/** The mDNS serial of a non-battery entry at this host, if discovery saw it. */
export function mdnsSerialForHost(
  entries: readonly DiscoveredMeterEntry[],
  host: string
): string | null {
  for (const entry of entries) {
    if (isStorageType(entry.deviceType)) continue;
    if (sameHost(entry.host, host) && entry.serial !== null) {
      return entry.serial;
    }
  }
  return null;
}

export type AddressInput =
  { ok: true; address: P1Address } | { ok: false; reason: 'host' | 'port' };

/**
 * Reads a typed address: from the manual pairing view or the device
 * settings. An empty port means the usual 80.
 */
export function parseAddressInput(host: unknown, port: unknown): AddressInput {
  const cleanHost = normalizeP1Host(host);
  if (cleanHost === null) return { ok: false, reason: 'host' };
  const empty =
    port === undefined ||
    port === null ||
    (typeof port === 'string' && port.trim() === '');
  const cleanPort = empty ? P1_DEFAULT_PORT : normalizeP1Port(port);
  if (cleanPort === null) return { ok: false, reason: 'port' };
  return { ok: true, address: { host: cleanHost, port: cleanPort } };
}

/** The manual pairing view's payload: `{ host, port }`. */
export function parseManualPayload(data: unknown): AddressInput {
  const record = asRecord(data);
  return parseAddressInput(record.host, record.port);
}

export type AddressConflict =
  { kind: 'battery'; name: string } | { kind: 'meter'; name: string };

/**
 * Whether a typed address is already taken: by a battery (then it is not a
 * meter, and its one connection must not be disturbed) or by another P1
 * meter device. `meters` must not include the device being changed.
 */
export function addressConflict(
  address: P1Address,
  context: PairingContext,
  id: string | null = null
): AddressConflict | null {
  const battery = findBatteryAtHost(context.batteries, address.host);
  if (battery !== null) return { kind: 'battery', name: battery };
  const meter = findPairedMeter(context.meters, address, id);
  if (meter !== null) return { kind: 'meter', name: meter };
  return null;
}

/** An IPv4 address of a home network (10.x, 172.16 to 172.31, 192.168.x). */
function atHome(host: string): boolean {
  if (!isIPv4(host)) return false;
  const [a, b] = host.split('.').map(Number);
  return (
    a === 10 || (a === 172 && b! >= 16 && b! <= 31) || (a === 192 && b === 168)
  );
}

/**
 * 0.6.9: where the meter with this id announces itself now, when that is not
 * the address that failed. Null for a device added without an mDNS serial
 * (`p1-<host>`), for anything outside the home network, for the address of a
 * battery or of another meter, and for an address that something else
 * announces too: Homey keeps old announcements, and after a new round of
 * addresses that one may be of the battery or of another smart meter by now.
 */
export function movedMeterAddress(
  entries: readonly DiscoveredMeterEntry[],
  id: unknown,
  failed: P1Address,
  context: PairingContext
): P1Address | null {
  if (typeof id !== 'string' || id === '' || id.startsWith('p1-')) return null;
  for (const { host, serial, deviceType } of entries) {
    if (serial !== id || deviceType !== P1_METER_TYPE) continue;
    if (!atHome(host) || sameHost(host, failed.host)) continue;
    if (entries.some(e => e.serial !== id && sameHost(e.host, host))) continue;
    const address = { host, port: failed.port };
    if (addressConflict(address, context) === null) return address;
  }
  return null;
}
