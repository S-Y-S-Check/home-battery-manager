import type { DeviceSnapshot } from '../webapi/devices';
import type { Selection } from '../recorder/selection';

/**
 * Sources with roles (0.2.6): which device and value the
 * app uses as grid meter, extra AC meter of a battery, PV source, price,
 * solar forecast and temperatures. Chosen on the Sources tab, with a
 * suggestion from the devices in Homey; every change is kept with its
 * moment, so a meter can be replaced without a break in the data.
 *
 * Power by the Hour devices mirror another meter; they are offered for
 * price and forecast, never as a source of energy (that would count the
 * same sun twice). 0.7.2: no plan uses the role of the price any more; a device
 * that somebody chose before is still recorded, for past days of which the app
 * has no price from Homey Energie.
 */

export const ROLES_KEY = 'roles';
export const OWN_APP = 'homey:app:nl.syscheck.ems:';
export const MIRROR_APP = 'homey:app:com.gruijter.powerhour:';

export type RoleId =
  | 'grid'
  | 'pv_ac'
  | 'pv_dc'
  | 'price'
  | 'solar_forecast'
  | 'temp_battery'
  | 'temp_ambient'
  | 'temp_outdoor'
  // 0.4.0: the main switch of another EMS that may steer the same
  // battery (on the owner's Homey: the device "EMS" of the scripts); the app steers
  // only while it is off.
  | 'ems_switch';

/** One extra AC meter per battery: "battery_meter:<battery device id>". */
export const BATTERY_METER = 'battery_meter:';

/**
 * 0.7.2: what a battery of this app takes at the side of the house (W), by its
 * own numbers and without its own panels. The app adds this value to the
 * battery as Homey gives it (`house-side.ts`); it is no capability in Homey.
 */
export const HOUSE_SIDE = 'house_side_w';

/** 0.5.0: the driver of this app's own P1 meter (local web page). */
export const P1METER = 'p1meter';
/** 0.5.0: driver id of a plug read through the battery. */
export const PLUG = 'plug';

export interface RoleRef {
  deviceId: string;
  capability: string;
}

export interface RoleHistoryEntry extends RoleRef {
  role: string;
  from: number;
  to: number | null;
}

export interface Roles {
  current: Record<string, RoleRef[]>;
  history: RoleHistoryEntry[];
}

export interface RoleDef {
  id: RoleId;
  // Acceptable capabilities, in order of preference.
  capabilities: string[];
  slots: number;
  // Power by the Hour devices may be chosen (price, forecast).
  mirrorsAllowed: boolean;
}

export const ROLE_DEFS: readonly RoleDef[] = [
  {
    id: 'grid',
    capabilities: ['measure_power', 'measure_power.grid'],
    // 0.5.0: the first meter, and up to two backups the app takes
    // over when it fails (`ems/grid-failover.ts`).
    slots: 3,
    mirrorsAllowed: false,
  },
  {
    id: 'pv_ac',
    capabilities: ['measure_power'],
    slots: 3,
    mirrorsAllowed: false,
  },
  {
    id: 'pv_dc',
    capabilities: ['measure_power'],
    slots: 3,
    mirrorsAllowed: false,
  },
  {
    id: 'price',
    capabilities: ['meter_price_h0'],
    slots: 1,
    mirrorsAllowed: true,
  },
  {
    id: 'solar_forecast',
    capabilities: [
      'measure_pvf_energy_tomorrow',
      'meter_kwh_forecast.tomorrow',
    ],
    slots: 3,
    mirrorsAllowed: true,
  },
  {
    id: 'temp_battery',
    capabilities: ['measure_temperature'],
    slots: 2,
    mirrorsAllowed: false,
  },
  {
    id: 'temp_ambient',
    capabilities: ['measure_temperature'],
    slots: 2,
    mirrorsAllowed: false,
  },
  {
    id: 'temp_outdoor',
    capabilities: ['measure_temperature'],
    slots: 2,
    mirrorsAllowed: false,
  },
  {
    id: 'ems_switch',
    capabilities: ['onoff'],
    slots: 1,
    mirrorsAllowed: false,
  },
];

const METER_DEF: RoleDef = {
  id: 'grid',
  capabilities: ['measure_power'],
  slots: 1,
  mirrorsAllowed: false,
};

/**
 * 0.7.2: what stands for the AC side of a battery: the meter the user chose for
 * it, else what the battery itself does at the side of the house. Its own power
 * only when the app could not add that value: the sun on its own panels is in
 * it, and counted as charging Live ended on the first sunny day.
 */
export function batterySide(
  roles: Roles | null,
  battery: Pick<DeviceSnapshot, 'id' | 'capabilities'>
): RoleRef {
  return (
    roles?.current[`${BATTERY_METER}${battery.id}`]?.[0] ?? {
      deviceId: battery.id,
      capability:
        battery.capabilities[HOUSE_SIDE] === undefined
          ? 'measure_power'
          : HOUSE_SIDE,
    }
  );
}

export interface Candidate extends RoleRef {
  name: string;
  value: unknown;
  units: string | null;
  mirror: boolean;
}

export function isMirror(device: DeviceSnapshot): boolean {
  return (device.driverId ?? '').startsWith(MIRROR_APP);
}

function ownDriver(device: DeviceSnapshot): string | null {
  const id = device.driverId ?? '';
  return id.startsWith(OWN_APP) ? id.slice(OWN_APP.length) : null;
}

export function batteriesOf(
  devices: readonly DeviceSnapshot[]
): DeviceSnapshot[] {
  return devices.filter(d => ownDriver(d) === 'battery');
}

function defFor(role: string): RoleDef | null {
  if (role.startsWith(BATTERY_METER)) return { ...METER_DEF };
  return ROLE_DEFS.find(d => d.id === role) ?? null;
}

/** The capability a device offers for a role, or null. */
export function capabilityFor(
  role: string,
  device: DeviceSnapshot
): string | null {
  const def = defFor(role);
  if (def === null) return null;
  const own = ownDriver(device);
  if (role === 'pv_dc') {
    return own === 'pv' && device.capabilities.measure_power
      ? 'measure_power'
      : null;
  }
  if (own === 'pv') return null;
  if (own === 'battery') {
    // A battery's own meter can be the grid meter; nothing else of it.
    return role === 'grid' && device.capabilities['measure_power.grid']
      ? 'measure_power.grid'
      : null;
  }
  if (own === P1METER) {
    // 0.5.0: this app's own P1 meter is a grid meter, nothing else.
    return role === 'grid' && device.capabilities.measure_power
      ? 'measure_power'
      : null;
  }
  if (own === PLUG) {
    // 0.5.0: a plug read through the battery can only be the AC meter
    // of a battery (a battery plugged into it); never a grid or solar source.
    return role.startsWith(BATTERY_METER) && device.capabilities.measure_power
      ? 'measure_power'
      : null;
  }
  // Any other device of this app (a driver added later) fills no role until
  // a rule above says which one.
  if (own !== null) return null;
  for (const cap of def.capabilities) {
    if (cap === 'measure_power.grid') continue;
    if (device.capabilities[cap]) return cap;
  }
  return null;
}

/** Devices that can fill a role, with their value now. */
export function candidates(
  role: string,
  devices: readonly DeviceSnapshot[]
): Candidate[] {
  const def = defFor(role);
  if (def === null) return [];
  const list: Candidate[] = [];
  for (const device of devices) {
    const capability = capabilityFor(role, device);
    if (capability === null) continue;
    const cap = device.capabilities[capability];
    list.push({
      deviceId: device.id,
      capability,
      name: device.name,
      value: cap?.value ?? null,
      units: cap?.units ?? null,
      mirror: isMirror(device),
    });
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

/** What the battery passes on of the grid; no other device has it. */
const OWN_GRID = 'measure_power.grid';

/**
 * 0.7.2: the only grid meter is what the battery itself passes on. That is
 * nothing while no meter is linked to it in the app of its maker.
 */
export function ownGridOnly(roles: Record<string, unknown>): boolean {
  const refs = Array.isArray(roles.grid) ? (roles.grid as unknown[]) : [];
  return (
    refs.length > 0 &&
    refs.every(
      r => (r as { capability?: unknown } | null)?.capability === OWN_GRID
    )
  );
}

/** Beside the roles of `fitOf`: a meter for the grid that is no battery. */
export const GRID_METER = 'grid_meter';

/** The roles a proposal (`suggestRoles`) has a device for. */
export function fitOf(suggested: Record<string, readonly unknown[]>): string[] {
  const roles = Object.keys(suggested).filter(r => suggested[r]!.length > 0);
  return roles.includes('grid') && !ownGridOnly(suggested)
    ? [...roles, GRID_METER]
    : roles;
}

function ref(
  device: DeviceSnapshot | undefined,
  capability: string
): RoleRef[] {
  return device ? [{ deviceId: device.id, capability }] : [];
}

function hasAll(device: DeviceSnapshot, caps: string[]): boolean {
  return caps.every(c => device.capabilities[c] !== undefined);
}

/** Never the meter of the grid, also when they count both ways. */
const NOT_GRID = ['solarpanel', 'battery', 'evcharger', 'socket', 'light'];
/** What came in and what went out, as two counters. */
const GRID_COUNTERS = [
  ['meter_power.imported', 'meter_power.exported'],
  ['meter_power.peak', 'meter_power.producedPeak'],
];

/**
 * 0.7.2: the smart meter among the devices of other apps. Until 0.7.1 only one
 * with the two counters of HomeWizard was found, and whoever had another P1
 * reader got the battery's own grid number proposed. Now also a device whose
 * app says that it measures the whole house (Athom asks that of every smart
 * meter), and a sensor with a counter for both directions by the names Athom
 * uses, or those of older P1 apps. A proposal only: saved roles never change.
 */
function gridMeter(
  real: readonly DeviceSnapshot[]
): DeviceSnapshot | undefined {
  const meters = real.filter(d => d.capabilities.measure_power);
  const known = meters.find(d =>
    hasAll(d, ['meter_power.consumed', 'meter_power.returned'])
  );
  if (known !== undefined) return known;
  const others = meters.filter(d => !NOT_GRID.includes(d.className ?? ''));
  const bothWays = (d: DeviceSnapshot): boolean =>
    GRID_COUNTERS.some(pair => hasAll(d, pair));
  const whole = others.filter(d => d.wholeHome === true);
  return (
    whole.find(bothWays) ??
    whole[0] ??
    others.find(d => d.className === 'sensor' && bothWays(d))
  );
}

/** A first choice for every role, from what Homey has (owner, 03-12). */
export function suggestRoles(
  devices: readonly DeviceSnapshot[]
): Record<string, RoleRef[]> {
  const real = devices.filter(d => !isMirror(d) && ownDriver(d) === null);
  const batteries = batteriesOf(devices);
  const names = batteries.map(b => b.name.toLowerCase());
  const zones = new Set(batteries.map(b => b.zoneId).filter(z => z !== null));
  const temps = real.filter(d => d.capabilities.measure_temperature);
  const roles: Record<string, RoleRef[]> = {};

  roles.grid = [
    ...ref(gridMeter(real), 'measure_power'),
    // 0.5.0: this app's own P1 meter: first when there is no other,
    // else the backup. A proposal only: saved roles are never changed.
    ...ref(
      devices.find(
        d => ownDriver(d) === P1METER && d.capabilities.measure_power
      ),
      'measure_power'
    ),
    ...ref(
      batteries.find(b => b.capabilities['measure_power.grid']),
      'measure_power.grid'
    ),
  ];
  for (const battery of batteries) {
    const name = battery.name.toLowerCase();
    roles[`${BATTERY_METER}${battery.id}`] = ref(
      real.find(
        d =>
          d.capabilities.measure_power &&
          d.name.toLowerCase().includes(name) &&
          d.name.toLowerCase() !== name
      ),
      'measure_power'
    );
  }
  roles.pv_ac = real
    .filter(d => d.className === 'solarpanel' && d.capabilities.measure_power)
    .slice(0, 3)
    .map(d => ({ deviceId: d.id, capability: 'measure_power' }));
  roles.pv_dc = devices
    .filter(d => ownDriver(d) === 'pv' && d.capabilities.measure_power)
    .slice(0, 3)
    .map(d => ({ deviceId: d.id, capability: 'measure_power' }));
  // 0.7.2: the prices come from Homey Energie; no device of another app is
  // asked for them any more.
  roles.price = [];
  roles.solar_forecast = [
    ...devices
      .filter(d => d.capabilities.measure_pvf_energy_tomorrow)
      .map(d => ({
        deviceId: d.id,
        capability: 'measure_pvf_energy_tomorrow',
      })),
    ...devices
      .filter(d => isMirror(d) && d.capabilities['meter_kwh_forecast.tomorrow'])
      .map(d => ({
        deviceId: d.id,
        capability: 'meter_kwh_forecast.tomorrow',
      })),
  ].slice(0, 3);
  const onBattery = temps.find(d =>
    names.some(n => d.name.toLowerCase().includes(n))
  );
  roles.temp_battery = ref(onBattery, 'measure_temperature');
  roles.temp_ambient = ref(
    temps.find(
      d => d !== onBattery && d.zoneId !== null && zones.has(d.zoneId)
    ),
    'measure_temperature'
  );
  roles.temp_outdoor = ref(
    temps.find(d => /buiten|outdoor|outside/i.test(d.name)),
    'measure_temperature'
  );
  // 0.4.0: a switch called just "EMS" is the main switch of other steering.
  roles.ems_switch = ref(
    real.find(
      d => /^ems$/i.test(d.name.trim()) && d.capabilities.onoff !== undefined
    ),
    'onoff'
  );
  return roles;
}

const DEVICE_ID = /^[0-9A-Za-z-]{1,64}$/;
const CAPABILITY_ID = /^[0-9A-Za-z_.:-]{1,80}$/;

function validRole(role: string): boolean {
  if (role.startsWith(BATTERY_METER)) {
    return DEVICE_ID.test(role.slice(BATTERY_METER.length));
  }
  return ROLE_DEFS.some(d => d.id === role);
}

function readRefs(value: unknown, slots: number): RoleRef[] {
  if (!Array.isArray(value)) return [];
  const refs: RoleRef[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const { deviceId, capability } = item as Record<string, unknown>;
    if (
      typeof deviceId === 'string' &&
      DEVICE_ID.test(deviceId) &&
      typeof capability === 'string' &&
      CAPABILITY_ID.test(capability) &&
      !refs.some(r => r.deviceId === deviceId && r.capability === capability)
    ) {
      refs.push({ deviceId, capability });
    }
  }
  return refs.slice(0, slots);
}

/** Only well-formed roles; anything else is dropped. */
export function readCurrent(raw: unknown): Record<string, RoleRef[]> {
  const current: Record<string, RoleRef[]> = {};
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return current;
  }
  for (const [role, value] of Object.entries(raw as Record<string, unknown>)) {
    const def = defFor(role);
    if (def === null || !validRole(role)) continue;
    const refs = readRefs(value, def.slots);
    if (refs.length > 0) current[role] = refs;
  }
  return current;
}

export function readRoles(raw: unknown): Roles | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as { current?: unknown; history?: unknown };
  const history: RoleHistoryEntry[] = [];
  if (Array.isArray(r.history)) {
    for (const h of r.history) {
      if (typeof h !== 'object' || h === null) continue;
      const e = h as Record<string, unknown>;
      if (
        typeof e.role === 'string' &&
        typeof e.deviceId === 'string' &&
        typeof e.capability === 'string' &&
        typeof e.from === 'number' &&
        (e.to === null || typeof e.to === 'number')
      ) {
        history.push({
          role: e.role,
          deviceId: e.deviceId,
          capability: e.capability,
          from: e.from,
          to: e.to as number | null,
        });
      }
    }
  }
  return { current: readCurrent(r.current), history };
}

const same = (a: RoleRef, b: RoleRef) =>
  a.deviceId === b.deviceId && a.capability === b.capability;

/**
 * New current roles, with history: a source that leaves a role gets its
 * end time, one that joins gets a start (which meter from when).
 */
export function applyRoles(
  before: Roles | null,
  next: Record<string, RoleRef[]>,
  nowS: number
): Roles {
  const history = [...(before?.history ?? [])];
  const old = before?.current ?? {};
  const roles = new Set([...Object.keys(old), ...Object.keys(next)]);
  for (const role of roles) {
    const was = old[role] ?? [];
    const now = next[role] ?? [];
    for (const r of was) {
      if (now.some(n => same(n, r))) continue;
      const open = history.find(
        h => h.role === role && h.to === null && same(h, r)
      );
      if (open) open.to = nowS;
    }
    for (const r of now) {
      if (was.some(w => same(w, r))) continue;
      history.push({ role, ...r, from: nowS, to: null });
    }
  }
  return { current: next, history };
}

/** Since when a role has the devices it has now (s); 0 = not known. */
export const roleSince = (roles: Roles | null, role: string): number =>
  Math.max(
    0,
    ...(roles?.history ?? [])
      .filter(h => h.role === role && h.to === null)
      .map(h => h.from)
  );

/**
 * 0.7.1: what the app always records of its own battery: its power (the use of
 * the house without a meter at the battery, and hours in which that one was
 * silent) and its charge (every day that is worked out, the cold, full).
 * Before, only with a tick on tab Opnemen, where it says that there is nothing
 * to do: a new user without a meter at the battery never got a plan.
 */
export const OWN_BATTERY_VALUES: readonly string[] = [
  'measure_power',
  'measure_battery',
];

/**
 * The recorder also records every value that fills a role, and (0.7.1) the
 * values above of the app's own batteries. 0.7.2: `sun`: it has panels of its
 * own; without a meter at that battery HOUSE_SIDE is recorded as well.
 */
export function withRoles(
  selection: Selection,
  roles: Roles | null,
  batteries: ReadonlyArray<{ id: string; name: string; sun?: boolean }> = []
): Selection {
  if (!roles && batteries.length === 0) return selection;
  const devices = { ...selection.devices };
  const add = (id: string, name: string, capability: string): void => {
    const d = devices[id] ?? { name, caps: [] };
    if (d.caps.includes(capability)) return;
    devices[id] = { name: d.name, caps: [...d.caps, capability] };
  };
  for (const refs of Object.values(roles?.current ?? {})) {
    for (const r of refs) add(r.deviceId, r.deviceId, r.capability);
  }
  for (const b of batteries) {
    for (const capability of OWN_BATTERY_VALUES) add(b.id, b.name, capability);
    const meter = roles?.current[`${BATTERY_METER}${b.id}`] ?? [];
    if (b.sun === true && meter.length === 0) add(b.id, b.name, HOUSE_SIDE);
  }
  return { devices };
}
