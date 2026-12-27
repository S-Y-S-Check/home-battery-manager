import { describe, expect, it } from 'vitest';
import {
  batteryListAction,
  describeDeviceTypes,
  isStorageType,
  pairedMeterSerials,
  parseDeviceType,
  STORAGE_TYPES,
  type PairedMeterLike,
} from './identify';

function meter(data: unknown, store: unknown = {}): PairedMeterLike {
  return {
    getName: () => 'P1-meter',
    getData: () => data,
    getStore: () => store,
    getSettings: () => ({}),
  };
}

describe('parseDeviceType', () => {
  it('reads s_type as a TXT string or a number', () => {
    expect(parseDeviceType({ s_type: '85' })).toBe(85);
    expect(parseDeviceType({ s_type: ' 300 ' })).toBe(300);
    expect(parseDeviceType({ s_type: 131 })).toBe(131);
  });

  it('is null when absent or not a whole number', () => {
    for (const txt of [
      {},
      { s_type: '' },
      { s_type: 'meter' },
      { s_type: '8.5' },
      { s_type: -1 },
      { s_type: 1.5 },
      { s_type: null },
      null,
      'text',
    ]) {
      expect(parseDeviceType(txt)).toBeNull();
    }
  });
});

describe('isStorageType', () => {
  it('knows the five battery types of Sunpura’s own integration', () => {
    expect([...STORAGE_TYPES]).toEqual([85, 90, 99, 131, 174]);
    for (const t of STORAGE_TYPES) expect(isStorageType(t)).toBe(true);
    expect(isStorageType(50)).toBe(false);
    expect(isStorageType(null)).toBe(false);
  });
});

describe('describeDeviceTypes', () => {
  it('lists each type once, sorted, with "none" for entries without one', () => {
    expect(describeDeviceTypes([131, null, 50, 131, null])).toBe(
      '50, 131, none'
    );
    expect(describeDeviceTypes([])).toBe('no devices');
  });
});

describe('pairedMeterSerials', () => {
  it('collects the id and the stored serial of every paired meter', () => {
    const serials = pairedMeterSerials([
      meter({ id: 'MDNS-SN' }, { serial: 'MDNS-SN' }),
      meter({ id: 'p1-192.168.1.20' }, { serial: 'PAGE-SN' }),
      meter({ id: '' }, { serial: null }),
      meter(null, null),
    ]);
    expect([...serials].sort()).toEqual([
      'MDNS-SN',
      'PAGE-SN',
      'p1-192.168.1.20',
    ]);
  });
});

describe('batteryListAction', () => {
  const none = new Set<string>();

  it('offers a battery type or an entry without a type, as before', () => {
    for (const deviceType of [85, 90, 99, 131, 174, null]) {
      expect(batteryListAction({ serial: 'X', deviceType }, none)).toBe(
        'offer'
      );
    }
  });

  it('probes any other type before offering it', () => {
    expect(batteryListAction({ serial: 'X', deviceType: 50 }, none)).toBe(
      'probe'
    );
  });

  it('0.5.1: hides a known P1 meter (197) or Smart Socket (58) type without probing', () => {
    for (const deviceType of [197, 58]) {
      expect(batteryListAction({ serial: 'X', deviceType }, none)).toBe('hide');
      expect(batteryListAction({ serial: null, deviceType }, none)).toBe(
        'hide'
      );
    }
  });

  it('hides an entry already paired as a P1 meter, whatever its type', () => {
    const meters = new Set(['MDNS-SN']);
    for (const deviceType of [85, null, 50]) {
      expect(batteryListAction({ serial: 'MDNS-SN', deviceType }, meters)).toBe(
        'hide'
      );
    }
    expect(batteryListAction({ serial: null, deviceType: 85 }, meters)).toBe(
      'offer'
    );
  });
});
