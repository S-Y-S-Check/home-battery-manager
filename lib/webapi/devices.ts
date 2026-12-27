import type { SignalKind } from '../db/types';
import { capabilityRelevance } from './relevance';
import type { ValueUse } from './value-use';

/**
 * Devices as the Homey Web API returns them, narrowed to what the recorder
 * needs. Defensive throughout: the shape is Athom's, and on this Homey only
 * measured once the app runs there.
 *
 * Fields used (Athom's local API specification, Device): id, name, zone,
 * class, driverId, available, capabilitiesObj. Per capability: type,
 * title, units, value, getable, lastUpdated (as the Homey connector shows
 * them on the owner's Homey, 30-11-2026). 0.4.29: of a light without a
 * meter also virtualClass and energyObj; the specification names them, but
 * says nothing about what is in energyObj (◐). And of `settings` three keys,
 * by name: what the user typed at the energy settings of the lamp in Homey.
 * A device's settings can hold passwords and keys, so nothing else of it is
 * read, kept or shown.
 */

export type CapabilityType = 'number' | 'boolean' | 'string' | 'other';

export interface CapabilitySnapshot {
  id: string;
  type: CapabilityType;
  title: string;
  units: string | null;
  value: unknown;
  getable: boolean;
  lastUpdated: string | null;
}

export interface DeviceSnapshot {
  id: string;
  name: string;
  zoneId: string | null;
  className: string | null;
  driverId: string | null;
  available: boolean;
  capabilities: Record<string, CapabilitySnapshot>;
  /** 0.4.29: what the user says is plugged in, when that differs. */
  virtualClass?: string;
  /**
   * 0.4.29, only of a light without a meter: what Homey itself says
   * it draws now (W), and the names it uses, for tab Systeem.
   */
  energyW?: number;
  energyKeys?: string[];
  /** The W the user gave it in Homey (advanced settings): on and off. */
  energyOnW?: number;
  energyOffW?: number;
  /** Left out of Homey's energy by the user. */
  energyExcluded?: true;
  /**
   * 0.7.2: its app says that it measures the whole house (`energy.cumulative`
   * in Athom's docs: smart meters, P1 meters and current clamps).
   */
  wholeHome?: true;
  /**
   * 0.5.6, only of this app's own battery devices and only in
   * memory: the pairing id (`data.id`) and the address (`host:port` from
   * the device settings), to tell which device the plan reads when more
   * than one battery is paired (`battery-set-read.ts`, `matchHandle`).
   */
  dataId?: string;
  ownKey?: string;
  /**
   * 0.7.2, only of this app's own battery devices and only in memory: the sun
   * on the battery's own panels (W), from the same answer of the battery as its
   * side of the house (`roles/house-side.ts`); null: it does not say.
   */
  ownSunW?: number | null;
}

type LampEnergy = Pick<
  DeviceSnapshot,
  'energyW' | 'energyKeys' | 'energyOnW' | 'energyOffW' | 'energyExcluded'
>;

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  // A title can come as translations.
  if (isObj(value)) {
    for (const lang of ['nl', 'en']) {
      if (typeof value[lang] === 'string') return value[lang] as string;
    }
    const first = Object.values(value).find(v => typeof v === 'string');
    if (typeof first === 'string') return first;
  }
  return fallback;
}

/**
 * 0.4.2: the time a capability last changed, as an ISO string. The
 * scripts read it with `new Date(lastUpdated)`, which takes epoch
 * milliseconds, a date string and a Date alike; the app used to keep only a
 * string, and on the owner's Homey the age of the battery data came out unknown.
 * So everything `new Date()` understands is accepted here.
 */
export function lastUpdatedIso(value: unknown): string | null {
  // Epoch seconds would be before 1973 as milliseconds: scale them up.
  const epoch = (n: number): number => (n > 0 && n < 1e11 ? n * 1000 : n);
  let ms = NaN;
  if (typeof value === 'number') {
    ms = epoch(value);
  } else if (typeof value === 'string' && value.trim() !== '') {
    const t = value.trim();
    ms = /^\d+(\.\d+)?$/.test(t) ? epoch(Number(t)) : Date.parse(t);
  } else if (value instanceof Date) {
    ms = value.getTime();
  }
  return Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
}

function capType(value: unknown): CapabilityType {
  return value === 'number' || value === 'boolean' || value === 'string'
    ? value
    : 'other';
}

/** The most a setting in Homey is believed, W. */
const MAX_SET_W = 2000;

/**
 * 0.4.29: the three energy settings of a lamp in Homey, each read by
 * its own name; never the settings as a whole (they can hold passwords).
 */
function energySettings(settings: unknown): LampEnergy {
  if (!isObj(settings)) return {};
  const on = settings.energy_value_on;
  const off = settings.energy_value_off;
  const watts = (v: unknown): v is number =>
    typeof v === 'number' && v >= 0 && v <= MAX_SET_W;
  return {
    ...(watts(on) ? { energyOnW: on } : {}),
    ...(watts(off) ? { energyOffW: off } : {}),
    ...(settings.energy_exclude === true ? { energyExcluded: true } : {}),
  };
}

/** 0.4.29: Homey's own estimate for a light that does not measure. */
function lightEnergy(raw: Obj, capabilityIds: readonly string[]): LampEnergy {
  if (
    (raw.class !== 'light' && raw.virtualClass !== 'light') ||
    capabilityIds.some(id => id.startsWith('measure_power'))
  ) {
    return {};
  }
  const set = energySettings(raw.settings);
  const energy = raw.energyObj;
  if (!isObj(energy)) return set;
  const w = energy.W;
  return {
    ...set,
    ...(typeof w === 'number' && Number.isFinite(w) && w >= 0
      ? { energyW: w }
      : {}),
    energyKeys: Object.keys(energy).slice(0, 20),
  };
}

/** 0.7.2: a meter of the whole house, as its app declares it. */
function wholeHome(raw: Obj): Pick<DeviceSnapshot, 'wholeHome'> {
  const says = (energy: unknown): boolean =>
    isObj(energy) && energy.cumulative === true;
  return says(raw.energy) || says(raw.energyObj) ? { wholeHome: true } : {};
}

/** 0.5.6: this app's battery driver, as Homey names it. */
const OWN_BATTERY = 'homey:app:nl.syscheck.ems:battery';

/**
 * 0.5.6: the pairing id and the address of one of the app's own
 * battery devices. Of `settings` only `host` and `port`, by name (settings
 * can hold passwords). ◐ Athom's specification names `data` and `settings`
 * without saying what is in them: when they are not there, nothing is set.
 */
function ownBattery(raw: Obj): Pick<DeviceSnapshot, 'dataId' | 'ownKey'> {
  if (raw.driverId !== OWN_BATTERY) return {};
  const id = isObj(raw.data) ? raw.data.id : undefined;
  const host = isObj(raw.settings) ? raw.settings.host : undefined;
  const port = isObj(raw.settings) ? Number(raw.settings.port) : NaN;
  return {
    ...((typeof id === 'string' && id !== '') || typeof id === 'number'
      ? { dataId: String(id) }
      : {}),
    ...(typeof host === 'string' && host !== '' && Number.isFinite(port)
      ? { ownKey: `${host}:${port}` }
      : {}),
  };
}

export function parseDevice(raw: unknown): DeviceSnapshot | null {
  if (!isObj(raw) || typeof raw.id !== 'string') return null;
  const capabilities: Record<string, CapabilitySnapshot> = {};
  const obj = isObj(raw.capabilitiesObj) ? raw.capabilitiesObj : {};
  for (const [id, cap] of Object.entries(obj)) {
    if (!isObj(cap)) continue;
    capabilities[id] = {
      id,
      type: capType(cap.type),
      title: text(cap.title, id),
      units:
        typeof cap.units === 'string' && cap.units !== '' ? cap.units : null,
      value: cap.value,
      getable: cap.getable !== false,
      lastUpdated: lastUpdatedIso(cap.lastUpdated),
    };
  }
  return {
    id: raw.id,
    name: text(raw.name, raw.id),
    zoneId: typeof raw.zone === 'string' ? raw.zone : null,
    className: typeof raw.class === 'string' ? raw.class : null,
    driverId: typeof raw.driverId === 'string' ? raw.driverId : null,
    available: raw.available !== false,
    capabilities,
    ...(typeof raw.virtualClass === 'string'
      ? { virtualClass: raw.virtualClass }
      : {}),
    ...lightEnergy(raw, Object.keys(capabilities)),
    ...wholeHome(raw),
    ...ownBattery(raw),
  };
}

/** The device list comes as an object keyed by id; an array works too. */
export function parseDevices(raw: unknown): DeviceSnapshot[] {
  const list = Array.isArray(raw) ? raw : isObj(raw) ? Object.values(raw) : [];
  return list.map(parseDevice).filter((d): d is DeviceSnapshot => d !== null);
}

export interface ZoneInfo {
  id: string;
  name: string;
  parent: string | null;
}

export function parseZones(raw: unknown): Map<string, ZoneInfo> {
  const list = Array.isArray(raw) ? raw : isObj(raw) ? Object.values(raw) : [];
  const zones = new Map<string, ZoneInfo>();
  for (const z of list) {
    if (!isObj(z) || typeof z.id !== 'string') continue;
    zones.set(z.id, {
      id: z.id,
      name: text(z.name, z.id),
      parent: typeof z.parent === 'string' ? z.parent : null,
    });
  }
  return zones;
}

/** "Home > Schuur", root first; cycles and missing zones end the walk. */
export function zonePath(
  zones: Map<string, ZoneInfo>,
  id: string | null
): string {
  const names: string[] = [];
  const seen = new Set<string>();
  let current = id;
  while (current && !seen.has(current) && names.length < 10) {
    seen.add(current);
    const zone = zones.get(current);
    if (!zone) break;
    names.unshift(zone.name);
    current = zone.parent;
  }
  return names.join(' > ');
}

/**
 * Capabilities never offered for recording: buttons, and location values
 * (phones and watches report GPS position and distance; a database of where
 * people are is not what this app is for).
 */
export function isHiddenCapability(id: string): boolean {
  return (
    id.startsWith('button') ||
    /(^|[._])(latitude|longitude|location|distance|gps)/i.test(id) ||
    /url|artwork|image/i.test(id)
  );
}

const COUNTER_UNITS = /^(k?wh|mwh|m³|m3|l|liter|litre|gj)$/i;

/**
 * How a capability is recorded: a number as gauge or counter, a boolean as
 * 0/1, a string as text in the context table on change. 0.4.28: a
 * forecast ("meter_kwh_forecast.tomorrow") does not count up, so it is a
 * gauge; a value stored before as a counter keeps its id and its history.
 */
export function signalKind(
  capabilityId: string,
  type: CapabilityType,
  units: string | null
): SignalKind | 'text' | null {
  if (type === 'boolean') return 'bool';
  if (type === 'string') return 'text';
  if (type !== 'number') return null;
  if (
    capabilityId.startsWith('meter_') &&
    !capabilityId.includes('forecast') &&
    units !== null &&
    COUNTER_UNITS.test(units.trim())
  ) {
    return 'counter';
  }
  return 'gauge';
}

/** The "Proposal: energy" button: watts and kWh of power devices. */
export function isSuggested(
  device: DeviceSnapshot,
  cap: CapabilitySnapshot
): boolean {
  const kind = signalKind(cap.id, cap.type, cap.units);
  if (cap.id === 'measure_power' || cap.id.startsWith('measure_power.')) {
    return kind === 'gauge';
  }
  if (cap.id.startsWith('meter_power') && kind === 'counter') return true;
  if (device.className === 'battery' && cap.id === 'measure_battery')
    return true;
  return false;
}

export interface CapabilityOption {
  id: string;
  title: string;
  type: CapabilityType;
  kind: SignalKind | 'text';
  units: string | null;
  value: unknown;
  suggested: boolean;
  /** Shown by default on the Record tab; the rest behind "show all". */
  useful: boolean;
  /** 0.4.27: what the app does with it; absent without saved roles. */
  use?: ValueUse;
  /** 0.7.1: the app records it by itself, ticked or not. */
  always?: true;
}

export interface DeviceOption {
  id: string;
  name: string;
  zone: string;
  className: string | null;
  available: boolean;
  /** At least one value is useful: the device shows by default. */
  useful: boolean;
  capabilities: CapabilityOption[];
}

/** What the "Record" tab offers: devices with something to record. */
export function deviceOptions(
  devices: DeviceSnapshot[],
  zones: Map<string, ZoneInfo>,
  useOf?: (device: DeviceSnapshot, capability: string) => ValueUse,
  alwaysOf?: (deviceId: string, capability: string) => boolean
): DeviceOption[] {
  const options: DeviceOption[] = [];
  for (const device of devices) {
    const capabilities: CapabilityOption[] = [];
    const relevanceOf = {
      className: device.className,
      capabilityIds: Object.keys(device.capabilities),
    };
    for (const cap of Object.values(device.capabilities)) {
      if (!cap.getable || isHiddenCapability(cap.id)) continue;
      const kind = signalKind(cap.id, cap.type, cap.units);
      if (kind === null) continue;
      const useful = capabilityRelevance(relevanceOf, cap.id) === 'useful';
      const use = useOf?.(device, cap.id);
      capabilities.push({
        id: cap.id,
        title: cap.title,
        type: cap.type,
        kind,
        units: cap.units,
        // Strings are cut short: the page shows them, nothing more.
        value:
          typeof cap.value === 'string' ? cap.value.slice(0, 60) : cap.value,
        // A cost mirror's meter copies another one: not proposed twice.
        // 0.4.27: nor a value the advice would untick again.
        suggested: useful && isSuggested(device, cap) && use !== 'none',
        useful,
        ...(use === undefined ? {} : { use }),
        ...(alwaysOf?.(device.id, cap.id) === true ? { always: true } : {}),
      });
    }
    if (capabilities.length === 0) continue;
    capabilities.sort((a, b) => a.id.localeCompare(b.id));
    options.push({
      id: device.id,
      name: device.name,
      zone: zonePath(zones, device.zoneId),
      className: device.className,
      available: device.available,
      useful: capabilities.some(c => c.useful),
      capabilities,
    });
  }
  return options.sort(
    (a, b) => a.zone.localeCompare(b.zone) || a.name.localeCompare(b.name)
  );
}

/**
 * Whether the Record tab would offer anything of this device: the same
 * test as deviceOptions. A device whose app is switched off still exists
 * in Homey but fails this, and then counts as "not (any more) in Homey".
 */
export function hasRecordableCapability(device: DeviceSnapshot): boolean {
  return Object.values(device.capabilities).some(
    cap =>
      cap.getable &&
      !isHiddenCapability(cap.id) &&
      signalKind(cap.id, cap.type, cap.units) !== null
  );
}
