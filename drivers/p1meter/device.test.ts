import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  parseP1Frame,
  type P1Details,
  type P1Frame,
  type P1Reading,
} from '../../lib/p1meter/reading';
import { httpClient } from '../../lib/http-client';
import sample from '../../test/fixtures/p1meter-smeter.json';
import { loadHomeyClass } from '../../test/plug-device';

/**
 * 0.5.0: the P1 meter device run as Homey runs it (Vitest cannot import a
 * file with both `export default` and `module.exports =`), for what it does
 * right after pairing.
 */

class FakeDevice {
  homey: unknown = null;
  lines: string[] = [];
  log = (...args: unknown[]): void => void this.lines.push(args.join(' '));
  error = (...args: unknown[]): void => void this.lines.push(args.join(' '));
}

interface TestP1Device extends FakeDevice {
  onAdded(): void;
}

async function addedOn(version: unknown): Promise<string[]> {
  const Device = await loadHomeyClass<TestP1Device>(
    'drivers/p1meter/device.ts',
    { Device: FakeDevice }
  );
  const device = new Device();
  device.homey = { version };
  device.onAdded();
  return device.lines;
}

describe('P1 meter device: onAdded', () => {
  it('logs one line to exclude it from Homey Energy by hand below 13.6.0', async () => {
    for (const version of ['13.5.4', '12.13.0', '13.5.99', '9.0']) {
      const lines = await addedOn(version);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`Homey ${version}`);
      expect(lines[0]).toContain('exclude this one by hand');
      expect(lines[0]).toContain('13.6.0');
    }
  });

  it('says nothing from 13.6.0 on, where the driver excludes it by default', async () => {
    for (const version of ['13.6.0', '13.6.0-rc.2', '13.10.1', '14.0.0']) {
      expect(await addedOn(version)).toEqual([]);
    }
  });

  it('says nothing when the version cannot be read', async () => {
    for (const version of [undefined, null, '', 'local', 13.5]) {
      expect(await addedOn(version)).toEqual([]);
    }
  });
});

/**
 * 0.5.1: the extra values (current, load, tariff, today) from reading to
 * tile, on a stand-in for Homey.Device that records every add and write.
 */
class FakeP1Device extends FakeDevice {
  tile = new Map<string, unknown>(
    [
      'measure_power',
      'meter_power.consumed',
      'meter_power.returned',
      'meter_power.consumed.t1',
      'meter_power.consumed.t2',
      'meter_power.produced.t1',
      'meter_power.produced.t2',
    ].map(id => [id, null])
  );
  added: string[] = [];
  // Not "writes": the device has a field of that name.
  written: [string, unknown][] = [];
  store = new Map<string, unknown>();
  settings: Record<string, unknown> = { host: '' };
  unavailable: string | null = null;
  hasCapability = (id: string): boolean => this.tile.has(id);
  addCapability = async (id: string): Promise<void> => {
    this.added.push(id);
    this.tile.set(id, null);
  };
  getCapabilityValue = (id: string): unknown => this.tile.get(id) ?? null;
  setCapabilityValue = async (id: string, value: unknown): Promise<void> => {
    if (!this.tile.has(id)) throw new Error(`no capability ${id}`);
    this.written.push([id, value]);
    this.tile.set(id, value);
  };
  getSetting = (key: string): unknown => this.settings[key];
  getStoreValue = (key: string): unknown => this.store.get(key) ?? null;
  setStoreValue = async (key: string, value: unknown): Promise<void> =>
    void this.store.set(key, value);
  setUnavailable = async (message?: string): Promise<void> =>
    void (this.unavailable = message ?? '');
}

interface TestP1Reader extends FakeP1Device {
  onInit(): Promise<void>;
  onSettings(event: {
    oldSettings: Record<string, unknown>;
    newSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<string | void>;
  applyReading(reading: P1Reading, details: P1Details): Promise<void>;
}

function frameWith(status: Record<string, unknown> = {}): P1Frame {
  const copy = JSON.parse(JSON.stringify(sample)) as {
    device: { status: Record<string, unknown> };
  };
  Object.assign(copy.device.status, status);
  const result = parseP1Frame(copy);
  if (!result.ok) throw new Error(`fixture does not parse: ${result.reason}`);
  return result.frame;
}

async function reader(
  setup: (d: FakeP1Device) => void = () => undefined
): Promise<TestP1Reader> {
  const Device = await loadHomeyClass<TestP1Reader>(
    'drivers/p1meter/device.ts',
    { Device: FakeP1Device }
  );
  const device = new Device();
  device.homey = {
    version: '13.5.4',
    clock: { getTimezone: () => 'Europe/Amsterdam' },
    __: (text: { en: string }) => text.en,
  };
  setup(device);
  // No address in the settings: onInit restores its state and stops there,
  // without polling a real meter.
  await device.onInit();
  return device;
}

async function readAt(
  device: TestP1Reader,
  iso: string,
  status: Record<string, unknown> = {}
): Promise<void> {
  vi.setSystemTime(new Date(iso));
  const frame = frameWith(status);
  await device.applyReading(frame.reading, frame.details);
}

describe('P1 meter device: extra values (0.5.1)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('review 0.5.1 (DPM-2): a refused extra tile is logged once and the other values go on', async () => {
    const d = await reader(dev => {
      const add = dev.addCapability;
      dev.addCapability = async (id: string): Promise<void> => {
        if (id.startsWith('p1_')) throw new Error('refused');
        await add(id);
      };
    });
    await readAt(d, '2026-12-17T20:00:00Z');
    await readAt(d, '2026-12-17T20:00:20Z', { total_power: 120 });
    await readAt(d, '2026-12-17T20:00:40Z', { total_power: 240 });
    const power = d.written.filter(([id]) => id === 'measure_power');
    expect(power.map(([, v]) => v)).toEqual([3, 120, 240]);
    expect(d.written.some(([id]) => id === 'meter_power.consumed')).toBe(true);
    expect(d.written.some(([id]) => id.startsWith('p1_'))).toBe(false);
    const refusals = d.lines.filter(l =>
      l.includes('failed; the other values go on')
    );
    // One line per refused tile, not one per reading.
    expect(refusals.length).toBe(
      new Set(refusals.map(l => l.split(' ')[1])).size
    );
    expect(refusals.length).toBeGreaterThan(0);
  });

  it('adds what the meter supplies before writing it, and writes it', async () => {
    const d = await reader();
    await readAt(d, '2026-12-17T20:00:00Z');
    expect(d.added).toEqual([
      'measure_power.l1',
      'measure_current.l1',
      'p1_phase_load.l1',
      'p1_energy_today.import',
      'p1_energy_today.export',
    ]);
    const written = Object.fromEntries(d.written);
    expect(written).toMatchObject({
      measure_power: 3,
      'measure_power.l1': 3,
      'measure_current.l1': 1,
      'p1_phase_load.l1': 4,
      'p1_energy_today.import': 0,
      'p1_energy_today.export': 0,
    });
    // Nothing for phases 2 and 3, no voltage (the meter sends 0), and no
    // tariff before a tariff counter has moved.
    expect(d.tile.has('measure_current.l2')).toBe(false);
    expect(d.tile.has('measure_voltage.l1')).toBe(false);
    expect(d.tile.has('p1_tariff')).toBe(false);
    expect(d.store.get('p1Today')).toEqual({
      day: '2026-12-17',
      consumed: 26867.448,
      returned: 4500.719,
    });
  });

  it('writes an unchanged value again only after about 10 s', async () => {
    const d = await reader();
    await readAt(d, '2026-12-17T20:00:00Z');
    d.written = [];
    await readAt(d, '2026-12-17T20:00:01Z');
    expect(d.written).toEqual([]);
    await readAt(d, '2026-12-17T20:00:02Z', { total_power: 250 });
    expect(d.written).toEqual([['measure_power', 250]]);
    await readAt(d, '2026-12-17T20:00:10Z', { total_power: 250 });
    expect(d.written.length).toBeGreaterThan(5);
  });

  it('writes a value again at the next reading when its write failed', async () => {
    const d = await reader();
    await readAt(d, '2026-12-17T20:00:00Z');
    const set = d.setCapabilityValue;
    d.setCapabilityValue = async (id, value) => {
      if (id === 'measure_power') throw new Error('Homey busy');
      await set(id, value);
    };
    await expect(
      readAt(d, '2026-12-17T20:00:02Z', { total_power: 250 })
    ).rejects.toThrow('Homey busy');
    d.setCapabilityValue = set;
    d.written = [];
    // One second later, the same value: written now, not only after 10 s.
    await readAt(d, '2026-12-17T20:00:03Z', { total_power: 250 });
    expect(d.written).toContainEqual(['measure_power', 250]);
  });

  it('shows the tariff and today once the counters move', async () => {
    const d = await reader();
    await readAt(d, '2026-12-17T20:00:00Z');
    await readAt(d, '2026-12-17T20:00:10Z', {
      Positive_total_electric: 26867.449,
      Flat_section_Positive_electric: 13384.82,
    });
    expect(d.tile.get('p1_tariff')).toBe(2);
    expect(d.tile.get('p1_energy_today.import')).toBe(0.001);
  });

  it('keeps today and the tariff over a restart on the same day', async () => {
    const first = await reader();
    await readAt(first, '2026-12-17T20:00:00Z');
    await readAt(first, '2026-12-17T20:00:10Z', {
      Positive_total_electric: 26867.5,
      Flat_section_Positive_electric: 13384.871,
    });
    const again = await reader(d => {
      d.store = new Map(first.store);
      d.tile = new Map(first.tile);
    });
    await readAt(again, '2026-12-17T21:00:00Z', {
      Positive_total_electric: 26868,
      Flat_section_Positive_electric: 13385.371,
    });
    expect(again.tile.get('p1_energy_today.import')).toBe(0.552);
    expect(again.tile.get('p1_tariff')).toBe(2);
  });

  it('starts today again at local midnight, not at midnight UTC', async () => {
    const d = await reader();
    // 23:59:50 in Amsterdam.
    await readAt(d, '2026-12-17T22:59:50Z');
    await readAt(d, '2026-12-17T23:00:00Z', {
      Positive_total_electric: 26868,
    });
    expect(d.store.get('p1Today')).toMatchObject({ day: '2026-12-18' });
    expect(d.tile.get('p1_energy_today.import')).toBe(0);
  });

  it('works out the load with the phase capacity of the settings', async () => {
    const d = await reader(device => {
      device.settings.phase_capacity = 40;
    });
    await readAt(d, '2026-12-17T20:00:00Z', { la_current: 10 });
    expect(d.tile.get('p1_phase_load.l1')).toBe(25);
    await d.onSettings({
      oldSettings: {},
      newSettings: { phase_capacity: 20, read_interval: '1' },
      changedKeys: ['phase_capacity', 'read_interval'],
    });
    await readAt(d, '2026-12-17T20:00:20Z', { la_current: 10 });
    expect(d.tile.get('p1_phase_load.l1')).toBe(50);
  });

  it('keeps the old phase capacity when Homey refuses the settings', async () => {
    const d = await reader(device => {
      device.settings.phase_capacity = 40;
    });
    // A wrong address is refused before any request goes out.
    await expect(
      d.onSettings({
        oldSettings: {},
        newSettings: { host: 'not an address!', phase_capacity: 20 },
        changedKeys: ['host', 'phase_capacity'],
      })
    ).rejects.toThrow('valid IP address');
    await readAt(d, '2026-12-17T20:00:00Z', { la_current: 10 });
    expect(d.tile.get('p1_phase_load.l1')).toBe(25);
  });
});

describe('P1 meter device: a new address from the router (0.6.9)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T01:00:00Z'));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('follows it, keeps it in the settings, and the counters and today go on', async () => {
    let home = '192.168.1.20';
    let kWh = 26867.448;
    vi.spyOn(httpClient, 'fetch').mockImplementation((async (url: string) => {
      if (new URL(url).hostname !== home) throw new Error('unreachable');
      const copy = structuredClone(sample);
      copy.device.status.Positive_total_electric = kWh;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(copy),
      };
    }) as unknown as typeof httpClient.fetch);
    const settings: Record<string, unknown>[] = [];
    const d = await reader(device => {
      device.settings = { host: home, port: 80, read_interval: '10' };
      Object.assign(device, {
        driver: {
          movedAddress: (who: unknown, failed: { host: string }) =>
            who === device && failed.host !== home
              ? { host: home, port: 80 }
              : null,
        },
        setSettings: async (s: Record<string, unknown>) => {
          settings.push(s);
          Object.assign(device.settings, s);
        },
        setAvailable: async () => void (device.unavailable = null),
      });
      Object.assign(device.homey as object, {
        setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
        clearTimeout: (h: NodeJS.Timeout) => clearTimeout(h),
      });
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(d.tile.get('meter_power.consumed')).toBe(26867.448);

    home = '192.168.1.77';
    kWh = 26867.5;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settings).toEqual([{ host: '192.168.1.77' }]);
    expect(d.unavailable).toBeNull();
    expect(d.tile.get('meter_power.consumed')).toBe(26867.5);
    expect(d.tile.get('p1_energy_today.import')).toBe(0.052);
    expect(d.lines.join()).not.toContain('192.168');
    await (d as unknown as { onUninit(): Promise<void> }).onUninit();
  });

  it.each([
    ['another meter', false],
    ['the same meter', true],
  ])('after an address set by hand to %s', async (_name, own) => {
    let up = true;
    vi.spyOn(httpClient, 'fetch').mockImplementation((async () => {
      if (!up) throw new Error('unreachable');
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify(sample),
      };
    }) as unknown as typeof httpClient.fetch);
    let looked = 0;
    const d = await reader(device => {
      device.settings = { host: '192.168.1.20', port: 80, read_interval: '10' };
      Object.assign(device, {
        driver: {
          movedAddress: () => (looked++, null),
          announcedAt: (_d: unknown, host: string) =>
            own && host === '192.168.1.30',
          pairingContext: () => ({ batteries: [], meters: [] }),
        },
        setAvailable: async () => undefined,
      });
      Object.assign(device.homey as object, {
        setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
        clearTimeout: (h: NodeJS.Timeout) => clearTimeout(h),
      });
    });
    await d.onSettings({
      oldSettings: d.settings,
      newSettings: { ...d.settings, host: '192.168.1.30' },
      changedKeys: ['host'],
    });
    await vi.advanceTimersByTimeAsync(30_000);
    up = false;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    // The announcement of the first meter says nothing about the other one.
    expect(looked > 0).toBe(own);
    expect(d.unavailable).not.toBeNull();
    await (d as unknown as { onUninit(): Promise<void> }).onUninit();
  });
});
