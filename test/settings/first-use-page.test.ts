import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  NO_GRID_MESSAGE,
  PROFILE_WAIT_MESSAGE,
} from '../../lib/ems/profile-wait';
import { startSteps, type StartInput } from '../../lib/view/start-steps';
import {
  nl,
  openSettings,
  today,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * P20 (first use): the first day is a wait, not a fault; what the user did
 * not set up says why and where, folded; a known gap of the plan run in
 * words with the raw text under "Technisch".
 */

const NOW = new Date(2026, 11, 15, 14, 5).getTime();
const FIRST = new Date(2026, 11, 17, 0, 10).getTime();
const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const fill = (text: string, map: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (_, k: string) => String(map[k]));

/** The page in English: every text from locales/en.json. */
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

const waiting = {
  lastRunAt: NOW - 60_000,
  lastError: PROFILE_WAIT_MESSAGE,
  errorCode: 'profile_wait',
  wait: {
    code: 'profile_wait',
    firstPlanMs: FIRST,
    dayEndMs: FIRST - 10 * 60_000,
    quartersToday: 20,
    need: 90,
    backfill: { state: 'running', done: 3, total: 12 },
  },
  notes: [],
  last: null,
  plan: null,
  prices: null,
};

const bad = (box: FakeEl): FakeEl[] =>
  box.all().filter(x => /\bbad\b/.test(x.className));

describe('the first day: a calm wait with its time (P1)', () => {
  it('tab Plan: no red, when the first plan comes, today, Insights, meanwhile', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, { status: waiting });
    const box = s.byId('shadow');
    const text = read(box.textContent);
    expect(bad(box)).toHaveLength(0);
    expect(box.querySelector('.es-learn')).not.toBeNull();
    expect(text).toContain(
      fill(nl('settings.firstuse.wait'), { when: 'do 17-12 00:10' })
    );
    expect(text).toContain(
      fill(nl('settings.firstuse.wait_today'), { n: 20, need: 90 })
    );
    expect(text).toContain(
      fill(nl('settings.firstuse.backfill'), { done: 3, total: 12 })
    );
    expect(text).toContain(nl('settings.firstuse.wait_meanwhile'));
    // The Dutch text of the plan run is not shown.
    expect(text).not.toContain(PROFILE_WAIT_MESSAGE);
  });

  it('in English, no Dutch', () => {
    const s = openSettings({ nowMs: NOW });
    english(s);
    s.page.renderShadow(s.homey, { status: waiting });
    const text = read(s.byId('shadow').textContent);
    expect(text).toContain('The app first learns your consumption.');
    expect(text).not.toContain('volledige dag');
  });

  it('without a time: the wait without "rond"', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, { status: { ...waiting, wait: null } });
    expect(read(s.byId('shadow').textContent)).toContain(
      nl('settings.firstuse.wait_nowhen')
    );
  });

  it('0.7.0: tab Vandaag without steps says it once, at the plan, not red', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, { status: waiting });
    s.page.renderOverview(s.homey, { status: waiting });
    const box = today(s);
    expect(bad(box)).toHaveLength(0);
    const wait = box.querySelectorAll('.fu-wait');
    expect(wait).toHaveLength(1);
    expect(s.byId('shadow').contains(wait[0]!)).toBe(true);
    expect(read(wait[0]!.textContent)).toContain(
      fill(nl('settings.firstuse.wait'), { when: 'do 17-12 00:10' })
    );
    // No shape of a day of which nothing is known, nor its buttons.
    expect(s.byId('planDays').hidden).toBe(true);
    expect(box.querySelector('#tdShape')).toBeNull();
  });

  it('Overzicht with “Begin hier”: the row "Eerste plan" carries it, once', () => {
    const ALL: StartInput = {
      batteries: 1,
      roles: { grid: [{ deviceId: 'a', capability: 'measure_power' }] },
      planSaved: true,
      priceFormula: 'x',
      groupSaved: true,
      mode: 'shadow',
      periods: [],
      planesSet: 1,
      profileWait: true,
      pricesRead: true,
    };
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, {
      status: waiting,
      start: startSteps(ALL),
    });
    const box = s.byId('overview');
    const row = box
      .querySelectorAll('.ux1-step')
      .find(x => x.attrs['data-step'] === 'firstplan')!;
    expect(row.className).not.toContain('ux1-done');
    expect(read(row.textContent)).toContain(
      nl('settings.firststeps.firstplan')
    );
    expect(read(row.textContent)).toContain(
      fill(nl('settings.firstuse.wait'), { when: 'do 17-12 00:10' })
    );
    expect(box.querySelectorAll('.fu-wait')).toHaveLength(1);
    expect(bad(box)).toHaveLength(0);
  });
});

describe('a known gap of the plan run in words (P6)', () => {
  it('no sources: why, what to do, a jump to Bronnen, the raw text folded', () => {
    const s = openSettings({ nowMs: NOW });
    const raw = 'geen bronnen opgeslagen (Instellen, Meters en zon)';
    s.page.renderShadow(s.homey, {
      status: {
        ...waiting,
        lastError: raw,
        errorCode: 'no_sources',
        wait: null,
      },
    });
    const box = s.byId('shadow');
    const es = box.querySelector('.es-setup')!;
    expect(read(es.textContent)).toContain(
      nl('settings.firstuse.no_sources_why')
    );
    expect(es.querySelectorAll('button').map(b => b.attrs['data-go'])).toEqual([
      'sources',
    ]);
    const tech = es.querySelector('details')!;
    expect(tech.open).toBe(false);
    expect(tech.textContent).toContain(nl('settings.firstuse.tech'));
    expect(tech.textContent).toContain(raw);
    expect(bad(box)).toHaveLength(0);
  });

  it('no grid meter: a jump to Bronnen, never "the first plan comes tomorrow"', () => {
    const noGrid = {
      ...waiting,
      lastError: NO_GRID_MESSAGE,
      errorCode: 'no_grid',
      wait: null,
    };
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, { status: noGrid });
    const start = startSteps({
      batteries: 1,
      roles: {},
      planSaved: true,
      priceFormula: 'x',
      groupSaved: true,
      mode: 'shadow',
      periods: [],
      profileWait: false,
      firstPlan: false,
    });
    s.page.renderOverview(s.homey, { status: noGrid, start });
    for (const id of ['shadow', 'overview']) {
      const box = s.byId(id);
      const text = read(box.textContent);
      expect(text, id).toContain(nl('settings.firstuse.no_grid_why'));
      expect(text, id).toContain(nl('settings.firstuse.no_grid_todo'));
      expect(text, id).not.toContain(nl('settings.firstuse.wait_nowhen'));
      expect(
        box
          .querySelector('.es-setup')!
          .querySelectorAll('button')
          .map(b => b.attrs['data-go']),
        id
      ).toEqual(['sources']);
      expect(bad(box), id).toHaveLength(0);
    }
  });

  it('no prices: says what the app does without them', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, {
      status: {
        ...waiting,
        lastError: 'prijzen: app-API: App not found',
        errorCode: 'no_prices',
        wait: null,
      },
    });
    expect(read(s.byId('shadow').textContent)).toContain(
      nl('settings.firstuse.no_prices_todo')
    );
  });

  it('0.6.9: no prices with a formula in Homey Energie: calm, no contract to turn on', () => {
    const failed = {
      ...waiting,
      lastError: 'prijzen: app-API: App not found',
      errorCode: 'no_prices',
      wait: null,
      prices: null,
    };
    for (const [x, calm] of [
      [{ hasFormula: true }, true],
      [{ last: { a0: 'SELF', soc0: 50, soc: 50, blocks: '' } }, true],
      [{}, false],
      [{ hasFormula: false }, false],
    ] as const) {
      const s = openSettings({ nowMs: NOW });
      const status = { ...failed, ...x };
      s.page.renderShadow(s.homey, { status });
      s.page.renderPrices(s.homey, status, null);
      for (const id of ['shadow', 'prices']) {
        const text = read(s.byId(id).textContent);
        expect(text.includes(nl('settings.firstuse.no_prices_todo')), id).toBe(
          !calm
        );
        expect(
          text.includes(nl('settings.firstuse.prices_wait_todo')),
          id
        ).toBe(calm);
      }
    }
  });

  it('no prices: a jump to the help topic on setting the prices', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, {
      status: {
        ...waiting,
        lastError: 'prijzen: app-API: App not found',
        errorCode: 'no_prices',
        wait: null,
      },
    });
    const go = s
      .byId('shadow')
      .querySelectorAll('button')
      .filter(b => b.attrs['data-go']);
    expect(go.map(b => b.attrs['data-go'])).toEqual(['help']);
    expect(read(go[0]!.textContent)).toBe(nl('settings.firstuse.no_prices_go'));
    // The help topic it opens exists.
    s.page.renderHelp(s.homey);
    expect(s.byId('help-prices').tag).toBe('details');
  });

  it('0.7.0: any other fault: in words, with what you do; the error folded', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, {
      status: { ...waiting, lastError: 'kapot', errorCode: null, wait: null },
    });
    const box = s.byId('shadow').querySelector('.es-box')!;
    expect(box.querySelector('.es-why')!.textContent).toBe(
      nl('settings.notice.plan_failed')
    );
    expect(box.querySelector('.es-todo')!.textContent).toBe(
      nl('settings.notice.do_plan')
    );
    expect(box.querySelector('details')!.textContent).toContain('kapot');
    // Not red: one run that fails is no fault yet (app-faults.ts).
    expect(bad(s.byId('shadow'))).toHaveLength(0);
  });
});

describe('Overzicht says why a cell is missing (P5)', () => {
  it('no roof planes, no prices: “—” with the reason', () => {
    const s = openSettings({ nowMs: NOW });
    const card = s.page.dsTodayCard(
      s.homey,
      {
        status: { last: { a0: 'SELF' }, prices: null },
        solar: { planes: [], planesSet: 0 },
        symbols: { days: [] },
      },
      NOW
    ) as FakeEl;
    const text = read(card.textContent);
    expect(text).toContain(nl('settings.firstuse.sun_cell'));
    expect(text).toContain(nl('settings.firstuse.price_cell'));
  });
});

describe('what the user did not set up folds closed (P4)', () => {
  it('Balans without a meter: closed, with its title and why; closed again after a tab switch', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderBalance(s.homey, []);
    const fold = () => s.byId('balance').querySelector('details')!;
    expect(fold().attrs['data-unset']).toBe('balance');
    expect(fold().open).toBe(false);
    expect(s.byId('balTitle').hidden).toBe(true);
    expect(read(fold().querySelector('summary')!.textContent)).toBe(
      fill(nl('settings.firstuse.unset_sum'), {
        title: nl('settings.balance.title'),
        why: nl('settings.firstuse.meter_reason'),
      })
    );
    expect(
      fold()
        .querySelectorAll('button')
        .map(b => b.attrs['data-go'])
    ).toEqual(['sources']);
    // Open: a new drawing keeps it open; another tab closes it.
    fold().open = true;
    fold().fire('toggle');
    s.page.renderBalance(s.homey, []);
    expect(fold().open).toBe(true);
    s.page.showTab(s.homey, 'battery');
    s.page.showTab(s.homey, 'plan');
    s.page.renderBalance(s.homey, []);
    expect(fold().open).toBe(false);
  });

  it('a meter without a full day: a calm line, no empty chart; the title back', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderBalance(s.homey, [
      { name: 'Accu', meterName: 'Stekker', days: [] },
    ]);
    const box = s.byId('balance');
    expect(s.byId('balTitle').hidden).toBe(false);
    expect(box.querySelector('svg')).toBeNull();
    expect(read(box.textContent)).toContain(
      nl('settings.firstuse.bal_days_none')
    );
    // Learning is never folded.
    expect(box.querySelector('details[data-unset]')).toBeNull();
  });

  it('Rendement without a meter: folded too', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderEfficiency(s.homey, []);
    const fold = s.byId('battEff').querySelector('details')!;
    expect(fold.attrs['data-unset']).toBe('eff');
    expect(read(fold.textContent)).toContain(nl('settings.eff.no_meter'));
  });

  it('Zon without roof planes: folded, the Dutch note only under "Technisch"', () => {
    const s = openSettings({ nowMs: NOW });
    english(s);
    s.page.renderSun(s.homey, {
      status: {},
      symbols: {},
      solar: {
        lastRunAt: NOW - 60_000,
        lastError: null,
        planesSet: 0,
        planes: [],
        notes: ['geen dakvlakken ingevuld (Instellen, Meters en zon)'],
      },
    });
    const box = s.byId('solar');
    const fold = box.querySelector('details[data-unset]')!;
    expect(fold.attrs['data-unset']).toBe('sun');
    expect(fold.open).toBe(false);
    expect(s.byId('solarTitle').hidden).toBe(true);
    // Outside the fold "Technisch" no Dutch.
    const tech = fold.querySelector('.es-tech')!;
    const outside = read(box.textContent).replace(tech.textContent, '');
    expect(outside).not.toContain('dakvlakken');
    expect(outside).toContain('not set up: no roof planes');
  });
});

describe('what comes only after the first plan says when (P2)', () => {
  const ready = (over: object) => {
    const s = openSettings({ nowMs: NOW });
    s.page.lastShadow = { status: waiting };
    s.api['GET /appliances'] = () => ({
      ready: false,
      views: [],
      settings: { devices: {} },
      usage: null,
      today: null,
      peaks: null,
      lamps: null,
      profile: null,
      ...over,
    });
    s.page.showTab(s.homey, 'appliances');
    return s;
  };

  it('Inzicht, Apparaten before the first plan: the shared line with the time', () => {
    const s = ready({});
    expect(read(s.byId('applAdvice').textContent)).toBe(
      fill(nl('settings.firstuse.not_yet'), { when: 'do 17-12 00:10' })
    );
  });

  it('ready without any plug: advice and use per device folded, with the jump to Opnemen', () => {
    const s = ready({ ready: true });
    const fold = s.byId('applAdvice').querySelector('details[data-unset]')!;
    expect(fold.attrs['data-unset']).toBe('appl');
    expect(
      fold.querySelectorAll('button').map(b => b.attrs['data-go'])
    ).toEqual(['record']);
    expect(s.byId('applTitle').hidden).toBe(true);
    const use = s.byId('usageUse').querySelector('details[data-unset]')!;
    expect(use.attrs['data-unset']).toBe('use');
    expect(s.byId('usageUseTitle').hidden).toBe(true);
  });
});
