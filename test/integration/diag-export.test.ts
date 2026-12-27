import { afterEach, describe, expect, it } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { startDevice, type TestDevice } from '../battery-device';
import { DIAG_KEYS, DiagStore } from '../../lib/diag/diag-store';
import type { StoredDump } from '../../lib/diag/diag-export';
import { SupportDesk } from '../../lib/homey/support-desk';
import sunpuraPvAndAc from '../fixtures/sunpura-pv-and-ac.json';

/**
 * 0.5.0: the real battery device (drivers/battery/device.ts) against
 * the simulated battery: one press of the diagnostics button keeps exactly
 * the text it writes to the log, for the export on tab Systeem, and nothing
 * the page can fetch carries a serial number.
 */

let sim: AeccSimulator | undefined;
let device: TestDevice | undefined;

afterEach(async () => {
  if (device) {
    await device.onUninit();
    device = undefined;
  }
  if (sim) {
    await sim.stop();
    sim = undefined;
  }
});

const scenario = sunpuraPvAndAc as unknown as Scenario;
// The unit's serial in the fixture, and made-up ones for the plug and the
// device's data id.
const UNIT_SERIAL = 'SIMSN0000000001';
const PLUG_SERIAL = 'SIMPLUGSN99';
const DATA_ID = 'SIMDATAID01';

describe('the battery device: the dump kept for the export', () => {
  // 0.6.7: whoever reads a dump sees at once whether this battery is one
  // the app was tested with.
  it('says whether the app was tested with this battery', async () => {
    sim = await AeccSimulator.start({ scenario, port: 0 });
    const list: TestDevice[] = [];
    const supportDesk = new SupportDesk({
      settings: () => ({
        get: k => (k === 'batteryModel' ? 'S4800' : null),
      }),
      devices: () => list,
      inUse: () => ({ id: null, stack: 1 }),
      language: () => 'nl',
      appVersion: () => '0.6.7',
      now: () => Date.UTC(2026, 11, 22),
      error: () => undefined,
    });
    device = await startDevice(sim.port, { supportDesk });
    list.push(device);
    const lines: string[] = [];
    device.log = ((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    }) as typeof device.log;
    await (
      device as unknown as { writeDiagnostics(): Promise<void> }
    ).writeDiagnostics();
    const line = lines.find(l => l.startsWith('BATTERY_DIAGNOSTICS '))!;
    const dump = JSON.parse(line.slice('BATTERY_DIAGNOSTICS '.length)) as {
      data: { support: unknown };
    };
    expect(dump.data.support).toEqual({
      status: 'untested',
      reason: 'model',
      model: 'S4800',
      model_from: 'chosen',
      risk_accepted: null,
    });
  });

  it('is the log line, with its time, in the app settings only', async () => {
    sim = await AeccSimulator.start({
      scenario,
      port: 0,
      controlList: { MeterSelector: '1', MeterSN: 'SIMMETERSN7' },
    });
    sim.setPlugs([
      { DevAddr: 3, PlugActvePower: 57, PlugSN: PLUG_SERIAL, PlugStatus: 1 },
    ]);
    const values: Record<string, unknown> = {};
    const store = new DiagStore(() => ({
      get: (key: string) => values[key],
      set: (key: string, value: unknown) => {
        values[key] = structuredClone(value);
      },
    }));
    device = await startDevice(sim.port, { diag: store });
    const lines: string[] = [];
    device.log = ((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    }) as typeof device.log;
    // A battery added from the search list before 0.5.0 carries its
    // data id in its name.
    device.getName = () => `Thuisaccu ${DATA_ID}`;
    device.getData = () => ({ id: DATA_ID });
    // Wait for a poll with the plug in it, so the dump carries it.
    for (
      let i = 0;
      i < 100 && !JSON.stringify(values).includes('PlugInfoList');
      i++
    ) {
      await new Promise(r => setTimeout(r, 20));
    }
    const before = Date.now();
    await (
      device as unknown as { writeDiagnostics(): Promise<void> }
    ).writeDiagnostics();

    const line = lines.find(l => l.startsWith('BATTERY_DIAGNOSTICS '));
    expect(line).toBeDefined();
    const kept = store.dumps()[Object.keys(store.dumps())[0]!] as
      StoredDump | undefined;
    expect(kept).toBeDefined();
    expect(kept!.text).toBe(line!.slice('BATTERY_DIAGNOSTICS '.length));
    expect(kept!.text).toContain('"PlugActvePower":57');
    expect(kept!.cut).toEqual([]);
    expect(kept!.file).toBe('thuisaccu');
    expect(Date.parse(kept!.at)).toBeGreaterThanOrEqual(before - 1000);
    // The device entry has the time and size, not the text.
    const entry = Object.values(store.devices())[0]!;
    expect(entry.dump).toMatchObject({ at: kept!.at, bytes: kept!.bytes });

    // Everything the page can fetch (both keys), and the log line.
    const visible = JSON.stringify(values[DIAG_KEYS.dumps]) + line!;
    for (const secret of [
      UNIT_SERIAL,
      PLUG_SERIAL,
      'SIMMETERSN7',
      '127.0.0.1',
    ]) {
      expect(visible).not.toContain(secret);
    }
    expect(JSON.stringify(entry.dump)).not.toContain(DATA_ID);
    expect(visible).not.toMatch(/DeviceManagement/i);
    // Review: the name tab Systeem shows above the line neither; nothing
    // the app keeps for the page (both keys, all entries) carries the id.
    expect(entry.name).toBe('Thuisaccu');
    expect(JSON.stringify(values)).not.toContain(DATA_ID);
    expect(JSON.stringify(values)).not.toContain(UNIT_SERIAL);
    // Read-only: nothing was written to the battery.
    expect(sim.requests.some(r => (r.parsed as { Set?: unknown }).Set)).toBe(
      false
    );
  });

  it('without a diagnostics store (unit tests, a failed start) the button still logs', async () => {
    sim = await AeccSimulator.start({ scenario, port: 0 });
    device = await startDevice(sim.port);
    const lines: string[] = [];
    device.log = ((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    }) as typeof device.log;
    await (
      device as unknown as { writeDiagnostics(): Promise<void> }
    ).writeDiagnostics();
    expect(lines.some(l => l.startsWith('BATTERY_DIAGNOSTICS '))).toBe(true);
  });
});
