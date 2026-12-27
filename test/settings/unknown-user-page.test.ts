import { describe, expect, it } from 'vitest';
import { readApplianceSettings } from '../../lib/ems/appliances';
import { readLampSettings } from '../../lib/ems/lamps';
import { liveNeeds, type NeedFacts } from '../../lib/ems/live-needs';
import { startSteps, type StartInput } from '../../lib/view/start-steps';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.2: a walk through the app as four people who never saw it. What the page
 * said to them and was not true: "you do not have to do anything" to who waits
 * for days that never count, "Live is known after the first plan" to who gets
 * no plan, and more. One test per sentence.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-')
    .replace(/\s+/g, ' ');
const T = (k: string, map: Record<string, string | number> = {}): string =>
  read(nl(`settings.${k}`)).replace(/\{(\w+)\}/g, (m, x: string) =>
    x in map ? String(map[x]) : m
  );
const NOW = new Date(2026, 11, 17, 9, 0).getTime();

const READY: StartInput = {
  batteries: 1,
  roles: { grid: [{ deviceId: 'a', capability: 'measure_power' }] },
  planSaved: true,
  priceFormula: 'x',
  groupSaved: true,
  mode: 'shadow',
  periods: [],
  planesSet: 0,
  profileWait: false,
  firstPlan: true,
  pricesRead: true,
};
const MOVES: NeedFacts = {
  group: { shared: false },
  mains: '1x25',
  grid: { state: 'moves', w: null },
  money: null,
  platform: 2,
};
/** A battery without a meter linked to it: the grid is 0 W all day. */
const SILENT = { ...MOVES, grid: { state: 'still' as const, w: 0 } };
const PLAN = {
  lastRunAt: NOW - 60_000,
  lastError: null,
  errorCode: null,
  hasFormula: true,
  notes: [],
  last: null,
  steer: { mode: 'shadow', selfMode: 'self', live: null },
};
/** A fixed contract: Homey Energy gives no price and no formula. */
const FIXED = {
  ...PLAN,
  lastError: 'prijzen: Homey Energie: HTTP 404',
  errorCode: 'no_prices',
  hasFormula: false,
};

function open(
  status: object,
  facts: NeedFacts,
  start: Partial<StartInput> = {}
): SettingsPage {
  const s = openSettings({ nowMs: NOW, nested: true, askOpen: true });
  const mode = start.mode ?? 'shadow';
  s.settings.emsMode = mode;
  s.api['GET /ems/shadow'] = () => ({
    mode,
    status,
    needs: liveNeeds(facts, 'nl'),
    setup: { grid: true },
    start: startSteps({ ...READY, ...start }),
    report: { evaluation: [], compare: [], paper: [], periods: [] },
  });
  s.api['GET /ems/now'] = () => null;
  s.api['GET /appliances'] = () => ({
    ready: false,
    planned: [],
    views: [],
    settings: readApplianceSettings(undefined),
    unrecorded: [],
    hidden: [],
    groupPlugs: [],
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
  return s;
}
const go = (s: SettingsPage, tab: string): void => {
  s.page.showTab(s.homey, tab);
  s.timeouts();
};
const step = (s: SettingsPage, id: string): string => {
  go(s, 'overview');
  const row = s
    .byId('overview')
    .querySelectorAll('.ux1-step')
    .find((x: FakeEl) => x.attrs['data-step'] === id)!;
  return read(row.textContent);
};

describe('without a meter that measures the grid', () => {
  it('no day counts, and the last step says so instead of "nothing to do"', () => {
    const s = open(PLAN, SILENT);
    expect(step(s, 'shadow')).toContain(
      T('firststeps.shadow_wait_grid', { n: 0, need: 5 })
    );
    expect(step(s, 'shadow')).not.toContain('Je hoeft niets te doen');
    // With a real one there is nothing to do.
    const wait = T('firststeps.shadow_wait', { n: 0, need: 5 });
    expect(step(open(PLAN, MOVES), 'shadow')).toContain(wait);
    // None chosen yet: that is the second step, not this one.
    const none = open(PLAN, { ...MOVES, grid: { state: 'none', w: null } });
    const answer = none.api['GET /ems/shadow'] as () => object;
    none.api['GET /ems/shadow'] = () => ({
      ...answer(),
      setup: { grid: false },
    });
    expect(step(none, 'shadow')).toContain(wait);
  });

  it('… and the costs say why there is no day, not "after midnight"', () => {
    const s = open(PLAN, SILENT);
    go(s, 'prices');
    const page = read(s.byId('tab-prices').textContent);
    expect(page).toContain(T('eval.none_grid'));
    expect(page).not.toContain(T('eval.none'));
    expect(read(s.byId('saldering').textContent)).toBe(T('eval.none_grid'));
  });
});

describe('with a fixed contract', () => {
  it('the last step says that no day comes without prices', () => {
    const s = open(FIXED, MOVES, { pricesRead: false, priceFormula: null });
    expect(step(s, 'shadow')).toContain(
      T('firststeps.shadow_wait_prices', { n: 0, need: 5 })
    );
    // And what this app does not do for him, and what it does.
    expect(step(s, 'price')).toContain('stuurt hij je accu niet');
    expect(step(s, 'price')).toContain('de tegel van je accu');
  });

  it('Sturing does not wait for a first plan that never comes', () => {
    const lock = { live: { interlock: { ok: false, reasons: [] } } };
    const s = open(
      { ...FIXED, steer: { ...FIXED.steer, ...lock } },
      { ...MOVES }
    );
    go(s, 'schedule');
    const page = read(s.byId('steerStatus').textContent);
    expect(page).toContain(T('steer.lock_wait_prices'));
    expect(page).not.toContain(T('steer.lock_wait'));
  });

  it('Live without a plan is not told as steering', () => {
    const s = open(
      { ...FIXED, steer: { ...FIXED.steer, mode: 'live' } },
      MOVES,
      { mode: 'live', pricesRead: false, priceFormula: null }
    );
    expect(step(s, 'shadow')).toContain(T('firststeps.att_live_wait'));
    expect(step(s, 'shadow')).not.toContain(T('firststeps.shadow_live'));
  });

  it('Inzicht: empty for good, and not "is the battery in Homey?"', () => {
    const s = open(FIXED, MOVES);
    go(s, 'overview');
    go(s, 'battery');
    expect(read(s.byId('battNow').textContent)).toContain(
      T('firstuse.not_yet_prices')
    );
    expect(read(s.byId('battNow').textContent)).not.toContain(
      T('firstuse.batt_none_why')
    );
    go(s, 'appliances');
    const page = read(s.byId('tab-appliances').textContent);
    expect(page).toContain(T('firstuse.not_yet_prices'));
    expect(page).not.toContain(T('appl.not_ready'));
    expect(page).not.toContain(T('usage.prof_none'));
  });
});

describe('somebody who does not share every device, with another brand', () => {
  it('a missing grid meter may be in Homey already: then share it', () => {
    const said = T('sources.grid_none');
    expect(said).toContain('Voeg hem dan toe aan Homey.');
    expect(said).toContain('Staat hij al in Homey, deel hem dan met deze app');
  });

  it('a lower limit in Homey: first take that over, not raise it', () => {
    const said = T('plan_settings.device_less', { w: 800, p: '2.400' });
    expect(said.indexOf('Vul dat dan hier in.')).toBeGreaterThan(0);
    expect(said.indexOf('Vul dat dan hier in.')).toBeLessThan(
      said.indexOf('verhoog dan de grens')
    );
  });

  it('“Moet ik iets doen?” names it, and the way there', () => {
    const s = open(PLAN, MOVES);
    const answer = s.api['GET /ems/shadow'] as () => { setup: object };
    s.api['GET /ems/shadow'] = () => {
      const r = answer();
      return {
        ...r,
        setup: { ...r.setup, power: { kind: 'charge', asks: 2400, most: 800 } },
      };
    };
    go(s, 'overview');
    const card = s.byId('ovStartCard');
    const line = card
      .querySelectorAll('.ux1-att')
      .find((x: FakeEl) => read(x.textContent).includes('Het plan laadt met'))!;
    expect(read(line.textContent)).toContain(
      T('firststeps.att_power_charge', { p: '2.400', w: 800 })
    );
    expect(line.querySelector('button')!.attrs['data-go']).toBe('settings');
  });
});

describe('what comes first under “Moet ik iets doen?”', () => {
  it('a grid meter that measures nothing before a plug that may be recorded', () => {
    const s = open(
      { ...PLAN, appliancesUnrecorded: [{ id: 'w', name: 'Wasmachine' }] },
      SILENT
    );
    go(s, 'overview');
    const lines = s
      .byId('ovStartCard')
      .querySelectorAll('.ux1-att')
      .map((x: FakeEl) => read(x.textContent));
    const meter = lines.findIndex(x => x.includes('stil op 0 W'));
    const plug = lines.findIndex(x => x.includes(T('firststeps.att_plug')));
    expect(meter).toBeGreaterThanOrEqual(0);
    expect(plug).toBeGreaterThan(meter);
  });
});

describe('promises to who has no plan yet', () => {
  const day = { date: '2026-12-17', lo: 0.2, hi: 0.5, gap: 30, zone: 2 };
  const ruler = {
    ...{ hours: 3, rtePct: 83, ownW: 36, shiftKwh: 5, atPrice: 0.3 },
    ...{ avgPrice: 0.3, loss: 6, back: 10, today: day },
  };

  it('before the first run: when the first plan comes, not "every 5 minutes"', () => {
    const s = open({ ...PLAN, lastRunAt: null }, MOVES);
    go(s, 'overview');
    expect(read(s.byId('shadow').textContent)).toContain(
      T('shadow.none_first')
    );
    // Who has used the app for weeks sees that for a minute after a restart.
    const answer = s.api['GET /ems/shadow'] as () => object;
    s.api['GET /ems/shadow'] = () => ({ ...answer(), start: null });
    s.page.load(s.homey);
    s.timeouts();
    expect(read(s.byId('shadow').textContent)).toContain(T('shadow.none'));
  });

  it('"levert geld op" only while the app steers', () => {
    for (const [mode, key] of [
      ['shadow', 'ruler_ov_2_may'],
      ['off', 'ruler_ov_2_may'],
      ['live', 'ruler_ov_2'],
    ] as const) {
      const s = open(PLAN, MOVES);
      const line = s.page.prOvLine(s.homey, {
        mode,
        status: { ...PLAN, steer: { mode } },
        report: { priceRuler: ruler },
      }) as { line: string } | null;
      expect(read(line!.line)).toBe(
        T(`prices.${key}`, { day: T('prices.ruler_ov_today') })
      );
    }
  });

  it('a change before the first plan: that one counts with it', () => {
    const said = (status: object): string => {
      const s = open(status, MOVES);
      go(s, 'overview');
      go(s, 'settings');
      return read(
        s.page.chgSaid(
          s.homey,
          'reserve',
          {
            name: 'Reserve',
            words: (v: number) => `${v} %`,
            note: nl('settings.change.plan'),
          },
          { steer: { mode: 'shadow' }, value: 0 },
          false,
          [{ path: [], value: 0 }]
        )
      );
    };
    expect(said(PLAN)).toContain(T('change.plan_first'));
    expect(said({ ...PLAN, last: { at: NOW } })).toContain(T('change.plan'));
  });
});

describe('before Live', () => {
  const unset = {
    ...PLAN,
    last: { at: NOW },
    steer: {
      mode: 'shadow',
      selfMode: 'self',
      live: {
        interlock: { ok: false, codes: ['other_unset'], reasons: ['x'] },
      },
    },
  };
  /** Tap Live, and what the question says. */
  const question = (s: SettingsPage): string => {
    const radio = (
      s.page.document.querySelectorAll('input[name="emsMode"]') as FakeEl[]
    ).find(i => i.value === 'live')!;
    radio.checked = true;
    radio.fire('change');
    s.timeouts();
    const box = (s.page.document.querySelectorAll('.ask-box') as FakeEl[])[0];
    return read(box?.textContent ?? '');
  };
  const days = (reason: 'wait' | 'model' | 'day', steered?: string) => {
    const n = reason === 'wait' ? 2 : 5;
    const s = open({ ...PLAN, last: { at: NOW } }, MOVES, {
      periods: [
        {
          from: '',
          to: null,
          dates: Array.from({ length: n }, (_, i) => `2026-12-1${i}`),
          app: 10,
          actual: 11,
          criteria: {
            ...{ c1: n >= 5, c2: true },
            ...{ c3: reason !== 'day', c4: reason !== 'model' },
          },
        },
      ],
    });
    const answer = s.api['GET /ems/shadow'] as () => { report: object };
    s.api['GET /ems/shadow'] = () => {
      const r = answer();
      const steerOf = steered ? { '2026-12-12': steered } : {};
      return { ...r, report: { ...r.report, steerOf } };
    };
    return s;
  };

  it('the app of the maker is no other steering, but its AI has to go off', () => {
    const said = T('steer.no_other_d');
    expect(said).toContain('De app van de fabrikant telt niet mee');
    expect(said).toContain('zet Sunpura AI daar wel uit');
  });

  it('"Nee" counts at once: no switch is asked for that is not there', () => {
    const first = 'Zet eerst de schakelaar van een andere sturing uit';
    for (const no of [false, true]) {
      const s = open(unset, MOVES);
      if (no) s.settings.emsNoOther = true;
      go(s, 'schedule');
      s.byId('emsNoOther').checked = no;
      expect(question(s).includes(first)).toBe(!no);
    }
  });

  it('after "Ja": what to do with that other steering, not "the app does not know"', () => {
    const said = (answer: boolean | undefined): string => {
      const s = open(unset, MOVES);
      if (answer !== undefined) s.settings.emsNoOther = !answer;
      go(s, 'schedule');
      s.page.steerOtherShow(answer === undefined ? null : !answer);
      s.page.load(s.homey);
      s.timeouts();
      return read(s.byId('steerStatus').textContent);
    };
    expect(said(true)).toContain(T('steer.lock_other_yes'));
    expect(said(undefined)).not.toContain(T('steer.lock_other_yes'));
  });

  it('the question says what Vandaag advises, to who never let it steer', () => {
    const early = T('firststeps.live_early', { n: 2, need: 5 });
    const model = T('firststeps.shadow_stay_model', { n: 5 });
    const asked = (s: SettingsPage): string => {
      go(s, 'schedule');
      return question(s);
    };
    expect(asked(days('wait'))).toContain(early);
    expect(asked(days('model'))).toContain(model);
    // Who switched it off for a day knows the app.
    expect(asked(days('model', 'de app (Live)'))).not.toContain(model);
    expect(asked(days('wait', 'de app (Live)'))).not.toContain(early);
  });

  it('"stay in Shadow" with how long, or what to look at', () => {
    expect(step(days('model'), 'shadow')).toContain(
      `${T('firststeps.shadow_stay_model', { n: 5 })} ${T('firststeps.stay_next')}`
    );
    expect(T('firststeps.stay_next')).toContain(
      'kijk over een paar dagen weer'
    );
    // One dearer day does not go away by waiting.
    expect(step(days('day'), 'shadow')).toContain(
      T('firststeps.stay_next_day')
    );
  });
});

describe('while adding the battery', () => {
  const P = (k: string): string => read(nl(`pair.${k}`));

  it('“tested” is the first version of the S2400, as Instellen says later', () => {
    expect(P('brand.intro')).toContain(
      'Alleen de eerste uitvoering van de Sunpura S2400 is echt getest'
    );
  });

  it('who does not know the powers may leave them', () => {
    expect(P('brand.power_hint')).toContain('Laat dan staan wat er staat.');
  });

  it('one app at a time is about the home network, not the app of the maker', () => {
    expect(P('start.one_app')).toMatch(
      /^De accu praat op je thuisnetwerk met één app tegelijk\..*die zit niet in de weg\.$/
    );
  });
});

describe('from a step to its sheet, and back to the steps', () => {
  it('"Terug naar Vandaag" after a button there; else to Instellen', () => {
    const s = open(PLAN, MOVES, { planSaved: false });
    go(s, 'overview');
    const back = s.byId('shBack');
    const to = s
      .byId('ovStartCard')
      .querySelectorAll('button')
      .find((b: FakeEl) => b.attrs['data-go'] === 'settings')!;
    to.click();
    s.timeouts();
    expect(back.hidden).toBe(false);
    expect(read(back.textContent)).toBe(T('shell.back_today'));
    back.click();
    s.timeouts();
    expect(s.page.activeTab).toBe('overview');
    // Opened from the list of Instellen: back to that list.
    go(s, 'setup');
    go(s, 'settings');
    expect(read(back.textContent)).toBe(T('shell.back'));
    back.click();
    expect(s.page.activeTab).toBe('setup');
  });
});
