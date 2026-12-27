import { describe, expect, it, vi } from 'vitest';
import * as batterySet from '../lib/ems/battery-set-read';
import type { ShadowDeps } from '../lib/ems/shadow';
import type { RecorderServiceDeps } from '../lib/recorder/service';
import * as houseSide from '../lib/roles/house-side';
import { HOUSE_SIDE } from '../lib/roles/roles';
import { parseDevice, parseDevices } from '../lib/webapi/devices';
import { appClass } from './app-class';

/**
 * 0.7.2: app.ts gives each battery of the app what that battery itself takes at
 * the side of the house, from its own last answer, wherever the plan service
 * reads devices.
 */
interface AppParts {
  startShadow(): void;
  startDatabase(version: string | null): Promise<unknown>;
}

const OWN = 'homey:app:nl.syscheck.ems:';
const inHomey = (id: string, host: string, w: number, extra = {}) => ({
  id,
  name: id,
  driverId: `${OWN}battery`,
  data: { id: `data-${id}` },
  settings: { host, port: 8080 },
  capabilitiesObj: { measure_power: { type: 'number', units: 'W', value: w } },
  ...extra,
});
const paired = (id: string, host: string) => ({
  getData: () => ({ id: `data-${id}` }),
  getName: () => id,
  getAvailable: () => true,
  getSettings: () => ({ host, port: 8080 }),
});
const PLUG = {
  id: 'plug',
  name: 'Plug',
  driverId: 'homey:app:x:plug',
  capabilitiesObj: { measure_power: { type: 'number', value: 40 } },
};

function app(
  list: Array<{ id: string }>,
  own: unknown[],
  answers: Record<string, { measurePowerW: number; pvTotalPowerW: number }>
) {
  let deps: ShadowDeps | null = null;
  let recorder: RecorderServiceDeps | null = null;
  class ShadowService {
    constructor(d: ShadowDeps) {
      deps = d;
    }
    start(): void {}
  }
  class RecorderService {
    constructor(d: RecorderServiceDeps) {
      recorder = d;
    }
    async start(): Promise<void> {}
    seeDevices(): void {}
  }
  const { prototype } = appClass<AppParts>({
    './lib/ems/shadow': { ShadowService },
    './lib/recorder/service': { RecorderService },
    './lib/ems/battery-set-read': batterySet,
    './lib/webapi/devices': { parseDevice, parseDevices },
    './lib/roles/house-side': houseSide,
  });
  const error = vi.fn();
  const self = Object.assign(Object.create(prototype) as AppParts, {
    log: vi.fn(),
    error,
    homey: { drivers: { getDriver: () => ({ getDevices: () => own }) } },
    sessions: {
      snapshotFor: (key: string) => {
        if (key === 'broken:8080') throw new Error('no session');
        return key in answers ? { telemetry: answers[key] } : null;
      },
    },
    webApi: {
      getDevices: async () => Object.fromEntries(list.map(d => [d.id, d])),
      findDevice: async (id: string) => list.find(d => d.id === id) ?? null,
    },
  });
  self.startShadow();
  const sides = async (): Promise<unknown[]> =>
    (await deps!.devices()).map(d => d.capabilities[HOUSE_SIDE]?.value);
  const one = async (id: string): Promise<unknown> =>
    (await deps!.device!(id))?.capabilities[HOUSE_SIDE]?.value;
  /** What the recorder makes of a device it read. */
  const recorded = async (id: string): Promise<unknown> => {
    await self.startDatabase(null);
    const d = parseDevice(list.find(x => x.id === id))!;
    return recorder!.ownValues!(d).capabilities[HOUSE_SIDE]?.value;
  };
  return { sides, one, recorded, error };
}
const sun = (own: number, pv: number) => ({
  measurePowerW: own,
  pvTotalPowerW: pv,
});

describe('app.ts: what a battery takes at the side of the house', () => {
  it('of one battery, in the list and on its own', async () => {
    const a = app(
      [inHomey('a', '10.0.0.1', 700), PLUG],
      [paired('a', '10.0.0.1')],
      { '10.0.0.1:8080': sun(710, 310) }
    );
    expect(await a.sides()).toEqual([400, undefined]);
    expect(await a.one('a')).toBe(400);
    expect(await a.one('plug')).toBeUndefined();
    expect(await a.one('gone')).toBeUndefined();
    expect(await a.recorded('a')).toBe(400);
    expect(await a.recorded('plug')).toBeUndefined();
  });

  it('of two batteries each its own, by pairing id or address', async () => {
    const answers = {
      '10.0.0.1:8080': sun(710, 310),
      '10.0.0.2:8080': sun(-500, 100),
    };
    const own = [paired('b', '10.0.0.2'), paired('a', '10.0.0.1')];
    const both = [
      inHomey('a', '10.0.0.1', 700),
      inHomey('b', '10.0.0.2', -490),
    ];
    const a = app(both, own, answers);
    expect(await a.sides()).toEqual([400, -600]);
    expect([await a.one('a'), await a.one('b')]).toEqual([400, -600]);
    // Homey gives neither an id nor an address: by their names.
    const blind = app(
      both.map(d => ({ ...d, data: {}, settings: {} })),
      own,
      answers
    );
    expect(await blind.sides()).toEqual([400, -600]);
    // Nor different names: nobody knows which is which; Homey's own values.
    const twins = app(
      both.map(d => ({ ...d, data: {}, settings: {}, name: 'x' })),
      own.map(d => ({ ...d, getName: () => 'x' })),
      answers
    );
    expect(await twins.sides()).toEqual([700, -490]);
  });

  it('before its first answer, or when something fails: what Homey has', async () => {
    const list = [inHomey('a', '10.0.0.1', 700)];
    expect(await app(list, [paired('a', '10.0.0.1')], {}).sides()).toEqual([
      700,
    ]);
    const a = app([inHomey('a', 'broken', 700)], [paired('a', 'broken')], {});
    // Without the new value the app works as it did before.
    expect(await a.sides()).toEqual([undefined]);
    expect(a.error).toHaveBeenCalled();
  });
});
