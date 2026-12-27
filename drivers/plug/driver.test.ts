import { describe, expect, it } from 'vitest';
import type { PlugReading } from '../../lib/protocol/plugs';
import {
  PLUG_DEVICE_NAME,
  PLUG_ID_PREFIX,
  buildPlugPairDevice,
  findExistingPlug,
  plugLabel,
  plugOptions,
  parsePlugSelection,
  shortHash,
  type PairedPlugDeviceLike,
  type PlugLabelTexts,
} from './driver-pairing';

function reading(devAddr: number, over: Partial<PlugReading> = {}) {
  return {
    devAddr,
    snHash: `hash${devAddr}`,
    on: true,
    powerW: 35,
    stale: false,
    dataAgeMs: 1000,
    raw: {
      activePower: null,
      voltage: null,
      current: null,
      energy: null,
      ratedPowerW: null,
      interconnect: null,
      thirdParty: null,
      fansDevType: null,
    },
    ...over,
  } satisfies PlugReading;
}

function paired(
  name: string,
  store: unknown,
  data: unknown = {}
): PairedPlugDeviceLike {
  return { getName: () => name, getStore: () => store, getData: () => data };
}

const NL: PlugLabelTexts = {
  plug: 'Stekker',
  now: 'nu',
  on: 'aan',
  off: 'uit',
  added: 'al toegevoegd als “{name}”',
};

describe('shortHash', () => {
  it('is 12 hex characters, stable and without the input', () => {
    const hash = shortHash('SERIAL123456');
    expect(hash).toMatch(/^[0-9a-f]{12}$/);
    expect(shortHash('SERIAL123456')).toBe(hash);
    expect(hash).not.toContain('SERIAL');
  });
});

describe('parsePlugSelection', () => {
  it('reads battery id and DevAddr', () => {
    expect(parsePlugSelection({ id: 'bat-1', devAddr: 101 })).toEqual({
      batteryId: 'bat-1',
      devAddr: 101,
    });
  });

  it('accepts the DevAddr as text, as a select gives it', () => {
    expect(parsePlugSelection({ id: 'bat-1', devAddr: '101' })).toEqual({
      batteryId: 'bat-1',
      devAddr: 101,
    });
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['no battery', { devAddr: 101 }],
    ['an empty battery', { id: '', devAddr: 101 }],
    ['no plug', { id: 'bat-1' }],
    ['an empty plug', { id: 'bat-1', devAddr: '' }],
    ['a negative plug', { id: 'bat-1', devAddr: -1 }],
    ['a fraction', { id: 'bat-1', devAddr: 1.5 }],
    ['a word', { id: 'bat-1', devAddr: 'plug' }],
  ])('refuses %s', (_label, data) => {
    expect(() => parsePlugSelection(data)).toThrow();
  });
});

describe('findExistingPlug', () => {
  const devices = [
    paired('Lamp keuken', { batteryDeviceId: 'bat-1', devAddr: 101 }),
    paired('Wasmachine', { batteryDeviceId: 'bat-2', devAddr: 111 }),
  ];

  it('finds the device for this battery and DevAddr', () => {
    expect(findExistingPlug(devices, 'bat-1', 101)).toBe('Lamp keuken');
    expect(findExistingPlug(devices, 'bat-2', 111)).toBe('Wasmachine');
  });

  it('does not mix batteries or addresses', () => {
    expect(findExistingPlug(devices, 'bat-2', 101)).toBeNull();
    expect(findExistingPlug(devices, 'bat-1', 111)).toBeNull();
  });

  it('skips devices with a store it cannot read', () => {
    expect(
      findExistingPlug(
        [paired('x', null), paired('y', 'text'), paired('z', {})],
        'bat-1',
        101
      )
    ).toBeNull();
  });
});

describe('plugOptions', () => {
  it('numbers the plugs in DevAddr order and marks those already added', () => {
    const options = plugOptions(
      [reading(101), reading(120, { on: false, powerW: 0 })],
      [paired('Lamp keuken', { batteryDeviceId: 'bat-1', devAddr: 120 })],
      'bat-1'
    );
    expect(options).toEqual([
      { devAddr: 101, number: 1, powerW: 35, on: true, addedAs: null },
      {
        devAddr: 120,
        number: 2,
        powerW: 0,
        on: false,
        addedAs: 'Lamp keuken',
      },
    ]);
  });

  it('is empty without plugs', () => {
    expect(plugOptions([], [], 'bat-1')).toEqual([]);
    expect(plugOptions(undefined, [], 'bat-1')).toEqual([]);
  });
});

describe('plugLabel', () => {
  it('says which plug, its power and whether it is on', () => {
    expect(
      plugLabel(
        { devAddr: 101, number: 1, powerW: 35, on: true, addedAs: null },
        NL
      )
    ).toBe('Stekker 1 · nu 35 W · aan');
  });

  it('a power from a thousand has the sign of the language', () => {
    const heater = { number: 1, powerW: 1503.6, on: null, addedAs: null };
    expect(plugLabel(heater, NL)).toBe('Stekker 1 · nu 1.504 W');
    expect(plugLabel(heater, { ...NL, lang: 'en' })).toContain(' 1,504 W');
  });

  it('says off, and leaves out what is unknown', () => {
    expect(
      plugLabel(
        { devAddr: 101, number: 2, powerW: null, on: false, addedAs: null },
        NL
      )
    ).toBe('Stekker 2 · uit');
    expect(
      plugLabel(
        { devAddr: 101, number: 3, powerW: 0.44, on: null, addedAs: null },
        NL
      )
    ).toBe('Stekker 3 · nu 0 W');
  });

  it('names the device a plug was already added as', () => {
    expect(
      plugLabel(
        { devAddr: 101, number: 1, powerW: 5, on: true, addedAs: 'Lamp' },
        NL
      )
    ).toBe('Stekker 1 · al toegevoegd als “Lamp”');
    expect(
      plugLabel(
        { devAddr: 101, number: 1, powerW: 5, on: true, addedAs: 'Lamp $&' },
        NL
      )
    ).toBe('Stekker 1 · al toegevoegd als “Lamp $&”');
  });

  it('never shows the DevAddr or a serial', () => {
    const label = plugLabel(
      { devAddr: 101, number: 1, powerW: 5, on: true, addedAs: null },
      NL
    );
    expect(label).not.toContain('101');
  });
});

describe('buildPlugPairDevice', () => {
  const battery = { id: 'BATTERYSERIAL1', name: 'Thuisaccu' };

  it('keys the device by battery and DevAddr without the battery serial', () => {
    const device = buildPlugPairDevice({
      battery,
      plug: reading(101),
      number: 1,
      count: 1,
      batteryCount: 1,
    });
    expect(device).toEqual({
      name: 'Smart Socket',
      data: { id: `${PLUG_ID_PREFIX}${shortHash('BATTERYSERIAL1')}:101` },
      store: {
        batteryDeviceId: 'BATTERYSERIAL1',
        devAddr: 101,
        plugSnHash: 'hash101',
      },
    });
    expect(device.data.id).not.toContain('BATTERYSERIAL1');
    expect(device.name).not.toContain('hash101');
  });

  // 0.5.1: the owner's wish, the product's own name in both languages.
  it('is named after the product, the same in every language', () => {
    expect(PLUG_DEVICE_NAME).toBe('Smart Socket');
  });

  it('numbers the name when the battery has several plugs', () => {
    const device = buildPlugPairDevice({
      battery,
      plug: reading(120),
      number: 2,
      count: 3,
      batteryCount: 1,
    });
    expect(device.name).toBe('Smart Socket 2');
  });

  it('puts the battery name in front only when there are several batteries', () => {
    const one = buildPlugPairDevice({
      battery,
      plug: reading(101),
      number: 1,
      count: 1,
      batteryCount: 1,
    });
    const two = buildPlugPairDevice({
      battery,
      plug: reading(101),
      number: 1,
      count: 1,
      batteryCount: 2,
    });
    expect(one.name).toBe('Smart Socket');
    expect(two.name).toBe('Thuisaccu Smart Socket');
  });

  // Review fix: the battery driver names a discovered battery "Home battery
  // <serial>", and its data id is that serial.
  it('keeps the battery serial out of the name of a default-named battery', () => {
    const device = buildPlugPairDevice({
      battery: { id: 'BATTERYSERIAL1', name: 'Home battery BATTERYSERIAL1' },
      plug: reading(101),
      number: 2,
      count: 2,
      batteryCount: 2,
    });
    expect(device.name).toBe('Home battery Smart Socket 2');
    expect(device.name).not.toContain('BATTERYSERIAL1');
  });

  it('falls back to the product name when the battery name was only the serial', () => {
    const device = buildPlugPairDevice({
      battery: { id: 'BATTERYSERIAL1', name: ' batteryserial1 ' },
      plug: reading(101),
      number: 1,
      count: 1,
      batteryCount: 3,
    });
    expect(device.name).toBe('Smart Socket');
  });

  it('stores a null hash when the plug sent no serial', () => {
    const device = buildPlugPairDevice({
      battery,
      plug: reading(101, { snHash: null }),
      number: 1,
      count: 1,
      batteryCount: 1,
    });
    expect(device.store.plugSnHash).toBeNull();
  });

  it('gives two plugs of one battery, and one plug of two batteries, different ids', () => {
    const a = buildPlugPairDevice({
      battery,
      plug: reading(101),
      number: 1,
      count: 2,
      batteryCount: 2,
    });
    const b = buildPlugPairDevice({
      battery,
      plug: reading(111),
      number: 2,
      count: 2,
      batteryCount: 2,
    });
    const c = buildPlugPairDevice({
      battery: { id: 'OTHER', name: 'Thuisaccu' },
      plug: reading(101),
      number: 1,
      count: 1,
      batteryCount: 2,
    });
    expect(new Set([a.data.id, b.data.id, c.data.id]).size).toBe(3);
  });
});
