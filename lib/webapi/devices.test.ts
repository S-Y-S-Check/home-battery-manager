import { describe, expect, it } from 'vitest';
import {
  deviceOptions,
  isHiddenCapability,
  parseDevice,
  parseDevices,
  parseZones,
  signalKind,
  zonePath,
} from './devices';

// Shaped like the Web API answer (fields as on the owner's Homey, 30-11-2026).
const P1 = {
  id: '55555555-5555-4555-8555-555555555555',
  name: 'P1-meter',
  zone: 'gang',
  class: 'sensor',
  driverId: 'homey:app:com.homewizard:energy',
  available: true,
  capabilitiesObj: {
    measure_power: {
      type: 'number',
      title: 'Huidig vermogen',
      units: 'W',
      value: 479,
      getable: true,
    },
    'meter_power.consumed': {
      type: 'number',
      title: 'Som gebruik',
      units: 'kWh',
      value: 26688.611,
      getable: true,
    },
    wifi_quality: {
      type: 'string',
      title: 'WiFi Status',
      value: 'Excellent / Strong',
      getable: true,
    },
    alarm_connectivity: {
      type: 'boolean',
      title: 'Verbindingswaarschuwing',
      value: false,
      getable: true,
    },
    identify: {
      type: 'boolean',
      title: 'Identificeren',
      getable: false,
      value: null,
    },
  },
};

const PHONE = {
  id: '971e9dfd-7aa9-4b20-acb5-4d182946f614',
  name: 'Iphone',
  zone: 'home',
  class: 'other',
  capabilitiesObj: {
    measure_latitude: {
      type: 'number',
      title: 'Lat',
      value: 52.7,
      getable: true,
    },
    measure_longitude: {
      type: 'number',
      title: 'Lon',
      value: 5.8,
      getable: true,
    },
    measure_distance_meters: {
      type: 'number',
      title: 'Afstand',
      value: 8,
      getable: true,
    },
    measure_battery: {
      type: 'number',
      title: 'Batterij',
      units: '%',
      value: 96,
      getable: true,
    },
  },
};

const BATTERY = {
  id: '66666666-6666-4666-8666-666666666666',
  name: 'S2400',
  zone: 'garage',
  class: 'battery',
  capabilitiesObj: {
    measure_battery: {
      type: 'number',
      title: 'Batterij',
      units: '%',
      value: 29,
    },
    target_power_mode: { type: 'string', title: 'Modus', value: 'homey' },
    'button.reset_meters': { type: 'boolean', title: 'Reset', getable: false },
  },
};

const zones = parseZones({
  home: { id: 'home', name: 'Home', parent: null },
  gang: { id: 'gang', name: 'Gang', parent: 'bg' },
  bg: { id: 'bg', name: 'Begane grond', parent: 'home' },
  garage: { id: 'garage', name: 'Garage', parent: 'home' },
});

describe('parseDevice', () => {
  it('keeps id, name, zone, class and capability values', () => {
    const d = parseDevice(P1);
    expect(d?.name).toBe('P1-meter');
    expect(d?.zoneId).toBe('gang');
    expect(d?.available).toBe(true);
    expect(d?.capabilities.measure_power).toMatchObject({
      type: 'number',
      units: 'W',
      value: 479,
      getable: true,
    });
    expect(d?.capabilities.identify?.getable).toBe(false);
  });

  it('accepts translated titles and rejects things that are not devices', () => {
    const d = parseDevice({
      id: 'x',
      name: 'X',
      capabilitiesObj: { a: { type: 'number', title: { en: 'A', nl: 'Aa' } } },
    });
    expect(d?.capabilities.a?.title).toBe('Aa');
    expect(parseDevice(null)).toBeNull();
    expect(parseDevice({ name: 'no id' })).toBeNull();
    expect(parseDevices({ a: P1, b: 'junk' })).toHaveLength(1);
    expect(parseDevices([P1, PHONE])).toHaveLength(2);
  });

  it('treats a device without "available" as available', () => {
    expect(parseDevice({ id: 'x' })?.available).toBe(true);
    expect(parseDevice({ id: 'x', available: false })?.available).toBe(false);
  });

  // 0.4.29: Athom names energyObj, but not what is in it.
  it('0.7.2: knows a meter of the whole house by what its app declares', () => {
    const of = (more: object) => parseDevice({ ...P1, ...more })?.wholeHome;
    expect(of({ energy: { cumulative: true } })).toBe(true);
    expect(of({ energyObj: { cumulative: true } })).toBe(true);
    for (const energy of [undefined, null, {}, { cumulative: 'yes' }, []]) {
      expect(of({ energy, energyObj: energy })).toBeUndefined();
    }
  });

  it('of a light without a meter: what Homey itself says it draws', () => {
    const light = (more: object, caps: object = {}) =>
      parseDevice({
        id: 'x',
        class: 'light',
        capabilitiesObj: { onoff: { type: 'boolean' }, ...caps },
        ...more,
      })!;
    const full = light({ energyObj: { W: 4.2, batteries: null } });
    expect(full.energyW).toBe(4.2);
    expect(full.energyKeys).toEqual(['W', 'batteries']);
    for (const W of [null, '4', NaN, -1, undefined]) {
      expect(light({ energyObj: { W } }).energyW).toBeUndefined();
    }
    expect(light({ energyObj: null }).energyKeys).toBeUndefined();
    // Not of a lamp that measures, nor of another device.
    const meter = { measure_power: { type: 'number', value: 4 } };
    expect(light({ energyObj: { W: 4 } }, meter).energyW).toBeUndefined();
    const plug = light({ class: 'socket', energyObj: { W: 4 } });
    expect(plug).not.toHaveProperty('energyW');
    expect(plug).not.toHaveProperty('virtualClass');
    const asLight = { class: 'socket', virtualClass: 'light' };
    expect(light({ ...asLight, energyObj: { W: 4 } })).toMatchObject({
      virtualClass: 'light',
      energyW: 4,
    });
  });

  // 0.4.29: the settings of a device can hold passwords and keys.
  it('of the settings only the three energy ones of a lamp, nothing else', () => {
    const settings = {
      energy_value_on: 16.5,
      energy_value_off: 0.4,
      energy_exclude: false,
      energy_value_constant: 77.7,
      password: 'geheim-1',
      api_key: 'geheim-2',
      ip: 'geheim-3',
      nested: { energy_value_on: 'geheim-4' },
    };
    const light = (more: object) =>
      parseDevice({
        id: 'x',
        name: 'X',
        class: 'light',
        capabilitiesObj: { onoff: { type: 'boolean', value: true } },
        ...more,
      })!;
    const bare = light({});
    const read = light({ settings });
    expect(read).toEqual({ ...bare, energyOnW: 16.5, energyOffW: 0.4 });
    expect(JSON.stringify(read)).not.toMatch(/geheim|77\.7|password|settings/);
    const set = (s: unknown) => light({ settings: s });
    expect(set({ energy_exclude: true })).toEqual({
      ...bare,
      energyExcluded: true,
    });
    // Only numbers from 0 to 2000, and no settings at all is fine.
    for (const v of ['16.5', null, NaN, Infinity, -1, 2001, {}, undefined]) {
      expect(
        set({ energy_value_on: v, energy_value_off: v, energy_exclude: 'yes' })
      ).toEqual(bare);
    }
    for (const s of [null, undefined, 'x', [16.5], 5]) {
      expect(set(s)).toEqual(bare);
    }
    // Not of another device, nor of a lamp that measures.
    const plug = light({ class: 'socket', settings });
    expect(plug).toEqual({ ...bare, className: 'socket' });
    const meter = light({
      settings,
      capabilitiesObj: { measure_power: { type: 'number', value: 4 } },
    });
    expect(meter).not.toHaveProperty('energyOnW');
    // Beside what Homey estimates itself.
    expect(light({ settings, energyObj: { W: 4 } })).toMatchObject({
      energyW: 4,
      energyKeys: ['W'],
      energyOnW: 16.5,
    });
  });

  // The scripts read lastUpdated with new Date(); the app does too now.
  it('reads lastUpdated as epoch milliseconds, seconds, a string or a Date', () => {
    const iso = '2026-12-10T13:21:46.000Z';
    const ms = Date.parse(iso);
    const at = (lastUpdated: unknown): string | null | undefined =>
      parseDevice({ id: 'x', capabilitiesObj: { a: { lastUpdated } } })
        ?.capabilities.a?.lastUpdated;
    expect(at(ms)).toBe(iso);
    expect(at(ms / 1000)).toBe(iso);
    expect(at(String(ms))).toBe(iso);
    expect(at(iso)).toBe(iso);
    expect(at('2026-12-10T14:21:46+01:00')).toBe(iso);
    expect(at(new Date(ms))).toBe(iso);
    for (const bad of [undefined, null, '', 'gisteren', 0, -5, NaN, {}]) {
      expect(at(bad)).toBeNull();
    }
  });
});

describe('signal kinds', () => {
  it('tells counters from gauges by id and unit', () => {
    expect(signalKind('meter_power.consumed', 'number', 'kWh')).toBe('counter');
    expect(signalKind('meter_gas', 'number', 'm³')).toBe('counter');
    expect(signalKind('meter_price_h0', 'number', '€/kWh')).toBe('gauge');
    expect(signalKind('measure_power', 'number', 'W')).toBe('gauge');
    expect(signalKind('onoff', 'boolean', null)).toBe('bool');
    expect(signalKind('wifi_quality', 'string', null)).toBe('text');
    expect(signalKind('x', 'other', null)).toBeNull();
  });

  it('does not take a forecast in kWh for a counter (0.4.28)', () => {
    for (const id of ['this_day', 'tomorrow', 'h0']) {
      expect(signalKind(`meter_kwh_forecast.${id}`, 'number', 'kWh')).toBe(
        'gauge'
      );
    }
  });

  it('hides location, buttons and links', () => {
    expect(isHiddenCapability('measure_latitude')).toBe(true);
    expect(isHiddenCapability('measure_distance_meters')).toBe(true);
    expect(isHiddenCapability('button.reset_meters')).toBe(true);
    expect(isHiddenCapability('artwork_url_local')).toBe(true);
    expect(isHiddenCapability('measure_power')).toBe(false);
  });
});

describe('deviceOptions', () => {
  it('offers readable capabilities, grouped by zone, with suggestions', () => {
    const options = deviceOptions(parseDevices([P1, PHONE, BATTERY]), zones);
    expect(options.map(o => `${o.zone} | ${o.name}`)).toEqual([
      'Home | Iphone',
      'Home > Begane grond > Gang | P1-meter',
      'Home > Garage | S2400',
    ]);
    const p1 = options[1];
    expect(p1?.capabilities.map(c => c.id)).toEqual([
      'alarm_connectivity',
      'measure_power',
      'meter_power.consumed',
      'wifi_quality',
    ]);
    expect(p1?.capabilities.filter(c => c.suggested).map(c => c.id)).toEqual([
      'measure_power',
      'meter_power.consumed',
    ]);
    // The phone keeps its battery level, never its position.
    expect(options[0]?.capabilities.map(c => c.id)).toEqual([
      'measure_battery',
    ]);
    expect(options[0]?.capabilities[0]?.suggested).toBe(false);
    // A battery device's charge is suggested.
    expect(
      options[2]?.capabilities.find(c => c.id === 'measure_battery')?.suggested
    ).toBe(true);
    // The filter: the phone hides by default, the P1 shows only its
    // power values, the battery everything it offers.
    expect(options.map(o => o.useful)).toEqual([false, true, true]);
    expect(p1?.capabilities.filter(c => c.useful).map(c => c.id)).toEqual([
      'measure_power',
      'meter_power.consumed',
    ]);
    expect(options[2]?.capabilities.every(c => c.useful)).toBe(true);
  });

  it('0.4.27: says what the app does with a value, when it can tell', () => {
    const parsed = parseDevices([P1, BATTERY]);
    const without = deviceOptions(parsed, zones);
    expect(without.flatMap(o => o.capabilities).some(c => 'use' in c)).toBe(
      false
    );
    const p1 = deviceOptions(parsed, zones, (_d, cap) =>
      cap === 'measure_power' ? 'house' : 'none'
    ).find(o => o.name === 'P1-meter');
    const of = (id: string) => p1?.capabilities.find(c => c.id === id);
    expect(of('measure_power')).toMatchObject({
      use: 'house',
      suggested: true,
    });
    // Not proposed and advised against at the same time.
    expect(of('meter_power.consumed')).toMatchObject({
      use: 'none',
      suggested: false,
    });
  });

  it('builds zone paths and survives a loop', () => {
    expect(zonePath(zones, 'gang')).toBe('Home > Begane grond > Gang');
    const loop = parseZones([
      { id: 'a', name: 'A', parent: 'b' },
      { id: 'b', name: 'B', parent: 'a' },
    ]);
    expect(zonePath(loop, 'a')).toBe('B > A');
    expect(zonePath(zones, null)).toBe('');
  });
});
