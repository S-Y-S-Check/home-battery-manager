import { describe, expect, it } from 'vitest';
import { loadHomeyClass } from '../plug-device';
import { SessionRegistry } from '../../lib/session-registry';
import type { AeccDeviceSettings } from '../../lib/homey/device-settings';

/**
 * 0.6.9: the real solar device (drivers/pv/device.ts) lets go of the battery's
 * one connection also when Homey refuses a write in between, as the plug does.
 */

class FakePv {
  homey!: unknown;
  store: Record<string, unknown> = { batteryDeviceId: 'b1' };
  failStore = false;
  failUnavailable = false;
  errors: string[] = [];
  log = (): void => undefined;
  error = (...a: unknown[]): void => void this.errors.push(a.join(' '));
  getStoreValue = (k: string): unknown => this.store[k] ?? null;
  setStoreValue = async (k: string, v: unknown): Promise<void> => {
    if (this.failStore) throw new Error('timeout');
    this.store[k] = v;
  };
  getCapabilities = (): string[] => ['measure_power', 'meter_power'];
  hasCapability = (): boolean => true;
  getCapabilityValue = (): unknown => null;
  setCapabilityValue = async (): Promise<void> => undefined;
  addCapability = async (): Promise<void> => undefined;
  removeCapability = async (): Promise<void> => undefined;
  registerCapabilityListener = (): void => undefined;
  setAvailable = async (): Promise<void> => undefined;
  setUnavailable = async (): Promise<void> => {
    if (this.failUnavailable) throw new Error('timeout');
  };
}

interface TestPv extends FakePv {
  onInit(): Promise<void>;
  onDeleted(): Promise<void>;
  detachFromBattery(): Promise<void>;
  attachToBattery(settings?: AeccDeviceSettings): Promise<void>;
}

const settings = (host: string): AeccDeviceSettings => ({
  host,
  port: 8080,
  brand: 'sunpura',
  maxChargePowerW: 800,
  maxDischargePowerW: 800,
  pollIntervalS: 5,
  verifyIntervalS: 60,
  orderBase: '3',
  orderAgain: true,
});

async function start(): Promise<{ pv: TestPv; sessions: SessionRegistry }> {
  const Pv = await loadHomeyClass<TestPv>('drivers/pv/device.ts', {
    Device: FakePv,
  });
  const sessions = new SessionRegistry();
  const pv = new Pv();
  pv.homey = {
    app: { sessions },
    // Never polls: only the hold on the session counts here.
    setTimeout: () => 0,
    clearTimeout: () => undefined,
    clock: { getTimezone: () => 'UTC' },
    __: (t: { nl: string }) => t.nl,
    drivers: {
      getDriver: () => ({
        ready: async () => undefined,
        getDevice: () => ({
          getSettings: () => ({ host: '10.0.0.1', port: 8080 }),
        }),
      }),
    },
  };
  await pv.onInit();
  return { pv, sessions };
}

describe('the solar device and a write that Homey refuses', () => {
  it('a counter that is not saved does not keep the connection', async () => {
    const { pv, sessions } = await start();
    expect(sessions.size).toBe(1);
    pv.failStore = true;
    await pv.detachFromBattery();
    expect(sessions.size).toBe(0);
    expect(pv.errors.join()).toContain('Saving the counter failed: timeout');
  });

  it('one step that failed does not block every later one', async () => {
    const { pv, sessions } = await start();
    pv.failUnavailable = true;
    await expect(pv.detachFromBattery()).rejects.toThrow('timeout');
    pv.failUnavailable = false;
    await pv.attachToBattery(settings('10.0.0.2'));
    expect(sessions.size).toBe(1);
    await pv.detachFromBattery();
    expect(sessions.size).toBe(0);
    await pv.attachToBattery(settings('10.0.0.2'));
    await pv.onDeleted();
    expect(sessions.size).toBe(0);
  });
});
