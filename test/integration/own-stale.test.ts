import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { liveBatteryOf, startDevice, type TestDevice } from '../battery-device';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import { workModeFromRegisters } from '../../lib/protocol/control';
import { DiagStore } from '../../lib/diag/diag-store';
import { EXEC_CONFIG } from '../../lib/ems/exec';
import { LiveSteer } from '../../lib/ems/live';
import type { PlanResult } from '../../lib/ems/planner';
import { waitFor } from './helpers';

/**
 * 0.6.7: the real battery device on the simulated battery, when the battery
 * itself calls its data stale: what Homey sees, and what Live does with the
 * age of the data. And one message when the battery has new firmware.
 */

let sim: AeccSimulator;
let device: TestDevice;
let settings: Record<string, unknown>;
let store: DiagStore;
/** Every value the device gives Homey, with when. */
let given: Array<{ id: string; at: number }>;
let messages: Array<[string, string]>;

async function boot(): Promise<void> {
  device = await startDevice(sim.port, {
    diag: store,
    deviceMessage: async (kind: string, text: string) =>
      void messages.push([kind, text]),
  });
  const set = device.setCapabilityValue;
  device.setCapabilityValue = async (id, value) => {
    given.push({ id, at: Date.now() });
    await set(id, value);
  };
}

beforeEach(async () => {
  settings = {};
  given = [];
  messages = [];
  store = new DiagStore(() => ({
    get: key => settings[key],
    set: (key, value) => {
      settings[key] = structuredClone(value);
    },
  }));
  sim = await AeccSimulator.start({
    scenario: structuredClone(jetSingleUnit) as unknown as Scenario,
  });
  await boot();
  for (const id of [
    'measure_power',
    'measure_battery',
    'battery_last_update',
  ]) {
    device.tile.set(id, null);
  }
});

afterEach(async () => {
  await device.onUninit();
  await sim.stop();
});

const polls = (): number =>
  sim.requests.filter(
    r => (r.parsed as { Get?: string }).Get === 'EnergyParameter'
  ).length;

async function morePolls(n: number): Promise<void> {
  const until = polls() + n;
  await waitFor(() => polls() >= until, 20_000, 10);
}

const timesGiven = (id: string): number =>
  given.filter(g => g.id === id).length;

const Q = 900_000;

function plan(now: number, action: string, soc = [40, 41]): PlanResult {
  const from = now - (now % Q);
  return {
    safe: false,
    reason: null,
    start: from,
    n: 2,
    rows: [0, 1].map(i => ({
      t: from + i * Q,
      a: action as never,
      x: Number(action.slice(1)) || 0,
      soc: soc[i]!,
      p: 0.3,
      rw: 0,
      dw: 0,
    })),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: 40, socAgeS: 5, houseNow: 400 },
  };
}

// 23-12-2026: the text began with the one connection, while the battery had
// no address on the network any more.
it('a battery out of reach: the simple causes first, then the one connection', async () => {
  await waitFor(() => device.tile.get('measure_battery') === 28);
  sim.setOffline(true);
  await waitFor(() => !device.available, 20_000, 10);
  const text = device.awayText;
  expect(text).toMatch(/^Kan de accu op .* niet bereiken\. Kijk eerst of/);
  const at = ['stroom', 'wifi', 'router', 'één lokale verbinding'].map(w =>
    text.indexOf(w)
  );
  expect(at.every(i => i > 0)).toBe(true);
  expect([...at].sort((a, b) => a - b)).toEqual(at);
});

describe('a battery that calls its own data stale', () => {
  it('gives Homey nothing new, so the age of the data grows', async () => {
    await waitFor(() => device.tile.get('measure_battery') === 28);
    sim.ownData = { DataStale: true };
    sim.setSoc(3);
    await morePolls(2);
    const before = timesGiven('battery_last_update');
    const soc = timesGiven('measure_battery');
    await morePolls(8);
    // Not even the same value again: Homey may count that as an update.
    expect(timesGiven('battery_last_update')).toBe(before);
    expect(timesGiven('measure_battery')).toBe(soc);
    expect(device.tile.get('measure_battery')).toBe(28);
    // It answers, so it is there, and nobody dialled again.
    expect(device.getAvailable()).toBe(true);
    expect(sim.connections).toBe(1);
    expect(device.isFresh(0)).toBe(false);

    sim.ownData = {};
    sim.setSoc(28);
    await waitFor(() => timesGiven('battery_last_update') > before);
  });

  it('Live hands the battery back to itself once that data is too old, as with any old data', async () => {
    await waitFor(() => device.tile.get('measure_battery') === 28);
    const mode = (): string =>
      workModeFromRegisters(
        sim.registers.get('3021'),
        sim.registers.get('3022'),
        sim.registers.get('3030')
      );
    let shadow = 0;
    const said: string[] = [];
    const steer = new LiveSteer({
      battery: () => liveBatteryOf(device),
      notify: async text => void said.push(text),
      toShadow: () => void shadow++,
      log: () => undefined,
      error: () => undefined,
    });
    const q0 = Date.parse('2026-12-12T14:00:00Z');
    // The age as the steering takes it: from the last value given to Homey.
    // One second here stands for two minutes.
    const run = (nowMs: number) => {
      const last = given.filter(g => g.id === 'battery_last_update').at(-1)!;
      return steer.run({
        nowMs,
        plan: plan(nowMs, 'G1200'),
        config: { ...EXEC_CONFIG, liveNotBefore: 0 },
        selfMode: 'self',
        soc: 28,
        dataAgeS: Math.round(((Date.now() - last.at) / 1000) * 120),
        p1W: 1600,
        socketW: 1238,
        pvW: 0,
        otherSwitch: false,
        noOtherEms: true,
      });
    };
    await run(q0 + 90_000);
    expect(mode()).toBe('custom');

    // One stale answer: nothing changes.
    sim.injectRawFrame({
      ...structuredClone(jetSingleUnit.last_poll),
      DataStale: true,
    });
    await morePolls(3);
    await run(q0 + 390_000);
    expect(mode()).toBe('custom');
    expect(shadow).toBe(0);

    sim.ownData = { DataStale: true };
    await morePolls(1);
    await new Promise(resolve => setTimeout(resolve, 1300));
    await run(q0 + 690_000);
    expect(mode()).toBe('self_consumption_local');
    expect(shadow).toBe(1);
    expect(said.at(-1)).toContain('– Live is gestopt: ');
  }, 30_000);

  // The battery starts again in the middle of a charge and then has only old
  // data to tell. The steering must still be able to stop that charge.
  it('away, then stale for minutes: Live still ends a running charge', async () => {
    await device.onUninit();
    given = [];
    device = await startDevice(sim.port, {}, { fastClock: true });
    for (const id of ['measure_power', 'measure_battery']) {
      device.tile.set(id, null);
    }
    device.tile.set('battery_last_update', null);
    let last = Date.now();
    const set = device.setCapabilityValue;
    device.setCapabilityValue = async (id, value) => {
      if (id === 'battery_last_update') last = Date.now();
      await set(id, value);
    };
    await waitFor(() => device.tile.get('measure_battery') === 28);

    let shadow = 0;
    const said: string[] = [];
    const steer = new LiveSteer({
      battery: () => liveBatteryOf(device),
      notify: async text => void said.push(text),
      toShadow: () => void shadow++,
      log: () => undefined,
      error: () => undefined,
    });
    const q0 = Date.parse('2026-12-12T14:00:00Z');
    const run = (nowMs: number, action: string) =>
      steer.run({
        nowMs,
        plan: plan(nowMs, action, [60, 70]),
        config: { ...EXEC_CONFIG, liveNotBefore: 0 },
        selfMode: 'self',
        soc: 28,
        // The device's clock runs 50 times as fast.
        dataAgeS: Math.round(((Date.now() - last) / 1000) * 50),
        p1W: 400,
        socketW: 38,
        pvW: 0,
        otherSwitch: false,
        noOtherEms: true,
      });
    const slot = (): string | undefined => sim.registers.get('3003');
    await run(q0 + 90_000, 'G2400');
    expect(slot()).toContain(',-2400,');

    const { port } = sim;
    const registers = new Map(sim.registers);
    await sim.stop();
    await waitFor(() => !device.getAvailable(), 10_000);
    sim = await AeccSimulator.start({
      scenario: structuredClone(jetSingleUnit) as unknown as Scenario,
      port,
    });
    for (const [key, value] of registers) sim.registers.set(key, value);
    sim.ownData = { DataStale: true };

    // Not at once: a battery that just started may have nothing to tell yet.
    await morePolls(3);
    expect(device.getAvailable()).toBe(false);
    await waitFor(() => device.getAvailable(), 10_000);
    await run(q0 + 900_000, 'SELF');
    expect(slot()).not.toContain(',-2400,');
    expect(
      workModeFromRegisters(
        sim.registers.get('3021'),
        sim.registers.get('3022'),
        sim.registers.get('3030')
      )
    ).toBe('self_consumption_local');
    expect(shadow).toBe(1);
    expect(said.at(-1)).toContain('– Live is gestopt: ');
  }, 40_000);

  it('counts them for Hulp, Systeem', async () => {
    sim.ownData = { DataStale: false, DataUnavailable: false, DataAgeMs: 0 };
    await waitFor(() => {
      const d = Object.values(store.devices())[0];
      return d?.ownStale !== undefined;
    });
    expect(Object.values(store.devices())[0]!.ownStale).toMatchObject({
      total: 0,
      now: false,
    });
  });
});

describe('new firmware on the battery', () => {
  const stored = () => Object.values(store.devices())[0]?.firmware;

  it('no message the first time, one when it changes, none after a restart', async () => {
    sim.registers.set('21', '1.4.9.9.9.3.8');
    await waitFor(() => stored() !== undefined);
    const first = stored()!.version;
    expect(messages).toEqual([]);

    await device.onUninit();
    sim.registers.set('21', '1.4.9.10.1');
    await boot();
    await waitFor(() => messages.length > 0);
    expect(messages).toHaveLength(1);
    expect(messages[0]![0]).toBe('start');
    expect(messages[0]![1]).toContain(`${first} werd 1.4.9.10.1`);
    expect(stored()).toMatchObject({ version: '1.4.9.10.1', before: first });

    await device.onUninit();
    await boot();
    await morePolls(3);
    expect(messages).toHaveLength(1);
    expect(messages[0]![1]).toContain(
      'Je accu heeft nieuwe software (firmware)'
    );
  });

  it('says which battery when there are two, without its serial number', async () => {
    sim.registers.set('21', '1.4.9.9.9.3.8');
    await waitFor(() => stored() !== undefined);
    await device.onUninit();
    sim.registers.set('21', '1.4.9.10.1');
    await boot();
    device.dataId = 'SN12345678';
    device.name = 'Zolder SN12345678';
    device.driver = { getDevices: () => [device, {}] };
    await waitFor(() => messages.length > 0);
    expect(messages[0]![1]).toContain(
      'Je accu “Zolder” heeft nieuwe software (firmware)'
    );
  });
});
