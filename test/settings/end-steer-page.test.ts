import { describe, expect, it } from 'vitest';
import { batteryModelView } from '../../lib/ems/battery-models';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import { looseNumbers } from '../thousands';
import {
  choose,
  nl,
  openSettings,
  said,
  takeBack,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, the last attack on what steers the battery: a choice that is lost
 * without a word, a limit that goes to the battery without an answer, and
 * "2.400" for the content of one battery.
 */
type Done = (e: unknown, v?: unknown) => void;
interface Homey {
  api: (method: string, uri: string, body: unknown, done: Done) => void;
}
const P1 = { deviceId: 'p1', capability: 'measure_power' };
const SPARE = { deviceId: 'spare', capability: 'measure_power' };

describe('the proposal for the meters, taken back', () => {
  /** A new user: the proposal kept, and "Terug" while GET /roles is slow. */
  function back(): {
    s: SettingsPage;
    answer: () => void;
    lists: () => FakeEl[];
  } {
    const s = openSettings();
    s.api['GET /roles'] = () => ({
      current: (s.settings.roles as { current: object } | undefined)?.current,
      suggested: { grid: [P1] },
      candidates: {
        grid: [P1, SPARE].map(r => ({ ...r, name: r.deviceId, value: 1 })),
      },
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    s.byId('srcSave').fire('click');
    expect(s.settings.roles).toMatchObject({ current: { grid: [P1] } });
    const homey = s.homey as Homey;
    const real = homey.api;
    const late: Array<() => void> = [];
    homey.api = (method, uri, body, done) =>
      uri === '/roles'
        ? void late.push(() => real(method, uri, body, done))
        : real(method, uri, body, done);
    takeBack(s);
    expect(s.settings.roles).toBeUndefined();
    return {
      s,
      answer: () => late.splice(0).forEach(f => f()),
      lists: () => s.byId('srcRoles').querySelectorAll('select'),
    };
  }

  it('nothing can be chosen in the old lists until the new ones are there', () => {
    const { s, answer, lists } = back();
    const box = s.byId('srcRoles') as FakeEl & { inert?: boolean };
    // What stood there is of before: a choice in it went nowhere, with an
    // error in the page and without a word on it.
    expect(box.inert || lists().length === 0).toBe(true);
    answer();
    expect(box.inert).toBe(false);
    choose(lists()[1]!, 'spare|measure_power');
    expect(s.page.srcCurrent).toEqual({ grid: [P1, SPARE] });
    s.byId('srcSave').fire('click');
    expect(s.settings.roles).toMatchObject({ current: { grid: [P1, SPARE] } });
  });
});

/** Instellen, Accu, with two batteries; `put`: what went to the app. */
function accu(askOpen: boolean): { s: SettingsPage; put: unknown[] } {
  const s = openSettings({ nested: true, askOpen });
  const put: unknown[] = [];
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    solarAdvice: null,
    cold: null,
  });
  const one = (id: string) => ({
    id,
    name: id,
    use: true,
    stack: 1,
    capKwh: null,
    chargeW: null,
    dischargeW: null,
    available: true,
    socPct: 60,
  });
  const power = { min: 100, max: 20000 };
  const both = () => ({
    ok: true,
    stackMax: 3,
    base: { capKwh: 7.2, chargeW: 2400, dischargeW: 800 },
    fields: {
      capKwh: { min: 0.5, max: 100 },
      chargeW: power,
      dischargeW: power,
    },
    list: [one('a'), one('b')],
    view: null,
    live: { ok: true, why: null },
  });
  s.api['GET /batteries'] = both;
  for (const [what, answer] of [
    ['PUT /batteries', both],
    ['PUT /battery/limits', () => ({ ok: true })],
  ] as const)
    s.api[what] = body => {
      put.push(body);
      return answer();
    };
  s.page.showTab(s.homey, 'settings');
  const fold = s.byId('mbFold');
  fold.open = true;
  fold.fire('toggle');
  return { s, put };
}

describe('the limits, that go to the battery itself in every mode', () => {
  it.each(['pagehide', 'visibilitychange'])(
    'typed, and then %s: nothing goes without an answer',
    how => {
      const { s, put } = accu(true);
      const field = s.byId('ps-minSocPct');
      field.value = '15';
      field.fire('input');
      (s.page.document as { hidden?: boolean }).hidden = true;
      s.window(how);
      s.timeouts();
      expect(put).toEqual([]);
      // The question stands there for who comes back.
      const box = s.page.document.querySelector('.ask-box') as FakeEl;
      expect(box.textContent.replace(/\u00a0/g, ' ')).toContain('10 % → 15 %');
      box.querySelector('.ask-no')!.fire('click');
      expect(put).toEqual([]);
      expect(s.byId('ps-minSocPct').value).toBe('10');
    }
  );
});

describe('the numbers of one battery out of two', () => {
  const b = (put: unknown[]): unknown =>
    (put[0] as { byId: Record<string, unknown> }).byId.b;
  // A module is 2,4 kWh: 2400 kWh is never meant, and 2,4 not either.
  it.each([
    [false, '2.400', '2,4'],
    [true, '2,400', '2.4'],
  ])('English %s: a content of %s is refused, %s is kept', (en, no, yes) => {
    const { s, put } = accu(false);
    s.page.NUM_EN = en;
    typeIn(s.byId('mbF-capKwh-1'), no);
    s.byId('mbSave').click();
    expect(put).toEqual([]);
    expect(said(s)).toContain(nl('settings.batteries.err_invalid'));
    typeIn(s.byId('mbF-capKwh-1'), yes);
    s.byId('mbSave').click();
    expect(b(put)).toMatchObject({ capKwh: 2.4 });
  });
  it.each([
    [false, '2.400', '2,400'],
    [true, '2,400', '2.400'],
  ])('English %s: a power of %s is 2400 W, %s is refused', (en, yes, no) => {
    const { s, put } = accu(false);
    s.page.NUM_EN = en;
    typeIn(s.byId('mbF-chargeW-1'), no);
    s.byId('mbSave').click();
    expect(put).toEqual([]);
    typeIn(s.byId('mbF-chargeW-1'), yes);
    s.byId('mbSave').click();
    expect(b(put)).toMatchObject({ chargeW: 2400 });
  });
});

// Owner, 25-12-2026 (PB105): who reads "2.400 W" knows how to type it. These
// lines only stand there with another model, with a power above a thousand in
// the fine tuning, or with years of minutes: the guard (thousands.test.ts) did
// not see them.
describe('a number of a thousand or more has its sign here too', () => {
  function open(planSettings: object): SettingsPage {
    const s = openSettings();
    s.settings.planSettings = planSettings;
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(s.settings.planSettings),
      capStored: true,
      device: { minSocPct: 10, maxSocPct: 100 },
      solarAdvice: null,
      cold: null,
      ...batteryModelView('S2400', 7.2),
    });
    s.page.showTab(s.homey, 'settings');
    return s;
  }
  const text = (e: FakeEl): string => e.textContent.replace(/\u00a0/g, ' ');

  it('what the maker states for a model, and what stands there now', () => {
    const s = open({ capKwh: 7.2, chargeW: 2400 });
    choose(s.byId('psModel'), 'U6000');
    const says = text(s.byId('psModelProp'));
    expect(looseNumbers(says, 'nl')).toEqual([]);
    expect(says).toContain('3.500 W');
    expect(says).toContain('2.400 W');
  });

  it('the closed lines of the fine tuning', () => {
    const s = open({ capKwh: 7.2, tradeW: 1500, coldW: 1400 });
    for (const [id, w] of [
      ['psFold-trade', '1.500 W'],
      ['psFold-cold', '1.400 W'],
    ] as const) {
      const line = text(s.byId(id).querySelector('summary')!);
      expect([id, ...looseNumbers(line, 'nl')]).toEqual([id]);
      expect(line).toContain(w);
    }
  });

  it('the days the minutes are kept', () => {
    const s = openSettings();
    s.settings.recRawRetentionDays = 2000;
    s.api['GET /recorder/devices'] = () => [];
    s.page.showTab(s.homey, 'record');
    typeIn(s.byId('retention'), '2.500');
    expect(s.settings.recRawRetentionDays).toBe(2500);
    expect(said(s)).toContain('2.500 (was 2.000)');
    typeIn(s.byId('retention'), '5000'); // more than it can be
    expect(s.settings.recRawRetentionDays).toBe(3650);
    expect(said(s)).toContain('3.650 dagen');
    // The field itself stays as one types it.
    expect(s.byId('retention').value).toBe('3650');
  });
});
