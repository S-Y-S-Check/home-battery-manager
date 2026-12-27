import { describe, expect, it } from 'vitest';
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
  nl,
  openSettings,
  said,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0 (third round): a question is about what stands on the sheet now. One
 * that was left open went along to every other sheet, and "Ja" there wiped the
 * numbers of the battery; and "Toch 3.000 W?" stayed under a field that said
 * 2300 by then, and "Ja" set 3000 all the same.
 */

const plain = (s: string): string => s.replace(/[\u00a0\u2060]/g, ' ');
const LIMITS = { minSocPct: 10, maxSocPct: 100 };

/** Tab Accu with a S2400, the app that answers, and questions that stay. */
function open(): SettingsPage {
  const s = openSettings({ nested: true, askOpen: true });
  s.settings[BATTERY_MODEL_KEY] = 'S2400';
  s.settings.planSettings = { capKwh: 7.2, chargeW: 1900 };
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    capStored: capacityStored(s.settings.planSettings),
    device: LIMITS,
    ...batteryModelView(s.settings[BATTERY_MODEL_KEY], 7.2),
    mode: 'shadow',
  });
  s.page.lastShadow = { status: null };
  s.page.showTab(s.homey, 'settings');
  return s;
}
const box = (s: SettingsPage): FakeEl | null =>
  s.page.document.querySelector('.ask-box') as FakeEl | null;
const question = (s: SettingsPage): string =>
  plain(box(s)?.querySelector('p')?.textContent ?? '');
const stored = (s: SettingsPage): Record<string, unknown> =>
  s.settings.planSettings as Record<string, unknown>;
const reset = (s: SettingsPage): void => s.byId('psReset').fire('click');
const type = (field: FakeEl, value: string): void => {
  field.value = value;
  field.fire('input');
};

describe('leaving the sheet takes the question away: nothing was done', () => {
  it.each([
    ['another tab', (s: SettingsPage) => s.page.showTab(s.homey, 'overview')],
    ['a sheet next to it', s => s.page.showTab(s.homey, 'notify')],
    ['its own tab again', s => s.page.showTab(s.homey, 'settings')],
    ['the other level', s => s.byId('shLevel').fire('click')],
    ['Vernieuwen', s => s.byId('refresh').fire('click')],
  ] as Array<[string, (s: SettingsPage) => void]>)('%s', (_name, leave) => {
    const s = open();
    reset(s);
    expect(question(s)).toContain('terugzetten naar de standaard');
    leave(s);
    expect(box(s)).toBeNull();
    s.timeouts();
    expect(box(s)).toBeNull();
    expect(stored(s).chargeW).toBe(1900);
    // And not back when he comes back.
    s.page.showTab(s.homey, 'settings');
    expect(box(s)).toBeNull();
  });

  it('Live: the mode is what it was, and no box on the next sheet', () => {
    const s = open();
    s.page.showTab(s.homey, 'schedule');
    const live = (
      s.page.document.querySelectorAll('input[name="emsMode"]') as FakeEl[]
    ).find(i => i.value === 'live')!;
    live.checked = true;
    live.fire('change');
    expect(question(s)).toBe(nl('settings.steer.confirm_live'));
    s.page.showTab(s.homey, 'prices');
    expect(box(s)).toBeNull();
    expect(live.checked).toBe(false);
    expect(s.settings.emsMode).toBeUndefined();
  });

  it('a number that was asked about: the stored one is back, and told', () => {
    const s = open();
    typeIn(s.byId('ps-chargeW'), '3000');
    expect(question(s)).toContain('3.000 W');
    s.page.showTab(s.homey, 'overview');
    expect(box(s)).toBeNull();
    expect(s.byId('ps-chargeW').value).toBe('1900');
    expect(plain(said(s))).toContain('1.900 W');
    expect(stored(s).chargeW).toBe(1900);
  });
});

describe('the question goes as soon as its field says something else', () => {
  it('3000 (asked), then 2300: saved, and "Ja" can not set 3000 any more', () => {
    const s = open();
    const field = s.byId('ps-chargeW');
    typeIn(field, '3000');
    const yes = box(s)!.querySelector('.ask-yes')!;
    type(field, '2');
    expect(box(s)).toBeNull();
    expect(field.value).toBe('2'); // what is being typed stays
    typeIn(field, '2300');
    expect(box(s)).toBeNull();
    expect(stored(s).chargeW).toBe(2300);
    // A tap that was on its way to the button does nothing.
    yes.disabled = false;
    yes.fire('click');
    expect(stored(s).chargeW).toBe(2300);
  });

  it('another number above it asks anew, about that number', () => {
    const s = open();
    typeIn(s.byId('ps-chargeW'), '3000');
    typeIn(s.byId('ps-chargeW'), '3600');
    expect(s.page.document.querySelectorAll('.ask-box')).toHaveLength(1);
    expect(question(s)).toContain('3.600 W');
    box(s)!.querySelector('.ask-yes')!.fire('click');
    expect(stored(s).chargeW).toBe(3600);
  });

  it('a limit of the battery: typed over, nothing goes to the battery', () => {
    const s = open();
    let sent = 0;
    s.api['PUT /battery/limits'] = () => ({ ok: true, n: ++sent });
    const field = s.byId('ps-minSocPct');
    typeIn(field, '15');
    expect(question(s)).toContain('10 % → 15 %');
    type(field, '1');
    expect(box(s)).toBeNull();
    expect(field.value).toBe('1');
    typeIn(field, '10'); // as the battery has it: nothing to ask
    expect(box(s)).toBeNull();
    expect(sent).toBe(0);
  });

  it('fewer days: typed over, nothing is thrown away', () => {
    const s = open();
    s.page.showTab(s.homey, 'record');
    const days = s.byId('retention');
    typeIn(days, '30');
    expect(question(s)).toContain('30 dagen');
    type(days, '9');
    expect(box(s)).toBeNull();
    typeIn(days, '95');
    expect(s.settings.recRawRetentionDays).toBe(95);
  });

  it('the line of the tap before does not lie over the two buttons', () => {
    const s = open();
    typeIn(s.byId('ps-dischargeW'), '900');
    expect(said(s)).not.toBe('');
    typeIn(s.byId('ps-chargeW'), '3000');
    expect(box(s)).not.toBeNull();
    expect(said(s)).toBe('');
  });
});
