import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { batteryListAction } from '../../lib/p1meter/identify';
import { serialHashes } from '../../lib/plug-direct/reading';
import {
  buildDirectPairDevice,
  findPlugAddress,
  foundPlugs,
  parseDirectSelection,
} from './direct-pairing';
import { findAddedPlug } from './driver-pairing';
import { plugReading } from '../../test/sim/plug-simulator';

const entry = (host: string, serial: string | null, deviceType = 58) => ({
  host,
  serial,
  deviceType,
});
const [HASH] = serialHashes('TESTPLUG01') as [string];

describe('foundPlugs', () => {
  it('takes only Smart Sockets with a serial at a home address, on port 80', () => {
    expect(
      foundPlugs([
        entry('192.168.1.10', 'BATTERY1', 85),
        entry('192.168.1.11', 'METER1', 197),
        entry('192.168.1.12', null),
        entry('8.8.8.8', 'FARAWAY1'),
        entry('plug.local', 'BYNAME1'),
        entry('192.168.1.20', 'TESTPLUG01'),
        entry('192.168.1.20', 'TESTPLUG01'),
      ])
    ).toEqual([
      {
        address: { host: '192.168.1.20', port: 80 },
        snHashes: serialHashes('TESTPLUG01'),
      },
    ]);
  });

  it('finds one plug by its serial, with the typed port', () => {
    const found = foundPlugs([
      entry('192.168.1.19', 'TESTPLUG09'),
      entry('192.168.1.20', 'testplug01'),
    ]);
    expect(findPlugAddress(found, ['x', HASH], 8080)).toEqual({
      host: '192.168.1.20',
      port: 8080,
    });
    expect(findPlugAddress(found, ['nobody'], 80)).toBeNull();
    expect(findPlugAddress(found, [HASH], 'x')).toBeNull();
  });
});

// The name a plug announces was not written down on 17-12, only its type.
describe('the mDNS search of the app', () => {
  interface Rule {
    field: string;
    match: { type: 'string' | 'regex'; value: string };
  }
  const { conditions } = JSON.parse(
    readFileSync('.homeycompose/discovery/sunpura_mdns.json', 'utf8')
  ) as { conditions: Rule[][] };
  /** As Homey does: all rules of one group, or those of another. */
  const matches = (record: Record<string, string>): boolean =>
    conditions.some(rules =>
      rules.every(({ field, match: { type, value } }) => {
        const got = record[field];
        if (got === undefined) return false;
        return type === 'string'
          ? got.toLowerCase() === value.toLowerCase()
          : new RegExp(value, 'i').test(got);
      })
    );

  it('sees a plug by its type, whatever its name', () => {
    const plug = { 'txt.s_type': '58', 'txt.s_sn': 'TESTPLUG01' };
    expect(matches({ name: 'Something', ...plug })).toBe(true);
    expect(
      matches({ name: 'SXD-mDNS-IF-X', 'txt.s_port': '8092', ...plug })
    ).toBe(true);
  });

  it('sees the battery as before, and nothing else', () => {
    expect(matches({ name: 'SXD-mDNS-IF-X', 'txt.s_port': '8080' })).toBe(true);
    expect(matches({ name: 'Printer', 'txt.s_port': '8080' })).toBe(false);
    expect(
      matches({ name: 'Other', 'txt.s_type': '85', 'txt.s_sn': 'A1' })
    ).toBe(false);
  });

  it('a plug never shows up as a battery', () => {
    expect(
      batteryListAction({ serial: 'TESTPLUG01', deviceType: 58 }, new Set())
    ).toBe('hide');
  });
});

describe('the device to add', () => {
  const reading = plugReading({ snHashes: [HASH, 'other-capitals'] });

  it('has no serial in it, and no switch', () => {
    const device = buildDirectPairDevice(
      reading,
      { host: '192.168.1.20', port: 80 },
      false
    );
    expect(JSON.stringify(device)).not.toContain('TESTPLUG');
    expect(device.settings).toEqual({
      route: 'direct',
      host: '',
      port: 80,
      switchable: false,
    });
    // Every way it may be written, for a battery that writes it otherwise.
    expect(device.store).toMatchObject({
      plugSnHash: HASH,
      plugSnHashes: [HASH, 'other-capitals'],
    });
  });
});

describe('parseDirectSelection', () => {
  it.each([
    [{ key: 'aa' }, { kind: 'found', key: 'aa' }],
    [
      { key: 'aa', host: '192.168.1.20', port: '81' },
      { kind: 'typed', address: { host: '192.168.1.20', port: 81 } },
    ],
    [{ host: 'example.com' }, { kind: 'bad_address' }],
    [{ host: ' ' }, { kind: 'none' }],
    [null, { kind: 'none' }],
  ])('%j', (data, expected) => {
    expect(parseDirectSelection(data)).toEqual(expected);
  });
});

describe('findAddedPlug: a plug of a battery that is already in Homey', () => {
  const device = (route: string | undefined, store: object) => ({
    getName: () => 'Lamp',
    getStore: () => store,
    getData: () => ({}),
    getSettings: () => (route === undefined ? {} : { route }),
  });
  const plug = { devAddr: 101, snHash: HASH };

  it('at the same place, or read directly', () => {
    const place = { batteryDeviceId: 'bat', devAddr: 101 };
    expect(findAddedPlug([device(undefined, place)], 'bat', plug)).toBe('Lamp');
    const direct = { plugSnHash: HASH };
    expect(findAddedPlug([device('direct', direct)], 'bat', plug)).toBe('Lamp');
  });

  it('also when the plug writes its serial in other capitals than the battery', () => {
    const [own, ...others] = serialHashes('testplug01');
    const direct = { plugSnHash: own, plugSnHashes: [own, ...others] };
    expect(own).not.toBe(HASH);
    expect(findAddedPlug([device('direct', direct)], 'bat', plug)).toBe('Lamp');
    expect(
      findAddedPlug([device('direct', { plugSnHash: own })], 'bat', plug)
    ).toBeNull();
  });

  it('not when it got another place at the battery: then as before 0.6.7', () => {
    const old = { batteryDeviceId: 'bat', devAddr: 99, plugSnHash: HASH };
    expect(findAddedPlug([device(undefined, old)], 'bat', plug)).toBeNull();
    expect(findAddedPlug([device('battery', old)], 'bat', plug)).toBeNull();
  });
});
