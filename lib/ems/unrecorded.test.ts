import { describe, expect, it } from 'vitest';
import type { DeviceSnapshot } from '../webapi/devices';
import type { ApplianceSettings } from './appliances';
import {
  freshView,
  isNeverPlug,
  plugTicked,
  unrecordedPlugs,
} from './unrecorded';

function dev(
  id: string,
  caps: string[],
  over: Partial<DeviceSnapshot> = {}
): DeviceSnapshot {
  return {
    id,
    name: id,
    zoneId: null,
    className: 'socket',
    driverId: 'homey:app:com.homewizard:energy_socket',
    available: true,
    capabilities: Object.fromEntries(
      caps.map(c => [
        c,
        {
          id: c,
          type: 'number' as const,
          title: c,
          units: 'W',
          value: 1,
          getable: true,
          lastUpdated: null,
        },
      ])
    ),
    ...over,
  };
}

const NONE: ApplianceSettings = { devices: {} };
const ticks = (devices: Record<string, string[]>) => ({
  devices: Object.fromEntries(
    Object.entries(devices).map(([id, caps]) => [id, { name: id, caps }])
  ),
});

describe('a plug that was just ticked (0.7.8)', () => {
  const washer = dev('wash', ['measure_power'], {
    className: 'washingmachine',
  });

  it('knows a washing machine by its class', () => {
    const list = unrecordedPlugs(
      [washer, dev('tv', ['measure_power'])],
      ticks({}),
      new Set(),
      NONE
    );
    expect(list).toEqual([
      { id: 'tv', name: 'tv' },
      { id: 'wash', name: 'wash', shift: true },
    ]);
    expect(list.map(p => freshView(p, NONE).role)).toEqual(['fixed', 'shift']);
  });

  it('with what the user chose for it, and nothing learned', () => {
    expect(
      freshView(
        { id: 'wash', name: 'wash', shift: true },
        { devices: { wash: { role: 'fixed', parent: 'tv' } } }
      )
    ).toEqual({
      id: 'wash',
      name: 'wash',
      role: 'fixed',
      parent: 'tv',
      className: null,
      learn: null,
      advice: null,
      hours: null,
      fresh: true,
    });
  });
});

describe('unrecordedPlugs (0.4.27)', () => {
  const plugs = [
    dev('wash', ['measure_power', 'meter_power']),
    dev('aquarium', ['measure_power']),
    dev('dryer', ['measure_power', 'meter_power']),
  ];

  it('names what is not ticked now, by name; only the energy ticked counts as not', () => {
    const selection = ticks({
      dryer: ['measure_power'],
      wash: ['meter_power'],
    });
    expect(unrecordedPlugs(plugs, selection, new Set(), NONE)).toEqual([
      { id: 'aquarium', name: 'aquarium' },
      { id: 'wash', name: 'wash' },
    ]);
    expect(plugTicked(selection, 'dryer')).toBe(true);
    expect(plugTicked(selection, 'wash')).toBe(false);
    expect(plugTicked(selection, 'gone')).toBe(false);
  });

  it('shows a plug again once it is unticked', () => {
    const before = ticks({ wash: ['measure_power'] });
    const ids = (s: typeof before) =>
      unrecordedPlugs([plugs[0]!], s, new Set(), NONE).map(p => p.id);
    expect(ids(before)).toEqual([]);
    expect(ids(ticks({}))).toEqual(['wash']);
  });

  it('leaves out roles, “Niet gebruiken”, unreachable ones, sources and copies', () => {
    const list = [
      dev('p1', ['measure_power']),
      dev('off', ['measure_power']),
      dev('gone', ['measure_power'], { available: false }),
      dev('lamp', ['onoff']),
      dev('panels', ['measure_power'], { className: 'solarpanel' }),
      dev('old', ['measure_power'], { className: 'battery' }),
      dev('mirror', ['measure_power', 'meter_money_this_day'], {
        driverId: 'homey:app:com.gruijter.powerhour:power',
      }),
      dev('own', ['measure_power'], {
        driverId: 'homey:app:nl.syscheck.ems:pv',
      }),
    ];
    expect(
      unrecordedPlugs(list, ticks({}), new Set(['p1']), {
        devices: { off: { role: 'off' } },
      })
    ).toEqual([]);
    expect(list.filter(isNeverPlug).map(d => d.id)).toEqual(['mirror', 'own']);
  });

  it('0.5.1: offers the own Smart Socket, never the other own devices', () => {
    const OWN = 'homey:app:nl.syscheck.ems:';
    const list = [
      dev('Stekker', ['measure_power', 'plug_on'], { driverId: `${OWN}plug` }),
      dev('Thuisaccu', ['measure_power'], {
        driverId: `${OWN}battery`,
        className: 'other',
      }),
      dev('Panelen', ['measure_power'], {
        driverId: `${OWN}pv`,
        className: 'other',
      }),
      dev('P1 meter', ['measure_power'], {
        driverId: `${OWN}p1meter`,
        className: 'sensor',
      }),
      dev('Later', ['measure_power'], { driverId: `${OWN}something` }),
    ];
    expect(list.filter(d => !isNeverPlug(d)).map(d => d.id)).toEqual([
      'Stekker',
    ]);
    expect(unrecordedPlugs(list, ticks({}), new Set(), NONE)).toEqual([
      { id: 'Stekker', name: 'Stekker' },
    ]);
    // Like any plug: not when ticked, in a role or on "Niet gebruiken".
    expect(
      unrecordedPlugs(
        list,
        ticks({ Stekker: ['measure_power'] }),
        new Set(),
        NONE
      )
    ).toEqual([]);
    expect(
      unrecordedPlugs(list, ticks({}), new Set(['Stekker']), NONE)
    ).toEqual([]);
    expect(
      unrecordedPlugs(list, ticks({}), new Set(), {
        devices: { Stekker: { role: 'off' } },
      })
    ).toEqual([]);
  });
});
