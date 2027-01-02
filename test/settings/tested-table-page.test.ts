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
import { SupportDesk } from '../../lib/homey/support-desk';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.9 (scout-contra 1): "getest" on tab Instellingen and "niet getest" on
 * tab Systeem for one and the same battery. The support desk is the one
 * source: per case the badge of both tabs and whether Live asks for the tick,
 * from the real desk and the real page. And "Live kan" says that tick itself.
 */

const plain = (s: string): string => s.replace(/\u00a0/g, ' ');

interface Case {
  own?: Record<string, unknown>;
  settings?: Record<string, unknown>;
  tick?: boolean;
  /** Paired batteries; more than one: which one is used is not known. */
  n?: number;
  /** The badge on tab Instellingen; null = none. */
  page: 'getest' | 'niet getest' | null;
  /** The badges on tab Systeem, one per battery. */
  system: string[];
  asks: boolean;
}
/** The battery of the owner, with the firmware the app ran on (0.7.1). */
const OWN = { brand: 'sunpura', model: 'GTSW0000', firmware: '1.4.9.9.9.3.8' };
const cap = (capKwh: number) => ({ planSettings: { capKwh } });
const YES = 'getest';
const NO = 'niet getest';
const CASES: Record<string, Case> = {
  'S2400 chosen': {
    settings: { batteryModel: 'S2400' },
    page: YES,
    system: [YES],
    asks: false,
  },
  'S4800, no tick': {
    settings: { batteryModel: 'S4800' },
    page: NO,
    system: [NO],
    asks: true,
  },
  'S4800 with the tick': {
    settings: { batteryModel: 'S4800' },
    tick: true,
    page: NO,
    system: [NO],
    asks: false,
  },
  'no model, nothing saved': { page: NO, system: [NO], asks: true },
  'no model, 7.2 kWh': {
    settings: cap(7.2),
    page: YES,
    system: [YES],
    asks: false,
  },
  'no model, 2.4 kWh': {
    settings: cap(2.4),
    page: NO,
    system: [NO],
    asks: true,
  },
  'no model, 4.8 kWh': {
    settings: cap(4.8),
    page: NO,
    system: [NO],
    asks: true,
  },
  'no model, 9.6 kWh': {
    settings: cap(9.6),
    page: NO,
    system: [NO],
    asks: true,
  },
  'brand never filled in, 7.2 kWh': {
    own: { brand: 'other', model: 'GTSW0000' },
    settings: cap(7.2),
    page: NO,
    system: [NO],
    asks: true,
  },
  'the device says S4800, 9.6 kWh': {
    own: { brand: 'sunpura', model: 'S4800' },
    settings: cap(9.6),
    page: NO,
    system: [NO],
    asks: true,
  },
  // 0.7.1: was "getest" until 0.7.0.
  'S2400, firmware not read yet': {
    own: { brand: 'sunpura' },
    settings: { batteryModel: 'S2400' },
    page: NO,
    system: [NO],
    asks: true,
  },
  'S2400, newer firmware that starts the same': {
    own: { ...OWN, firmware: '1.4.9.9.9.4.0' },
    settings: { batteryModel: 'S2400' },
    page: NO,
    system: [NO],
    asks: true,
  },
  'S2400, other firmware': {
    own: { brand: 'sunpura', model: 'GTSW0000', firmware: '2.7.9.9.9.3.8' },
    settings: { batteryModel: 'S2400' },
    page: NO,
    system: [NO],
    asks: true,
  },
  'no battery, 7.2 kWh': {
    n: 0,
    settings: cap(7.2),
    page: null,
    system: [],
    asks: false,
  },
  'two batteries, unclear which is used': {
    n: 2,
    settings: cap(7.2),
    page: null,
    system: [NO, NO],
    asks: true,
  },
};

async function open(c: Case, mode = 'shadow') {
  const s = openSettings({ nested: true });
  Object.assign(s.settings, c.settings);
  const own = c.own ?? OWN;
  const stores = Array.from(
    { length: c.n ?? 1 },
    () => ({}) as Record<string, unknown>
  );
  const get = (k: string): unknown => s.settings[k] ?? null;
  const desk = new SupportDesk({
    settings: () => ({ get }),
    devices: () =>
      stores.map((store, i) => ({
        getName: () => `Accu ${i}`,
        getData: () => ({ id: String(i) }),
        getSettings: () => own,
        getStoreValue: k => store[k] ?? null,
        setStoreValue: async (k, v) => void (store[k] = v),
      })),
    inUse: () => ({ id: null, stack: 1 }),
    language: () => 'nl',
    appVersion: () => '0.6.9',
    now: () => Date.UTC(2026, 11, 23),
    error: () => undefined,
  });
  if (c.tick) {
    const r = await desk.accept({
      accept: true,
      subject: desk.view()!.subject,
    });
    expect(r.ok).toBe(true);
  }
  // As getPlanSettings in api.ts.
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    capStored: capacityStored(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    ...batteryModelView(
      desk.modelNow() ?? s.settings[BATTERY_MODEL_KEY],
      desk.capKwh()
    ),
    support: { now: desk.view(), models: desk.models() },
    mode,
  });
  s.api['GET /ems/shadow'] = () => ({
    mode,
    status: {
      lastRunAt: 1,
      steer: {
        mode,
        selfMode: 'self',
        live: { active: mode === 'live', interlock: { ok: true, reasons: [] } },
      },
    },
    support: desk.view(),
  });
  // What the route does (api.ts), answered in the same turn.
  s.api['POST /battery/support'] = body => {
    void desk.accept(body);
    return { ok: true };
  };
  return { s, desk };
}
const badges = (el: FakeEl): string[] =>
  el.querySelectorAll('.sup-badge').map(b => b.textContent);
const steer = (s: SettingsPage): string => {
  s.page.showTab(s.homey, 'schedule');
  return plain(s.byId('steerStatus').textContent);
};
const system = (s: SettingsPage, desk: SupportDesk, mode: string): string => {
  s.page.renderSupport(s.homey, desk.list(), mode);
  return plain(s.byId('sysSupport').textContent);
};

describe('tested or not: one answer on every tab', () => {
  for (const [name, c] of Object.entries(CASES)) {
    it(name, async () => {
      const { s, desk } = await open(c);
      s.page.showTab(s.homey, 'settings');
      // 0.7.0: nobody chose: first the question, without a badge or a risk;
      // "Nee" shows the list with what the app knows of the battery now.
      const asks = !s.byId('psModelAsk').hidden;
      if (asks) {
        expect(badges(s.byId('tab-settings'))).toEqual([]);
        expect(s.byId('psModelSup').textContent).toBe('');
        s.byId('psModelNo').fire('click');
      }
      // Not the model the app thought of: then "getest" is about another one.
      const badge = asks && c.page === YES ? null : c.page;
      expect(badges(s.byId('psModelSup'))).toEqual(badge ? [badge] : []);
      system(s, desk, 'shadow');
      expect(badges(s.byId('sysSupport'))).toEqual(c.system);
      expect(desk.liveRefusal() !== null).toBe(c.asks);
      // The tick stands on tab Instellingen when Live asks for it there.
      const tick = s
        .byId('psModelSup')
        .all()
        .some(x => x.id === 'psModelRisk');
      expect(tick).toBe(c.asks && c.page !== null);
      // "Live kan." only when nothing is asked first.
      const text = steer(s);
      if ((c.n ?? 1) === 1) expect(text.startsWith('Live kan. ')).toBe(!c.asks);
    });
  }

  it('the tick after "Nee" is about what the app knows, and is taken', async () => {
    const { s, desk } = await open(CASES['no model, 4.8 kWh']!);
    s.page.showTab(s.homey, 'settings');
    expect(plain(s.byId('psModelGuess').textContent)).toContain('S2400');
    s.byId('psModelNo').fire('click');
    s.byId('psModelRisk').checked = true;
    s.byId('psModelRisk').fire('change');
    await Promise.resolve();
    expect(desk.liveRefusal()).toBeNull();
    expect(desk.view()!.accepted).toBeTruthy();
    expect(s.settings[BATTERY_MODEL_KEY]).toBeUndefined();
  });

  it('"Ja" makes it the choice: getest, also bij Hulp, Systeem', async () => {
    const { s, desk } = await open(CASES['no model, 4.8 kWh']!);
    s.page.showTab(s.homey, 'settings');
    s.byId('psModelOk').fire('click');
    expect(badges(s.byId('psModelSup'))).toEqual(['getest']);
    expect(s.settings[BATTERY_MODEL_KEY]).toBe('S2400');
    system(s, desk, 'shadow');
    expect(badges(s.byId('sysSupport'))).toEqual(['getest']);
  });
});

describe('the words around the tick', () => {
  it('Schaduw: what Live asks, the same on three tabs', async () => {
    const { s, desk } = await open(CASES['S4800, no tick']!);
    s.page.showTab(s.homey, 'settings');
    expect(plain(s.byId('psModelSup').textContent)).toContain(
      'Je kunt het ook zetten als je Live aanzet.'
    );
    expect(system(s, desk, 'shadow')).toContain(
      'De app vraagt het als je Live aanzet.'
    );
    const text = steer(s);
    expect(text).toContain(
      'Live kan na één vinkje: de app vraagt het als je Live aanzet.'
    );
    expect(text).not.toContain('Live kan. ');
  });

  it('Live is on already: it simply stays on, on all of them', async () => {
    const { s, desk } = await open(CASES['S4800, no tick']!, 'live');
    s.page.showTab(s.homey, 'settings');
    const all = [
      plain(s.byId('psModelSup').textContent),
      system(s, desk, 'live'),
      nl('settings.firststeps.att_support'),
    ];
    for (const text of all) {
      expect(text).toContain('Live blijft gewoon aan.');
      expect(text).not.toContain('als je Live aanzet');
    }
  });

  it('model unknown: first the way without a tick', async () => {
    // 0.7.2: in one line: "geen vinkje nodig" stood right above "kan na één
    // vinkje".
    const { s } = await open(CASES['no model, nothing saved']!);
    expect(steer(s)).toMatch(
      /^Kies eerst je model bij Instellen, Accu\. Is jouw accu niet met deze app getest, dan vraagt de app één keer of je Live op eigen risico wilt gebruiken\./
    );
    expect(steer(s)).not.toContain(plain(nl('settings.steer.lock_ok_ask')));
  });

  it('before the first plan: not known yet, in place of nothing', () => {
    const s = openSettings({ nested: true });
    const draw = (mode: string, lock: object): string => {
      s.page.renderSteer(s.homey, {
        lastRunAt: null,
        steer: { mode, selfMode: 'self', live: { interlock: lock } },
      });
      return plain(s.byId('steerStatus').textContent);
    };
    // What the app says before its first look (live.ts).
    const none = { ok: false, reasons: [] };
    expect(draw('shadow', none)).toContain(
      'Of Live kan, weet de app na het eerste plan.'
    );
    // On Uit no plan comes: it does not promise one.
    expect(draw('off', none)).toContain('Kies eerst Schaduw.');
    expect(draw('live', none)).not.toContain('Of Live kan');
    const why = draw('shadow', { ok: false, reasons: ['x'] });
    expect(why).toContain('Live kan nu niet: x');
    expect(why).not.toContain('Of Live kan');
  });
});
