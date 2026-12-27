import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExecState } from '../../lib/ems/exec';
import { LiveSteer, type LiveBattery } from '../../lib/ems/live';
import { workModeFromRegisters } from '../../lib/protocol/control';
import { decodeSlot } from '../../lib/protocol/slot';
import { liveBatteryOf, startDevice, type TestDevice } from '../battery-device';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { PacedClock } from './paced-clock';

/**
 * 0.6.9, 0.7.2: a battery that is removed from Homey while the app still owes
 * it something (Live charges it, or did): first back to self-consumption. On a
 * clock that waits for the battery (paced-clock.ts): on a busy computer the
 * eight seconds of a removal were over before that order was given.
 */

/** Vitest gives a hook 10 s; on a busy computer a start takes longer. */
const HOOK_MS = 120_000;
let clock: PacedClock;
let sim: AeccSimulator;
let device: TestDevice;

beforeEach(async () => {
  clock = new PacedClock();
  sim = await AeccSimulator.start({
    now: clock.now,
    scenario: sunpura as unknown as Scenario,
    namedRegisters: true,
    registerReads: false,
  });
  device = await startDevice(
    sim.port,
    {},
    { clock, tile: { target_power_mode: 'self' } }
  );
  await clock.until(() => sim.requests.length > 1, 60);
}, HOOK_MS);

afterEach(async () => {
  await device.onUninit();
  clock.stop();
  await sim.stop();
}, HOOK_MS);

/** What the battery itself holds. */
function doing(): string {
  const r = (k: string): string | undefined => sim.registers.get(k);
  const mode = workModeFromRegisters(r('3021'), r('3022'), r('3030'));
  if (mode === 'self_consumption_local') return 'self';
  const slot = decodeSlot(r('3003') ?? '');
  return `${mode}/${slot?.direction} ${slot?.powerW}`;
}
const CHARGES = 'custom/charge 2400';
const orders = (): number =>
  sim.requests.filter(r => 'SetControlInfo' in (r.parsed as object)).length;

/** Live on this device, in the app that Homey runs. */
function live(state: Partial<ExecState>, said: string[] = []): LiveSteer {
  const steer = new LiveSteer({
    battery: () => liveBatteryOf(device),
    notify: async text => void said.push(text),
    toShadow: () => said.push('SHADOW'),
    log: () => undefined,
    error: () => undefined,
  });
  Object.assign(steer, { active: true, state });
  Object.assign((device.homey as { app: object }).app, {
    batteryRemoved: (b: LiveBattery) => steer.removed(b, 'self', clock.now()),
  });
  return steer;
}

/** It charges with 2 400 W by an order of Live. */
async function charging(said: string[] = []): Promise<LiveSteer> {
  const steer = live({ mode: 'homey', sp: 0 }, said);
  await device.applyLiveCommand({ kind: 'power', watts: 2400 });
  Object.assign(steer, { owed: 'homey/2400' });
  expect(doing()).toBe(CHARGES);
  return steer;
}

describe('removed from Homey', () => {
  it('a charge of Live ends first, and Live goes to Shadow', async () => {
    const said: string[] = [];
    const steer = await charging(said);
    await steer.setGroupCap(null);
    await device.onDeleted();
    expect(doing()).toBe('self');
    expect(said[0]).toBe('SHADOW');
    expect(said[1]).toMatch(/uit Homey gehaald.*eerst terug op zelfconsumptie/);
    expect([steer.isActive(), steer.isDue()]).toEqual([false, false]);
  });

  it('owed since Live was left: one order, and Off stays Off', async () => {
    const said: string[] = [];
    const steer = await charging(said);
    Object.assign(steer, { active: false, owed: '?homey/2400' });
    const { deps } = steer as unknown as { deps: { left?: () => boolean } };
    deps.left = () => true;
    await device.onDeleted();
    expect(doing()).toBe('self');
    expect(said).toHaveLength(1);
    expect(said[0]).not.toContain('Schaduw');
  });

  it('nothing owed: no order, and the switch stays', async () => {
    const said: string[] = [];
    live({ mode: 'device', sp: 0 }, said);
    await device.applyLiveCommand({ kind: 'self', mode: 'self' });
    const n = orders();
    await device.onDeleted();
    expect(orders()).toBe(n);
    expect(said).toEqual([]);
  });

  it('a battery that does not answer: Live is over all the same', async () => {
    const steer = await charging();
    sim.writes = 'lost';
    await device.onDeleted();
    expect(doing()).toBe(CHARGES);
    expect([steer.isActive(), steer.isDue()]).toEqual([false, false]);
  });

  it('it holds Homey up for 8 s at most', async () => {
    await charging();
    Object.assign((device.homey as { app: object }).app, {
      batteryRemoved: () => new Promise(() => undefined),
    });
    const t0 = clock.now();
    await device.onDeleted();
    expect(clock.now() - t0).toBeGreaterThanOrEqual(8000);
  });

  // 0.7.2: Athom's reference promises no order of onDeleted and onUninit, and
  // no wait for the first.
  it('Homey does not wait for it: the end of the device comes after the order', async () => {
    const said: string[] = [];
    await charging(said);
    const deleted = device.onDeleted();
    await device.onUninit();
    await deleted;
    expect(doing()).toBe('self');
    expect(said[1]).toMatch(/eerst terug op zelfconsumptie/);
  });

  it('… nor that the device has ended before it hears of its removal', async () => {
    const said: string[] = [];
    await charging(said);
    await device.onUninit();
    expect(doing()).toBe(CHARGES);
    const { connections } = sim;
    await device.onDeleted();
    expect(doing()).toBe('self');
    expect(said[1]).toMatch(/eerst terug op zelfconsumptie/);
    // One connection for that order, and the battery has it back.
    expect(sim.connections).toBe(connections + 1);
    await clock.wait(120);
    expect(sim.connections).toBe(connections + 1);
  });

  it('an update or a stop of the app gives no order', async () => {
    await charging();
    const n = orders();
    await device.onUninit();
    await clock.wait(120);
    expect(doing()).toBe(CHARGES);
    expect(orders()).toBe(n);
  });

  it('nothing owed and ended already: no connection for it either', async () => {
    live({ mode: 'device', sp: 0 });
    await device.applyLiveCommand({ kind: 'self', mode: 'self' });
    await device.onUninit();
    const { connections } = sim;
    await device.onDeleted();
    await clock.wait(120);
    expect(sim.connections).toBe(connections);
  });
});
