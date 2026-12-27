// Telling Sunpura devices apart while pairing. Battery, P1 meter and plug
// all announce the same mDNS service (`sunpura_mdns`); the TXT field
// `s_type` says which kind of device it is. Sunpura's own integration only
// connects to the storage (battery) types below. 0.5.1: the Sunpura P1 meter
// sends 197 and the Smart Socket 58 (the socket only in its "http" mode); seen
// on the owner's devices on 17-12-2026. Another non-storage type alone still
// proves nothing: a device is only called a meter when its web page answers.

/** Storage (battery) types that Sunpura's own integration connects to. */
export const STORAGE_TYPES: ReadonlySet<number> = new Set([
  85, 90, 99, 131, 174,
]);

/** 0.5.1: `s_type` of the Sunpura P1 meter (SMeter). */
export const P1_METER_TYPE = 197;
/** 0.5.1: `s_type` of the Sunpura Smart Socket (SPlug), in its "http" mode. */
export const PLUG_TYPE = 58;
/** Known types that are never a battery: hidden from the battery list. */
export const KNOWN_OTHER_TYPES: ReadonlySet<number> = new Set([
  P1_METER_TYPE,
  PLUG_TYPE,
]);

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

/** The `s_type` TXT field as a number, or null when absent or not a number. */
export function parseDeviceType(txt: unknown): number | null {
  const raw = asRecord(txt).s_type;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 0) return raw;
  if (typeof raw === 'string' && /^\s*[0-9]{1,6}\s*$/.test(raw)) {
    return Number(raw);
  }
  return null;
}

export function isStorageType(deviceType: number | null): boolean {
  return deviceType !== null && STORAGE_TYPES.has(deviceType);
}

/**
 * The device types seen in one pairing, for the log: "85, 300, none".
 * Sorted and without repeats; never anything that identifies a device.
 */
export function describeDeviceTypes(types: readonly (number | null)[]): string {
  if (types.length === 0) return 'no devices';
  const numbers = [
    ...new Set(types.filter((t): t is number => t !== null)),
  ].sort((a, b) => a - b);
  const parts = numbers.map(String);
  if (types.includes(null)) parts.push('none');
  return parts.join(', ');
}

/** What pairing knows of a paired P1 meter device. */
export interface PairedMeterLike {
  getName(): string;
  getData(): unknown;
  getStore(): unknown;
  getSettings(): unknown;
}

/**
 * The serial numbers paired P1 meters are known by: the mDNS serial used as
 * their id, and the serial their web page sent while pairing. Only compared,
 * never shown.
 */
export function pairedMeterSerials(
  meters: readonly PairedMeterLike[]
): Set<string> {
  const serials = new Set<string>();
  for (const meter of meters) {
    const id = asRecord(meter.getData()).id;
    if (typeof id === 'string' && id !== '') serials.add(id);
    const serial = asRecord(meter.getStore()).serial;
    if (typeof serial === 'string' && serial !== '') serials.add(serial);
  }
  return serials;
}

export type BatteryListAction = 'offer' | 'hide' | 'probe';

/**
 * What the battery's pairing list does with one discovered entry:
 * - an entry already paired as a P1 meter (same serial) is never offered;
 * - 0.5.1: a known P1 meter or Smart Socket type is never offered, and never
 *   touched;
 * - a storage type, or no type at all, is offered exactly as before;
 * - any other type is offered unless its web page answers like a P1 meter.
 */
export function batteryListAction(
  entry: { serial: string | null; deviceType: number | null },
  meterSerials: ReadonlySet<string>
): BatteryListAction {
  if (entry.serial !== null && meterSerials.has(entry.serial)) return 'hide';
  if (entry.deviceType !== null && KNOWN_OTHER_TYPES.has(entry.deviceType)) {
    return 'hide';
  }
  if (entry.deviceType === null || isStorageType(entry.deviceType)) {
    return 'offer';
  }
  return 'probe';
}
