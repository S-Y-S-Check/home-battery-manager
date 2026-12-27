import { TILE_UNKNOWN } from '../ems/steer';

// The decision half of the EMS capability listener, kept pure so it can be
// tested: device.ts cannot be imported under vitest because it mixes
// `export default` with a `module.exports =` reassignment for Homey's CJS
// loader, the same reason driver-pairing.ts was split out of driver.ts.
export type EmsCommand =
  | { kind: 'self_consumption' }
  | { kind: 'self_consumption_local' }
  | { kind: 'target_power'; watts: number }
  | { kind: 'none' };

// Values of target_power_mode. `device` keeps its id (scripts and flows
// compare against it); only its title changed to "with AI" in 0.2.8.
export const MODE_SELF_AI = 'device';
export const MODE_SELF_LOCAL = 'self';
export const MODE_HOMEY = 'homey';

export const TARGET_POWER_MODE_VALUES = [
  {
    id: MODE_SELF_AI,
    // 0.4.3: the names the owner chose.
    title: { en: 'Sunpura AI', nl: 'Sunpura AI' },
  },
  {
    id: MODE_SELF_LOCAL,
    title: { en: 'Self-consumption', nl: 'Zelfconsumptie' },
  },
  {
    id: MODE_HOMEY,
    title: { en: 'Homey control', nl: 'Homey-besturing' },
  },
] as const;

/**
 * 0.6.9: which way the power goes is in the title. Set by the device at every
 * start, so a battery that was added before gets it too.
 */
export const TARGET_POWER_TITLE = {
  en: 'Target power (+ charge, − discharge)',
  nl: 'Doelvermogen (+ laden, − ontladen)',
} as const;

/** The options of `target_power` for the limits in the device settings. */
export function targetPowerOptions(limits: {
  maxChargePowerW: number;
  maxDischargePowerW: number;
}): Record<string, unknown> {
  return {
    title: { ...TARGET_POWER_TITLE },
    min: -limits.maxDischargePowerW,
    max: limits.maxChargePowerW,
    step: 10,
    decimals: 0,
  };
}

/**
 * 0.7.2: the mode on the tile of a battery, as the steering reads it. Homey
 * leaves that tile empty until somebody touches it or the battery confirmed an
 * order of the app. An empty one was read as "not connected", so a new user who
 * never touched the tile could not switch Live on, ever. A battery that is
 * there with an empty tile does something the app does not know
 * (`TILE_UNKNOWN`): the first order of Live then always goes out, and fills the
 * tile.
 *
 * There: Homey can reach it, and it gave its numbers since it was added. Homey
 * calls a device available from the moment it is added, and until the first
 * answer the plan would take its charge for 0 %.
 */
export function tileMode(battery: {
  getAvailable(): boolean;
  getCapabilityValue(id: string): unknown;
}): string | null {
  const value = battery.getCapabilityValue('target_power_mode');
  if (typeof value === 'string') return value;
  return battery.getAvailable() &&
    typeof battery.getCapabilityValue('battery_last_update') === 'string'
    ? TILE_UNKNOWN
    : null;
}

export interface EmsCommandInput {
  /** Only the capabilities Homey reported as changed in this batch. */
  changed: Record<string, unknown>;
  currentMode: unknown;
  currentTargetPower: unknown;
}

export function planEmsCommand(input: EmsCommandInput): EmsCommand {
  const mode = String(input.changed.target_power_mode ?? input.currentMode);

  if (mode === MODE_SELF_AI || mode === MODE_SELF_LOCAL) {
    // Only the setpoint moved while the battery regulates itself. Homey has
    // already stored the value for the next switch to Homey control, so
    // re-sending the self-consumption register set would be a write with no
    // effect on a protocol that silently drops a share of them.
    if (input.changed.target_power_mode === undefined) return { kind: 'none' };
    return mode === MODE_SELF_AI
      ? { kind: 'self_consumption' }
      : { kind: 'self_consumption_local' };
  }

  // A freshly paired device has no setpoint yet and Number(null) is 0, so the
  // default is explicit here rather than arriving through a silent coercion.
  const raw = input.changed.target_power ?? input.currentTargetPower;
  const parsed = Number(raw);
  return { kind: 'target_power', watts: Number.isFinite(parsed) ? parsed : 0 };
}

/**
 * True when a device's stored target_power_mode options lack a value this
 * version offers. Homey does not document whether an app update hands
 * already-paired devices the new values from the manifest, so the device
 * checks at init and sets them itself (no re-pairing: a new device id would
 * break the EMS scripts and flows).
 */
export function modeOptionsNeedUpdate(options: unknown): boolean {
  const values = (options as { values?: unknown } | null | undefined)?.values;
  if (!Array.isArray(values)) return true;
  const ids = values.map(v => (v as { id?: unknown } | null)?.id);
  const titles = values.map(
    v => (v as { title?: { nl?: unknown } } | null)?.title?.nl
  );
  return TARGET_POWER_MODE_VALUES.some(
    (wanted, i) => ids[i] !== wanted.id || titles[i] !== wanted.title.nl
  );
}
