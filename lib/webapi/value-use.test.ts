import { describe, expect, it } from 'vitest';
import { readApplianceSettings } from '../ems/appliances';
import type { Roles } from '../roles/roles';
import type { DeviceSnapshot } from './devices';
import { useContext, valueUse } from './value-use';

const HW = 'homey:app:com.homewizard:energy';
const OWN = 'homey:app:nl.syscheck.ems:';
const PBTH = 'homey:app:com.gruijter.powerhour:';

const dev = (id: string, driverId = HW): DeviceSnapshot => ({
  id,
  name: id,
  zoneId: null,
  className: null,
  driverId,
  available: true,
  capabilities: {},
});

const ref = (deviceId: string, capability = 'measure_power') => ({
  deviceId,
  capability,
});

const roles: Roles = {
  current: {
    grid: [ref('p1'), ref('bat', 'measure_power.grid')],
    'battery_meter:bat': [ref('sock')],
    pv_ac: [ref('roof')],
    pv_dc: [ref('pv')],
    price: [ref('price', 'meter_price_h0')],
    solar_forecast: [ref('mirror', 'meter_kwh_forecast.tomorrow')],
    temp_battery: [
      ref('t1', 'measure_temperature'),
      ref('t2', 'measure_temperature'),
    ],
    temp_ambient: [ref('shed', 'measure_temperature')],
    temp_outdoor: [ref('out', 'measure_temperature')],
    ems_switch: [ref('ems', 'onoff')],
  },
  history: [],
};
const settings = readApplianceSettings({
  devices: { heater: { role: 'off' }, shared: { role: 'off' } },
});
const ctx = useContext(roles, settings, ['shared']);

describe('valueUse (0.4.27): what the app does with a value', () => {
  const cases: Array<[string, DeviceSnapshot, string, string]> = [
    ['the grid meter', dev('p1'), 'measure_power', 'house'],
    ['its counters', dev('p1'), 'meter_power.consumed', 'house'],
    ['its counters', dev('p1'), 'meter_power.returned', 'house'],
    ['its voltage', dev('p1'), 'measure_voltage.l1', 'none'],
    // 0.5.0: a backup the app takes over when the first fails.
    [
      'the second grid meter',
      dev('bat', `${OWN}battery`),
      'measure_power.grid',
      'house',
    ],
    ['the roof', dev('roof'), 'measure_power', 'sun'],
    ['its meter (hanging check)', dev('roof'), 'meter_power', 'sun'],
    ['the panels on the battery', dev('pv', `${OWN}pv`), 'meter_power', 'sun'],
    ['one string', dev('pv', `${OWN}pv`), 'measure_power.pv1', 'later'],
    ['one string', dev('pv', `${OWN}pv`), 'measure_power.pv2', 'later'],
    ['the battery', dev('bat', `${OWN}battery`), 'measure_battery', 'battery'],
    ['the battery', dev('bat', `${OWN}battery`), 'measure_power', 'battery'],
    ['its set power', dev('bat', `${OWN}battery`), 'target_power', 'battery'],
    ['its limit', dev('bat', `${OWN}battery`), 'battery_min_soc', 'none'],
    ['the battery socket', dev('sock'), 'measure_power', 'socket'],
    ['its energy', dev('sock'), 'meter_power', 'none'],
    ['the battery temperature', dev('t1'), 'measure_temperature', 'cold'],
    ['a second one', dev('t2'), 'measure_temperature', 'compare'],
    ['the shed', dev('shed'), 'measure_temperature', 'cold'],
    ['outdoors', dev('out'), 'measure_temperature', 'cold'],
    ['a sensor without a role', dev('room'), 'measure_temperature', 'none'],
    ['the price', dev('price', `${PBTH}power`), 'meter_price_h0', 'price'],
    ['a price not from PBTH', dev('price'), 'meter_price_h0', 'compare'],
    ['the switch', dev('ems'), 'onoff', 'lock'],
    [
      'a forecast',
      dev('mirror', `${PBTH}solar`),
      'meter_kwh_forecast.tomorrow',
      'compare',
    ],
    ['a mirror', dev('mirror', `${PBTH}solar`), 'measure_power', 'none'],
    ['a mirror without a role', dev('m2', `${PBTH}x`), 'measure_power', 'none'],
    ['a plug', dev('wash'), 'measure_power', 'plug'],
    ['its energy', dev('wash'), 'meter_power', 'none'],
    ['a plug not used', dev('heater'), 'measure_power', 'none'],
    ['the same on the group', dev('shared'), 'measure_power', 'plug'],
    // 0.5.1: this app's own Smart Socket is a plug like any other;
    // the other own devices stay out.
    [
      'the own Smart Socket',
      dev('splug', `${OWN}plug`),
      'measure_power',
      'plug',
    ],
    ['its on/off', dev('splug', `${OWN}plug`), 'plug_on', 'none'],
    [
      'the own P1 meter',
      dev('ownp1', `${OWN}p1meter`),
      'measure_power',
      'none',
    ],
    ['the panels', dev('pv2', `${OWN}pv`), 'measure_power', 'none'],
    [
      'a battery not in a role',
      dev('bat2', `${OWN}battery`),
      'meter_power',
      'none',
    ],
  ];
  it.each(cases)('%s', (_name, device, capability, use) => {
    expect(valueUse(ctx, device, capability)).toBe(use);
  });

  it('0.4.27: the meter of a roof plane counts without a role too', () => {
    const planes = useContext(
      { current: { grid: [ref('p1')] }, history: [] },
      { devices: {} },
      [],
      [ref('pv'), ref('roof')]
    );
    for (const d of [dev('pv', `${OWN}pv`), dev('roof')]) {
      expect(valueUse(planes, d, 'measure_power')).toBe('sun');
      expect(valueUse(planes, d, 'meter_power')).toBe('sun');
    }
    expect(valueUse(planes, dev('roof'), 'measure_voltage')).toBe('none');
  });

  it('0.5.1: the own Smart Socket as the socket of a battery, or not used', () => {
    const own = useContext(
      { current: { 'battery_meter:bat': [ref('splug')] }, history: [] },
      readApplianceSettings({ devices: { off: { role: 'off' } } })
    );
    expect(valueUse(own, dev('splug', `${OWN}plug`), 'measure_power')).toBe(
      'socket'
    );
    expect(valueUse(own, dev('off', `${OWN}plug`), 'measure_power')).toBe(
      'none'
    );
  });

  it('a value in two roles: the one that is really used wins', () => {
    const two = useContext(
      {
        current: {
          solar_forecast: [ref('x')],
          pv_ac: [ref('x')],
          grid: [ref('p1'), ref('x')],
        },
        history: [],
      },
      { devices: {} }
    );
    expect(valueUse(two, dev('x'), 'measure_power')).toBe('sun');
  });
});
