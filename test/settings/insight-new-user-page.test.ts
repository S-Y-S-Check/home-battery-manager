import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { startSteps } from '../../lib/view/start-steps';
import { FakeEl, nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.0, round 2 of the review: a new user. "Kies je meters" had a green tick
 * with "1 van de 5" while its sheet gave four warnings; there were 8 steps on
 * Vandaag, 6 on Hulp and 3 on Instellen; and two texts named a button that
 * was not there. And on Meters en zon three lists stood under each other
 * without a word which one is the meter and which the backup.
 */

const plain = (s: string): string => s.replace(/[\u00a0\u2060]/g, ' ');
const ref = [{ deviceId: 'x', capability: 'measure_power' }];
const FIT = ['grid', 'battery_meter:b1', 'pv_ac', 'temp_battery'];
const words = (steps: { n: number; m: number }): string =>
  `${steps.n} van de ${steps.m} stappen klaar`;

function start(over: object = {}) {
  return startSteps({
    batteries: 1,
    roles: { grid: ref },
    rolesFit: FIT,
    planSaved: false,
    priceFormula: null,
    pricesRead: false,
    planesSet: 0,
    profileWait: true,
    groupSaved: false,
    mode: 'shadow',
    periods: [],
    ...over,
  });
}
const SETUP = {
  roles: { grid: ref, pv_ac: ref, 'battery_meter:b1': ref, temp_battery: ref },
  planSaved: true,
  priceFormula: 'spot * 1.21',
  pricesRead: true,
  planesSet: 1,
  profileWait: false,
  groupSaved: true,
};
const answer = (s: object) => ({
  status: { steer: { mode: 'shadow' }, prices: null },
  mode: 'shadow',
  report: null,
  start: s,
});
const card = (over: object = {}): FakeEl => {
  const s = openSettings();
  return s.page.ovStartCard(s.homey, answer(start(over))) as FakeEl;
};
const step = (c: FakeEl, id: string): FakeEl =>
  c
    .querySelectorAll('.ux1-step')
    .find(x => x.getAttribute('data-step') === id)!;
const tick = (c: FakeEl, id: string): string =>
  step(c, id).querySelector('.ux1-tick')!.textContent;

describe('"Kies je meters": the tick only when the important ones are there', () => {
  it('the grid meter alone, and Homey has more: no tick, and which ones', () => {
    const c = card();
    expect(tick(c, 'sources')).toBe('2');
    const text = plain(step(c, 'sources').textContent);
    expect(text).toContain('De netmeter is gekozen');
    for (const role of ['battery_meter', 'pv_ac', 'temp_battery'])
      expect(text).toContain(nl(`settings.sources.${role}`));
    // In sight, with its button; and the first step that has to be done too.
    expect(step(c, 'sources').querySelector('details')).toBeNull();
    expect(step(c, 'numbers').querySelector('details')).toBeNull();
    expect(step(c, 'price').querySelector('details')).not.toBeNull();
  });

  it('all this Homey has: the tick, also when that is two of five', () => {
    const all = card({
      roles: { grid: ref, pv_ac: ref },
      rolesFit: ['grid', 'pv_ac'],
    });
    expect(tick(all, 'sources')).toBe('✓');
    expect(plain(step(all, 'sources').textContent)).toContain(
      '2 van de 5 belangrijke meters. Voor de andere heeft je Homey geen'
    );
    expect(tick(card(SETUP), 'sources')).toBe('✓');
  });

  it('meters that may wait do not save “Begin hier” open', () => {
    const c = card({ ...SETUP, roles: { grid: ref } });
    expect(plain(c.textContent)).not.toContain(
      nl('settings.firststeps.title_begin')
    );
    // The steps are still there, folded, with the open one.
    expect(tick(c, 'sources')).toBe('2');
  });
});

describe('the same value of steps on Vandaag, Instellen and Hulp', () => {
  const setup = (over: object = {}): SettingsPage => {
    const s = openSettings();
    s.api['GET /ems/shadow'] = () => answer(start(over));
    s.api['GET /feedin'] = () => ({
      presets: [],
      choice: null,
      unclear: [],
      checked: '',
      end: '2027-01-01',
    });
    s.settings.roles = { current: { grid: ref } };
    s.api['GET /plan/settings'] = () => ({
      values: { capKwh: 7.2 },
      models: [],
      capStored: null,
    });
    s.api['GET /group'] = () => ({
      settings: { shared: false, amps: 16, plugs: [] },
      plugs: [],
    });
    s.api['GET /messages'] = () => ({
      settings: { kinds: {} },
      defaults: { kinds: {} },
    });
    s.page.showTab(s.homey, 'setup');
    s.timeouts();
    return s;
  };

  it('six on all three; what is not needed has no number', () => {
    const c = card();
    expect(plain(c.querySelector('.ov-head')!.textContent)).toContain(
      words({ n: 1, m: 6 })
    );
    expect(
      c
        .querySelectorAll('.ux1-step')
        .map(x => [
          x.getAttribute('data-step'),
          tick(c, x.getAttribute('data-step')!),
        ])
    ).toEqual([
      ['battery', '✓'],
      ['sources', '2'],
      ['numbers', '3'],
      ['price', '4'],
      ['planes', ''],
      ['group', '5'],
      ['firstplan', ''],
      ['shadow', '6'],
    ]);
    const s = setup();
    expect(s.byId('setHead').textContent).toBe(words({ n: 1, m: 6 }));
    s.page.showTab(s.homey, 'help');
    const first = s.byId('helpBody').querySelector('#help-first')!;
    expect(first.querySelectorAll('li')).toHaveLength(6);
    expect(first.textContent).toContain('zes stappen');
    // In the same order.
    expect(
      first.querySelectorAll('li').map(x => x.getAttribute('data-step'))
    ).toEqual(s.page.UX1_STEP_IDS);
  });

  it('Instellen: the way to those steps, and the line of the open one', () => {
    const s = setup();
    expect(s.byId('setSteps').hidden).toBe(false);
    expect(s.byId('setSteps').querySelector('button')!.textContent).toBe(
      nl('settings.insight.steps_go')
    );
    const line = (id: string): string =>
      plain(s.byId(`tabbtn-${id}`).querySelector('.sh-line-v')!.textContent);
    expect(line('contract')).toBe(nl('settings.shell.st_contract_formula'));
    expect(line('settings')).toBe(nl('settings.shell.st_batt_none'));
  });

  it('set up: Instellen counts what asks for something, as before', () => {
    const s = setup(SETUP);
    expect(s.byId('setSteps').hidden).toBe(true);
    expect(s.byId('setHead').textContent).not.toContain('stappen');
  });
});

describe('no word about a button that is not there', () => {
  const KEYS = [
    ['firststeps', 'sources_sub'],
    ['firstuse', 'no_sources_todo'],
    ['insight', 'meters_intro'],
  ] as const;
  it('“Zo klopt het” is named only where it stands', () => {
    for (const [lang, name] of [
      ['nl', 'Zo klopt het'],
      ['en', 'This is right'],
    ] as const) {
      const texts = (
        JSON.parse(
          readFileSync(
            path.join(__dirname, `../../locales/${lang}.json`),
            'utf8'
          )
        ) as { settings: Record<string, Record<string, string>> }
      ).settings;
      expect(texts.sources!.save).toBe(name);
      for (const [block, key] of KEYS)
        expect(texts[block]![key], `${lang} ${key}`).not.toContain(name);
    }
  });

  it('Meters en zon: the button and the sentence come and go together', () => {
    for (const current of [null, { grid: ref }]) {
      const s = openSettings();
      s.page.srcView = {
        current,
        suggested: { grid: ref },
        candidates: {},
        meters: {},
        batteries: [],
      };
      s.page.srcCurrent = current ?? {};
      s.page.renderSources(s.homey);
      const there = !s.byId('srcSave').hidden;
      expect(there).toBe(current === null);
      expect(s.byId('srcIntro').textContent.includes('Zo klopt het')).toBe(
        there
      );
    }
  });
});

describe('Meters en zon: which list is which', () => {
  const sheet = (suggested?: object): SettingsPage => {
    const s = openSettings();
    s.page.srcView = {
      current: { grid: ref },
      suggested,
      candidates: {},
      meters: {},
      batteries: [{ id: 'b1', name: 'S2400' }],
    };
    s.page.srcCurrent = { grid: ref };
    s.page.renderSources(s.homey);
    return s;
  };
  const names = (s: SettingsPage, role: string): string[] =>
    s
      .byId('srcRoles')
      .querySelectorAll('select')
      .filter(x => x.getAttribute('data-role') === role)
      .map(x => {
        const label = x.closest('label');
        return label ? label.querySelector('span')!.textContent : '';
      });

  it('the grid meters take over, the suns add up, one sensor counts', () => {
    const s = sheet();
    expect(names(s, 'grid')).toEqual([
      'Meter 1 · hoofdmeter',
      'Meter 2 · reserve',
      'Meter 3 · reserve',
    ]);
    for (const sun of ['pv_ac', 'pv_dc'])
      expect(names(s, sun)).toEqual([
        'Bron 1',
        'Bron 2 · telt erbij op',
        'Bron 3 · telt erbij op',
      ]);
    expect(names(s, 'temp_battery')).toEqual([
      'Sensor 1 · hiermee rekent de app',
      'Sensor 2 · wordt alleen opgenomen',
    ]);
    // Read aloud with the role in front.
    expect(
      s
        .byId('srcRoles')
        .querySelectorAll('select')
        .slice(0, 4)
        .map(x => x.getAttribute('aria-label'))
    ).toEqual([
      'Netmeting, Meter 1 · hoofdmeter',
      'Netmeting, Meter 2 · reserve',
      'Netmeting, Meter 3 · reserve',
      'Extra AC-meter van de accu · S2400',
    ]);
    // One list: its title says enough.
    expect(names(s, 'ems_switch')).toEqual(['']);
    expect(names(s, 'battery_meter:b1')).toEqual(['']);
  });

  it('a warning only for a meter that can be chosen', () => {
    const line = (s: SettingsPage, key: string): string =>
      s
        .byId('srcCan')
        .querySelectorAll('.can-line')
        .map(x => x.textContent)
        .find(x => x.includes(nl(`settings.sources.${key}`)))!;
    const s = sheet({ grid: ref, pv_ac: ref, pv_dc: [] });
    expect(line(s, 'pv_ac')).toMatch(/^⚠️/);
    // No panels on the battery in this Homey: nothing is wrong.
    expect(line(s, 'pv_dc')).toMatch(/^○/);
    s.page.srcCurrent = {};
    s.page.renderCan(s.homey);
    expect(line(s, 'grid')).toMatch(/^⚠️/);
  });
});
