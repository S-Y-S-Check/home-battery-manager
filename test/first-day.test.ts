import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DeviceSnapshot } from '../lib/webapi/devices';
import { AMS, ID, world } from './set-world';
import { nl, openSettings, today } from './settings/page-runner';

/**
 * 0.7.2: the first day of a new user, with the real plan service, the real
 * answer of api.ts and the real script of the page: what was chosen after the
 * last run, a battery that is not shared with the app, and a grid meter that is
 * only what the battery passes on.
 */

type Handler = (args: { homey: unknown }) => Promise<unknown>;
interface Answer {
  status: {
    errorCode?: string | null;
    metersSince?: boolean;
    deadMeter?: boolean;
  };
  start: {
    steps: Array<{ id: string; done: boolean; hidden?: boolean }>;
    sources: { own?: boolean };
  } | null;
}
let api: Record<string, Handler>;
beforeEach(async () => {
  vi.resetModules();
  const file = 'api';
  const m = (await import(`../${file}.ts`)) as { default?: typeof api };
  api = m.default ?? (m as unknown as typeof api);
});

/** `roles`: null = none yet; left out: those of the world, that has a plan. */
function user(roles?: object | null) {
  const x = world({ mode: 'shadow' });
  const save = (current: object | null): void => {
    if (current === null) x.settings.delete('roles');
    else x.settings.set('roles', { current, history: [] });
  };
  if (roles !== undefined) save(roles);
  /** What Homey leaves out of its list for the app. */
  const unshared = new Set<string>();
  const deps = (
    x.service as unknown as {
      deps: { devices: () => Promise<DeviceSnapshot[]> };
    }
  ).deps;
  const all = deps.devices;
  deps.devices = async () => (await all()).filter(d => !unshared.has(d.id));
  const homey = {
    app: {
      shadowService: x.service,
      solarService: null,
      recorderService: {
        storageHandle: () => x.s,
        backfillBrief: () => null,
        recorderBrief: () => null,
      },
    },
    settings: { get: (k: string) => x.settings.get(k) },
    clock: { getTimezone: () => AMS },
    drivers: { getDriver: () => ({ getDevices: () => [{}] }) },
  };
  const ask = async (): Promise<Answer> =>
    (await api.getEmsShadow!({ homey })) as Answer;
  /** Tab Vandaag, as the page draws that answer. */
  const vandaag = async (): Promise<string> => {
    const r = await ask();
    const s = openSettings({ nested: true });
    s.api['GET /ems/shadow'] = () => r;
    s.page.load(s.homey);
    return today(s).textContent;
  };
  return { x, save, unshared, ask, vandaag };
}
const GRID = { grid: [{ deviceId: ID.p1, capability: 'measure_power' }] };
const says = (k: string): string => nl('settings.' + k);

describe('the first day of a new user', () => {
  it('the meters are chosen: not "no meters chosen yet" until the next run', async () => {
    const u = user(null);
    await u.x.run();
    expect((await u.ask()).status).toMatchObject({ errorCode: 'no_sources' });
    expect((await u.ask()).status.metersSince).toBeUndefined();
    expect(await u.vandaag()).toContain(says('firstuse.no_sources_why'));
    u.save(GRID);
    expect((await u.ask()).status.metersSince).toBe(true);
    const tab = await u.vandaag();
    expect(tab).toContain(says('firstuse.meters_since'));
    expect(tab).not.toContain(says('firstuse.no_sources_why'));
    await u.x.run();
    const after = (await u.ask()).status;
    expect([after.errorCode === 'no_sources', after.metersSince]).toEqual([
      false,
      undefined,
    ]);
  });

  it('a battery that is not shared: step one says so, until it is', async () => {
    const u = user(null);
    u.unshared.add(ID.bat);
    await u.x.run();
    expect((await u.ask()).start!.steps[0]).toEqual({
      id: 'battery',
      done: false,
      hidden: true,
    });
    const tab = await u.vandaag();
    expect(tab).toContain(says('firststeps.battery_hidden'));
    expect(tab).toContain(says('firststeps.battery_hidden_sub'));
    u.unshared.clear();
    await u.x.run();
    expect((await u.ask()).start!.steps[0]).toEqual({
      id: 'battery',
      done: true,
    });
  });

  it('a grid meter that gave 0 W all day: said on Vandaag, until another is chosen', async () => {
    const u = user();
    const { away } = u.x.service as unknown as {
      away: { deadYesterday: () => boolean };
    };
    await u.x.run();
    expect((await u.ask()).status.deadMeter).toBe(false);
    away.deadYesterday = () => true;
    await u.x.run();
    expect((await u.ask()).status.deadMeter).toBe(true);
    expect(await u.vandaag()).toContain(says('firststeps.att_dead'));
    // Chosen today: yesterday says nothing about it.
    const from = Math.floor(u.x.w.now / 1000) - 60;
    const { current } = u.x.settings.get('roles') as { current: object };
    u.x.settings.set('roles', {
      current,
      history: [{ role: 'grid', ...GRID.grid[0], from, to: null }],
    });
    await u.x.run();
    expect((await u.ask()).status.deadMeter).toBe(false);
    expect(await u.vandaag()).not.toContain(says('firststeps.att_dead'));
  });

  it('only the reading of the battery itself: how to see whether it is any', async () => {
    const u = user({
      grid: [{ deviceId: ID.bat, capability: 'measure_power.grid' }],
    });
    await u.x.run();
    expect((await u.ask()).start!.sources.own).toBe(true);
    u.save(GRID);
    expect((await u.ask()).start!.sources.own).toBeUndefined();
  });
});
