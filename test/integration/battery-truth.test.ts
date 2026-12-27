import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { liveBatteryOf, startDevice, type TestDevice } from '../battery-device';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { workModeFromRegisters } from '../../lib/protocol/control';
import { decodeSlot } from '../../lib/protocol/slot';
import { LiveSteer } from '../../lib/ems/live';
import type { ExecState } from '../../lib/ems/exec';

/**
 * 0.6.9: the battery device against a simulated S2400 that never answers a
 * read by number: the tile tells what the battery holds, its limits survive a
 * restart of the app, and a battery that comes back after a power cut gets its
 * order again.
 */

let sim: AeccSimulator;
let device: TestDevice;
let store: Map<string, unknown>;

const start = (tile: Record<string, unknown> = {}): Promise<TestDevice> =>
  startDevice(sim.port, {}, { fastClock: true, store, tile });

beforeEach(async () => {
  store = new Map();
  sim = await AeccSimulator.start({
    scenario: sunpura as unknown as Scenario,
    namedRegisters: true,
    registerReads: false,
  });
  device = await start({
    target_power_mode: 'self',
    battery_min_soc: null,
    battery_max_soc: null,
    measure_power: null,
    battery_last_update: null,
  });
  await until(() => device.tile.get('measure_power') !== null);
});

afterEach(async () => {
  await device.onUninit();
  await sim.stop();
});

async function until(ok: () => boolean, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error('not in time');
    await new Promise(r => setTimeout(r, 5));
  }
}
const pause = (ms: number): Promise<void> =>
  new Promise(r => setTimeout(r, ms));

const tile = (): string =>
  `${device.tile.get('target_power_mode')}/${device.tile.get('target_power')}`;

function doing(): string {
  const r = (k: string): string | undefined => sim.registers.get(k);
  const mode = workModeFromRegisters(r('3021'), r('3022'), r('3030'));
  if (mode === 'self_consumption') return 'device';
  if (mode === 'self_consumption_local') return 'self';
  const slot = decodeSlot(r('3003') ?? '');
  const w = slot?.powerW ?? 0;
  return `homey/${slot?.direction === 'discharge' ? -w : w}`;
}
const orders = (): string[] =>
  sim.requests
    .map(r => (r.parsed as { SetControlInfo?: object }).SetControlInfo)
    .filter(p => p !== undefined && '3003' in p)
    .map(p => (p as Record<string, string>)['3003']!);
const slotEnd = (): string =>
  sim.registers.get('3003')!.split(',').slice(9).join();

describe('the tile tells the truth', () => {
  it('a slider whose order got lost does not move the tile', async () => {
    await device.setChargePower(500);
    expect([doing(), tile()]).toEqual(['homey/500', 'homey/500']);
    sim.writes = 'lost';
    await expect(device.ems!({ target_power: 2200 })).rejects.toThrow();
    expect([doing(), tile()]).toEqual(['homey/500', 'homey/500']);
  });

  it('“Give the command again” repeats what the tile shows, never an old charge', async () => {
    await device.applyLiveCommand({ kind: 'power', watts: 2400 });
    await device.applyLiveCommand({ kind: 'self', mode: 'self' });
    await device.reapplySetpoint();
    expect([doing(), tile()]).toEqual(['self', 'self/0']);
    await device.applyLiveCommand({ kind: 'self', mode: 'device' });
    await device.reapplySetpoint();
    expect([doing(), tile()]).toEqual(['device', 'device/0']);
  });

  it('... and after a restart it does not stop a charge that runs', async () => {
    await device.setChargePower(2000);
    await device.onUninit();
    device = await start({ target_power_mode: 'homey', target_power: 2000 });
    await device.reapplySetpoint();
    expect([doing(), tile()]).toEqual(['homey/2000', 'homey/2000']);
  });

  it('by hand to self-consumption: the power stays for the next time', async () => {
    await device.setChargePower(700);
    await device.ems!({ target_power_mode: 'self' });
    expect([doing(), tile()]).toEqual(['self', 'self/700']);
  });

  it('the title says which way the power goes, also for a battery that was there', () => {
    expect(device.options.get('target_power')).toMatchObject({
      title: { nl: 'Doelvermogen (+ laden, − ontladen)' },
      min: -800,
      max: 2400,
    });
  });
});

describe('the charge limits', () => {
  const limits = (): unknown[] => [
    device.tile.get('battery_min_soc'),
    device.tile.get('battery_max_soc'),
  ];

  it('survive a restart: on the tiles and in the next order', async () => {
    await until(() => limits().join() === '10,100');
    await device.setSocLimits(20, 90);
    await until(() => limits().join() === '20,90');
    await device.onUninit();
    device = await start({ battery_min_soc: 1, battery_max_soc: 1 });
    await until(() => limits().join() === '20,90');
    await device.setChargePower(1000);
    expect(slotEnd()).toBe('90,20');
  });

  it('one the battery did not confirm is not shown, used or kept', async () => {
    await device.setSocLimits(20, 90);
    sim.writes = 'lost';
    await expect(device.one.get('battery_max_soc')!(80)).rejects.toThrow();
    sim.writes = 'ok';
    await device.setChargePower(1000);
    expect(slotEnd()).toBe('90,20');
    await pause(150);
    expect(limits()).toEqual([20, 90]);
    expect(store.get('socLimits')).toEqual({ minSoc: 20, maxSoc: 90 });
  });

  it('what the battery says by number goes before what was kept', async () => {
    await device.onUninit();
    await sim.stop();
    store.set('socLimits', { minSoc: 20, maxSoc: 90 });
    const registers = { ...sunpura.registers, 3023: '15', 3024: '95' };
    sim = await AeccSimulator.start({
      scenario: { ...sunpura, registers } as unknown as Scenario,
    });
    device = await start({ battery_min_soc: null, battery_max_soc: null });
    await until(() => limits().join() === '15,95');
    expect(store.get('socLimits')).toEqual({ minSoc: 15, maxSoc: 95 });
  });

  it('a charge that runs gets a new limit and a new highest power', async () => {
    await device.setChargePower(2400);
    await device.one.get('battery_max_soc')!(80);
    await until(() => slotEnd() === '80,10');
    await device.setSocLimits(20, 70);
    await until(() => slotEnd() === '70,20');
    const raw = { ...device.raw, max_charge_power: 800 };
    await device.onSettings({
      oldSettings: device.raw,
      newSettings: raw,
      changedKeys: ['max_charge_power'],
    });
    await until(() => doing() === 'homey/800');
    // The tile keeps what was asked, as for every order above the limit.
    expect(tile()).toBe('homey/2400');
    const n = orders().length;
    await pause(100);
    expect(orders()).toHaveLength(n);
  });

  it('... also when the two changes come right after each other', async () => {
    await device.setChargePower(2400);
    const n = orders().length;
    const raw = { ...device.raw, max_charge_power: 800 };
    const limit = device.one.get('battery_max_soc')!(80);
    await device.onSettings({
      oldSettings: device.raw,
      newSettings: raw,
      changedKeys: ['max_charge_power'],
    });
    await limit;
    await until(() => doing() === 'homey/800' && slotEnd() === '80,10');
    await pause(150);
    expect(orders().length - n).toBeLessThanOrEqual(2);
    // The same limit once more changes nothing in the order.
    const m = orders().length;
    await device.one.get('battery_max_soc')!(80);
    await pause(150);
    expect(orders()).toHaveLength(m);
  });

  it('on self-consumption or on hold a new limit sends no order', async () => {
    await device.applyLiveCommand({ kind: 'self', mode: 'self' });
    await device.setSocLimits(20, 90);
    await device.stopBattery();
    await device.setSocLimits(10, 100);
    await pause(100);
    expect(orders()).toHaveLength(2);
  });

  it('refuses limits that leave nothing to do', async () => {
    await expect(device.setSocLimits(50, 50)).rejects.toThrow(/50 %/);
    await device.setSocLimits(10, 50);
    await expect(device.one.get('battery_min_soc')!(50)).rejects.toThrow();
    expect(sim.registers.get('3023')).toBe('10');
  });
});

/** Live on this device, steering as after a plan run with this decision. */
function live(state: Partial<ExecState>, said: string[] = []): LiveSteer {
  const steer = new LiveSteer({
    battery: () => liveBatteryOf(device),
    notify: async text => void said.push(text),
    toShadow: () => said.push('SHADOW'),
    log: () => undefined,
    error: () => undefined,
  });
  Object.assign(steer, { active: true, state });
  return steer;
}

describe('back after a power cut with its own control off', () => {
  const NOW = Date.parse('2026-12-23T16:10:00Z');

  it('gets the command of its tile once, with one line', async () => {
    const said: string[] = [];
    await device.applyLiveCommand({ kind: 'power', watts: 2400 });
    const steer = live({ mode: 'homey', sp: 2400 }, said);
    sim.setSoc(50);
    sim.setPower(0);
    sim.powerCut();
    expect(doing()).toBe('self');
    await until(
      () =>
        liveBatteryOf(device)?.orderLost?.({ kind: 'power', watts: 2400 }) ===
        true
    );
    const n = orders().length;
    for (let i = 0; i < 3; i++) await steer.orderAgain(NOW, 'Europe/Amsterdam');
    expect(sim.registers.get('3000')).toBe('1');
    expect([doing(), tile()]).toEqual(['homey/2400', 'homey/2400']);
    expect(orders()).toHaveLength(n + 1);
    await until(() => !device.controlOff());
    for (let i = 0; i < 3; i++) await steer.orderAgain(NOW, 'Europe/Amsterdam');
    expect(orders()).toHaveLength(n + 1);
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/17:10.*laden uit het net met 2\.400 W/);
  });

  it('not when the battery is nearly empty, nor when it was switched off by hand', async () => {
    const steer = live({ mode: 'device', sp: 0 });
    await device.applyLiveCommand({ kind: 'self', mode: 'self' });
    const n = orders().length;
    sim.setSoc(12);
    sim.setPower(0);
    sim.powerCut();
    await until(() => device.controlOff());
    await pause(500);
    await steer.orderAgain(NOW, 'Europe/Amsterdam');
    expect(orders()).toHaveLength(n);
    sim.setSoc(16);
    await until(() => device.orderLost({ kind: 'self', mode: 'self' }));
    await steer.orderAgain(NOW, 'Europe/Amsterdam');
    expect(orders()).toHaveLength(n + 1);
    await until(() => !device.controlOff());
    // Now somebody puts it off in the maker's app: no new connection.
    sim.registers.set('3000', '0');
    await until(() => device.controlOff());
    await pause(500);
    await steer.orderAgain(NOW, 'Europe/Amsterdam');
    expect(orders()).toHaveLength(n + 1);
  });
});
