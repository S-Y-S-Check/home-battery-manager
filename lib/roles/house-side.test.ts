import { describe, expect, it } from 'vitest';
import aeg from '../../test/fixtures/aeg-two-unit.json';
import eps from '../../test/fixtures/jet-eps-load.json';
import lunergy from '../../test/fixtures/lunergy-no-storage.json';
import generating from '../../test/fixtures/pv-generating.json';
import both from '../../test/fixtures/sunpura-pv-and-ac.json';
import sunOnly from '../../test/fixtures/sunpura-pv-only.json';
import { derive, houseSideW, parseEnergyFrame } from '../protocol/telemetry';
import type { DeviceSnapshot } from '../webapi/devices';
import { SunOnBattery, withHouseSide } from './house-side';
import { batterySide, HOUSE_SIDE, withRoles, type Roles } from './roles';

/**
 * 0.7.2: what a battery takes at the side of the house, without the sun on its
 * own panels, for a home without a meter at the battery.
 */

const OWN = 'homey:app:nl.syscheck.ems:';

function device(
  id: string,
  driverId: string,
  values: Record<string, unknown>
): DeviceSnapshot {
  return {
    id,
    name: id,
    zoneId: null,
    className: null,
    driverId,
    available: true,
    capabilities: Object.fromEntries(
      Object.entries(values).map(([k, value]) => [
        k,
        {
          id: k,
          type: 'number' as const,
          title: k,
          units: 'W',
          value,
          getable: true,
          lastUpdated: '2026-12-26T12:00:00.000Z',
        },
      ])
    ),
  };
}
const bat = (w: unknown, id = 'bat') =>
  device(id, `${OWN}battery`, { measure_power: w, measure_battery: 50 });
const panels = (w: unknown) => device('pv', `${OWN}pv`, { measure_power: w });
const plug = device('plug', 'homey:app:x:plug', { measure_power: 40 });
const sideOf = (d: DeviceSnapshot | undefined): unknown =>
  d?.capabilities[HOUSE_SIDE]?.value;

const read = (raw: { last_poll: unknown }) =>
  derive(parseEnergyFrame(raw.last_poll)!, 50);

describe('houseSideW: the battery itself, without its panels', () => {
  it.each([
    // Charges 225 W from the socket and 225 W from its panels.
    ['charging in the sun', both, 450, 225],
    // Only its own sun goes in: nothing from the house.
    ['only the sun', sunOnly, 190, 0],
    // 758 W of sun, of which 280 W goes on to the house.
    ['more sun than it stores', generating, 478, -280],
  ])('%s', (_, frame, own, side) => {
    const t = read(frame as never);
    expect(t.measurePowerW).toBe(own);
    expect(houseSideW(t)).toBe(side);
  });

  it.each([
    ['two units', aeg],
    ['a load on the backup socket', eps],
    ['a model without a list of units', lunergy],
  ])('without sun it is its own power: %s', (_, frame) => {
    const t = read(frame as never);
    expect(t.measurePowerW).not.toBeNull();
    expect(houseSideW(t)).toBe(t.measurePowerW);
  });

  it('a model that does not report its panels has no sun in its own power', () => {
    const { TotalPVPower: _, ...SSumInfoList } = (
      generating as { last_poll: { SSumInfoList: Record<string, number> } }
    ).last_poll.SSumInfoList;
    const t = derive({ SSumInfoList }, 50);
    expect(t.pvTotalPowerW).toBeNull();
    expect([t.measurePowerW, houseSideW(t)]).toEqual([-280, -280]);
  });

  it('no reading of the battery is none here either', () => {
    expect(houseSideW({ measurePowerW: null, pvTotalPowerW: 300 })).toBeNull();
  });
});

describe('withHouseSide: one more value on the battery of this app', () => {
  const reading = { measurePowerW: 710, pvTotalPowerW: 310 };

  it('from what the battery answered last; other devices stay as they are', () => {
    const list = [bat(700), panels(300), plug];
    const out = withHouseSide(list, () => reading);
    expect(sideOf(out[0])).toBe(400);
    expect(out[0]!.capabilities.measure_power).toEqual(
      list[0]!.capabilities.measure_power
    );
    // As old as the reading of the battery: the checks of an old value count.
    expect(out[0]!.capabilities[HOUSE_SIDE]).toMatchObject({
      units: 'W',
      lastUpdated: '2026-12-26T12:00:00.000Z',
    });
    expect(out.slice(1)).toEqual(list.slice(1));
    expect(sideOf(list[0])).toBeUndefined();
    // The sun of the same answer, not of what Homey has.
    expect([out[0]!.ownSunW, out[1]!.ownSunW]).toEqual([310, undefined]);
  });

  it('just after a start: the values Homey has from before', () => {
    const none = () => null;
    const both = withHouseSide([bat(700), panels(300)], none)[0]!;
    expect([sideOf(both), both.ownSunW]).toEqual([400, 300]);
    expect(withHouseSide([bat(700)], none)[0]!.ownSunW).toBeNull();
    expect(sideOf(withHouseSide([bat(700)], none)[0])).toBe(700);
    expect(sideOf(withHouseSide([bat(null), panels(300)], none)[0])).toBeNull();
    // Two batteries: whose panels these are is not known.
    const two = [bat(700), bat(100, 'bat2'), panels(300)];
    expect(withHouseSide(two, none).map(sideOf).slice(0, 2)).toEqual([
      700, 100,
    ]);
  });

  it('each battery its own', () => {
    const out = withHouseSide([bat(1), bat(2, 'bat2')], d =>
      d.id === 'bat' ? reading : { measurePowerW: -500, pvTotalPowerW: null }
    );
    expect(out.map(sideOf)).toEqual([400, -500]);
  });
});

describe('batterySide: what stands for the AC side of a battery', () => {
  const roles = (id: string): Roles => ({
    current: {
      [`battery_meter:${id}`]: [
        { deviceId: 'plug', capability: 'measure_power' },
      ],
    },
    history: [],
  });
  const with_ = withHouseSide([bat(700)], () => null)[0]!;

  it('its meter, else the side of the house, else its own power', () => {
    expect(batterySide(roles('bat'), with_)).toEqual({
      deviceId: 'plug',
      capability: 'measure_power',
    });
    for (const r of [null, roles('other')]) {
      expect(batterySide(r, with_)).toEqual({
        deviceId: 'bat',
        capability: HOUSE_SIDE,
      });
    }
    expect(batterySide(null, bat(700)).capability).toBe('measure_power');
  });
});

describe('what is recorded', () => {
  const none = { devices: {} };
  const meter = {
    current: {
      'battery_meter:bat': [{ deviceId: 'plug', capability: 'measure_power' }],
    },
    history: [],
  };
  const caps = (roles: Roles | null, sun: boolean): string[] =>
    withRoles(none, roles, [{ id: 'bat', name: 'Accu', sun }]).devices.bat!
      .caps;

  it('the side of the house only with own panels and without a meter', () => {
    const own = ['measure_power', 'measure_battery'];
    expect(caps(null, true)).toEqual([...own, HOUSE_SIDE]);
    expect(caps(null, false)).toEqual(own);
    expect(caps(meter, true)).toEqual(own);
    expect(caps(meter, false)).toEqual(own);
  });

  it('from the first sun on, and after a restart as well', () => {
    const sun = new SunOnBattery();
    const at = (own: number, pv: number) =>
      withHouseSide([bat(own)], () => ({
        measurePowerW: own,
        pvTotalPowerW: pv,
      }))[0]!;
    sun.see(null);
    sun.see(at(2400, 0));
    // Homey still has the value of before a charge ended: that is no sun.
    sun.see(
      withHouseSide([bat(2400)], () => ({
        measurePowerW: 0,
        pvTotalPowerW: null,
      }))[0]!
    );
    expect(sun.has('bat')).toBe(false);
    sun.see(at(2420, 20));
    sun.see(at(2400, 0));
    expect(sun.has('bat')).toBe(true);
    const next = new SunOnBattery();
    next.begin([
      { deviceId: 'other', capability: 'measure_power' },
      { deviceId: 'bat', capability: HOUSE_SIDE },
    ]);
    expect([next.has('bat'), next.has('other')]).toEqual([true, false]);
  });
});
