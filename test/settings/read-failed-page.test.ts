import { describe, expect, it } from 'vitest';
import { FEED_IN_CHECKED, FEED_IN_PRESETS } from '../../lib/ems/feed-in';
import { DEFAULT_NOTIFY } from '../../lib/ems/messages';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import { VOORBEELDEN } from '../backup/examples';
import {
  choose,
  nl,
  openSettings,
  said,
  takeBack,
  typeIn,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.6: a setting that could not be read is not an empty one. The page
 * showed an empty form then, and Save stored that over what was there: the
 * week schedule, the roof planes, the ticks of tab Opnemen (with 90 days
 * for a longer time), who steered when, and the tariff.
 *
 * 0.7.0: there is no Save any more, and a tap changes only its own place.
 * What could not be read can not be changed at all.
 */

const PLANES = [{ name: 'Dak', kwp: 2.2, tilt: 30, compass: 180, kind: 'ac' }];
const SCHEDULE = {
  base: 'ems',
  blocks: [
    {
      days: ['ma'],
      from: '17:00',
      to: '20:00',
      action: { kind: 'strategy', strategy: 'hold' },
    },
  ],
};
const TICKS = { devices: { p1: { name: 'Meter', caps: ['measure_power'] } } };
const PERIODS = [{ from: '2026-12-20 12:30', label: 'Sunpura AI' }];
const saved = (): Record<string, unknown> => ({
  emsSchedule: structuredClone(SCHEDULE),
  solarPlanes: structuredClone(PLANES),
  recSelection: structuredClone(TICKS),
  recEnabled: false,
  recRawRetentionDays: 365,
  emsSteering: structuredClone(PERIODS),
  planSettings: { chargeW: 2000, exportEur: 0.031 },
});

type Done = (err: string | null, v?: unknown) => void;

/** The page with these settings; reading the keys in `broken` fails. */
function open(...broken: string[]): SettingsPage & { fix: () => void } {
  const s = openSettings();
  s.settings = saved();
  const homey = s.homey as { get: (k: string, cb: Done) => void };
  const get = homey.get;
  homey.get = (key, cb) =>
    broken.includes(key) ? cb('Timeout') : get(key, cb);
  return Object.assign(s, { fix: () => void broken.splice(0) });
}
const again = nl('settings.data.again');
const unread = nl('settings.data.unread');

describe('a setting that could not be read', () => {
  it('week schedule: said, not empty, and nothing can be changed in it', () => {
    const s = open('emsSchedule');
    s.page.loadSchedule(s.homey);
    expect(s.byId('schBlocks').textContent).toContain(unread);
    expect(s.byId('schBlocks').textContent).not.toContain(
      nl('settings.schedule.none')
    );
    expect(s.byId('schBase').disabled).toBe(true);
    // Nothing is on its way, so not "Even geduld …" either.
    expect(s.byId('schBase').textContent).toBe(nl('settings.shell.st_unread'));
    s.byId('schAdd').click();
    expect(s.page.dirtyTab).toBeNull();
    expect(s.settings).toEqual(saved());
    s.fix();
    s.byId('schBlocks').press(again);
    expect(s.byId('schBlocks').textContent).not.toContain(unread);
    expect(s.byId('schBase').disabled).toBe(false);
    choose(s.byId('schBase'), 'self');
    expect(s.settings.emsSchedule).toEqual({ ...SCHEDULE, base: 'self' });
  });

  it('roof planes: the same', () => {
    const s = open('solarPlanes');
    s.page.loadPlanes(s.homey);
    expect(s.byId('srcPlanes').textContent).toContain(unread);
    s.byId('planeAdd').click();
    expect(s.page.dirtyTab).toBeNull();
    expect(s.settings).toEqual(saved());
    s.fix();
    s.byId('srcPlanes').press(again);
    expect(s.byId('srcPlanes').textContent).not.toContain(unread);
    typeIn(s.byId('srcPlanes').querySelectorAll('input')[1]!, '2,4');
    expect(s.settings.solarPlanes).toMatchObject([{ name: 'Dak', kwp: 2.4 }]);
  });

  it.each(['recSelection', 'recEnabled', 'recRawRetentionDays'])(
    'Instellen, Opnemen, %s: ticks, switch and days stay as they were',
    key => {
      const s = open(key);
      s.page.loadRecordSettings(s.homey);
      expect(s.byId('recDevices').textContent).toContain(unread);
      const on = s.byId('recEnabled').checked;
      choose(s.byId('recEnabled'), !on);
      expect(s.byId('recEnabled').checked).toBe(on);
      expect(said(s)).toBe(unread);
      typeIn(s.byId('retention'), '120');
      expect(said(s)).toBe(unread);
      s.byId('recClear').click();
      s.byId('recSuggest').click();
      expect(s.settings).toEqual(saved());
      // The list of devices coming in later does not hide it.
      s.page.renderRecord(s.homey);
      expect(s.byId('recDevices').textContent).toContain(unread);
      s.fix();
      s.byId('recDevices').press(again);
      expect(s.byId('recDevices').textContent).not.toContain(unread);
      expect(s.byId('recEnabled').checked).toBe(false);
      expect(Number(s.byId('retention').value)).toBe(365);
      expect(s.settings).toEqual(saved());
    }
  );

  it('back to the standard values: the tariff is not dropped', () => {
    const s = open();
    // Not read yet: nothing to put back.
    s.page.resetPlanSettingsNow(s.homey);
    expect(s.settings).toEqual(saved());
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(s.settings.planSettings),
      device: null,
    });
    s.page.showTab(s.homey, 'settings');
    s.byId('psReset').click();
    expect(s.settings.planSettings).toEqual({ exportEur: 0.031 });
    takeBack(s);
    expect(s.settings).toEqual(saved());
  });

  it('who steered when: no Save until the periods are read', () => {
    const s = open('emsSteering');
    s.page.renderSteering(s.homey, { report: { periods: [], evaluation: [] } });
    const box = () => s.byId('steering').querySelector('#steerEditBox')!;
    const row = () => box().querySelector('#steerSave')!.parent!;
    expect(box().textContent).toContain(unread);
    expect(row().style.display).toBe('none');
    // Drawn again by the refresh: still not an empty list.
    s.page.renderSteering(s.homey, { report: { periods: [], evaluation: [] } });
    expect(box().textContent).toContain(unread);
    s.fix();
    box().press(again);
    expect(row().style.display).toBe('');
    box().querySelector('#steerSave')!.click();
    expect(s.settings.emsSteering).toEqual(PERIODS);
    // 0.7.0: a changed row is saved as that row.
    s.settings.emsSteering = [
      ...PERIODS,
      { from: '2026-12-22 09:00', label: 'Handmatig' },
    ];
    choose(box().querySelector('select')!, 'self');
    const text = box().querySelectorAll('input')[2]!;
    text.value = 'Test';
    text.fire('input');
    box().querySelector('#steerSave')!.click();
    expect(s.settings.emsSteering).toMatchObject([
      { from: '2026-12-20 12:30' },
      { from: '2026-12-22 09:00', label: 'Handmatig' },
    ]);
  });
});

describe('a setting that is broken', () => {
  it('the week schedule: what is no block is left alone', () => {
    const s = open();
    const odd = [null, 5];
    s.settings.emsSchedule = {
      base: 'x',
      blocks: [...odd, ...SCHEDULE.blocks],
    };
    s.page.showTab(s.homey, 'schedule');
    const cards = s.byId('schBlocks').querySelectorAll('.device');
    expect(cards).toHaveLength(1);
    choose(cards[0]!.querySelectorAll('select')[1]!, '21:00');
    cards[0]!.querySelector('.sch-put')!.fire('click');
    expect(s.settings.emsSchedule).toEqual({
      base: 'ems',
      blocks: [...odd, { ...SCHEDULE.blocks[0], to: '21:00' }],
    });
  });

  it('the ticks of Opnemen: what is no device with values is not shown', () => {
    const s = open();
    s.settings.recSelection = {
      devices: { lamp: { w: 'x' }, wash: 5, none: null, ...TICKS.devices },
    };
    const caps = ['measure_power', 'meter_power'].map(id => ({
      id,
      title: id,
      value: 4,
      units: 'W',
      kind: 'gauge',
      useful: true,
      use: 'none',
    }));
    s.api['GET /recorder/devices'] = () =>
      ['p1', 'lamp'].map(id => ({
        id,
        name: id,
        zone: 'Hal',
        className: 'sensor',
        available: true,
        capabilities: caps,
      }));
    s.page.showTab(s.homey, 'record');
    const ticks = s.byId('recDevices').querySelectorAll('input');
    // Per device: all of them, then each value.
    const on = ticks.map(x => x.checked);
    expect(on).toEqual([false, true, false, false, false, false]);
    ticks[5]!.checked = true;
    ticks[5]!.fire('change');
    // The rest is not this tap's; the app reads over it.
    expect(s.settings.recSelection).toMatchObject({
      devices: { ...TICKS.devices, lamp: { caps: ['meter_power'] }, wash: 5 },
    });
    expect(ticks[5]!.checked).toBe(true);
  });

  it('the week schedule: Instellen, Accu looks in it for a strategy as well', () => {
    for (const emsSchedule of [
      { base: 5, blocks: 'x' },
      { base: 'ems', blocks: [null, 5] },
      'x',
    ]) {
      const s = open();
      s.settings.emsSchedule = emsSchedule;
      s.api['GET /plan/settings'] = () => ({
        defs: SETTING_DEFS,
        ...readPlanSettings({}),
        device: { minSocPct: 10, maxSocPct: 100 },
      });
      expect(() => s.page.showTab(s.homey, 'settings')).not.toThrow();
      expect(s.byId('psGroups').childNodes.length).toBeGreaterThan(5);
    }
  });

  // It stopped the drawing of the page, at every look of a minute.
  it('who steered when: a row without a time or a name is left out', () => {
    const s = open();
    const odd = [null, { name: 1 }, { from: 5, label: 'x' }];
    s.settings.emsSteering = [...odd, ...structuredClone(PERIODS)];
    const draw = (): void =>
      s.page.renderSteering(s.homey, {
        report: { periods: [], evaluation: [] },
      });
    draw();
    draw();
    const box = s.byId('steering').querySelector('#steerEditBox')!;
    expect(box.querySelectorAll('.steer-row')).toHaveLength(1);
    // What the user changes is his own row; the rest is left as it is.
    const day = box.querySelector('input')!;
    day.value = '2026-12-19';
    day.fire('input');
    box.querySelector('#steerSave')!.click();
    expect(s.settings.emsSteering).toEqual([
      ...odd,
      { from: '2026-12-19 12:30', label: 'Sunpura AI' },
    ]);
  });
});

describe('the week schedule is read again when its tab is opened', () => {
  const tab = (s: SettingsPage, name: string): void =>
    s.page.showTab(s.homey, name);
  /** "Zet in het schema" at the block that is changed. */
  const put = (s: SettingsPage): void =>
    s
      .byId('schBlocks')
      .querySelectorAll('.sch-put')
      .find(b => !b.hidden)!
      .click();
  const cards = (s: SettingsPage): number =>
    s.byId('schBlocks').querySelectorAll('.device').length;

  it('a strategy set by a flow meanwhile is not undone by a new block', () => {
    const s = open();
    tab(s, 'schedule');
    tab(s, 'overview');
    s.settings.emsSchedule = { ...SCHEDULE, base: 'self' };
    tab(s, 'schedule');
    expect(s.byId('schBase').value).toBe('self');
    // 0.7.0: nor when that happens while the page is open.
    s.settings.emsSchedule = { ...SCHEDULE, base: 'self_charge' };
    s.byId('schAdd').click();
    put(s);
    expect(s.settings.emsSchedule).toMatchObject({ base: 'self_charge' });
    expect(
      (s.settings.emsSchedule as { blocks: unknown[] }).blocks
    ).toHaveLength(2);
    // And the page shows it from then on.
    expect(s.byId('schBase').value).toBe('self_charge');
  });

  it('a block that is not put in the schedule yet stays', () => {
    const s = open();
    tab(s, 'schedule');
    s.byId('schAdd').click();
    expect(cards(s)).toBe(2);
    s.settings.emsSchedule = { ...SCHEDULE, base: 'self' };
    tab(s, 'schedule');
    s.page.loadSchedule(s.homey); // an answer that comes late
    expect(cards(s)).toBe(2);
    expect(s.byId('schBase').value).toBe('self');
    expect(s.page.dirtyTab).toBe('schedule');
  });

  // Two phones, the same block changed on both.
  it('a block that was changed elsewhere meanwhile: said, and shown', () => {
    const s = open();
    tab(s, 'schedule');
    const block = SCHEDULE.blocks[0]!;
    s.settings.emsSchedule = {
      ...SCHEDULE,
      blocks: [{ ...block, to: '22:00' }],
    };
    choose(s.byId('schBlocks').querySelectorAll('select')[1]!, '19:00');
    put(s);
    expect(said(s)).toContain(nl('settings.change.why_changed'));
    expect(s.settings.emsSchedule).toMatchObject({ blocks: [{ to: '22:00' }] });
    expect(s.byId('schBlocks').querySelectorAll('select')[1]!.value).toBe(
      '22:00'
    );
    expect(s.page.dirtyTab).toBeNull();
  });
});

describe('0.7.0: a sheet opened while the app was starting, just after an update', () => {
  // The page-runner answers "App Not Ready" to what has no answer yet.
  const starting = nl('settings.data.starting');
  const count = (s: SettingsPage, what: string): number =>
    s.asked.filter(x => x === what).length;

  it('Apparaten en lampen: says why it is empty, and fills itself', () => {
    const s = openSettings();
    s.page.showTab(s.homey, 'plugs');
    // Until 0.6.11 this list stood on tab Apparaten, which said so.
    expect(s.byId('plugsSays').textContent).toBe(starting);
    s.intervals();
    expect(s.byId('plugsSays').textContent).toBe(starting);
    s.api['GET /appliances'] = () => ({
      ready: true,
      planned: [],
      views: [{ id: 'wm', name: 'Wasmachine', role: 'fixed', parent: null }],
      settings: { devices: {} },
      unrecorded: [],
      hidden: [],
      groupPlugs: [],
    });
    s.api['GET /ems/steer'] = () => ({ mode: 'shadow', steers: false });
    s.intervals(); // the page looks once a minute
    expect(s.byId('plugsSays').textContent).toBe('');
    expect(s.byId('applDevices').textContent).toContain('Wasmachine');
    // Only until it is there: every answer costs the app memory.
    s.asked = [];
    s.intervals();
    expect(count(s, 'GET /appliances')).toBe(0);
  });

  it('Apparaten en lampen: does not ask again under your hands', () => {
    const s = openSettings();
    s.page.showTab(s.homey, 'plugs');
    s.asked = [];
    s.page.dirtyTab = 'plugs'; // a lamp that is being filled in
    s.intervals();
    expect(count(s, 'GET /appliances')).toBe(0);
    s.page.dirtyTab = null;
    s.intervals();
    expect(count(s, 'GET /appliances')).toBe(1);
  });

  it('Stroomcontract: says why it is empty', () => {
    const s = openSettings();
    s.page.showTab(s.homey, 'contract');
    expect(s.byId('contractSays').textContent).toBe(starting);
    s.api['GET /ems/shadow'] = () => ({ status: null, report: null });
    s.intervals();
    expect(s.byId('contractSays').textContent).toBe('');
  });

  it('Instellen: a line that was not read is read again', () => {
    const s = openSettings();
    s.page.showTab(s.homey, 'setup');
    const line = (name: string): string =>
      s.byId(`tabbtn-${name}`).querySelector('.sh-line-v')!.textContent;
    const unknown = nl('settings.shell.st_unread');
    expect(line('settings')).toBe(unknown);
    expect(line('notify')).toBe(unknown);
    const { values } = readPlanSettings({ capKwh: 7.2 });
    s.api['GET /ems/shadow'] = () => ({ status: null, report: null });
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      values,
      capStored: true,
    });
    s.api['GET /ems/steer'] = () => ({ mode: 'shadow', steers: false });
    s.api['GET /group'] = () => ({ settings: null, plugs: [] });
    s.api['GET /messages'] = () => ({
      settings: DEFAULT_NOTIFY,
      defaults: DEFAULT_NOTIFY,
      recent: [],
      advice: [],
    });
    s.api['GET /feedin'] = () => ({
      presets: FEED_IN_PRESETS,
      checked: FEED_IN_CHECKED,
      unclear: [],
      choice: null,
      rule: null,
      end: '2027-01-01',
      status: null,
    });
    s.api['GET /backup'] = () => VOORBEELDEN.rust_nog_niets;
    s.intervals();
    expect(line('settings')).toContain('7,2');
    expect(line('notify')).not.toBe(unknown);
    s.asked = [];
    s.intervals();
    expect(count(s, 'GET /plan/settings')).toBe(0);
  });

  it('Hulp: “Werkt de app?” does not keep saying that it is starting', () => {
    const s = openSettings();
    s.page.showTab(s.homey, 'help');
    expect(s.byId('sysOk').textContent).toContain(starting);
    s.asked = [];
    s.api['GET /ems/steer'] = () => ({ mode: 'shadow', steers: false });
    s.api['GET /recorder/status'] = () => ({
      storage: { layer: 1, attempts: [] },
      recorder: { enabled: true, errors: [], lastMinute: null },
      growth: {},
      webApi: {},
      summary: {},
      lastValues: [],
      events: [],
    });
    s.intervals();
    expect(count(s, 'GET /recorder/status')).toBe(1);
    expect(s.byId('sysOk').textContent).not.toContain(starting);
    s.intervals();
    expect(count(s, 'GET /recorder/status')).toBe(1);
  });
});
