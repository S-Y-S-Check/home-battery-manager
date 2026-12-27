import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BackupPowers } from '../../lib/backup/types';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { startDevice, type TestDevice } from '../battery-device';
import { decodeSlot } from '../../lib/protocol/slot';
import jetSingleUnit from '../fixtures/jet-single-unit.json';

/** 0.7.2 [S]: "Zet goed" on the real battery device: the powers of a back-up, and not one order. */

type Device = TestDevice & { setPowers(p: BackupPowers): Promise<void> };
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

const writes = (): number =>
  sim.requests.filter(
    r => (r.parsed as { Set?: string }).Set === 'Energycontrolparameters'
  ).length;
const watts = (): number | undefined =>
  decodeSlot(sim.registers.get('3003') ?? '')?.powerW;

describe('"Zet goed"', () => {
  it('the settings, the slider and the next order; nothing is sent', async () => {
    // As added: 800 W to supply at most.
    await device.applyLiveCommand({ kind: 'power', watts: -1100 });
    expect(watts()).toBe(800);
    const n = writes();
    await device.setPowers({ chargeW: 1800, dischargeW: 1100 });
    expect(device.raw).toMatchObject({
      max_charge_power: 1800,
      max_discharge_power: 1100,
    });
    expect(device.options.get('target_power')).toMatchObject({
      min: -1100,
      max: 1800,
    });
    // The order that runs is left alone, too.
    await new Promise(r => setTimeout(r, 50));
    expect(writes()).toBe(n);
    await device.applyLiveCommand({ kind: 'power', watts: -1100 });
    expect(watts()).toBe(1100);
    await device.applyLiveCommand({ kind: 'power', watts: 2400 });
    expect(watts()).toBe(1800);
    // And lower again: never above what is set now.
    await device.setPowers({ chargeW: 1800, dischargeW: 700 });
    await device.applyLiveCommand({ kind: 'power', watts: -1100 });
    expect(watts()).toBe(700);
  });

  it('never above what the brand can do', async () => {
    await device.setPowers({ chargeW: 9000, dischargeW: 9000 });
    expect(device.options.get('target_power')).toMatchObject({
      min: -2400,
      max: 2400,
    });
    await device.applyLiveCommand({ kind: 'power', watts: 9000 });
    expect(watts()).toBe(2400);
  });
});
