import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { homeNetwork, PlugSimulator, PLUG_SERIAL } from '../sim/plug-simulator';
import { startDevice, type TestDevice } from '../battery-device';
import {
  loadHomeyClass,
  press,
  saveSettings,
  startPlug,
  type TestPlug,
} from '../plug-device';
import { waitFor } from './helpers';
import sunpuraPvAndAc from '../fixtures/sunpura-pv-and-ac.json';
import { hashPlugSerial } from '../../lib/protocol/plugs';
import type { PlugAddress } from '../../lib/plug-direct/address';
import type { PlugSend } from '../../lib/plug-direct/http';
import { isPvFollower, followersOf } from '../../lib/homey/pv-link';
import type { SessionRegistry } from '../../lib/session-registry';

/**
 * 0.6.7: the real plug device and the real plug driver, with the battery
 * simulator on one side and the stand-in plug on the other. The clock of
 * the devices runs 50 times as fast (test/plug-device.ts).
 */

const HOST = '192.168.1.20';
const MOVED = '192.168.1.30';
const HASH = hashPlugSerial(PLUG_SERIAL);

const ENTRY = {
  DataAgeMs: 1200,
  DataStale: 0,
  DevAddr: 101,
  PlugActvePower: 35,
  PlugElectricity: 1.25,
  PlugSN: PLUG_SERIAL,
  PlugStatus: 1,
  PlugVol: 2301,
};
const scenario = {
  ...sunpuraPvAndAc,
  last_poll: { ...sunpuraPvAndAc.last_poll, PlugInfoList: [ENTRY] },
} as unknown as Scenario;

/** What mDNS shows: a plug only in its "http" mode, with a port of its own. */
const announced = (host: string, serial = PLUG_SERIAL, type = '58') => ({
  address: host,
  txt: { s_type: type, s_port: '8092', s_sn: serial },
});

type Handler = (data?: unknown) => Promise<unknown>;

class FakeDriver {
  homey!: unknown;
  devices: unknown[] = [];
  lines: string[] = [];
  log = (...args: unknown[]): void => void this.lines.push(args.join(' '));
  error = (...args: unknown[]): void => void this.lines.push(args.join(' '));
  getDevices = (): unknown[] => this.devices;
}

interface TestDriver extends FakeDriver {
  send: PlugSend;
  onPair(session: {
    setHandler(name: string, fn: Handler): void;
  }): Promise<void>;
}

let sim: AeccSimulator;
let battery: TestDevice;
let registry: SessionRegistry;
let plugSim: PlugSimulator;
let driver: TestDriver;
let handlers: Record<string, Handler>;
let found: unknown[];
let batteries: unknown[];
let asked: PlugAddress[];
let network: Record<string, PlugSimulator>;
const plugs: TestPlug[] = [];

const realNow = Date.now.bind(Date);
let offsetMs = 0;

const AT_BATTERY = {
  batteryDeviceId: 'sim',
  devAddr: 101,
  plugSnHash: HASH,
};

async function plugFor(
  settings: Record<string, unknown> = {},
  store: Record<string, unknown> = AT_BATTERY
): Promise<TestPlug> {
  const plug = await startPlug({
    registry,
    battery,
    batteryId: 'sim',
    store,
    settings,
    driver,
  });
  plugs.push(plug);
  return plug;
}

/** A device that is read directly, with its first reading in. */
async function directPlug(more: Record<string, unknown> = {}) {
  const plug = await plugFor({
    route: 'direct',
    host: HOST,
    port: 80,
    ...more,
  });
  await waitFor(() => plug.tile.get('measure_power') === 1200);
  return plug;
}

/** No address and no serial number may be in what the app wrote down. */
function linesAreClean(lines: string[]): void {
  const text = lines.join('\n');
  expect(text).not.toContain(PLUG_SERIAL);
  expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
}

beforeEach(async () => {
  offsetMs = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offsetMs);
  sim = await AeccSimulator.start({ scenario });
  battery = await startDevice(sim.port);
  registry = (battery.homey as { app: { sessions: SessionRegistry } }).app
    .sessions;
  plugSim = await PlugSimulator.start();
  network = { [HOST]: plugSim };
  asked = [];
  found = [];
  batteries = [battery];

  const Driver = await loadHomeyClass<TestDriver>('drivers/plug/driver.ts', {
    Driver: FakeDriver,
  });
  driver = new Driver();
  driver.send = (address, request) =>
    homeNetwork(network, asked)(address, request);
  driver.homey = {
    app: { sessions: registry },
    drivers: { getDriver: () => ({ getDevices: () => batteries }) },
    discovery: {
      getStrategy: () => ({
        getDiscoveryResults: () =>
          Object.fromEntries(found.map((item, i) => [String(i), item])),
      }),
    },
    __: (text: { nl: string }): string => text.nl,
  };
  handlers = {};
  await driver.onPair({ setHandler: (name, fn) => void (handlers[name] = fn) });
});

afterEach(async () => {
  for (const plug of plugs.splice(0)) {
    await plug.onUninit();
    linesAreClean(plug.lines);
  }
  linesAreClean(driver.lines);
  await battery.onUninit();
  await sim.stop();
  await plugSim.close();
});

describe('through the battery, as before', () => {
  it('a device from before 0.6.7 asks the plug nothing and gets no new tile', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    expect([...plug.tile.keys()]).toEqual(['measure_power', 'plug_on']);
    expect(plug.buttons.size).toBe(0);
    expect(asked).toEqual([]);
    expect(followersOf([plug], 'sim')).toHaveLength(1);
  });

  it('a tick for switching alone gives no button, and the app says so', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    expect(await saveSettings(plug, { switchable: true })).toContain(
      'alleen met de verbinding “rechtstreeks”'
    );
    expect(plug.tile.has('onoff')).toBe(false);
    expect(plug.available).toBe(true);
  });

  // What the owner of an existing device sees after setting the plug to http:
  // the battery goes on with the old value, and at 0 W nothing else shows it.
  it('finds the plug on http by itself, and says in one line what to do', async () => {
    sim.setPlugs([{ ...ENTRY, PlugActvePower: 0 }]);
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 0);
    found = [announced('192.168.1.42', 'OTHERPLUG9'), announced(HOST)];
    await waitFor(() => plugSim.reads.length > 0, 5_000);
    expect(plug.available).toBe(true);
    offsetMs = 61_000;
    await waitFor(() => !plug.available);
    expect(plug.unavailableMessage).toBe(
      'Deze stekker staat op http: kies bij de instellingen van het apparaat Verbinding: rechtstreeks.'
    );
    expect(plug.repeatsOnHttp).toBe(true);
    // Only read, only this plug, and nothing changed by itself.
    expect(new Set(asked.map(a => a.host))).toEqual(new Set([HOST]));
    expect(plugSim.switches).toHaveLength(0);
    expect(plug.settings.route).toBe('battery');
    expect([...plug.tile.keys()]).toEqual(['measure_power', 'plug_on']);

    // What it says is what helps.
    await saveSettings(plug, { route: 'direct' });
    await waitFor(() => plug.tile.get('measure_power') === 1200);
    expect(plug.available).toBe(true);
    expect(plug.repeatsOnHttp).toBe(false);
  });

  it('back on tcp the line goes, though the network still shows the plug', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    found = [announced(HOST)];
    await waitFor(() => plugSim.reads.length > 0, 5_000);
    offsetMs = 61_000;
    await waitFor(() => plug.repeatsOnHttp);
    await plugSim.setMode('tcp');
    await waitFor(() => plug.available, 5_000);
    expect(plug.repeatsOnHttp).toBe(false);
  });

  it('one check that fails does not show the old value as live again', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    found = [announced(HOST)];
    await waitFor(() => plugSim.reads.length > 0, 5_000);
    offsetMs = 61_000;
    await waitFor(() => plug.repeatsOnHttp);
    let once = false;
    let wasLive = false;
    const { send } = driver;
    driver.send = async (address, request) => {
      if (once) return send(address, request);
      once = true;
      return { ok: false, reason: 'timeout' };
    };
    const setAvailable = plug.setAvailable.bind(plug);
    plug.setAvailable = async () => {
      wasLive = true;
      await setAvailable();
    };
    await waitFor(() => once, 5_000);
    const reads = plugSim.reads.length;
    await waitFor(() => plugSim.reads.length > reads + 1, 5_000);
    expect(plug.available).toBe(false);
    expect(wasLive).toBe(false);
  });

  it('says nothing while the battery passes on new values', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    found = [announced(HOST)];
    await waitFor(() => plugSim.reads.length > 0, 5_000);
    for (const minute of [1, 2, 3]) {
      offsetMs = minute * 50_000;
      sim.setPlugs([{ ...ENTRY, PlugActvePower: 35 + minute }]);
      await waitFor(() => plug.tile.get('measure_power') === 35 + minute);
    }
    expect(plug.available).toBe(true);
  });

  it('a plug the battery no longer reports: http is the cause it names', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    found = [announced(HOST)];
    await waitFor(() => plugSim.reads.length > 0, 5_000);
    sim.setPlugs([]);
    await waitFor(
      () => registry.snapshotFor(`127.0.0.1:${sim.port}`)?.plugs?.length === 0
    );
    await new Promise(resolve => setTimeout(resolve, 200));
    offsetMs = 40_000;
    await waitFor(() => !plug.available);
    expect(plug.unavailableMessage).toContain('staat op http');
  });

  it('values that stand still: the message names http and the other route', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    offsetMs = 11 * 60_000;
    await waitFor(() => !plug.available);
    expect(plug.unavailableMessage).toContain('“http”');
    expect(plug.unavailableMessage).toContain('“rechtstreeks”');
  });
});

describe('choosing “rechtstreeks”', () => {
  it('finds the plug by its serial number, and lets the battery go', async () => {
    found = [
      announced('192.168.1.40', 'BATTERY1', '85'),
      announced('192.168.1.41', 'METER1', '197'),
      announced('192.168.1.42', 'OTHERPLUG9'),
      announced(HOST),
    ];
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);

    expect(await saveSettings(plug, { route: 'direct' })).toBeUndefined();
    await waitFor(() => plug.tile.get('measure_power') === 1200);

    await waitFor(() => plug.tile.has('meter_power'));
    expect(Object.fromEntries(plug.tile)).toEqual({
      measure_power: 1200,
      plug_on: true,
      measure_voltage: expect.closeTo(244.6, 0) as number,
      measure_current: 5.5,
      meter_power: 23.437,
    });
    expect(plug.available).toBe(true);
    // Only the plug itself was asked, on port 80.
    expect(new Set(asked.map(a => `${a.host}:${a.port}`))).toEqual(
      new Set([`${HOST}:80`])
    );
    // The battery's session has one user less, and leaves this device alone.
    expect(isPvFollower(plug)).toBe(true);
    expect(followersOf([plug], 'sim')).toHaveLength(0);
    await plug.attachToBattery();
    expect(plug.available).toBe(true);
    sim.setPlugs([{ ...ENTRY, PlugActvePower: 77 }]);
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(plug.tile.get('measure_power')).toBe(1200);
  });

  it.each([
    [
      'the plug is on tcp',
      async () => plugSim.setMode('tcp'),
      /geweigerd.*“tcp”.*“http”/,
    ],
    [
      'the firmware does not know the page',
      async () => void (plugSim.faults = { noInterface: true }),
      /kent de pagina met de meetwaarden niet \(code 404\)/,
    ],
    [
      'another plug answers',
      async () => void (plugSim.serial = 'OTHERPLUG9'),
      /andere stekker/,
    ],
    [
      'nothing answers',
      async () => void (network = {}),
      /antwoordt niet binnen 5 seconden/,
    ],
    [
      'an error page',
      async () => void (plugSim.faults = { status: 503 }),
      /foutmelding.*code 503/,
    ],
    [
      'a redirect',
      async () =>
        void (plugSim.faults = { redirect: 'http://192.168.1.1/login' }),
      /foutmelding.*code 302/,
    ],
    [
      'something else',
      async () => void (plugSim.faults = { data: { hello: 1 } }),
      /niet zoals een Smart Socket/,
    ],
    [
      'no power in the answer',
      async () => void (plugSim.power = Number.NaN),
      /niet zoals een Smart Socket/,
    ],
  ])('is refused in plain words: %s', async (_name, arrange, sentence) => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    await arrange();
    await expect(
      saveSettings(plug, { route: 'direct', host: HOST, port: 80 })
    ).rejects.toThrow(sentence);

    // Nothing changed: still through the battery.
    sim.setPlugs([{ ...ENTRY, PlugActvePower: 60 }]);
    await waitFor(() => plug.tile.get('measure_power') === 60);
    expect([...plug.tile.keys()]).toEqual(['measure_power', 'plug_on']);
    expect(plug.store.has('directAddress')).toBe(false);
  });

  it('is refused when the plug is not found and no address was typed', async () => {
    found = [announced('192.168.1.42', 'OTHERPLUG9')];
    const plug = await plugFor();
    await expect(saveSettings(plug, { route: 'direct' })).rejects.toThrow(
      /vond deze stekker niet/
    );
    expect(asked).toEqual([]);
  });

  it('asks no address outside the home, and none of a battery', async () => {
    const plug = await plugFor();
    for (const host of ['8.8.8.8', 'example.com', '127.0.0.1']) {
      await expect(
        saveSettings(plug, { route: 'direct', host })
      ).rejects.toThrow(/IP-adres van je thuisnetwerk/);
    }
    batteries = [
      {
        getName: () => 'Thuisaccu',
        getData: () => ({ id: 'x' }),
        getSettings: () => ({ host: HOST, port: 8080 }),
      },
    ];
    await expect(
      saveSettings(plug, { route: 'direct', host: HOST })
    ).rejects.toThrow('hoort bij je thuisaccu “Thuisaccu”');
    expect(asked).toEqual([]);
  });

  it('keeps the device and goes back to the battery without the extra tiles', async () => {
    const plug = await directPlug({ switchable: true });
    await waitFor(() => plug.tile.has('meter_power'));
    expect(plug.tile.has('onoff')).toBe(true);

    await saveSettings(plug, { route: 'battery', switchable: false });
    await waitFor(() => plug.tile.get('measure_power') === 35);
    expect([...plug.tile.keys()].sort()).toEqual(['measure_power', 'plug_on']);
    const before = plugSim.requests.length;
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(plugSim.requests).toHaveLength(before);
    expect(followersOf([plug], 'sim')).toHaveLength(1);
  });

  it('back at the battery it takes the place the plug has there now', async () => {
    sim.setPlugs([{ ...ENTRY, DevAddr: 120, PlugActvePower: 44 }]);
    await waitFor(
      () =>
        registry.snapshotFor(`127.0.0.1:${sim.port}`)?.plugs?.[0]?.devAddr ===
        120
    );
    const plug = await directPlug();
    await saveSettings(plug, { route: 'battery' });
    await waitFor(() => plug.tile.get('measure_power') === 44);
    expect(plug.store.get('devAddr')).toBe(120);
  });

  const list = () => registry.snapshotFor(`127.0.0.1:${sim.port}`)?.plugs;

  it('another plug took its place there: refused, and still read directly', async () => {
    const plug = await directPlug();
    sim.setPlugs([{ ...ENTRY, PlugSN: 'OTHERPLUG9', PlugActvePower: 999 }]);
    await waitFor(() => list()?.[0]?.powerW === 999);
    await expect(saveSettings(plug, { route: 'battery' })).rejects.toThrow(
      /Geen accu in Homey meldt deze stekker/
    );
    plugSim.power = 900;
    await waitFor(() => plug.tile.get('measure_power') === 900);
    expect(plug.store.get('plugSnHash')).toBe(HASH);
    expect(plug.warning).toBeNull();
  });

  it('not coupled again yet: refused, and accepted once it is, at its new place', async () => {
    const plug = await directPlug();
    sim.setPlugs([]);
    await waitFor(() => list()?.length === 0);
    await expect(saveSettings(plug, { route: 'battery' })).rejects.toThrow(
      /koppel hem daar aan de accu, wacht een minuut/
    );
    expect(plug.settings.route).toBe('direct');

    sim.setPlugs([{ ...ENTRY, DevAddr: 120, PlugActvePower: 44 }]);
    await waitFor(() => list()?.[0]?.devAddr === 120);
    await saveSettings(plug, { route: 'battery' });
    await waitFor(() => plug.tile.get('measure_power') === 44);
    expect(plug.store.get('devAddr')).toBe(120);
    expect(plug.available).toBe(true);
  });

  it('a battery that gives no serial numbers: its old place will do', async () => {
    const plug = await directPlug();
    const { PlugSN: _serial, ...bare } = ENTRY;
    sim.setPlugs([{ ...bare, PlugActvePower: 21 }]);
    await waitFor(() => list()?.[0]?.powerW === 21);
    await saveSettings(plug, { route: 'battery' });
    await waitFor(() => plug.tile.get('measure_power') === 21);
  });

  it('goes back when the plug writes its serial in small letters', async () => {
    plugSim.serial = PLUG_SERIAL.toLowerCase();
    const own = hashPlugSerial(plugSim.serial);
    const plug = await plugFor(
      { route: 'direct', host: HOST, port: 80 },
      { plugSnHash: own }
    );
    await waitFor(() => plug.tile.get('measure_power') === 1200);
    await saveSettings(plug, { route: 'battery' });
    await waitFor(() => plug.tile.get('measure_power') === 35);
    expect(plug.store.get('plugSnHash')).toBe(HASH);
    // The same plug, so no word about another one.
    expect(plug.warning).toBeNull();
    await saveSettings(plug, { route: 'direct' });
    await waitFor(() => plug.tile.get('measure_power') === 1200);
  });

  it('two devices never read the same plug directly', async () => {
    const first = await directPlug();
    driver.devices = [
      Object.assign(first, {
        getName: () => 'Lamp',
        getStore: () => Object.fromEntries(first.store),
        getData: () => ({}),
      }),
    ];
    const second = await plugFor();
    await expect(
      saveSettings(second, { route: 'direct', host: HOST, port: 80 })
    ).rejects.toThrow('“Lamp” leest deze stekker al rechtstreeks');
    await waitFor(() => second.tile.get('measure_power') === 35);
    // The first one may of course change its own settings.
    await saveSettings(first, { port: 8080 });
  });

  it('nor through the battery: going back is refused when another device is there', async () => {
    const first = await directPlug();
    const second = await plugFor();
    await waitFor(() => second.tile.get('measure_power') === 35);
    const listed = (plug: TestPlug, name: string) =>
      Object.assign(plug, {
        getName: () => name,
        getStore: () => Object.fromEntries(plug.store),
        getData: () => ({}),
      });
    driver.devices = [listed(first, 'Lamp'), listed(second, 'Ketel')];
    await expect(saveSettings(first, { route: 'battery' })).rejects.toThrow(
      '“Ketel” leest deze stekker al via de thuisaccu'
    );
    expect(first.settings.route).toBe('direct');
    // Removed in Homey: then it may.
    driver.devices = [first];
    await saveSettings(first, { route: 'battery' });
    await waitFor(() => first.tile.get('measure_power') === 35);
  });

  it('a device that is removed during the test of its settings reads nothing after it', async () => {
    const plug = await plugFor();
    await waitFor(() => plug.tile.get('measure_power') === 35);
    plugSim.faults = { delayMs: 150 };
    const saving = saveSettings(plug, {
      route: 'direct',
      host: HOST,
      port: 80,
    });
    await waitFor(() => plugSim.reads.length === 1);
    await plug.onUninit();
    await saving;
    await new Promise(resolve => setTimeout(resolve, 700));
    expect(plugSim.reads).toHaveLength(1);
  });

  it('a plug no battery knows cannot go to the battery', async () => {
    sim.setPlugs([]);
    await waitFor(
      () => registry.snapshotFor(`127.0.0.1:${sim.port}`)?.plugs?.length === 0
    );
    const plug = await plugFor(
      { route: 'direct', host: HOST, port: 80 },
      { plugSnHash: HASH }
    );
    await waitFor(() => plug.tile.get('measure_power') === 1200);
    await expect(saveSettings(plug, { route: 'battery' })).rejects.toThrow(
      /Geen accu in Homey meldt deze stekker/
    );
    plugSim.power = 900;
    await waitFor(() => plug.tile.get('measure_power') === 900);
  });
});

describe('read directly', () => {
  it('is unavailable after a minute with the reason, and comes back', async () => {
    const plug = await directPlug();
    await plugSim.setMode('tcp');
    await waitFor(() => plug.lines.join('\n').includes('refused'));
    expect(plug.available).toBe(true);
    offsetMs = 61_000;
    await waitFor(() => !plug.available);
    expect(plug.unavailableMessage).toContain('op “tcp”');

    await plugSim.setMode('http');
    await waitFor(() => plug.available);
  });

  /** Lets this many minutes go by, with a reading in each of them. */
  async function minutes(count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
      offsetMs += 60_000;
      const reads = plugSim.reads.length;
      await waitFor(() => plugSim.reads.length > reads + 1, 5_000);
    }
  }

  it('values that hang, also at 0 W, are never shown as live', async () => {
    plugSim.power = 0;
    plugSim.current = 0;
    const plug = await plugFor({ route: 'direct', host: HOST, port: 80 });
    await waitFor(() => plug.tile.get('measure_power') === 0);
    // The voltage of a real plug keeps moving: fine, however long.
    await minutes(11);
    expect(plug.available).toBe(true);

    plugSim.wobble = 0;
    await minutes(9);
    expect(plug.available).toBe(true);
    await minutes(3);
    await waitFor(() => !plug.available);
    expect(plug.unavailableMessage).toMatch(
      /al sinds \d\d:\d\d precies hetzelfde.*blijven hangen/
    );
    expect(plug.store.get('plugStill')).toMatchObject({ still: true });

    // A restart does not make them live again.
    const again = await plugFor(
      { route: 'direct', host: HOST, port: 80 },
      Object.fromEntries(plug.store)
    );
    await waitFor(() => !again.available);
    expect(again.unavailableMessage).toContain('blijven hangen');

    // The first value that moves is live.
    plugSim.wobble = 0.1;
    await waitFor(() => plug.available && again.available);
    expect(plug.store.get('plugStill')).toBeNull();
  }, 40_000);

  it('no kWh meter when the plug gives only the counter nobody knows', async () => {
    plugSim.total = undefined;
    plugSim.usage = 0.34;
    const plug = await directPlug();
    await waitFor(() => plug.tile.has('measure_current'));
    expect(plug.tile.has('meter_power')).toBe(false);
  });

  it('another plug that got the address is never shown', async () => {
    const plug = await directPlug();
    plugSim.serial = 'OTHERPLUG9';
    plugSim.power = 5;
    await waitFor(() => !plug.available);
    expect(plug.unavailableMessage).toContain('andere stekker');
    expect(plug.tile.get('measure_power')).toBe(1200);
    expect(plug.lines.join('\n')).not.toContain('OTHERPLUG9');
  });

  it('follows the plug to another address, when none was typed', async () => {
    found = [announced(HOST)];
    const plug = await plugFor({ route: 'direct' });
    await waitFor(() => plug.tile.get('measure_power') === 1200);
    expect(plug.store.get('directAddress')).toEqual({ host: HOST, port: 80 });

    network = { [MOVED]: plugSim };
    found = [announced(MOVED)];
    plugSim.power = 40;
    await waitFor(() => plug.tile.get('measure_power') === 40);
    expect(plug.store.get('directAddress')).toEqual({ host: MOVED, port: 80 });
    expect(plug.available).toBe(true);
  });

  it('another port counts for the found plug too', async () => {
    const plug = await plugFor(
      { route: 'direct' },
      { plugSnHash: HASH, directAddress: { host: HOST, port: 80 } }
    );
    await waitFor(() => plug.tile.get('measure_power') === 1200);
    await saveSettings(plug, { port: 8080 });
    await waitFor(() => asked.at(-1)!.port === 8080 && plug.available);
    expect(asked.every(a => a.host === HOST)).toBe(true);
  });

  it('a typed address stays that address', async () => {
    const plug = await directPlug();
    found = [announced(MOVED)];
    network = { [MOVED]: plugSim };
    const from = asked.length;
    await waitFor(() => asked.length > from + 2);
    expect(new Set(asked.map(a => a.host))).toEqual(new Set([HOST]));
    expect(plug.available).toBe(true);

    // 0.6.9: after a minute without an answer it also looks where the network
    // shows this serial number; the setting stays as it was typed.
    offsetMs = 61_000;
    plugSim.power = 40;
    await waitFor(() => plug.tile.get('measure_power') === 40);
    await waitFor(() => plug.available);
    expect(plug.settings.host).toBe(HOST);
    // And back, the same way.
    network = { [HOST]: plugSim };
    offsetMs = 140_000;
    plugSim.power = 41;
    await waitFor(() => plug.tile.get('measure_power') === 41);
    await waitFor(() => plug.available);
  });

  it('a typed address: another plug at the found place is not shown', async () => {
    const plug = await directPlug();
    const other = await PlugSimulator.start();
    other.serial = 'OTHERPLUG9';
    other.power = 5;
    // The network shows the old record of this plug, on another one's address.
    found = [announced(MOVED)];
    network = { [MOVED]: other };
    offsetMs = 61_000;
    await waitFor(() => other.reads.length > 1);
    await waitFor(() => !plug.available);
    expect(plug.tile.get('measure_power')).toBe(1200);
    expect(other.switches).toHaveLength(0);
    await other.close();
  });

  it('a kWh total that drops for a moment does not reach Homey', async () => {
    const plug = await directPlug();
    await waitFor(() => plug.tile.get('meter_power') === 23.437);
    const written: unknown[] = [];
    const set = plug.setCapabilityValue;
    plug.setCapabilityValue = async (id, value) => {
      if (id === 'meter_power') written.push(value);
      await set(id, value);
    };
    const next = async (total: number): Promise<void> => {
      plugSim.total = total;
      const reads = plugSim.reads.length;
      await waitFor(() => plugSim.reads.length > reads + 1);
    };
    await next(0);
    await next(23.44);
    expect(written).toEqual([23.44]);

    // After a restart the tile is what it was, and still the measure.
    const again = await plugFor(
      { route: 'direct', host: HOST, port: 80 },
      Object.fromEntries(plug.store)
    );
    again.tile = new Map(plug.tile);
    await next(0);
    expect(again.tile.get('meter_power')).toBe(23.44);
  });

  it('says so when it is not found after a restart, and looks again', async () => {
    const plug = await plugFor({ route: 'direct' }, { plugSnHash: HASH });
    expect(plug.available).toBe(false);
    expect(plug.unavailableMessage).toContain('vond deze stekker niet');
    found = [announced(HOST)];
    await waitFor(() => plug.available, 5_000);
    expect(plug.tile.get('measure_power')).toBe(1200);
  });

  it('a tile the plug has no value for is not made', async () => {
    plugSim.voltage = Number.NaN;
    const plug = await directPlug();
    await waitFor(() => plug.tile.has('meter_power'));
    expect(plug.tile.has('measure_voltage')).toBe(false);
  });
});

describe('switching', () => {
  it('has no button until a person ticks it', async () => {
    const plug = await directPlug();
    expect(plug.tile.has('onoff')).toBe(false);
    expect(plug.buttons.size).toBe(0);
    await expect(press(plug, false)).rejects.toThrow('no button');

    await saveSettings(plug, { switchable: true });
    // As the plug stands now, not a guess.
    expect(plug.tile.get('onoff')).toBe(true);
    await press(plug, false);
    expect(plugSim.on).toBe(false);
    expect(plug.tile.get('onoff')).toBe(false);
    expect(plug.tile.get('plug_on')).toBe(false);
    expect(plug.tile.get('measure_power')).toBe(0);
    expect(plugSim.switches).toHaveLength(1);

    // The tick off: the button is gone, and an old one does nothing.
    await saveSettings(plug, { switchable: false });
    expect(plug.tile.has('onoff')).toBe(false);
    await expect(plug.buttons.get('onoff')!(true)).rejects.toThrow(
      'Schakelen vanuit Homey staat uit'
    );
    expect(plugSim.switches).toHaveLength(1);
    // On again: one listener for the life of the device.
    await saveSettings(plug, { switchable: true });
    await press(plug, true);
    expect(plugSim.on).toBe(true);
  });

  it('a tick that goes off after the press stops the command', async () => {
    const plug = await directPlug({ switchable: true });
    plugSim.faults = { delayMs: 150 };
    const reads = plugSim.reads.length;
    const pressing = expect(press(plug, false)).rejects.toThrow(
      /er is niets naar de stekker gestuurd.*intussen uitgezet/
    );
    await waitFor(() => plugSim.reads.length > reads);
    await saveSettings(plug, { switchable: false });
    await pressing;
    expect(plugSim.switches).toHaveLength(0);
    expect(plugSim.on).toBe(true);
  });

  // 0.6.9: unavailable, Homey would block the button to turn it on again.
  it('off for a while with a voltage that stands still: stays there, and can go on', async () => {
    const plug = await directPlug({ switchable: true });
    await press(plug, false);
    plugSim.wobble = 0;
    for (let i = 0; i < 13; i++) {
      offsetMs += 60_000;
      const reads = plugSim.reads.length;
      await waitFor(() => plugSim.reads.length > reads + 1);
    }
    expect(plug.available).toBe(true);
    await press(plug, true);
    expect(plugSim.on).toBe(true);
    expect(plugSim.switches).toHaveLength(2);
  });

  it('a plug that ignores a number it had before: the first press works', async () => {
    const plug = await directPlug({ switchable: true });
    // Used by hand on 22-12, before this device was there.
    plugSim.usedNumbers = new Set([1]);
    await press(plug, false);
    expect(plugSim.on).toBe(false);
    await press(plug, true);
    expect(plugSim.on).toBe(true);
    expect(plugSim.switches).toHaveLength(2);
  });

  it('counts its commands on over a restart', async () => {
    const plug = await directPlug({ switchable: true });
    await press(plug, false);
    await press(plug, true);
    const again = await plugFor(
      { route: 'direct', host: HOST, port: 80, switchable: true },
      Object.fromEntries(plug.store)
    );
    await waitFor(() => again.tile.get('onoff') === true);
    await press(again, false);
    const first = (
      JSON.parse(plugSim.switches[0]!.body) as { serial_number: [number] }
    ).serial_number[0];
    expect(first).toBeGreaterThanOrEqual(1_000);
    expect(plugSim.switches.map(s => s.body)).toEqual([
      `{"serial_number":[${first}],"switch":[false]}`,
      `{"serial_number":[${first + 1}],"switch":[true]}`,
      `{"serial_number":[${first + 2}],"switch":[false]}`,
    ]);
  });

  it('shows what the plug says, not what was asked', async () => {
    const plug = await directPlug({ switchable: true });
    plugSim.faults = { post: { applies: false } };
    await expect(press(plug, false)).rejects.toThrow('hij staat nog aan');
    expect(plug.tile.get('onoff')).toBe(true);
    plugSim.faults = { post: { applies: false, result: 'fail' } };
    await expect(press(plug, false)).rejects.toThrow('niet is gelukt');
    expect(plug.tile.get('onoff')).toBe(true);
  });

  it('shows "unknown" when nothing can be read after the command', async () => {
    const plug = await directPlug({ switchable: true });
    plugSim.faults = { post: { thenDead: true } };
    // The command itself is answered; the plug is silent after it.
    await expect(press(plug, false)).rejects.toThrow(
      'weet dus niet of hij aan of uit staat'
    );
    expect(plug.tile.get('onoff')).toBeNull();
    expect(plug.tile.get('plug_on')).toBeNull();
    expect(plugSim.switches).toHaveLength(1);
  }, 20_000);

  it('never switches another plug, and says nothing was sent', async () => {
    const plug = await directPlug({ switchable: true });
    plugSim.serial = 'OTHERPLUG9';
    await expect(press(plug, false)).rejects.toThrow(
      /er is niets naar de stekker gestuurd.*andere stekker/
    );
    expect(plugSim.on).toBe(true);
    expect(plugSim.switches).toHaveLength(0);
  });

  it('reads and commands never overlap', async () => {
    const plug = await directPlug({ switchable: true });
    plugSim.faults = { delayMs: 30 };
    for (const on of [false, true, false]) await press(plug, on);
    await waitFor(() => plugSim.reads.length > 8);
    expect(plugSim.mostAtOnce).toBe(1);
  });
});

describe('adding a plug without a battery', () => {
  interface Reply {
    options: { key: string; label: string; disabled: boolean }[];
    message: string | null;
  }

  it('offers what it found and could read, without address or serial', async () => {
    found = [announced(HOST)];
    const reply = (await handlers.list_direct!()) as Reply;
    expect(reply).toEqual({
      options: [
        {
          key: HASH,
          label: 'Smart Socket 1 · nu 1.200 W · aan',
          disabled: false,
        },
      ],
      message: null,
    });
    expect(await handlers.direct_selected!({ key: HASH })).toEqual({
      name: 'Smart Socket',
      data: { id: `plug:sn:${HASH}` },
      store: {
        plugSnHash: HASH,
        plugSnHashes: [HASH, hashPlugSerial(PLUG_SERIAL.toLowerCase())],
        directAddress: { host: HOST, port: 80 },
      },
      settings: { route: 'direct', host: '', port: 80, switchable: false },
    });
    expect(plugSim.switches).toHaveLength(0);
  });

  it('adds the plug at a typed address, with that address in its settings', async () => {
    expect(
      await handlers.direct_selected!({ host: ` ${HOST} `, port: '80' })
    ).toMatchObject({
      data: { id: `plug:sn:${HASH}` },
      settings: { route: 'direct', host: HOST, switchable: false },
    });
  });

  it('works as a device afterwards', async () => {
    found = [announced(HOST)];
    await handlers.list_direct!();
    const device = (await handlers.direct_selected!({ key: HASH })) as {
      store: Record<string, unknown>;
      settings: Record<string, unknown>;
    };
    const plug = await plugFor(device.settings, device.store);
    await waitFor(() => plug.tile.get('measure_power') === 1200);
    expect(plug.tile.has('onoff')).toBe(false);
  });

  it('says why when there is nothing to add', async () => {
    expect(((await handlers.list_direct!()) as Reply).message).toContain(
      'Geen Smart Socket gevonden'
    );
    found = [announced(HOST)];
    plugSim.faults = { noInterface: true };
    const reply = (await handlers.list_direct!()) as Reply;
    expect(reply.options).toEqual([]);
    expect(reply.message).toMatch(/niet te lezen.*code 404/);
  });

  // 0.6.9: it was added, and then never showed a value.
  it('does not add a plug that gives no usable power', async () => {
    found = [announced(HOST)];
    plugSim.power = Number.NaN;
    const reply = (await handlers.list_direct!()) as Reply;
    expect(reply.options).toEqual([]);
    expect(reply.message).toContain('niet te lezen');
    await expect(
      handlers.direct_selected!({ host: HOST, port: 80 })
    ).rejects.toThrow(/niet zoals een Smart Socket/);
  });

  it('refuses a plug that was added through the battery, and says what to do', async () => {
    const plug = await plugFor();
    driver.devices = [
      { ...plug, getStore: () => AT_BATTERY, getName: () => 'Lamp' },
    ];
    found = [announced(HOST)];
    const before = plugSim.requests.length;
    expect(await handlers.list_direct!()).toMatchObject({
      options: [
        { label: 'Smart Socket 1 · al toegevoegd als “Lamp”', disabled: true },
      ],
      message: expect.stringContaining('“rechtstreeks”') as string,
    });
    // It is in use: not asked again next to its own device.
    expect(plugSim.requests).toHaveLength(before);
    await expect(
      handlers.direct_selected!({ host: HOST, port: 80 })
    ).rejects.toThrow('al toegevoegd, als “Lamp”');
  });

  it.each([
    [{}, 'Kies een Smart Socket'],
    [{ key: 'nonsense' }, 'Kies een Smart Socket'],
    [{ host: '8.8.8.8' }, 'IP-adres van je thuisnetwerk'],
    [{ host: 'example.com', port: 80 }, 'IP-adres van je thuisnetwerk'],
  ])('refuses %j', async (data, sentence) => {
    await expect(handlers.direct_selected!(data)).rejects.toThrow(sentence);
    expect(asked).toEqual([]);
  });
});

it('the driver json: no switch by itself, and both safety texts', () => {
  const read = (file: string): unknown =>
    JSON.parse(
      readFileSync(path.join(__dirname, '../../drivers/plug', file), 'utf8')
    );
  const compose = read('driver.compose.json') as { capabilities: string[] };
  expect(compose.capabilities).toEqual(['measure_power', 'plug_on']);
  const settings = (
    read('driver.settings.compose.json') as {
      children: { id: string; value: unknown; hint: Record<string, string> }[];
    }[]
  ).flatMap(group => group.children);
  expect(settings.map(s => [s.id, s.value])).toEqual([
    ['route', 'battery'],
    ['host', ''],
    ['port', 80],
    ['switchable', false],
  ]);
  const hint = (id: string) => settings.find(s => s.id === id)!.hint;
  expect(hint('route').nl).toMatch(/geen wachtwoord/);
  expect(hint('route').en).toMatch(/no password/);
  expect(hint('switchable').nl).toMatch(/gaat alles uit wat erachter zit/);
  expect(hint('switchable').en).toMatch(
    /cuts the power to everything behind it/
  );
});
