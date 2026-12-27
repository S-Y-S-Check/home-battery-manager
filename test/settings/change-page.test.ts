import { describe, expect, it } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  choose,
  giveUp,
  nl,
  openSettings,
  said,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0: what the page says and shows when a tap gets no answer. It does not
 * claim what it does not know: "not sure", then it looks it up and says what
 * became of it. The taps themselves: change.test.ts; per sheet: the tests of
 * that sheet.
 */
const CHANGE = 'POST /page/change';
const t = (k: string, name = ''): string =>
  nl('settings.change.' + k).replace('{name}', name);
const SUN = nl('settings.sunhold.label');
const EMPTY = nl('settings.lowcharge.label');

type Done = (e: unknown, v?: unknown) => void;
interface Homey {
  get: (key: string, done: Done) => void;
  api: (method: string, uri: string, body: unknown, done: Done) => void;
}
const homeyOf = (s: SettingsPage): Homey => s.homey as Homey;

/** The sheet Regelen; the settings in `slow` are not read yet. */
function open(slow: string[] = []): SettingsPage & { read: () => void } {
  const s = openSettings();
  const homey = homeyOf(s);
  const real = homey.get;
  let wait: Array<() => void> = [];
  homey.get = (key, done) => {
    if (slow.includes(key)) wait.push(() => real(key, done));
    else real(key, done);
  };
  s.page.showTab(s.homey, 'schedule');
  return {
    ...s,
    read: () => {
      const now = wait;
      wait = [];
      now.forEach(f => f());
    },
  };
}
const tick = (s: SettingsPage, id: string): FakeEl => s.byId(id);
/**
 * Between the page and the app: 'deaf': the app gets every tap and its
 * answers get lost; 'away': nothing gets through. Gives the way back.
 */
function net(s: SettingsPage, how: 'deaf' | 'away'): () => void {
  const homey = homeyOf(s);
  const real = homey.api;
  homey.api = (method, uri, body, done) => {
    if (method === 'GET') return real(method, uri, body, done);
    if (how === 'deaf') real(method, uri, body, () => undefined);
    done('Timeout');
  };
  return () => void (homey.api = real);
}

describe('no answer to a tap', () => {
  it('not sure, and then: it was not saved', () => {
    const s = open();
    const back = net(s, 'away');
    choose(tick(s, 'emsSunHold'), true);
    giveUp(s);
    expect(said(s)).toBe(t('maybe', SUN));
    expect(tick(s, 'emsSunHold').checked).toBe(false);
    back();
    s.timeouts();
    expect(said(s)).toBe(t('sure', SUN));
    expect(tick(s, 'emsSunHold').checked).toBe(false);
    expect(s.settings.emsSunHold).toBeUndefined();
  });

  it('not sure, and then: it was saved after all, with a way back', () => {
    const s = open();
    const back = net(s, 'deaf');
    choose(tick(s, 'emsSunHold'), true);
    giveUp(s);
    expect(s.settings.emsSunHold).toBe(true);
    expect(said(s)).toBe(t('maybe', SUN));
    expect(tick(s, 'emsSunHold').checked).toBe(false);
    back();
    s.timeouts();
    expect(said(s)).toContain(t('late'));
    expect(tick(s, 'emsSunHold').checked).toBe(true);
    s.byId('ux3BarBack').fire('click');
    expect(s.settings.emsSunHold ?? null).toBeNull();
    expect(tick(s, 'emsSunHold').checked).toBe(false);
  });

  it('what was tapped behind it is named too, and goes back', () => {
    const s = open();
    net(s, 'away');
    choose(tick(s, 'emsSunHold'), true);
    choose(tick(s, 'emsEmptyCharge'), false);
    choose(tick(s, 'emsSunHold'), false);
    choose(tick(s, 'emsSunHold'), true);
    giveUp(s);
    expect(said(s)).toBe(
      `${t('maybe', SUN)} ${nl('settings.change.also').replace('{list}', EMPTY)}`
    );
    expect(tick(s, 'emsSunHold').checked).toBe(false);
    expect(tick(s, 'emsEmptyCharge').checked).toBe(true);
  });

  it('"Terug" without an answer: not sure either, and looked up', () => {
    const s = open();
    choose(tick(s, 'emsSunHold'), true);
    const back = net(s, 'away');
    s.byId('ux3BarBack').fire('click');
    giveUp(s);
    expect(said(s)).toBe(t('maybe_back', SUN));
    expect(tick(s, 'emsSunHold').checked).toBe(true);
    back();
    s.timeouts();
    expect(said(s)).toBe(t('sure_back', SUN));
    expect(tick(s, 'emsSunHold').checked).toBe(true);
    expect(s.settings.emsSunHold).toBe(true);
  });

  it('the app starts again meanwhile: nobody knows, how it is now', () => {
    const s = open();
    const back = net(s, 'deaf');
    choose(tick(s, 'emsSunHold'), true);
    giveUp(s);
    back();
    s.api[CHANGE] = body => ({
      ok: true,
      at: 9e15,
      known: { [(body as { gone: string[] }).gone[0]!]: null },
      since: 9e15,
      now: { emsSunHold: true },
    });
    s.timeouts();
    expect(said(s)).toBe(t('unsure', SUN));
    expect(tick(s, 'emsSunHold').checked).toBe(true);
  });
});

describe('tapped before the page had read it', () => {
  it('goes back to how it stood when it comes to nothing', () => {
    const s = open(['emsSunHold', 'emsEmptyCharge']);
    net(s, 'away');
    choose(tick(s, 'emsSunHold'), true);
    choose(tick(s, 'emsEmptyCharge'), false);
    giveUp(s);
    expect(tick(s, 'emsSunHold').checked).toBe(false);
    expect(tick(s, 'emsEmptyCharge').checked).toBe(true);
  });

  it('or to what turns out to be stored', () => {
    const s = open(['emsSunHold']);
    s.settings.emsSunHold = true;
    net(s, 'away');
    choose(tick(s, 'emsSunHold'), false);
    s.read(); // the answer comes in after the tap: not over it
    expect(tick(s, 'emsSunHold').checked).toBe(false);
    giveUp(s);
    expect(tick(s, 'emsSunHold').checked).toBe(true);
  });

  it('and stays as tapped when it is saved', () => {
    const s = open(['emsSunHold']);
    choose(tick(s, 'emsSunHold'), true);
    s.read();
    expect(s.settings.emsSunHold).toBe(true);
    expect(tick(s, 'emsSunHold').checked).toBe(true);
  });
});

describe('a meter', () => {
  const P1 = { deviceId: 'p1', capability: 'measure_power' };
  const PV = { deviceId: 'pv', capability: 'measure_power' };
  const meters = (current: Record<string, object[]>): SettingsPage => {
    const s = openSettings();
    s.settings.roles = { current, history: [] };
    const cand = [P1, PV].map(r => ({ ...r, name: r.deviceId, value: 1 }));
    s.api['GET /roles'] = () => ({
      current: (s.settings.roles as { current: object }).current,
      suggested: current,
      candidates: { grid: cand, pv_ac: cand },
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    return s;
  };
  const list = (s: SettingsPage, role: string): FakeEl =>
    s
      .byId('srcRoles')
      .querySelectorAll('select')
      .find(x => x.attrs['data-role'] === role)!;
  const stored = (s: SettingsPage): object =>
    (s.settings.roles as { current: object }).current;

  it('"none" where there was none: nothing is asked', () => {
    const s = meters({ grid: [P1] });
    s.asked.length = 0;
    choose(list(s, 'pv_ac'), '');
    expect(s.asked.filter(x => x === CHANGE)).toEqual([]);
    expect(said(s)).toBe('');
    // Not "chosen, and empty" either: that is another thing than stored.
    expect(s.page.srcCurrent).toEqual({ grid: [P1] });
  });

  it('the last one of a part taken away: the screen is as it is stored', () => {
    const s = meters({ grid: [P1], pv_ac: [PV] });
    choose(list(s, 'pv_ac'), '');
    expect(stored(s)).toEqual({ grid: [P1] });
    expect(s.page.srcCurrent).toEqual({ grid: [P1] });
    s.byId('ux3BarBack').fire('click');
    expect(stored(s)).toEqual({ grid: [P1], pv_ac: [PV] });
  });
});

describe('the sheet is read again while the answer is on its way', () => {
  it.each([
    ['contract', 'tar-exportEur', '0,03', 'exportEur'],
    ['settings', 'ps-chargeW', '1700', 'chargeW'],
  ])('%s: it still says what was saved', (sheet, id, value, key) => {
    const s = openSettings();
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(s.settings.planSettings),
      capStored: true,
      device: null,
    });
    const show = (): void => {
      s.page.showTab(s.homey, sheet);
      if (sheet === 'contract') s.page.renderTariff(s.homey, null);
    };
    show();
    const homey = homeyOf(s);
    const real = homey.api;
    const late: Array<() => void> = [];
    homey.api = (method, uri, body, done) => {
      if (`${method} ${uri}` === CHANGE)
        real(method, uri, body, (e, a) => void late.push(() => done(e, a)));
      else real(method, uri, body, done);
    };
    typeIn(s.byId(id), value);
    // To another sheet and back, and Homey does not answer to that.
    s.page.showTab(s.homey, 'help');
    delete s.api['GET /plan/settings'];
    show();
    late.forEach(f => f());
    expect(said(s)).toContain(nl('settings.plan_settings.' + key));
    expect(said(s).replace('1.700', '1700')).toContain(value);
    expect((s.settings.planSettings as Record<string, number>)[key]).toBe(
      Number(value.replace(',', '.'))
    );
    expect(s.page.chg.busy()).toBe(false);
    s.timeouts(); // a fault in the words would come out here
  });
});

describe('the wide window without its page in Homey', () => {
  function gone(): SettingsPage {
    const s = openSettings({ tab: 1440 });
    s.page.wideState = 'connected';
    s.page.wideBegin(s.homey);
    s.page.showTab(s.homey, 'schedule');
    return s;
  }

  it('gives up at once: it does not wait for what cannot come', () => {
    const s = gone();
    homeyOf(s).api = (_method, _uri, _body, done) => {
      s.asked.push('asked');
      s.page.wideState = 'gone';
      done(Object.assign(new Error('a sentence'), { code: 'unsure' }));
    };
    choose(tick(s, 'emsSunHold'), true);
    expect(said(s)).toBe(t('maybe_gone', SUN));
    expect(tick(s, 'emsSunHold').checked).toBe(false);
    s.asked.length = 0;
    giveUp(s);
    expect(s.asked).toEqual([]);
  });

  it('what was typed stays there, to copy', () => {
    const s = gone();
    const field = s.byId('emsShaveW');
    const was = field.value;
    s.page.wideState = 'gone';
    s.asked.length = 0;
    typeIn(field, '4300');
    field.fire('blur');
    s.window('pagehide');
    expect(field.value).toBe('4300');
    expect(was).not.toBe('4300');
    expect(s.asked).toEqual([]);
    expect(s.page.chg.typed()).toBe(true); // the line at the top says it
  });
});
