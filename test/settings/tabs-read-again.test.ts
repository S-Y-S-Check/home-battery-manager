import { describe, expect, it } from 'vitest';
import { batteryModelView } from '../../lib/ems/battery-models';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../../lib/ems/plan-settings';
import {
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.7: tabs Instellingen, Meldingen, Bronnen and Opnemen are read again
 * each time they open, so a change made on a phone, in another window or by
 * a flow meanwhile is on the screen. 0.7.0: a tap saves only its own place,
 * so it is not undone either on a page that stood open all the time.
 */

type Done = (err: string | null, v?: unknown) => void;
type Homey = {
  api: (m: string, uri: string, data: unknown, cb: Done) => void;
  get: (key: string, cb: Done) => void;
  set: (key: string, value: unknown, cb: Done) => void;
};

interface World extends SettingsPage {
  /** Questions and settings read or saved, in order. */
  log: string[];
  /** Answers that wait: from hold() until free(). */
  hold: (what: RegExp) => void;
  free: () => void;
  broken: RegExp | null;
  tab: (name: string) => void;
  type: (el: FakeEl, v: string) => void;
}

const P1 = { deviceId: 'p1', capability: 'measure_power' };
const P2 = { deviceId: 'p2', capability: 'measure_power' };
const PV = { deviceId: 'pv', capability: 'measure_power' };
const CAND = [P1, P2, PV].map(r => ({ ...r, name: r.deviceId, value: 1 }));
const ROOF = { name: 'Dak', kwp: 2, tilt: 30, compass: 180, kind: 'ac' };
const KINDS = [
  'plan',
  'day',
  'week',
  'steer',
  'problem',
  'start',
  'advice',
  'done',
  'group',
  'meter',
  'away',
  'stale',
  'newplug',
  'weather',
];
const NOTIFY = {
  kinds: Object.fromEntries(
    KINDS.map(k => [k, { timeline: false, flow: false }])
  ),
  planHours: [8],
  reportHour: 7,
};

function open(): World {
  const s = openSettings({ nested: true });
  s.settings = {
    planSettings: { chargeW: 2000 },
    notifySettings: structuredClone(NOTIFY),
    roles: { current: { grid: [P1] }, history: [] },
    solarPlanes: [structuredClone(ROOF)],
    recSelection: { devices: { p1: { name: 'P1', caps: ['a'] } } },
    recEnabled: true,
    recRawRetentionDays: 90,
  };
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    capStored: capacityStored(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    ...batteryModelView(undefined, 7.2),
  });
  s.api['GET /recorder/status'] = () => ({ balance: [] });
  // The app is there: without one answer the page asks everything again.
  s.api['GET /ems/steer'] = () => ({ mode: 'shadow', steers: false });
  s.page.renderDatabase = () => undefined; // the rest of that answer
  s.api['GET /messages'] = () => ({
    settings: s.settings.notifySettings,
    defaults: NOTIFY,
    recent: [],
    advice: [],
  });
  s.api['GET /roles'] = () => ({
    current: (s.settings.roles as { current: unknown }).current,
    suggested: {},
    candidates: { grid: CAND, pv_ac: CAND },
    meters: {},
    batteries: [],
  });
  s.api['GET /recorder/devices'] = () => [
    {
      id: 'p1',
      name: 'P1',
      zone: 'Huis',
      available: true,
      capabilities: ['a', 'b', 'c'].map(id => ({
        id,
        title: id,
        kind: 'gauge',
        useful: true,
        value: 1,
      })),
    },
  ];
  s.api['GET /recorder/orphans'] = () => [];

  const homey = s.homey as Homey;
  const { api, get, set } = homey;
  let holding: RegExp | null = null;
  let waiting: Array<() => void> = [];
  const w = Object.assign(s, { log: [], broken: null }) as unknown as World;
  const later =
    (what: string, cb: Done): Done =>
    (err, v) => {
      if (w.broken?.test(what)) [err, v] = ['Timeout', undefined];
      if (holding?.test(what)) waiting.push(() => cb(err, v));
      else cb(err, v);
    };
  homey.api = (m, uri, data, cb) => {
    w.log.push(`${m} ${uri}`);
    api(m, uri, data, later(`${m} ${uri}`, cb));
  };
  homey.get = (key, cb) => {
    w.log.push(`get ${key}`);
    get(key, later(`get ${key}`, cb));
  };
  homey.set = (key, value, cb) => {
    w.log.push(`set ${key}`);
    set(key, value, later(`set ${key}`, cb));
  };
  w.hold = what => void (holding = what);
  w.free = () => {
    holding = null;
    const now = waiting;
    waiting = [];
    now.forEach(f => f());
  };
  w.tab = name => s.page.showTab(s.homey, name);
  w.type = (el, v) => {
    el.value = v;
    el.fire('input');
    el.fire('change');
  };
  // Before anything is opened: the ticks are read at the start (before the
  // settings above were there).
  s.page.loadRecordSettings(s.homey);
  return w;
}

const CHANGE = 'POST /page/change';

/** The questions asked while f runs. */
function asked(w: World, f: () => void): string[] {
  const n = w.log.length;
  f();
  return w.log.slice(n);
}

const tick = (el: FakeEl, on: boolean): void => {
  el.checked = on;
  el.fire('change');
};
const aria = (w: World, label: string): FakeEl =>
  w
    .byId('ntKinds')
    .all()
    .find(x => x.attrs['aria-label'] === label)!;
const problem = (w: World): FakeEl =>
  aria(
    w,
    `${nl('settings.notify.kind_problem')}: ${nl('settings.notify.col_flow')}`
  );
const kinds = (w: World) =>
  (w.settings.notifySettings as typeof NOTIFY).kinds as Record<
    string,
    { flow: boolean; timeline: boolean }
  >;
const roles = (w: World) =>
  (w.settings.roles as { current: Record<string, unknown[]> }).current;
/** The first list of a role: 0 = grid, 1 = pv_ac. */
const role = (w: World, i: number): FakeEl =>
  w.byId('srcRoles').querySelectorAll('.device')[i]!.querySelector('select')!;
const kwp = (w: World): FakeEl =>
  w.byId('srcPlanes').querySelectorAll('input')[1]!;
/** The tick of value i of the device on tab Opnemen (0 = all of them). */
const value = (w: World, i: number): FakeEl =>
  w.byId('recDevices').querySelectorAll('input')[i]!;
const caps = (w: World): string[] =>
  (w.settings.recSelection as { devices: Record<string, { caps: string[] }> })
    .devices.p1!.caps;

interface Case {
  name: string;
  /** What reopening asks, and nothing more. */
  asks: string[];
  /** Another device changes a part of the block. */
  elsewhere: (w: World) => void;
  /** Is that change still there? */
  kept: (w: World) => void;
  /** The user changes another part of it. */
  mine: (w: World) => void;
  /** Is that on screen? And in what is saved? */
  onScreen: (w: World) => void;
  stored: (w: World) => void;
}

const CASES: Case[] = [
  {
    name: 'settings',
    asks: ['GET /plan/settings'],
    elsewhere: w => {
      w.settings.planSettings = { chargeW: 1500 };
    },
    kept: w => expect(w.settings.planSettings).toMatchObject({ chargeW: 1500 }),
    mine: w => w.type(w.byId('ps-dischargeW'), '1100'),
    onScreen: w => expect(w.byId('ps-dischargeW').value).toBe('1100'),
    stored: w =>
      expect(w.settings.planSettings).toMatchObject({ dischargeW: 1100 }),
  },
  {
    name: 'notify',
    asks: ['GET /messages'],
    elsewhere: w => {
      kinds(w).day!.flow = true;
    },
    kept: w => expect(kinds(w).day!.flow).toBe(true),
    mine: w => tick(problem(w), true),
    onScreen: w => expect(problem(w).checked).toBe(true),
    stored: w => expect(kinds(w).problem!.flow).toBe(true),
  },
  {
    name: 'sources',
    asks: ['get roles', 'get solarPlanes'],
    elsewhere: w => {
      roles(w).pv_ac = [PV];
    },
    kept: w => expect(roles(w).pv_ac).toEqual([PV]),
    mine: w => w.type(role(w, 0), 'p2|measure_power'),
    onScreen: w => expect(role(w, 0).value).toBe('p2|measure_power'),
    stored: w => expect(roles(w).grid).toEqual([P2]),
  },
  {
    name: 'record',
    asks: ['get recSelection', 'get recEnabled', 'get recRawRetentionDays'],
    elsewhere: w => {
      caps(w).push('b');
      w.settings.recRawRetentionDays = 365;
      w.settings.recEnabled = false;
    },
    kept: w => {
      expect(caps(w)).toContain('b');
      expect(w.settings.recRawRetentionDays).toBe(365);
      expect(w.settings.recEnabled).toBe(false);
    },
    mine: w => tick(value(w, 3), true),
    onScreen: w => expect(value(w, 3).checked).toBe(true),
    stored: w => expect(caps(w)).toContain('c'),
  },
];

describe.each(CASES)('tab $name is read again when it opens', c => {
  const visited = (): World => {
    const w = open();
    w.tab(c.name);
    w.tab('overview');
    return w;
  };

  it('a change made elsewhere survives a tap here', () => {
    const w = visited();
    c.elsewhere(w);
    w.tab(c.name);
    c.mine(w);
    c.kept(w);
    c.stored(w);
  });

  // 0.7.0: two devices with the same sheet open.
  it('also when the page stood open all the time', () => {
    const w = visited();
    w.tab(c.name);
    c.elsewhere(w);
    c.mine(w);
    c.onScreen(w);
    c.kept(w);
    c.stored(w);
    // "Terug" takes back what was tapped here, and nothing else.
    takeBack(w);
    c.kept(w);
    expect(() => c.stored(w)).toThrow();
    expect(() => c.onScreen(w)).toThrow();
    expect(w.page.dirtyTab).toBe(null);
  });

  it('pressed again: what was tapped is there', () => {
    const w = visited();
    w.tab(c.name);
    c.elsewhere(w);
    c.mine(w);
    expect(asked(w, () => w.tab(c.name)).filter(x => c.asks.includes(x)))
      // 0.7.0: nothing is open, so it is simply read again.
      .toEqual(c.asks);
    c.onScreen(w);
    c.kept(w);
  });

  it('an answer that comes in after a tap does not wipe it', () => {
    const w = visited();
    c.elsewhere(w);
    w.hold(/^get|^GET/);
    w.tab(c.name);
    c.mine(w);
    w.free();
    c.onScreen(w);
    c.stored(w);
    expect(w.page.dirtyTab).toBe(null);
  });

  it('nor one from before it, while the tap is still on its way', () => {
    const w = visited();
    w.hold(/^get|^GET|^POST/);
    w.tab(c.name);
    c.mine(w);
    w.free();
    c.onScreen(w);
    c.stored(w);
  });

  it('no answer of Homey: what is stored is on the screen again', () => {
    const w = visited();
    w.tab(c.name);
    w.broken = /^POST/;
    // Nothing gets through to the app either.
    const change = w.api[CHANGE]!;
    delete w.api[CHANGE];
    c.mine(w);
    c.onScreen(w); // at once
    giveUp(w);
    expect(() => c.onScreen(w)).toThrow();
    expect(() => c.stored(w)).toThrow();
    // The app may have got it: not sure, until the page has looked it up.
    expect(said(w)).toContain('Geen antwoord van Homey');
    // It works again: the page asks what became of it, and goes on.
    w.broken = null;
    w.api[CHANGE] = change;
    c.mine(w);
    c.onScreen(w);
    c.stored(w);
  });

  it('asks no more than needed, and nothing on the refresh', () => {
    const w = visited();
    // This one also shows when a week begins.
    const week = c.name === 'notify';
    // 0.7.0: and the line under the tabs whether the app steers, once a
    // minute: small, and the only thing the refresh asks.
    const mode = 'GET /ems/steer';
    w.page.modeAt = 0; // a while ago
    expect(asked(w, () => w.tab(c.name)).sort()).toEqual(
      [...c.asks, ...(week ? ['get weekStart'] : []), mode].sort()
    );
    w.page.modeAt = 0;
    expect(asked(w, () => w.intervals())).toEqual([mode]);
  });

  it('is not drawn again when nothing changed', () => {
    const w = visited();
    const box = {
      settings: 'psGroups',
      notify: 'ntKinds',
      sources: 'srcRoles',
      record: 'recDevices',
    }[c.name]!;
    const before = [...w.byId(box).children];
    expect(before.length).toBeGreaterThan(0);
    w.tab(c.name);
    // A card may stand in the line that folds it by now, but it is that card.
    const there = (x: (typeof before)[number]): boolean =>
      typeof x !== 'string' && w.byId(box).contains(x);
    expect(before.every(there)).toBe(true);
    w.tab('overview');
    c.elsewhere(w);
    w.tab(c.name);
    expect(there(before[0]!)).toBe(false);
  });

  it('could not be read: said, and what is there is kept', () => {
    const w = visited();
    c.elsewhere(w);
    w.broken = /^get|^GET/;
    const now = structuredClone(w.settings);
    w.tab(c.name);
    expect(w.settings).toEqual(now);
    const box = {
      settings: 'psGroups',
      notify: 'ntKinds',
      sources: 'srcRoles',
      record: 'recDevices',
    }[c.name]!;
    expect(w.byId(box).textContent).toContain(nl('settings.data.unread'));
    w.broken = null;
    w.byId(box).press(nl('settings.data.again'));
    c.mine(w);
    c.kept(w);
    c.stored(w);
  });
});

describe('Instellen, Meters en zon: the meters, and the roof planes', () => {
  /** "Do it now?" is answered with no. */
  const no = (w: World): void => {
    (w.homey as { confirm: unknown }).confirm = (
      _t: string,
      _i: string,
      done: Done
    ) => done(null, false);
  };

  it('a plane that was added elsewhere survives a change of another', () => {
    const w = open();
    w.tab('sources');
    w.settings.solarPlanes = [ROOF, { ...ROOF, name: 'Schuur' }];
    w.type(kwp(w), '3');
    expect(w.settings.solarPlanes).toMatchObject([
      { name: 'Dak', kwp: 3 },
      { name: 'Schuur', kwp: 2 },
    ]);
    // The page shows the new one as well.
    expect(w.byId('srcPlanes').textContent).toContain('Schuur');
  });

  it('two fields of one plane, right after each other', () => {
    const w = open();
    w.tab('sources');
    w.hold(/^POST/);
    w.type(kwp(w), '3');
    w.type(w.byId('srcPlanes').querySelectorAll('input')[2]!, '35');
    w.free();
    expect(w.settings.solarPlanes).toMatchObject([{ kwp: 3, tilt: 35 }]);
  });

  it('a new plane that is not whole yet stays while a meter is chosen', () => {
    const w = open();
    w.tab('sources');
    w.byId('planeAdd').click();
    expect(w.page.dirtyTab).toBe('sources');
    w.type(role(w, 0), 'p2|measure_power');
    expect(roles(w).grid).toEqual([P2]);
    expect(w.page.dirtyTab).toBe('sources');
    const field = (i: number): FakeEl =>
      w.byId('srcPlanes').querySelectorAll('input')[4 + i]!;
    typeIn(field(0), 'Schuur');
    typeIn(field(1), '1,5');
    // Half a plane is never sent.
    const put = (): void =>
      w.byId('srcPlanes').press(nl('settings.planes.put'));
    put();
    expect(said(w)).toBe(nl('settings.planes.invalid'));
    expect(w.settings.solarPlanes).toEqual([ROOF]);
    typeIn(field(2), '30');
    // "Not added yet: do it now?" yes.
    w.tab('overview');
    expect(w.settings.solarPlanes).toMatchObject([
      { name: 'Dak' },
      { name: 'Schuur', kwp: 1.5, tilt: 30, compass: 180 },
    ]);
    expect(w.page.dirtyTab).toBe(null);
  });

  it('what the user chose to forget cannot be typed in before it is read', () => {
    const w = open();
    no(w);
    w.tab('sources');
    w.byId('planeAdd').click();
    const fields = (): number =>
      w.byId('srcPlanes').querySelectorAll('input').length;
    expect(fields()).toBe(8);
    w.tab('overview');
    w.hold(/^get|^GET/);
    w.tab('sources');
    const inert = () =>
      (w.byId('srcPlanes') as unknown as { inert: boolean }).inert;
    expect(inert()).toBe(true);
    w.free();
    expect(inert()).toBe(false);
    expect(fields()).toBe(4);
    expect(w.settings.solarPlanes).toEqual([ROOF]);
  });

  it('taking a plane away asks first, and has a way back', () => {
    const w = open();
    w.settings.solarPlanes = [ROOF, { ...ROOF, name: 'Schuur' }];
    w.tab('sources');
    const away = (): void =>
      w.byId('srcPlanes').press(nl('settings.planes.remove'));
    const yes = (w.homey as { confirm: unknown }).confirm;
    no(w);
    away();
    expect(w.settings.solarPlanes).toHaveLength(2);
    (w.homey as { confirm: unknown }).confirm = yes;
    away();
    expect(w.settings.solarPlanes).toMatchObject([{ name: 'Schuur' }]);
    takeBack(w);
    // At its old place.
    expect(w.settings.solarPlanes).toMatchObject([
      { name: 'Dak' },
      { name: 'Schuur' },
    ]);
    expect(kwp(w).value).toBe('2');
  });

  it('a tap on a field is no change', () => {
    const w = open();
    w.tab('sources');
    kwp(w).fire('click');
    kwp(w).fire('change');
    expect(w.page.dirtyTab).toBe(null);
    expect(w.log).not.toContain(CHANGE);
  });

  // The app's own proposal is kept as a whole, with its button.
  it('the proposal: changed on the screen only, until “Zo klopt het”', () => {
    const w = open();
    delete w.settings.roles;
    w.api['GET /roles'] = () => ({
      current:
        (w.settings.roles as { current: unknown } | undefined)?.current ?? null,
      suggested: { grid: [P1] },
      candidates: { grid: CAND, pv_ac: CAND },
      meters: {},
      batteries: [],
    });
    w.tab('sources');
    expect(w.byId('srcSave').hidden).toBe(false);
    expect(w.byId('srcProposal').hidden).toBe(false);
    w.type(role(w, 1), 'pv|measure_power');
    expect(w.settings.roles).toBeUndefined();
    expect(said(w)).toBe(nl('settings.sources.open'));
    w.byId('srcSave').click();
    expect(roles(w)).toEqual({ grid: [P1], pv_ac: [PV] });
    expect(w.byId('srcSave').hidden).toBe(true);
    expect(w.byId('srcProposal').hidden).toBe(true);
    expect(w.page.dirtyTab).toBe(null);
    // From now on every meter by itself.
    w.type(role(w, 0), 'p2|measure_power');
    expect(roles(w)).toEqual({ grid: [P2], pv_ac: [PV] });
    takeBack(w);
    expect(roles(w)).toEqual({ grid: [P1], pv_ac: [PV] });
    expect(role(w, 0).value).toBe('p1|measure_power');
  });

  it('a meter that was changed elsewhere meanwhile: said, and shown', () => {
    const w = open();
    w.tab('sources');
    roles(w).grid = [PV];
    w.type(role(w, 0), 'p2|measure_power');
    expect(said(w)).toContain(nl('settings.change.why_changed'));
    expect(roles(w).grid).toEqual([PV]);
    expect(role(w, 0).value).toBe('pv|measure_power');
  });

  it('GET /roles again only when a role was changed elsewhere', () => {
    const w = open();
    w.tab('sources');
    w.tab('overview');
    roles(w).pv_ac = [PV];
    expect(asked(w, () => w.tab('sources'))).toContain('GET /roles');
    expect(role(w, 1).value).toBe('pv|measure_power');
    w.tab('overview');
    expect(asked(w, () => w.tab('sources'))).not.toContain('GET /roles');
  });

  it('never read: the button does not wipe the roles', () => {
    const w = open();
    w.broken = /GET \/roles/;
    w.tab('sources');
    w.byId('srcSave').click();
    w.byId('srcSuggest').click();
    expect(w.log).not.toContain(CHANGE);
    expect(roles(w)).toEqual({ grid: [P1] });
  });
});

describe('while a tap is under way', () => {
  it.each(CASES)('tab $name keeps what is being saved', c => {
    const w = open();
    w.tab(c.name);
    // The answer comes only after the tab was opened again.
    w.hold(/^POST/);
    c.mine(w);
    w.tab('overview');
    w.tab(c.name);
    c.onScreen(w);
    w.free();
    c.onScreen(w);
    c.stored(w);
  });
});

it('Instellen, Opnemen: nothing to type or save before the first answer', () => {
  const s = openSettings();
  const homey = s.homey as Homey;
  const wait: Array<() => void> = [];
  const get = homey.get;
  homey.get = (key, cb) => void wait.push(() => get(key, cb));
  s.settings = { recEnabled: true, recRawRetentionDays: 365 };
  // As the page starts.
  s.page.recRead = false;
  s.page.onHomeyReady(s.homey);
  const inert = () =>
    (s.byId('retention') as unknown as { inert: boolean }).inert;
  expect(inert()).toBe(true);
  typeIn(s.byId('retention'), '30');
  expect(s.settings).toEqual({ recEnabled: true, recRawRetentionDays: 365 });
  expect(said(s)).toBe(nl('settings.data.unread'));
  while (wait.length) wait.shift()!();
  expect(inert()).toBe(false);
  expect(s.byId('retention').value).toBe('365');
  typeIn(s.byId('retention'), '400');
  expect(s.settings).toMatchObject({ recRawRetentionDays: 400 });
});

describe('0.5.6: whether the capacity was chosen, with the settings', () => {
  it('true, false (saved without it) or null (nothing saved)', () => {
    expect(capacityStored({ capKwh: 7.2 })).toBe(true);
    expect(capacityStored({ chargeW: 1 })).toBe(false);
    expect(capacityStored({ capKwh: 'x' })).toBe(false);
    expect(capacityStored(null)).toBe(null);
    expect(capacityStored(undefined)).toBe(null);
  });
});
