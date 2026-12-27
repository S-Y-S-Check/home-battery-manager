import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { startDevice, type TestDevice } from '../battery-device';
import { startPlug, type TestPlug } from '../plug-device';
import { waitFor } from './helpers';
import sunpuraPvAndAc from '../fixtures/sunpura-pv-and-ac.json';
import { hashPlugSerial } from '../../lib/protocol/plugs';
import { PLUG_BAD_GRACE_MS, PLUG_FROZEN_MS } from '../../lib/homey/plug-state';
import type { SessionRegistry } from '../../lib/session-registry';

/**
 * 0.5.0: the plug device on the real battery device and the
 * simulated battery. The plug is read from the battery's own poll frame,
 * through the battery's own session.
 */

// Field names as the battery sends them; every value is made up.
const SERIAL = 'TESTPLUG01';
const ENTRY = {
  DataAgeMs: 1200,
  DataStale: 0,
  DevAddr: 101,
  FansDevType: 4,
  PlugActvePower: 35,
  PlugCurrent: 0.16,
  PlugElectricity: 1.25,
  PlugRatePower: 3680,
  PlugSN: SERIAL,
  PlugStatus: 1,
  PlugVol: 2301,
  IsInterconnect: 1,
  IsThirdParty: 0,
};

const scenario = {
  ...sunpuraPvAndAc,
  last_poll: { ...sunpuraPvAndAc.last_poll, PlugInfoList: [ENTRY] },
} as unknown as Scenario;

let sim: AeccSimulator;
let battery: TestDevice;
let registry: SessionRegistry;
const plugs: TestPlug[] = [];

// Moves the clock of session and plug alike, to pass the grace without
// waiting for it.
const realNow = Date.now.bind(Date);
let offsetMs = 0;

async function plugFor(
  store: Record<string, unknown> = {
    batteryDeviceId: 'sim',
    devAddr: 101,
    plugSnHash: hashPlugSerial(SERIAL),
  },
  batteryId = 'sim'
): Promise<TestPlug> {
  const plug = await startPlug({ registry, battery, batteryId, store });
  plugs.push(plug);
  return plug;
}

beforeEach(async () => {
  offsetMs = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offsetMs);
  sim = await AeccSimulator.start({ scenario });
  battery = await startDevice(sim.port);
  registry = (battery.homey as { app: { sessions: SessionRegistry } }).app
    .sessions;
});

afterEach(async () => {
  for (const plug of plugs.splice(0)) await plug.onUninit();
  await battery.onUninit();
  await sim.stop();
});

describe('plug device on the battery session', () => {
  it("shows the plug through the battery's one connection", async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);

    expect(plug.tile.get('plug_on')).toBe(true);
    expect(plug.available).toBe(true);
    expect(sim.connections).toBe(1);
    expect(registry.size).toBe(1);
    expect(registry.snapshotFor(`127.0.0.1:${sim.port}`)?.plugs).toHaveLength(
      1
    );
  });

  it('follows on/off and power from the frame', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('plug_on') === true);

    sim.setPlugs([{ ...ENTRY, PlugStatus: 0, PlugActvePower: 0 }]);
    await waitFor(() => plug.tile.get('plug_on') === false);
    expect(plug.tile.get('measure_power')).toBe(0);
  });

  it('goes unavailable only after the grace when the plug is gone, and comes back', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);

    sim.setPlugs([]);
    // A few polls inside the grace change nothing.
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(plug.available).toBe(true);

    offsetMs = PLUG_BAD_GRACE_MS + 1000;
    await waitFor(() => !plug.available);
    expect(plug.unavailableMessage).toContain('meldt deze stekker niet meer');

    sim.setPlugs([ENTRY]);
    await waitFor(() => plug.available);
  });

  // 0.5.1: seen on 17-12 after the plug was set to "http": the battery
  // went on sending the plug's last values.
  it('goes unavailable when the values stand still for ten minutes, and comes back on a new one', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);

    offsetMs = PLUG_FROZEN_MS + 1000;
    await waitFor(() => plug.unavailableMessage?.includes('“http”') === true);
    expect(plug.available).toBe(false);
    expect(plug.unavailableMessage).toMatch(
      /^Geen nieuwe waarden van de stekker via de accu sinds \d\d:\d\d\. /
    );
    expect(plug.store.get('plugFrozen')).toMatchObject({
      powerW: 35,
      energy: 1.25,
    });
    expect(plug.lines.join('\n')).toContain('have not changed for 10 minutes');

    sim.setPlugs([{ ...ENTRY, PlugActvePower: 36.4 }]);
    await waitFor(() => plug.available);
    expect(plug.tile.get('measure_power')).toBe(36.4);
    expect(plug.store.get('plugFrozen')).toBeNull();
    const text = plug.lines.join('\n');
    expect(text).not.toContain(SERIAL);
  });

  it('stays unavailable after a restart while the values still stand still', async () => {
    const plug = await plugFor({
      batteryDeviceId: 'sim',
      devAddr: 101,
      plugSnHash: hashPlugSerial(SERIAL),
      plugFrozen: {
        powerW: 35,
        energy: 1.25,
        sinceMs: Date.now() - PLUG_FROZEN_MS - 60_000,
        dataAgeMs: 1200,
        ageMoved: false,
      },
    });
    await waitFor(() => plug.unavailableMessage?.includes('“http”') === true);
    // The value of before the restart was never shown as live again.
    expect(plug.tile.get('measure_power')).toBeNull();
  });

  it('never calls a plug at 0 W frozen', async () => {
    sim.setPlugs([{ ...ENTRY, PlugStatus: 0, PlugActvePower: 0 }]);
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('plug_on') === false);

    offsetMs = 3 * PLUG_FROZEN_MS;
    // Long enough for several polls on the moved clock.
    await new Promise(resolve => setTimeout(resolve, 400));
    await waitFor(() => plug.available);
    expect(plug.store.get('plugFrozen') ?? null).toBeNull();
  });

  it('goes unavailable at once when the battery stops answering', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);

    await sim.stop();
    await waitFor(() => !plug.available);
    expect(plug.unavailableMessage).toContain('Geen gegevens van de accu');
    // afterEach stops it again; a second stop must not throw.
    sim = { stop: async () => undefined } as unknown as AeccSimulator;
  });

  it('warns when another plug takes the place, and never logs a serial', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    expect(plug.warning).toBeNull();

    sim.setPlugs([{ ...ENTRY, PlugSN: 'OTHERPLUG9' }]);
    await waitFor(() => plug.warning !== null);

    expect(plug.store.get('plugSnHash')).toBe(hashPlugSerial('OTHERPLUG9'));
    expect(typeof plug.store.get('plugReplacedAtMs')).toBe('number');
    const text = plug.lines.join('\n');
    expect(text).not.toContain(SERIAL);
    expect(text).not.toContain('OTHERPLUG9');
    expect(text).toContain('Another plug');
  });

  it('stores the hash of a plug paired without one, without a warning', async () => {
    const plug = await plugFor({ batteryDeviceId: 'sim', devAddr: 101 });
    await waitFor(() => plug.store.get('plugSnHash') !== null);
    expect(plug.store.get('plugSnHash')).toBe(hashPlugSerial(SERIAL));
    expect(plug.warning).toBeNull();
  });

  it('lets go when the battery detaches it, and follows again on attach', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.available && plug.tile.get('plug_on') === true);

    await plug.detachFromBattery();
    expect(plug.available).toBe(false);
    expect(plug.unavailableMessage).toContain('Geen verbinding');

    await plug.attachToBattery();
    await waitFor(() => plug.available);
    expect(sim.connections).toBe(1);
  });

  // Review: the battery device itself must find the plug as a follower, so
  // a deleted battery leaves no session polling for a plug alone.
  it('is let go by the battery device when the battery is deleted', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.available && plug.tile.get('plug_on') === true);
    (
      battery.homey as {
        drivers: { getDriver: (id: string) => unknown };
      }
    ).drivers.getDriver = (id: string) => ({
      getDevices: () => (id === 'plug' ? [plug] : []),
    });

    await (battery as unknown as { onDeleted(): Promise<void> }).onDeleted();

    expect(plug.available).toBe(false);
    expect(plug.unavailableMessage).toContain('Geen verbinding');
    expect(registry.size).toBe(0);
  });

  it('follows the battery device through a rebind of its session', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.available && plug.tile.get('plug_on') === true);
    (
      battery.homey as {
        drivers: { getDriver: (id: string) => unknown };
      }
    ).drivers.getDriver = (id: string) => ({
      getDevices: () => (id === 'plug' ? [plug] : []),
    });

    await (
      battery as unknown as {
        applyConnectionSettings(host: string, port: number): Promise<void>;
      }
    ).applyConnectionSettings('127.0.0.1', sim.port);
    sim.setPlugs([{ ...ENTRY, PlugActvePower: 60 }]);

    await waitFor(
      () => plug.available && plug.tile.get('measure_power') === 60
    );
    expect(registry.size).toBe(1);
  });

  it('says so when its battery is gone', async () => {
    const plug = await plugFor(
      { batteryDeviceId: 'gone', devAddr: 101 },
      'sim'
    );
    expect(plug.available).toBe(false);
    expect(plug.unavailableMessage).toContain('bestaat niet meer');
    expect(registry.size).toBe(1);
  });

  // 0.6.9: until then only a restart of the app helped.
  it('finds its battery again when that comes back, by itself', async () => {
    const setup = {
      registry,
      battery: null as TestDevice | null,
      batteryId: 'sim',
      store: { batteryDeviceId: 'sim', devAddr: 101 },
    };
    const plug = await startPlug(setup);
    plugs.push(plug);
    expect(plug.unavailableMessage).toContain('bestaat niet meer');
    setup.battery = battery;
    await waitFor(() => plug.available && plug.tile.get('plug_on') === true);
    expect(sim.connections).toBe(1);
    expect(registry.size).toBe(1);
  });

  it('removed and added again while the app runs: found, also when that was quick', async () => {
    const setup = {
      registry,
      battery: battery as { getSettings(): unknown } | null,
      batteryId: 'sim',
      store: { batteryDeviceId: 'sim', devAddr: 101 },
    };
    const plug = await startPlug(setup);
    plugs.push(plug);
    await waitFor(() => plug.available && plug.tile.get('plug_on') === true);

    // What the battery does when it is removed.
    await plug.detachFromBattery();
    setup.battery = null;
    await waitFor(
      () => plug.unavailableMessage?.includes('bestaat niet meer') === true
    );
    setup.battery = battery;
    await waitFor(() => plug.available);

    // Back before anybody looked: another device with the same id.
    await plug.detachFromBattery();
    setup.battery = { getSettings: () => battery.getSettings() };
    await waitFor(() => plug.available);
  });

  // Its repair asks the battery itself, which has room for one connection.
  it('gone, then back and at once in repair: left alone until that is over', async () => {
    const setup = {
      registry,
      battery: null as TestDevice | null,
      batteryId: 'sim',
      store: { batteryDeviceId: 'sim', devAddr: 101 },
    };
    const plug = await startPlug(setup);
    plugs.push(plug);
    setup.battery = battery;
    await plug.detachFromBattery();
    await new Promise(resolve => setTimeout(resolve, 2_700));
    expect(plug.unavailableMessage).toContain('Geen verbinding');
    await plug.attachToBattery();
    await waitFor(() => plug.available);
  });

  // Repair and a new address: the battery lets go and attaches itself, with
  // the address it has just moved to. Until then nobody may take its place.
  it('a battery that only let go for a moment is left alone', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.available && plug.tile.get('plug_on') === true);
    await plug.detachFromBattery();
    // Two checks, 60 s apart in the app.
    await new Promise(resolve => setTimeout(resolve, 2_700));
    expect(plug.unavailableMessage).toContain('Geen verbinding');
    await plug.attachToBattery();
    await waitFor(() => plug.available);
  });

  it('says so when it does not know its place at the battery', async () => {
    const plug = await plugFor({ batteryDeviceId: 'sim' });
    expect(plug.available).toBe(false);
    expect(plug.unavailableMessage).toContain('weet niet welke stekker');
  });
});

describe('plug device source', () => {
  // The plug may read the session, never ask the battery anything: every
  // use of the session in its source is one of these two getters.
  it('uses only the snapshot and the diagnostics state of the session', () => {
    const source = readFileSync(
      path.join(__dirname, '../../drivers/plug/device.ts'),
      'utf8'
    );
    const used = new Set(
      [...source.matchAll(/\bsession\.(\w+)/g)].map(match => match[1])
    );
    expect([...used].sort()).toEqual(['diagnosticsState', 'snapshot']);
    expect(source).not.toMatch(/setTargetPower|setWorkMode|readControl/);
  });
});
