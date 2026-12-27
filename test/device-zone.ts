/**
 * 0.7.0: runs `f` as on a phone or laptop in another time zone than that of
 * the Homey. The tests themselves run in Europe/Amsterdam (vitest.config.mts).
 */
export async function deviceIn<T>(
  zone: string,
  f: () => T | Promise<T>
): Promise<T> {
  const was = process.env.TZ;
  process.env.TZ = zone;
  try {
    const now = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    // In a pool of threads Node ignores it: then this would test nothing.
    if (now !== zone) throw new Error(`the device is in ${now}`);
    return await f();
  } finally {
    process.env.TZ = was;
  }
}

export const HOME = 'Europe/Amsterdam';
/** West and east of it (there it is another day for hours), and none. */
export const ELSEWHERE = ['America/New_York', 'Australia/Sydney', 'UTC'];
