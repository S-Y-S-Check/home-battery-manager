import type { SignalRow } from '../db/types';
import { houseSideW, type DerivedTelemetry } from '../protocol/telemetry';
import type { DeviceSnapshot } from '../webapi/devices';
import { batteriesOf, HOUSE_SIDE, OWN_APP } from './roles';

/**
 * 0.7.2: what a battery takes at the side of the house, for a home without a
 * meter at the battery.
 *
 * The battery's own power has the sun on its own panels in it (as Homey's
 * energy page wants it). Until 0.7.1 the app read that as what the battery
 * takes from the house. On a sunny day the house then seemed to use less than
 * it did, a battery that held its charge "charged", and Live ended with "the
 * battery does something else than was asked" (measured in a simulation,
 * 26-12-2026).
 *
 * The same answer of the battery has the panels apart, so the app takes them
 * off (`houseSideW`) and gives the result to its battery as one more value,
 * HOUSE_SIDE: next to what Homey gives, for the plan, the checks of every
 * minute, "Nu" and the recorder alike. Homey itself knows nothing of it.
 */

/** What the app read of a battery last. */
export type BatteryReading = Pick<
  DerivedTelemetry,
  'measurePowerW' | 'pvTotalPowerW'
>;

const numberOf = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * The sun on the panels that Homey has of the one battery in this list; null
 * when it has none, or when nobody knows whose they are.
 */
function sunInHomey(devices: readonly DeviceSnapshot[]): number | null {
  if (batteriesOf(devices).length !== 1) return null;
  const panels = devices
    .filter(d => d.driverId === `${OWN_APP}pv`)
    .map(d => numberOf(d.capabilities.measure_power?.value))
    .filter(w => w !== null);
  return panels.length === 0 ? null : panels.reduce((s, w) => s + w, 0);
}

/**
 * The devices with HOUSE_SIDE on each battery of this app, and the sun on its
 * own panels (`ownSunW`). `readingOf`: null until the battery has answered (just
 * after a start). Then Homey still has the values from before, of the battery
 * and of its panels when those are in the list as well. `listed`: how many
 * batteries of this app there are.
 */
export function withHouseSide(
  devices: readonly DeviceSnapshot[],
  readingOf: (battery: DeviceSnapshot, listed: number) => BatteryReading | null
): DeviceSnapshot[] {
  const batteries = new Set(batteriesOf(devices));
  return devices.map(d => {
    const own = d.capabilities.measure_power;
    if (own === undefined || !batteries.has(d)) return d;
    const reading = readingOf(d, batteries.size);
    const before: BatteryReading = {
      measurePowerW: numberOf(own.value),
      pvTotalPowerW: reading === null ? sunInHomey(devices) : null,
    };
    const { measurePowerW, pvTotalPowerW } = reading ?? before;
    return {
      ...d,
      ownSunW: pvTotalPowerW,
      capabilities: {
        ...d.capabilities,
        [HOUSE_SIDE]: {
          id: HOUSE_SIDE,
          type: 'number',
          title: 'Power at the side of the house (battery)',
          units: 'W',
          value: houseSideW({ measurePowerW, pvTotalPowerW }),
          getable: true,
          // As old as the reading it comes from.
          lastUpdated: own.lastUpdated,
        },
      },
    };
  });
}

/**
 * For the recorder: the batteries that get sun on panels of their own. Only of
 * those HOUSE_SIDE is kept per minute: for all others it is their own power,
 * which is kept already. Once seen it goes on, also at night and after a
 * restart (then it is one of the recorded signals).
 */
export class SunOnBattery {
  private readonly ids = new Set<string>();

  /** What was recorded before this start. */
  begin(signals: readonly Pick<SignalRow, 'deviceId' | 'capability'>[]): void {
    for (const s of signals) {
      if (s.capability === HOUSE_SIDE) this.ids.add(s.deviceId);
    }
  }

  /** A device as it was read. */
  see<T extends DeviceSnapshot | null>(device: T): T {
    if (device && (device.ownSunW ?? 0) > 0) this.ids.add(device.id);
    return device;
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }
}
