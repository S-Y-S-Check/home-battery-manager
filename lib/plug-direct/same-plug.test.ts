import { describe, expect, it } from 'vitest';
import type { SignalRow } from '../db/types';
import { applianceDevices, readApplianceSettings } from '../ems/appliances';
import { checkReplace } from '../ems/device-replace';
import { isLamp } from '../ems/lamps';
import { restsOff } from '../ems/stale-devices';
import { isNeverPlug, isPlugLike, unrecordedPlugs } from '../ems/unrecorded';
import { parseDevices, type DeviceSnapshot } from '../webapi/devices';
import { useContext, valueUse } from '../webapi/value-use';
import { plugReading } from '../../test/sim/plug-simulator';
import { directUpdates } from './settings';

/**
 * 0.6.7: for the rest of the app a Smart Socket is the same plug, however
 * it is read. Everything there goes by the device's id and `measure_power`;
 * the extra tiles of the direct route may not change what it is.
 */

const ID = '22222222-2222-4222-8222-222222222222';
const NEW = '33333333-3333-4333-8333-333333333333';
const NOW = Date.parse('2026-12-22T12:00:00Z');

/** As the Homey Web API gives the device. */
function snapshot(
  tiles: Record<string, unknown>,
  id = ID,
  agoMs = 10_000
): DeviceSnapshot {
  const [device] = parseDevices({
    [id]: {
      id,
      name: 'Droger',
      class: 'socket',
      driverId: 'homey:app:nl.syscheck.ems:plug',
      available: true,
      capabilitiesObj: Object.fromEntries(
        Object.entries(tiles).map(([cap, value]) => [
          cap,
          {
            id: cap,
            type: typeof value === 'boolean' ? 'boolean' : 'number',
            title: cap,
            units: cap === 'measure_power' ? 'W' : null,
            value,
            getable: true,
            lastUpdated: NOW - agoMs,
          },
        ])
      ),
    },
  });
  return device!;
}

const viaBattery = (w: number, id?: string, agoMs?: number) =>
  snapshot({ measure_power: w, plug_on: true }, id, agoMs);
/** With every tile the direct route can have, the button too. */
const direct = (w: number, id?: string, agoMs?: number) =>
  snapshot(
    Object.fromEntries(
      directUpdates(plugReading({ powerW: w })).map(({ id: cap, value }) => [
        cap,
        value,
      ])
    ),
    id,
    agoMs
  );

const signal: SignalRow = {
  id: 1,
  key: `${ID}/measure_power`,
  deviceId: ID,
  capability: 'measure_power',
  deviceName: 'Droger',
  title: 'measure_power',
  units: 'W',
  kind: 'gauge',
  firstSeen: 1,
  lastSeen: 2,
};
const settings = readApplianceSettings(undefined);
const context = useContext({ current: {}, history: [] }, settings, [ID]);

/** What each part of the app makes of the device. */
const seenBy = (device: DeviceSnapshot) => ({
  power: device.capabilities.measure_power?.value,
  never: isNeverPlug(device),
  plug: isPlugLike(device),
  lamp: isLamp(device),
  resting: restsOff(device),
  use: valueUse(context, device, 'measure_power'),
  onOff: valueUse(context, device, 'plug_on'),
  offered: unrecordedPlugs([device], { devices: {} }, new Set(), settings),
  appliance: applianceDevices(
    [signal],
    new Map([[device.id, device.className]]),
    settings,
    new Set()
  ),
});

describe('the same plug on both routes', () => {
  it.each([0, 5, 1200])('at %d W', w => {
    const seen = seenBy(direct(w));
    expect(seen).toEqual(seenBy(viaBattery(w)));
    expect(seen).toMatchObject({ power: w, never: false, plug: true });
    expect(seen.use).toBe('plug');
    expect(seen.offered).toHaveLength(1);
    expect(seen.appliance).toHaveLength(1);
  });

  it('the extra tiles are no use of their own', () => {
    for (const cap of [
      'onoff',
      'measure_voltage',
      'measure_current',
      'meter_power',
    ]) {
      expect(valueUse(context, direct(1200), cap), cap).toBe('none');
    }
  });

  it('can take the place of another plug, and give its place away', () => {
    const replace = (from: DeviceSnapshot, to: DeviceSnapshot) =>
      checkReplace({
        nowMs: NOW,
        from: ID,
        to: NEW,
        devices: [from, to],
        signals: [signal],
        settings: {},
        busy: null,
        cutS: 1_000_000,
        bothQuarters: 0,
        appliance: null,
      });
    // The old one stopped: no new value for 11 minutes.
    const old = 11 * 60_000;
    const before = replace(viaBattery(800, ID, old), viaBattery(12, NEW));
    expect(before.ok).toBe(true);
    for (const [from, to] of [
      [viaBattery(800, ID, old), direct(12, NEW)],
      [direct(800, ID, old), viaBattery(12, NEW)],
      [direct(800, ID, old), direct(12, NEW)],
    ] as const) {
      expect(replace(from, to)).toEqual(before);
    }
  });
});
