import { afterEach, describe, expect, it } from 'vitest';
import {
  BATTERY_MODEL_KEY,
  batteryModelView,
} from '../../lib/ems/battery-models';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../../lib/ems/plan-settings';
import {
  choose,
  FakeEl,
  nl,
  openSettings,
  said,
  takeBack,
  typeIn,
  type OpenOptions,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, the night check: attacks on "one tap saves". What the user chose
 * last is what must be stored in the end, also when Homey is slow or the page
 * is behind; half a number is never stored; and the line at the bottom never
 * says what is not so.
 */
const CHANGE = 'POST /page/change';
const t = (k: string): string => nl('settings.' + k);
type Done = (e: unknown, v?: unknown) => void;
interface Homey {
  api: (method: string, uri: string, body: unknown, done: Done) => void;
}

/** The answers to these questions wait for go(); what was sent is kept. */
function slow(
  s: SettingsPage,
  what: readonly string[] = [CHANGE]
): { go: () => void; sent: unknown[] } {
  const homey = s.homey as Homey;
  const real = homey.api;
  const late: Array<() => void> = [];
  const sent: unknown[] = [];
  homey.api = (method, uri, body, done) => {
    if (!what.includes(`${method} ${uri}`))
      return real(method, uri, body, done);
    sent.push(JSON.parse(JSON.stringify(body ?? null)));
    real(method, uri, body, (e, a) => void late.push(() => done(e, a)));
  };
  return {
    sent,
    go: () => {
      while (late.length) late.shift()!();
    },
  };
}
const numbers = (s: SettingsPage): Record<string, unknown> =>
  (s.settings.planSettings ?? {}) as Record<string, unknown>;

/** The sheet Accu (or Stroomcontract), answered from the stored numbers. */
function battery(
  stored: Record<string, unknown>,
  sheet = 'settings',
  opts: OpenOptions = {}
): SettingsPage {
  const s = openSettings(opts);
  Object.assign(s.settings, stored);
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    capStored: capacityStored(s.settings.planSettings ?? null),
    device: null,
    ...batteryModelView(s.settings[BATTERY_MODEL_KEY], 7.2),
  });
  s.page.showTab(s.homey, sheet);
  if (sheet === 'contract') s.page.renderTariff(s.homey, null);
  return s;
}

describe('a second choice before Homey answered the first', () => {
  it('peak limit: back to what it was is a choice too', () => {
    const s = openSettings();
    Object.assign(s.settings, { emsShave: true, emsShaveW: 3000 });
    s.page.showTab(s.homey, 'schedule');
    const net = slow(s);
    typeIn(s.byId('emsShaveW'), '4000');
    typeIn(s.byId('emsShaveW'), '3000');
    net.go();
    expect(s.settings.emsShaveW).toBe(3000);
    expect(s.byId('emsShaveW').value).toBe('3000');
  });

  it('battery model: back to the one it was', () => {
    const s = battery({
      [BATTERY_MODEL_KEY]: 'S2400',
      planSettings: { capKwh: 7.2 },
    });
    const net = slow(s);
    choose(s.byId('psModel'), 'S4800');
    choose(s.byId('psModel'), 'S2400');
    net.go();
    expect(s.settings[BATTERY_MODEL_KEY]).toBe('S2400');
    expect(s.byId('psModel').value).toBe('S2400');
    expect(said(s)).toContain('S2400');
  });
});

describe('a meter chosen twice by mistake', () => {
  it('the next choice in that list does not take the first one away', () => {
    const [A, B] = ['p1', 'spare'].map(deviceId => ({
      deviceId,
      capability: 'measure_power',
    }));
    const s = openSettings();
    s.settings.roles = { current: { grid: [A] }, history: [] };
    s.api['GET /roles'] = () => ({
      current: (s.settings.roles as { current: object }).current,
      suggested: {},
      candidates: {
        grid: [A, B].map(r => ({ ...r, name: r!.deviceId, value: 1 })),
      },
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    const second = s
      .byId('srcRoles')
      .querySelectorAll('select')
      .filter(x => x.attrs['data-role'] === 'grid')[1]!;
    const net = slow(s);
    choose(second, 'p1|measure_power'); // stands in the first list already
    choose(second, 'spare|measure_power');
    net.go();
    expect(s.settings.roles).toMatchObject({ current: { grid: [A, B] } });
    expect(s.page.srcCurrent).toEqual({ grid: [A, B] });
  });
});

describe('changed on another phone, and this page does not know it yet', () => {
  it('the number typed here counts, also when it stood here already', () => {
    const s = battery({ planSettings: { capKwh: 7.2, chargeW: 1800 } });
    s.settings.planSettings = { capKwh: 7.2, chargeW: 1200 };
    typeIn(s.byId('ps-chargeW'), '1800');
    expect(numbers(s).chargeW).toBe(1800);

    const c = battery({ planSettings: { exportEur: 0.07 } }, 'contract');
    c.settings.planSettings = { exportEur: 0.09 };
    typeIn(c.byId('tar-exportEur'), '0,07');
    expect(numbers(c).exportEur).toBe(0.07);

    const p = openSettings();
    p.settings.emsShaveW = 4000;
    p.page.showTab(p.homey, 'schedule');
    p.settings.emsShaveW = 6000;
    typeIn(p.byId('emsShaveW'), '4000');
    expect(p.settings.emsShaveW).toBe(4000);
  });

  it('typed in and typed back is no choice: nothing is sent', () => {
    const s = battery({ planSettings: { capKwh: 7.2, chargeW: 1800 } });
    s.settings.planSettings = { capKwh: 7.2, chargeW: 1200 };
    const field = s.byId('ps-chargeW');
    for (const v of ['18', '1800']) {
      field.value = v;
      field.fire('input');
    }
    field.fire('blur'); // no change: the browser tells of none
    expect(s.asked).not.toContain(CHANGE);
    expect(numbers(s).chargeW).toBe(1200);
    expect(s.page.chg.typed()).toBe(false);
  });

  it('fewer days to keep: never without the question', () => {
    const s = openSettings({ askOpen: true });
    s.settings.recRawRetentionDays = 90;
    s.page.showTab(s.homey, 'record');
    s.settings.recRawRetentionDays = 365;
    typeIn(s.byId('retention'), '100'); // more than the 90 on this screen
    expect(s.settings.recRawRetentionDays).toBe(365);
    expect(said(s)).toContain(t('change.why_changed'));
    expect(s.byId('retention').value).toBe('365');
    // Now it knows, and asks.
    typeIn(s.byId('retention'), '100');
    expect(s.settings.recRawRetentionDays).toBe(365);
    s.page.document.querySelector('.ask-yes').fire('click');
    expect(s.settings.recRawRetentionDays).toBe(100);
    expect(said(s)).toContain('100 (was 365)');
  });

  it('a number of days stored as text counts as the app reads it', () => {
    const s = openSettings({ askOpen: true });
    s.settings.recRawRetentionDays = '365';
    s.page.showTab(s.homey, 'record');
    typeIn(s.byId('retention'), '100');
    expect(s.page.document.querySelector('.ask-box')).not.toBeNull();
    expect(s.settings.recRawRetentionDays).toBe('365');
  });
});

describe('"Terug" says how it is now', () => {
  it('what is on until it is switched off, and was never touched', () => {
    const s = openSettings();
    s.page.showTab(s.homey, 'schedule');
    const last = (): string => said(s).replace(/\.$/, '').split(' ').at(-1)!;
    choose(s.byId('emsEmptyCharge'), false);
    expect(said(s)).toContain(`: ${t('db.off')}.`);
    takeBack(s);
    expect(s.byId('emsEmptyCharge').checked).toBe(true);
    expect(last()).toBe(t('db.on'));

    s.page.showTab(s.homey, 'record');
    choose(s.byId('recEnabled'), false);
    takeBack(s);
    expect(s.byId('recEnabled').checked).toBe(true);
    expect(last()).toBe(t('db.on'));

    const b = battery({ planSettings: { capKwh: 7.2 } });
    choose(b.byId('psSmart'), false);
    takeBack(b);
    expect(b.byId('psSmart').checked).toBe(true);
    expect(said(b).replace(/\.$/, '').split(' ').at(-1)).toBe(t('db.on'));
  });
});

describe('the app is on Uit', () => {
  it('no plan is promised, whatever the setting', () => {
    const off = (s: SettingsPage): SettingsPage => {
      s.api['GET /ems/steer'] = () => ({ mode: 'off', steers: false });
      return s;
    };
    const plan = [t('change.plan'), t('change.plan_next')];
    const s = off(battery({ planSettings: { capKwh: 7.2 } }));
    choose(s.byId('psSmart'), false);
    const lines = [said(s)];
    s.page.showTab(s.homey, 'schedule');
    choose(s.byId('emsNoOther'), true);
    lines.push(said(s));
    const c = off(battery({ planSettings: { capKwh: 7.2 } }, 'contract'));
    typeIn(c.byId('tar-exportEur'), '0,07');
    lines.push(said(c));
    for (const line of lines) {
      expect(line).toContain(t('data.saved'));
      for (const p of plan) expect(line).not.toContain(p);
    }
  });
});

describe('numbers in the settings that are none', () => {
  it('after a tap the sheet still shows what the plan uses', () => {
    const s = battery({
      planSettings: { chargeW: '1800', dischargeW: 99_999, capKwh: 7.2 },
    });
    const shown = (): string[] =>
      ['chargeW', 'dischargeW'].map(id => s.byId('ps-' + id).value);
    const { values } = readPlanSettings(s.settings.planSettings);
    expect(shown()).toEqual([values.chargeW, values.dischargeW].map(String));
    typeIn(s.byId('ps-ownW'), '30');
    expect(shown()).toEqual([values.chargeW, values.dischargeW].map(String));
    expect(numbers(s).ownW).toBe(30);
  });
});

/**
 * A card that is drawn anew takes its fields out of the page. Edge and Chrome
 * tell a field with something typed in it then that it changed, and was left;
 * Firefox tells it nothing (both measured, 25-12-2026).
 */
describe('typing while the answer to another tap draws the card anew', () => {
  const box = Object.getOwnPropertyDescriptor(FakeEl.prototype, 'textContent')!;
  let hand: { field: FakeEl; edge: boolean } | null = null;
  afterEach(() => {
    hand = null;
    Object.defineProperty(FakeEl.prototype, 'textContent', box);
  });
  /** The first digits of a number: the user is still in the field. */
  function begin(s: SettingsPage, field: FakeEl, v: string, edge: boolean) {
    s.page.document.activeElement = field;
    field.value = v;
    field.fire('input');
    hand = { field, edge };
    Object.defineProperty(FakeEl.prototype, 'textContent', {
      ...box,
      set(this: FakeEl, x: unknown) {
        const h = hand;
        if (h && this !== h.field && this.contains(h.field)) {
          hand = null;
          s.page.document.activeElement = null;
          if (h.edge) ['change', 'blur'].forEach(e => h.field.fire(e));
        }
        box.set!.call(this, x);
      },
    });
  }
  /** The rest of it, and the field left. */
  function finish(s: SettingsPage, field: FakeEl, v: string): void {
    expect(field.isConnected).toBe(true); // it is still there to type in
    hand = null;
    typeIn(field, v);
    s.page.document.activeElement = null;
    field.fire('blur');
  }
  const each = it.each([
    ['Edge', true],
    ['Firefox', false],
  ]);

  each('a lamp, in %s', (_name, edge) => {
    const s = openSettings();
    s.settings.lamps = { devices: { hal: { w: 16 } } };
    s.api['GET /appliances'] = () => ({
      ready: true,
      views: [
        { id: 'srv', name: 'Servers', role: 'fixed', parent: null },
        { id: 'tv', name: 'TV', role: 'fixed', parent: null },
      ],
      settings: s.settings.appliances ?? { devices: {} },
      lamps: [{ id: 'hal', name: 'Hal', homeyW: null, nowW: 6 }],
      lampSettings: s.settings.lamps,
      hidden: [],
      unrecorded: [],
      usage: null,
      peaks: null,
      profile: null,
    });
    s.page.showTab(s.homey, 'plugs');
    const net = slow(s);
    s.byId('applDevices').press(t('devshow.hide')); // hides the first plug
    const field = s.byId('applLamps').querySelector('input')!;
    begin(s, field, '1', edge);
    net.go();
    expect(s.settings.lamps).toEqual({ devices: { hal: { w: 16 } } });
    finish(s, field, '12');
    net.go();
    expect(s.settings.lamps).toEqual({ devices: { hal: { w: 12 } } });
    expect(s.byId('applLamps').querySelector('input')!.value).toBe('12');
    expect(s.byId('applDevices').textContent).not.toContain('Servers');
    expect(s.page.chg.typed()).toBe(false);
    // Nothing of before comes back when the sheet is left.
    s.page.showTab(s.homey, 'help');
    net.go();
    expect(s.settings.lamps).toEqual({ devices: { hal: { w: 12 } } });
  });

  each('the own number of Niet thuis, in %s', (_name, edge) => {
    const s = openSettings();
    const load = { hourW: [], meanW: 297, kwhDay: 7, source: 'estimate' };
    const plugs = [{ id: 'p1', name: 'Boiler', extraW: 120, kept: false }];
    const card = { ready: true, on: false, planned: [], load, plugs };
    s.api['GET /away'] = () => card;
    s.api['POST /away'] = () => card;
    s.page.showTab(s.homey, 'schedule');
    const net = slow(s, ['POST /away']);
    choose(s.byId('awayPlugs').querySelector('input')!, true);
    const field = s.byId('awayOwn');
    begin(s, field, '2', edge);
    net.go();
    expect(net.sent).toEqual([{ do: 'options', plug: { id: 'p1', on: true } }]);
    finish(s, field, '250');
    expect(net.sent.slice(1)).toEqual([{ do: 'options', manualW: 250 }]);
    s.page.showTab(s.homey, 'help');
    expect(net.sent).toHaveLength(2);
  });

  each('a roof plane next to a new one, in %s', (_name, edge) => {
    const roof = { kwp: 2.4, tilt: 35, compass: 90, kind: 'ac' };
    const s = openSettings();
    s.settings.solarPlanes = [{ name: 'Dak', ...roof, measured: null }];
    s.api['GET /roles'] = () => ({
      current: { grid: [{ deviceId: 'p1', capability: 'measure_power' }] },
      suggested: {},
      candidates: {},
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    const tilts = (): unknown[] =>
      (s.settings.solarPlanes as Array<{ tilt: number }>).map(x => x.tilt);
    s.byId('planeAdd').fire('click');
    const cards = s.byId('srcPlanes').querySelectorAll('.device');
    const [, kwp, tilt] = cards[1]!.querySelectorAll('input');
    typeIn(kwp!, '1');
    typeIn(tilt!, '20');
    const net = slow(s);
    cards[1]!.querySelector('.plane-put')!.fire('click');
    const field = cards[0]!.querySelectorAll('input')[2]!;
    begin(s, field, '4', edge);
    net.go();
    expect(tilts()).toEqual([35, 20]);
    finish(s, field, '45');
    net.go();
    expect(tilts()).toEqual([45, 20]);
    expect(
      s
        .byId('srcPlanes')
        .querySelectorAll('.device')
        .map(c => c.querySelectorAll('input')[2]!.value)
    ).toEqual(['45', '20']);
  });

  each('the sheet Accu, read again after a save, in %s', (_name, edge) => {
    const s = battery({ planSettings: { capKwh: 7.2 } });
    typeIn(s.byId('ps-chargeW'), '1800');
    const net = slow(s, ['GET /plan/settings']);
    s.timeouts(); // a moment later: read again
    expect(net.sent).toHaveLength(1);
    const field = s.byId('ps-minProfitEur');
    begin(s, field, '0', edge);
    net.go();
    expect(numbers(s)).toEqual({ capKwh: 7.2, chargeW: 1800 });
    finish(s, field, '0,05');
    expect(numbers(s).minProfitEur).toBe(0.05);
  });

  each('the tariff, at the look of every minute, in %s', (_name, edge) => {
    const s = battery({ planSettings: { exportEur: 0.09 } }, 'contract');
    const net = slow(s, ['GET /plan/settings']);
    s.page.renderTariff(s.homey, null);
    const field = s.byId('tar-exportEur');
    begin(s, field, '0', edge);
    net.go();
    expect(numbers(s).exportEur).toBe(0.09);
    finish(s, field, '0,07');
    expect(numbers(s).exportEur).toBe(0.07);
  });
});

describe('an iPhone: a tap on a button does not leave the field', () => {
  /** The press goes by the document first, as in a browser. */
  const tap = (s: SettingsPage, b: FakeEl): void => {
    s.window('click', b);
    b.fire('click');
  };
  const typing = (s: SettingsPage, field: FakeEl, v: string): void => {
    s.page.document.activeElement = field;
    field.value = v;
    field.fire('input');
  };

  it('Niet thuis: the number is saved, and the button does its work', () => {
    const s = openSettings();
    const load = { hourW: [], meanW: 297, kwhDay: 7, source: 'estimate' };
    const card = { ready: true, on: false, planned: [], load, plugs: [] };
    const sent: unknown[] = [];
    s.api['GET /away'] = () => card;
    s.api['POST /away'] = body => (sent.push(body), card);
    s.page.showTab(s.homey, 'schedule');
    const net = slow(s, ['POST /away']);
    typing(s, s.byId('awayOwn'), '250');
    const plan = s
      .byId('awayCard')
      .querySelectorAll('button')
      .find(b => b.textContent === t('away.btn_plan'))!;
    tap(s, plan);
    expect(sent).toEqual([{ do: 'options', manualW: 250 }]);
    expect(s.byId('awayFromDate')).toBeTruthy(); // the form is there
    net.go();
    expect(s.byId('awayFromDate')).toBeTruthy();
    expect(s.page.chg.typed()).toBe(false);
  });

  it('a new roof plane: put in with one tap, and its card says so', () => {
    const s = openSettings();
    s.api['GET /roles'] = () => ({
      current: null,
      suggested: {},
      candidates: {},
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    s.byId('planeAdd').fire('click');
    const box = s.byId('srcPlanes');
    const [, kwp, tilt] = box.querySelectorAll('input');
    typing(s, kwp!, '1,2');
    typing(s, tilt!, '30'); // and the keyboard stays there
    const net = slow(s);
    tap(s, box.querySelector('.plane-put')!);
    net.go();
    expect(s.settings.solarPlanes).toMatchObject([{ kwp: 1.2, tilt: 30 }]);
    expect(box.querySelector('.plane-put')).toBeNull();
  });

  it('"Terug", the field itself and its label leave it as it is', () => {
    const s = battery({ planSettings: { capKwh: 7.2 } }, 'settings', {
      nested: true,
    });
    typeIn(s.byId('ps-chargeW'), '1800');
    const field = s.byId('ps-capKwh');
    typing(s, field, '4');
    s.window('click', field);
    s.window('click', field.closest('label')!);
    tap(s, s.byId('ux3BarBack'));
    expect(numbers(s)).toEqual({ capKwh: 7.2 });
    expect(s.page.chg.typed()).toBe(true);
  });
});

describe('something wrong in one field', () => {
  it('does not keep the rest of the card from being drawn', () => {
    const s = openSettings();
    const roof = { kwp: 2.4, tilt: 35, compass: 90, kind: 'ac' };
    s.settings.solarPlanes = [{ name: 'Dak', ...roof, measured: null }];
    s.api['GET /roles'] = () => ({
      current: null,
      suggested: {},
      candidates: {},
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    const box = s.byId('srcPlanes');
    typeIn(box.querySelectorAll('input')[2]!, 'scheef');
    expect(said(s)).toContain(t('planes.tilt'));
    s.byId('planeAdd').fire('click');
    expect(box.querySelectorAll('.device')).toHaveLength(2);
  });
});

describe('answers that overtake each other', () => {
  it('Niet thuis: the card shows what the last one said', () => {
    const s = openSettings();
    const kept: Record<string, boolean> = { p1: false, p2: false };
    const card = () => ({
      ready: true,
      on: false,
      planned: [],
      load: { hourW: [], meanW: 297, kwhDay: 7, source: 'estimate' },
      plugs: Object.keys(kept).map(id => ({
        id,
        name: id,
        extraW: 50,
        kept: kept[id],
      })),
    });
    s.api['GET /away'] = card;
    s.api['POST /away'] = body => {
      const { plug } = body as { plug: { id: string; on: boolean } };
      kept[plug.id] = plug.on;
      return card();
    };
    s.page.showTab(s.homey, 'schedule');
    const homey = s.homey as Homey;
    const real = homey.api;
    const late: Array<() => void> = [];
    homey.api = (method, uri, body, done) =>
      real(method, uri, body, (e, a) => void late.push(() => done(e, a)));
    const ticks = (): FakeEl[] => s.byId('awayPlugs').querySelectorAll('input');
    choose(ticks()[0]!, true);
    choose(ticks()[1]!, true);
    while (late.length) late.pop()!(); // the last answer comes in first
    expect(kept).toEqual({ p1: true, p2: true });
    expect(ticks().map(x => x.checked)).toEqual([true, true]);
  });
});

describe('the page closes', () => {
  /** Two ticks and half a number; Homey did not answer to the first yet. */
  function busy() {
    const s = openSettings();
    s.page.showTab(s.homey, 'schedule');
    const net = slow(s);
    choose(s.byId('emsSunHold'), true);
    choose(s.byId('emsShave'), true);
    const field = s.byId('emsShaveW');
    field.value = '4000';
    field.fire('input'); // and not left
    return { s, net };
  }

  it('what still waits for its turn goes too, in one message, each once', () => {
    const { s, net } = busy();
    s.window('pagehide');
    // One: Homey's own script holds a second one back for a moment, and
    // then the page is gone.
    expect(net.sent).toHaveLength(2);
    expect(net.sent[1]).toMatchObject({
      key: 'emsSunHold',
      and: [{ key: 'emsShave' }, { key: 'emsShaveW' }],
    });
    expect(s.settings).toMatchObject({
      emsSunHold: true,
      emsShave: true,
      emsShaveW: 4000,
    });
    // It was kept after all: asked once more by the same names, counted once.
    s.settings.emsShave = false; // changed elsewhere meanwhile
    net.go();
    expect(s.settings.emsShave).toBe(false);
    expect(s.page.chg.busy()).toBe(false);
  });

  it('a click next to the frame: the taps go, what is typed stays', () => {
    const { s, net } = busy();
    s.window('blur');
    expect(net.sent[1]).toMatchObject({
      key: 'emsSunHold',
      and: [{ key: 'emsShave' }],
    });
    expect(s.settings.emsShave).toBe(true);
    expect(s.settings.emsShaveW).toBeUndefined();
    expect(s.page.chg.typed()).toBe(true);
    net.go();
    expect(s.page.chg.busy()).toBe(false);
    // Nothing waits: nothing is sent.
    net.sent.length = 0;
    s.window('blur');
    expect(net.sent).toEqual([]);
  });

  it('two changes of one roof plane: both', () => {
    const s = openSettings();
    const roof = { name: 'Dak', kwp: 2, kind: 'ac', measured: null };
    s.settings.solarPlanes = [{ ...roof, tilt: 35, compass: 90 }];
    s.api['GET /roles'] = () => ({
      current: null,
      suggested: {},
      candidates: {},
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    const net = slow(s);
    const fields = s.byId('srcPlanes').querySelectorAll('input');
    typeIn(fields[2]!, '20');
    typeIn(fields[3]!, '180');
    s.window('pagehide');
    const both = [{ ...roof, tilt: 20, compass: 180 }];
    expect(s.settings.solarPlanes).toEqual(both);
    net.go(); // and when the page goes on
    expect(s.settings.solarPlanes).toEqual(both);
    expect(said(s)).not.toContain(t('change.why_changed'));
  });
});
