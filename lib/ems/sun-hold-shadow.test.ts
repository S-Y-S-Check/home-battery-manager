import { describe, expect, it, vi } from 'vitest';
import { ID, MIN, USE_A, world, type Options } from '../../test/set-world';
import type { DeviceSnapshot } from '../webapi/devices';
import { EXEC_SOURCE } from './exec-paper';
import type { GroupReading } from './group-guard';
import type { LiveBattery } from './live';
import { readForSun, sunRoom } from './sun-hold-read';
import { SUN_HOLD_META } from './sun-hold-run';

/**
 * 0.6.7 (M8): "store the sun while holding" in the plan service: its look of
 * every minute, in Live and on paper, the setting and the status.
 */
const HOLDS = { base: 'no_grid_charge', blocks: [] };

function start(o: Options = {}, on: unknown = true, schedule: object = HOLDS) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const x = world({ mode: 'live', ...o, timers });
  x.settings.set('emsSchedule', schedule);
  if (on !== null) x.settings.set('emsSunHold', on);
  x.w.a.soc = 50;
  let sun = 500;
  let k = 0;
  /** The battery follows its tile; the sun goes in or to the grid. */
  const flow = (): void => {
    const self = x.w.a.mode === 'self';
    k++;
    x.w.a.sockW = self ? 37 + sun + (k % 3) : 37;
    x.w.p1W = (self ? 0 : 37 - sun) - (k % 5);
  };
  const minutes = async (n: number, plan = true): Promise<void> => {
    for (let i = 0; i < n; i++) {
      flow();
      x.w.now += MIN;
      if (plan && i % 5 === 0) await x.service.runOnce();
      const due = timers.splice(0).filter(t => t.ms === MIN);
      due.forEach(t => t.fn());
      // The look reads its devices one after the other.
      for (let j = 0; j < 20; j++) await Promise.resolve();
      await new Promise(resolve => setImmediate(resolve));
    }
  };
  const kinds = (): string[] =>
    x.w.a.writes.map(c => (c.kind === 'self' ? c.mode : String(c.watts)));
  return {
    x,
    minutes,
    kinds,
    timers,
    sun: (w: number): void => void (sun = w),
    view: () => x.service.sunView(),
  };
}

describe('storing the sun while holding, in the plan service', () => {
  it('Live: self-consumption for the surplus and back to hold after it', async () => {
    const a = start();
    await a.minutes(5);
    expect(a.kinds()).toEqual(['0', 'self']);
    expect(a.view()).toMatchObject({ on: true, phase: 'on', paper: false });
    expect(a.x.service.status().steer?.sun?.phase).toBe('on');
    // Plan runs go by; they see a battery that holds.
    await a.minutes(12);
    expect(a.kinds()).toEqual(['0', 'self']);
    const run = a.x.stored().filter(r => r[1] === EXEC_SOURCE);
    expect(JSON.parse(String(run.at(-1)![3]))).toMatchObject({
      m: 'H',
      sp: 0,
      sun: 1,
    });
    a.sun(-300); // the house needs it now
    await a.minutes(6);
    // This battery cannot be read back: asked twice.
    expect(a.kinds()).toEqual(['0', 'self', '0', '0']);
    expect(a.view()?.rows[0]).toMatchObject({ why: 'short' });
    expect(a.view()!.rows[0]!.in).toBeGreaterThan(50);
    expect(a.x.said.filter(([k]) => k !== 'steer')).toEqual([]);
    expect(a.x.said.length).toBeLessThanOrEqual(1);
  });

  it('a restart goes on with it, the option off ends it', async () => {
    const a = start();
    await a.minutes(8);
    a.x.restart();
    await a.minutes(6);
    expect(a.kinds()).toEqual(['0', 'self']);
    expect(a.view()?.phase).toBe('on');
    a.x.settings.set('emsSunHold', false);
    await a.minutes(4);
    expect(a.kinds()).toEqual(['0', 'self', '0', '0']);
    expect(a.view()).toMatchObject({ on: false, phase: 'idle' });
    expect(a.view()?.rows[0]?.why).toBe('off');
  });

  it('a plug that hangs, by its age: holds, and Live goes on steering', async () => {
    const a = start();
    await a.minutes(8);
    const deps = (
      a.x.service as unknown as {
        deps: {
          device: (id: string) => Promise<DeviceSnapshot | null>;
          devices: () => Promise<DeviceSnapshot[]>;
        };
      }
    ).deps;
    const { device, devices } = deps;
    const at = new Date(a.x.w.now).toISOString();
    const old = (d: DeviceSnapshot): DeviceSnapshot =>
      d.id !== ID.sock
        ? d
        : ({
            ...d,
            capabilities: {
              measure_power: {
                ...d.capabilities.measure_power,
                value: 843,
                lastUpdated: at,
              },
            },
          } as DeviceSnapshot);
    deps.device = async id => {
      const d = await device(id);
      return d === null ? null : old(d);
    };
    deps.devices = async () => (await devices()).map(old);
    const told = (): string[] =>
      a.x.said.filter(([k]) => k !== 'steer').map(([, t]) => t);
    await a.minutes(15);
    expect(told()).toEqual([]);
    await a.minutes(45);
    expect(a.kinds()).toEqual(['0', 'self', '0', '0']);
    expect(a.view()?.rows[0]).toMatchObject({ why: 'data' });
    expect(a.x.settings.get('emsMode')).toBe('live');
    // Said once that the plug hangs.
    expect(told()).toEqual([
      expect.stringMatching(
        /stekker van de accu lijkt te hangen: hij geeft nog steeds 843 W aan/
      ),
    ]);
    // The battery feeds the house after all: the plug counts again.
    a.x.w.a.soc -= 2;
    await a.minutes(16);
    expect(a.x.settings.get('emsMode')).toBe('shadow');
    expect(told().at(-1)).toMatch(/^\d\d:\d\d – Live is gestopt: /);
  });

  it('a write without an answer does not make the next check of the minute late', async () => {
    const a = start();
    await a.minutes(1);
    expect(a.kinds()).toEqual(['0']);
    // From now on the battery does not answer: the write stays open.
    const live = (
      a.x.service as unknown as {
        live: {
          deps: { battery: () => LiveBattery | null };
          minute: (...x: unknown[]) => Promise<unknown>;
          sunMinute: (...x: unknown[]) => Promise<void>;
        };
      }
    ).live;
    const battery = live.deps.battery;
    let answer = null as (() => void) | null;
    live.deps.battery = () => {
      const b = battery();
      return (
        b && {
          ...b,
          mode: () => b.mode(),
          targetPower: () => b.targetPower(),
          apply: cmd =>
            new Promise(resolve => {
              answer = () => void b.apply(cmd).then(resolve);
            }),
        }
      );
    };
    const minute = vi.spyOn(live, 'minute');
    const looks = vi.spyOn(live, 'sunMinute');
    for (let i = 0; i < 6 && answer === null; i++) await a.minutes(1, false);
    expect(answer).not.toBeNull();
    const checks = minute.mock.calls.length;
    const seen = looks.mock.calls.length;
    await a.minutes(3, false);
    expect(minute.mock.calls.length).toBe(checks + 3);
    expect(looks.mock.calls.length).toBe(seen); // never two at a time
    answer!();
    await a.minutes(2, false);
    expect(looks.mock.calls.length).toBeGreaterThan(seen);
    expect(a.view()?.phase).toBe('on');
  });

  it('switched to Schaduw meanwhile: closed, and the battery keeps self-consumption', async () => {
    const a = start();
    await a.minutes(8);
    a.x.settings.set('emsMode', 'shadow');
    await a.minutes(6);
    expect(a.x.w.a.mode).toBe('self');
    expect(a.x.s.getMeta('emsLiveDue') ?? '').toBe('');
    expect(a.view()?.rows.at(-1)).toMatchObject({ why: 'live' });
  });

  it('in Schaduw on paper: the log fills, nothing is written', async () => {
    const a = start({ mode: 'shadow' });
    a.x.w.a.mode = 'homey'; // another steering holds the battery
    await a.minutes(9);
    expect(a.x.w.a.writes).toEqual([]);
    expect(a.view()).toMatchObject({ phase: 'on', paper: true });
    expect(a.view()?.rows[0]).toMatchObject({ p: 1, w: expect.any(Number) });
    a.x.settings.set('emsMode', 'off');
    await a.minutes(1);
    expect(a.view()).toMatchObject({ phase: 'idle' });
  });

  it('a meter that is gone ends it, also when Homey gives an error', async () => {
    const a = start();
    await a.minutes(8);
    const deps = (
      a.x.service as unknown as {
        deps: { device: (id: string) => Promise<DeviceSnapshot | null> };
      }
    ).deps;
    const was = deps.device;
    deps.device = async id => {
      if (id === ID.p1) throw new Error('Not Found');
      return was(id);
    };
    await a.minutes(2);
    expect(a.kinds().at(-1)).toBe('0');
    expect(a.view()?.rows[0]?.why).toBe('data');
  });

  it.each([
    ['holding is a choice of the week schedule', { base: 'hold', blocks: [] }],
    ['the user wants no discharging', { base: 'no_discharge', blocks: [] }],
  ])('not when %s', async (_n, schedule) => {
    const a = start({}, true, schedule);
    await a.minutes(12);
    expect(a.kinds()).not.toContain('self');
  });

  it('a shared group without a reading leaves no room', async () => {
    const a = start({
      group: { shared: true, amps: 16, plugs: [], intervene: false },
    });
    await a.minutes(12);
    expect(a.kinds()).not.toContain('self');
  });

  it('with two batteries it stays off, and the status says so', async () => {
    const a = start({ second: true, saved: USE_A });
    await a.minutes(12);
    expect(a.kinds()).not.toContain('self');
    expect(a.view()).toMatchObject({ on: true, blocked: true, phase: 'idle' });
  });

  it('off (the default): no look, nothing kept, nothing in the status', async () => {
    for (const on of [null, false, 'yes']) {
      const a = start({}, on);
      await a.minutes(12);
      expect(a.kinds()).toEqual(['0']);
      expect(a.view()).toBeNull();
      expect(a.x.service.status().steer).not.toHaveProperty('sun');
      expect(a.x.s.getMeta(SUN_HOLD_META)).toBeNull();
    }
  });
});

describe('the readings of a look', () => {
  const NOW = Date.parse('2027-04-10T10:00:00Z');
  const ref = (deviceId: string, capability = 'measure_power') => ({
    deviceId,
    capability,
  });
  const dev = (caps: Record<string, [unknown, number | null]>, ok = true) =>
    ({
      available: ok,
      capabilities: Object.fromEntries(
        Object.entries(caps).map(([k, [value, age]]) => [
          k,
          {
            value,
            lastUpdated:
              age === null ? null : new Date(NOW - age * 1000).toISOString(),
          },
        ])
      ),
    }) as unknown as DeviceSnapshot;

  it('values with their age; a device that is gone has none', async () => {
    const devices: Record<string, DeviceSnapshot> = {
      p1: dev({ measure_power: [-420, 3] }),
      sock: dev({ measure_power: [38, null] }, false),
      bat: dev({
        measure_battery: [55, 40],
        battery_last_update: ['2027-04-10 11:59:20', null],
      }),
    };
    const get = async (id: string) => {
      if (!(id in devices)) throw new Error('Not Found');
      return devices[id]!;
    };
    const refs = {
      p1: ref('p1'),
      socket: ref('sock'),
      soc: ref('bat', 'measure_battery'),
    };
    const zone = 'Europe/Amsterdam';
    expect(await readForSun(refs, get, () => NOW, zone)).toEqual({
      p1W: -420,
      p1AgeS: 3,
      socketW: null,
      socketAgeS: null,
      soc: 55,
      dataAgeS: 40,
    });
    devices.sock = dev({ measure_power: [537, 7300] });
    expect(await readForSun(refs, get, () => NOW, zone)).toMatchObject({
      socketW: 537,
      socketAgeS: 7300,
    });
    expect(
      await readForSun({ p1: ref('x'), socket: null }, get, () => NOW, zone)
    ).toEqual({
      p1W: null,
      p1AgeS: null,
      socketW: null,
      socketAgeS: null,
      soc: null,
      dataAgeS: null,
    });
  });

  it('room on the group: the limit less the margin, or none when not known', () => {
    const reading = { at: NOW, limitW: 3680, groupW: 1000 } as GroupReading;
    const g = { reading, cap: null, out: null };
    expect(sunRoom(false, null, NOW)).toBeNull();
    expect(sunRoom(true, g, NOW)).toBe(2480);
    expect(sunRoom(true, null, NOW)).toBe(0);
    expect(sunRoom(true, g, NOW + 4 * MIN)).toBe(0);
    expect(sunRoom(true, { ...g, cap: { w: 0 } }, NOW)).toBe(0);
    expect(sunRoom(true, { ...g, out: { names: [] } }, NOW)).toBe(0);
    expect(
      sunRoom(true, { ...g, reading: { ...reading, groupW: null } }, NOW)
    ).toBe(0);
  });
});
