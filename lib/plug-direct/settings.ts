// The settings of a Smart Socket device, and which tiles go with them. A
// device from before 0.6.7 has none of these settings: it stays on the route
// through the battery and has no switch.

import type { CapabilityUpdate } from '../homey/capability-map';
import type { PlugDirectReading } from './reading';

/** Setting "Verbinding": how the app reads the plug. */
export const ROUTE_SETTING = 'route';
export const HOST_SETTING = 'host';
export const PORT_SETTING = 'port';
/** Setting "Schakelen vanuit Homey"; off unless a person ticked it. */
export const SWITCH_SETTING = 'switchable';

export type PlugRoute = 'battery' | 'direct';

export interface PlugSettings {
  route: PlugRoute;
  /** As typed; '' = let the app find the plug. */
  host: string;
  port: unknown;
  switchable: boolean;
}

export function parsePlugSettings(raw: unknown): PlugSettings {
  const record =
    typeof raw === 'object' && raw !== null
      ? (raw as Record<string, unknown>)
      : {};
  const host = record[HOST_SETTING];
  return {
    route: record[ROUTE_SETTING] === 'direct' ? 'direct' : 'battery',
    host: typeof host === 'string' ? host.trim() : '',
    port: record[PORT_SETTING],
    switchable: record[SWITCH_SETTING] === true,
  };
}

/** Only what the plug itself tells: the units through the battery are not known. */
export const DIRECT_CAPABILITIES = [
  'measure_voltage',
  'measure_current',
  'meter_power',
] as const;
export const SWITCH_CAPABILITY = 'onoff';

/** The switch exists only on the direct route, and only when it was ticked. */
export function mayHaveSwitch(settings: PlugSettings): boolean {
  return settings.route === 'direct' && settings.switchable;
}

/**
 * Tiles that do not go with these settings (any more): a value the app no
 * longer reads would stay on the device as if it were live.
 */
export function capabilitiesToRemove(
  settings: PlugSettings,
  has: (id: string) => boolean
): string[] {
  const wrong: string[] = mayHaveSwitch(settings) ? [] : [SWITCH_CAPABILITY];
  if (settings.route !== 'direct') wrong.push(...DIRECT_CAPABILITIES);
  return wrong.filter(has);
}

/** The tiles of one direct reading. plug_on stays, as on the other route. */
export function directUpdates(reading: PlugDirectReading): CapabilityUpdate[] {
  return [
    { id: 'measure_power', value: reading.powerW },
    { id: 'plug_on', value: reading.on },
    { id: SWITCH_CAPABILITY, value: reading.on },
    { id: 'measure_voltage', value: reading.voltageV },
    { id: 'measure_current', value: reading.currentA },
    { id: 'meter_power', value: reading.energyKwh },
  ];
}
