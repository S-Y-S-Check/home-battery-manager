import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_NAME } from '../../lib/app-name';
import { readApplianceSettings } from '../../lib/ems/appliances';
import { AwayRun } from '../../lib/ems/away-run';
import { batteryModelView } from '../../lib/ems/battery-models';
import {
  FEED_IN_CHECKED,
  FEED_IN_PRESETS,
  readFeedIn,
} from '../../lib/ems/feed-in';
import { readGroupSettings } from '../../lib/ems/group-guard';
import { readLampSettings } from '../../lib/ems/lamps';
import { DEFAULT_NOTIFY, readNotify } from '../../lib/ems/messages';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import { PROFILE_WAIT_MESSAGE } from '../../lib/ems/profile-wait';
import { tradeView } from '../../lib/ems/trade';
import { startSteps } from '../../lib/view/start-steps';
import {
  nl,
  openSettings,
  today,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * P20 (P8, first use): the whole page for a new user on the first
 * afternoon, the case `?case=new` of the fake Homey (tools/fake-homey,
 * data-new.cjs): the plan run waits for the first full day (profile_wait)
 * with the Insights catch-up running; no prices; no roof planes; no extra
 * battery meter; the devices not ready; "Begin hier" with two of its steps
 * done. Every tab is drawn: none stays blank, nothing is red (there is no
 * real fault), and every "not set up" state has its jump to the tab where
 * it is done.
 */

// Tue 15-12-2026 19:05 local; the app started at 14:05 (20 quarters).
const NOW = new Date(2026, 11, 15, 19, 5).getTime();
const FIRST = new Date(2026, 11, 17, 0, 6).getTime();
const MIN = 60_000;
const ZONE = 'Europe/Amsterdam';

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const fill = (text: string, map: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (_, k: string) => String(map[k]));

const ROLES_NOW = { grid: [{ deviceId: 'p1', capability: 'measure_power' }] };

/** GET /ems/shadow of a new user (api.ts getEmsShadow, shadow.ts status). */
function shadowAnswer(): object {
  return {
    status: {
      enabled: true,
      lastRunAt: NOW - 4 * MIN,
      lastError: PROFILE_WAIT_MESSAGE,
      errorCode: 'profile_wait',
      wait: {
        code: 'profile_wait',
        firstPlanMs: FIRST,
        dayEndMs: FIRST - 6 * MIN,
        quartersToday: 20,
        need: 90,
        backfill: { state: 'running', done: 3, total: 12 },
      },
      notes: [],
      last: null,
      plan: null,
      sources: { price: null, battery: 'S2400', batteryId: 'bat' },
      routes: null,
      prices: null,
      meters: { at: NOW - 30_000, p1W: 420, socketW: 0 },
      steer: {
        mode: 'shadow',
        selfMode: 'self',
        noOtherEms: false,
        live: { interlock: { ok: false, reasons: [] } },
      },
      paper: null,
      reasons: null,
      today: null,
    },
    solar: {
      location: { source: 'homey', lat: 52.1, lon: 5.18 },
      weather: {
        days: [
          { date: '2026-12-15', code: 3, tMin: 3.8, tMax: 7.9, cloud: 82 },
          { date: '2026-12-16', code: 61, tMin: 3.5, tMax: 7.6, cloud: 92 },
        ],
        hours: [],
      },
      planes: [],
      notes: ['geen dakvlakken ingevuld (Instellen, Meters en zon)'],
      lastRunAt: NOW - 3 * MIN,
      lastError: null,
      forecastAt: null,
      models: [],
      weights: null,
      backtest: null,
      planesSet: 0,
      fetch: null,
    },
    perfect: null,
    symbols: { priceDays: [] },
    report: {
      compare: [],
      forecast: [],
      evaluation: [],
      paper: [],
      periods: [],
      steerOf: {},
      costPeriods: { week: [], month: [], year: [] },
      recent: { d7: null, d14: null },
      year: null,
    },
    today: [],
    sun: [],
    start: startSteps({
      batteries: 1,
      roles: ROLES_NOW,
      planSaved: false,
      priceFormula: null,
      pricesRead: false,
      planesSet: 0,
      profileWait: true,
      groupSaved: false,
      mode: 'shadow',
      periods: [],
    }),
    groupCap: null,
  };
}

/** The recorder five hours after the start, the Insights catch-up busy. */
function recorderAnswer(): object {
  const t0 = NOW - 5 * 60 * MIN;
  return {
    balance: [],
    startedAt: t0,
    storage: {
      layer: 1,
      kind: 'sqlite',
      location: 'db.sqlite',
      journalMode: 'wal',
      attempts: [],
      error: null,
      stats: { bytes: 2_100_000, walBytes: 400_000, tables: {} },
      statsAt: NOW - MIN,
    },
    recorder: {
      enabled: true,
      selectedSignals: 40,
      selectedDevices: 6,
      lastMinute: {
        ts: Math.floor((NOW - MIN) / 1000),
        ok: 6,
        failed: 0,
        written: 12,
        durationMs: 120,
      },
      skipped: 0,
      rowsWritten: 3100,
      errors: [],
    },
    summary: {
      quarterNext: Math.floor(NOW / 1000) + 600,
      hourNext: Math.floor(NOW / 1000) + 3300,
      dayNext: Math.floor(NOW / 1000) + 17_700,
      lastError: null,
    },
    retentionDays: 30,
    growth: {
      hours: 5,
      bytesAtStart: 0,
      bytesNow: 2_100_000,
      measuredMbPerDay: 10.1,
      rowsPerHour: 620,
      walBytes: 400_000,
      rowsAdded: 3100,
      bytesPerRow: 68,
      estimateMbPerDay: 12,
    },
    memory: {
      source: 'heapStatistics',
      rssMb: null,
      heapUsedMb: 15.1,
      heapTotalMb: 19.8,
      externalMb: 3.2,
      maxRssMb: 98.4,
    },
    webApi: {
      ok: true,
      error: null,
      devices: 24,
      localUrl: null,
      checkedAt: t0,
    },
    lastValues: [],
    events: [],
    backfill: {
      state: 'running',
      startsAt: null,
      total: 12,
      done: 3,
      noLog: 0,
      noLogNames: [],
      failed: 0,
      rows: 1840,
      requests: 3,
      current: 'P1 meter · Power',
      startedAt: NOW - 12 * MIN,
      finishedAt: null,
      lastError: null,
      problem: null,
      fromReplaced: 0,
    },
    estimate: null,
    memSteps: [],
    memLine: null,
  };
}

/** The page of a new user, every question of the page answered. */
function newUser(): SettingsPage {
  const s = openSettings({ nowMs: NOW, nested: true });
  s.settings.recSelection = { devices: {} };
  s.api['GET /ems/shadow'] = shadowAnswer;
  s.api['GET /ems/now'] = () => ({
    at: NOW - 20_000,
    socPct: 52,
    batteryW: 0,
    p1W: 420,
    socketW: 0,
    pvAcW: 0,
    pvDcW: 0,
    houseW: 420,
  });
  s.api['GET /recorder/status'] = recorderAnswer;
  // 0.6.4: no meter with a task yet.
  s.api['POST /devices/replace/check'] = () => ({ ok: true, meters: [] });
  s.api['GET /appliances'] = () => ({
    ready: false,
    planned: [],
    views: [],
    settings: readApplianceSettings(undefined),
    unrecorded: [],
    hidden: [],
    groupPlugs: [],
    groupShared: false,
    stale: [],
    plugHints: [],
    usage: null,
    today: null,
    peaks: null,
    peakNames: [],
    lamps: null,
    lampSettings: readLampSettings(undefined),
    profile: null,
    holidays: [],
  });
  s.api['GET /group'] = () => ({
    settings: readGroupSettings(s.settings.emsGroup),
    trade: tradeView(readPlanSettings(s.settings.planSettings).values, false),
    plugs: [],
    view: null,
  });
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    solarAdvice: null,
    cold: null,
    tune: null,
    ...batteryModelView(
      s.settings.batteryModel,
      readPlanSettings(s.settings.planSettings).values.capKwh
    ),
  });
  s.api['GET /roles'] = () => ({
    current: ROLES_NOW,
    suggested: {},
    history: [],
    batteries: [{ id: 'bat', name: 'S2400' }],
    candidates: {
      grid: [
        {
          deviceId: 'p1',
          capability: 'measure_power',
          name: 'P1 meter',
          value: 420,
          units: 'W',
          mirror: false,
        },
      ],
    },
    meters: {},
    grid: null,
  });
  s.api['GET /feedin'] = () => ({
    presets: FEED_IN_PRESETS,
    checked: FEED_IN_CHECKED,
    unclear: [],
    choice: readFeedIn(s.settings.feedIn),
    rule: null,
    end: '2027-01-01',
    status: null,
  });
  s.api['GET /messages'] = () => ({
    settings: readNotify(s.settings.notifySettings),
    defaults: DEFAULT_NOTIFY,
    recent: [
      {
        ts: Math.floor((NOW - 5 * 60 * MIN) / 1000),
        text: `start (tijdlijn): ${APP_NAME.nl} is gestart.`,
      },
    ],
    advice: [],
  });
  s.api['GET /recorder/devices'] = () => [
    {
      id: 'p1',
      name: 'P1 meter',
      zone: 'Home > Hall',
      className: 'sensor',
      available: true,
      useful: true,
      capabilities: [
        {
          id: 'measure_power',
          title: 'Power',
          type: 'number',
          kind: 'gauge',
          units: 'W',
          value: 420,
          suggested: true,
          useful: true,
          use: 'house',
        },
      ],
    },
  ];
  s.api['GET /recorder/orphans'] = () => [];
  s.api['GET /report/list/all'] = () => ({
    ok: true,
    first: null,
    last: null,
    todo: 0,
    weeks: [],
    months: [],
    years: [],
  });
  s.api['GET /widgets/examples/light'] = () => ({ theme: 'light', list: [] });
  s.api['GET /batteries'] = () => ({
    ok: true,
    stackMax: 3,
    base: { capKwh: 7.2, chargeW: 2400, dischargeW: 800 },
    fields: {
      capKwh: { min: 0.5, max: 100 },
      chargeW: { min: 100, max: 20000 },
      dischargeW: { min: 100, max: 20000 },
    },
    list: [
      {
        id: 'bat',
        name: 'S2400',
        use: true,
        stack: 1,
        capKwh: null,
        chargeW: null,
        dischargeW: null,
        available: true,
        socPct: 52,
      },
    ],
    view: null,
    live: { ok: true, why: null },
  });
  s.api['GET /away'] = () =>
    new AwayRun(() => undefined).details({
      raw: s.settings.emsAway ?? null,
      nowMs: NOW,
      zone: ZONE,
      lang: 'nl',
    });
  return s;
}

const TABS = [
  'overview',
  'plan',
  'sun',
  'prices',
  'battery',
  'appliances',
  'report',
  'schedule',
  'settings',
  'sources',
  'notify',
  'record',
  'system',
  'help',
] as const;
type Tab = (typeof TABS)[number];

/**
 * The boxes the page fills with what the app answered, per tab: each
 * must have content (the static titles alone are a blank tab).
 */
const FILLED: Record<Tab, string[]> = {
  overview: ['overview'],
  plan: ['shadow'],
  sun: ['solar', 'weather'],
  prices: ['prices', 'costs', 'steering', 'perfect'],
  battery: ['battEff', 'balance'],
  appliances: ['applAdvice', 'usageBase', 'usageUse', 'usageProfile'],
  // 0.6.2: no day worked out yet: the wait and the ticks, no choice.
  report: ['repMsg', 'repTicks'],
  schedule: ['steerStatus', 'schBlocks', 'grpStatus'],
  settings: ['psGroups'],
  sources: ['srcCan', 'srcRoles', 'srcPlanes'],
  notify: ['ntRecent', 'ntKinds'],
  record: ['recDevices'],
  system: ['sysOk', 'database'],
  help: ['helpBody'],
};

/** Each tab opened in turn, with what it drew. */
function allTabs(): { s: SettingsPage; drawn: Map<Tab, FakeEl> } {
  const s = newUser();
  const drawn = new Map<Tab, FakeEl>();
  for (const tab of TABS) {
    s.page.showTab(s.homey, tab);
    drawn.set(tab, s.byId('tab-' + tab));
  }
  return { s, drawn };
}

/** Red lines that show (an empty, hidden error line is not one). */
const red = (box: FakeEl): FakeEl[] =>
  box
    .all()
    .filter(
      x =>
        /\b(bad|err)\b/.test(x.className) &&
        !x.hidden &&
        read(x.textContent).trim() !== ''
    );

describe('a new user: every tab drawn (P8)', () => {
  it('every question of the page has an answer', () => {
    const { s } = allTabs();
    const asked = [...new Set(s.asked)];
    expect(asked.filter(q => !s.api[q])).toEqual([]);
    expect(asked).toEqual(
      expect.arrayContaining([
        'GET /ems/shadow',
        'GET /recorder/status',
        'GET /appliances',
        'GET /plan/settings',
        'GET /roles',
      ])
    );
  });

  it.each(TABS)('tab %s is not blank', tab => {
    const s = newUser();
    s.page.showTab(s.homey, tab);
    for (const id of FILLED[tab]) {
      const box = s.byId(id);
      expect(
        read(box.textContent).trim().length,
        `${tab}: #${id} is empty`
      ).toBeGreaterThan(0);
    }
  });

  it('nothing is red: the first day is a wait, not a fault', () => {
    const { drawn } = allTabs();
    for (const [tab, box] of drawn) {
      expect(
        red(box).map(x => read(x.textContent)),
        `red on tab ${tab}`
      ).toEqual([]);
    }
  });

  it('the Dutch text of the plan run is not shown', () => {
    const { drawn } = allTabs();
    for (const [tab, box] of drawn) {
      expect(read(box.textContent), tab).not.toContain(PROFILE_WAIT_MESSAGE);
    }
  });

  it('every "not set up" has its jump to the tab where it is done', () => {
    const { drawn } = allTabs();
    let setups = 0;
    for (const [tab, box] of drawn) {
      for (const es of box.querySelectorAll('[data-empty="setup"]')) {
        setups++;
        const go = es
          .querySelectorAll('button')
          .filter(b => b.attrs['data-go']);
        expect(go.length, `${tab}: ${read(es.textContent)}`).toBe(1);
      }
      for (const fold of box.querySelectorAll('details[data-unset]')) {
        expect(fold.open, `${tab}: ${fold.attrs['data-unset']}`).toBe(false);
      }
    }
    // Sun (no roof planes), Balans and Rendement (no battery meter).
    expect(setups).toBeGreaterThanOrEqual(3);
  });
});

describe('a new user: what each tab says (P8)', () => {
  const when = 'do 17-12 00:06';

  it('Overzicht: “Begin hier” with "Eerste plan" open to do, two steps done', () => {
    const { drawn } = allTabs();
    const box = drawn.get('overview')!;
    const steps = box.querySelectorAll('.ux1-step');
    expect(steps.map(x => x.attrs['data-step'])).toEqual([
      'battery',
      'sources',
      'numbers',
      'price',
      'planes',
      'group',
      'firstplan',
      'shadow',
    ]);
    expect(steps.filter(x => x.className.includes('ux1-done'))).toHaveLength(2);
    const first = steps.find(x => x.attrs['data-step'] === 'firstplan')!;
    expect(read(first.textContent)).toContain(
      fill(nl('settings.firstuse.wait'), { when })
    );
    // 0.7.0: in its step, and in sight where the plan will come; no more.
    expect(
      box.querySelector('#ovStartCard')!.querySelectorAll('.fu-wait')
    ).toHaveLength(1);
    expect(box.querySelectorAll('.fu-wait')).toHaveLength(2);
  });

  it('"Je hoeft niets te doen" nowhere while steps ask something', () => {
    // "Begin hier" had five open steps, and twice under it "Je hoeft niets te
    // doen": of the first plan, and of the days that it watches.
    const { drawn } = allTabs();
    for (const tab of ['overview', 'plan'] as const) {
      const text = read(drawn.get(tab)!.textContent);
      expect(text, tab).not.toContain('Je hoeft niets te doen');
      expect(text, tab).toContain('Dat gaat vanzelf.');
    }
  });

  it('Plan: the calm wait with its time, today and the Insights catch-up', () => {
    const { drawn } = allTabs();
    const box = drawn.get('plan')!;
    const wait = box.querySelector('.fu-wait')!;
    expect(wait.attrs['data-empty']).toBe('learn');
    const text = read(wait.textContent);
    expect(text).toContain(fill(nl('settings.firstuse.wait'), { when }));
    expect(text).toContain(
      fill(nl('settings.firstuse.wait_today'), { n: 20, need: 90 })
    );
    expect(text).toContain(
      fill(nl('settings.firstuse.backfill'), { done: 3, total: 12 })
    );
  });

  it('Zon en weer: folded “niet ingesteld” with the jump to Bronnen; the weather stays', () => {
    const { s, drawn } = allTabs();
    const box = drawn.get('sun')!;
    const fold = box.querySelector('details[data-unset="sun"]')!;
    expect(
      fold.querySelectorAll('button').map(b => b.attrs['data-go'])
    ).toEqual(['sources']);
    expect(read(s.byId('weather').textContent).trim()).not.toBe('');
  });

  it('Accu: Balans and Rendement folded with the jump to Bronnen', () => {
    const { drawn } = allTabs();
    const box = drawn.get('battery')!;
    const keys = box
      .querySelectorAll('details[data-unset]')
      .map(d => d.attrs['data-unset']);
    expect(keys).toEqual(expect.arrayContaining(['balance', 'eff']));
    for (const d of box.querySelectorAll('details[data-unset]')) {
      expect(d.querySelectorAll('button').map(b => b.attrs['data-go'])).toEqual(
        ['sources']
      );
    }
  });

  it('Apparaten: the one shared line with the time of the first plan', () => {
    const { drawn } = allTabs();
    const box = drawn.get('appliances')!;
    expect(read(box.textContent)).toContain(
      fill(nl('settings.firstuse.not_yet'), { when })
    );
  });

  it('Overzicht: "Nu" from the reading, without the plan (and no "plan van")', () => {
    const s = newUser();
    s.page.showTab(s.homey, 'overview');
    const card = s.byId('ovNowCard');
    expect(card.hidden).toBeFalsy();
    expect(read(card.textContent)).toContain('52 %');
    const text = read(s.byId('ovAllNow').textContent);
    expect(text).toContain(nl('settings.overview.house'));
    expect(text).toContain('420 W');
    // Nothing of a plan: no line of the app, no = or ≠.
    expect(card.querySelector('.ux1-now-plan')).toBeNull();
    expect(card.querySelector('.nw-sign')).toBeNull();
    expect(read(today(s).textContent)).not.toContain(
      nl('settings.overview.updated')
    );
  });

  it('Plan: no "Dit plan wordt nu niet uitgevoerd" without a plan', () => {
    const s = newUser();
    s.page.showTab(s.homey, 'plan');
    expect(s.byId('planMode').querySelector('.ux4-note')).toBeNull();
  });

  it('Apparaten: the shared line in the use cards, no period buttons', () => {
    const s = newUser();
    // The status (the wait) comes with tab Overzicht, the first tab.
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'appliances');
    const line = fill(nl('settings.firstuse.not_yet'), { when });
    for (const id of ['usageBase', 'usageUse', 'usageProfile']) {
      const box = s.byId(id);
      expect(read(box.textContent), id).toContain(line);
      expect(read(box.textContent), id).not.toContain(
        nl('settings.usage.prof_none')
      );
    }
    expect(s.byId('usageUse').querySelector('.seg')).toBeNull();
  });

  it('Prijzen en kosten: no buttons above "nog geen dag"', () => {
    const s = newUser();
    s.page.showTab(s.homey, 'prices');
    expect(s.byId('costs').querySelector('.seg')).toBeNull();
  });

  it('Prijzen en kosten: says that no prices came', () => {
    const { drawn } = allTabs();
    expect(read(drawn.get('prices')!.textContent)).toContain(
      nl('settings.prices.none')
    );
  });

  it('Systeem: the Insights catch-up as it runs', () => {
    const { drawn } = allTabs();
    expect(read(drawn.get('system')!.textContent)).toContain(
      nl('settings.db.bf_running')
    );
  });

  it('Systeem: sizes with a Dutch decimal comma (P20)', () => {
    const { drawn } = allTabs();
    const text = read(drawn.get('system')!.textContent);
    expect(text).toContain('2,10 MB (WAL 0,40 MB)');
    expect(text).toContain('10,1 MB/');
    expect(text).not.toMatch(/\d\.\d+ MB/);
  });
});

describe('a new user in English (P8)', () => {
  /** Every text from locales/en.json. */
  function english(s: SettingsPage): void {
    const all = JSON.parse(
      readFileSync(path.join(__dirname, '../../locales/en.json'), 'utf8')
    ) as unknown;
    (s.homey as { __: (key: string) => string }).__ = key => {
      const v = key
        .split('.')
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], all);
      if (typeof v !== 'string') throw new Error(`no English text for ${key}`);
      return v;
    };
  }

  it('Overzicht, Plan, Zon, Prijzen, Accu, Apparaten: no Dutch of the app', () => {
    const s = newUser();
    english(s);
    for (const tab of [
      'overview',
      'plan',
      'sun',
      'prices',
      'battery',
      'appliances',
    ] as const) {
      s.page.showTab(s.homey, tab);
      // What the page drew from the app's answer (the static texts were
      // filled in Dutch when the page opened, before this switch).
      for (const id of FILLED[tab]) {
        const box = s.byId(id);
        // The raw text of the app only under "Technical".
        const tech = box
          .querySelectorAll('.es-tech')
          .map(x => read(x.textContent))
          .join('');
        const outside = read(box.textContent).replace(tech, '');
        for (const dutch of [
          'dakvlakken',
          'volledige dag',
          'Nog geen',
          'leert',
          'niet ingesteld',
        ]) {
          expect(outside, `${tab} #${id}: ${dutch}`).not.toContain(dutch);
        }
      }
    }
  });

  it('the time of the first plan, two days ahead, with an English weekday', () => {
    const s = newUser();
    english(s);
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'appliances');
    const text = read(s.byId('tab-appliances').textContent);
    expect(text).toContain('first plan around Thu 17-12 00:06');
    expect(text).not.toContain('do 17-12');
  });
});
