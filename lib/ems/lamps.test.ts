import { describe, expect, it } from 'vitest';
import type { Selection } from '../recorder/selection';
import { parseDevice, type DeviceSnapshot } from '../webapi/devices';
import {
  capEstimates,
  countedLamps,
  isLamp,
  LAMP_CAP,
  LampReader,
  lampPower,
  lampsView,
  readLampSettings,
} from './lamps';

function lamp(
  id: string,
  caps: Record<string, unknown>,
  more: Record<string, unknown> = {}
): DeviceSnapshot {
  return parseDevice({
    id,
    name: `Lamp ${id}`,
    class: 'light',
    capabilitiesObj: Object.fromEntries(
      Object.entries(caps).map(([k, value]) => [
        k,
        { type: typeof value, title: k, value },
      ])
    ),
    ...more,
  })!;
}

describe('lamps without a meter: which and how much (0.4.29)', () => {
  it('a light with a switch and no power reading', () => {
    expect(isLamp(lamp('a', { onoff: true, dim: 1 }))).toBe(true);
    expect(
      isLamp(
        lamp('b', { onoff: true }, { class: 'socket', virtualClass: 'light' })
      )
    ).toBe(true);
    expect(isLamp(lamp('c', { onoff: true }, { class: 'socket' }))).toBe(false);
    expect(isLamp(lamp('d', { onoff: true, measure_power: 4 }))).toBe(false);
    expect(isLamp(lamp('e', { onoff: true, 'measure_power.l1': 4 }))).toBe(
      false
    );
    expect(isLamp(lamp('f', { dim: 1 }))).toBe(false);
  });

  it('counts the watts times the brightness while it is on', () => {
    expect(lampPower(lamp('a', { onoff: true, dim: 0.5 }), 9)).toBe(4.5);
    expect(lampPower(lamp('a', { onoff: true }), 9)).toBe(9);
    expect(lampPower(lamp('a', { onoff: false, dim: 1 }), 9)).toBe(0);
    expect(lampPower(lamp('a', { onoff: true, dim: 1.2 }), 9)).toBe(9);
    // Not known: no estimate.
    expect(lampPower(lamp('a', { onoff: null }), 9)).toBeNull();
    const away = lamp('a', { onoff: true }, { available: false });
    expect(lampPower(away, 9)).toBeNull();
  });

  it('with what it draws while off, as Homey counts it', () => {
    const at = (caps: Record<string, unknown>, off?: number) =>
      lampPower(lamp('a', caps), 16.5, off);
    // A lamp of the owner on 16-12: Homey said 10,704 W.
    expect(at({ onoff: true, dim: 0.64 }, 0.4)).toBe(10.7);
    expect(at({ onoff: true }, 0.4)).toBe(16.5);
    expect(at({ onoff: true, dim: 0 }, 0.4)).toBe(0.4);
    expect(at({ onoff: false, dim: 0.64 }, 0.4)).toBe(0.4);
    expect(at({ onoff: false }, 0.25)).toBe(0.25);
    expect(at({ onoff: false })).toBe(0);
    expect(at({ onoff: null }, 0.4)).toBeNull();
    expect(at({ onoff: false }, -3)).toBe(0);
    const away = lamp('a', { onoff: false }, { available: false });
    expect(lampPower(away, 9, 0.4)).toBeNull();
  });

  it('reads the setting, without what is not well-formed', () => {
    expect(readLampSettings(undefined)).toEqual({ devices: {} });
    expect(readLampSettings('x')).toEqual({ devices: {} });
    expect(
      readLampSettings({
        devices: {
          a: { w: 6 },
          b: { w: 6, parent: 'plug' },
          c: { w: 0 },
          d: { w: '6' },
          e: { w: 5000 },
          f: { parent: 'f' },
          'no good': { w: 6 },
          g: null,
        },
      })
    ).toEqual({ devices: { a: { w: 6 }, b: { w: 6, parent: 'plug' } } });
    // The W while off: 0 to 20, and only beside the W at full brightness.
    expect(
      readLampSettings({
        devices: {
          a: { w: 6, off: 0.4 },
          b: { w: 6, off: 20.5 },
          c: { w: 6, off: 0 },
          d: { w: 6, off: '1' },
          e: { off: 1 },
          f: { off: 1, parent: 'plug' },
        },
      }).devices
    ).toEqual({
      a: { w: 6, off: 0.4 },
      b: { w: 6 },
      c: { w: 6 },
      d: { w: 6 },
      f: { parent: 'plug' },
    });
  });

  it('lists the lamps by name, with what Homey itself says', () => {
    const v = lampsView([
      lamp('2', { onoff: true }, { energyObj: { W: 4.2, batteries: null } }),
      lamp('1', { onoff: true }, { energyObj: { approximated: true } }),
      lamp('3', { onoff: true, measure_power: 5 }),
    ]);
    expect(v).toEqual({
      list: [
        { id: '1', name: 'Lamp 1', homeyW: null },
        { id: '2', name: 'Lamp 2', homeyW: 4.2 },
      ],
      energyKeys: ['W', 'approximated', 'batteries'],
      bothSet: 0,
    });
  });

  it('offers what the user filled in at the lamp in Homey', () => {
    const set = (id: string, on: unknown, off: unknown, out = false) =>
      lamp(
        id,
        { onoff: true },
        {
          settings: {
            energy_value_on: on,
            energy_value_off: off,
            energy_exclude: out,
          },
        }
      );
    const v = lampsView([
      set('1', 4.5, 0.5),
      set('2', 16.5, undefined),
      set('3', 1200, 1),
      set('4', 0, 0),
      set('5', 8, 45),
      set('6', 4.5, 0.5, true),
      lamp('7', { onoff: true }),
    ]);
    expect(v.list.map(l => [l.id, l.homeySet, l.excluded])).toEqual([
      ['1', { w: 4.5, off: 0.5 }, undefined],
      ['2', { w: 16.5 }, undefined],
      ['3', undefined, undefined],
      ['4', undefined, undefined],
      ['5', { w: 8 }, undefined],
      ['6', undefined, true],
      ['7', undefined, undefined],
    ]);
    expect(v.bothSet).toBe(5);
    expect(v.list[6]).toEqual({ id: '7', name: 'Lamp 7', homeyW: null });
  });

  it('only lamps with a number that are not behind a plug count', () => {
    const signal = (id: number, deviceId: string, capability: string) => ({
      id,
      deviceId,
      capability,
      deviceName: deviceId,
    });
    expect(
      countedLamps(
        [
          signal(1, 'a', LAMP_CAP),
          signal(2, 'a', 'onoff'),
          signal(3, 'b', LAMP_CAP),
          signal(4, 'c', LAMP_CAP),
        ],
        { devices: { a: { w: 6 }, b: { w: 6, parent: 'plug' } } }
      )
    ).toEqual([{ id: 'a', name: 'a', signalId: 1 }]);
  });
});

describe('an estimate never takes more than the rest', () => {
  it('per quarter, shared by the lamps', () => {
    const two = [
      [10, 10],
      [5, 5],
    ];
    expect(capEstimates([100, 100], [[80, 92.5]], two)).toEqual([
      [10, 5],
      [5, 2.5],
    ]);
    // Nothing left, or the house is not known: no estimate.
    expect(capEstimates([100, null], [[120, 0]], [[10, 10]])).toEqual([
      [0, null],
    ]);
    // A lamp that is off in a quarter without room stays 0.
    expect(capEstimates([100], [[120]], [[0]])).toEqual([[0]]);
    expect(capEstimates([100], [], [[null]])).toEqual([[null]]);
    expect(capEstimates([100], [[50]], [])).toEqual([]);
  });

  it('and over the day, when a late plug made a quarter negative', () => {
    // The plugs leave 40 + 40 − 60 = 20 W: the lamp may not take 60.
    const [l] = capEstimates([100, 100, 100], [[60, 60, 160]], [[30, 30, 0]]);
    expect(l!.reduce<number>((s, x) => s + x!, 0)).toBeCloseTo(20, 9);
    expect(capEstimates([100, 100], [[60, 190]], [[30, 30]])[0]).toEqual([
      0, 0,
    ]);
  });
});

describe('the recorder takes the lamps along', () => {
  const chosen: Selection = {
    devices: {
      p1: { name: 'P1', caps: ['measure_power'] },
      b: { name: 'B', caps: ['onoff'] },
    },
  };
  const setting = {
    devices: {
      a: { w: 6 },
      b: { w: 10 },
      c: { w: 10, parent: 'plug' },
      d: { parent: 'plug' },
    },
  };

  it('next to what is ticked, only with a number', () => {
    const r = new LampReader();
    expect(r.selection(chosen, setting).devices).toEqual({
      p1: { name: 'P1', caps: ['measure_power'] },
      a: { name: 'a', caps: [LAMP_CAP] },
      b: { name: 'B', caps: ['onoff', LAMP_CAP] },
    });
    // The choice itself is left alone.
    expect(chosen.devices.b!.caps).toEqual(['onoff']);
    expect(r.selection(chosen, undefined)).toEqual(chosen);
  });

  it('works the watts out, and leaves other devices as they are', () => {
    const r = new LampReader();
    r.selection(chosen, setting);
    const read = lamp('a', { onoff: true, dim: 0.25 });
    expect(r.device('a', read)!.capabilities[LAMP_CAP]).toMatchObject({
      type: 'number',
      units: 'W',
      value: 1.5,
      getable: true,
    });
    r.selection(chosen, { devices: { a: { w: 6, off: 0.4 } } });
    const dark = lamp('a', { onoff: false, dim: 0.25 });
    expect(r.device('a', dark)!.capabilities[LAMP_CAP]!.value).toBe(0.4);
    r.selection(chosen, setting);
    const p1 = lamp('p1', { measure_power: 4 }, { class: 'sensor' });
    expect(r.device('p1', p1)).toBe(p1);
    // It got a meter since: measured, no longer estimated.
    const measured = lamp('a', { onoff: true, measure_power: 4 });
    expect(r.device('a', measured)).toBe(measured);
  });

  it('a lamp that is gone from Homey is left out for an hour', () => {
    const r = new LampReader();
    r.selection(chosen, setting);
    expect(r.device('a', null)).toMatchObject({ available: false });
    // A ticked device that is gone is still an error for the recorder.
    expect(r.device('b', null)).toBeNull();
    for (let i = 0; i < 60; i++) {
      expect(r.selection(chosen, setting).devices.a).toBeUndefined();
    }
    expect(r.selection(chosen, setting).devices.a).toBeDefined();
  });
});
