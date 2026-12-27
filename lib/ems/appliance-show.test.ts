import { describe, expect, it } from 'vitest';
import { adviceOff, adviceViews, isHidden } from './appliance-show';
import { readApplianceSettings, type ApplianceView } from './appliances';
import { hiddenPlugs, unrecordedPlugs } from './unrecorded';
import { appliancesWidget, appliancesWidgetShown } from '../widgets/view';
import type { DeviceSnapshot } from '../webapi/devices';

/**
 * 0.5.7: hidden devices and devices without advice. Both
 * only change what is shown and told; a setting saved by 0.5.6 has
 * neither field and gives what 0.5.6 gave.
 */

const AMS = 'Europe/Amsterdam';
const view = (
  id: string,
  role: ApplianceView['role'],
  over: Partial<ApplianceView> = {}
): ApplianceView => ({
  id,
  name: id.toUpperCase(),
  role,
  parent: null,
  className: null,
  learn: null,
  advice: null,
  hours: null,
  ...over,
});
const views = [view('dw', 'shift'), view('kh', 'shift'), view('tv', 'fixed')];

function plug(id: string, name: string, available = true): DeviceSnapshot {
  return {
    id,
    name,
    zone: null,
    className: 'socket',
    driverId: 'homey:app:x:plug',
    available,
    capabilities: {
      measure_power: {
        id: 'measure_power',
        type: 'number' as const,
        title: 'W',
        units: 'W',
        value: 1,
        getable: true,
        lastUpdated: null,
      },
    },
  } as unknown as DeviceSnapshot;
}

describe('the settings of a device: hidden and noAdvice', () => {
  it('kept only when true; anything else is as if absent', () => {
    const s = readApplianceSettings({
      devices: {
        a: { hidden: true, noAdvice: true, role: 'shift', parent: 'b' },
        b: { hidden: 'yes', noAdvice: 1 },
        c: { hidden: false, noAdvice: false },
      },
    });
    expect(s.devices.a).toEqual({
      hidden: true,
      noAdvice: true,
      role: 'shift',
      parent: 'b',
    });
    expect(s.devices.b).toEqual({});
    expect(s.devices.c).toEqual({});
  });

  it('a setting of 0.5.6 reads as before: nothing hidden, advice for all', () => {
    const old = { devices: { dw: { role: 'shift' }, tv: { parent: 'dw' } } };
    const s = readApplianceSettings(old);
    expect(s).toEqual(old);
    expect(isHidden(s, 'dw')).toBe(false);
    expect(adviceOff(s, 'dw')).toBe(false);
    expect(adviceViews(views, s)).toEqual({ shown: views, leftOut: 0 });
  });
});

describe('adviceViews: what the widget and the start advice show', () => {
  it('without advice: out, and counted; hidden: out, not counted', () => {
    const s = readApplianceSettings({
      devices: { kh: { noAdvice: true }, tv: { hidden: true } },
    });
    const r = adviceViews(views, s);
    expect(r.shown.map(v => v.id)).toEqual(['dw']);
    expect(r.leftOut).toBe(1);
    expect(adviceOff(s, 'kh')).toBe(true);
    expect(adviceOff(s, 'tv')).toBe(true);
    expect(isHidden(s, 'kh')).toBe(false);
  });

  it('noAdvice on a device that only explains the use changes nothing', () => {
    const s = readApplianceSettings({ devices: { tv: { noAdvice: true } } });
    expect(adviceViews(views, s)).toEqual({ shown: views, leftOut: 0 });
  });
});

describe('the widget Grootverbruikers', () => {
  it('no field set: exactly the widget of 0.5.6', () => {
    const s = readApplianceSettings({ devices: { dw: { role: 'shift' } } });
    expect(appliancesWidgetShown(views, s, AMS)).toEqual(
      appliancesWidget(views, AMS)
    );
    expect(appliancesWidgetShown([], s, AMS)).toEqual(
      appliancesWidget([], AMS)
    );
  });

  it('a device without advice is left out and counted', () => {
    const s = readApplianceSettings({ devices: { kh: { noAdvice: true } } });
    const w = appliancesWidgetShown(views, s, AMS);
    expect(w.list.map(x => x.name)).toEqual(['DW']);
    expect(w.leftOut).toBe(1);
    expect(w.fixed).toBe(1);
  });

  it('a hidden device is left out without a count; all hidden is not "no plugs"', () => {
    const s = readApplianceSettings({
      devices: {
        dw: { hidden: true },
        kh: { hidden: true },
        tv: { hidden: true },
      },
    });
    const w = appliancesWidgetShown(views, s, AMS);
    expect(w.list).toEqual([]);
    expect(w.fixed).toBe(0);
    expect(w.none).toBe(false);
    expect('leftOut' in w).toBe(false);
  });
});

describe('plugs the app does not record: not the hidden ones', () => {
  const devices = [
    plug('p1', 'Zolder'),
    plug('p2', 'Schuur'),
    plug('p3', 'Kerstboom', false),
  ];
  const ticks = { devices: {} };

  it('a hidden plug leaves the list (and so the line “Moet ik iets doen?”)', () => {
    const none = readApplianceSettings(null);
    expect(
      unrecordedPlugs(devices, ticks, new Set(), none).map(p => p.id)
    ).toEqual(['p2', 'p1']);
    const s = readApplianceSettings({ devices: { p1: { hidden: true } } });
    expect(
      unrecordedPlugs(devices, ticks, new Set(), s).map(p => p.id)
    ).toEqual(['p2']);
  });

  it('hiddenPlugs: by name, also one Homey cannot reach now', () => {
    const s = readApplianceSettings({
      devices: {
        p1: { hidden: true },
        p3: { hidden: true },
        gone: { hidden: true },
      },
    });
    expect(hiddenPlugs(devices, s)).toEqual([
      { id: 'p3', name: 'Kerstboom' },
      { id: 'p1', name: 'Zolder' },
    ]);
    expect(hiddenPlugs(devices, readApplianceSettings(null))).toEqual([]);
  });
});
