import { describe, expect, it } from 'vitest';
import { readApplianceSettings } from '../ems/appliances';
import { readGroupSettings } from '../ems/group-guard';
import { readLampSettings } from '../ems/lamps';
import { readMains } from '../ems/mains';
import { DEFAULT_NOTIFY, readNotify } from '../ems/messages';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../ems/plan-settings';
import {
  reserveView,
  savedPlanSettings,
  setReserve,
  startReserve,
} from '../ems/reserve';
import { readSchedule } from '../ems/schedule';
import { readSelection } from '../recorder/selection';
import { readRoles } from '../roles/roles';
import { parsePlanes } from '../solar/planes';
import {
  PAGE_CHANGE_KEYS,
  PageChanges,
  type PageAnswer,
  type PagePart,
  sameValue,
} from './page-change';
import { PAGE_SETTINGS_KEYS } from './page-settings';
import { SAVE_EFFECT } from './save-effect';

/**
 * 0.7.0: one tap saves. The dangerous part of it: a mistake here wipes what
 * somebody chose. So every place the page can change is played here, with the
 * way back, two devices, answers that come twice and a Homey that takes
 * nothing.
 */

type Store = Record<string, unknown>;
const copy = <T>(x: T): T =>
  x === undefined ? x : (JSON.parse(JSON.stringify(x)) as T);

function desk(settings: Store = {}) {
  const store = new Map<string, unknown>(Object.entries(copy(settings)));
  const x = {
    now: 1_800_000_000_000,
    sets: [] as string[],
    changed: [] as string[],
    /** The how-manieth `set` from now on fails. */
    failAt: 0,
  };
  const changes = new PageChanges({
    settings: () => ({
      // As Homey gives it: null for what is not there.
      get: k => copy(store.get(k)) ?? null,
      set: (k, v) => {
        if (x.failAt > 0 && --x.failAt === 0) throw new Error('no room');
        x.sets.push(k);
        store.set(k, copy(v));
      },
    }),
    now: () => x.now,
    changed: k => x.changed.push(k),
  });
  let n = 0;
  const send = (key: string, ...parts: PagePart[]): PageAnswer =>
    changes.do({ id: `page-${++n}`, key, changes: parts });
  const undo = (a: PageAnswer): PageAnswer =>
    changes.do({ id: `page-${++n}`, undo: a.id });
  return {
    x,
    changes,
    send,
    undo,
    get: (k: string) => copy(store.get(k)) ?? null,
    /** Somebody else: a page of 0.6.11, a flow card, the app itself. */
    put: (k: string, v: unknown) => void store.set(k, copy(v)),
    all: () => copy(Object.fromEntries(store)) as Store,
  };
}
const at = (...path: string[]) => ({ path });

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const ref = (deviceId: string, capability = 'measure_power') => ({
  deviceId,
  capability,
});
const BLOCK = {
  days: ['ma', 'di'],
  from: '17:00',
  to: '20:00',
  action: { kind: 'strategy', strategy: 'self' },
};
const NIGHT = {
  days: ['za'],
  from: '02:00',
  to: '05:00',
  action: { kind: 'charge', w: 1800 },
};
const ROOF = {
  name: 'Dak',
  kwp: 2.4,
  tilt: 35,
  compass: 90,
  kind: 'ac',
  measured: ref(A),
};
const SHED = { ...ROOF, name: 'Houthok', kwp: 0.9, kind: 'dc', measured: null };

/** Every place of the page: what is stored, the tap, and what it becomes. */
const TAPS: Array<{
  name: string;
  key: string;
  before: unknown;
  parts: PagePart[];
  after: unknown;
}> = [
  {
    name: 'self-consumption with Sunpura AI',
    key: 'emsSelfMode',
    before: null,
    parts: [{ ...at(), value: 'device' }],
    after: 'device',
  },
  ...['emsNoOther', 'emsSunHold', 'emsShave', 'emsShaveHelp', 'recEnabled'].map(
    key => ({
      name: key,
      key,
      before: true,
      parts: [{ ...at(), value: false }],
      after: false,
    })
  ),
  {
    name: 'the small charge off, that was never touched',
    key: 'emsEmptyCharge',
    before: null,
    parts: [{ ...at(), value: false }],
    after: false,
  },
  {
    name: 'the limit of Peak shaving',
    key: 'emsShaveW',
    before: 3000,
    parts: [{ ...at(), value: 4500, was: 3000 }],
    after: 4500,
  },
  {
    name: 'the strategy; the blocks stay',
    key: 'emsSchedule',
    before: { base: 'ems', blocks: [BLOCK] },
    parts: [{ ...at('base'), value: 'self', was: 'ems' }],
    after: { base: 'self', blocks: [BLOCK] },
  },
  {
    name: 'the strategy, nothing saved yet',
    key: 'emsSchedule',
    before: null,
    parts: [{ ...at('base'), value: 'trade' }],
    after: { base: 'trade', blocks: [] },
  },
  {
    name: 'a new block',
    key: 'emsSchedule',
    before: { base: 'ems', blocks: [BLOCK] },
    parts: [{ ...at('blocks'), value: NIGHT }],
    after: { base: 'ems', blocks: [BLOCK, NIGHT] },
  },
  {
    name: 'another time for a block, at its own place',
    key: 'emsSchedule',
    before: { base: 'ems', blocks: [BLOCK, NIGHT] },
    parts: [{ ...at('blocks'), was: BLOCK, value: { ...BLOCK, to: '21:00' } }],
    after: { base: 'ems', blocks: [{ ...BLOCK, to: '21:00' }, NIGHT] },
  },
  {
    name: 'a block away',
    key: 'emsSchedule',
    before: { base: 'ems', blocks: [BLOCK, NIGHT] },
    parts: [{ ...at('blocks'), was: BLOCK }],
    after: { base: 'ems', blocks: [NIGHT] },
  },
  {
    name: 'a number of the plan',
    key: 'planSettings',
    before: { capKwh: 7.2, dischargeW: 1100, exportEur: 0.09 },
    parts: [{ ...at('chargeW'), value: 1800 }],
    after: { capKwh: 7.2, dischargeW: 1100, exportEur: 0.09, chargeW: 1800 },
  },
  {
    name: 'a number of the plan back at the default: not stored',
    key: 'planSettings',
    before: { capKwh: 7.2, dischargeW: 1100 },
    parts: [{ ...at('dischargeW'), value: 800 }],
    after: { capKwh: 7.2 },
  },
  {
    name: 'the capacity is stored, also when it is the default',
    key: 'planSettings',
    before: null,
    parts: [{ ...at('capKwh'), value: 7.2 }],
    after: { capKwh: 7.2 },
  },
  {
    name: 'the tariff',
    key: 'planSettings',
    before: { chargeW: 1800 },
    parts: [{ ...at('exportEur'), value: 0.08 }],
    after: { chargeW: 1800, exportEur: 0.08 },
  },
  {
    name: 'two numbers with one button',
    key: 'planSettings',
    before: { etaCPct: 90 },
    parts: [
      { ...at('etaCPct'), value: 92 },
      { ...at('etaDPct'), value: 88 },
    ],
    after: { etaCPct: 92, etaDPct: 88 },
  },
  {
    name: 'the model',
    key: 'batteryModel',
    before: null,
    parts: [{ ...at(), value: 'other' }],
    after: 'other',
  },
  {
    name: 'the smart profile',
    key: 'profileOptions',
    before: null,
    parts: [{ ...at('smart'), value: false }],
    after: { smart: false },
  },
  {
    name: 'no supplier any more',
    key: 'feedIn',
    before: { supplier: 'zonneplan', overrides: { fee: 0.01 } },
    parts: [{ ...at(), value: { supplier: '' } }],
    after: { supplier: '' },
  },
  {
    name: 'the group, chosen for the first time (own, as it stood)',
    key: 'emsGroup',
    before: null,
    parts: [{ ...at('shared'), value: false }],
    after: { shared: false, amps: 16, plugs: [], intervene: false },
  },
  {
    name: 'a plug on the circuit',
    key: 'emsGroup',
    before: { shared: true, amps: 20, plugs: [A], intervene: true },
    parts: [{ ...at('plugs', B), value: true }],
    after: { shared: true, amps: 20, plugs: [A, B], intervene: true },
  },
  {
    name: 'a plug off the circuit',
    key: 'emsGroup',
    before: { shared: true, amps: 20, plugs: [A, B], intervene: true },
    parts: [at('plugs', A)],
    after: { shared: true, amps: 20, plugs: [B], intervene: true },
  },
  {
    name: 'the breaker',
    key: 'emsGroup',
    before: { shared: true, amps: 16, plugs: [A], intervene: false },
    parts: [{ ...at('amps'), value: 25 }],
    after: { shared: true, amps: 25, plugs: [A], intervene: false },
  },
  {
    name: 'the main connection of the house',
    key: 'emsMains',
    before: null,
    parts: [{ ...at(), value: '3x25' }],
    after: '3x25',
  },
  {
    name: 'a roof plane more',
    key: 'solarPlanes',
    before: [ROOF],
    parts: [{ ...at(), value: SHED }],
    after: [ROOF, SHED],
  },
  {
    name: 'the tilt of a roof plane',
    key: 'solarPlanes',
    before: [ROOF, SHED],
    parts: [{ ...at(), was: SHED, value: { ...SHED, tilt: 18 } }],
    after: [ROOF, { ...SHED, tilt: 18 }],
  },
  {
    name: 'a roof plane away',
    key: 'solarPlanes',
    before: [ROOF, SHED],
    parts: [{ ...at(), was: ROOF }],
    after: [SHED],
  },
  {
    name: 'the role of a plug, and only that',
    key: 'appliances',
    before: { devices: { [A]: { role: 'shift', hidden: true } } },
    parts: [{ ...at('devices', A, 'role'), value: 'fixed' }],
    after: { devices: { [A]: { role: 'fixed', hidden: true } } },
  },
  {
    name: 'a plug behind another',
    key: 'appliances',
    before: { devices: { [A]: { role: 'shift' } } },
    parts: [{ ...at('devices', B, 'parent'), value: A }],
    after: { devices: { [A]: { role: 'shift' }, [B]: { parent: A } } },
  },
  {
    name: 'no advice for a device',
    key: 'appliances',
    before: null,
    parts: [{ ...at('devices', A, 'noAdvice'), value: true }],
    after: { devices: { [A]: { noAdvice: true } } },
  },
  {
    name: 'a hidden device back',
    key: 'appliances',
    before: { devices: { [A]: { role: 'off', hidden: true } } },
    parts: [at('devices', A, 'hidden')],
    after: { devices: { [A]: { role: 'off' } } },
  },
  {
    name: 'a lamp filled in',
    key: 'lamps',
    before: { devices: { [A]: { w: 9 } } },
    parts: [
      { ...at('devices', B, 'w'), value: 4.5 },
      { ...at('devices', B, 'off'), value: 0.4 },
    ],
    after: { devices: { [A]: { w: 9 }, [B]: { w: 4.5, off: 0.4 } } },
  },
  {
    name: 'a lamp emptied: gone, and what it draws while off with it',
    key: 'lamps',
    before: { devices: { [A]: { w: 9, off: 0.5 }, [B]: { w: 4 } } },
    parts: [at('devices', A, 'w')],
    after: { devices: { [B]: { w: 4 } } },
  },
  {
    name: 'a name for a peak',
    key: 'peakNames',
    before: [{ name: 'Waterkoker', w: 1950, minutes: 3 }],
    parts: [{ ...at(), value: { name: 'Oven', w: 2400, minutes: 20 } }],
    after: [
      { name: 'Waterkoker', w: 1950, minutes: 3 },
      { name: 'Oven', w: 2400, minutes: 20 },
    ],
  },
  {
    name: 'a name that ends goes last in the list',
    key: 'peakNames',
    before: [
      { name: 'Oven', w: 2400, minutes: 20 },
      { name: 'Waterkoker', w: 1950, minutes: 3 },
    ],
    parts: [
      { ...at(), was: { name: 'Oven', w: 2400, minutes: 20 } },
      {
        ...at(),
        value: { name: 'Oven', w: 2400, minutes: 20, until: 9, plug: A },
      },
    ],
    after: [
      { name: 'Waterkoker', w: 1950, minutes: 3 },
      { name: 'Oven', w: 2400, minutes: 20, until: 9, plug: A },
    ],
  },
  {
    name: '0.7.2: the name of a plug that stopped, beside a "No"',
    key: 'peakNames',
    before: [{ name: '', w: 2400, minutes: 20, not: B }],
    parts: [
      {
        ...at(),
        value: { name: 'Oven', w: 2400, minutes: 20, lost: A, from: 9 },
      },
    ],
    after: [
      { name: '', w: 2400, minutes: 20, not: B },
      { name: 'Oven', w: 2400, minutes: 20, lost: A, from: 9 },
    ],
  },
  {
    name: '0.7.2: that name becomes a "No"',
    key: 'peakNames',
    before: [{ name: 'Oven', w: 2400, minutes: 20, lost: A, from: 9 }],
    parts: [
      {
        ...at(),
        was: { name: 'Oven', w: 2400, minutes: 20, lost: A, from: 9 },
        value: { name: '', w: 2400, minutes: 20, not: A },
      },
    ],
    after: [{ name: '', w: 2400, minutes: 20, not: A }],
  },
  {
    name: 'a run set ready',
    key: 'emsPlanned',
    before: [{ id: A, startMs: 1, setAtMs: 1, src: 'plug' }],
    parts: [
      { ...at(B), value: { id: B, startMs: 5, setAtMs: 2, src: 'page' } },
    ],
    after: [
      { id: A, startMs: 1, setAtMs: 1, src: 'plug' },
      { id: B, startMs: 5, setAtMs: 2, src: 'page' },
    ],
  },
  {
    name: 'a value to record',
    key: 'recSelection',
    before: { devices: { [A]: { name: 'P1', caps: ['measure_power'] } } },
    parts: [
      { ...at('devices', B, 'measure_power'), value: true, name: 'Koelkast' },
    ],
    after: {
      devices: {
        [A]: { name: 'P1', caps: ['measure_power'] },
        [B]: { name: 'Koelkast', caps: ['measure_power'] },
      },
    },
  },
  {
    name: 'the last value of a device not recorded any more',
    key: 'recSelection',
    before: {
      devices: {
        [A]: { name: 'P1', caps: ['measure_power', 'meter_power'] },
        [B]: { name: 'Koelkast', caps: ['measure_power'] },
      },
    },
    parts: [{ ...at('devices', B, 'measure_power'), name: 'Koelkast' }],
    after: {
      devices: { [A]: { name: 'P1', caps: ['measure_power', 'meter_power'] } },
    },
  },
  {
    name: 'every tick away',
    key: 'recSelection',
    before: { devices: { [A]: { name: 'P1', caps: ['measure_power'] } } },
    parts: [{ ...at(), value: { devices: {} } }],
    after: { devices: {} },
  },
  {
    name: 'how long the minutes stay',
    key: 'recRawRetentionDays',
    before: null,
    parts: [{ ...at(), value: 365 }],
    after: 365,
  },
  {
    name: 'one way of one kind of message',
    key: 'notifySettings',
    before: null,
    parts: [{ ...at('kinds', 'plan', 'flow'), value: true }],
    after: {
      ...DEFAULT_NOTIFY,
      kinds: { ...DEFAULT_NOTIFY.kinds, plan: { timeline: false, flow: true } },
    },
  },
  {
    name: 'an hour of the plan summary, in order',
    key: 'notifySettings',
    before: DEFAULT_NOTIFY,
    parts: [{ ...at('planHours', '12'), value: true }],
    after: { ...DEFAULT_NOTIFY, planHours: [8, 12, 20] },
  },
  {
    name: 'the hour of the reports',
    key: 'notifySettings',
    before: DEFAULT_NOTIFY,
    parts: [{ ...at('reportHour'), value: 9 }],
    after: { ...DEFAULT_NOTIFY, reportHour: 9 },
  },
  {
    name: 'also the plugs without a role',
    key: 'notifySettings',
    before: DEFAULT_NOTIFY,
    parts: [{ ...at('staleAll'), value: true }],
    after: { ...DEFAULT_NOTIFY, staleAll: true },
  },
  {
    name: 'all messages as they came',
    key: 'notifySettings',
    before: { ...DEFAULT_NOTIFY, reportHour: 12, planHours: [] },
    parts: [{ ...at(), value: DEFAULT_NOTIFY }],
    after: DEFAULT_NOTIFY,
  },
  {
    name: 'the tone',
    key: 'emsTone',
    before: null,
    parts: [{ ...at(), value: 'fun' }],
    after: 'fun',
  },
  {
    name: 'the short tone',
    key: 'emsTone',
    before: 'fun',
    parts: [{ ...at(), value: 'short' }],
    after: 'short',
  },
  {
    name: 'who steered, from when',
    key: 'emsSteering',
    before: [{ from: '2026-12-01 00:00', label: 'Sunpura AI' }],
    parts: [
      { ...at(), value: { from: '2026-12-20 12:30', label: 'de app (Live)' } },
    ],
    after: [
      { from: '2026-12-01 00:00', label: 'Sunpura AI' },
      { from: '2026-12-20 12:30', label: 'de app (Live)' },
    ],
  },
  {
    name: 'where a week begins',
    key: 'weekStart',
    before: 'mon',
    parts: [{ ...at(), value: 'sun' }],
    after: 'sun',
  },
  {
    name: 'light or dark',
    key: 'pageTheme',
    before: 'auto',
    parts: [{ ...at(), value: 'dark' }],
    after: 'dark',
  },
  {
    name: 'a question put away',
    key: 'pageLater',
    before: ['model'],
    parts: [{ ...at('peak:plug-1'), value: true }],
    after: ['model', 'peak:plug-1'],
  },
  {
    name: 'the first question put away',
    key: 'pageLater',
    before: null,
    parts: [{ ...at('away:2026-12-20'), value: true }],
    after: ['away:2026-12-20'],
  },
  {
    name: 'a tick for the reports',
    key: 'reportSettings',
    before: { week: true, month: false, year: false, timeline: false },
    parts: [{ ...at('month'), value: true }],
    after: { week: true, month: true, year: false, timeline: false },
  },
];

describe('one tap changes one place', () => {
  for (const t of TAPS) {
    it(`${t.key}: ${t.name}`, () => {
      const before: Store = { other: 1 };
      if (t.before !== null) before[t.key] = t.before;
      const d = desk(before);
      const a = d.send(t.key, ...copy(t.parts));
      expect(a.error).toBeUndefined();
      expect(a).toMatchObject({ ok: true, key: t.key, undo: true });
      expect(d.get(t.key)).toEqual(t.after);
      // Nothing else was touched.
      expect(new Set(d.x.sets)).toEqual(new Set([t.key]));
      // And the way back is exactly the way back.
      expect(d.undo(a)).toMatchObject({ ok: true, key: t.key });
      expect(d.get(t.key)).toEqual(t.before);
      expect(d.get('other')).toBe(1);
      // Once.
      expect(d.undo(a)).toMatchObject({ ok: false, error: 'gone' });
    });
  }

  it('every setting of the page is played here', () => {
    const played = new Set([...TAPS.map(t => t.key), 'roles', 'reserve']);
    expect([...played].sort()).toEqual([...PAGE_CHANGE_KEYS].sort());
  });

  it('never the mode, nor anything the page does not choose', () => {
    for (const key of [
      'emsMode',
      'emsReserve',
      'emsTonight',
      'emsBatteries',
      'emsAway',
      'solarLocation',
      'dbName',
      'diagAppStart',
      '__proto__',
      'constructor',
      '',
    ]) {
      expect(PAGE_CHANGE_KEYS).not.toContain(key);
      const d = desk();
      expect(d.send(key, { ...at(), value: 'live' })).toMatchObject({
        ok: false,
        error: 'bad',
      });
      expect(d.x.sets).toEqual([]);
    }
  });

  it('knows no setting the table of saves does not know', () => {
    for (const key of PAGE_CHANGE_KEYS)
      expect(key in SAVE_EFFECT, key).toBe(true);
    // Every setting the page reads and changes itself goes this way.
    const rest = PAGE_SETTINGS_KEYS.filter(k => !PAGE_CHANGE_KEYS.includes(k));
    expect(rest).toEqual([
      'diagAppStart',
      'diagControlWatch',
      'diagDevices',
      'diagSelfTest',
      'emsBatteries',
      'emsMode',
      // The switch itself is its way back.
      'pageLevel',
      'pageShut',
    ]);
  });
});

describe('what the app would not read is refused, and nothing is stored', () => {
  const no: Array<[string, PagePart, string?]> = [
    ['emsSelfMode', { ...at(), value: 'ai' }],
    ['emsNoOther', { ...at(), value: 'yes' }],
    ['pageLater', { ...at('model'), value: 'yes' }],
    ['pageLater', { ...at('no question of the app'), value: true }, 'bad'],
    ['emsShaveW', { ...at(), value: 1499 }],
    ['emsShaveW', { ...at(), value: 3050 }],
    ['emsShaveW', { ...at(), value: '3000' }],
    ['emsSchedule', { ...at('base'), value: 'all' }],
    ['emsSchedule', { ...at('blocks'), value: { ...BLOCK, days: [] } }],
    ['emsSchedule', { ...at('blocks'), value: { ...BLOCK, to: '17:00' } }],
    ['emsSchedule', { ...at('blocks'), value: { ...BLOCK, from: '17:05' } }],
    [
      'emsSchedule',
      {
        ...at('blocks'),
        value: { ...NIGHT, action: { kind: 'charge', w: 0 } },
      },
    ],
    ['planSettings', { ...at('chargeW'), value: 99 }],
    ['planSettings', { ...at('chargeW'), value: '1800' }],
    ['planSettings', { ...at('chargeW'), value: 20_001 }],
    ['batteryModel', { ...at(), value: 'S9999' }],
    ['profileOptions', { ...at('smart'), value: 1 }],
    ['feedIn', { ...at(), value: { supplier: 'nobody' } }],
    ['emsGroup', { ...at('amps'), value: 17 }],
    ['emsMains', { ...at(), value: '2x25' }],
    ['emsMains', { ...at(), value: 35 }],
    ['emsMains', { ...at(), value: '1x101' }],
    ['solarPlanes', { ...at(), value: { ...ROOF, kwp: null } }],
    ['solarPlanes', { ...at(), value: { ...ROOF, kwp: '2.4' } }],
    ['solarPlanes', { ...at(), value: { ...ROOF, tilt: 91 } }],
    ['appliances', { ...at('devices', A, 'role'), value: 'big' }],
    ['appliances', { ...at('devices', A, 'parent'), value: 'x/y' }],
    ['lamps', { ...at('devices', A, 'w'), value: 1001 }],
    ['lamps', { ...at('devices', A, 'off'), value: 21 }],
    // "Off" alone is no lamp: a half one never gets through.
    ['lamps', { ...at('devices', A, 'off'), value: 0.5 }],
    ['peakNames', { ...at(), value: { name: ' ', w: 2000, minutes: 3 } }],
    [
      'peakNames',
      { ...at(), value: { name: '', w: 2000, minutes: 3, not: '' } },
    ],
    ['emsPlanned', { ...at(A), value: { id: B, startMs: 1 } }],
    ['recSelection', { ...at(), value: { devices: { [A]: { caps: ['x'] } } } }],
    ['recRawRetentionDays', { ...at(), value: 0 }],
    ['recRawRetentionDays', { ...at(), value: 9.5 }],
    ['notifySettings', { ...at('reportHour'), value: 24 }],
    ['notifySettings', { ...at(), value: { kinds: {} } }],
    ['emsTone', { ...at(), value: 'loud' }],
    ['emsSteering', { ...at(), value: { from: '20-12-2026', label: 'x' } }],
    ['weekStart', { ...at(), value: 'tue' }],
    ['pageTheme', { ...at(), value: 'blue' }],
    ['reportSettings', { ...at('week'), value: 'on' }],
    ['reserve', { ...at(), value: 101 }],
    ['reserve', { ...at(), value: 12.5 }],
    ['reserve', { ...at(), value: null }],
    // A place there is no control for.
    ['planSettings', { ...at('minSocPct'), value: 20 }, 'bad'],
    ['planSettings', { ...at('reservePct'), value: 20 }, 'bad'],
    ['planSettings', { ...at('salderingEnd'), value: '2028-01-01' }, 'bad'],
    ['planSettings', { ...at('__proto__'), value: 20 }, 'bad'],
    ['planSettings', { ...at(), value: {} }, 'bad'],
    ['emsSchedule', { ...at(), value: { base: 'self', blocks: [] } }, 'bad'],
    ['emsGroup', { ...at('plugs', 'a b'), value: true }, 'bad'],
    ['emsGroup', { ...at(), value: { shared: false } }, 'bad'],
    ['appliances', { ...at('devices', A, 'name'), value: 'x' }, 'bad'],
    ['appliances', { ...at('devices', A), value: {} }, 'bad'],
    ['notifySettings', { ...at('kinds', 'x', 'flow'), value: true }, 'bad'],
    ['notifySettings', { ...at('planHours', '24'), value: true }, 'bad'],
    ['recSelection', { ...at('devices'), value: {} }, 'bad'],
    ['reportSettings', { ...at('day'), value: true }, 'bad'],
    ['roles', { ...at('history'), value: [] }, 'bad'],
    ['weekStart', at(), 'value'],
    ['emsSchedule', at('blocks'), 'bad'],
  ];
  it.each(no)('%s %j', (key, part, error = 'value') => {
    const d = desk({ planSettings: { capKwh: 4.8 }, lamps: { devices: {} } });
    const before = d.all();
    expect(d.send(key, part)).toMatchObject({ ok: false, error });
    expect(d.all()).toEqual(before);
    expect(d.x.sets).toEqual([]);
  });

  it('one wrong place in a request refuses all of it', () => {
    const d = desk({ planSettings: { chargeW: 1800 } });
    expect(
      d.send(
        'planSettings',
        { ...at('dischargeW'), value: 1000 },
        { ...at('chargeW'), value: 5 }
      )
    ).toMatchObject({ ok: false, error: 'value' });
    expect(d.get('planSettings')).toEqual({ chargeW: 1800 });
  });

  it('no request at all', () => {
    const d = desk();
    for (const body of [
      null,
      'x',
      [],
      {},
      { id: 'a' },
      { id: 'page-1' },
      { id: 'page-1', key: 'weekStart' },
      { id: 'page-1', key: 'weekStart', changes: [] },
      { id: 'page-1', key: 'weekStart', changes: [{ value: 'sun' }] },
      { id: 'page-1', key: 'weekStart', changes: [{ path: [1], value: 1 }] },
      { id: '<script>', key: 'weekStart', changes: [{ path: [] }] },
    ])
      expect(d.changes.do(body)).toMatchObject({ ok: false, error: 'bad' });
    expect(d.x.sets).toEqual([]);
  });
});

describe('two devices', () => {
  it('a page that stood open never takes a newer choice away', () => {
    const d = desk({ planSettings: { capKwh: 7.2, chargeW: 2000 } });
    // The phone changes the charge power; the tablet still shows 2000 and
    // changes the discharge power.
    d.send('planSettings', { ...at('chargeW'), value: 1200, was: 2000 });
    d.send('planSettings', { ...at('dischargeW'), value: 1100, was: 800 });
    expect(d.get('planSettings')).toEqual({
      capKwh: 7.2,
      chargeW: 1200,
      dischargeW: 1100,
    });
  });

  it('on the same place the last tap counts, and says what stood there', () => {
    const d = desk({ emsSchedule: { base: 'ems', blocks: [] } });
    d.send('emsSchedule', { ...at('base'), value: 'trade', was: 'ems' });
    const a = d.send('emsSchedule', {
      ...at('base'),
      value: 'self',
      was: 'ems',
    });
    expect(a).toMatchObject({ ok: true, was: ['trade'] });
    // Back is what stood there, not what this screen thought.
    d.undo(a);
    expect(d.get('emsSchedule')).toEqual({ base: 'trade', blocks: [] });
  });

  it('it stood like this already: nothing stored, nothing to take back', () => {
    const d = desk({ emsSunHold: true });
    const a = d.send('emsSunHold', { ...at(), value: true, was: false });
    expect(a).toMatchObject({ ok: true, same: true });
    expect(a.undo).toBeUndefined();
    expect(d.x.sets).toEqual([]);
    expect(d.undo(a)).toMatchObject({ ok: false, error: 'gone' });
    expect(d.get('emsSunHold')).toBe(true);
  });

  it('a row that changed elsewhere is left alone, and shown as it is', () => {
    const now = { base: 'ems', blocks: [{ ...BLOCK, to: '22:00' }, NIGHT] };
    for (const part of [
      { ...at('blocks'), was: BLOCK },
      { ...at('blocks'), was: BLOCK, value: { ...BLOCK, from: '16:00' } },
    ]) {
      const d = desk({ emsSchedule: now });
      const a = d.send('emsSchedule', part);
      expect(a).toMatchObject({ ok: false, error: 'changed', value: now });
      expect(d.x.sets).toEqual([]);
    }
    const d = desk({ solarPlanes: [{ ...ROOF, tilt: 40 }] });
    expect(
      d.send('solarPlanes', { ...at(), was: ROOF, value: SHED })
    ).toMatchObject({ ok: false, error: 'changed' });
    expect(d.get('solarPlanes')).toEqual([{ ...ROOF, tilt: 40 }]);
  });

  it('a block removed elsewhere meanwhile: the others keep their place', () => {
    const d = desk({ emsSchedule: { base: 'ems', blocks: [BLOCK, NIGHT] } });
    d.send('emsSchedule', { ...at('blocks'), was: BLOCK });
    // This page counts it as its second block still.
    const a = d.send('emsSchedule', {
      ...at('blocks'),
      was: NIGHT,
      value: { ...NIGHT, to: '06:00' },
    });
    expect(a.ok).toBe(true);
    expect(d.get('emsSchedule')).toEqual({
      base: 'ems',
      blocks: [{ ...NIGHT, to: '06:00' }],
    });
  });

  it('two plugs behind each other can not come about from two phones', () => {
    const d = desk({ appliances: { devices: { [B]: { parent: C } } } });
    d.send('appliances', { ...at('devices', A, 'parent'), value: B });
    const a = d.send('appliances', {
      ...at('devices', C, 'parent'),
      value: A,
    });
    expect(a).toMatchObject({ ok: false, error: 'ring' });
    expect(d.get('appliances')).toEqual({
      devices: { [B]: { parent: C }, [A]: { parent: B } },
    });
  });
});

describe('the way back', () => {
  it('only the own place when something else changed too', () => {
    const d = desk({ planSettings: { capKwh: 7.2, chargeW: 2000 } });
    const a = d.send('planSettings', { ...at('chargeW'), value: 1200 });
    d.put('planSettings', { capKwh: 4.8, chargeW: 1200, ownW: 40 });
    expect(d.undo(a)).toMatchObject({
      ok: true,
      value: { capKwh: 4.8, chargeW: 2000, ownW: 40 },
    });
    expect(d.get('planSettings')).toEqual({
      capKwh: 4.8,
      chargeW: 2000,
      ownW: 40,
    });
  });

  it('nothing when that place itself is another one now', () => {
    const d = desk({ planSettings: { chargeW: 2000 } });
    const a = d.send(
      'planSettings',
      { ...at('chargeW'), value: 1200 },
      { ...at('ownW'), value: 40 }
    );
    d.put('planSettings', { chargeW: 1500, ownW: 40 });
    const b = d.undo(a);
    expect(b).toMatchObject({
      ok: false,
      error: 'changed',
      value: { chargeW: 1500, ownW: 40 },
    });
    expect(d.get('planSettings')).toEqual({ chargeW: 1500, ownW: 40 });
  });

  it('a removed block comes back where it stood: the first one wins', () => {
    const third = { ...BLOCK, days: ['zo'] };
    const d = desk({
      emsSchedule: { base: 'ems', blocks: [BLOCK, NIGHT, third] },
    });
    const a = d.send('emsSchedule', { ...at('blocks'), was: NIGHT });
    d.send('emsSchedule', { ...at('base'), value: 'self' });
    expect(d.undo(a).ok).toBe(true);
    expect(d.get('emsSchedule')).toEqual({
      base: 'self',
      blocks: [BLOCK, NIGHT, third],
    });
  });

  it('per kind of place, with something else changed meanwhile', () => {
    const cases: Array<[string, unknown, PagePart[], PagePart, unknown]> = [
      [
        'emsGroup',
        { shared: true, amps: 16, plugs: [A], intervene: false },
        [at('plugs', A)],
        { ...at('amps'), value: 25 },
        { shared: true, amps: 25, plugs: [A], intervene: false },
      ],
      [
        'appliances',
        { devices: { [A]: { role: 'shift' } } },
        [{ ...at('devices', A, 'role'), value: 'off' }],
        { ...at('devices', A, 'hidden'), value: true },
        { devices: { [A]: { role: 'shift', hidden: true } } },
      ],
      [
        'lamps',
        { devices: { [A]: { w: 9 } } },
        [{ ...at('devices', B, 'w'), value: 5 }],
        { ...at('devices', A, 'w'), value: 10 },
        { devices: { [A]: { w: 10 } } },
      ],
      [
        'recSelection',
        { devices: { [A]: { name: 'P1', caps: ['measure_power', 'x'] } } },
        [{ ...at('devices', A, 'x'), name: 'P1' }],
        { ...at('devices', B, 'y'), value: true, name: 'TV' },
        {
          devices: {
            [A]: { name: 'P1', caps: ['measure_power', 'x'] },
            [B]: { name: 'TV', caps: ['y'] },
          },
        },
      ],
      [
        'notifySettings',
        DEFAULT_NOTIFY,
        [at('planHours', '8')],
        { ...at('reportHour'), value: 10 },
        { ...DEFAULT_NOTIFY, reportHour: 10 },
      ],
      [
        'emsPlanned',
        [{ id: A, startMs: 1, setAtMs: 1, src: 'page' }],
        [at(A)],
        { ...at(B), value: { id: B, startMs: 2, setAtMs: 2, src: 'page' } },
        [
          { id: B, startMs: 2, setAtMs: 2, src: 'page' },
          { id: A, startMs: 1, setAtMs: 1, src: 'page' },
        ],
      ],
      [
        'peakNames',
        [{ name: 'Oven', w: 2400, minutes: 20 }],
        [{ ...at(), was: { name: 'Oven', w: 2400, minutes: 20 } }],
        { ...at(), value: { name: 'Ketel', w: 1900, minutes: 3 } },
        [
          { name: 'Oven', w: 2400, minutes: 20 },
          { name: 'Ketel', w: 1900, minutes: 3 },
        ],
      ],
    ];
    for (const [key, before, parts, other, after] of cases) {
      const d = desk({ [key]: before });
      const a = d.send(key, ...parts);
      expect(a.ok, key).toBe(true);
      expect(d.send(key, other).ok, key).toBe(true);
      expect(d.undo(a), key).toMatchObject({ ok: true });
      expect(d.get(key), key).toEqual(after);
    }
  });

  it('of a setting that was never there: gone again, not empty', () => {
    // An empty plan setting reads as "saved with the default battery".
    const d = desk();
    const a = d.send('planSettings', { ...at('chargeW'), value: 1800 });
    expect(capacityStored(d.get('planSettings'))).toBe(false);
    d.undo(a);
    expect(d.get('planSettings')).toBeNull();
    expect(capacityStored(d.get('planSettings'))).toBeNull();
  });

  it('is gone after a restart of the app, and says so', () => {
    const d = desk({ emsSunHold: false });
    const a = d.send('emsSunHold', { ...at(), value: true });
    const again = new PageChanges({
      settings: () => ({ get: d.get, set: d.put }),
      now: () => 1,
    });
    expect(again.do({ id: 'page-9', undo: a.id })).toMatchObject({
      ok: false,
      error: 'gone',
    });
    expect(d.get('emsSunHold')).toBe(true);
  });
});

describe('the network', () => {
  it('the same request twice counts once, also after a newer tap', () => {
    const d = desk({ emsSunHold: false });
    const on = {
      id: 'phone-1',
      key: 'emsSunHold',
      changes: [{ path: [], value: true }],
    };
    expect(d.changes.do(on)).toMatchObject({ ok: true, undo: true });
    d.send('emsSunHold', { ...at(), value: false });
    // The first one comes in once more, late.
    expect(d.changes.do(on)).toMatchObject({ ok: true, value: false });
    expect(d.get('emsSunHold')).toBe(false);
    expect(d.x.sets).toHaveLength(2);
  });

  it('a new block that comes twice is one block, also after a restart', () => {
    const d = desk({ emsSchedule: { base: 'ems', blocks: [] } });
    const add = { ...at('blocks'), value: BLOCK };
    d.send('emsSchedule', add);
    // Another id: the app forgot the first one when it started again.
    expect(d.send('emsSchedule', add)).toMatchObject({ ok: true, same: true });
    expect(d.get('emsSchedule')).toEqual({ base: 'ems', blocks: [BLOCK] });
  });

  it('the way back twice is one way back', () => {
    const d = desk({ weekStart: 'mon' });
    const a = d.send('weekStart', { ...at(), value: 'sun' });
    const back = { id: 'phone-2', undo: a.id };
    expect(d.changes.do(back)).toMatchObject({ ok: true, value: 'mon' });
    d.send('weekStart', { ...at(), value: 'sun' });
    expect(d.changes.do(back)).toMatchObject({ ok: true, value: 'sun' });
    expect(d.get('weekStart')).toBe('sun');
  });

  it('what the page gave up already is not stored any more', () => {
    const d = desk({ weekStart: 'mon' });
    const body = {
      id: 'phone-3',
      key: 'weekStart',
      changes: [{ path: [], value: 'sun' }],
      by: d.x.now + 1000,
    };
    d.x.now += 1001;
    expect(d.changes.do(body)).toMatchObject({ ok: false, error: 'late' });
    expect(d.get('weekStart')).toBe('mon');
    expect(d.changes.do({ ...body, by: d.x.now })).toMatchObject({ ok: true });
  });

  // 0.7.0: what was asked is remembered only as long as the app runs.
  it('sent before the app started again: not done once more', () => {
    const d = desk({ weekStart: 'mon', emsSunHold: true });
    const started = d.x.now;
    d.x.now += 60_000;
    const body = {
      id: 'phone-4',
      key: 'weekStart',
      changes: [{ path: [], value: 'sun' }],
    };
    expect(d.changes.do({ ...body, sent: started - 1 })).toMatchObject({
      ok: false,
      error: 'lost',
      value: 'mon',
    });
    expect(d.get('weekStart')).toBe('mon');
    // A way back that may have been taken already: the same.
    expect(
      d.changes.do({
        id: 'phone-5',
        undo: 'phone-1',
        key: 'emsSunHold',
        sent: started - 1,
      })
    ).toMatchObject({ ok: false, error: 'lost', value: true });
    // Of a setting that is no business of the page nothing is told.
    const no = d.changes.do({ ...body, key: 'emsMode', sent: started - 1 });
    expect(no).toMatchObject({ ok: false, error: 'lost' });
    expect('value' in no).toBe(false);
    // Since then: as always.
    expect(d.changes.do({ ...body, sent: started })).toMatchObject({
      ok: true,
    });
    expect(d.get('weekStart')).toBe('sun');
  });

  it('sent before the app started again, and too late as well: nobody knows', () => {
    // "Too late" says that it was never stored, and that is not sure here.
    const d = desk({ weekStart: 'sun' });
    const body = {
      id: 'phone-5',
      key: 'weekStart',
      changes: [{ path: [], value: 'mon' }],
      sent: d.x.now - 60_000,
      by: d.x.now - 36_000,
    };
    expect(d.changes.do(body)).toMatchObject({
      ok: false,
      error: 'lost',
      value: 'sun',
    });
    // Asked for the first time, and too late: that is sure.
    expect(
      d.changes.do({ ...body, id: 'phone-6', sent: undefined })
    ).toMatchObject({ ok: false, error: 'late' });
    expect(d.get('weekStart')).toBe('sun');
  });

  it('what was given up: from when it is sure, and how it is now', () => {
    const d = desk({ weekStart: 'mon' });
    const started = d.x.now;
    d.x.now += 5000;
    const a = d.changes.do({
      id: 'phone-6',
      gone: ['phone-7'],
      look: ['weekStart', 'emsMode', 'reserve', 5],
    });
    expect(a).toMatchObject({
      ok: true,
      known: { 'phone-7': null },
      since: started,
    });
    expect(Object.keys(a.now!)).toEqual(['weekStart', 'reserve']);
    expect(a.now!.weekStart).toBe('mon');
    // Asked once more (the first answer got lost): the same, not "refused".
    // Should it still come in, then it is.
    expect(
      d.changes.do({ id: 'phone-6', gone: ['phone-7'], look: [] })
    ).toMatchObject({ known: { 'phone-7': null }, since: started });
    expect(
      d.changes.do({
        id: 'phone-7',
        key: 'weekStart',
        changes: [{ path: [], value: 'sun' }],
      })
    ).toMatchObject({ ok: false, error: 'late' });
    expect(d.get('weekStart')).toBe('mon');
    // An answer that is no longer kept: from then on it is sure again.
    for (let i = 0; i < 400; i++) {
      d.x.now += 10;
      d.send('emsShaveW', { ...at(), value: 3200 + 100 * (i % 2) });
    }
    const b = d.changes.do({ id: 'phone-8', gone: ['phone-9'], look: [] });
    expect(b.since).toBeGreaterThan(started);
    expect(b.since).toBeLessThan(d.x.now);
  });

  it('Homey takes nothing: everything is as it was, and it says so', () => {
    const d = desk({ weekStart: 'mon' });
    d.x.failAt = 1;
    expect(d.send('weekStart', { ...at(), value: 'sun' })).toMatchObject({
      ok: false,
      error: 'not_kept',
      value: 'mon',
    });
    // Two settings that belong together: both or none.
    const first = setReserve(null, null, 45, 5)!;
    const e = desk({ planSettings: first.plan, emsReserve: first.kept });
    const before = e.all();
    e.x.failAt = 2;
    expect(e.send('planSettings', { ...at('ownW'), value: 41 })).toMatchObject({
      ok: false,
      error: 'not_kept',
    });
    expect(e.all()).toEqual(before);
  });

  it('a store that fails altogether gives an answer, no crash', () => {
    const changes = new PageChanges({
      settings: () => {
        throw new Error('no settings');
      },
      now: () => 5,
    });
    expect(
      changes.do({ id: 'page-1', key: 'weekStart', changes: [{ path: [] }] })
    ).toMatchObject({ ok: false, error: 'not_kept' });
  });

  it('keeps a few answers, not all of them for ever', () => {
    const d = desk({ emsShaveW: 3000 });
    const a = d.send('emsShaveW', { ...at(), value: 3100 });
    for (let i = 0; i < 60; i++)
      d.send('emsShaveW', { ...at(), value: 3200 + 100 * (i % 2) });
    expect(d.undo(a)).toMatchObject({ ok: false, error: 'gone' });
    type Kept = Map<string, { made: unknown }>;
    const kept = (d.changes as unknown as { kept: Kept }).kept;
    // Whole settings only of the last forty; of the others the answer alone.
    const back = [...kept.values()].filter(x => x.made !== null);
    expect(back.length).toBe(40);
    for (let i = 0; i < 400; i++)
      d.send('emsShaveW', { ...at(), value: 3200 + 100 * (i % 2) });
    expect(kept.size).toBeLessThanOrEqual(301);
  });

  it('seven phones: what was asked half a minute ago is still known', () => {
    // Else the page says "the app started again", and it did not.
    const d = desk({ emsShaveW: 3000 });
    d.x.now += 60_000;
    const sent = d.x.now;
    const mine = {
      id: 'phone-1',
      key: 'emsShave',
      changes: [{ path: [], value: true }],
    };
    expect(d.changes.do(mine).ok).toBe(true); // the answer gets lost
    for (let i = 0; i < 100; i++) {
      d.x.now += 160;
      d.send('emsShaveW', { ...at(), value: 3200 + 100 * (i % 2) });
    }
    expect(d.changes.do({ ...mine, sent })).toMatchObject({
      ok: true,
      value: true,
    });
  });

  it('tells the app which settings a tap just stored', () => {
    const d = desk();
    d.send('emsShave', { ...at(), value: true });
    expect(d.changes.fromPage('emsShave')).toBe(true);
    expect(d.changes.fromPage('emsShaveW')).toBe(false);
    d.x.now += 2000;
    expect(d.changes.fromPage('emsShave')).toBe(false);
    expect(d.x.changed).toEqual(['emsShave']);
  });
});

describe('the meters', () => {
  const OLD = {
    current: { grid: [ref(A), ref(B)], pv_ac: [ref(C)] },
    history: [
      { role: 'grid', ...ref(A), from: 100, to: null },
      { role: 'grid', ...ref(B), from: 100, to: null },
      { role: 'pv_ac', ...ref(C), from: 100, to: null },
    ],
  };

  it('one slot of one role, with when it changed', () => {
    const d = desk({ roles: OLD });
    const a = d.send('roles', {
      ...at('current', 'grid'),
      was: ref(B),
      value: ref(C),
    });
    expect(a).toMatchObject({
      ok: true,
      value: { current: { grid: [ref(A), ref(C)], pv_ac: [ref(C)] } },
    });
    const now = readRoles(d.get('roles'))!;
    const s = Math.floor(d.x.now / 1000);
    expect(now.history).toEqual([
      OLD.history[0],
      { role: 'grid', ...ref(B), from: 100, to: s },
      OLD.history[2],
      { role: 'grid', ...ref(C), from: s, to: null },
    ]);
    // Back: the seconds in between leave no trace in the history.
    d.undo(a);
    expect(d.get('roles')).toEqual(OLD);
  });

  it('a slot emptied, and one filled', () => {
    const d = desk({ roles: OLD });
    d.send('roles', { ...at('current', 'grid'), was: ref(A) });
    expect(readRoles(d.get('roles'))!.current.grid).toEqual([ref(B)]);
    d.send('roles', { ...at('current', 'pv_dc'), value: ref(A) });
    expect(readRoles(d.get('roles'))!.current).toEqual({
      grid: [ref(B)],
      pv_ac: [ref(C)],
      pv_dc: [ref(A)],
    });
    d.send('roles', { ...at('current', 'pv_ac'), was: ref(C) });
    expect(readRoles(d.get('roles'))!.current).toEqual({
      grid: [ref(B)],
      pv_dc: [ref(A)],
    });
  });

  it('a meter chosen that stands in another slot already: once', () => {
    const d = desk({ roles: OLD });
    const a = d.send('roles', {
      ...at('current', 'grid'),
      was: ref(A),
      value: ref(B),
    });
    expect(readRoles(d.get('roles'))!.current.grid).toEqual([ref(B)]);
    // Something else meanwhile, then back: at its own place again.
    d.send('roles', { ...at('current', 'pv_ac'), was: ref(C) });
    d.undo(a);
    expect(readRoles(d.get('roles'))!.current.grid).toEqual([ref(A), ref(B)]);
  });

  it('changed on another phone: not over it', () => {
    const d = desk({ roles: OLD });
    d.send('roles', { ...at('current', 'grid'), was: ref(A), value: ref(C) });
    const now = d.get('roles');
    expect(
      d.send('roles', { ...at('current', 'grid'), was: ref(A) })
    ).toMatchObject({ ok: false, error: 'changed' });
    expect(d.get('roles')).toEqual(now);
  });

  it('no more meters than the role takes, no role that is not there', () => {
    const d = desk({ roles: OLD });
    d.send('roles', { ...at('current', 'grid'), value: ref(C) });
    expect(
      d.send('roles', {
        ...at('current', 'grid'),
        value: ref('44444444-4444-4444-8444-444444444444'),
      })
    ).toMatchObject({ ok: false, error: 'full' });
    expect(
      d.send('roles', { ...at('current', 'gas'), value: ref(A) })
    ).toMatchObject({ ok: false, error: 'value' });
    expect(
      d.send('roles', { ...at('current', '__proto__'), value: ref(A) })
    ).toMatchObject({ ok: false, error: 'value' });
    expect(
      d.send('roles', { ...at('current', `battery_meter:${A}`), value: ref(C) })
    ).toMatchObject({ ok: true });
  });

  it('the proposal, only while nothing is chosen yet', () => {
    const want = { grid: [ref(A)], pv_ac: [ref(C)] };
    const part = { ...at('current'), value: want };
    const d = desk();
    const a = d.send('roles', part);
    expect(a.ok).toBe(true);
    expect(readRoles(d.get('roles'))!.current).toEqual(want);
    d.undo(a);
    expect(d.get('roles')).toBeNull();
    // Meanwhile chosen on the phone: the proposal does not go over it.
    const e = desk({ roles: OLD });
    expect(e.send('roles', part)).toMatchObject({
      ok: false,
      error: 'changed',
    });
    // "Suggestie opnieuw": over what this screen shows.
    expect(e.send('roles', { ...part, was: OLD.current }).ok).toBe(true);
    expect(readRoles(e.get('roles'))!.current).toEqual(want);
  });
});

describe('found by the night check of 0.7.0', () => {
  it('fewer days to keep only over the number that was asked about', () => {
    const d = desk({ recRawRetentionDays: 365 });
    const fewer = { ...at(), value: 100 };
    // The page asked nothing: it thought there were 90.
    expect(d.send('recRawRetentionDays', { ...fewer, was: 90 })).toMatchObject({
      ok: false,
      error: 'changed',
      value: 365,
    });
    expect(d.send('recRawRetentionDays', fewer).error).toBe('changed');
    expect(d.get('recRawRetentionDays')).toBe(365);
    const a = d.send('recRawRetentionDays', { ...fewer, was: 365 });
    expect(a).toMatchObject({ ok: true, was: [365], undo: true });
    expect(d.undo(a).ok).toBe(true);
    // More days throws nothing away.
    d.send('recRawRetentionDays', { ...at(), value: 400, was: 90 });
    expect(d.get('recRawRetentionDays')).toBe(400);
  });

  it('the reserve that stands there already: nothing stored, and said', () => {
    const d = desk({ planSettings: { chargeW: 1800, reservePct: 30 } });
    expect(d.send('reserve', { ...at(), value: 30 })).toMatchObject({
      ok: true,
      same: true,
      value: 30,
    });
    expect(d.x.sets).toEqual([]);
    expect(d.x.changed).toEqual([]);
    // Chosen on tab Vandaag, with a way back there: "from now on" is new.
    const w = setReserve(d.get('planSettings'), null, 45, 1)!;
    d.put('planSettings', w.plan);
    d.put('emsReserve', w.kept);
    expect(reserveView(w.plan, w.kept).was).toBe(30);
    expect(d.send('reserve', { ...at(), value: 45 }).same).toBeUndefined();
    expect(reserveView(d.get('planSettings'), d.get('emsReserve'))).toEqual({
      pct: 45,
      was: null,
    });
  });

  it('a 21st name that ends: the oldest goes, as the reader has it', () => {
    const oven = { name: 'Oven', w: 2400, minutes: 20 };
    const old = Array.from({ length: 20 }, (_, i) => ({
      name: `P${i}`,
      w: 1000 + i,
      minutes: 5,
      until: 1000 + i,
      plug: A,
    }));
    const d = desk({ peakNames: [...old, oven] });
    const ended = { ...oven, until: 99_999, plug: B };
    const a = d.send(
      'peakNames',
      { ...at(), was: oven },
      { ...at(), value: ended }
    );
    expect(a.ok).toBe(true);
    expect(d.get('peakNames')).toEqual([...old.slice(1), ended]);
    expect(d.undo(a).ok).toBe(true);
    expect(d.get('peakNames')).toEqual([...old, oven]);
  });

  it('the numbers of the plan are told as the plan reads them', () => {
    const d = desk({
      planSettings: { chargeW: '1800', dischargeW: 99_999, etaCPct: null },
    });
    const a = d.send('planSettings', { ...at('ownW'), value: 30 });
    expect(a.value).toEqual({ chargeW: 1800, ownW: 30 });
    // What is stored of the others is left alone.
    expect(d.get('planSettings')).toEqual({
      chargeW: '1800',
      dischargeW: 99_999,
      etaCPct: null,
      ownW: 30,
    });
    d.send('planSettings', { ...at('capKwh'), value: 7.2 });
    expect(d.send('planSettings', { ...at('ownW'), value: 30 }).value).toEqual({
      chargeW: 1800,
      ownW: 30,
      capKwh: 7.2,
    });
  });
});

describe('the last request of a page that closes', () => {
  it('has the taps that waited, in their order, each by its own name', () => {
    const d = desk({ planSettings: { capKwh: 7.2 } });
    const one = (
      id: string,
      key: string,
      value: unknown,
      ...path: string[]
    ) => ({
      id,
      key,
      changes: [{ path, value }],
    });
    const sun = one('page-a', 'emsSunHold', true);
    const more = [
      one('page-b', 'planSettings', 1800, 'chargeW'),
      one('page-c', 'emsMode', 'live'), // never this way
      one('page-d', 'planSettings', 99_999, 'chargeW'), // refused
      null,
      { ...one('page-e', 'emsShave', true), by: d.x.now - 1 }, // too late
      one('page-f', 'planSettings', 2000, 'chargeW'),
    ];
    const a = d.changes.do({ ...sun, and: more });
    expect(a).toMatchObject({ ok: true, id: 'page-a', key: 'emsSunHold' });
    const now = {
      emsSunHold: true,
      planSettings: { capKwh: 7.2, chargeW: 2000 },
    };
    expect(d.all()).toEqual(now);
    // The page went on after all, and asks each again: counted once.
    d.put('planSettings', { capKwh: 7.2, chargeW: 1000 });
    for (const x of [sun, more[0], more[5]])
      expect(d.changes.do(x)).toMatchObject({ ok: true });
    expect(d.get('planSettings')).toEqual({ capKwh: 7.2, chargeW: 1000 });
    expect(d.changes.do(more[3])).toMatchObject({ ok: false, error: 'bad' });
  });

  it('no more than thirty, and not one inside another', () => {
    const d = desk();
    const tick = (n: number) => ({
      id: `page-${n}`,
      key: 'notifySettings',
      changes: [{ path: ['planHours', String(n % 24)], value: true }],
    });
    const deep = { ...tick(1), and: [{ ...tick(2), and: [tick(3)] }] };
    d.changes.do(deep);
    const hours = (): number[] =>
      (d.get('notifySettings') as { planHours: number[] }).planHours;
    expect(hours()).toEqual([1, 2, 8, 20]);
    d.x.sets.length = 0;
    d.changes.do({
      ...tick(100),
      and: Array.from({ length: 60 }, (_, i) => ({
        id: `more-${i}`,
        key: 'emsShaveW',
        changes: [{ path: [], value: 1500 + 100 * i }],
      })),
    });
    expect(d.x.sets.filter(k => k === 'emsShaveW')).toHaveLength(30);
  });
});

describe('0.7.0: a power as text ("2.400") is never 2.4', () => {
  const plane = (kwp: unknown) => ({ kwp, tilt: 30, compass: 180, kind: 'ac' });
  const block = (w: unknown) => ({
    days: ['ma'],
    from: '01:00',
    to: '02:00',
    action: { kind: 'charge', w },
  });
  it.each(['2.400', '2,400', '2 400'])('%j is refused', raw => {
    const d = desk();
    for (const [key, path, value] of [
      ...SETTING_DEFS.filter(x => x.kind === 'number' && x.id !== 'reservePct')
        .filter(x => !x.fixed)
        .map(x => ['planSettings', [x.id], raw] as const),
      ['reserve', [], raw],
      ['emsShaveW', [], raw],
      ['recRawRetentionDays', [], raw],
      ['lamps', ['devices', 'hal', 'w'], raw],
      ['solarPlanes', [], plane(raw)],
      ['emsSchedule', ['blocks'], block(raw)],
    ] as Array<[string, string[], unknown]>) {
      const a = d.send(key, { path, value });
      expect([key, path, a.error]).toEqual([key, path, 'value']);
    }
    expect(d.all()).toEqual({});
  });

  it('the kWh a year of the feed-in: as it was meant; a price as ever', () => {
    for (const yearKwh of ['2.400', '2,400', '2 400', '2400', 2400]) {
      const d = desk();
      const overrides = { yearKwh, fee: '0,127', bonusPct: '2.5' };
      d.send('feedIn', { path: [], value: { supplier: 'other', overrides } });
      expect(d.get('feedIn')).toMatchObject({
        overrides: { yearKwh: 2400, fee: 0.127, bonusPct: 2.5 },
      });
    }
  });
});

// 0.7.2: a new installation asks what is on the backup outlet.
describe('the question about the backup outlet', () => {
  /** The settings as the first start of a new installation leaves them. */
  const fresh = (): Store => {
    const { plan, kept } = startReserve(null, null, false, 1)!;
    return { planSettings: plan, emsReserve: kept };
  };
  const view = (d: ReturnType<typeof desk>) =>
    reserveView(d.get('planSettings'), d.get('emsReserve'));
  const later = { ...at('later'), value: true };

  it('“Nee” is the 0 % that stands there: stored all the same, with a way back', () => {
    const d = desk(fresh());
    expect(view(d)).toEqual({ pct: 0, was: null, ask: 'open' });
    const a = d.send('reserve', { ...at(), value: 0, was: 0 });
    expect(a).toMatchObject({ ok: true, value: 0, undo: true });
    expect(a.same).toBeUndefined();
    expect(view(d)).toEqual({ pct: 0, was: null });
    expect(d.get('planSettings')).toEqual({ reservePct: 0 });
    // Once more, on another phone: it is so already.
    expect(d.send('reserve', { ...at(), value: 0 }).same).toBe(true);
    expect(d.undo(a).ok).toBe(true);
    expect(d.all()).toEqual(fresh());
  });

  it('"Ja" keeps the proposal, and another number can follow', () => {
    const d = desk(fresh());
    const a = d.send('reserve', { ...at(), value: 30, was: 0 });
    expect(view(d)).toEqual({ pct: 30, was: null });
    expect(d.x.changed).toEqual(['reserve']); // a new plan
    d.send('reserve', { ...at(), value: 45, was: 30 });
    expect(view(d)).toEqual({ pct: 45, was: null });
    // The first tap can no longer be taken back: it was chosen again.
    expect(d.undo(a)).toMatchObject({ ok: false, error: 'changed' });
  });

  it('"Later" changes nothing the plan uses, and can be taken back', () => {
    const d = desk(fresh());
    const a = d.send('reserve', later);
    expect(a).toMatchObject({ ok: true, value: 0, undo: true });
    expect(view(d)).toEqual({ pct: 0, was: null, ask: 'later' });
    expect(d.x.sets).toEqual(['emsReserve']);
    expect(d.x.changed).toEqual([]); // no plan run for it
    expect(d.send('reserve', later).same).toBe(true);
    expect(d.undo(a).ok).toBe(true);
    expect(d.all()).toEqual(fresh());
  });

  it('taken back after it was answered: the answer stays', () => {
    const d = desk(fresh());
    const a = d.send('reserve', later);
    d.send('reserve', { ...at(), value: 30 });
    expect(d.undo(a)).toMatchObject({ ok: false, error: 'changed' });
    expect(view(d)).toEqual({ pct: 30, was: null });
  });

  it('"Later" taken back after a number of the battery was chosen', () => {
    const d = desk(fresh());
    const a = d.send('reserve', later);
    d.send('planSettings', { ...at('capKwh'), value: 7.2 });
    expect(d.undo(a).ok).toBe(true);
    expect(view(d).ask).toBe('open');
    expect(d.get('planSettings')).toEqual({ capKwh: 7.2, reservePct: 0 });
    expect(savedPlanSettings(k => d.get(k))).not.toBeNull();
  });

  it('an answer from "Later" goes back to it', () => {
    const d = desk(fresh());
    d.send('reserve', later);
    const a = d.send('reserve', { ...at(), value: 0 });
    expect(view(d).ask).toBeUndefined();
    d.undo(a);
    expect(view(d).ask).toBe('later');
  });

  it('nobody else is asked: there is nothing to put off', () => {
    for (const s of [
      {},
      { planSettings: { capKwh: 7.2, reservePct: 30 } },
      // Answered already, here or on another phone.
      {
        planSettings: { reservePct: 0 },
        emsReserve: { prev: 0, set: 0, atMs: 1, fixed: 1, bare: 1 },
      },
      // A backup of an earlier installation came over the open question.
      { ...fresh(), planSettings: { reservePct: 30 } },
    ]) {
      const d = desk(s);
      expect(d.send('reserve', later)).toMatchObject({ error: 'changed' });
      expect(d.x.sets).toEqual([]);
    }
    const d = desk(fresh());
    for (const part of [
      { ...at('later'), value: false },
      { ...at('later') },
      { ...at('ask'), value: 2 },
      { ...at('later', 'x'), value: true },
    ])
      expect(d.send('reserve', part).ok).toBe(false);
    expect(d.all()).toEqual(fresh());
  });

  it('the numbers of the battery and the question leave each other alone', () => {
    const d = desk(fresh());
    // Only what the page has on the sheet of the battery: nothing was saved.
    const first = d.send('planSettings', { ...at('chargeW'), value: 1800 });
    expect(first.value).toEqual({ chargeW: 1800, reservePct: 0 });
    expect(view(d).ask).toBe('open');
    expect(savedPlanSettings(k => d.get(k))).toEqual({
      chargeW: 1800,
      reservePct: 0,
    });
    const back = d.undo(first);
    expect(back.value).toBeNull(); // not "saved, without the capacity"
    expect(view(d).ask).toBe('open');
    d.send('planSettings', { ...at('capKwh'), value: 7.2 });
    d.send('reserve', { ...at(), value: 0 });
    expect(d.get('planSettings')).toEqual({ capKwh: 7.2, reservePct: 0 });
  });
});

describe('the reserve and the numbers of the battery', () => {
  const stored = (d: ReturnType<typeof desk>) =>
    savedPlanSettings(k => d.get(k));

  it('the reserve of tab Sturing is stored as POST /ems/quick does', () => {
    for (const plan of [null, { chargeW: 1800 }, { exportEur: 0.08 }]) {
      const d = desk(plan === null ? {} : { planSettings: plan });
      const a = d.send('reserve', { ...at(), value: 45, was: 30 });
      const w = setReserve(plan, null, 45, d.x.now, true)!;
      expect(d.get('planSettings')).toEqual(w.plan);
      expect(d.get('emsReserve')).toEqual(w.kept);
      expect(reserveView(d.get('planSettings'), d.get('emsReserve'))).toEqual({
        pct: 45,
        was: null,
      });
      // The reserve alone says nothing about the battery.
      expect(stored(d)).toEqual(
        plan && 'chargeW' in plan ? { ...plan, reservePct: 45 } : plan
      );
      expect(d.undo(a).ok).toBe(true);
      expect(d.get('planSettings')).toEqual(plan);
      expect(d.get('emsReserve')).toBeNull();
    }
  });

  it('back also when a number of the plan changed meanwhile', () => {
    const d = desk();
    const a = d.send('reserve', { ...at(), value: 45 });
    d.send('planSettings', { ...at('chargeW'), value: 1800 });
    expect(d.undo(a).ok).toBe(true);
    expect(d.get('planSettings')).toEqual({ chargeW: 1800 });
    expect(stored(d)).toEqual({ chargeW: 1800 });
  });

  it('not when the reserve was chosen again, here or on Vandaag', () => {
    const d = desk({ planSettings: { chargeW: 1800 } });
    const a = d.send('reserve', { ...at(), value: 45 });
    const w = setReserve(
      d.get('planSettings'),
      d.get('emsReserve'),
      80,
      d.x.now + 5
    )!;
    d.put('planSettings', w.plan);
    d.put('emsReserve', w.kept);
    expect(d.undo(a)).toMatchObject({ ok: false, error: 'changed' });
    expect(d.get('planSettings')).toEqual({ chargeW: 1800, reservePct: 80 });
  });

  it('a number of the sheet Accu says something about the battery', () => {
    const d = desk();
    d.send('reserve', { ...at(), value: 45 });
    expect(stored(d)).toBeNull();
    const a = d.send('planSettings', { ...at('chargeW'), value: 1800 });
    expect(stored(d)).toEqual({ reservePct: 45, chargeW: 1800 });
    // Back to the default: it was saved all the same, as 0.6.11 has it.
    d.send('planSettings', { ...at('chargeW'), value: 2400 });
    expect(stored(d)).toEqual({ reservePct: 45 });
    expect(capacityStored(stored(d))).toBe(false);
    expect(a.ok).toBe(true);
  });

  it('the first number taken back: nothing was ever said again', () => {
    for (const other of [false, true]) {
      const d = desk();
      d.send('reserve', { ...at(), value: 45 });
      const a = d.send('planSettings', { ...at('chargeW'), value: 1800 });
      // Something else in between, that says nothing about the battery.
      if (other) d.send('planSettings', { ...at('exportEur'), value: 0.08 });
      expect(d.undo(a).ok).toBe(true);
      expect(d.get('planSettings')).toEqual({
        reservePct: 45,
        ...(other ? { exportEur: 0.08 } : {}),
      });
      expect(stored(d)).toEqual(other ? { exportEur: 0.08 } : null);
    }
  });

  it('the tariff says nothing about it either', () => {
    const d = desk();
    d.send('reserve', { ...at(), value: 45 });
    d.send('planSettings', { ...at('exportEur'), value: 0.08 });
    expect(stored(d)).toEqual({ exportEur: 0.08 });
  });
});

describe('it is read as what 0.6.11 stored', () => {
  /** Tab Instellingen of 0.6.11: every field, only what differs. */
  const oldSave = (v: Record<string, number>): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const d of SETTING_DEFS) {
      if (d.fixed || d.id === 'reservePct') continue;
      if (v[d.id] !== d.def || d.id === 'capKwh') out[d.id] = v[d.id]!;
    }
    return out;
  };

  it('the numbers of the plan, one by one or all at once', () => {
    let seed = 7;
    const r = (n: number): number =>
      (seed = (seed * 48_271) % 2_147_483_647) % n;
    const defs = SETTING_DEFS.filter(
      d => !d.fixed && d.kind === 'number' && d.id !== 'reservePct'
    );
    for (let round = 0; round < 60; round++) {
      const v = Object.fromEntries(defs.map(d => [d.id, Number(d.def)]));
      const d = desk();
      d.send('planSettings', { ...at('capKwh'), value: v.capKwh });
      for (let i = 0; i < 12; i++) {
        const def = defs[r(defs.length)]!;
        const steps = Math.round((def.max! - def.min!) / def.step!);
        const x = Number((def.min! + r(steps + 1) * def.step!).toFixed(3));
        v[def.id] = x;
        expect(d.send('planSettings', { ...at(def.id), value: x }).ok).toBe(
          true
        );
      }
      expect(d.get('planSettings')).toEqual(oldSave(v));
      expect(readPlanSettings(d.get('planSettings')).notes).toEqual([]);
    }
  });

  it('the readers of the app take every stored setting as it is', () => {
    const read: Record<string, (raw: unknown) => unknown> = {
      emsSchedule: raw => readSchedule(raw).schedule,
      emsGroup: readGroupSettings,
      emsMains: raw => (readMains(raw) === null ? null : raw),
      solarPlanes: raw => parsePlanes(raw).planes,
      appliances: readApplianceSettings,
      lamps: readLampSettings,
      notifySettings: readNotify,
      recSelection: readSelection,
    };
    for (const t of TAPS.filter(x => x.key in read)) {
      const d = desk(t.before === null ? {} : { [t.key]: t.before });
      d.send(t.key, ...copy(t.parts));
      expect(read[t.key]!(d.get(t.key)), t.name).toEqual(d.get(t.key));
    }
  });
});

describe('many devices, random', () => {
  /**
   * Seven devices with a screen of some time ago, each tapping somewhere, some
   * taking it back, some asking twice, one of them a page of 0.6.11 that
   * writes a whole setting now and then. After every request each place is
   * what the last tap on it made of it, and no other place moved.
   */
  const PLACES: Array<[string, string[], unknown[]]> = [
    ['emsSchedule', ['base'], ['ems', 'self', 'trade', 'hold']],
    ['planSettings', ['chargeW'], [600, 1800, 2400, 3000]],
    ['planSettings', ['dischargeW'], [800, 1100]],
    ['planSettings', ['ownW'], [20, 25, 40]],
    ['emsGroup', ['shared'], [true, false]],
    ['emsGroup', ['amps'], [10, 16, 25]],
    ['emsGroup', ['plugs', A], [true, null]],
    ['emsGroup', ['plugs', B], [true, null]],
    ['emsMains', [], ['1x25', '3x63', 'unknown']],
    ['appliances', ['devices', A, 'role'], ['shift', 'off']],
    ['appliances', ['devices', A, 'hidden'], [true, null]],
    ['appliances', ['devices', B, 'noAdvice'], [true, null]],
    ['notifySettings', ['kinds', 'day', 'flow'], [true, false]],
    ['notifySettings', ['planHours', '8'], [true, null]],
    ['notifySettings', ['reportHour'], [7, 8, 9]],
    ['recSelection', ['devices', A, 'measure_power'], [true, null]],
    ['recSelection', ['devices', A, 'meter_power'], [true, null]],
    ['emsSunHold', [], [true, false]],
  ];
  const read = (d: ReturnType<typeof desk>, i: number): unknown => {
    const [key, path] = PLACES[i]!;
    const raw = d.get(key);
    const from: Record<string, () => unknown> = {
      emsSchedule: () => readSchedule(raw).schedule,
      planSettings: () => readPlanSettings(raw).values,
      emsGroup: () => readGroupSettings(raw),
      emsMains: () => raw,
      appliances: () => readApplianceSettings(raw),
      notifySettings: () => readNotify(raw),
      recSelection: () => ({
        devices: Object.fromEntries(
          Object.entries(readSelection(raw).devices).map(([id, x]) => [
            id,
            x.caps,
          ])
        ),
      }),
      emsSunHold: () => raw === true,
    };
    let v = from[key]!();
    for (const p of path) {
      if (Array.isArray(v)) v = v.map(String).includes(p) ? true : null;
      else v = (v as Record<string, unknown> | null | undefined)?.[p] ?? null;
    }
    return v;
  };

  it.each([1, 2, 3, 4, 5, 6])('round %i', round => {
    let s = round * 7919;
    const r = (n: number): number =>
      Math.floor(((s = (s * 48_271) % 2_147_483_647) / 2_147_483_647) * n);
    const d = desk({ planSettings: { capKwh: 7.2, minProfitEur: 0.03 } });
    const model = PLACES.map((_, i) => read(d, i));
    const mine: Array<{
      i: number;
      body: object;
      a: PageAnswer;
      was: unknown;
    }> = [];
    let n = 0;
    for (let step = 0; step < 900; step++) {
      d.x.now += 100 + r(3000);
      const what = r(10);
      if (what < 6 || mine.length === 0) {
        const i = r(PLACES.length);
        const [key, path, values] = PLACES[i]!;
        const value = values[r(values.length)];
        const body = {
          id: `dev${r(7)}-${++n}`,
          key,
          // What this screen thought stood there: any value will do.
          changes: [{ path, value, was: values[r(values.length)], name: 'P1' }],
        };
        const was = model[i];
        const a = d.changes.do(body);
        expect(a.ok).toBe(true);
        model[i] = value ?? null;
        mine.push({ i, body, a, was });
      } else if (what < 8) {
        // Back, of any of the last few.
        const m = mine[mine.length - 1 - r(Math.min(5, mine.length))]!;
        const now = model[m.i];
        const b = d.undo(m.a);
        const set = (m.body as { changes: Array<{ value: unknown }> })
          .changes[0]!.value;
        if (b.ok) {
          expect(sameValue(now, set ?? null)).toBe(true);
          model[m.i] = m.was;
        } else expect(['gone', 'changed']).toContain(b.error);
      } else {
        // An answer got lost: the same request again changes nothing.
        d.changes.do(mine[mine.length - 1 - r(Math.min(8, mine.length))]!.body);
      }
      expect(PLACES.map((_, i) => read(d, i))).toEqual(model);
      expect(d.get('planSettings')).toMatchObject({
        capKwh: 7.2,
        minProfitEur: 0.03,
      });
    }
  });
});
