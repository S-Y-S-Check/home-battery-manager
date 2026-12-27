import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workModeFromRegisters } from '../../lib/protocol/control';
import { EXEC_CONFIG } from '../../lib/ems/exec';
import { LiveSteer } from '../../lib/ems/live';
import type { PlanResult } from '../../lib/ems/planner';
import { SunHoldRun } from '../../lib/ems/sun-hold-run';
import { liveBatteryOf, startDevice, type TestDevice } from '../battery-device';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import {
  AeccSimulator,
  type Scenario,
  type SimulatorOptions,
} from '../sim/aecc-simulator';
import { waitFor } from './helpers';

/**
 * 0.6.7 (M8): storing the sun while holding, on the real battery device and
 * the protocol simulator: what the battery's registers say, and that "back to
 * hold" is asked again until it is read back.
 */
let sim: AeccSimulator;
let device: TestDevice;

beforeEach(async () => {
  sim = await AeccSimulator.start({
    scenario: jetSingleUnit as unknown as Scenario,
    namedRegisters: true,
    registerReads: false,
  });
  device = await startDevice(sim.port);
  await waitFor(() => sim.requests.length > 1, 5000, 5);
  // How the app learns that this battery answers by name.
  await (
    device as unknown as { measureSettings(): Promise<string> }
  ).measureSettings();
});

afterEach(async () => {
  await device.onUninit();
  await sim.stop();
});

const doing = (): string | null =>
  workModeFromRegisters(
    sim.registers.get('3021'),
    sim.registers.get('3022'),
    sim.registers.get('3030')
  );

const Q = 900_000;
/** The battery that is read back is asked for real: this clock is now. */
async function world() {
  let now = Date.now();
  now += Q - (now % Q); // the start of a quarter
  const at0 = now;
  const real = Date.now();
  const meta = new Map<string, string>();
  const said: string[] = [];
  const sun = new SunHoldRun({
    store: () => ({
      getMeta: k => meta.get(k) ?? null,
      setMeta: (k, v) => void meta.set(k, v),
    }),
    error: () => undefined,
  });
  const live = new LiveSteer({
    sun,
    battery: () => {
      const b = liveBatteryOf(device);
      // The looks below are minutes apart, the commands moments.
      return (
        b && { ...b, holds: ms => b.holds!(real + (ms - at0) / 60_000 - 1) }
      );
    },
    notify: async text => void said.push(text),
    toShadow: () => undefined,
    log: () => undefined,
    error: () => undefined,
  });
  const rows = Array.from({ length: 8 }, (_, i) => ({
    t: at0 + i * Q,
    a: 'HOLD',
    x: 0,
    soc: 50,
    p: 0.3,
    rw: 0,
    dw: 0,
  }));
  await live.run({
    nowMs: now,
    plan: {
      safe: false,
      reason: null,
      rows,
      inp: { soc: 50 },
    } as unknown as PlanResult,
    config: { ...EXEC_CONFIG, liveNotBefore: 0 },
    selfMode: 'self',
    soc: 50,
    dataAgeS: 5,
    p1W: -400,
    socketW: 37,
    pvW: 0,
    otherSwitch: false,
    noOtherEms: false,
    sun: { quarters: rows.map(r => r.t) },
  });
  let k = 0;
  const look = async (over: object = {}): Promise<void> => {
    now += 60_000;
    k++;
    await live.sunMinute({
      selfMode: 'self',
      timeZone: 'Europe/Amsterdam',
      look: {
        nowMs: now,
        date: '2027-04-10',
        enabled: true,
        hold: 'yes',
        p1W: -400 - k,
        p1AgeS: 1,
        socketW: 37,
        socketAgeS: 1,
        ownW: 37,
        soc: 50,
        dataAgeS: 5,
        maxSoc: 100,
        floorPct: 10,
        roomW: null,
        ...over,
      },
    });
    // The read-back comes after the write, by itself.
    await new Promise(resolve => setTimeout(resolve, 250));
  };
  return { live, sun, look, said };
}

describe('storing the sun while holding, on the real device', () => {
  it('writes self-consumption without AI, and hold again, read back both', async () => {
    const w = await world();
    expect(doing()).toBe('custom');
    for (let i = 0; i < 3; i++) await w.look();
    expect(doing()).toBe('self_consumption_local');
    expect(w.sun.phase()).toBe('on');
    await w.look({ p1W: 3, socketW: 440 });
    expect(w.sun.phase()).toBe('on');
    await w.look({ p1W: 3, socketW: 440, soc: 49 });
    expect(doing()).toBe('custom');
    await w.look();
    expect(w.sun.phase()).toBe('idle');
    // Only what the plan itself did first: hold.
    expect(w.said).toHaveLength(1);
  }, 20_000);

  // 0.6.10: firmware whose mode puts the AI on (mode-switches.test.ts).
  it('also on firmware that puts its AI on with the mode', async () => {
    const w = await world();
    (sim as unknown as { options: SimulatorOptions }).options.linkage = 'text';
    for (let i = 0; i < 3; i++) await w.look();
    expect(doing()).toBe('self_consumption_local');
    expect(w.sun.phase()).toBe('on');
    await w.look({ p1W: 3, socketW: 440, soc: 49 });
    expect(doing()).toBe('custom');
    await w.look();
    expect(w.sun.phase()).toBe('idle');
  }, 20_000);

  it('a hold that got lost is asked again until the battery has it', async () => {
    const w = await world();
    for (let i = 0; i < 3; i++) await w.look();
    sim.writes = 'lost';
    await w.look({ soc: 49 });
    await w.look();
    await w.look();
    expect(doing()).toBe('self_consumption_local');
    expect(w.sun.phase()).toBe('back');
    sim.writes = 'ok';
    await w.look();
    expect(doing()).toBe('custom');
    await w.look();
    expect(w.sun.phase()).toBe('idle');
  }, 30_000);

  it('the read-back: held, something else, or not known', async () => {
    const since = Date.now();
    expect(device.commandHolds(since)).toBeNull();
    await device.applyLiveCommand({ kind: 'power', watts: 0 });
    await waitFor(() => device.commandHolds(since) === true, 5000, 5);
    expect(device.commandHolds(Date.now() + 1000)).toBeNull();
    sim.namedOverride = { MeterEnabled: '1' };
    const again = Date.now();
    await device.applyLiveCommand({ kind: 'power', watts: 0 });
    await waitFor(() => device.commandHolds(again) === false, 5000, 5);
  }, 20_000);
});
