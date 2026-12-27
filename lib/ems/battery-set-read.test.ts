import { describe, expect, it } from 'vitest';
import { withHouseSide } from '../roles/house-side';
import type { DeviceSnapshot } from '../webapi/devices';
import { parseDevice } from '../webapi/devices';
import { readRoles } from '../roles/roles';
import {
  batteriesPage,
  batteriesView,
  checkBatteries,
  handleKey,
  inUse,
  liveBlock,
  liveBlockText,
  matchHandle,
  nowOfSet,
  ownValues,
  choiceOf,
  readBatterySettings,
  usedIn,
  readMulti,
  readSet,
  setExecConfig,
  setPlannerConfig,
  setReadings,
  setValues,
  steerHandle,
  pinFrom,
  pinText,
  type BatterySettings,
} from './battery-set-read';
import { splitSet } from './battery-set';
import { EXEC_CONFIG } from './exec';
import { interlock } from './steer';
import { plannerConfig, readPlanSettings } from './plan-settings';

/** 0.5.6: which batteries the app uses, and which device is which. */

const OWN = 'homey:app:nl.syscheck.ems:';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SOCK = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const NOW = Date.parse('2026-12-19T12:00:00Z');
const AMS = 'Europe/Amsterdam';
const BASE = { capKwh: 7.2, chargeW: 2400, dischargeW: 1100 };

function battery(
  id: string,
  name: string,
  over: {
    soc?: number | null;
    w?: number;
    mode?: string;
    tp?: number;
    min?: number;
    max?: number;
    ageS?: number;
    available?: boolean;
    dataId?: string;
    ownKey?: string;
  } = {}
): DeviceSnapshot {
  const cap = (value: unknown, lastUpdated: string | null = null) => ({
    id: 'x',
    type: 'number' as const,
    title: 'x',
    units: null,
    value,
    getable: true,
    lastUpdated,
  });
  return {
    id,
    name,
    zoneId: null,
    className: 'battery',
    driverId: `${OWN}battery`,
    available: over.available ?? true,
    capabilities: {
      measure_battery: cap(over.soc === undefined ? 50 : over.soc),
      measure_power: cap(over.w ?? 0),
      target_power_mode: cap(over.mode ?? 'self'),
      target_power: cap(over.tp ?? 0),
      battery_min_soc: cap(over.min ?? 10),
      battery_max_soc: cap(over.max ?? 100),
      battery_last_update: cap(
        'x',
        new Date(NOW - (over.ageS ?? 12) * 1000).toISOString()
      ),
    },
    ...(over.dataId !== undefined ? { dataId: over.dataId } : {}),
    ...(over.ownKey !== undefined ? { ownKey: over.ownKey } : {}),
  };
}

const both = (over: Partial<Record<'a' | 'b', object>> = {}) => [
  battery(A, 'Accu 1', {
    soc: 80,
    dataId: 'da',
    ownKey: '10.0.0.1:8080',
    ...over.a,
  }),
  battery(B, 'Accu 2', {
    soc: 40,
    dataId: 'db',
    ownKey: '10.0.0.2:8080',
    ...over.b,
  }),
];
const use = (...ids: string[]): BatterySettings => ({
  order: [A, B],
  byId: {
    [A]: { use: ids.includes(A), stack: 1 },
    [B]: { use: ids.includes(B), stack: 1 },
  },
});
const HANDLES = [
  { id: 'da', key: '10.0.0.1:8080', maxDischargeW: () => 2400 },
  { id: 'db', key: '10.0.0.2:8080', maxDischargeW: () => 800 },
];

describe('readBatterySettings', () => {
  it('nothing saved: the first battery in use, the others not (as 0.5.5)', () => {
    for (const raw of [undefined, null, 'x', {}, { byId: 5 }]) {
      const s = readBatterySettings(raw, [A, B]);
      expect(s.order).toEqual([A, B]);
      expect(s.byId).toEqual({
        [A]: { use: true, stack: 1 },
        [B]: { use: false, stack: 1 },
      });
    }
    expect(readBatterySettings(undefined, [])).toEqual({ order: [], byId: {} });
  });

  it('a newly paired battery is not in use until ticked', () => {
    const saved = { order: [A], byId: { [A]: { use: true, stack: 1 } } };
    const s = readBatterySettings(saved, [B, A]);
    expect(s.order).toEqual([A, B]); // the saved order first, new ones behind
    expect(inUse(s)).toEqual([A]);
    expect(s.byId[B]).toEqual({ use: false, stack: 1 });
  });

  it('keeps the own numbers and the stack; drops what is not valid', () => {
    const s = readBatterySettings(
      {
        order: [B, A, 'gone', 7],
        byId: {
          [A]: { use: true, stack: 3, capKwh: 2.4, chargeW: 99999 },
          [B]: { use: true, stack: 9, dischargeW: 800, chargeW: '1200' },
          gone: { use: true, stack: 1 },
        },
      },
      [A, B]
    );
    expect(s).toEqual({
      order: [B, A],
      byId: {
        [B]: { use: true, stack: 1, dischargeW: 800 },
        [A]: { use: true, stack: 3, capKwh: 2.4 },
      },
    });
  });

  it('the saved battery is gone and one is there (paired again): in use', () => {
    const saved = { order: [A], byId: { [A]: { use: true, stack: 1 } } };
    expect(inUse(readBatterySettings(saved, [B]))).toEqual([B]);
  });

  it('review: the one that is left was saved as not in use beside one in use: it stays so', () => {
    const saved = {
      order: [A, B],
      byId: { [A]: { use: true, stack: 1 }, [B]: { use: false, stack: 1 } },
    };
    const left = readBatterySettings(saved, [B]);
    expect(inUse(left)).toEqual([]);
    expect(left.byId[B]).toEqual({ use: false, stack: 1 });
    // The other way round nothing changes: the one in use is left.
    expect(inUse(readBatterySettings(saved, [A]))).toEqual([A]);
    // One battery whose only saved entry says "not in use" (the page
    // cannot save that): in use, as before.
    const lone = { order: [A], byId: { [A]: { use: false, stack: 1 } } };
    expect(inUse(readBatterySettings(lone, [A]))).toEqual([A]);
  });

  it('the saved battery is gone and two others are there: none in use', () => {
    const saved = { order: [A], byId: { [A]: { use: true, stack: 1 } } };
    expect(inUse(readBatterySettings(saved, [B, SOCK]))).toEqual([]);
  });
});

describe('choiceOf: who never chose keeps the battery that was used', () => {
  const [one, two] = [
    { id: 'n-1', dataId: 'SN1' },
    { id: 'n-2', dataId: 'SN2' },
  ];
  const use = (id: string): unknown => ({
    order: [id],
    byId: { [id]: { use: true, stack: 1 } },
  });

  it('with a second one there, whichever Homey names first', () => {
    for (const present of [
      [one, two],
      [two, one],
    ]) {
      expect(choiceOf(undefined, one, present)).toEqual(use('n-1'));
      expect(choiceOf({ order: [], byId: {} }, two, present)).toEqual(
        use('n-2')
      );
    }
    // An older Homey tells its number and no more.
    const plain = { id: 'n-1', dataId: '' };
    expect(choiceOf(undefined, plain, [two, { id: 'n-1' }])).toEqual(
      use('n-1')
    );
    // Added again: it has another number, and is the same battery.
    const again = { id: 'n-9', dataId: 'SN1' };
    expect(choiceOf(null, one, [two, again])).toEqual(use('n-9'));
    expect(usedIn(one, [two, again])).toBe(again);
  });

  it('else what is saved, just as it is', () => {
    const saved = { order: ['n-2'], byId: { 'n-2': { use: false } } };
    expect(choiceOf(saved, one, [one, two])).toBe(saved);
    expect(choiceOf(undefined, null, [one, two])).toBeUndefined();
    expect(choiceOf(undefined, one, [one])).toBeUndefined();
    expect(choiceOf(undefined, one, [two, { id: 'n-3' }])).toBeUndefined();
    // Homey told no pairing id: that is not the same as one it did not tell.
    const blind = { id: 'gone', dataId: '' };
    expect(choiceOf(undefined, blind, [{ id: 'x', dataId: '' }, two])).toBe(
      undefined
    );
  });
});

describe('readSet', () => {
  it('one separate battery in use: null (the old path)', () => {
    expect(readSet(use(A), both(), null, BASE, NOW, AMS)).toBeNull();
    expect(readSet(use(), both(), null, BASE, NOW, AMS)).toBeNull();
    // Own numbers saved earlier change nothing for one battery.
    const own = use(A);
    own.byId[A] = { use: true, stack: 1, capKwh: 2.4 };
    expect(readSet(own, both(), null, BASE, NOW, AMS)).toBeNull();
  });

  it('two in use: 14.4 kWh at 60 %, each from its own readings', () => {
    const set = readSet(use(A, B), both(), null, BASE, NOW, AMS)!;
    expect(set.members.map(m => [m.id, m.name, m.socPct, m.capKwh])).toEqual([
      [A, 'Accu 1', 80, 7.2],
      [B, 'Accu 2', 40, 7.2],
    ]);
    expect(set.totals).toMatchObject({
      n: 2,
      capKwh: 14.4,
      socPct: 60,
      chargeW: 4800,
      dischargeW: 2200,
      selfDischargeW: 1100,
      dataAgeS: 12,
      unsure: [],
    });
    expect(set.idle).toEqual([]);
  });

  it('own numbers per battery, else those of Instellen, Accu', () => {
    const s = use(A, B);
    s.byId[B] = {
      use: true,
      stack: 1,
      capKwh: 2.4,
      chargeW: 1200,
      dischargeW: 800,
    };
    const set = readSet(s, both(), null, BASE, NOW, AMS)!;
    expect(set.totals).toMatchObject({
      capKwh: 9.6,
      socPct: 70,
      chargeW: 3600,
      dischargeW: 1900,
      selfDischargeW: 800,
    });
  });

  it('a Master with 2 Slaves: 21.6 kWh and 7 200 W, one member', () => {
    const s = use(A);
    s.byId[A] = { use: true, stack: 3 };
    const set = readSet(s, both(), null, BASE, NOW, AMS)!;
    expect(set.members).toHaveLength(1);
    expect(set.totals).toMatchObject({
      n: 1,
      devices: 3,
      capKwh: 21.6,
      chargeW: 7200,
      dischargeW: 3300,
      socPct: 80,
    });
    expect(set.idle).toEqual([{ id: B, name: 'Accu 2' }]);
  });

  it('the socket meter of each battery when it has one, else its own power', () => {
    const roles = readRoles({
      current: {
        [`battery_meter:${A}`]: [
          { deviceId: SOCK, capability: 'measure_power' },
        ],
      },
      history: [],
    });
    const sock: DeviceSnapshot = {
      ...battery(SOCK, 'Stekker', { w: 640 }),
      driverId: 'homey:app:other:socket',
    };
    const set = readSet(
      use(A, B),
      [...both({ a: { w: 600 }, b: { w: -300 } }), sock],
      roles,
      BASE,
      NOW,
      AMS
    )!;
    expect(set.members.map(m => m.acW)).toEqual([640, -300]);
    expect(set.totals.acW).toBe(340);
    // 0.7.2: "its own power" is without the sun on its own panels.
    const sunny = withHouseSide(
      [...both({ a: { w: 600 }, b: { w: -300 } }), sock],
      () => ({ measurePowerW: -300, pvTotalPowerW: 250 })
    );
    const own = readSet(use(A, B), sunny, roles, BASE, NOW, AMS)!;
    expect(own.members.map(m => m.acW)).toEqual([640, -550]);
  });

  it('the device limit on discharging counts per battery', () => {
    const set = readSet(
      use(A, B),
      both(),
      null,
      BASE,
      NOW,
      AMS,
      new Map([
        [A, 2400],
        [B, 800],
      ])
    )!;
    expect(set.members.map(m => m.dischargeMaxW)).toEqual([1100, 800]);
  });

  it('unknown and old readings make the set unsure', () => {
    const set = readSet(
      use(A, B),
      both({ b: { soc: null, ageS: 4000, available: false } }),
      null,
      BASE,
      NOW,
      AMS
    )!;
    expect(set.totals.socPct).toBeNull();
    expect(set.totals.unsure).toEqual(['soc', 'old', 'away']);
  });
});

describe('the plan numbers of a set', () => {
  const values = readPlanSettings({ dischargeW: 1100, tradeW: 2000 }).values;
  const set = readSet(use(A, B), both(), null, BASE, NOW, AMS)!;

  it('without a set: the same object, untouched', () => {
    expect(setValues(values, null)).toBe(values);
    const pc = plannerConfig(values);
    expect(setPlannerConfig(pc, null)).toBe(pc);
    expect(setExecConfig(EXEC_CONFIG, null)).toBe(EXEC_CONFIG);
    expect(setReadings(null, NOW)).toBeNull();
  });

  it('capacity and charge power together, discharge of the one lead', () => {
    const v = setValues(values, set.totals);
    expect(v.capKwh).toBe(14.4);
    expect(v.chargeW).toBe(4800);
    expect(v.dischargeW).toBe(1100);
    expect(v.tradeW).toBe(1100); // at most the discharge power
    expect(v.ownW).toBe(Number(values.ownW) * 2);
    // Everything else as it was.
    expect(v.reservePct).toBe(values.reservePct);
    expect(Object.keys(v)).toEqual(Object.keys(values));
  });

  it('review: one of two paired in use: its own numbers, and only then', () => {
    const own = (over: object, paired = 2, id = A) =>
      ownValues(values, {
        set: null,
        paired,
        primaryId: id,
        settings: {
          order: [A, B],
          byId: {
            [A]: { use: true, stack: 1, ...over },
            [B]: { use: false, stack: 1, capKwh: 9 },
          },
        },
      });
    expect(own({ capKwh: 2, chargeW: 300, dischargeW: 250 })).toEqual({
      ...values,
      capKwh: 2,
      chargeW: 300,
      dischargeW: 250,
    });
    // Only what it has of its own; the rest stays the tab's number.
    expect(own({ chargeW: 300 })).toEqual({ ...values, chargeW: 300 });
    // Nothing of its own, one battery paired, no battery in use, or a set
    // (its totals count there): the same object, untouched.
    expect(own({})).toBe(values);
    expect(own({ capKwh: 2 }, 1)).toBe(values);
    expect(
      ownValues(values, {
        set: null,
        paired: 2,
        primaryId: null,
        settings: use(),
      })
    ).toBe(values);
    expect(
      ownValues(values, {
        set,
        paired: 2,
        primaryId: A,
        settings: {
          order: [A, B],
          byId: {
            [A]: { use: true, stack: 1, capKwh: 2 },
            [B]: { use: true, stack: 1 },
          },
        },
      })
    ).toBe(values);
  });

  it('the ceilings near full are per device', () => {
    const pc = plannerConfig(values);
    expect(setPlannerConfig(pc, set.totals).chgTop).toEqual(
      pc.chgTop!.map(([soc, w]) => [soc, w * 2])
    );
  });

  it('never a setpoint above what the set can do', () => {
    const e = setExecConfig(
      { ...EXEC_CONFIG, spMaxW: 9000, disMaxW: 5000, tradeMaxW: 4000 },
      set.totals
    );
    expect(e).toMatchObject({ spMaxW: 4800, disMaxW: 2200, tradeMaxW: 2200 });
  });

  it('the readings of the set as the plan run keeps them', () => {
    expect(setReadings(set, NOW)).toEqual({
      socV: 60,
      pollAt: NOW - 12_000,
      devMin: 10,
      devMax: 100,
    });
    const unknown = readSet(
      use(A, B),
      both({ b: { soc: null } }),
      null,
      BASE,
      NOW,
      AMS
    )!;
    expect(setReadings(unknown, NOW)!.socV).toBeNaN();
  });
});

describe('matchHandle: which device is the battery the plan reads', () => {
  const h = [
    { id: 'da', key: '10.0.0.1:8080' },
    { id: 'db', key: '10.0.0.2:8080' },
  ];

  it('1: the same pairing id', () => {
    expect(matchHandle({ dataId: 'db' }, h, 2)).toBe(h[1]);
    expect(matchHandle({ dataId: 'db' }, [...h].reverse(), 2)).toBe(h[1]);
  });

  it('2: the same address', () => {
    expect(matchHandle({ ownKey: '10.0.0.1:8080' }, h, 2)).toBe(h[0]);
    expect(
      matchHandle({ dataId: 'other', ownKey: '10.0.0.2:8080' }, h, 2)
    ).toBe(h[1]);
  });

  it('3: exactly one on each side (as 0.5.5)', () => {
    expect(matchHandle({}, [h[0]!], 1)).toBe(h[0]);
    expect(matchHandle({ dataId: 'x', ownKey: 'y' }, [h[0]!], 1)).toBe(h[0]);
  });

  it('else null: two and nothing to tell them apart', () => {
    expect(matchHandle({}, h, 2)).toBeNull();
    expect(matchHandle({ dataId: 'x' }, h, 2)).toBeNull();
    expect(matchHandle({}, [h[0]!], 2)).toBeNull();
    expect(matchHandle({}, h, 1)).toBeNull();
    expect(matchHandle({ dataId: '', ownKey: '' }, h, 2)).toBeNull();
  });

  it('null when the id and the address point at different devices', () => {
    expect(
      matchHandle({ dataId: 'da', ownKey: '10.0.0.2:8080' }, h, 2)
    ).toBeNull();
  });

  it('two devices with the same pairing id: the address decides', () => {
    const same = [
      { id: 'p1', key: '10.0.0.1:8080' },
      { id: 'p1', key: '10.0.0.2:8080' },
    ];
    expect(
      matchHandle({ dataId: 'p1', ownKey: '10.0.0.2:8080' }, same, 2)
    ).toBe(same[1]);
    expect(matchHandle({ dataId: 'p1' }, same, 2)).toBeNull();
  });

  it('the address is written the same on both sides', () => {
    expect(handleKey('10.0.0.1', 8080)).toBe('10.0.0.1:8080');
    expect(handleKey('10.0.0.1', '8080')).toBe('10.0.0.1:8080');
    const d = parseDevice({
      id: A,
      name: 'Accu',
      driverId: `${OWN}battery`,
      data: { id: 'da' },
      settings: { host: '10.0.0.1', port: 8080, password: 'x' },
      capabilitiesObj: {},
    })!;
    expect(d.dataId).toBe('da');
    expect(d.ownKey).toBe('10.0.0.1:8080');
    expect(JSON.stringify(d)).not.toContain('password');
  });
});

describe('steerHandle: Live keeps the battery it began with', () => {
  const h = [
    { id: 'da', key: 'ka' },
    { id: 'db', key: 'kb' },
  ];
  const pickA = { dataId: 'da', snapshots: 2 };
  const pickB = { dataId: 'db', snapshots: 2 };
  const pinA = { id: 'da', key: 'ka' };
  const pinB = { id: 'db', key: 'kb' };

  it('not steering: the battery the plan reads', () => {
    expect(steerHandle(pickB, h, pinA, false)).toEqual({
      handle: h[1],
      pin: pinB,
      swapped: false,
      gone: false,
    });
    expect(steerHandle(null, h, null, false).handle).toBeNull();
  });

  it('steering: the same battery, and it says the plan reads another', () => {
    expect(steerHandle(pickA, h, pinA, true)).toEqual({
      handle: h[0],
      pin: pinA,
      swapped: false,
      gone: false,
    });
    expect(steerHandle(pickB, h, pinA, true)).toEqual({
      handle: h[0],
      pin: pinA,
      swapped: true,
      gone: false,
    });
    expect(steerHandle(null, h, pinA, true).swapped).toBe(true);
  });

  it('the address of the steered battery changes: still that battery, by its pairing id', () => {
    const moved = [{ id: 'da', key: 'new' }, h[1]!];
    expect(steerHandle(pickA, moved, pinA, true)).toEqual({
      handle: moved[0],
      pin: { id: 'da', key: 'new' },
      swapped: false,
      gone: false,
    });
    // Also when the plan reads the other one meanwhile: never a hop.
    expect(steerHandle(pickB, moved, pinA, true)).toEqual({
      handle: moved[0],
      pin: { id: 'da', key: 'new' },
      swapped: true,
      gone: false,
    });
  });

  it('two devices with the same pairing id: the address decides', () => {
    const same = [
      { id: 'p1', key: 'ka' },
      { id: 'p1', key: 'kb' },
    ];
    const r = steerHandle(null, same, { id: 'p1', key: 'kb' }, true);
    expect(r.handle).toBe(same[1]);
    // Without a pairing id at all: the address.
    expect(steerHandle(null, h, { id: '', key: 'kb' }, true).handle).toBe(h[1]);
  });

  it('no device has the pinned id or address, all devices there: gone, and never the battery the plan reads in its place', () => {
    const other = [
      { id: 'dx', key: 'kx' },
      { id: 'db', key: 'kb' },
    ];
    const pickX = { dataId: 'dx', snapshots: 2 };
    expect(steerHandle(pickX, other, pinA, true)).toEqual({
      handle: null,
      pin: pinA,
      swapped: false,
      gone: true,
    });
    // One battery left and the plan reads it: the same.
    expect(
      steerHandle({ dataId: 'db', snapshots: 1 }, [h[1]!], pinA, true)
    ).toEqual({ handle: null, pin: pinA, swapped: false, gone: true });
    // The plan reads none (the one left is not in use): Homey's count says
    // whether the list is complete.
    expect(steerHandle(null, [h[1]!], pinA, true, 1).gone).toBe(true);
    expect(steerHandle(null, [h[1]!], pinA, true, 2).gone).toBe(false);
    expect(steerHandle(null, [h[1]!], pinA, true).gone).toBe(false);
    // No battery at all is no other battery: wait, as with one battery.
    expect(steerHandle(null, [], pinA, true, 0)).toEqual({
      handle: null,
      pin: pinA,
      swapped: false,
      gone: false,
    });
    // Nothing held: the pin does not count.
    expect(steerHandle(pickX, other, pinA, false).gone).toBe(false);
  });

  it('the pinned battery is not in an incomplete list: wait, never another one', () => {
    for (const list of [[], [h[1]!]]) {
      expect(steerHandle(pickB, list, pinA, true)).toEqual({
        handle: null,
        pin: pinA,
        swapped: false,
        gone: false,
      });
    }
    // The battery the plan reads is not known either.
    expect(steerHandle(null, [h[1]!], pinA, true).handle).toBeNull();
  });

  it('the pin is kept as text and read again', () => {
    expect(pinFrom(pinText(pinA))).toEqual(pinA);
    for (const bad of [null, undefined, '', 'x', '{}', '[1,2]', '["a"]']) {
      expect(pinFrom(bad)).toBeNull();
    }
  });

  it("steering without a battery kept (after a restart): the plan's", () => {
    expect(steerHandle(pickA, h, null, true).handle).toBe(h[0]);
  });
});

describe('liveBlock', () => {
  it('one separate battery that is matched: no block', () => {
    expect(liveBlock(use(A), null, true)).toBeNull();
    expect(liveBlockText(null)).toBeNull();
  });

  it('two in use, a Master, or batteries that cannot be told apart', () => {
    const set = readSet(use(A, B), both(), null, BASE, NOW, AMS);
    expect(liveBlock(use(A, B), set, true)).toBe('many');
    const master = use(A);
    master.byId[A] = { use: true, stack: 2 };
    expect(
      liveBlock(master, readSet(master, both(), null, BASE, NOW, AMS), true)
    ).toBe('stack');
    expect(liveBlock(use(A), null, false)).toBe('match');
    for (const b of ['many', 'stack', 'match'] as const) {
      expect(liveBlockText(b)).toMatch(/\S/);
    }
    expect(liveBlockText('stack')).toMatch(/Master met Slaves/);
  });
});

describe('readMulti', () => {
  it('one battery: no set, matched, nothing blocked', () => {
    const one = [battery(A, 'Accu', {})];
    const m = readMulti(undefined, one, null, BASE, NOW, AMS, [
      { id: 'sim', key: 'h:1' },
    ]);
    expect(m).toMatchObject({
      paired: 1,
      primaryId: A,
      set: null,
      matched: true,
      block: null,
      pick: { snapshots: 1 },
    });
    expect(batteriesView(m, null, NOW)).toBeNull();
    // The same without the app's devices (an older caller).
    expect(
      readMulti(undefined, one, null, BASE, NOW, AMS, null).block
    ).toBeNull();
  });

  it('two paired, one in use: no set; the lists in opposite order', () => {
    const m = readMulti(
      use(B),
      both(),
      null,
      BASE,
      NOW,
      AMS,
      [...HANDLES].reverse()
    );
    expect(m).toMatchObject({
      paired: 2,
      primaryId: B,
      set: null,
      matched: true,
      block: null,
      pick: { dataId: 'db', ownKey: '10.0.0.2:8080', snapshots: 2 },
      usePicks: [{ id: B, dataId: 'db', ownKey: '10.0.0.2:8080' }],
    });
    // The device limit of the right device.
    expect(m.all.map(x => x.dischargeMaxW)).toEqual([1100, 800]);
  });

  it('two paired that cannot be told apart: Live is refused', () => {
    const blind = [battery(A, 'Accu 1'), battery(B, 'Accu 2')];
    const m = readMulti(use(A), blind, null, BASE, NOW, AMS, HANDLES);
    expect(m.matched).toBe(false);
    expect(m.block).toBe('match');
  });

  it('fewer devices than batteries (a start, a device briefly away): no doubt, the steering waits', () => {
    for (const list of [[], [HANDLES[1]!], [HANDLES[0]!]]) {
      const m = readMulti(use(A), both(), null, BASE, NOW, AMS, list);
      expect(m.matched).toBe(true);
      expect(m.block).toBeNull();
    }
    // Only the unused one is there: the battery in use has no device now.
    const m = readMulti(use(A), both(), null, BASE, NOW, AMS, [HANDLES[1]!]);
    expect(steerHandle(m.pick, [HANDLES[1]!], null, false).handle).toBeNull();
    // All devices there and the one in use not among them: that is doubt.
    const odd = [{ id: 'dx', key: 'kx' }, HANDLES[1]!];
    expect(readMulti(use(A), both(), null, BASE, NOW, AMS, odd).block).toBe(
      'match'
    );
  });

  it('Homey gives no id and no address: the name tells them apart, when it is unique on both sides', () => {
    const blind = [battery(A, 'Accu 1'), battery(B, 'Accu 2')];
    const named = [
      { id: '', key: ':0', name: 'Accu 2' },
      { id: '', key: ':0', name: 'Accu 1' },
    ];
    const m = readMulti(use(A), blind, null, BASE, NOW, AMS, named);
    expect(m.block).toBeNull();
    expect(m.pick).toEqual({ uniqueName: 'Accu 1', snapshots: 2 });
    expect(steerHandle(m.pick, named, null, false).handle).toBe(named[1]);
    // Two batteries with one name in Homey's list: no name to go by.
    const twins = [battery(A, 'Accu'), battery(B, 'Accu')];
    const mt = readMulti(use(A), twins, null, BASE, NOW, AMS, [
      { id: '', key: ':0', name: 'Accu' },
      { id: '', key: ':0', name: 'Accu 2' },
    ]);
    expect(mt.pick).toEqual({ snapshots: 2 });
    expect(mt.block).toBe('match');
    // Two devices with that name here: not told apart.
    expect(
      matchHandle({ uniqueName: 'Accu 1' }, [named[1]!, named[1]!], 2)
    ).toBeNull();
    // An id or address that matches nothing is never overruled by a name.
    expect(
      matchHandle({ dataId: 'x', uniqueName: 'Accu 1' }, named, 2)
    ).toBeNull();
    expect(matchHandle({ uniqueName: 'Accu 1' }, named, 2)).toBe(named[1]);
  });

  it("Homey's list misses a battery the app has: not matched", () => {
    const m = readMulti(use(A), [both()[0]!], null, BASE, NOW, AMS, HANDLES);
    expect(m.block).toBe('match');
  });

  it('two in use: a set, Live blocked', () => {
    const m = readMulti(use(A, B), both(), null, BASE, NOW, AMS, HANDLES);
    expect(m.set?.totals.capKwh).toBe(14.4);
    expect(m.block).toBe('many');
    // The device limit of B (800 W) is in its member.
    expect(m.set?.members.map(x => x.dischargeMaxW)).toEqual([1100, 800]);
  });
});

describe('batteriesView and batteriesPage', () => {
  it('two paired, one in use: both shown, the totals of the one in use', () => {
    const m = readMulti(use(A), both(), null, BASE, NOW, AMS, HANDLES);
    const v = batteriesView(m, null, NOW)!;
    expect(v).toMatchObject({
      set: false,
      paired: 2,
      inUse: 1,
      devices: 1,
      totals: { capKwh: 7.2, socPct: 80 },
      leadId: null,
      live: { ok: true, why: null },
      notes: [],
    });
    expect(v.list.map(x => [x.name, x.use, x.paper])).toEqual([
      ['Accu 1', true, null],
      ['Accu 2', false, null],
    ]);
  });

  it('a set with the split on paper, per battery', () => {
    const m = readMulti(use(A, B), both(), null, BASE, NOW, AMS, HANDLES);
    const split = splitSet(
      { kind: 'power', watts: 2400 },
      m.set!.members,
      null,
      {
        nowMs: NOW,
        newQuarter: true,
        expect: null,
        floorPct: 30,
      }
    );
    const v = batteriesView(m, split, NOW)!;
    expect(v).toMatchObject({
      set: true,
      inUse: 2,
      devices: 2,
      totals: { capKwh: 14.4, socPct: 60, chargeW: 4800, selfDischargeW: 800 },
      restW: 0,
      sure: true,
      live: { ok: false, why: 'many' },
      notes: ['eval_not_yet', 'self_one'],
    });
    expect(v.list.map(x => x.paper)).toEqual([
      { kind: 'power', watts: 600, why: 'share' },
      { kind: 'power', watts: 1800, why: 'share' },
    ]);
    // Nothing of the page's JSON is undefined or NaN.
    expect(JSON.parse(JSON.stringify(v))).toEqual(v);
  });

  it('getBatteries: the list with the saved choice, and the view', () => {
    const s = use(A, B);
    s.byId[B] = { use: true, stack: 2, capKwh: 2.4 };
    const p = batteriesPage(
      readMulti(s, both(), null, BASE, NOW, AMS, HANDLES),
      NOW
    );
    expect(p).toMatchObject({
      ok: true,
      stackMax: 3,
      base: BASE,
      live: { ok: false, why: 'many' },
    });
    expect(p.list).toEqual([
      {
        id: A,
        name: 'Accu 1',
        use: true,
        stack: 1,
        capKwh: null,
        chargeW: null,
        dischargeW: null,
        available: true,
        socPct: 80,
      },
      {
        id: B,
        name: 'Accu 2',
        use: true,
        stack: 2,
        capKwh: 2.4,
        chargeW: null,
        dischargeW: null,
        available: true,
        socPct: 40,
      },
    ]);
    expect(p.view?.totals?.capKwh).toBe(12);
  });
});

describe('nowOfSet', () => {
  it('the charge weighted by energy, the powers added up, and each one', () => {
    const byId = new Map(
      both({ a: { w: 600 }, b: { w: -200 } }).map(d => [d.id, d])
    );
    expect(
      nowOfSet(
        [
          { id: A, name: 'Accu 1', capKwh: 7.2 },
          { id: B, name: 'Accu 2', capKwh: 2.4 },
        ],
        byId
      )
    ).toEqual({
      socPct: 70,
      batteryW: 400,
      batteries: [
        { id: A, name: 'Accu 1', socPct: 80, w: 600 },
        { id: B, name: 'Accu 2', socPct: 40, w: -200 },
      ],
    });
  });

  it('one battery not read: null, not a half total', () => {
    const byId = new Map([[A, both()[0]!]]);
    const r = nowOfSet(
      [
        { id: A, name: 'Accu 1', capKwh: 7.2 },
        { id: B, name: 'Accu 2', capKwh: 7.2 },
      ],
      byId
    );
    expect(r.socPct).toBeNull();
    expect(r.batteryW).toBeNull();
  });
});

describe('checkBatteries (putBatteries)', () => {
  const current = use(A);

  it("saves use, stack and own numbers; the order stays the app's", () => {
    const r = checkBatteries(
      {
        order: [B, A],
        byId: {
          [A]: { use: true, stack: 1 },
          [B]: { use: true, stack: 2, capKwh: 2.4, chargeW: null },
        },
      },
      current,
      false
    );
    expect(r).toEqual({
      ok: true,
      settings: {
        order: [A, B],
        byId: {
          [A]: { use: true, stack: 1 },
          [B]: { use: true, stack: 2, capKwh: 2.4 },
        },
      },
    });
  });

  it('a battery the page did not send keeps what it had', () => {
    const r = checkBatteries({ byId: { [B]: { use: true } } }, current, false);
    expect(r.ok && inUse(r.settings)).toEqual([A, B]);
  });

  it('at least one battery must be in use', () => {
    expect(
      checkBatteries({ byId: { [A]: { use: false } } }, current, false)
    ).toEqual({ ok: false, error: 'one_needed' });
  });

  it.each([
    [null],
    [{}],
    [{ byId: { [A]: { use: 'yes' } } }],
    [{ byId: { [A]: { use: true, stack: 4 } } }],
    [{ byId: { [A]: { use: true, stack: 1.5 } } }],
    [{ byId: { [A]: { use: true, capKwh: 0 } } }],
    [{ byId: { [A]: { use: true, chargeW: 50000 } } }],
    [{ byId: { [A]: { use: true, dischargeW: '800' } } }],
  ])('refuses %j', body => {
    expect(checkBatteries(body, current, false)).toEqual({
      ok: false,
      error: 'invalid',
    });
  });

  it('refuses a battery that is not there', () => {
    expect(
      checkBatteries({ byId: { nope: { use: true } } }, current, false)
    ).toEqual({ ok: false, error: 'unknown' });
  });

  it('while Live steers the steered battery cannot be swapped', () => {
    const swap = { byId: { [A]: { use: false }, [B]: { use: true } } };
    expect(checkBatteries(swap, current, true)).toEqual({
      ok: false,
      error: 'live',
    });
    expect(checkBatteries(swap, current, false).ok).toBe(true);
    // Live ended, its battery still to be handed back: not either.
    expect(checkBatteries(swap, current, false, true)).toEqual({
      ok: false,
      error: 'owed',
    });
    expect(
      checkBatteries({ byId: { [B]: { use: true } } }, current, false, true).ok
    ).toBe(true);
    // Taking a second one into use is allowed: Live then stops by itself.
    expect(
      checkBatteries({ byId: { [B]: { use: true } } }, current, true).ok
    ).toBe(true);
  });

  it('review: a hand-back owed and no battery in use (the one in use left Homey): one can be chosen', () => {
    const none: BatterySettings = {
      order: [B],
      byId: { [B]: { use: false, stack: 1 } },
    };
    const take = { byId: { [B]: { use: true } } };
    expect(checkBatteries(take, none, false, true).ok).toBe(true);
    // While the switch still says Live: first to Schaduw, as always.
    expect(checkBatteries(take, none, true, true)).toEqual({
      ok: false,
      error: 'live',
    });
  });
});

describe('the lock of Live (steer.ts) with the new reason', () => {
  const open = { otherSwitch: false, noOtherEms: false, batteryReady: true };

  it('without it: as before', () => {
    // 0.6.0: the lock also says which reason it is (`codes`), so that
    // nothing has to compare its words any more.
    expect(interlock(open)).toEqual({ ok: true, reasons: [], codes: [] });
    expect(interlock({ ...open, batteryReady: false }).reasons).toEqual([
      'de accu is niet verbonden',
    ]);
  });

  it('with it: closed, with that one reason more', () => {
    const text = liveBlockText('many')!;
    expect(interlock({ ...open, blocked: text })).toEqual({
      ok: false,
      reasons: [text],
      codes: ['blocked'], // 0.6.0, as above
    });
    expect(
      interlock({ ...open, batteryReady: false, blocked: text }).reasons
    ).toEqual(['de accu is niet verbonden', text]);
  });
});

describe("parseDevice: only the app's own battery gets an id and an address", () => {
  it("another device, or another app's battery: nothing", () => {
    const raw = {
      id: A,
      name: 'Stekker',
      driverId: 'homey:app:other:battery',
      data: { id: 'x' },
      settings: { host: '10.0.0.9', port: 80 },
      capabilitiesObj: {},
    };
    const d = parseDevice(raw)!;
    expect(d.dataId).toBeUndefined();
    expect(d.ownKey).toBeUndefined();
    const pv = parseDevice({ ...raw, driverId: `${OWN}pv` })!;
    expect(pv.ownKey).toBeUndefined();
  });

  it('an own battery without data or settings in the reply: nothing, no error', () => {
    const d = parseDevice({
      id: A,
      name: 'Accu',
      driverId: `${OWN}battery`,
      capabilitiesObj: {},
    })!;
    expect(d.dataId).toBeUndefined();
    expect(d.ownKey).toBeUndefined();
    expect('dataId' in d).toBe(false);
  });
});
