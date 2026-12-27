import { describe, expect, it } from 'vitest';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  BATTERY_METER,
  applyRoles,
  candidates,
  readCurrent,
  readRoles,
  suggestRoles,
  withRoles,
} from './roles';

function dev(
  id: string,
  name: string,
  caps: string[],
  extra: Partial<DeviceSnapshot> = {}
): DeviceSnapshot {
  const capabilities: DeviceSnapshot['capabilities'] = {};
  for (const c of caps) {
    capabilities[c] = {
      id: c,
      type: 'number',
      title: c,
      units: null,
      value: 1,
      getable: true,
      lastUpdated: null,
    };
  }
  return {
    id,
    name,
    zoneId: null,
    className: null,
    driverId: 'homey:app:com.other:x',
    available: true,
    capabilities,
    ...extra,
  };
}

const PBTH = 'homey:app:com.gruijter.powerhour:';
const OWN = 'homey:app:nl.syscheck.ems:';
const SCHUUR = 'zone-garage';

// As on the owner's Homey, 03-12.
const DEVICES: DeviceSnapshot[] = [
  dev('p1', 'P1-meter', [
    'measure_power',
    'meter_power.consumed',
    'meter_power.returned',
  ]),
  dev(
    'bat',
    'S2400',
    ['measure_power', 'measure_power.grid', 'measure_battery'],
    {
      driverId: `${OWN}battery`,
      zoneId: SCHUUR,
    }
  ),
  dev('batpv', 'S2400 PV', ['measure_power'], { driverId: `${OWN}pv` }),
  dev('socket', 'S2400 socket', ['measure_power', 'meter_power'], {
    zoneId: SCHUUR,
  }),
  dev('pvroof', 'PV Installatie', ['measure_power', 'meter_power'], {
    className: 'solarpanel',
  }),
  dev(
    'dak',
    'Dak (PV Installatie)',
    ['measure_power', 'meter_kwh_forecast.tomorrow'],
    {
      driverId: `${PBTH}solar`,
    }
  ),
  dev(
    'carport',
    'Carport (S2400 PV)',
    ['measure_power', 'meter_kwh_forecast.tomorrow'],
    {
      driverId: `${PBTH}solar`,
    }
  ),
  dev('total', 'S2400 totaal', ['measure_power'], {
    driverId: `${PBTH}battery`,
  }),
  dev('gas', 'Gasprijs PBTH', ['meter_price_h0'], { driverId: `${PBTH}dap` }),
  dev(
    'power',
    'Stroomprijs PBTH',
    ['meter_price_h0', 'meter_price_h0_export'],
    {
      driverId: `${PBTH}dap`,
    }
  ),
  dev('pvf', 'Zonverwachting', ['measure_pvf_energy_tomorrow']),
  dev('tbat', 'Temp S2400', ['measure_temperature'], { zoneId: SCHUUR }),
  dev('tshed', 'Temp garage', ['measure_temperature'], {
    zoneId: SCHUUR,
  }),
  dev('tout', 'Temp buiten', ['measure_temperature']),
  dev('thall', 'Temp Hal', ['measure_temperature']),
];

const ref = (deviceId: string, capability: string) => ({
  deviceId,
  capability,
});

describe('suggestRoles', () => {
  it("fills every role as on the owner's Homey, never with a mirror as a source", () => {
    expect(suggestRoles(DEVICES)).toEqual({
      grid: [ref('p1', 'measure_power'), ref('bat', 'measure_power.grid')],
      [`${BATTERY_METER}bat`]: [ref('socket', 'measure_power')],
      pv_ac: [ref('pvroof', 'measure_power')],
      pv_dc: [ref('batpv', 'measure_power')],
      // 0.7.2: no plan reads a price device any more.
      price: [],
      solar_forecast: [
        ref('pvf', 'measure_pvf_energy_tomorrow'),
        ref('dak', 'meter_kwh_forecast.tomorrow'),
        ref('carport', 'meter_kwh_forecast.tomorrow'),
      ],
      temp_battery: [ref('tbat', 'measure_temperature')],
      temp_ambient: [ref('tshed', 'measure_temperature')],
      temp_outdoor: [ref('tout', 'measure_temperature')],
      ems_switch: [],
    });
  });

  // 0.7.2: until 0.7.1 only the counters of HomeWizard were known, and anyone
  // with another P1 reader got the battery's own number proposed.
  describe('the smart meter of another app', () => {
    const BAT = DEVICES.find(d => d.id === 'bat')!;
    const grid = (...devices: DeviceSnapshot[]) =>
      suggestRoles([BAT, ...devices]).grid ?? [];
    const own = ref('bat', 'measure_power.grid');
    const sensor = { className: 'sensor' };
    const athom = [
      'measure_power',
      'meter_power.imported',
      'meter_power.exported',
    ];

    it('with the counters Athom asks of a smart meter', () => {
      expect(grid(dev('m', 'Slimme meter', athom, sensor))).toEqual([
        ref('m', 'measure_power'),
        own,
      ]);
    });

    it('with the counters of an older P1 app', () => {
      const caps = [
        'measure_power',
        'meter_power.peak',
        'meter_power.offPeak',
        'meter_power.producedPeak',
        'meter_power.producedOffPeak',
      ];
      expect(grid(dev('m', 'P1', caps, sensor))[0]).toEqual(
        ref('m', 'measure_power')
      );
    });

    it('that says it measures the whole house, before a sensor that does not', () => {
      const sub = dev('sub', 'Bijkeuken', athom, sensor);
      const clamp = dev('clamp', 'Stroomklem', ['measure_power'], {
        ...sensor,
        wholeHome: true,
      });
      const main = dev('main', 'Slimme meter', athom, {
        ...sensor,
        wholeHome: true,
      });
      expect(grid(sub, clamp, main)[0]).toEqual(ref('main', 'measure_power'));
      expect(grid(sub, clamp)[0]).toEqual(ref('clamp', 'measure_power'));
    });

    it('HomeWizard stays the first', () => {
      const hw = DEVICES.find(d => d.id === 'p1')!;
      const other = dev('m', 'Slimme meter', athom, {
        ...sensor,
        wholeHome: true,
      });
      expect(grid(other, hw)[0]).toEqual(ref('p1', 'measure_power'));
    });

    it('never panels, a battery, a charger or a plug, though they count both ways', () => {
      for (const className of [
        'solarpanel',
        'battery',
        'evcharger',
        'socket',
      ]) {
        const d = dev('x', 'X', athom, { className, wholeHome: true });
        expect([className, grid(d)]).toEqual([className, [own]]);
      }
      // A sensor without a counter out of the house may be anything.
      expect(
        grid(dev('x', 'X', ['measure_power', 'meter_power.imported'], sensor))
      ).toEqual([own]);
      // And a copy of the meter by Power by the Hour is no meter.
      expect(
        grid(
          dev('x', 'X', athom, {
            ...sensor,
            wholeHome: true,
            driverId: `${PBTH}power`,
          })
        )
      ).toEqual([own]);
    });
  });

  it('0.4.0: suggests a switch called “EMS” as the other control system', () => {
    const roles = suggestRoles([
      ...DEVICES,
      dev('lamp', 'EMS lamp', ['onoff']),
      dev('ems', 'EMS', ['onoff']),
    ]);
    expect(roles.ems_switch).toEqual([ref('ems', 'onoff')]);
  });

  it('leaves the extra meter empty for a battery without one', () => {
    const roles = suggestRoles(DEVICES.filter(d => d.id !== 'socket'));
    expect(roles[`${BATTERY_METER}bat`]).toEqual([]);
  });
});

describe('candidates', () => {
  it('marks Power by the Hour devices as mirrors', () => {
    const pv = candidates('pv_ac', DEVICES);
    expect(pv.find(c => c.deviceId === 'dak')?.mirror).toBe(true);
    expect(pv.find(c => c.deviceId === 'pvroof')?.mirror).toBe(false);
    // The app's own devices are never a PV-AC source or an extra meter.
    expect(pv.some(c => c.deviceId === 'bat' || c.deviceId === 'batpv')).toBe(
      false
    );
    expect(
      candidates(`${BATTERY_METER}bat`, DEVICES).some(c => c.deviceId === 'bat')
    ).toBe(false);
  });

  it("0.5.0: offers this app's own P1 meter as a grid meter only", () => {
    const own = dev(
      'ownp1',
      'P1-meter',
      ['measure_power', 'meter_power.consumed', 'meter_power.returned'],
      { driverId: `${OWN}p1meter` }
    );
    const all = [...DEVICES, own];
    expect(
      candidates('grid', all).find(c => c.deviceId === 'ownp1')
    ).toMatchObject({ capability: 'measure_power', mirror: false });
    for (const role of [
      'pv_ac',
      'pv_dc',
      `${BATTERY_METER}bat`,
      'temp_battery',
      'ems_switch',
    ]) {
      expect(candidates(role, all).some(c => c.deviceId === 'ownp1')).toBe(
        false
      );
    }
    // Proposed as the backup after the other P1 meter, before the battery.
    expect(suggestRoles(all).grid).toEqual([
      ref('p1', 'measure_power'),
      ref('ownp1', 'measure_power'),
      ref('bat', 'measure_power.grid'),
    ]);
    // Without another P1 meter it is the first.
    expect(suggestRoles(all.filter(d => d.id !== 'p1')).grid).toEqual([
      ref('ownp1', 'measure_power'),
      ref('bat', 'measure_power.grid'),
    ]);
  });

  it("0.5.0: offers this app's own plug only as a battery's AC meter", () => {
    const plug = dev('ownplug', 'Stekker', ['measure_power'], {
      driverId: `${OWN}plug`,
    });
    const later = dev('ownnew', 'Nieuw', ['measure_power'], {
      driverId: `${OWN}somethingnew`,
    });
    const all = [...DEVICES, plug, later];
    expect(
      candidates(`${BATTERY_METER}bat`, all).find(c => c.deviceId === 'ownplug')
    ).toMatchObject({ capability: 'measure_power', mirror: false });
    for (const role of ['grid', 'pv_ac', 'pv_dc', 'temp_battery']) {
      expect(candidates(role, all).some(c => c.deviceId === 'ownplug')).toBe(
        false
      );
    }
    for (const role of ['grid', 'pv_ac', `${BATTERY_METER}bat`]) {
      expect(candidates(role, all).some(c => c.deviceId === 'ownnew')).toBe(
        false
      );
    }
    // Never proposed on its own.
    expect(JSON.stringify(suggestRoles(all))).not.toContain('ownplug');
  });

  it('offers the battery only as its own grid meter', () => {
    expect(
      candidates('grid', DEVICES).find(c => c.deviceId === 'bat')?.capability
    ).toBe('measure_power.grid');
    expect(candidates('pv_dc', DEVICES).map(c => c.deviceId)).toEqual([
      'batpv',
    ]);
  });
});

describe('roles in settings', () => {
  it('keeps only valid roles and references, within the slots', () => {
    expect(
      readCurrent({
        grid: [
          ref('p1', 'measure_power'),
          ref('bat', 'measure_power.grid'),
          ref('x', 'y'),
          // 0.5.0: three grid meters; a fourth is dropped.
          ref('z', 'measure_power'),
        ],
        price: [ref('../etc', 'meter_price_h0')],
        nonsense: [ref('p1', 'measure_power')],
        [`${BATTERY_METER}bat`]: [ref('socket', 'measure_power')],
      })
    ).toEqual({
      grid: [
        ref('p1', 'measure_power'),
        ref('bat', 'measure_power.grid'),
        ref('x', 'y'),
      ],
      [`${BATTERY_METER}bat`]: [ref('socket', 'measure_power')],
    });
    expect(readRoles('x')).toBeNull();
  });

  it('keeps a history: which meter from when', () => {
    const first = applyRoles(null, { grid: [ref('p1', 'measure_power')] }, 100);
    const second = applyRoles(
      first,
      { grid: [ref('p1new', 'measure_power')] },
      200
    );
    expect(second.history).toEqual([
      { role: 'grid', ...ref('p1', 'measure_power'), from: 100, to: 200 },
      { role: 'grid', ...ref('p1new', 'measure_power'), from: 200, to: null },
    ]);
    const same = applyRoles(
      second,
      { grid: [ref('p1new', 'measure_power')] },
      300
    );
    expect(same.history).toHaveLength(2);
  });

  it('records every role value, also when it is not ticked', () => {
    const roles = applyRoles(null, suggestRoles(DEVICES), 100);
    const selection = withRoles(
      { devices: { p1: { name: 'P1-meter', caps: ['meter_power.consumed'] } } },
      roles
    );
    expect(selection.devices.p1?.caps).toEqual([
      'meter_power.consumed',
      'measure_power',
    ]);
    expect(selection.devices.socket?.caps).toEqual(['measure_power']);
  });

  it('0.7.1: the power and the charge of the own battery, ticked or not', () => {
    const own = [{ id: 'bat', name: 'S2400' }];
    const both = ['measure_power', 'measure_battery'];
    // A new user: nothing ticked, no roles yet.
    expect(withRoles({ devices: {} }, null, own)).toEqual({
      devices: { bat: { name: 'S2400', caps: both } },
    });
    // Ticked already: nothing twice, the order as it was.
    const ticked = {
      devices: {
        bat: { name: 'Accu', caps: ['measure_battery', 'target_power'] },
      },
    };
    expect(withRoles(ticked, null, own).devices).toEqual({
      bat: {
        name: 'Accu',
        caps: ['measure_battery', 'target_power', 'measure_power'],
      },
    });
    const all = {
      devices: { bat: { name: 'Accu', caps: [...both, 'target_power'] } },
    };
    expect(withRoles(all, null, own)).toEqual(all);
    // No battery: as before.
    expect(withRoles(ticked, null)).toEqual(ticked);
  });

  it('0.5.0: records the backup grid meters too (slots 2 and 3)', () => {
    const roles = applyRoles(
      null,
      {
        grid: [
          ref('p1', 'measure_power'),
          ref('ownp1', 'measure_power'),
          ref('bat', 'measure_power.grid'),
        ],
      },
      100
    );
    const selection = withRoles({ devices: {} }, roles);
    expect(selection.devices.ownp1?.caps).toEqual(['measure_power']);
    expect(selection.devices.bat?.caps).toEqual(['measure_power.grid']);
  });
});
