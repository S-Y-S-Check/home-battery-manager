/**
 * Capability ids renamed in 0.2.1: the app no longer carries the AECC name
 * in its own capabilities. Old id first, new id second.
 *
 * The old definitions stayed in .homeycompose/capabilities for 0.2.1 to
 * 0.2.4, while devices paired before 0.2.1 were moved over on their first
 * start. Removed in 0.2.5: every device of this app has the new ids
 * (checked 03-12 through the connector). This list stays: the database
 * uses it to continue values recorded under the old ids, also those of the
 * AECC app's own devices after a switch (see merge-devices.ts).
 */
export const RENAMED_CAPABILITIES: ReadonlyArray<readonly [string, string]> = [
  ['aecc_min_soc', 'battery_min_soc'],
  ['aecc_max_soc', 'battery_max_soc'],
  ['aecc_last_update', 'battery_last_update'],
  ['aecc_signal_strength', 'battery_wifi_signal'],
];

/** The part of Homey.Device the migration needs. */
export interface CapabilityHost {
  hasCapability(id: string): boolean;
  addCapability(id: string): Promise<unknown>;
  removeCapability(id: string): Promise<unknown>;
  getCapabilityValue(id: string): unknown;
  setCapabilityValue(id: string, value: unknown): Promise<unknown>;
}

/**
 * Moves every old capability the device still has to its new id: adds the
 * new one, carries the last value over, then removes the old one. Insights
 * history stays with the old id (Homey keeps a log per capability), so the
 * new id starts a fresh log.
 *
 * Never throws: a failing step is reported and the next rename still runs.
 * Returns the old ids that are gone afterwards.
 */
export async function migrateRenamedCapabilities(
  device: CapabilityHost,
  renames: ReadonlyArray<readonly [string, string]>,
  onError: (message: string, error: unknown) => void
): Promise<string[]> {
  const moved: string[] = [];
  for (const [oldId, newId] of renames) {
    if (!device.hasCapability(oldId)) continue;
    try {
      const value = device.getCapabilityValue(oldId);
      if (!device.hasCapability(newId)) await device.addCapability(newId);
      if (value !== null && value !== undefined) {
        await device.setCapabilityValue(newId, value);
      }
      await device.removeCapability(oldId);
      moved.push(oldId);
    } catch (error) {
      onError(`Could not rename capability ${oldId} to ${newId}`, error);
    }
  }
  return moved;
}
