import { afterEach, beforeEach, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { liveBatteryOf, startDevice, type TestDevice } from '../battery-device';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { workModeFromRegisters } from '../../lib/protocol/control';
import { decodeSlot } from '../../lib/protocol/slot';
import { EXEC_CONFIG } from '../../lib/ems/exec';
import { LiveSteer, type LiveBattery } from '../../lib/ems/live';
import type { PlanResult } from '../../lib/ems/planner';

/**
 * 0.7.2: a battery that was just added, and the answer to the very first order
 * of Live gets lost: the battery charges, and its tile in Homey is still empty.
 * Taken out of Homey then, that charge has to end like any other one.
 */

let sim: AeccSimulator;
let device: TestDevice;

beforeEach(async () => {
  sim = await AeccSimulator.start({
    scenario: sunpura as unknown as Scenario,
    registerReads: false,
  });
  device = await startDevice(
    sim.port,
    {},
    {
      fastClock: true,
      store: new Map(),
      tile: { target_power_mode: null, battery_last_update: null },
    }
  );
  const end = Date.now() + 15_000;
  while (device.tile.get('battery_last_update') === null) {
    if (Date.now() > end) throw new Error('no answer of the battery');
    await new Promise(r => setTimeout(r, 5));
  }
}, 20_000);

afterEach(async () => {
  await device.onUninit();
  await sim.stop();
});

/** What the battery does by its registers: "self", "device" or "homey/<W>". */
function doing(): string {
  const r = (k: string): string | undefined => sim.registers.get(k);
  const mode = workModeFromRegisters(r('3021'), r('3022'), r('3030'));
  if (mode === 'self_consumption') return 'device';
  if (mode === 'self_consumption_local') return 'self';
  const slot = decodeSlot(r('3003') ?? '');
  const w = slot?.powerW ?? 0;
  return `homey/${slot?.direction === 'discharge' ? -w : w}`;
}

/** A plan that charges with 2400 W for three hours from this quarter on. */
const chargePlan = (q0: number): PlanResult => ({
  safe: false,
  reason: null,
  start: q0,
  n: 12,
  rows: Array.from({ length: 12 }, (_, i) => ({
    t: q0 + i * 900_000,
    a: 'G2400' as never,
    x: 2400,
    soc: Math.min(100, 40 + (i + 1) * 7.6),
    p: 0.1,
    rw: 0,
    dw: 0,
  })),
  blocks: [],
  plan: null,
  ref: null,
  inp: { soc: 40, socAgeS: 5, houseNow: 400 },
});

it('its first order had no answer: that charge ends when it is removed', async () => {
  const said: string[] = [];
  const steer = new LiveSteer({
    battery: () => liveBatteryOf(device),
    notify: async text => void said.push(text),
    toShadow: () => undefined,
    log: () => undefined,
    error: () => undefined,
  });
  sim.writes = 'unanswered';
  const q0 = Date.parse('2026-12-23T16:00:00Z');
  await steer.run({
    nowMs: q0,
    plan: chargePlan(q0),
    config: { ...EXEC_CONFIG, liveNotBefore: 0 },
    selfMode: 'self',
    soc: 40,
    dataAgeS: 5,
    p1W: 400,
    socketW: 0,
    pvW: 0,
    otherSwitch: false,
    noOtherEms: false,
  });
  expect(doing()).toBe('homey/2400');
  expect(device.tile.get('target_power_mode')).toBeNull();
  sim.writes = 'ok';
  const { app } = device.homey as { app: object };
  Object.assign(app, {
    batteryRemoved: (b: LiveBattery) => steer.removed(b, 'self', Date.now()),
  });
  await device.onDeleted();
  expect(doing()).toBe('self');
  expect(said.at(-1)).toMatch(/uit Homey gehaald.*eerst terug op zelf/);
}, 20_000);
