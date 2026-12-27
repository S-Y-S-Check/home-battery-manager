// Which serial number a Smart Socket device stands for, as kept in its store:
// only hashes, never the number itself. Pure: no Homey, no network.

/** The hash the plug is compared with: as the battery, or the plug, sent it. */
export const SN_HASH_KEY = 'plugSnHash';
/**
 * The hashes of every way the same serial may be written (capitals), from the
 * plug's own answer. A hash cannot be compared without regard to capitals, so
 * without these a plug that writes them another way than its battery could
 * not go back to that battery, and could be added twice.
 */
export const SN_HASHES_KEY = 'plugSnHashes';

/** Every hash known for one device, the compared one first. */
export function storedHashes(read: (key: string) => unknown): string[] {
  const more = read(SN_HASHES_KEY);
  return [
    ...new Set(
      [read(SN_HASH_KEY), ...(Array.isArray(more) ? more : [])].filter(
        (hash): hash is string => typeof hash === 'string' && hash !== ''
      )
    ),
  ];
}
