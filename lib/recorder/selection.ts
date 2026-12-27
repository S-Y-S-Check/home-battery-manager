/**
 * What the recorder records, as chosen on the "Record" tab: per device the
 * ticked capabilities. Kept in the app settings (key below), written by the
 * settings page, read by the recorder every minute. Starts empty: a new
 * user decides what is recorded.
 */

export const SELECTION_KEY = 'recSelection';
export const ENABLED_KEY = 'recEnabled';
export const RETENTION_KEY = 'recRawRetentionDays';
export const DATABASE_NAME_KEY = 'dbName';

export const MAX_DEVICES = 200;
export const MAX_CAPABILITIES_PER_DEVICE = 60;

export interface DeviceSelection {
  name: string;
  caps: string[];
}

export interface Selection {
  devices: Record<string, DeviceSelection>;
}

const DEVICE_ID = /^[0-9A-Za-z-]{1,64}$/;
const CAPABILITY_ID = /^[0-9A-Za-z_.:-]{1,80}$/;

/** Validates whatever the settings hold; drops anything malformed. */
export function readSelection(raw: unknown): Selection {
  const devices: Record<string, DeviceSelection> = {};
  if (typeof raw !== 'object' || raw === null) return { devices };
  const source = (raw as { devices?: unknown }).devices;
  if (typeof source !== 'object' || source === null || Array.isArray(source)) {
    return { devices };
  }
  let count = 0;
  for (const [id, value] of Object.entries(source as Record<string, unknown>)) {
    if (count >= MAX_DEVICES) break;
    if (!DEVICE_ID.test(id) || typeof value !== 'object' || value === null) {
      continue;
    }
    const v = value as { name?: unknown; caps?: unknown };
    const caps = Array.isArray(v.caps)
      ? [
          ...new Set(
            v.caps.filter(
              (c): c is string => typeof c === 'string' && CAPABILITY_ID.test(c)
            )
          ),
        ].slice(0, MAX_CAPABILITIES_PER_DEVICE)
      : [];
    if (caps.length === 0) continue;
    devices[id] = {
      name: typeof v.name === 'string' ? v.name.slice(0, 100) : id,
      caps,
    };
    count += 1;
  }
  return { devices };
}

export function selectionSize(selection: Selection): number {
  return Object.values(selection.devices).reduce(
    (n, d) => n + d.caps.length,
    0
  );
}

/** A device id as Homey writes it (a UUID), checked before it is used. */
export function isDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID.test(value);
}
