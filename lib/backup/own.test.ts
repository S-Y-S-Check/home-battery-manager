import { describe, expect, it } from 'vitest';
import {
  ADDED_AT,
  batteryNow,
  listedOwn,
  numberOf,
  OwnDevices,
  type PairedBattery,
  type PairedDevice,
  type PairedPlug,
} from './own';
import { codeOf } from './link';
import { deviceDiagKey } from '../diag/diag-store';

/** 0.7.2: which devices of this app there are, and their numbers in Homey. */

const paired = (
  id: unknown,
  name: string,
  store: Record<string, unknown> = {},
  settings: Record<string, unknown> = {}
): PairedDevice => ({
  getData: () => ({ id }),
  getName: () => name,
  getSettings: () => settings,
  getStoreValue: k => store[k] ?? null,
});
const D = 'homey:app:nl.syscheck.ems:';
const inHomey = (
  id: string,
  driver: string,
  name: string,
  dataId?: unknown
) => ({
  id,
  driverId: driver,
  name,
  ...(dataId === undefined ? {} : { data: { id: dataId } }),
});

describe('the list of Homey', () => {
  it('only the devices of this app, with what they were paired with', () => {
    const list = {
      a: inHomey('a', `${D}battery`, 'Shed', 'SN1'),
      b: inHomey('b', `${D}plug`, 'Kettle', 7),
      c: inHomey('c', 'homey:app:com.other:battery', 'Else', 'SN1'),
      d: inHomey('d', `${D}pv`, 'Panels'),
      e: { driverId: `${D}pv`, name: 'no number' },
      f: null,
      g: inHomey('g', `${D}batteryx`, 'Else'),
    };
    expect(listedOwn(list)).toEqual([
      { id: 'a', kind: 'battery', name: 'Shed', dataId: 'SN1' },
      { id: 'b', kind: 'plug', name: 'Kettle', dataId: '7' },
      { id: 'd', kind: 'pv', name: 'Panels', dataId: '' },
    ]);
    expect(listedOwn(Object.values(list))).toHaveLength(3);
    for (const nothing of [null, undefined, 'x', 5]) {
      expect(listedOwn(nothing)).toEqual([]);
    }
  });
});

describe('the number of a device', () => {
  const l = (id: string, name: string, dataId = '') => ({
    id,
    kind: 'battery' as const,
    name,
    dataId,
  });
  const one = paired('SN1', 'Shed');
  const two = paired('SN2', 'Shed');

  it('by what it was paired with, whatever its name', () => {
    const list = [l('x', 'Attic', 'SN1'), l('y', 'Shed', 'SN2')];
    expect(numberOf(one, [one, two], list)).toBe('x');
    expect(numberOf(two, [one, two], list)).toBe('y');
    // Another one with that id is not taken, nor one that says it is another.
    expect(numberOf(paired('SN3', 'Shed'), [one], list)).toBeNull();
  });

  it('Homey does not say it: by the only one with that name', () => {
    const list = [l('x', 'Attic'), l('y', 'Shed')];
    const attic = paired('SN9', 'Attic');
    expect(numberOf(one, [one, attic], list)).toBe('y');
    expect(numberOf(one, [one, two], list)).toBeNull(); // both are "Shed"
    expect(numberOf(one, [one], [l('x', 'Shed'), l('y', 'Shed')])).toBeNull();
  });

  it('else only when there is one on both sides', () => {
    expect(numberOf(one, [one], [l('x', 'Another')])).toBe('x');
    expect(numberOf(one, [one, two], [l('x', 'Another')])).toBeNull();
    expect(numberOf(one, [one], [l('x', 'A'), l('y', 'B')])).toBeNull();
    expect(numberOf(one, [one], [])).toBeNull();
  });

  it('a device without an id is not matched with another without one', () => {
    const none = paired(undefined, 'Shed');
    const barn = paired('SN2', 'Barn');
    const list = [l('x', 'Attic'), l('y', 'Barn', 'SN2')];
    expect(numberOf(none, [none, barn], list)).toBeNull();
    // The only one of its kind, at both sides: that is the one.
    expect(numberOf(none, [none], [l('x', 'Attic')])).toBe('x');
  });
});

describe('the own devices', () => {
  const plug = (
    id: string,
    name: string,
    backupCodes: string[]
  ): PairedPlug => ({
    ...paired(id, name),
    backupCodes,
  });
  function world() {
    const homey: Record<string, unknown> = {
      1: inHomey('n-bat', `${D}battery`, 'Shed', 'SN1'),
      2: inHomey('n-pv', `${D}pv`, 'Panels', 'SN1/pv'),
      3: inHomey('n-p1', `${D}p1meter`, 'P1', 'P1'),
      4: inHomey('n-plug', `${D}plug`, 'Kettle', 'plug:1'),
    };
    const devices: Record<string, PairedDevice[]> = {
      battery: [
        paired(
          'SN1',
          'Shed',
          {},
          {
            brand: 'sunpura',
            max_charge_power: 2400,
            max_discharge_power: 800,
            verify_interval: 0,
            order_base: '6',
            order_again: false,
            host: '192.0.2.7',
          }
        ),
      ],
      pv: [paired('SN1/pv', 'Panels')],
      p1meter: [paired('P1', 'P1')],
      plug: [plug('plug:1', 'Kettle', [codeOf('h1'), codeOf('h2')])],
    };
    let now = 1000;
    let asked = 0;
    let used: string | null = null;
    let fail = false;
    const errors: unknown[] = [];
    const own = new OwnDevices({
      devices: kind => {
        if (devices[kind] === undefined) throw new Error('not there yet');
        return devices[kind]!;
      },
      listed: async () => {
        asked++;
        if (fail) throw new Error('Homey does not answer');
        return homey;
      },
      inUse: () => used,
      now: () => now,
      error: (...a) => void errors.push(a),
    });
    return {
      own,
      homey,
      devices,
      errors,
      at: (ms: number) => void (now = ms),
      asked: () => asked,
      fails: (x: boolean) => void (fail = x),
      uses: (x: string | null) => void (used = x),
    };
  }

  it('each with its number, its codes, and the powers of a battery', async () => {
    const w = world();
    expect(w.own.known()).toBe(false);
    expect(w.own.any()).toBe(true);
    expect(w.own.battery('n-bat')).toBeNull();
    expect(w.own.list()).toEqual([]); // asked now, answered in a moment
    await w.own.look();
    expect(w.own.known()).toBe(true);
    expect(w.own.list()).toEqual([
      {
        id: 'n-bat',
        kind: 'battery',
        name: 'Shed',
        codes: [codeOf('SN1')],
        powers: { chargeW: 2400, dischargeW: 800 },
        // What nobody chose is what it was set to all the same.
        sets: {
          poll_interval: '5',
          verify_interval: '0',
          order_base: '6',
          order_again: 'false',
        },
      },
      { id: 'n-pv', kind: 'pv', name: 'Panels', codes: [codeOf('SN1/pv')] },
      {
        id: 'n-p1',
        kind: 'p1meter',
        name: 'P1',
        codes: [codeOf('P1')],
        sets: { read_interval: 'auto', phase_capacity: '25' },
      },
      // Never its place at the battery: another plug can come there.
      {
        id: 'n-plug',
        kind: 'plug',
        name: 'Kettle',
        codes: [codeOf('h1'), codeOf('h2')],
      },
    ]);
    // No number of a thing itself is in it.
    expect(JSON.stringify(w.own.list())).not.toMatch(/SN1|"P1\/|plug:1|192\.0/);
    expect(w.own.battery('n-bat')).toBe(w.devices.battery![0]);
    expect(w.own.battery('n-pv')).toBeNull();
    expect(w.own.batteries()).toHaveLength(1);
  });

  it('[S] the battery of the plan comes first: so a back-up knows which one', async () => {
    const w = world();
    w.homey[5] = inHomey('n-two', `${D}battery`, 'Attic', 'SN2');
    w.homey[6] = inHomey('n-three', `${D}battery`, 'Barn', 'SN3');
    w.devices.battery!.push(paired('SN2', 'Attic'), paired('SN3', 'Barn'));
    await w.own.look();
    const names = (): string[] => w.own.list().map(d => d.name);
    expect(names().slice(0, 3)).toEqual(['Shed', 'Attic', 'Barn']);
    w.uses('SN2');
    expect(names().slice(0, 3)).toEqual(['Attic', 'Shed', 'Barn']);
    expect(names()).toHaveLength(6);
    // Homey's own list stays as it is.
    expect(w.own.batteries().map(b => b.getName())[0]).toBe('Shed');
  });

  it('[S] an address is no code: another one can have it by now', async () => {
    const w = world();
    const codes = async (id: string): Promise<string[][]> => {
      w.devices.battery = [paired(id, 'Shed')];
      w.devices.pv = [paired(`pv:${id}`, 'Panels')];
      w.homey[1] = inHomey('n-bat', `${D}battery`, 'Shed', id);
      w.homey[2] = inHomey('n-pv', `${D}pv`, 'Panels', `pv:${id}`);
      await w.own.look();
      return w.own
        .list()
        .slice(0, 2)
        .map(d => d.codes);
    };
    expect(await codes('SN1')).toEqual([[codeOf('SN1')], [codeOf('pv:SN1')]]);
    expect(await codes('192.168.1.20:8080')).toEqual([[], []]);
    expect(await codes('fe80::1:8080')).toEqual([[], []]);
    w.devices.p1meter = [paired('p1-192.168.1.30', 'P1')];
    w.homey[3] = inHomey('n-p1', `${D}p1meter`, 'P1', 'p1-192.168.1.30');
    await w.own.look();
    expect(w.own.list().find(d => d.kind === 'p1meter')!.codes).toEqual([]);
  });

  it('a device that was just added: Homey is asked again, not every second', async () => {
    const w = world();
    await w.own.look();
    w.own.list();
    expect(w.asked()).toBe(1);
    w.at(1000 + 29_999);
    w.own.list();
    expect(w.asked()).toBe(1);
    // Everything known: now and then.
    w.at(1000 + 30_000);
    w.own.list();
    expect(w.asked()).toBe(2);
    await w.own.look();
    w.devices.plug!.push(plug('plug:2', 'Dryer', []));
    expect(w.own.list()).toHaveLength(4);
    w.at(1000 + 32_999);
    w.own.list();
    expect(w.asked()).toBe(2);
    w.homey[5] = inHomey('n-dry', `${D}plug`, 'Dryer', 'plug:2');
    w.at(1000 + 33_000);
    w.own.list();
    expect(w.asked()).toBe(3);
    await w.own.look();
    expect(w.own.list().map(d => d.id)).toContain('n-dry');
    // The clock was set back: asked at once.
    w.at(5);
    w.own.list();
    expect(w.asked()).toBe(4);
  });

  it('the number of another kind of device is never taken', async () => {
    const w = world();
    // Just added, and panels with that name are there already.
    w.devices.battery!.push(paired('SN9', 'Attic'));
    w.homey[5] = inHomey('n-attic', `${D}pv`, 'Attic');
    await w.own.look();
    expect(w.own.list().map(d => d.id)).toEqual([
      'n-bat',
      'n-pv',
      'n-p1',
      'n-plug',
    ]);
    expect(w.own.battery('n-attic')).toBeNull();
  });

  it('one question at a time, and no answer is no error for who asks', async () => {
    const w = world();
    w.fails(true);
    await Promise.all([w.own.look(), w.own.look()]);
    expect(w.asked()).toBe(1);
    expect(w.errors).toHaveLength(1);
    expect(w.own.known()).toBe(false);
    w.fails(false);
    await w.own.look();
    // What was known stays when Homey does not answer later.
    w.fails(true);
    await w.own.look();
    expect(w.own.list()).toHaveLength(4);
  });

  it('a driver that is not there yet has no devices', async () => {
    const w = world();
    delete w.devices.pv;
    delete w.devices.battery;
    await w.own.look();
    expect(w.own.list().map(d => d.kind)).toEqual(['p1meter', 'plug']);
    expect(w.own.batteries()).toEqual([]);
    delete w.devices.p1meter;
    expect(w.own.any()).toBe(true);
    delete w.devices.plug;
    expect(w.own.any()).toBe(false);
  });

  it('a device without an id has no code', async () => {
    const w = world();
    w.devices.battery = [paired(undefined, 'Shed')];
    w.homey[1] = inHomey('n-bat', `${D}battery`, 'Shed');
    await w.own.look();
    expect(w.own.list()[0]).toMatchObject({ id: 'n-bat', codes: [] });
  });
});

describe('a battery now', () => {
  const battery = (store: Record<string, unknown>): PairedBattery =>
    ({
      ...paired('SN1', 'Shed', store),
      getCapabilityValue: (id: string) =>
        ({ target_power_mode: null, target_power: 5 })[id],
    }) as unknown as PairedBattery;

  it('without an id the records have it under its name', () => {
    const b = { ...battery({}), getData: () => ({}) } as PairedBattery;
    const lastAnswerAt = '2027-03-15T10:00:00.000Z';
    const all = { [deviceDiagKey('Shed')]: { lastAnswerAt } };
    const { record } = batteryNow(b, { get: () => all });
    expect(record?.lastAnswerAt).toBe(lastAnswerAt);
  });

  it('its tile, its last answer, and when it was added', () => {
    const key = deviceDiagKey('SN1');
    const record = { lastAnswerAt: '2027-03-15T10:00:00.000Z' };
    const get = (all: unknown) => ({
      get: (k: string) => (k === 'diagControlWatch' ? all : null),
    });
    const b = battery({ [ADDED_AT]: 12 });
    const is = batteryNow(b, get({ [key]: record, other: {} }));
    expect(is.tile).toEqual({ mode: null, watts: 5 });
    expect(is.record?.lastAnswerAt).toBe(record.lastAnswerAt);
    expect(is.addedMs).toBe(12);
    expect(batteryNow(b, get({ other: {} })).record).toBeNull();
    expect(batteryNow(b, get(null)).record).toBeNull();
    expect(batteryNow(battery({}), get(null)).addedMs).toBeNull();
    expect(batteryNow(battery({ addedMs: 'x' }), get(null)).addedMs).toBeNull();
  });
});
