import { describe, expect, it } from 'vitest';
import type { SignalRow } from '../db/types';
import { DONE_META_KEY, NO_LOG_META_KEY } from '../recorder/backfill';
import { HOUSE_SIDE, type RoleRef } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  batteryOwnW,
  BOTH_MAX_QUARTERS,
  checkReplace,
  DEVICE_ALIASES_META,
  DEVICE_MERGES_META_KEY,
  devicesWithTask,
  GOOD_META,
  mergesAfter,
  metasAfterReplace,
  oldState,
  readDeviceAliases,
  replaceCandidates,
  REPLACE_METAS,
  REPLACE_SETTINGS,
  settingsAfterReplace,
  STALE_META,
  targetOf,
  type ReplaceInput,
  type ReplaceTarget,
  type SettingsBag,
} from './device-replace';
import { readApplianceSettings } from './appliances';
import { GRID_FAILOVER_META } from './grid-failover';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const MIN = 60_000;
const OWN = 'homey:app:nl.syscheck.ems:';
const BAT = '11111111-1111-4111-8111-111111111111';
const OLD = '22222222-2222-4222-8222-222222222222';
const NEW = '33333333-3333-4333-8333-333333333333';
const P1 = '44444444-4444-4444-8444-444444444444';
const SUN = '55555555-5555-4555-8555-555555555555';
const FRONT = '66666666-6666-4666-8666-666666666666';
const KID = '77777777-7777-4777-8777-777777777777';

function dev(
  id: string,
  name: string,
  caps: Record<string, unknown>,
  o: Partial<DeviceSnapshot> & { agoMs?: number | null } = {}
): DeviceSnapshot {
  const { agoMs = 10_000, ...rest } = o;
  return {
    id,
    name,
    zoneId: null,
    className: 'socket',
    driverId: 'homey:app:other:plug',
    available: true,
    capabilities: Object.fromEntries(
      Object.entries(caps).map(([k, value]) => [
        k,
        {
          id: k,
          type: 'number' as const,
          title: k,
          units: 'W',
          value,
          getable: true,
          lastUpdated:
            agoMs === null ? null : new Date(NOW - agoMs).toISOString(),
        },
      ])
    ),
    ...rest,
  };
}

const row = (deviceId: string, capability: string, id = 1): SignalRow => ({
  id,
  key: `${deviceId}/${capability}`,
  deviceId,
  capability,
  deviceName: 'Oude naam',
  title: capability,
  units: 'W',
  kind: 'gauge',
  firstSeen: 1,
  lastSeen: 2,
});

const battery = (w: number, extra: Record<string, unknown> = {}) =>
  dev(
    BAT,
    'Thuisaccu',
    { measure_power: w, measure_battery: 50, ...extra },
    { className: 'battery', driverId: `${OWN}battery` }
  );
const dead = dev(
  OLD,
  'Wasmachine',
  { measure_power: 800 },
  { agoMs: 11 * MIN }
);
const fresh = dev(NEW, 'Nieuwe stekker', { measure_power: 12, onoff: true });

const roles = (current: Record<string, RoleRef[]>) => ({
  current,
  history: [],
});
const ref = (deviceId: string, capability = 'measure_power'): RoleRef => ({
  deviceId,
  capability,
});

const input = (o: Partial<ReplaceInput> = {}): ReplaceInput => ({
  nowMs: NOW,
  from: OLD,
  to: NEW,
  devices: [dead, fresh],
  signals: [row(OLD, 'measure_power')],
  settings: {},
  busy: null,
  cutS: 1_000_000,
  bothQuarters: 0,
  appliance: null,
  ...o,
});
const blocks = (o: Partial<ReplaceInput>) => checkReplace(input(o)).blocks;

describe('may this plug take the place of that one', () => {
  it('says how the old one is doing', () => {
    const at = (agoMs: number, o = {}) =>
      oldState(dev('x', 'x', { measure_power: 1 }, { agoMs, ...o }), NOW);
    expect(oldState(undefined, NOW)).toBe('gone');
    expect(oldState(dev('x', 'x', {}), NOW)).toBe('empty');
    expect(at(9 * MIN)).toBe('alive');
    // Just unplugged: Homey still has a value of a minute ago.
    expect(at(1 * MIN, { available: false })).toBe('alive');
    expect(at(10 * MIN)).toBe('silent');
    expect(at(48 * 60 * MIN)).toBe('stopped');
    const never = { agoMs: null };
    expect(oldState(dev('x', 'x', { a: 1 }, never), NOW)).toBe('alive');
    expect(
      oldState(dev('x', 'x', { a: 1 }, { ...never, available: false }), NOW)
    ).toBe('silent');
  });

  // The owner, 02-01-2027: a HomeWizard plug that was pulled out: its app goes
  // on writing why it cannot reach it, now a time-out and then another error.
  it('0.7.8: pulled out, while its app goes on writing errors', () => {
    const text = (id: string, value: unknown, agoMs: number) => ({
      [id]: {
        id,
        type: 'string' as const,
        title: id,
        units: null,
        value,
        getable: true,
        lastUpdated: new Date(NOW - agoMs).toISOString(),
      },
    });
    const out = (agoMs: number, o: Partial<DeviceSnapshot> = {}) => {
      const d = dev(OLD, 'S2400 oud', { measure_power: 34 }, { agoMs });
      return {
        ...d,
        available: false,
        capabilities: {
          ...d.capabilities,
          ...text('connection_error', 'TIMEOUT', 1_000),
          ...text('alarm_connectivity', true, 1_000),
        },
        ...o,
      };
    };
    const check = (d: DeviceSnapshot, more: Partial<ReplaceInput> = {}) =>
      checkReplace(input({ devices: [d, fresh], ...more }));
    expect(check(out(25 * MIN))).toMatchObject({ ok: true, blocks: [] });
    // A moment ago: from when, not "still measuring".
    const soon = check(out(4 * MIN));
    expect(soon.blocks).toEqual(['old_alive']);
    expect(soon.old).toMatchObject({
      lastMs: NOW - 4 * MIN,
      freeMs: NOW + 6 * MIN,
    });
    // An app that goes on writing the power too: by when Homey lost it.
    const keeps = out(5_000);
    expect(check(keeps).blocks).toEqual(['old_alive']);
    expect(check(keeps, { oldAwayMs: NOW - 10 * MIN }).ok).toBe(true);
    // Reachable: that moment says nothing (any more).
    const back = check(
      { ...keeps, available: true },
      { oldAwayMs: NOW - 10 * MIN }
    );
    expect(back.blocks).toEqual(['old_alive']);
    expect(back.old.freeMs).toBeUndefined();
  });

  it('0.7.8: says whether the new one is recorded by itself', () => {
    expect(checkReplace(input()).records).toBeUndefined();
    const recSelection = {
      devices: { [OLD]: { name: 'x', caps: ['measure_power'] } },
    };
    expect(checkReplace(input({ settings: { recSelection } })).records).toBe(
      true
    );
  });

  it('a plug that stopped, by a fresh one: yes', () => {
    const c = checkReplace(input());
    expect(c).toMatchObject({
      ok: true,
      blocks: [],
      warns: [],
      steers: false,
      old: { name: 'Wasmachine', state: 'silent' },
      new: { name: 'Nieuwe stekker', w: 12 },
      moves: [{ k: 'data', untilS: 1_000_000 }],
    });
    // Also one that Homey no longer has.
    expect(checkReplace(input({ devices: [fresh] }))).toMatchObject({
      ok: true,
      old: { name: 'Oude naam', state: 'gone' },
    });
  });

  it.each<[string, Partial<ReplaceInput>, string[]]>([
    ['the same device', { to: OLD, devices: [dead] }, ['same', 'new_quiet']],
    ['another one is not finished', { busy: { from: 'a', to: 'b' } }, ['busy']],
    ['this one is not finished', { busy: { from: OLD, to: NEW } }, []],
    [
      'nobody knows the old one',
      { devices: [fresh], signals: [] },
      ['old_unknown', 'new_no_fit'],
    ],
    [
      'the old one still measures',
      { devices: [{ ...dead, ...dev(OLD, 'x', { measure_power: 1 }) }, fresh] },
      ['old_alive'],
    ],
    [
      'the old one is a battery',
      { from: BAT, devices: [battery(0), fresh], signals: [] },
      ['old_battery'],
    ],
    [
      'a battery that is gone, by what was recorded',
      {
        devices: [fresh],
        signals: [row(OLD, 'measure_power'), row(OLD, 'measure_battery', 2)],
      },
      ['old_battery'],
    ],
    ['the new one is not in Homey', { devices: [dead] }, ['new_gone']],
    [
      'the new one cannot be reached',
      { devices: [dead, { ...fresh, available: false }] },
      ['new_away'],
    ],
    [
      'the new one has no value',
      { devices: [dead, dev(NEW, 'n', { measure_power: null })] },
      ['new_no_value'],
    ],
    [
      'the new one is quiet',
      {
        devices: [
          dead,
          dev(NEW, 'n', { measure_power: 0 }, { agoMs: 6 * MIN }),
        ],
      },
      ['new_quiet'],
    ],
    [
      'the new one measures no power',
      { devices: [dead, dev(NEW, 'n', { onoff: true })] },
      ['new_no_power'],
    ],
    [
      "the new one is this app's own battery",
      {
        to: BAT,
        devices: [dead, battery(0)],
      },
      ['new_own'],
    ],
    [
      'the new one copies another meter',
      {
        devices: [
          dead,
          { ...fresh, driverId: 'homey:app:com.gruijter.powerhour:power' },
        ],
      },
      ['new_own'],
    ],
    [
      'the new one has a task',
      { settings: { roles: roles({ grid: [ref(NEW)] }) } },
      ['new_role'],
    ],
    [
      'both measured for more than two days',
      { bothQuarters: BOTH_MAX_QUARTERS + 1 },
      ['both_measured'],
    ],
    ['both measured for two days', { bothQuarters: BOTH_MAX_QUARTERS }, []],
  ])('%s', (_name, o, want) => {
    const c = checkReplace(input(o));
    expect(c.blocks).toEqual(want);
    expect(c.ok).toBe(want.length === 0);
  });

  it('the new one must fit the task of the old one', () => {
    const sensor = dev(
      OLD,
      'Sensor',
      { measure_temperature: 9 },
      { agoMs: 1e9 }
    );
    const o = {
      devices: [sensor, fresh],
      signals: [],
      settings: {
        roles: roles({ temp_battery: [ref(OLD, 'measure_temperature')] }),
      },
    };
    expect(blocks(o)).toEqual(['new_no_fit']);
    const good = dev(NEW, 'Sensor 2', { measure_temperature: 9.5 });
    expect(
      checkReplace(input({ ...o, devices: [sensor, good] }))
    ).toMatchObject({
      ok: true,
      steers: false,
      moves: [{ k: 'task', task: 'temperature' }],
    });
    // A plug read through the battery is never the grid meter.
    const own = { ...fresh, driverId: `${OWN}plug` };
    expect(
      blocks({
        devices: [dead, own],
        settings: { roles: roles({ grid: [ref(OLD)] }) },
      })
    ).toEqual(['new_no_fit']);
    expect(blocks({ devices: [dead, own] })).toEqual([]);
    // Its own P1 meter may take over from another grid meter.
    const p1 = { ...fresh, driverId: `${OWN}p1meter` };
    expect(
      blocks({
        devices: [dead, p1],
        settings: { roles: roles({ grid: [ref(OLD)] }) },
      })
    ).toEqual([]);
    expect(blocks({ devices: [dead, p1] })).toEqual(['new_own']);
  });

  it("the battery's plug must agree with the battery itself", () => {
    const at = (
      w: number,
      own: number,
      extra: DeviceSnapshot[] = [],
      pv?: RoleRef[]
    ) =>
      checkReplace(
        input({
          devices: [
            dead,
            dev(NEW, 'n', { measure_power: w }),
            battery(own),
            ...extra,
          ],
          settings: {
            roles: roles({
              [`battery_meter:${BAT}`]: [ref(OLD)],
              ...(pv ? { pv_dc: pv } : {}),
            }),
          },
        })
      );
    expect(at(2350, 2300)).toMatchObject({
      ok: true,
      steers: true,
      otherW: 2300,
      warns: [],
      moves: [{ k: 'data' }, { k: 'task', task: 'battery' }],
    });
    // 15 % of 2 300 W is 345 W.
    expect(at(1956, 2300).blocks).toEqual([]);
    expect(at(1954, 2300).blocks).toEqual(['battery_differs']);
    expect(at(0, 2300).blocks).toEqual(['battery_differs']);
    expect(at(-600, -620).blocks).toEqual([]);
    expect(at(600, -620).blocks).toEqual(['battery_differs']);
    // Standing still says nothing.
    expect(at(0, 149)).toMatchObject({ ok: true, warns: ['battery_still'] });
    // The sun on its own panels does not pass the plug.
    const sun = dev(
      SUN,
      'Panelen',
      { measure_power: 900 },
      { driverId: `${OWN}pv` }
    );
    expect(at(1400, 2300, [sun], [ref(SUN)])).toMatchObject({
      ok: true,
      otherW: 1400,
    });
    // A reading of the battery that is old says nothing either.
    const stale = checkReplace(
      input({
        devices: [
          dead,
          dev(NEW, 'n', { measure_power: 0 }),
          {
            ...battery(2300),
            ...dev(
              BAT,
              'a',
              { measure_power: 2300 },
              { agoMs: 6 * MIN, driverId: `${OWN}battery` }
            ),
          },
        ],
        settings: { roles: roles({ [`battery_meter:${BAT}`]: [ref(OLD)] }) },
      })
    );
    expect(stale.warns).toEqual(['battery_still']);
  });

  it('a grid meter must agree with a second one, or with the battery', () => {
    const at = (w: number, others: DeviceSnapshot[], grid: RoleRef[]) =>
      checkReplace(
        input({
          devices: [
            dead,
            dev(NEW, 'n', {
              measure_power: w,
              'meter_power.consumed': 1,
              'meter_power.returned': 1,
            }),
            ...others,
          ],
          settings: { roles: roles({ grid }) },
        })
      );
    const second = dev(P1, 'P1', { measure_power: 3000 });
    const two = [ref(OLD), ref(P1)];
    expect(at(3290, [second], two)).toMatchObject({
      ok: true,
      otherW: 3000,
      warns: [],
      moves: [{ k: 'data' }, { k: 'task', task: 'grid' }],
    });
    expect(at(3310, [second], two).blocks).toEqual(['grid_differs']);
    const bat = battery(0, { 'measure_power.grid': 400 });
    expect(at(590, [bat], [ref(OLD)])).toMatchObject({ blocks: [], warns: [] });
    expect(at(610, [bat], [ref(OLD)]).blocks).toEqual(['grid_differs']);
    // With little use a meter that shows nothing falls within the margin: the
    // app says that it could not compare them.
    for (const w of [150, 190, -190]) {
      const little = battery(0, { 'measure_power.grid': w });
      expect(at(0, [little], [ref(OLD)]), `${w}`).toMatchObject({
        ok: true,
        warns: ['grid_still'],
      });
    }
    expect(
      at(3, [battery(0, { 'measure_power.grid': 399 })], [ref(OLD)]).blocks
    ).toEqual(['grid_differs']);
    // Nothing to compare it with: then only the question to the user.
    expect(at(9999, [], [ref(OLD)])).toMatchObject({ ok: true, otherW: null });
    // Without meter readings for taken and returned the app says so.
    const bare = checkReplace(
      input({ settings: { roles: roles({ grid: [ref(P1), ref(OLD)] }) } })
    );
    expect(bare).toMatchObject({
      warns: ['no_counters'],
      moves: [{ k: 'data' }, { k: 'task', task: 'grid_backup' }],
    });
  });

  it('a power that is not in watts is no power for this app', () => {
    const inUnits = (units: string | null) => {
      const d = dev(NEW, 'n', { measure_power: 0.15 });
      d.capabilities.measure_power!.units = units;
      return blocks({ devices: [dead, d] });
    };
    expect(inUnits('kW')).toEqual(['new_no_fit']);
    for (const units of ['W', ' w ', 'Watt', null]) {
      expect(inUnits(units), `${units}`).toEqual([]);
    }
  });

  it('the user gave the new one the task already: the rest moves after all', () => {
    const task = `battery_meter:${BAT}`;
    const past = (role: string, deviceId: string) => ({
      role,
      ...ref(deviceId),
      from: 1,
      to: 2,
    });
    const given = {
      current: { [task]: [ref(NEW)] },
      history: [past(task, OLD)],
    };
    // The old one is gone from Homey; what it measured is still there.
    const c = checkReplace(
      input({ devices: [fresh], settings: { roles: given } })
    );
    expect(c).toMatchObject({
      ok: true,
      blocks: [],
      moves: [{ k: 'data', untilS: 1_000_000 }],
    });
    const list = (r: unknown, devices = [fresh]) =>
      replaceCandidates(OLD, {
        devices,
        signals: [row(OLD, 'measure_power')],
        settings: { roles: r },
        seen: {},
        hints: [],
      }).map(x => x.id);
    expect(list(given)).toEqual([NEW]);
    // The task stays as it is, and is not given twice.
    expect(
      settingsAfterReplace({ roles: given }, OLD, targetOf(fresh), 1000, {
        paired: false,
        role: null,
      }).roles
    ).toBeUndefined();
    // This app's own P1 meter as well: it has the task it is made for.
    const p1 = { ...fresh, driverId: `${OWN}p1meter` };
    const grid = {
      current: { grid: [ref(NEW)] },
      history: [past('grid', OLD)],
    };
    expect(blocks({ devices: [p1], settings: { roles: grid } })).toEqual([]);
    expect(list(grid, [p1])).toEqual([NEW]);
    // Never had that task, or still has one: another device's.
    for (const r of [
      { current: given.current, history: [] },
      { current: given.current, history: [past('grid', OLD)] },
      {
        current: { ...given.current, grid: [ref(OLD)] },
        history: given.history,
      },
    ]) {
      expect(blocks({ devices: [fresh], settings: { roles: r } })).toEqual([
        'new_role',
      ]);
    }
  });

  it('lists what moves, and only what there is', () => {
    const c = checkReplace(
      input({
        appliance: { role: 'shift', runs: 14 },
        settings: {
          appliances: {
            devices: {
              [OLD]: { parent: FRONT, noAdvice: true },
              [KID]: { parent: OLD },
              [NEW]: { parent: OLD },
            },
          },
          lamps: { devices: { lamp1: { w: 5, parent: OLD } } },
          emsGroup: { shared: true, amps: 16, plugs: [OLD, KID] },
          solarPlanes: [
            { name: 'Dak', kwp: 2, tilt: 45, compass: 90, measured: ref(OLD) },
          ],
          emsPlanned: [{ id: OLD, startMs: NOW, setAtMs: NOW, src: 'page' }],
          emsAway: { periods: [], keepOn: [OLD] },
        },
        devices: [
          dead,
          fresh,
          dev(FRONT, 'Verdeelstekker', { measure_power: 1 }),
        ],
      })
    );
    expect(c.moves).toEqual([
      { k: 'data', untilS: 1_000_000 },
      { k: 'learned', n: 14 },
      { k: 'role', role: 'shift', noAdvice: true },
      { k: 'behind', name: 'Verdeelstekker' },
      { k: 'kids', n: 2 },
      { k: 'group' },
      { k: 'plane', name: 'Dak' },
      { k: 'planned' },
      { k: 'away' },
      { k: 'flows' },
    ]);
    expect(c.steers).toBe(true);
  });

  it('right after a start the class in Homey says what kind it is', () => {
    const washer = { ...dead, className: 'dishwasher' };
    expect(checkReplace(input({ devices: [washer, fresh] })).moves).toEqual([
      { k: 'data', untilS: 1_000_000 },
      { k: 'role', role: 'shift', noAdvice: false },
      { k: 'flows' },
    ]);
  });

  it('the code changes with what moves, not with a measured number', () => {
    const code = (o: Partial<ReplaceInput>) => checkReplace(input(o)).code;
    const base = code({});
    expect(code({ cutS: 2_000_000, nowMs: NOW + 1000 })).toBe(base);
    expect(
      code({
        devices: [
          dead,
          dev(NEW, 'Nieuwe stekker', { measure_power: 900, onoff: true }),
        ],
      })
    ).toBe(base);
    const runs = (n: number) => code({ appliance: { role: 'fixed', runs: n } });
    expect(runs(3)).toBe(runs(4));
    expect(runs(3)).not.toBe(base);
    expect(
      code({ settings: { emsGroup: { shared: true, amps: 16, plugs: [OLD] } } })
    ).not.toBe(base);
    expect(code({ to: KID, devices: [dead, { ...fresh, id: KID }] })).not.toBe(
      base
    );
  });

  it('offers the likeliest new plug first', () => {
    const other = dev(KID, 'Aardlek', { measure_power: 5 });
    const list = replaceCandidates(OLD, {
      devices: [
        dead,
        dev(P1, 'Zolder', { measure_power: 5 }),
        other,
        fresh,
        battery(0),
        dev(SUN, 'Weg', { measure_power: 5 }, { available: false }),
        dev(FRONT, 'Sensor', { measure_temperature: 5 }),
      ],
      signals: [row(OLD, 'measure_power')],
      settings: { roles: roles({}) },
      seen: { [P1]: 0, [KID]: 0, [NEW]: NOW },
      hints: [{ id: KID, oldId: OLD, oldName: 'x' }],
    });
    expect(list).toEqual([
      { id: KID, name: 'Aardlek', hint: true },
      { id: NEW, name: 'Nieuwe stekker', hint: false },
      { id: P1, name: 'Zolder', hint: false },
    ]);
  });

  it('knows which meters with a task can be replaced', () => {
    expect(
      devicesWithTask(
        {
          current: {
            grid: [ref(P1), ref(OLD), ref(BAT, 'measure_power.grid')],
            [`battery_meter:${BAT}`]: [ref(KID)],
            pv_ac: [ref(OLD)],
            price: [ref(SUN, 'meter_price_h0')],
          },
          history: [],
        },
        [
          dev(P1, 'P1', {}),
          dead,
          battery(0),
          dev(
            SUN,
            'Prijs',
            {},
            { driverId: 'homey:app:com.gruijter.powerhour:dap' }
          ),
        ],
        [row(KID, 'measure_power')]
      )
    ).toEqual([
      { id: P1, name: 'P1', tasks: ['grid'] },
      { id: OLD, name: 'Wasmachine', tasks: ['grid_backup', 'solar'] },
      { id: KID, name: 'Oude naam', tasks: ['battery'] },
    ]);
  });

  it("the battery's own reading at its plug, less the sun on it", () => {
    const read =
      (v: Record<string, number | null>) => (id: string, c: string) =>
        v[`${id}/${c}`] ?? null;
    const r = { current: { pv_dc: [ref(SUN)] }, history: [] };
    const both = read({
      [`${BAT}/measure_power`]: 900,
      [`${SUN}/measure_power`]: 700,
    });
    expect(batteryOwnW(both, r, BAT, 1)).toMatchObject({ w: 200, sure: true });
    // Whose sun is it? Then the higher number, which is on the safe side of
    // the group; for the main connection it is the lower one.
    expect(batteryOwnW(both, r, BAT, 2)).toEqual({
      w: 900,
      low: 200,
      sure: false,
    });
    const noSun = read({ [`${BAT}/measure_power`]: 900 });
    expect(batteryOwnW(noSun, r, BAT, 1)).toMatchObject({
      w: 900,
      sure: false,
    });
    expect(batteryOwnW(noSun, null, BAT, 1)).toMatchObject({
      w: 900,
      sure: true,
    });
    expect(batteryOwnW(read({}), r, BAT, 1)).toMatchObject({
      w: null,
      sure: true,
    });
    // At night there is no sun to divide: also with two batteries the reading
    // is sure, so the check of a new plug ends within a day.
    const night = (sunW: number) =>
      batteryOwnW(
        read({
          [`${BAT}/measure_power`]: 1000,
          [`${SUN}/measure_power`]: sunW,
        }),
        r,
        BAT,
        2
      );
    expect(night(0)).toMatchObject({ w: 1000, sure: true });
    expect(night(50)).toMatchObject({ w: 1000, sure: true });
    expect(night(51)).toMatchObject({ w: 1000, sure: false });
    // 0.7.2: the battery without its own panels, when the app has that: sure
    // with two batteries, and without a solar device in Homey.
    const side = read({
      [`${BAT}/measure_power`]: 900,
      [`${SUN}/measure_power`]: 700,
      [`${BAT}/${HOUSE_SIDE}`]: -50,
    });
    for (const [roles, n] of [
      [r, 1],
      [r, 2],
      [null, 1],
    ] as const) {
      expect(batteryOwnW(side, roles, BAT, n)).toEqual({
        w: -50,
        low: -50,
        sure: true,
      });
    }
  });
});

const target: ReplaceTarget = targetOf(fresh);
const after = (
  all: SettingsBag,
  o: Parameters<typeof settingsAfterReplace>[4] = { paired: false, role: null }
): SettingsBag => ({
  ...all,
  ...settingsAfterReplace(all, OLD, target, 1000, o),
});

describe('the settings after a replacement', () => {
  it('the plug takes its place in the line, never behind itself', () => {
    const appl = (devices: Record<string, unknown>) =>
      (after({ appliances: { devices } }).appliances as { devices: unknown })
        .devices;
    expect(
      appl({
        [OLD]: { role: 'shift', parent: FRONT, noAdvice: true },
        [KID]: { role: 'fixed', parent: OLD },
      })
    ).toEqual({
      [KID]: { role: 'fixed', parent: NEW },
      [NEW]: { role: 'shift', parent: FRONT, noAdvice: true },
    });
    // The new one sat in front of the old one, or behind it.
    expect(appl({ [OLD]: { role: 'fixed', parent: NEW } })).toEqual({
      [NEW]: { role: 'fixed' },
    });
    expect(appl({ [NEW]: { parent: OLD } })).toEqual({});
    // Old behind A, A behind the new one: that would be a circle.
    expect(appl({ [OLD]: { parent: KID }, [KID]: { parent: NEW } })).toEqual({
      [KID]: { parent: NEW },
    });
  });

  it('hides the old one while Homey has it, and never the new one', () => {
    const all = {
      appliances: {
        devices: {
          [OLD]: { hidden: true },
          [NEW]: { hidden: true, role: 'shift' },
        },
      },
    };
    expect(after(all, { paired: true, role: null }).appliances).toEqual({
      devices: { [OLD]: { hidden: true }, [NEW]: { role: 'shift' } },
    });
    expect(after(all).appliances).toEqual({
      devices: { [NEW]: { role: 'shift' } },
    });
  });

  it('keeps what kind of device it was when only its class said so', () => {
    // A washing machine by its class in Homey; the new plug is a plug there.
    expect(after({}, { paired: false, role: 'shift' }).appliances).toEqual({
      devices: { [NEW]: { role: 'shift' } },
    });
    // The new one is the same by itself: nothing to write down.
    expect(
      settingsAfterReplace({}, OLD, target, 1, { paired: false, role: 'fixed' })
    ).toEqual({});
  });

  it('the same place in the group, the same slot of a task', () => {
    const all = after({
      emsGroup: {
        shared: true,
        amps: 16,
        plugs: [KID, OLD, FRONT],
        intervene: true,
      },
      roles: roles({ grid: [ref(P1), ref(OLD)], pv_ac: [ref(OLD)] }),
    });
    expect(all.emsGroup).toEqual({
      shared: true,
      amps: 16,
      plugs: [KID, NEW, FRONT],
      intervene: true,
    });
    expect(all.roles).toEqual({
      current: { grid: [ref(P1), ref(NEW)], pv_ac: [ref(NEW)] },
      history: [
        { role: 'grid', ...ref(NEW), from: 1000, to: null },
        { role: 'pv_ac', ...ref(NEW), from: 1000, to: null },
      ],
    });
  });

  it("the battery's plug never stands in the group list as well", () => {
    // The guard adds it to the plugs in the list: it would count twice.
    const group = (plugs: string[], role = `battery_meter:${BAT}`) =>
      (
        after({
          emsGroup: { shared: true, amps: 16, plugs, intervene: false },
          roles: roles({ [role]: [ref(OLD)] }),
        }).emsGroup as { plugs: string[] }
      ).plugs;
    // The user had ticked the new plug there before it got its task.
    expect(group([KID, NEW])).toEqual([KID]);
    expect(group([OLD, KID, NEW])).toEqual([KID]);
    // Another task says nothing about the group.
    expect(group([KID, NEW], 'pv_ac')).toEqual([KID, NEW]);
    // The task had moved already when the app stopped: the list follows.
    const { emsGroup } = after({
      emsGroup: { shared: true, amps: 16, plugs: [NEW, KID], intervene: false },
      roles: roles({ [`battery_meter:${BAT}`]: [ref(NEW)] }),
    });
    expect(emsGroup).toMatchObject({ plugs: [KID] });
  });

  it('takes the value that fits when the new device has another one', () => {
    const r = after({
      roles: roles({
        solar_forecast: [ref(OLD, 'measure_pvf_energy_tomorrow')],
      }),
    });
    expect(r.roles).toMatchObject({
      current: { solar_forecast: [{ deviceId: NEW }] },
    });
    const t = { ...target, caps: ['meter_kwh_forecast.tomorrow'] };
    expect(
      settingsAfterReplace(
        {
          roles: roles({
            solar_forecast: [ref(OLD, 'measure_pvf_energy_tomorrow')],
          }),
        },
        OLD,
        t,
        1,
        { paired: false, role: null }
      ).roles
    ).toMatchObject({
      current: { solar_forecast: [ref(NEW, 'meter_kwh_forecast.tomorrow')] },
    });
  });

  it('ticks, a run set ready, Not at home, roof planes and lamps', () => {
    const all = after({
      recSelection: {
        devices: {
          [OLD]: { name: 'Oud', caps: ['measure_power', 'measure_voltage'] },
          [NEW]: { name: 'x', caps: ['onoff'] },
        },
      },
      emsPlanned: [{ id: OLD, startMs: 5, setAtMs: 4, src: 'page' }],
      emsAway: {
        periods: [{ fromMs: 1 }],
        keepOn: [KID, OLD, NEW],
        manualW: 90,
      },
      solarPlanes: JSON.stringify([{ name: 'Dak', measured: ref(OLD) }, 5]),
      lamps: { devices: { l1: { w: 5, parent: OLD }, [OLD]: { w: 3 } } },
    });
    expect(all.recSelection).toEqual({
      devices: {
        // Only values the new plug has.
        [NEW]: { name: 'Nieuwe stekker', caps: ['onoff', 'measure_power'] },
      },
    });
    expect(all.emsPlanned).toEqual([
      { id: NEW, startMs: 5, setAtMs: 4, src: 'page' },
    ]);
    expect(all.emsAway).toEqual({
      periods: [{ fromMs: 1 }],
      keepOn: [KID, NEW],
      manualW: 90,
    });
    expect(JSON.parse(all.solarPlanes as string)).toEqual([
      { name: 'Dak', measured: ref(NEW) },
      5,
    ]);
    // A plug that measures needs no estimate of its own.
    expect(all.lamps).toEqual({ devices: { l1: { w: 5, parent: NEW } } });
  });

  it('the plug that ended the name of a peak, and those that are not it', () => {
    const kettle = { name: 'Waterkoker', w: 1950, minutes: 3 };
    const oven = { name: 'Oven', w: 2500, minutes: 20 };
    expect(
      after({
        peakNames: [
          { ...oven, no: [KID, OLD, NEW] },
          { ...kettle, until: 1000, plug: OLD },
        ],
      }).peakNames
    ).toEqual([
      { ...oven, no: [KID, NEW] },
      { ...kettle, until: 1000, plug: NEW },
    ]);
    // 0.7.2: the plug that stopped, of which it is the device, or is not.
    expect(
      after({
        peakNames: [
          { ...kettle, lost: OLD, from: 1000 },
          { ...oven, name: '', not: OLD },
          { ...oven, name: '', not: KID },
        ],
      }).peakNames
    ).toEqual([
      { ...kettle, lost: NEW, from: 1000 },
      { ...oven, name: '', not: NEW },
      { ...oven, name: '', not: KID },
    ]);
    // Without the old plug in it nothing is written.
    expect(
      settingsAfterReplace(
        { peakNames: [{ ...kettle, no: [KID] }] },
        OLD,
        target,
        2000,
        { paired: false, role: null }
      ).peakNames
    ).toBeUndefined();
  });

  it('a lamp without a meter takes over its watts', () => {
    const lamp: ReplaceTarget = { ...target, caps: ['onoff', 'dim'] };
    expect(
      settingsAfterReplace(
        { lamps: { devices: { [OLD]: { w: 16.5, off: 0.4, parent: NEW } } } },
        OLD,
        lamp,
        1,
        { paired: false, role: null }
      )
    ).toEqual({ lamps: { devices: { [NEW]: { w: 16.5, off: 0.4 } } } });
  });

  it('leaves settings alone that it cannot read or that do not name it', () => {
    const odd: SettingsBag = {
      appliances: 5,
      emsGroup: 'x',
      lamps: null,
      roles: { current: 7 },
      solarPlanes: '{no json',
      recSelection: [],
      emsPlanned: {},
      emsAway: { keepOn: 'x' },
    };
    expect(
      settingsAfterReplace(odd, OLD, target, 1, { paired: false, role: null })
    ).toEqual({});
  });
});

describe('the small state after a replacement', () => {
  const metas = (all: Record<string, string | null>, from = OLD, to = NEW) => ({
    ...all,
    ...metasAfterReplace(all, from, to, [
      [`${from}/measure_power`, `${to}/measure_power`],
    ]),
  });
  const at = (m: Record<string, unknown>, key: string): unknown =>
    JSON.parse(m[key] as string);

  it('the grid meter in use goes on under its new name', () => {
    const state = {
      active: `${P1}/measure_power`,
      sinceMs: 5,
      reason: 'stale',
      from: `${OLD}/measure_power`,
      problemSinceMs: 1,
    };
    const m = metas({ [GRID_FAILOVER_META]: JSON.stringify(state) });
    expect(at(m, GRID_FAILOVER_META)).toEqual({
      ...state,
      from: `${NEW}/measure_power`,
    });
    // Nothing kept: nothing written.
    expect(metas({ [GRID_FAILOVER_META]: '' })[GRID_FAILOVER_META]).toBe('');
  });

  it('good moments move, "stopped" is forgotten', () => {
    const m = metas({
      [GOOD_META]: JSON.stringify({ [OLD]: '2026-12-22', [KID]: '2026-12-21' }),
      [STALE_META]: JSON.stringify({ [OLD]: 5, [KID]: 6 }),
    });
    expect(at(m, GOOD_META)).toEqual({
      [KID]: '2026-12-21',
      [NEW]: '2026-12-22',
    });
    expect(at(m, STALE_META)).toEqual({ [KID]: 6 });
    // The list of before (without times).
    expect(
      at(metas({ [STALE_META]: JSON.stringify([OLD, KID]) }), STALE_META)
    ).toEqual([KID]);
  });

  it('a second replacement takes the first one along', () => {
    const one = metas({}, OLD, NEW);
    const two = metas(one, NEW, KID);
    expect(readDeviceAliases(two[DEVICE_ALIASES_META])).toEqual({
      [OLD]: KID,
      [NEW]: KID,
    });
    expect(at(two, DEVICE_MERGES_META_KEY)).toEqual([
      { from: OLD, to: KID },
      { from: NEW, to: KID },
    ]);
    // And back to the first plug.
    const back = metas(two, KID, OLD);
    expect(readDeviceAliases(back[DEVICE_ALIASES_META])).toEqual({
      [NEW]: OLD,
      [KID]: OLD,
    });
    expect(mergesAfter([{ from: OLD, to: NEW }], NEW, OLD)).toEqual([
      { from: NEW, to: OLD },
    ]);
    expect(readDeviceAliases('[1]')).toEqual({});
  });

  it('never fetches the history of the new plug from before', () => {
    const m = metas({
      [DONE_META_KEY]: JSON.stringify([
        `${OLD}/measure_power`,
        `${OLD}/onoff`,
        'x/y',
      ]),
      [NO_LOG_META_KEY]: JSON.stringify([
        `${OLD}/onoff`,
        `${NEW}/measure_power`,
        'x/y',
      ]),
    });
    expect(at(m, DONE_META_KEY)).toEqual([
      `${NEW}/measure_power`,
      `${NEW}/onoff`,
      'x/y',
    ]);
    expect(at(m, NO_LOG_META_KEY)).toEqual(['x/y']);
    expect(at(metas({}), DONE_META_KEY)).toEqual([`${NEW}/measure_power`]);
  });
});

describe('20 000 times random settings', () => {
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = Math.imul(a ^ (a >>> 15), a | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('twice is once, no old id is left, and nobody sits behind himself', () => {
    const r = rng(64);
    const ids = [OLD, NEW, FRONT, KID, P1, SUN];
    const pick = <T>(list: readonly T[]): T =>
      list[Math.floor(r() * list.length)]!;
    const some = (): string[] => ids.filter(() => r() < 0.4);
    const yes = (p = 0.5): boolean => r() < p;
    for (let n = 0; n < 20_000; n++) {
      const devices: Record<string, Record<string, unknown>> = {};
      for (const id of some()) {
        devices[id] = {
          ...(yes() ? { role: pick(['shift', 'fixed', 'off']) } : {}),
          ...(yes() ? { parent: pick(ids) } : {}),
          ...(yes(0.2) ? { hidden: true } : {}),
          ...(yes(0.2) ? { noAdvice: true } : {}),
        };
      }
      const all: SettingsBag = {
        appliances: { devices },
        emsGroup: { shared: yes(), amps: 16, plugs: some(), intervene: yes() },
        lamps: {
          devices: Object.fromEntries(
            some().map(id => [
              id,
              { w: 5, ...(yes() ? { parent: pick(ids) } : {}) },
            ])
          ),
        },
        roles: roles({
          grid: some()
            .filter(id => id !== NEW)
            .slice(0, 3)
            .map(id => ref(id)),
          [`battery_meter:${BAT}`]: some()
            .filter(id => id !== NEW)
            .slice(0, 1)
            .map(id => ref(id)),
        }),
        solarPlanes: some().map(id => ({
          name: id.slice(0, 2),
          measured: ref(id),
        })),
        recSelection: {
          devices: Object.fromEntries(
            some().map(id => [id, { name: id, caps: ['measure_power'] }])
          ),
        },
        emsPlanned: some().map(id => ({
          id,
          startMs: 1,
          setAtMs: 1,
          src: 'page',
        })),
        emsAway: { periods: [], keepOn: some() },
        peakNames: some().map((id, i) =>
          yes()
            ? {
                name: 'Oven',
                w: 2000 + i,
                minutes: 3,
                ...(yes() ? { until: 5, plug: id } : {}),
                no: some(),
                ...(yes() ? { lost: id, from: 4 } : {}),
              }
            : { name: '', w: 2000 + i, minutes: 3, not: id }
        ),
      };
      const o = {
        paired: yes(),
        role: pick(['shift', 'fixed', 'off', null] as const),
      };
      const once = after(all, o);
      expect(settingsAfterReplace(once, OLD, target, 2000, o)).toEqual({});

      const left = JSON.parse(JSON.stringify(once)) as SettingsBag;
      const appl = readApplianceSettings(left.appliances).devices as Record<
        string,
        { parent?: string }
      >;
      if (o.paired) expect(appl[OLD]).toEqual({ hidden: true });
      delete appl[OLD];
      left.appliances = appl;
      // Which meter was used until when: that is history.
      (left.roles as { history: unknown }).history = [];
      expect(JSON.stringify(left)).not.toContain(OLD);

      const loop = (d: Record<string, { parent?: string }>): boolean => {
        const seen = new Set<string>();
        for (let p = d[NEW]?.parent; p && !seen.has(p); p = d[p]?.parent) {
          if (p === NEW) return true;
          seen.add(p);
        }
        return false;
      };
      expect(loop(appl)).toBe(false);
      // Every other plug keeps its place and its kind.
      for (const id of [FRONT, KID, P1, SUN]) {
        const was = devices[id];
        if (was === undefined) continue;
        const want = was.parent === OLD ? NEW : was.parent;
        expect(appl[id]?.parent).toBe(want === id ? undefined : want);
      }
      const { plugs } = all.emsGroup as { plugs: string[] };
      const kept = (left.emsGroup as { plugs: string[] }).plugs;
      // The battery's plug counts by itself, not in the list as well.
      const meter = (left.roles as { current: Record<string, unknown> })
        .current[`battery_meter:${BAT}`];
      const battery = JSON.stringify(meter ?? []).includes(NEW);
      expect(new Set(kept)).toEqual(
        new Set(
          plugs
            .map(id => (id === OLD ? NEW : id))
            .filter(id => !battery || id !== NEW)
        )
      );
    }
  }, 120_000);

  it('names every setting and meta row it changes', () => {
    // A new setting with a device id belongs in this list as well.
    expect([...REPLACE_SETTINGS].sort()).toEqual([
      'appliances',
      'emsAway',
      'emsGroup',
      'emsPlanned',
      'lamps',
      'peakNames',
      'recSelection',
      'roles',
      'solarPlanes',
    ]);
    expect(REPLACE_METAS).toHaveLength(7);
  });
});
