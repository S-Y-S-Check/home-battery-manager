import type { LiveBattery } from '../ems/live';

/**
 * 0.6.9: what a battery device needs of the app when it is removed: the
 * steering, which may still owe that battery its self-consumption. Structural,
 * like MessageHost: lib/ stays free of the Homey SDK.
 */
export interface SteerHost {
  /** `address`: as `handleKey` writes it. */
  batteryRemoved(battery: LiveBattery, address: string): Promise<void>;
}

/** The app as a SteerHost, or null when it has none (unit tests). */
export function steerHost(app: unknown): SteerHost | null {
  if (typeof app !== 'object' || app === null) return null;
  return typeof (app as Partial<SteerHost>).batteryRemoved === 'function'
    ? (app as SteerHost)
    : null;
}
