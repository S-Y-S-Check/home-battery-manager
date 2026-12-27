import { afterEach, describe, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { AeccSession, systemScheduler } from '../../lib/session';
import { readDiagnosticsControl, REDACTED } from '../../lib/diagnostics';
import { CONTROL_SETTING_FIELDS } from '../../lib/diag/control-settings';
import {
  CLOCK_FIELDS,
  readMoments,
  SWITCH_FIELDS,
} from '../../lib/diag/control-moment';
import { DiagStore } from '../../lib/diag/diag-store';
import { startDevice, type TestDevice } from '../battery-device';
import sunpuraPvAndAc from '../fixtures/sunpura-pv-and-ac.json';
import { FAST_OPTS } from './helpers';

/**
 * 0.5.0: the diagnostics button's control reads against the simulated
 * battery, over the one connection it allows: the documented named read
 * first, the register reads of 0.4.29 only when it gets no answer, and never
 * a Set.
 */

let sim: AeccSimulator | undefined;
let session: AeccSession | undefined;
let device: TestDevice | undefined;

afterEach(async () => {
  if (device) {
    await device.onUninit();
    device = undefined;
  }
  if (session) {
    await session.stop();
    session = undefined;
  }
  if (sim) {
    await sim.stop();
    sim = undefined;
  }
});

const scenario = sunpuraPvAndAc as unknown as Scenario;

interface Req {
  Get?: string;
  Set?: string;
  RegControlField?: unknown;
  RegControlAddr?: unknown;
}

// Made-up values in the documented shape.
const CONTROL_LIST = {
  EnergyManagement: '0',
  ScheduledModeEnabled: '1',
  MeterSelector: '1',
  SystemMaxPowerLimit: '2400,2400,0,0',
  PowerRegulationOperatingPoint: '-15',
  PeriodValidTimestamp: '2026-12-01 06:00:00',
  InstantControlPeriod: '1,20261218,0,07:00,08:00,600,0,6,90,15',
};

async function startSession(
  controlList?: Record<string, string>
): Promise<AeccSession> {
  sim = await AeccSimulator.start({
    scenario,
    port: 0,
    refuseSecondConnection: true,
    ...(controlList ? { controlList } : {}),
  });
  session = new AeccSession({
    host: '127.0.0.1',
    port: sim.port,
    brand: 'sunpura',
    limits: { maxChargeW: 2400, maxDischargeW: 800 },
    scheduler: systemScheduler,
    pollIntervalMs: 2000,
    verifyIntervalMs: 0,
    ...FAST_OPTS,
  });
  await session.start();
  return session;
}

function requestsAfter(count: number): Req[] {
  return sim!.requests.slice(count).map(r => r.parsed as Req);
}

describe('the control reads of the diagnostics button, against the simulator', () => {
  it('a battery that answers: the named read only, no register read', async () => {
    const active = await startSession(CONTROL_LIST);
    const before = sim!.requests.length;
    const out = await readDiagnosticsControl(
      {
        readList: names => active.readControlList(names),
        readRegisters: addrs => active.readControlRegisters(addrs),
      },
      () => Date.now()
    );
    const sent = requestsAfter(before).filter(r => r.Get !== 'EnergyParameter');
    expect(sent).toEqual([
      {
        Get: 'EnergycontrolparametersList',
        SerialNumber: expect.any(Number),
        CommandSource: 'Homey',
        RegControlField: [...CONTROL_SETTING_FIELDS],
      },
    ]);
    expect(out.controlSettings.status).toBe('ok');
    expect(out.controlSettings.fields).toEqual(CONTROL_LIST);
    expect(sim!.connections).toBe(1);
    expect(sim!.requests.some(r => (r.parsed as Req).Set)).toBe(false);
    expect(Object.fromEntries(sim!.registers)).toEqual(scenario.registers);
  });

  it('a battery that does not answer it: then the old register read, once', async () => {
    const active = await startSession();
    const before = sim!.requests.length;
    const out = await readDiagnosticsControl(
      {
        readList: names => active.readControlList(names),
        readRegisters: addrs => active.readControlRegisters(addrs),
      },
      () => Date.now()
    );
    const sent = requestsAfter(before).filter(r => r.Get !== 'EnergyParameter');
    expect(sent.map(r => r.Get)).toEqual([
      'EnergycontrolparametersList',
      'Energycontrolparameters',
    ]);
    expect(out.controlSettings.status).toBe('no_answer');
    expect(out.controlSettings.registers).toMatchObject({
      ok: true,
      count: 131,
      range: [3000, 3130],
    });
    expect(out.controlRegisters.error).toBeNull();
    expect(sim!.connections).toBe(1);
    expect(sim!.requests.some(r => (r.parsed as Req).Set)).toBe(false);
  });
});

describe('the battery device: the diagnostics button', () => {
  it('writes the settings into the dump, masked, and nothing to the battery', async () => {
    sim = await AeccSimulator.start({
      scenario,
      port: 0,
      controlList: { ...CONTROL_LIST, MeterSN: 'SECRET-METER' },
    });
    device = await startDevice(sim.port);
    const lines: string[] = [];
    device.log = ((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    }) as typeof device.log;
    await (
      device as unknown as { writeDiagnostics(): Promise<void> }
    ).writeDiagnostics();

    const dumpLine = lines.find(l => l.startsWith('BATTERY_DIAGNOSTICS '));
    expect(dumpLine).toBeDefined();
    const dump = JSON.parse(dumpLine!.slice('BATTERY_DIAGNOSTICS '.length)) as {
      data: {
        control_settings: { status: string; fields: Record<string, unknown> };
        control_registers: { error: string };
      };
    };
    expect(dump.data.control_settings.status).toBe('ok');
    expect(dump.data.control_settings.fields.MeterSelector).toBe('1');
    expect(dump.data.control_settings.fields.MeterSN).toBe(REDACTED);
    expect(dump.data.control_registers.error).toMatch(/^not read/);
    expect(dumpLine).not.toContain('SECRET');
    const sent = sim.requests.map(r => r.parsed as Req);
    expect(sent.filter(r => r.Set !== undefined)).toEqual([]);
    expect(sent.some(r => r.Get === 'EnergycontrolparametersList')).toBe(true);
  });

  it('0.6.6: then the switches in a question of their own, kept as a moment', async () => {
    sim = await AeccSimulator.start({
      scenario,
      port: 0,
      controlList: {
        ...CONTROL_LIST,
        AIEnabled: '0',
        MeterEnabled: '1',
        MeterSN: 'SECRET-METER',
      },
    });
    const settings: Record<string, unknown> = {};
    const store = new DiagStore(() => ({
      get: key => settings[key],
      set: (key, value) => void (settings[key] = structuredClone(value)),
    }));
    device = await startDevice(sim.port, { diag: store });
    const press = device as unknown as { writeDiagnostics(): Promise<void> };
    await press.writeDiagnostics();
    await press.writeDiagnostics();
    const sent = sim.requests.map(r => r.parsed as Req);
    const asked = sent
      .filter(r => r.Get === 'EnergycontrolparametersList')
      .map(r => r.RegControlField);
    expect(asked).toEqual([
      [...CONTROL_SETTING_FIELDS],
      [...SWITCH_FIELDS],
      [...CLOCK_FIELDS], // 0.6.9
      [...CONTROL_SETTING_FIELDS],
      [...SWITCH_FIELDS],
      [...CLOCK_FIELDS],
    ]);
    expect(sent.filter(r => r.Set !== undefined)).toEqual([]);
    const [key, entry] = Object.entries(store.devices())[0]!;
    expect(entry.switches).toMatchObject({
      status: 'ok',
      fields: { AIEnabled: '0', MeterEnabled: '1' },
    });
    expect(entry.moments).toBe(2);
    const moments = readMoments(store.moments()[key]);
    expect(moments).toHaveLength(2);
    expect(moments[0]!.text).toContain('AIEnabled=0  MeterEnabled=1');
    expect(JSON.stringify(moments)).not.toContain('SECRET');
    store.removeDevice(key);
    expect(store.moments()).toEqual({});
  });

  it('0.6.6: the flow card gives the moment as text, one read for two calls', async () => {
    sim = await AeccSimulator.start({
      scenario,
      port: 0,
      controlList: { ...CONTROL_LIST, AIEnabled: '1', MeterEnabled: '1' },
    });
    device = await startDevice(sim.port);
    const [a, b] = await Promise.all([
      device.measureSettings(),
      device.measureSettings(),
    ]);
    expect(a).toContain('AIEnabled=1  MeterEnabled=1');
    expect(b).toBe(a);
    const lists = () =>
      sim!.requests.filter(
        r => (r.parsed as Req).Get === 'EnergycontrolparametersList'
      ).length;
    expect(lists()).toBe(3);
    await device.measureSettings();
    expect(lists()).toBe(6);
  });

  it('0.6.6: switches a battery does not know are not asked again for hours', async () => {
    const known = [...CONTROL_SETTING_FIELDS].join();
    sim = await AeccSimulator.start({
      scenario,
      port: 0,
      controlList: CONTROL_LIST,
      replyPlan: req =>
        req.Get === 'EnergycontrolparametersList' &&
        (req.RegControlField as string[]).join() !== known
          ? { drop: true }
          : undefined,
    });
    device = await startDevice(sim.port);
    // The button's way, without the time limit of the flow card.
    const measure = (): Promise<string> =>
      (device as unknown as { measure(): Promise<string> }).measure();
    expect(await measure()).toContain('Switches: no answer to AIEnabled');
    const lists = () =>
      sim!.requests.filter(
        r => (r.parsed as Req).Get === 'EnergycontrolparametersList'
      ).length;
    expect(lists()).toBe(3);
    expect(await measure()).toContain('Switches: no answer');
    expect(lists()).toBe(4);
  });

  it('0.6.6: the moment has the last command, also just after it was given', async () => {
    sim = await AeccSimulator.start({
      scenario,
      port: 0,
      controlList: CONTROL_LIST,
    });
    device = await startDevice(sim.port);
    await device.applyLiveCommand({ kind: 'power', watts: -100 });
    await device.applyLiveCommand({ kind: 'power', watts: -700 });
    const text = await device.measureSettings();
    expect(text).toContain('Homey controls the power, -700 W');
    expect(text).toMatch(/Last command of the app: .*23:59,700,/);
  });

  it('0.6.6: no answer to the settings: the switches are not asked', async () => {
    sim = await AeccSimulator.start({ scenario, port: 0 });
    device = await startDevice(sim.port);
    await (
      device as unknown as { writeDiagnostics(): Promise<void> }
    ).writeDiagnostics();
    expect(
      sim.requests.filter(
        r => (r.parsed as Req).Get === 'EnergycontrolparametersList'
      )
    ).toHaveLength(1);
  });
});
