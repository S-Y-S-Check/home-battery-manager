import { afterEach, beforeEach, expect, it } from 'vitest';
import { codeOf } from '../../lib/backup/link';
import { hashPlugSerial } from '../../lib/protocol/plugs';
import type { SessionRegistry } from '../../lib/session-registry';
import { startDevice, type TestDevice } from '../battery-device';
import sunpuraPvAndAc from '../fixtures/sunpura-pv-and-ac.json';
import { startPlug, type TestPlug } from '../plug-device';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';

/** 0.7.2: the real plug device says which plug it is, for a back-up. */

let sim: AeccSimulator;
let battery: TestDevice;
const plugs: TestPlug[] = [];
const plug = async (store: Record<string, unknown>): Promise<string[]> => {
  const { app } = battery.homey as { app: { sessions: SessionRegistry } };
  const p = await startPlug({
    registry: app.sessions,
    battery,
    batteryId: 'sim',
    store,
  });
  plugs.push(p);
  return (p as unknown as { backupCodes: string[] }).backupCodes;
};

beforeEach(async () => {
  sim = await AeccSimulator.start({
    scenario: sunpuraPvAndAc as unknown as Scenario,
  });
  battery = await startDevice(sim.port);
});
afterEach(async () => {
  for (const p of plugs.splice(0)) await p.onUninit();
  await battery.onUninit();
  await sim.stop();
});

it('a code of each way its number may be written, and never the number', async () => {
  const hash = hashPlugSerial('TESTPLUG01')!;
  const other = hashPlugSerial('testplug01')!;
  const at = { batteryDeviceId: 'sim', devAddr: 101 };
  const then = await plug({ ...at, plugSnHash: hash });
  expect(then).toEqual([codeOf(hash)]);
  // Added again, at another place of the battery: the same plug.
  const now = await plug({
    ...at,
    devAddr: 102,
    plugSnHash: other,
    plugSnHashes: [other, hash],
  });
  expect(now).toEqual([codeOf(other), codeOf(hash)]);
  expect(JSON.stringify([then, now])).not.toContain(hash);
  // Not known yet which one it is.
  expect(await plug(at)).toEqual([]);
});
