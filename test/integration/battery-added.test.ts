import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { batteryNow, type PairedBattery } from '../../lib/backup/own';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { startDevice, type TestDevice } from '../battery-device';
import jetSingleUnit from '../fixtures/jet-single-unit.json';

/** 0.7.2: the real battery device keeps when it was added. */

type Device = TestDevice & { onAdded(): void };
let sim: AeccSimulator;
let device: Device;

beforeEach(async () => {
  sim = await AeccSimulator.start({
    scenario: jetSingleUnit as unknown as Scenario,
  });
  device = (await startDevice(sim.port)) as Device;
});
afterEach(async () => {
  await device.onUninit();
  await sim.stop();
});

describe('when it was added', () => {
  it('is kept with a new battery, and never written by a start', () => {
    expect(device.store.has('addedMs')).toBe(false);
    const before = Date.now();
    device.onAdded();
    const { addedMs } = batteryNow(device as unknown as PairedBattery, {
      get: () => null,
    });
    expect(addedMs).toBeGreaterThanOrEqual(before);
    expect(addedMs).toBeLessThanOrEqual(Date.now());
  });

  it('Homey does not keep it: no error for the pairing', async () => {
    const said: unknown[] = [];
    device.error = ((...a: unknown[]) => void said.push(a)) as never;
    device.setStoreValue = async () => {
      throw new Error('no');
    };
    device.onAdded();
    await Promise.resolve();
    await Promise.resolve();
    expect(said).toHaveLength(1);
  });
});
