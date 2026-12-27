import { describe, expect, it } from 'vitest';
import * as setRead from '../lib/ems/battery-set-read';
import type { LiveBattery } from '../lib/ems/live';
import { TILE_UNKNOWN } from '../lib/ems/steer';
import * as deviceSettings from '../lib/homey/device-settings';
import * as emsCommand from '../lib/homey/ems-command';
import { appClass } from './app-class';

/**
 * 0.7.2: app.ts itself: the battery it hands to the steering just after it was
 * added. Homey has no value for its mode tile until somebody touches that, and
 * no value was read as "not connected": Live could never be switched on.
 */

interface AppParts {
  liveBattery(): LiveBattery | null;
  liveBatteries(): Array<{ available: boolean; mode(): string | null }>;
}

function appWith(
  tile: string | null,
  available = true,
  lastAnswer: string | null = '26-12-2026 16:27:03'
): AppParts {
  const App = appClass<AppParts>({
    './lib/ems/battery-set-read': setRead,
    './lib/homey/device-settings': deviceSettings,
    './lib/homey/ems-command': emsCommand,
  });
  const values: Record<string, unknown> = {
    target_power_mode: tile,
    battery_last_update: lastAnswer,
  };
  const battery = {
    getAvailable: () => available,
    getName: () => 'Thuisaccu',
    getData: () => ({ id: 'A' }),
    getSettings: () => ({ host: '192.0.2.7', port: 8080, brand: 'sunpura' }),
    getCapabilityValue: (id: string) => values[id] ?? null,
  };
  return Object.assign(new App(), {
    homey: { drivers: { getDriver: () => ({ getDevices: () => [battery] }) } },
  });
}

describe('a battery that was just added', () => {
  it('counts as there; what it does is not known until the first order', () => {
    const app = appWith(null);
    expect(app.liveBattery()!.mode()).toBe(TILE_UNKNOWN);
    expect(app.liveBatteries().map(b => b.mode())).toEqual([TILE_UNKNOWN]);
  });

  it('that Homey cannot reach is still not there', () => {
    const app = appWith(null, false);
    expect(app.liveBattery()).toBe(null);
    expect(app.liveBatteries().map(b => b.mode())).toEqual([null]);
  });

  // Its charge is not known either then: the plan would take it for empty.
  it('that never answered since is not there yet', () => {
    const app = appWith(null, true, null);
    expect(app.liveBattery()!.mode()).toBe(null);
    expect(app.liveBatteries().map(b => b.mode())).toEqual([null]);
    // One with a mode on its tile is read as before, right after a start.
    expect(appWith('homey', true, null).liveBattery()!.mode()).toBe('homey');
  });

  it('a tile that says something is read as before', () => {
    for (const mode of ['device', 'self', 'homey']) {
      expect(appWith(mode).liveBattery()!.mode()).toBe(mode);
      // Away: what it was on, as before.
      expect(appWith(mode, false).liveBatteries()[0]!.mode()).toBe(mode);
    }
  });
});
