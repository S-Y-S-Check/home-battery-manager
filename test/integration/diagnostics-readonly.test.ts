import { afterEach, describe, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { AeccSession, systemScheduler } from '../../lib/session';
import { BatteryDiagnostics } from '../../lib/diag/battery-diagnostics';
import {
  DiagStore,
  DIAG_KEYS,
  type SettingsLike,
} from '../../lib/diag/diag-store';
import { DEVICE_MANAGEMENT_SAFE_REGISTERS } from '../../lib/protocol/registers';
import sunpuraPvAndAc from '../fixtures/sunpura-pv-and-ac.json';
import { FAST_OPTS, waitFor } from './helpers';

let sim: AeccSimulator | undefined;
let session: AeccSession | undefined;
let diagnostics: BatteryDiagnostics | undefined;

afterEach(async () => {
  diagnostics?.stop();
  diagnostics = undefined;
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

function memorySettings(values: Record<string, unknown>): SettingsLike {
  return {
    get: key => values[key],
    set: (key, value) => {
      values[key] = structuredClone(value);
    },
  };
}

interface Req {
  Get?: unknown;
  Set?: unknown;
  RegControlAddr?: unknown;
  RegControlField?: unknown;
  RegDeviceManagementAddr?: unknown;
}

// Acceptance criterion of step 3.3: the diagnostics read, never write. A
// session with diagnostics running (field names switched on) against the
// simulator must send no Set at all when no control command is given, only
// the Get commands the AECC app already sends (plus the named-field read),
// never device management registers outside the safe list, and all of it
// over the one connection the battery allows.
describe('diagnostics against the simulator', () => {
  it('only reads, over one connection, and never asks for 56/57', async () => {
    sim = await AeccSimulator.start({
      scenario,
      port: 0,
      refuseSecondConnection: true,
      controlFields: { MeterSelector: '1', SystemMaxPowerLimit: '2400' },
    });
    session = new AeccSession({
      host: '127.0.0.1',
      port: sim.port,
      brand: 'sunpura',
      limits: { maxChargeW: 2400, maxDischargeW: 2400 },
      scheduler: systemScheduler,
      pollIntervalMs: 2000,
      verifyIntervalMs: 0,
      ...FAST_OPTS,
    });
    const values: Record<string, unknown> = {
      [DIAG_KEYS.readFieldNames]: true,
    };
    const store = new DiagStore(() => memorySettings(values), true);
    const active = session;
    diagnostics = new BatteryDiagnostics({
      store,
      key: 'bat-sim',
      name: () => 'Simulated S2400',
      scheduler: systemScheduler,
      session: () => active,
      loadBaseline: () => null,
      saveBaseline: async () => undefined,
      log: () => undefined,
      error: () => undefined,
      initialDelayMs: 50,
    });
    active.subscribe(event => {
      if (event.type === 'snapshot') {
        diagnostics?.observeFrame(active.diagnosticsState.lastRawFrame);
        // 0.5.6: the serial counters travel the same read-only way.
        diagnostics?.observeSerialEcho(active.serialEcho);
      }
    });

    diagnostics.start();
    await active.start();
    await waitFor(() => {
      const watch = store.devices()['bat-sim']?.registerWatch;
      return watch?.fields.ok === true;
    });
    // A second scheduled read is not needed: one full round of everything.
    await diagnostics.readNow();

    const requests = sim.requests.map(r => r.parsed as Req);
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.filter(r => r.Set !== undefined)).toEqual([]);

    const commands = new Set(requests.map(r => String(r.Get)));
    for (const command of commands) {
      expect([
        'EnergyParameter',
        'Energycontrolparameters',
        'DeviceManagement',
      ]).toContain(command);
    }

    const safe = new Set<number>(DEVICE_MANAGEMENT_SAFE_REGISTERS);
    for (const r of requests.filter(q => q.Get === 'DeviceManagement')) {
      for (const addr of r.RegDeviceManagementAddr as number[]) {
        expect(safe.has(addr)).toBe(true);
      }
    }
    expect(requests.some(r => Array.isArray(r.RegControlField))).toBe(true);
    expect(sim.connections).toBe(1);

    const stored = store.devices()['bat-sim']!;
    expect(stored.inventory?.unitKeys).toContain('Pv4Power');
    expect(stored.registerWatch?.registers).toMatchObject({
      ok: true,
      count: 131,
    });
    expect(stored.registerWatch?.fields.keys).toEqual([
      'MeterSelector',
      'SystemMaxPowerLimit',
    ]);
    // The simulator's registers are unchanged: nothing was written.
    expect(Object.fromEntries(sim.registers)).toEqual(scenario.registers);
  });

  it('sends no named-field read while that switch is off', async () => {
    sim = await AeccSimulator.start({ scenario, port: 0 });
    session = new AeccSession({
      host: '127.0.0.1',
      port: sim.port,
      brand: 'sunpura',
      limits: { maxChargeW: 2400, maxDischargeW: 2400 },
      scheduler: systemScheduler,
      pollIntervalMs: 2000,
      verifyIntervalMs: 0,
      ...FAST_OPTS,
    });
    const settings = memorySettings({});
    const store = new DiagStore(() => settings, true);
    const active = session;
    diagnostics = new BatteryDiagnostics({
      store,
      key: 'bat-sim',
      name: () => 'Simulated S2400',
      scheduler: systemScheduler,
      session: () => active,
      loadBaseline: () => null,
      saveBaseline: async () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
    await active.start();
    await diagnostics.readNow();

    const requests = sim.requests.map(r => r.parsed as Req);
    expect(requests.some(r => r.RegControlField !== undefined)).toBe(false);
    expect(requests.filter(r => r.Set !== undefined)).toEqual([]);
    expect(store.devices()['bat-sim']?.registerWatch?.registers.count).toBe(
      131
    );
  });
});
