import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SUPPORT_KEY } from '../../lib/ems/battery-support';
import { SupportDesk } from '../../lib/homey/support-desk';
import { startDevice, type TestDevice } from '../battery-device';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';

/**
 * 0.7.1: the brand chosen in the settings of the battery in Homey, on
 * the real device: "Other" is another brand from then on. Words only: the
 * battery gets no order for it, and an error in it stops nothing.
 */

let sim: AeccSimulator;
let device: TestDevice;
const error = vi.fn();

beforeEach(async () => {
  sim = await AeccSimulator.start({
    scenario: structuredClone(jetSingleUnit) as unknown as Scenario,
  });
  const supportDesk = new SupportDesk({
    settings: () => ({
      get: k => (k === 'batteryModel' ? 'S2400' : null),
    }),
    devices: () => [device as never],
    inUse: () => ({ id: null, stack: 1 }),
    language: () => 'nl',
    appVersion: () => '0.7.1',
    now: () => 0,
    error,
  });
  device = await startDevice(sim.port, { supportDesk });
});
afterEach(async () => {
  await device.onUninit();
  await sim.stop();
});

const change = async (brand: string): Promise<void> => {
  const oldSettings = { ...device.raw };
  const newSettings = { ...oldSettings, brand };
  await device.onSettings({
    oldSettings,
    newSettings,
    changedKeys: ['brand'],
  });
  Object.assign(device.raw, newSettings); // Homey saves them after it
  await new Promise(r => setTimeout(r, 5));
};
const desk = (): SupportDesk =>
  (device.homey as { app: { supportDesk: SupportDesk } }).app.supportDesk;

describe('the brand in the settings of the battery', () => {
  it('"Other" is kept as said, and Sunpura takes it back', async () => {
    const writes = (): number =>
      sim.requests.filter(r => r.raw.includes('SetControlInfo')).length;
    const before = writes();
    await change('other');
    expect(device.store.get(SUPPORT_KEY)).toMatchObject({ brand: 'other' });
    expect(desk().view()).toMatchObject({ status: 'unsupported' });
    await change('sunpura');
    expect(device.store.get(SUPPORT_KEY)).toMatchObject({ brand: 'sunpura' });
    expect(desk().view()!.status).not.toBe('unsupported');
    expect(writes()).toBe(before);
  });

  // 0.7.2: Homey offers Sunpura and another brand, with its name beside it. An
  // AEG wants its orders in another form: that stays so.
  it('an AEG by its name gets its orders as an AEG', async () => {
    const order = async (): Promise<unknown[]> => {
      await device.applyLiveCommand({ kind: 'power', watts: 300 });
      const slot = sim.registers.get('3003')!.split(',');
      return [slot[6], sim.registers.get('3020')];
    };
    const name = async (other_brand: string): Promise<void> => {
      const oldSettings = { ...device.raw };
      const newSettings = { ...oldSettings, other_brand };
      await device.onSettings({
        oldSettings,
        newSettings,
        changedKeys: ['other_brand'],
      });
      Object.assign(device.raw, newSettings);
    };
    await change('other');
    // 4 or 5: whether the battery has told of its units yet.
    const OTHER = [expect.stringMatching(/^[45]$/), '6'];
    expect(await order()).toEqual(OTHER);
    await name('AEG Solarcube');
    expect(await order()).toEqual(['0', '3']);
    expect(device.store.get(SUPPORT_KEY)).toMatchObject({ brand: 'aeg' });
    expect(desk().view()).toMatchObject({
      status: 'unsupported',
      name: 'AEG',
    });
    await name('');
    expect(await order()).toEqual(OTHER);
  });

  it('added as an AEG before 0.7.2: the same orders, the shorter list', async () => {
    await device.onUninit();
    device = await startDevice(
      sim.port,
      { supportDesk: desk() },
      { raw: { brand: 'aeg' } }
    );
    expect(device.raw).toMatchObject({ brand: 'other', other_brand: 'AEG' });
    await device.applyLiveCommand({ kind: 'power', watts: 300 });
    expect(sim.registers.get('3003')!.split(',')[6]).toBe('0');
    expect(sim.registers.get('3020')).toBe('3');
  });

  it('a store that cannot keep it: the settings are saved all the same', async () => {
    device.setStoreValue = async () => {
      throw new Error('full');
    };
    await expect(change('other')).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      'Brand of the battery not kept:',
      expect.any(Error)
    );
  });
});
