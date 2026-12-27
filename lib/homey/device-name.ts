// Names for devices that are named after their battery. Pure: no Homey.

/** Shorter ids are not stripped from a name: they could be any word. */
const MIN_STRIPPED_ID_LENGTH = 4;

/**
 * The battery's name without its serial. A battery added from discovery
 * before 0.5.0 is named "Home battery <serial>" by default (buildDeviceName
 * in the battery driver) and its data id is that serial, so a device named
 * after it would carry the serial in its own name. Any case, every
 * occurrence.
 */
export function batteryNameWithoutId(name: string, batteryId: string): string {
  const id = batteryId.trim();
  const out =
    id.length >= MIN_STRIPPED_ID_LENGTH
      ? name.replace(
          new RegExp(id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'),
          ' '
        )
      : name;
  return out.replace(/\s+/g, ' ').trim();
}
