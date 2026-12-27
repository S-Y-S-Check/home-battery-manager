import type { ApplianceSettings } from '../ems/appliances';
import { isNeverPlug, PLUG_POWER } from '../ems/unrecorded';
import {
  BATTERY_METER,
  isMirror,
  OWN_APP,
  type RoleRef,
  type Roles,
} from '../roles/roles';
import type { DeviceSnapshot } from './devices';

/**
 * 0.4.27: what the app does with a recorded value, for
 * the labels and the advice on tab Opnemen. Of the 225 values recorded at
 * the owner on 13-12 the app used 38; the other 187 made two thirds of the rows.
 *
 * Follows the code that reads the database: the roles (`shadow.ts`
 * pickSources), the meters beside them (`pv-guard.ts`, the grid counters of
 * the learner), the battery (`evaluate-day.ts`, `day-view.ts`) and the plugs
 * (`appliances.ts`). A new reader of a recorded value belongs here too,
 * otherwise the page advises to untick it.
 */

export type ValueUse =
  | 'house'
  | 'sun'
  | 'battery'
  | 'socket'
  | 'cold'
  | 'price'
  | 'plug'
  | 'lock'
  /** Fills a role, but is only kept to compare. */
  | 'compare'
  /** Not read yet, kept on purpose for a later version. */
  | 'later'
  | 'none';

export interface UseContext {
  /** "<device>/<capability>" → its use, from the roles. */
  byKey: ReadonlyMap<string, ValueUse>;
  /** Devices that fill a role: never a plug. */
  roleDevices: ReadonlySet<string>;
  /** Plugs on "Niet gebruiken" that the group of the battery skips too. */
  offPlugs: ReadonlySet<string>;
}

/** The use of the value in slot `slot` (0 = first) of a role. */
function roleUse(role: string, slot: number): ValueUse {
  if (role.startsWith(BATTERY_METER)) return 'socket';
  switch (role) {
    // 0.5.0: every grid meter, with its counters: the app takes a
    // backup over when the first fails (`ems/grid-failover.ts`).
    case 'grid':
      return 'house';
    case 'pv_ac':
    case 'pv_dc':
      return 'sun';
    case 'price':
      return 'price';
    case 'temp_battery':
      return slot === 0 ? 'cold' : 'compare';
    // 0.4.27: the cold forecast.
    case 'temp_ambient':
    case 'temp_outdoor':
      return 'cold';
    case 'ems_switch':
      return 'lock';
    default:
      return 'compare';
  }
}

export function useContext(
  roles: Roles,
  appliances: ApplianceSettings,
  groupPlugs: readonly string[] = [],
  /** The meters of the roof planes (`solar/planes.ts`). */
  planeMeters: readonly RoleRef[] = []
): UseContext {
  const byKey = new Map<string, ValueUse>();
  const roleDevices = new Set<string>();
  // A value may fill two roles: a real use wins over "to compare".
  const add = (key: string, use: ValueUse): void => {
    const had = byKey.get(key);
    if (had === undefined || had === 'compare') byKey.set(key, use);
  };
  for (const [role, refs] of Object.entries(roles.current)) {
    refs.forEach((r, slot) => {
      const use = roleUse(role, slot);
      roleDevices.add(r.deviceId);
      add(`${r.deviceId}/${r.capability}`, use);
      if (use === 'house') {
        add(`${r.deviceId}/meter_power.consumed`, use);
        add(`${r.deviceId}/meter_power.returned`, use);
      }
      // The energy meter beside it shows a hanging power reading.
      if (use === 'sun') add(`${r.deviceId}/meter_power`, use);
    });
  }
  // 0.4.27: the solar forecast learns from these, also without a role.
  for (const r of planeMeters) {
    add(`${r.deviceId}/${r.capability}`, 'sun');
    add(`${r.deviceId}/meter_power`, 'sun');
  }
  const inGroup = new Set(groupPlugs);
  const offPlugs = new Set(
    Object.entries(appliances.devices)
      .filter(([id, d]) => d.role === 'off' && !inGroup.has(id))
      .map(([id]) => id)
  );
  return { byKey, roleDevices, offPlugs };
}

/** target_power tells the cold learner what the battery was asked. */
const BATTERY_VALUES = new Set([
  'measure_power',
  'measure_battery',
  'target_power',
]);
/** Power per panel string, and the battery's mode. */
const LATER_VALUES = new Set([
  'measure_power.pv1',
  'measure_power.pv2',
  'target_power_mode',
]);

export function valueUse(
  ctx: UseContext,
  device: DeviceSnapshot,
  capability: string
): ValueUse {
  const byRole = ctx.byKey.get(`${device.id}/${capability}`);
  if (byRole === 'price' && !isMirror(device)) return 'compare';
  if (byRole !== undefined) return byRole;
  const driver = device.driverId ?? '';
  // 0.5.1: the own Smart Socket is a plug like any other (below).
  if (driver.startsWith(OWN_APP) && isNeverPlug(device)) {
    if (LATER_VALUES.has(capability)) return 'later';
    return driver === `${OWN_APP}battery` && BATTERY_VALUES.has(capability)
      ? 'battery'
      : 'none';
  }
  return capability === PLUG_POWER &&
    !isNeverPlug(device) &&
    !ctx.roleDevices.has(device.id) &&
    !ctx.offPlugs.has(device.id)
    ? 'plug'
    : 'none';
}
