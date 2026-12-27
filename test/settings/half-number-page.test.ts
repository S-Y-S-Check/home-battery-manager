import { describe, expect, it } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  openSettings,
  said,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, the last night: the page closes while somebody is typing. Who wipes
 * 2400 to make it 1800 stands at 240 halfway, and a page that went then kept
 * 240 W. What is only the beginning of the number that is stored, or nothing
 * at all, is not kept any more when the page goes; any other number still is,
 * and a field that is left on the page itself as well.
 */

const doc = (
  s: SettingsPage
): { hidden?: boolean; activeElement: FakeEl | null } =>
  s.page.document as { hidden?: boolean; activeElement: FakeEl | null };

/** The ways a page goes while a field has the keyboard. */
const CLOSING: Array<[string, (s: SettingsPage, field: FakeEl) => void]> = [
  ['the window closes', s => s.window('pagehide')],
  [
    'another app comes in front',
    s => {
      doc(s).hidden = true;
      s.window('visibilitychange');
    },
  ],
  [
    // Edge and Firefox tell the field first that it is left, as if somebody
    // tapped elsewhere on the page (measured, 25-12-2026).
    'a click on the cross of the web app, beside the frame',
    (s, field) => {
      doc(s).activeElement = null;
      field.fire('change');
      field.fire('blur');
      s.window('blur');
      s.window('pagehide');
      doc(s).hidden = true; // gone: what the page puts off never comes
    },
  ],
  [
    'another window of the computer',
    (s, field) => {
      doc(s).activeElement = field;
      field.fire('blur');
      s.window('blur');
    },
  ],
];

interface World {
  s: SettingsPage;
  field: FakeEl;
  /** What came to the app since. */
  sent: () => string[];
}
function world(s: SettingsPage, field: FakeEl): World {
  s.asked.length = 0;
  const sent = (): string[] => s.asked.filter(x => !x.startsWith('GET '));
  return { s, field, sent };
}
/** On its way: typed, and the field not left. */
function typing(w: World, value: string): void {
  w.field.value = value;
  w.field.fire('input');
}

const PLAN = { capKwh: 14.4, chargeW: 2400, minProfitEur: 0.035 };
function plan(id: string, en = false): World {
  const s = openSettings({ nested: true, askOpen: true });
  s.page.NUM_EN = en;
  s.settings.planSettings = { ...PLAN };
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    capStored: true,
    device: { minSocPct: 10, maxSocPct: 100 },
    solarAdvice: null,
    cold: null,
  });
  s.api['PUT /battery/limits'] = () => ({ ok: true });
  s.page.showTab(s.homey, 'settings');
  return world(s, s.byId(id));
}
function tariff(): World {
  const s = openSettings({ nested: true });
  s.settings.planSettings = { exportEur: 0.05 };
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
  });
  s.page.showTab(s.homey, 'contract');
  s.page.renderTariff(s.homey, null);
  return world(s, s.byId('tar-exportEur'));
}
function reserve(): World {
  const s = openSettings({ nested: true });
  s.settings.planSettings = { reservePct: 30 };
  s.page.qkTake({
    atMs: 1,
    mode: 'shadow',
    ready: true,
    reserve: { pct: 30, capKwh: 7.2, baseDoes: 'keeps', blockDoes: null },
  });
  s.page.showTab(s.homey, 'schedule');
  s.page.qkReserveCard(s.homey);
  return world(s, s.byId('rsvPct'));
}
function shave(): World {
  const s = openSettings({ nested: true });
  s.settings.emsShaveW = 15000;
  s.page.showTab(s.homey, 'schedule');
  s.page.chgKnown.emsShaveW = 15000;
  return world(s, s.byId('emsShaveW'));
}
function days(): World {
  const s = openSettings({ nested: true, askOpen: true });
  s.settings.recRawRetentionDays = 365;
  s.api['GET /recorder/devices'] = () => [];
  s.page.showTab(s.homey, 'record');
  return world(s, s.byId('retention'));
}
function lamp(at: number): World {
  const s = openSettings();
  const saved = { devices: { hal: { w: 40, off: 0.4 } } };
  s.settings.lamps = saved;
  s.page.applView = { views: [], lampSettings: saved, settings: {} };
  s.page.lampDrawn = JSON.parse(JSON.stringify(saved)) as object;
  const row = s.page.lampRow(s.homey, { id: 'hal', name: 'Hal' }, []) as FakeEl;
  s.byId('tab-appliances').appendChild(row);
  return world(s, row.querySelectorAll('input')[at]!);
}
function roof(at: number): World {
  const s = openSettings();
  s.settings.solarPlanes = [
    { name: 'Dak', kwp: 2.4, tilt: 35, compass: 180, kind: 'ac' },
  ];
  s.page.loadPlanes(s.homey);
  return world(s, s.byId('srcPlanes').querySelectorAll('input')[at]!);
}

describe.each(CLOSING)('%s, halfway a number', (_how, close) => {
  it.each<[string, () => World, string[]]>([
    ['2400 W', () => plan('ps-chargeW'), ['240', '24', '2', '2.40', '2.']],
    ['14,4 kWh', () => plan('ps-capKwh'), ['14,', '14.', '14', '1']],
    ['€ 0,035', () => plan('ps-minProfitEur'), ['0,03', '0.03', '0,', '0']],
    ['10 %, the lower limit', () => plan('ps-minSocPct'), ['1']],
    ['2400 W, English', () => plan('ps-chargeW', true), ['240', '2,40', '2,']],
    ['14.4 kWh, English', () => plan('ps-capKwh', true), ['14.', '14,', '14']],
    ['€ 0,05 for feeding in', tariff, ['0,0', '0']],
    ['a reserve of 30 %', reserve, ['3']],
    ['peaks above 15.000 W', shave, ['1500', '15.0', '15']],
    ['365 days', days, ['36', '3']],
    ['a lamp of 40 W', () => lamp(0), ['4']],
    ['0,4 W when it is off', () => lamp(1), ['0,', '0']],
    ['a roof of 2,4 kWp', () => roof(1), ['2,', '2']],
    ['its 35 degrees', () => roof(2), ['3']],
  ])('%s: a beginning of it, or nothing, is not kept', (_name, open, list) => {
    for (const typed of [...list, '']) {
      const w = open();
      const before = JSON.stringify(w.s.settings);
      typing(w, typed);
      close(w.s, w.field);
      w.s.timeouts();
      expect([typed, w.sent()]).toEqual([typed, []]);
      expect(JSON.stringify(w.s.settings)).toBe(before);
      // Who comes back types on, and nothing is said of it.
      expect(said(w.s)).toBe('');
      expect(w.s.page.document.querySelector('.ask-box')).toBeNull();
      expect(w.field.value).toBe(typed);
      expect(w.s.page.chg.typed()).toBe(true);
    }
  });

  it.each([
    ['1800', false, 1800],
    ['250', false, 250],
    ['2.300', false, 2300],
    ['2,300', true, 2300],
    ['2401', true, 2401],
  ])('another number is kept as before: %s', (typed, en, kept) => {
    const w = plan('ps-chargeW', en);
    typing(w, typed);
    close(w.s, w.field);
    expect(w.s.settings.planSettings).toEqual({ ...PLAN, chargeW: kept });
  });
});

describe('a field that is left on the page: kept as typed, a beginning too', () => {
  const kept = (w: World): void => {
    expect(w.s.settings.planSettings).toEqual({ ...PLAN, chargeW: 240 });
    expect(said(w.s)).toContain('240 W (was 2.400 W)');
  };
  it.each(['change', 'blur'])('after a tap elsewhere on it (%s)', how => {
    const w = plan('ps-chargeW');
    typing(w, '240');
    w.s.window('pointerdown', w.s.byId('tab-settings'));
    w.field.fire(how);
    kept(w);
  });

  // The button of a phone that puts its keyboard away: nothing is pressed on
  // the page. A moment later it is still there, so nobody closed it.
  it('without a tap: a moment later, and not while he types again', () => {
    const w = plan('ps-chargeW');
    typing(w, '240');
    w.field.fire('change');
    w.field.fire('blur');
    expect(w.sent()).toEqual([]);
    doc(w.s).activeElement = w.field;
    w.s.timeouts();
    expect(w.sent()).toEqual([]);
    doc(w.s).activeElement = null;
    w.field.fire('blur');
    w.s.timeouts();
    kept(w);
  });
});

it('back on the page he types on, and that is kept', () => {
  const w = plan('ps-chargeW');
  typing(w, '24');
  doc(w.s).hidden = true;
  w.s.window('visibilitychange');
  doc(w.s).hidden = false;
  w.s.window('visibilitychange');
  expect(w.field.value).toBe('24');
  typeIn(w.field, '2200');
  expect(w.s.settings.planSettings).toEqual({ ...PLAN, chargeW: 2200 });
});
