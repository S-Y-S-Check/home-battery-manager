import { beforeEach, describe, expect, it } from 'vitest';
import { outageOf } from '../../lib/ems/outage';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../../lib/ems/plan-settings';
import { quickView, type QuickFacts } from '../../lib/ems/quick';
import {
  reserveView,
  savedPlanSettings,
  startReserve,
} from '../../lib/ems/reserve';
import { startSteps } from '../../lib/view/start-steps';
import {
  type FakeEl,
  nl,
  openSettings,
  said,
  type SettingsPage,
  takeBack,
  today,
  typeIn,
} from './page-runner';

/**
 * 0.7.2 (owner, 26-12-2026: "0 % met vraag"): the question about the backup
 * outlet, with the real settings, the real answers of the app and the real
 * script of the page. A new installation gets it at the third step of "Begin
 * hier" and on tab Sturing; who had the app sees nothing of it.
 */

const plain = (x: string): string => x.replace(/[\u00a0\u2060]/g, ' ');
const T = (k: string, map: Record<string, string | number> = {}): string =>
  Object.entries(map).reduce(
    (t, [k, v]) => t.replaceAll(`{${k}}`, String(v)),
    plain(nl(`settings.outage.${k}`))
  );

interface House {
  /** What the house always uses at night (W); null: not measured. */
  baseW?: number | null;
  minPct?: number;
  /** The group of the battery, a step of "Begin hier" too: not chosen yet. */
  group?: false;
}
/** The page of an installation with these settings. */
function open(settings: Record<string, unknown>, house: House = {}) {
  const s = openSettings({ nested: true });
  Object.assign(s.settings, structuredClone(settings));
  const get = (k: string): unknown => s.settings[k] ?? null;
  const baseW = house.baseW ?? null;
  const minPct = house.minPct ?? 10;
  const values = () => ({
    ...readPlanSettings(get('planSettings')).values,
    minSocPct: minPct,
  });
  let at = 1_800_000_000_000;
  const quick = () =>
    quickView({
      settings: { get, set: () => undefined },
      host: {
        quickFacts: () =>
          ({
            plan: null,
            planAt: null,
            errorCode: 'profile_wait',
            lastError: 'x',
            prices: null,
            capKwh: 7.2,
            minSocPct: minPct,
            lock: { ok: true, reasons: [], codes: [] },
            active: false,
            due: false,
            away: false,
            heldW: null,
            groupMayAct: false,
            groupShared: false,
            baseW,
          }) as unknown as QuickFacts,
        nowReading: async () => null,
        kick: () => undefined,
      },
      zone: 'Europe/Amsterdam',
      lang: 'nl',
      now: () => ++at,
    });
  const view = () => reserveView(get('planSettings'), get('emsReserve'));
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(get('planSettings')),
    capStored: capacityStored(savedPlanSettings(get)),
    device: { minSocPct: minPct, maxSocPct: 100 },
    reserve: { ...view(), outage: outageOf(values(), baseW) },
    mode: 'shadow',
  });
  s.api['POST /ems/quick'] = () => ({ ok: true, state: quick() });
  s.api['GET /ems/shadow'] = () => ({
    mode: 'shadow',
    status: { lastRunAt: null },
    quick: quick(),
    start: startSteps({
      batteries: 1,
      roles: { grid: [{ deviceId: 'a', capability: 'measure_power' }] },
      planSaved: savedPlanSettings(get) !== null,
      ...(view().ask === undefined ? {} : { reserveAsk: view().ask! }),
      priceFormula: 'x',
      groupSaved: house.group !== false,
      mode: 'shadow',
      periods: null,
    }),
  });
  s.page.load(s.homey);
  return s;
}
const fresh = (more: Record<string, unknown> = {}) => {
  const { plan, kept } = startReserve(null, null, false, 1)!;
  return { planSettings: { ...plan, ...more }, emsReserve: kept };
};
const has = (s: SettingsPage, id: string): FakeEl | null =>
  s.page.document.getElementById(id) as FakeEl | null;
const press = (s: SettingsPage, id: string): void =>
  void s.byId(id).fire('click');
const card = (s: SettingsPage): string =>
  plain(s.byId('psReserveAsk').textContent);
const reserve = (s: SettingsPage): unknown =>
  readPlanSettings(s.settings.planSettings).values.reservePct;
const ask = (s: SettingsPage) =>
  reserveView(s.settings.planSettings, s.settings.emsReserve).ask;

describe('Instellen, Accu: the question of a new installation', () => {
  let s: SettingsPage;
  beforeEach(() => {
    s = open(fresh({ capKwh: 7.2 }), { baseW: 190 });
    s.page.showTab(s.homey, 'settings');
  });

  it('what it asks, in plain words, with three answers', () => {
    expect(s.byId('psReserveAsk').hidden).toBe(false);
    expect(card(s)).toContain(T('q'));
    expect(card(s)).toContain(T('what'));
    expect(card(s)).toContain('0 %');
    expect(s.byId('psReserveAsk').buttons().map(plain)).toEqual([
      'Ja',
      'Nee',
      'Later',
    ]);
    // After the three numbers of the same step, before the fine tuning.
    const all = s.byId('psGroups').children as FakeEl[];
    const at = all.indexOf(s.byId('psReserveAsk'));
    expect(at).toBeGreaterThan(
      all.indexOf(s.byId('ps-dischargeW').closest('.device')!)
    );
    expect(at).toBeLessThan(all.indexOf(s.byId('psFold-limits')));
  });

  it('"Nee": 0 %, said so, and not asked again', () => {
    press(s, 'rsq-no');
    expect(reserve(s)).toBe(0);
    expect(ask(s)).toBeUndefined();
    expect(card(s)).toContain(T('is_no'));
    expect(card(s)).toContain(T('no_later', { min: 10 }));
    expect(card(s)).not.toContain(T('q'));
    expect(said(s)).toBe(
      'Reserve voor stroomuitval: 0 %. Het eerste plan rekent ermee.'
    );
    // The next visit: nothing here any more; the reserve is on tab Sturing.
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'settings');
    expect(has(s, 'psReserveAsk')).toBeNull();
  });

  it('"Ja": the proposal at once, with the hours for this house', () => {
    press(s, 'rsq-yes');
    // 30 % of 7.2 kWh is 1.4 kWh down to 10 %; 190 W and the battery itself.
    expect(reserve(s)).toBe(30);
    expect(ask(s)).toBeUndefined();
    expect(card(s)).toContain(T('is_yes', { pct: 30 }));
    expect(card(s)).toContain(T('hours', { w: 190, h: '± 6 uur' }));
    expect(said(s)).toBe(
      'Reserve voor stroomuitval: 30 % (was 0 %). Het eerste plan rekent ermee.'
    );
    expect(
      [20, 30, 40, 50].map(p => plain(s.byId(`rsqPick${p}`).textContent))
    ).toEqual(['20 %± 3 uur', '30 %± 6 uur', '40 %± 9 uur', '50 %± 12 uur']);
    expect(s.byId('rsqPick30').attrs['aria-pressed']).toBe('true');
  });

  it('“Ja” does not promise what the app does not do: in Schaduw it steers nothing', () => {
    press(s, 'rsq-yes');
    expect(card(s)).toContain(plain(nl('settings.saved.shadow')));
    // Nor a strategy that leaves the reserve out.
    s.page.qk.view.mode = 'live';
    s.page.qk.view.reserve.base = 'self';
    s.page.qk.view.reserve.baseDoes = 'ignored';
    s.page.rsqCard(s.homey);
    expect(card(s)).toContain('telt de reserve niet');
    s.page.qk.view.reserve.baseDoes = null;
    s.page.rsqCard(s.homey);
    expect(card(s)).not.toContain('telt de reserve niet');
    expect(card(s)).not.toContain(plain(nl('settings.saved.shadow')));
    // And without a reserve there is nothing to say of it.
    press(s, 'rsqTurn');
    expect(card(s)).not.toContain(plain(nl('settings.saved.shadow')));
  });

  it('another number: one tap, or typed', () => {
    press(s, 'rsq-yes');
    press(s, 'rsqPick50');
    expect(reserve(s)).toBe(50);
    expect(card(s)).toContain(T('hours', { w: 190, h: '± 12 uur' }));
    typeIn(s.byId('rsqPct'), '35');
    expect(reserve(s)).toBe(35);
    expect(card(s)).toContain(T('is_yes', { pct: 35 }));
    // What is no whole percentage is refused, and the field says why.
    typeIn(s.byId('rsqPct'), '130');
    expect(reserve(s)).toBe(35);
    expect(said(s)).toContain('100 %');
  });

  it('changed his mind: both ways at once', () => {
    press(s, 'rsq-no');
    press(s, 'rsqTurn');
    expect(reserve(s)).toBe(30);
    expect(card(s)).toContain(T('is_yes', { pct: 30 }));
    press(s, 'rsqTurn');
    expect(reserve(s)).toBe(0);
    expect(card(s)).toContain(T('is_no'));
  });

  it('"Terug" brings the question back, after each answer', () => {
    for (const id of ['rsq-no', 'rsq-yes', 'rsq-later']) {
      press(s, id);
      expect(ask(s)).not.toBe('open');
      takeBack(s);
      expect(reserve(s)).toBe(0);
      expect(ask(s)).toBe('open');
      expect(card(s)).toContain(T('q'));
      expect(has(s, 'rsq-later')).not.toBeNull();
    }
  });

  it('an answer keeps the beginning of the card in sight', () => {
    for (const id of ['rsq-later', 'rsq-yes', 'rsqTurn', 'rsqTurn']) {
      const seen: unknown[] = [];
      Object.assign(s.byId('psReserveAsk'), {
        scrollIntoView: (o: unknown) => void seen.push(o),
      });
      press(s, id);
      expect(seen).toEqual([{ block: 'nearest' }]);
    }
  });

  it('"Later": 0 % until then, and the question stays to be found', () => {
    press(s, 'rsq-later');
    expect(reserve(s)).toBe(0);
    expect(ask(s)).toBe('later');
    expect(said(s)).toBe(T('later_done'));
    expect(card(s)).toContain(T('q'));
    expect(has(s, 'rsq-later')).toBeNull();
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'settings');
    press(s, 'rsq-yes');
    expect(reserve(s)).toBe(30);
  });

  it('Homey does not answer: the question is still there', () => {
    delete s.api['POST /page/change'];
    press(s, 'rsq-yes');
    for (let i = 0; i < 5; i++) s.timeouts();
    expect(reserve(s)).toBe(0);
    expect(card(s)).toContain(T('q'));
  });
});

describe('Eenvoudig: the rest of it behind one line', () => {
  it('with the name of what is in it, before and after the answer', () => {
    const s = open(fresh({ capKwh: 7.2 }), { baseW: 190 });
    s.page.levelChoose(s.homey, 'simple');
    s.page.showTab(s.homey, 'settings');
    s.page.sheetRun();
    const line = (): string =>
      plain(s.byId('psReserveAsk').querySelector('.sh-why')!.textContent);
    expect(line()).toContain(nl('settings.calm.in.outlet'));
    expect(line()).toContain(T('what'));
    press(s, 'rsq-yes');
    s.page.sheetRun();
    expect(line()).not.toContain(nl('settings.calm.in.outlet'));
    expect(line()).toContain(nl('settings.calm.in.how'));
  });
});

describe('the proposal and its hours', () => {
  const yes = (capKwh: number, house: House) => {
    const s = open(fresh({ capKwh }), house);
    s.page.showTab(s.homey, 'settings');
    press(s, 'rsq-yes');
    return { pct: reserve(s), text: card(s) };
  };
  it('the least that lasts four hours in this house, at most four steps', () => {
    expect(yes(7.2, { baseW: 90 }).pct).toBe(20);
    expect(yes(7.2, { baseW: 190 }).pct).toBe(30);
    // 3.8 hours is "± 4 uur" on the page, and that is enough.
    const about = yes(7.2, { baseW: 306 });
    expect(about.pct).toBe(30);
    expect(about.text).toContain('± 4 uur');
    expect(yes(2.4, { baseW: 190 }).pct).toBe(50);
    const big = yes(2.4, { baseW: 900 });
    expect(big.pct).toBe(50);
    expect(big.text).toContain(T('h_less'));
  });

  it('nothing measured yet: 30 %, with an example that says it is one', () => {
    const { pct, text } = yes(7.2, { baseW: null });
    expect(pct).toBe(30);
    expect(text).toContain(T('hours_ex', { w: 100, h: '± 10 uur' }));
    expect(text).not.toContain('jouw huis altijd aanstaat');
  });

  it('above the lower limit of this battery', () => {
    const { pct, text } = yes(7.2, { baseW: 190, minPct: 28 });
    expect(pct).toBe(40);
    // 12 % of 7.2 kWh.
    expect(text).toContain('± 4 uur');
  });
});

describe('“Begin hier” and tab Sturing', () => {
  it('the third step: first the numbers, then only the question', () => {
    let s = open(fresh());
    const step = (): FakeEl =>
      today(s)
        .all()
        .find(x => x.attrs['data-step'] === 'numbers')!;
    expect(plain(step().textContent)).toContain(
      nl('settings.firststeps.numbers')
    );
    expect(plain(step().textContent)).not.toContain(T('q'));
    s = open(fresh({ capKwh: 7.2 }), { group: false });
    expect(plain(step().textContent)).toContain(
      `${nl('settings.firststeps.numbers_ask')} ${T('q')}`
    );
    expect(plain(today(s).textContent)).toContain('van de 6 stappen klaar');
    // The button goes to the question itself, not to the top of the sheet.
    const jumps: unknown[] = [];
    s.page.ovJump = (anchor: unknown) => void jumps.push(anchor);
    step().querySelector('button')!.fire('click');
    expect(s.page.activeTab).toBe('settings');
    expect(jumps).toEqual(['psReserveAsk']);
    press(s, 'rsq-later');
    s.page.load(s.homey);
    s.page.showTab(s.homey, 'overview');
    expect(plain(step().textContent)).toContain(
      nl('settings.firststeps.numbers_ok')
    );
  });

  // In the look of 0.7.2: "Begin hier" is not there for this question alone.
  it('all the other steps done: "1 vraag voor je", as every question', () => {
    const s = open(fresh({ capKwh: 7.2 }));
    const box = (): string => plain(today(s).textContent);
    expect(box()).toContain('1 vraag voor je');
    expect(box()).toContain(T('q'));
    expect(box()).not.toContain(nl('settings.firststeps.title_begin'));
    const jumps: unknown[] = [];
    s.page.ovJump = (anchor: unknown) => void jumps.push(anchor);
    today(s).querySelector('.ux1-ask')!.press('Naar Instellen, Accu');
    expect(s.page.activeTab).toBe('settings');
    expect(jumps).toEqual(['psReserveAsk']);
    press(s, 'rsq-later');
    s.page.load(s.homey);
    s.page.showTab(s.homey, 'overview');
    expect(box()).not.toContain('1 vraag voor je');
  });

  it('Sturing: the question above the reserve, until it is answered', () => {
    const s = open(fresh({ capKwh: 7.2 }), { baseW: 190 });
    s.page.showTab(s.homey, 'schedule');
    const box = s.byId('rsvAsk');
    expect(box.hidden).toBe(false);
    // Its part is open, and the line of it says that it waits.
    const part = s.byId('rsvTitle').closest('details')!;
    expect(part.open).toBe(true);
    expect(plain(part.querySelector('summary')!.textContent)).toContain(
      '0 %, nog niet beantwoord'
    );
    expect(plain(box.textContent)).toContain(T('q'));
    expect(box.buttons()).toEqual(['Ja', 'Nee']);
    expect(s.byId('rsvPct').value).toBe('0');
    press(s, 'rsq-yes-s');
    expect(reserve(s)).toBe(30);
    expect(s.byId('rsvAsk').hidden).toBe(true);
    expect(s.byId('rsvPct').value).toBe('30');
    expect(plain(s.byId('rsvHours').textContent)).toBe(
      T('hours', { w: 190, h: '± 6 uur' })
    );
    takeBack(s);
    expect(s.byId('rsvAsk').hidden).toBe(false);
  });

  it('Sturing: a number in the field is an answer as well', () => {
    for (const pct of ['0', '45']) {
      const s = open(fresh({ capKwh: 7.2 }));
      s.page.showTab(s.homey, 'schedule');
      if (pct === '0') press(s, 'rsq-no-s');
      else typeIn(s.byId('rsvPct'), pct);
      expect(reserve(s)).toBe(Number(pct));
      expect(ask(s)).toBeUndefined();
      expect(s.byId('rsvAsk').hidden).toBe(true);
      expect(s.byId('rsvHours').hidden).toBe(pct === '0');
    }
  });
});

describe('who had the app before', () => {
  const known = () => {
    const plan = { capKwh: 7.2, dischargeW: 1100 };
    return { planSettings: startReserve(plan, null, true, 1)!.plan };
  };
  it('is never asked, and finds his reserve where it was', () => {
    const s = open(known(), { baseW: 190 });
    expect(plain(today(s).textContent)).not.toContain(T('q'));
    s.page.showTab(s.homey, 'settings');
    expect(has(s, 'psReserveAsk')).toBeNull();
    s.page.showTab(s.homey, 'schedule');
    expect(s.byId('rsvAsk').hidden).toBe(true);
    expect(s.byId('rsvPct').value).toBe('30');
    // Another number there, and it is still no question.
    typeIn(s.byId('rsvPct'), '20');
    expect(reserve(s)).toBe(20);
    s.page.showTab(s.homey, 'settings');
    expect(has(s, 'psReserveAsk')).toBeNull();
  });

  it('a reserve the battery cannot give is said as such', () => {
    const s = open({ planSettings: { capKwh: 7.2, reservePct: 8 } });
    s.page.showTab(s.homey, 'schedule');
    expect(plain(s.byId('rsvHours').textContent)).toBe(T('none', { min: 10 }));
  });
});
