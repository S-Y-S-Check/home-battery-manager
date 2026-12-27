import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  BATTERY_MODEL_KEY,
  batteryModelView,
} from '../../lib/ems/battery-models';
import { listedSupport, supportView } from '../../lib/ems/battery-support';
import {
  capacityStored,
  readPlanSettings,
  SETTING_DEFS,
} from '../../lib/ems/plan-settings';
import { SupportDesk } from '../../lib/homey/support-desk';
import { startSteps } from '../../lib/view/start-steps';
import {
  choose,
  nl,
  openSettings,
  said,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.7: a battery the app was not tested with, on the page: the badge and
 * the tick at the model (tab Instellingen), the tick in the question before
 * Live, the line under "Moet ik iets doen?" and tab Systeem. The answers
 * come from the real desk (lib/homey/support-desk.ts). A S2400 sees a
 * badge on the model card and on tab Systeem, and nothing else.
 */

const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');
const ps = (k: string): string => nl('settings.plan_settings.' + k);
const NOW = Date.UTC(2026, 11, 22, 12);
/** As a S2400 with the firmware the app ran on reports itself. */
const OWN = {
  brand: 'sunpura',
  model: 'GTSW0000',
  firmware: '1.4.9.9.9.3.8',
};

interface World {
  s: SettingsPage;
  desk: SupportDesk;
  store: Record<string, unknown>;
}
function open(
  settings: Record<string, unknown>,
  own: Record<string, unknown> = OWN,
  opts: {
    mode?: string;
    askOpen?: boolean;
    /** What was kept with the battery, as at the pairing. */
    kept?: Record<string, unknown>;
  } = {}
): World {
  const s = openSettings({ nested: true, ...opts });
  Object.assign(s.settings, settings);
  const store: Record<string, unknown> = opts.kept
    ? { support: opts.kept }
    : {};
  const get = (k: string): unknown => s.settings[k] ?? null;
  const desk = new SupportDesk({
    settings: () => ({ get }),
    devices: () => [
      {
        getName: () => 'Thuisaccu',
        getData: () => ({ id: 'A' }),
        getSettings: () => own,
        getStoreValue: k => store[k] ?? null,
        // The stand-in of Homey answers at once, so does this.
        setStoreValue: async (k, v) => void (store[k] = v),
      },
    ],
    inUse: () => ({ id: null, stack: 1 }),
    language: () => 'nl',
    appVersion: () => '0.6.7',
    now: () => NOW,
    error: () => undefined,
  });
  s.api['GET /plan/settings'] = () => {
    const read = readPlanSettings(s.settings.planSettings);
    return {
      defs: SETTING_DEFS,
      ...read,
      capStored: capacityStored(s.settings.planSettings),
      device: { minSocPct: 10, maxSocPct: 100 },
      solarAdvice: null,
      cold: null,
      ...batteryModelView(
        desk.modelNow() ?? s.settings[BATTERY_MODEL_KEY],
        read.values.capKwh
      ),
      support: { now: desk.view(), models: desk.models() },
    };
  };
  s.api['GET /ems/shadow'] = () => ({
    status: {
      steer: {
        mode: opts.mode ?? s.settings.emsMode ?? 'shadow',
        selfMode: 'self',
        live: {
          active: opts.mode === 'live',
          interlock: { ok: true, reasons: [] },
        },
      },
    },
    support: desk.view(),
  });
  // What the route does (api.ts), answered in the same turn.
  s.api['POST /battery/support'] = body => {
    let out: unknown = { ok: true };
    void desk.accept(body).then(r => (out = r));
    return body && (body as { subject?: string }).subject ? out : { ok: false };
  };
  return { s, desk, store };
}
const pick = (s: SettingsPage, id: string): void => {
  const sel = s.byId('psModel');
  sel.value = id;
  sel.fire('change');
};
const sup = (s: SettingsPage): string =>
  plain(s.byId('psModelSup').textContent);
const maybe = (s: SettingsPage, id: string): FakeEl | null =>
  s.page.document.querySelector(`#${id}`) as FakeEl | null;
const posts = (s: SettingsPage): number =>
  s.asked.filter(a => a === 'POST /battery/support').length;
const boxes = (s: SettingsPage): FakeEl[] =>
  s.page.document.querySelectorAll('.ask-box') as FakeEl[];
const tapLive = (s: SettingsPage): void => {
  const live = (
    s.page.document.querySelectorAll('input[name="emsMode"]') as FakeEl[]
  ).find(i => i.value === 'live')!;
  live.checked = true;
  live.fire('change');
};

describe('the model card', () => {
  it('a badge behind each model, and one for the choice', () => {
    const { s } = open({ batteryModel: 'S2400' });
    s.page.showTab(s.homey, 'settings');
    expect(
      s
        .byId('psModel')
        .querySelectorAll('option')
        .map(o => plain(o.textContent))
    ).toEqual([
      'Kies je model',
      'S2400 (getest)',
      'S2400 AC (niet getest)',
      'S4800 (niet getest)',
      'U6000 (niet getest)',
      'U6000 AC Pro (niet getest)',
      'U8000 AC (niet getest)',
      'Ander model of merk (niet getest)',
    ]);
    // The tested one: the word and (0.7.1) which one that was; no tick.
    expect(sup(s)).toMatch(/^getestGetest is de eerste uitvoering van de/);
    expect(sup(s)).toContain('6.31-1.20');
    expect(maybe(s, 'psModelRisk')).toBeNull();
    expect(s.byId('psModelSup').querySelector('.sup-tested')).not.toBeNull();
  });

  // 0.7.0: one question, "Is dit een S2400?"; no risk before "Nee".
  it('an install of before without a choice: is it the S2400?', () => {
    const { s, desk } = open({ planSettings: { capKwh: 7.2 } });
    s.page.showTab(s.homey, 'settings');
    expect(plain(s.byId('psModelAsk').textContent)).toContain(
      'Is dit een S2400?'
    );
    expect(sup(s)).toBe('');
    expect(maybe(s, 'psModelRisk')).toBeNull();
    expect(desk.view()!.ask).toBe(false);
    s.byId('psModelOk').fire('click');
    expect(sup(s)).toMatch(/^getestGetest is de eerste uitvoering/);
    expect(s.byId('psModelAsk').hidden).toBe(true);
  });

  it('another brand: not supported behind every choice', () => {
    const { s } = open({ batteryModel: 'other' }, { brand: 'lunergy' });
    s.page.showTab(s.homey, 'settings');
    expect(sup(s)).toContain('niet ondersteund');
    expect(sup(s)).toContain('Een accu van Lunergy wordt niet ondersteund');
    expect(sup(s)).toContain('AECC Battery');
    // 0.7.1: and when others may count on more.
    expect(sup(s)).toContain(
      'Andere merken op hetzelfde platform worden pas overwogen als deze app ' +
        'voor Sunpura zo goed mogelijk is afgesteld.'
    );
    expect(s.byId('psModelSup').querySelector('.sup-red')).not.toBeNull();
  });

  // 0.7.1: "Overig" when it was added, the S2400 chosen here later.
  it('another brand with the S2400 chosen: nowhere "getest"', () => {
    const { s } = open(
      { batteryModel: 'S2400' },
      { ...OWN, brand: 'other' },
      { kept: { model: 'S2400', brand: 'other' } }
    );
    s.page.showTab(s.homey, 'settings');
    const list = plain(s.byId('psModel').textContent);
    expect(list).toContain('S2400 (niet ondersteund)');
    expect(list).not.toContain('(getest)');
    expect(sup(s)).toContain('Een accu van een ander merk');
    expect(sup(s)).not.toMatch(/^getest/);
    expect(maybe(s, 'psModelRisk')).not.toBeNull();
  });

  // 0.7.1: the word goes with the firmware the app ran on.
  it('a S2400 with other firmware: not tested, with its tick', () => {
    const { s, desk } = open(
      { batteryModel: 'S2400' },
      { ...OWN, firmware: '1.4.9.10.1' }
    );
    s.page.showTab(s.homey, 'settings');
    expect(plain(s.byId('psModel').textContent)).toContain(
      'S2400 (niet getest)'
    );
    expect(sup(s)).toContain('Jouw accu meldt 1.4.9.10.1.');
    choose(s.byId('psModelRisk'), true);
    expect(said(s)).toBe(ps('risk_kept'));
    expect(desk.view()!.ask).toBe(false);
  });

  it('an untested model waits for its tick, then both are kept', () => {
    const { s, desk } = open({
      batteryModel: 'S2400',
      planSettings: { capKwh: 7.2 },
    });
    s.page.showTab(s.homey, 'settings');
    pick(s, 'S4800');
    expect(sup(s)).toContain('Een S4800 is niet getest met deze app');
    expect(said(s)).toBe(ps('risk_first'));
    expect(s.settings.batteryModel).toBe('S2400');
    expect(posts(s)).toBe(0);
    // A number of the sheet does not wait for that.
    typeIn(s.byId('ps-dischargeW'), '700');
    expect(s.settings.planSettings).toEqual({ capKwh: 7.2, dischargeW: 700 });
    expect(s.settings.batteryModel).toBe('S2400');
    expect(s.byId('psModel').value).toBe('S4800');
    choose(s.byId('psModelRisk'), true);
    expect(s.settings.batteryModel).toBe('S4800');
    expect(posts(s)).toBe(1);
    expect(said(s)).toBe('Model: S4800. Opgeslagen.');
    expect(desk.view()).toMatchObject({ name: 'Sunpura S4800', ask: false });
    // Drawn again (on a Homey the answer comes after the press): no tick
    // any more, but when it was set.
    s.page.loadPlanSettings(s.homey);
    expect(maybe(s, 'psModelRisk')).toBeNull();
    expect(sup(s)).toContain(
      'Je hebt dit geaccepteerd op 22-12-2026 (versie 0.6.7)'
    );
  });

  // A moment after a number is saved the sheet is read again. That drew the
  // stored model in the place of the one that waits, without a word: tapped
  // S2400 AC and its 2,4 kWh, and the list and the words under it were those
  // of the S2400 again. (0.7.2: a S2400 AC has modules too.)
  it('an untested model that waits survives a number saved beside it', () => {
    const { s } = open({
      batteryModel: 'S2400',
      planSettings: { capKwh: 7.2 },
    });
    s.page.showTab(s.homey, 'settings');
    pick(s, 'S2400AC');
    (s.byId('psModelBox').querySelector('button') as FakeEl).fire('click');
    expect(s.settings.planSettings).toEqual({ capKwh: 2.4 });
    for (let i = 0; i < 4; i++) s.timeouts();
    expect(s.byId('psModel').value).toBe('S2400AC');
    expect(sup(s)).toContain('Een S2400 AC is niet getest met deze app');
    expect(plain(s.byId('psModelBox').textContent)).toContain(
      'Bij een S2400 AC slaat elke module 2,4 kWh op'
    );
    expect(plain(s.byId('psCapNote').textContent)).toBe(
      'Gekozen: 2,4 kWh, dat is 1 module.'
    );
    // Its tick stores it, and then the sheet is read again after all.
    const asked = (): number =>
      s.asked.filter(a => a === 'GET /plan/settings').length;
    const before = asked();
    choose(s.byId('psModelRisk'), true);
    for (let i = 0; i < 4; i++) s.timeouts();
    expect(s.settings.batteryModel).toBe('S2400AC');
    expect(asked()).toBeGreaterThan(before);
    expect(s.byId('psModel').value).toBe('S2400AC');
    expect(maybe(s, 'psModelRisk')).toBeNull();
  });

  it('an answer that was on its way does not take the model back either', () => {
    const { s } = open({ batteryModel: 'S2400' });
    s.page.showTab(s.homey, 'settings');
    type Api = (
      m: string,
      path: string,
      b: unknown,
      done: (...a: unknown[]) => void
    ) => unknown;
    const homey = s.homey as { api: Api };
    const api = homey.api;
    let answer: (() => void) | null = null;
    homey.api = (m, path, b, done) =>
      api.call(homey, m, path, b, (...a) => {
        if (path === '/plan/settings') answer = () => done(...a);
        else done(...a);
      });
    // Changed on another device: the sheet will be drawn again.
    s.settings.planSettings = { dischargeW: 900 };
    s.page.loadPlanSettings(s.homey);
    pick(s, 'S4800');
    answer!();
    expect(s.byId('psModel').value).toBe('S4800');
    expect(sup(s)).toContain('Een S4800 is niet getest met deze app');
  });

  it('back to the model that was there: no tick needed', () => {
    const { s } = open({ batteryModel: 'S2400' });
    s.page.showTab(s.homey, 'settings');
    pick(s, 'S4800');
    pick(s, 'S2400');
    expect(said(s)).toBe('');
    expect(posts(s)).toBe(0);
    expect(s.asked).not.toContain('POST /page/change');
  });

  // 0.7.0
  it('left without the tick: the stored model is back, and that is said', () => {
    const { s } = open({ batteryModel: 'S2400' });
    s.page.showTab(s.homey, 'settings');
    pick(s, 'S4800');
    s.page.showTab(s.homey, 'overview');
    expect(said(s)).toBe(ps('risk_left'));
    expect(s.settings.batteryModel).toBe('S2400');
    s.page.showTab(s.homey, 'settings');
    expect(s.byId('psModel').value).toBe('S2400');
  });

  it('a model chosen before this version: other numbers save as before', () => {
    const { s, desk } = open({ batteryModel: 'S4800' });
    s.page.showTab(s.homey, 'settings');
    expect(maybe(s, 'psModelRisk')).not.toBeNull();
    typeIn(s.byId('ps-dischargeW'), '700');
    expect(s.settings.planSettings).toEqual({ dischargeW: 700 });
    expect(posts(s)).toBe(0);
    // And the tick alone is kept too.
    choose(s.byId('psModelRisk'), true);
    expect(said(s)).toBe(ps('risk_kept'));
    expect(posts(s)).toBe(1);
    expect(desk.view()!.ask).toBe(false);
  });

  // 0.7.0: Homey keeps the tick together with the model it is about.
  it('no other model can be chosen while the tick is on its way', () => {
    const { s } = open({ batteryModel: 'S2400' });
    s.page.showTab(s.homey, 'settings');
    pick(s, 'S4800');
    const homey = s.homey as {
      api: (m: string, u: string, b: unknown, done: () => void) => void;
    };
    const real = homey.api;
    let late = (): void => undefined;
    homey.api = (m, u, b, done) => {
      if (u !== '/battery/support') real(m, u, b, done);
      else late = () => real(m, u, b, done);
    };
    choose(s.byId('psModelRisk'), true);
    expect(s.byId('psModel').disabled).toBe(true);
    late();
    expect(s.byId('psModel').disabled).toBe(false);
    expect(s.settings.batteryModel).toBe('S4800');
  });

  it('a tick that is not kept is said, not "saved"', () => {
    const { s } = open({ batteryModel: 'S2400' });
    s.page.showTab(s.homey, 'settings');
    pick(s, 'S4800');
    s.api['POST /battery/support'] = () => ({ ok: false, error: 'changed' });
    choose(s.byId('psModelRisk'), true);
    expect(said(s)).toBe(ps('risk_changed'));
    expect(s.byId('psModelRisk').checked).toBe(false);
    expect(s.settings.batteryModel).toBe('S2400');
  });

  it('an answer without it (an older app): the card as it was', () => {
    const { s } = open({ batteryModel: 'S4800' });
    const before = s.api['GET /plan/settings']!;
    s.api['GET /plan/settings'] = b => ({
      ...(before(b) as object),
      support: undefined,
    });
    s.page.showTab(s.homey, 'settings');
    expect(sup(s)).toBe('');
    expect(plain(s.byId('psModel').textContent)).not.toContain('getest');
  });
});

describe('switching Live on', () => {
  it('a S2400: the question of before, nothing in it about testing', () => {
    const { s } = open({ batteryModel: 'S2400' }, undefined, { askOpen: true });
    s.page.showTab(s.homey, 'schedule');
    expect(plain(s.byId('steerStatus').textContent)).not.toContain('vinkje');
    tapLive(s);
    expect(maybe(s, 'askRisk')).toBeNull();
    expect(boxes(s)[0]!.querySelectorAll('p')).toHaveLength(1);
    boxes(s)[0]!.press(nl('settings.ask.yes_live'));
    expect(s.settings.emsMode).toBe('live');
    expect(posts(s)).toBe(0);
  });

  it('untested: what it means and a tick; yes only after it', () => {
    const { s, desk } = open({ batteryModel: 'S4800' }, undefined, {
      askOpen: true,
    });
    s.page.showTab(s.homey, 'schedule');
    expect(plain(s.byId('steerStatus').textContent)).toContain(
      'Live kan na één vinkje: de app vraagt het als je Live aanzet.' +
        'Een S4800 is niet getest met deze app.'
    );
    // 0.6.9: one answer, not "Live kan." and right after it "eerst een vinkje".
    expect(plain(s.byId('steerStatus').textContent)).not.toContain('Live kan.');
    tapLive(s);
    const box = boxes(s)[0]!;
    expect(plain(box.textContent)).toContain('Dit weten we niet');
    s.timeouts();
    const yes = box.querySelector('.ask-yes')!;
    expect(yes.disabled).toBe(true);
    yes.fire('click');
    expect(s.settings.emsMode).toBeUndefined();
    s.byId('askRisk').checked = true;
    s.byId('askRisk').fire('change');
    expect(yes.disabled).toBe(false);
    yes.fire('click');
    expect(posts(s)).toBe(1);
    expect(desk.view()!.ask).toBe(false);
    expect(s.settings.emsMode).toBe('live');
  });

  // 0.7.1: who set the tick when the battery was added switched Live
  // on without a word about it.
  it.each([
    [
      'another model',
      { batteryModel: 'S4800' },
      OWN,
      { model: 'S4800', risk: { subject: 'model:S4800', at: 'x' } },
      'Alleen de S2400 is echt getest met deze app. Een S4800 laten sturen doe je op eigen risico.',
    ],
    [
      'another brand',
      {},
      { ...OWN, brand: 'lunergy' },
      { model: 'other', risk: { subject: 'brand:lunergy', at: 'x' } },
      'Een accu van Lunergy laten sturen doe je op eigen risico. Andere merken op hetzelfde platform worden pas overwogen',
    ],
    [
      'other firmware',
      { batteryModel: 'S2400' },
      { ...OWN, firmware: '1.4.9.10.1' },
      {
        model: 'S2400',
        risk: { subject: 'model:S2400/firmware:1.4.9.10', at: 'x' },
      },
      'Jouw accu meldt 1.4.9.10.1: hem laten sturen doe je op eigen risico.',
    ],
  ])(
    'the tick was set before, %s: the question says it once more',
    (_name, settings, own, kept, words) => {
      const { s } = open(settings, own, { askOpen: true, kept });
      s.page.showTab(s.homey, 'schedule');
      tapLive(s);
      const box = boxes(s)[0]!;
      expect(plain(box.textContent)).toContain(words);
      expect(box.querySelectorAll('p')).toHaveLength(2);
      // No second tick: one answer is enough.
      expect(maybe(s, 'askRisk')).toBeNull();
      box.press(nl('settings.ask.yes_live'));
      expect(s.settings.emsMode).toBe('live');
      expect(posts(s)).toBe(0);
    }
  );

  it('the tick was not kept: Live stays off, and it says why', () => {
    const { s } = open({ batteryModel: 'S4800' }, undefined, { askOpen: true });
    s.page.showTab(s.homey, 'schedule');
    tapLive(s);
    s.byId('askRisk').checked = true;
    s.api['POST /battery/support'] = () => ({ ok: false, error: 'not_kept' });
    boxes(s)[0]!.press(nl('settings.ask.yes_live'));
    expect(s.settings.emsMode).toBeUndefined();
    // 0.6.9: right under the switch, and still there after the next look.
    s.timeouts();
    expect(s.byId('said-emsMode').hidden).toBe(false);
    expect(plain(s.byId('said-emsMode').textContent)).toContain(
      'Het vinkje is niet opgeslagen'
    );
  });
});

describe('Moet ik iets doen?', () => {
  const ref = [{ deviceId: 'a', capability: 'measure_power' }];
  const start = (mode: string) =>
    startSteps({
      batteries: 1,
      roles: { grid: ref, pv_ac: ref },
      planSaved: true,
      priceFormula: 'spot',
      groupSaved: true,
      mode,
      periods: [],
    });
  function card(settings: Record<string, unknown>, mode: string): string {
    const { s, desk } = open(settings);
    s.page.renderOverview(s.homey, {
      status: {
        steer: {
          mode,
          selfMode: 'self',
          live: {
            active: mode === 'live',
            interlock: { ok: true, reasons: [] },
          },
        },
      },
      start: start(mode),
      support: desk.view(),
    });
    return plain(s.byId('ovStartCard').textContent);
  }
  const ASK = 'Live blijft gewoon aan';

  it('in Live without the tick: the question, and that Live stays on', () => {
    const text = card({ batteryModel: 'S4800' }, 'live');
    expect(text).toContain(nl('settings.firststeps.title_todo'));
    expect(text).toContain('Een S4800 is niet getest met deze app. ' + ASK);
  });

  it('a S2400, or Shadow: no such line, no new step', () => {
    expect(card({ batteryModel: 'S2400' }, 'live')).not.toContain(ASK);
    expect(card({ planSettings: { capKwh: 7.2 } }, 'live')).not.toContain(ASK);
    expect(card({ batteryModel: 'S4800' }, 'shadow')).not.toContain(ASK);
  });
});

describe('Hulp, Systeem and the help', () => {
  function system(settings: Record<string, unknown>, own?: object): string {
    const { s, desk } = open(settings, own as Record<string, unknown>);
    s.page.renderSupport(s.homey, desk.list());
    return plain(s.byId('sysSupport').textContent);
  }

  it('says the status of the battery and why', () => {
    expect(system({ batteryModel: 'S2400' })).toBe(
      'Getest met deze app?Sunpura S2400 getest' +
        nl('settings.data.support_ok') +
        ' ' +
        supportView(listedSupport('sunpura', 'S2400'), null, 'nl').note
    );
    // Worked out, not chosen: it says so.
    expect(system({ planSettings: { capKwh: 7.2 } })).toContain(
      nl('settings.data.support_cap')
    );
    const s4800 = system({ batteryModel: 'S4800' });
    expect(s4800).toContain('Sunpura S4800 niet getest');
    // Said once; only another reason than the model gets its own line.
    expect(s4800).not.toContain('Een S4800 is niet getest');
    expect(system({ batteryModel: 'other' })).toContain(
      'De app weet niet welk model accu dit is.'
    );
    expect(s4800).toContain(nl('settings.data.support_ask'));
    expect(s4800).toContain(nl('settings.data.support_report'));
    const other = system({}, { brand: 'lunergy' });
    expect(other).toContain('Lunergy niet ondersteund');
    expect(other).not.toContain(nl('settings.data.support_report'));
  });

  it('nothing from an app that does not say it', () => {
    const { s } = open({});
    s.page.renderSupport(s.homey, undefined);
    expect(s.byId('sysSupport').textContent).toBe('');
  });

  it('a card in the help, in both languages', () => {
    const { s } = open({});
    s.page.showTab(s.homey, 'help');
    const text = plain(s.byId('helpBody').textContent);
    for (const k of ['title', '1', '2', '3', '4', '5']) {
      expect(text).toContain(plain(nl('settings.help.support_' + k)));
      const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
        settings: { help: Record<string, string> };
      };
      expect(en.settings.help['support_' + k]).toBeTruthy();
    }
  });
});
