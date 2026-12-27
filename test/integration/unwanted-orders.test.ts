import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { liveBatteryOf, startDevice, type TestDevice } from '../battery-device';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { workModeFromRegisters } from '../../lib/protocol/control';
import { decodeSlot } from '../../lib/protocol/slot';
import { LiveSteer } from '../../lib/ems/live';

/**
 * 0.6.9: orders nobody wants: around the order again after a power cut, a new
 * limit while a charge runs, and the limits of another battery.
 */

let sim: AeccSimulator;
let device: TestDevice;
let store: Map<string, unknown>;
const start = (tile: Record<string, unknown> = {}): Promise<TestDevice> =>
  startDevice(sim.port, {}, { fastClock: true, store, tile });
const Z = 'Europe/Amsterdam';
const NOW = Date.parse('2026-12-23T16:10:00Z');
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
function live(x: object, deps: object = {}, said: string[] = []): LiveSteer {
  const steer = new LiveSteer({
    battery: () => liveBatteryOf(device),
    notify: async text => void said.push(text),
    toShadow: () => said.push('SHADOW'),
    log: () => undefined,
    error: () => undefined,
    ...deps,
  });
  Object.assign(steer, {
    active: true,
    state: { mode: 'homey', sp: 2400 },
    ...x,
  });
  return steer;
}
const lostNow = async (w = 2400): Promise<void> => {
  await device.applyLiveCommand({ kind: 'power', watts: w });
  sim.setSoc(50);
  sim.setPower(0);
  sim.powerCut();
  await until(() => device.orderLost({ kind: 'power', watts: w }));
};

describe('the order again after a power cut', () => {
  it('not after Stop was pressed', async () => {
    await lostNow();
    const n = orders().length;
    await live({}, { left: () => true }).orderAgain(NOW, Z);
    expect(orders()).toHaveLength(n);
  });
  it('not above the ceiling of the group', async () => {
    await lostNow();
    const n = orders().length;
    await live({ groupCap: 500 }).orderAgain(NOW, Z);
    expect(orders()).toHaveLength(n);
  });
  it("not above the user's own limit", async () => {
    await lostNow();
    const n = orders().length;
    await live({ shaveCap: 500 }).orderAgain(NOW, Z);
    expect(orders()).toHaveLength(n);
  });
  it('a power from before a long absence waits for the plan run', async () => {
    await lostNow();
    const n = orders().length;
    await live({
      away: { since: NOW - 3 * 3.6e6, last: NOW - 60000, told: true },
    }).orderAgain(NOW, Z);
    expect(orders()).toHaveLength(n);
  });
});
it('an order without an answer is known as such, until the next one', async () => {
  await device.stopBattery();
  expect(device.orderUnanswered()).toBe(false);
  sim.writes = 'unanswered';
  await expect(device.ems!({ target_power: 1500 })).rejects.toThrow();
  expect([doing(), tile()]).toEqual(['homey/1500', 'homey/0']);
  expect(device.orderUnanswered()).toBe(true);
  sim.writes = 'ok';
  await device.stopBattery();
  expect(device.orderUnanswered()).toBe(false);
});

it('after a start a new limit goes along only with an order that is seen to run', async () => {
  await device.onUninit();
  sim.setPower(0);
  device = await start({
    target_power_mode: 'homey',
    target_power: -300,
    measure_power: null,
  });
  const power = (): unknown => device.tile.get('measure_power');
  await until(() => power() === 0);
  await device.one.get('battery_min_soc')!(15);
  await pause(200);
  expect(orders()).toHaveLength(0);
  sim.setPower(-290);
  await until(() => power() === -290);
  await device.one.get('battery_min_soc')!(20);
  await until(() => orders().length === 1);
  expect(doing()).toBe('homey/-300');
});

describe('Homey writes the tile slowly', () => {
  const slow = (ms: number): void => {
    const d = device;
    d.setCapabilityValue = async (k, v): Promise<void> => {
      await pause(ms);
      d.tile.set(k, v);
    };
  };
  it('a new limit right after Live ended the charge', async () => {
    await device.applyLiveCommand({ kind: 'power', watts: 2400 });
    slow(1000);
    const b = device.applyLiveCommand({ kind: 'self', mode: 'self' });
    const a = device.one.get('battery_max_soc')!(80);
    await Promise.all([a, b]);
    await pause(4500);
    expect([doing(), tile()]).toEqual(['self', 'self/0']);
  });
  it('Live to self-consumption and a hand order right behind it', async () => {
    slow(60);
    const a = device.applyLiveCommand({ kind: 'power', watts: 2400 });
    await a;
    const b = device.applyLiveCommand({ kind: 'self', mode: 'self' });
    const c = device.setChargePower(1000);
    await Promise.all([b, c]);
    await pause(600);
    expect([doing(), tile()]).toEqual(['homey/1000', 'homey/1000']);
  });
});
describe('another battery, or another choice of the owner', () => {
  it('another battery at a new address does not get the kept limits', async () => {
    await device.onUninit();
    sim.registers.set('8', 'BAT-1');
    device = await start({
      target_power_mode: 'self',
      battery_min_soc: null,
      battery_max_soc: null,
    });
    await until(() => (device.raw as { serial?: string }).serial === 'BAT-1');
    await device.setSocLimits(20, 90);
    const other = await AeccSimulator.start({
      scenario: {
        ...sunpura,
        registers: { ...sunpura.registers, 8: 'OTHER-1' },
      } as unknown as Scenario,
      namedRegisters: true,
      registerReads: false,
    });
    try {
      const raw = { ...device.raw, port: other.port };
      device.raw = raw;
      await device.onSettings({
        oldSettings: device.raw,
        newSettings: raw,
        changedKeys: ['port'],
      });
      await pause(1500);
      expect([
        device.tile.get('battery_min_soc'),
        device.tile.get('battery_max_soc'),
        (device.raw as { serial?: string }).serial,
      ]).toEqual([10, 100, 'OTHER-1']);
    } finally {
      await device.onUninit();
      await other.stop();
    }
  });
  it('Standby chosen in the app of the maker, then an update of the app', async () => {
    sim.controlStatus = true;
    sim.setSoc(50);
    sim.setPower(0);
    await device.applyLiveCommand({ kind: 'self', mode: 'self' });
    await pause(600);
    expect(device.controlOff()).toBe(false);
    sim.registers.set('3000', '0');
    await until(() => device.controlOff());
    await pause(300);
    expect(device.orderLost({ kind: 'self', mode: 'self' })).toBe(false);
    await device.onUninit();
    const t = Object.fromEntries(device.tile);
    device = await start(t);
    await until(() => device.controlOff());
    await pause(900);
    expect(device.orderLost({ kind: 'self', mode: 'self' })).toBe(false);
  });
  it('Standby chosen, then a new limit: no charge', async () => {
    sim.controlStatus = true;
    await device.setChargePower(2400);
    await pause(500);
    sim.registers.set('3000', '0');
    await until(() => device.controlOff());
    const n = orders().length;
    await device.one.get('battery_max_soc')!(80);
    await pause(300);
    expect(orders()).toHaveLength(n);
  });
  it('AI chosen, then a new limit: no charge', async () => {
    await device.onUninit();
    device = await startDevice(
      sim.port,
      {},
      {
        fastClock: true,
        store,
        verifyS: 60,
        tile: { target_power_mode: 'self', target_power: 0 },
      }
    );
    await pause(500);
    await device.setChargePower(2400);
    await pause(500);
    sim.registers.set('3021', '1');
    sim.registers.set('3022', '1');
    sim.registers.set('3030', '0');
    await (
      device as unknown as {
        session: { readControlList(n: string[]): Promise<unknown> };
      }
    ).session.readControlList(['AIEnabled']);
    await until(() => device.commandHolds(0) === false, 15000);
    const n = orders().length;
    await device.one.get('battery_max_soc')!(80);
    await pause(300);
    expect(orders()).toHaveLength(n);
  });
});
