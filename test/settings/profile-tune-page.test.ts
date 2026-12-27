import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.6 ("Slim verbruiksprofiel") on the page. Tab Apparaten: under
 * the profile chart one closed fold with the verdict in its title line and
 * one calm line per part (outliers, runs of appliances, outside
 * temperature). Tab Instellingen: the one switch, 0.7.0: saved at a tap.
 */

const root = path.join(__dirname, '../..');
const group = (lang: string, name: string): Record<string, string> =>
  (
    JSON.parse(
      readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
    ) as { settings: Record<string, Record<string, string>> }
  ).settings[name]!;

const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');
const pf = (k: string): string => nl('settings.proftune.' + k);
const flat = (w: number): number[] => Array<number>(24).fill(w);

const CAP_ON = {
  on: true,
  why: 'ok',
  kwhPerDay: 0.8,
  gainPct: 3.4,
  testDays: 21,
};
const RUNS_ON = {
  on: true,
  why: 'ok',
  ids: ['a', 'b'],
  names: ['Wasmachine', 'Vaatwasser'],
  n: 9,
  kwhPerDay: 0.6,
  skipped: 0,
};
const TEMP_NONE = {
  on: false,
  why: 'no_relation',
  wPerC: 1,
  se: 2.5,
  n: 28,
  minC: -2.4,
  maxC: 11.8,
  refC: { werkdag: 5.3, weekend: 4.9 },
  gainPct: null,
  days: [],
};
const TEMP_ON = {
  ...TEMP_NONE,
  on: true,
  why: 'ok',
  wPerC: -38.6,
  gainPct: 41.2,
  days: [
    { date: '2026-12-20', tempC: -3, kwh: 2.9 },
    { date: '2026-12-21', tempC: 9.5, kwh: -1.2 },
  ],
};

/** Tab Apparaten with this `tune` in the profile (undefined = 0.5.5). */
function appliances(tune?: unknown, n = { werkdag: 20, weekend: 8 }): FakeEl {
  const s = openSettings();
  s.api['GET /appliances'] = () => ({
    ready: false,
    views: [],
    settings: { devices: {} },
    usage: null,
    profile: {
      werkdag: flat(300),
      weekend: flat(400),
      n,
      insights: 0,
      kwh: { werkdag: 7.2, weekend: 9.6 },
      last: null,
      ...(tune === undefined ? {} : { tune }),
    },
    holidays: [],
  });
  s.page.showTab(s.homey, 'appliances');
  return s.byId('usageProfile');
}
const fold = (box: FakeEl): FakeEl => {
  const det = box.querySelector('#pfTune');
  if (!det) throw new Error('no fold');
  return det;
};
/** Per part: "name · status" and the text under it. */
const rows = (
  box: FakeEl
): Array<{ head: string; state: string; text: string }> =>
  fold(box)
    .querySelectorAll('.pf-row')
    .map(r => ({
      head:
        plain(r.querySelector('.pf-name')!.textContent) +
        ' · ' +
        plain(r.querySelector('.pf-st')!.textContent),
      state: r.querySelector('.pf-dot')!.className,
      text: plain(r.textContent),
    }));

describe('Inzicht, Apparaten: what the smart profile did (0.5.6)', () => {
  it('with data: a closed fold, the verdict in its title line', () => {
    const box = appliances({
      smart: true,
      cap: CAP_ON,
      runs: RUNS_ON,
      temp: TEMP_NONE,
    });
    const det = fold(box);
    expect(det.tag).toBe('details');
    expect(det.open).toBe(false);
    expect(plain(det.querySelector('summary')!.textContent)).toBe(
      'Zo maakt de app dit profiel beter2 van de 3 onderdelen aan'
    );
    const r = rows(box);
    expect(r.map(x => x.head)).toEqual([
      'Uitschieters · aan',
      'Beurten van apparaten · aan',
      'Buitentemperatuur · uit: de app ziet geen verband',
    ]);
    expect(r.map(x => x.state)).toEqual([
      'pf-dot pf-on',
      'pf-dot pf-on',
      'pf-dot pf-off',
    ]);
    expect(r[0]!.text).toContain('± 0,8 kWh per dag');
    expect(r[0]!.text).toContain('laatste 21 dagen');
    expect(r[0]!.text).toContain('3,4 % dichter');
    expect(r[1]!.text).toContain('Beurten van Wasmachine, Vaatwasser');
    expect(r[1]!.text).toContain('± 0,6 kWh per dag');
    // The name of the part is not said twice.
    expect(r[2]!.text).toContain(
      'In jouw verbruik is geen verband te zien met hoe koud het buiten is (28 dagen, van -2,4 tot 11,8 °C).'
    );
    expect(r[2]!.text).not.toContain('Buitentemperatuur: ');
    // No number of the fit that means nothing to a household.
    expect(r[2]!.text).not.toContain('2,5');
    // The first sentence in sight, the rest behind "Meer uitleg".
    const more = det.querySelectorAll('details');
    expect(more.length).toBeGreaterThanOrEqual(3);
    expect(more.every(m => m.open === false)).toBe(true);
    expect(more[0]!.querySelector('summary')!.textContent).toBe('Meer uitleg');
    // Where to switch it, with a jump.
    expect(plain(det.textContent)).toContain(
      'Aan of uit zetten doe je bij Instellen, Accu, onder Fijnafstelling.'
    );
    expect(det.buttons()).toContain('Naar Instellen, Accu');
    // The chart and its note are still there.
    expect(box.querySelectorAll('svg').length).toBe(1);
    expect(plain(box.textContent)).toContain(nl('settings.usage.prof_note'));
  });

  it('the temperature counts: the slope and the days ahead it changes', () => {
    const box = appliances({
      smart: true,
      cap: CAP_ON,
      runs: RUNS_ON,
      temp: TEMP_ON,
    });
    expect(plain(fold(box).querySelector('summary')!.textContent)).toContain(
      '3 van de 3 onderdelen aan'
    );
    const temp = rows(box)[2]!;
    expect(temp.head).toBe('Buitentemperatuur · aan');
    expect(temp.text).toContain(
      'Telt mee: per graad kouder gebruikt dit huis ± 39 W meer (geleerd uit 28 dagen).'
    );
    const lines = fold(box)
      .querySelectorAll('.pf-line')
      .map(x => plain(x.textContent));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(
      /^zo 20.12: -3,0 °C verwacht, het plan rekent met 2,9 kWh meer dan gewoonlijk\.$/
    );
    expect(lines[1]).toMatch(
      /^ma 21.12: 9,5 °C verwacht, het plan rekent met 1,2 kWh minder dan gewoonlijk\.$/
    );
  });

  it('without data yet: per part what it waits for, with n of m', () => {
    const box = appliances(
      {
        smart: true,
        cap: {
          on: false,
          why: 'few_days',
          kwhPerDay: 0,
          gainPct: null,
          testDays: 0,
        },
        runs: {
          on: false,
          why: 'few_runs',
          ids: [],
          names: [],
          n: 1,
          kwhPerDay: 0,
          skipped: 0,
        },
        temp: { ...TEMP_NONE, why: 'few_days', n: 3, wPerC: 0 },
      },
      { werkdag: 7, weekend: 2 }
    );
    expect(plain(fold(box).querySelector('summary')!.textContent)).toBe(
      'Zo maakt de app dit profiel beternog geen onderdeel aan'
    );
    const r = rows(box);
    expect(r.map(x => x.head)).toEqual([
      'Uitschieters · nog te weinig dagen (9 van 14)',
      'Beurten van apparaten · nog te weinig beurten (1 van 3)',
      'Buitentemperatuur · nog te weinig dagen (3 van 21)',
    ]);
    expect(r.every(x => x.state === 'pf-dot pf-wait')).toBe(true);
    // No table and no error.
    expect(fold(box).querySelectorAll('table')).toHaveLength(0);
    expect(fold(box).querySelectorAll('.bad')).toHaveLength(0);
  });

  it.each([
    ['no_gain', 'uit: het hielp hier niet', 'pf-off'],
    ['wait', 'nog niet aan: de app kijkt nog een paar dagen', 'pf-wait'],
    [
      'flat',
      'nog niets te leren: het was steeds ongeveer even warm',
      'pf-wait',
    ],
  ])('temperature %s: its own calm line', (why, st, cls) => {
    const box = appliances({
      smart: true,
      cap: { ...CAP_ON, on: false, why: 'no_gain' },
      runs: { ...RUNS_ON, on: false, why: 'no_plug', names: [], ids: [] },
      temp: { ...TEMP_NONE, why, wPerC: -38.4, n: 22, gainPct: 1 },
    });
    const r = rows(box);
    expect(r[0]!.head).toBe('Uitschieters · uit: het hielp hier niet');
    expect(r[1]!.head).toBe(
      'Beurten van apparaten · uit: geen apparaat dat kan wachten'
    );
    expect(r[2]!.head).toBe('Buitentemperatuur · ' + st);
    expect(r[2]!.state).toBe('pf-dot ' + cls);
    expect(r[2]!.text).not.toContain('{');
  });

  it('a plug that hung: said under the runs', () => {
    const one = appliances({
      smart: true,
      cap: CAP_ON,
      runs: { ...RUNS_ON, skipped: 1 },
      temp: TEMP_NONE,
    });
    expect(plain(fold(one).textContent)).toContain(
      nl('settings.usage.tune_runs_skipped1')
    );
    const more = appliances({
      smart: true,
      cap: CAP_ON,
      runs: { ...RUNS_ON, skipped: 14 },
      temp: TEMP_NONE,
    });
    expect(plain(fold(more).textContent)).toContain(
      '14 kwartieren zijn overgeslagen'
    );
  });

  it('switched off: one calm line and the way to the switch, no fold', () => {
    const box = appliances({
      smart: false,
      cap: { on: false, why: 'off', kwhPerDay: 0, gainPct: null, testDays: 0 },
      runs: {
        on: false,
        why: 'off',
        ids: [],
        names: [],
        n: 0,
        kwhPerDay: 0,
        skipped: 0,
      },
      temp: { ...TEMP_NONE, why: 'off', n: 0 },
    });
    expect(box.querySelector('#pfTune')).toBeNull();
    expect(box.querySelectorAll('.pf-row')).toHaveLength(0);
    expect(plain(box.textContent)).toContain(
      'Slim verbruiksprofiel staat uit: het plan rekent met het gewone gemiddelde.'
    );
    expect(box.buttons()).toEqual(['Naar Instellen, Accu']);
  });

  it('a profile of 0.5.5 without the new fields: the card as it was', () => {
    const box = appliances(undefined);
    expect(box.querySelector('#pfTune')).toBeNull();
    expect(box.querySelectorAll('.pf-off-line')).toHaveLength(0);
    expect(box.buttons()).toEqual([]);
    expect(plain(box.textContent)).toContain(nl('settings.usage.prof_note'));
  });

  it('the plan run did not reach the temperature yet: no data, no error', () => {
    const box = appliances({ smart: true, cap: CAP_ON, runs: RUNS_ON });
    const temp = rows(box)[2]!;
    expect(temp.head).toBe('Buitentemperatuur · nog geen gegevens');
    expect(temp.text).toContain(pf('nodata'));
    // Damaged parts do not break the card either.
    const odd = appliances({ smart: true, cap: null, runs: 7, temp: 'x' });
    expect(rows(odd).map(x => x.state)).toEqual([
      'pf-dot pf-wait',
      'pf-dot pf-wait',
      'pf-dot pf-wait',
    ]);
  });

  it('the jump to the switch goes to its line bij Instellen, Accu', () => {
    const s = openSettings();
    s.api['GET /appliances'] = () => ({
      ready: false,
      views: [],
      settings: { devices: {} },
      usage: null,
      profile: {
        werkdag: flat(300),
        weekend: flat(400),
        n: { werkdag: 20, weekend: 8 },
        insights: 0,
        kwh: { werkdag: 7.2, weekend: 9.6 },
        last: null,
        tune: { smart: true, cap: CAP_ON, runs: RUNS_ON, temp: TEMP_NONE },
      },
      holidays: [],
    });
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(null),
      device: null,
      solarAdvice: null,
      cold: null,
      profile: { smart: true },
    });
    s.page.showTab(s.homey, 'appliances');
    s.byId('usageProfile').press('Naar Instellen, Accu');
    expect(s.byId('tab-settings').hidden).toBe(false);
    // Final review 0.5.6 (page-6): no fold to open; the tick is in sight.
    const line = s.byId('psProfile');
    let scrolled = 0;
    (line as unknown as { scrollIntoView: () => void }).scrollIntoView = () =>
      scrolled++;
    s.timeouts();
    expect(scrolled).toBeGreaterThan(0);
    expect(line.contains(s.byId('psSmart'))).toBe(true);
  });
});

function settingsTab(profile?: { smart: boolean }): SettingsPage {
  // The page's tags inside each other, so a change reaches the listeners
  // of its tab as in a browser.
  const s = openSettings({ nested: true });
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    solarAdvice: null,
    cold: null,
    ...(profile ? { profile } : {}),
  });
  s.page.showTab(s.homey, 'settings');
  return s;
}
const tick = (s: SettingsPage, on: boolean): void => {
  const cb = s.byId('psSmart');
  cb.checked = on;
  cb.fire('change');
};

describe('Instellen, Accu: the switch "Slim verbruiksprofiel" (0.5.6)', () => {
  it('one line under Fijnafstelling: the tick, the rest behind "Meer uitleg"', () => {
    // Final review 0.5.6 (page-6): it was a fold holding one card with one
    // tick. Now the tick itself is in sight and says on or off.
    const s = settingsTab({ smart: true });
    const line = s.byId('psProfile');
    expect(line.tag).toBe('div');
    expect(line.className).toBe('device pf-switch');
    expect(s.page.document.getElementById('psFold-profile')).toBeNull();
    expect(s.byId('psSmart').checked).toBe(true);
    expect(s.byId('psSmart').type).toBe('checkbox');
    // In sight: the tick with its name, and the line you tap for more.
    expect(line.children.map(c => (typeof c === 'string' ? c : c.tag))).toEqual(
      ['label', 'details']
    );
    expect(plain((line.children[0] as FakeEl).textContent)).toBe(
      'Slim verbruiksprofiel'
    );
    const more = line.querySelector('details')!;
    expect(more.open).toBe(false);
    expect(more.querySelector('summary')!.textContent).toBe('Meer uitleg');
    expect(plain(more.textContent)).toContain(
      plain(nl('settings.usage.opt_smart_hint'))
    );
    expect(plain(more.textContent)).toContain('bij Inzicht, Apparaten');
    expect(more.buttons()).toEqual(['Naar Inzicht, Apparaten']);
    // After the groups of numbers and the line for more batteries, before
    // the pointer to the tariff.
    const ids = s
      .byId('psGroups')
      .children.filter((c): c is FakeEl => typeof c !== 'string')
      .map(c => c.id)
      .filter(Boolean);
    expect(ids.slice(-2)).toEqual(['psProfile', 'psMoved']);
    // The style that keeps both on one line exists.
    const css = readFileSync('settings/index.html', 'utf8');
    expect(css).toMatch(/\.pf-switch \{\s*display: flex;\s*flex-wrap: wrap;/);
  });

  it('switched off before: the tick is off', () => {
    const s = settingsTab({ smart: false });
    expect(s.byId('psSmart').checked).toBe(false);
  });

  it('an app answer of 0.5.5 without the field: on, and another save stores nothing new', () => {
    const s = settingsTab();
    expect(s.byId('psSmart').checked).toBe(true);
    typeIn(s.byId('ps-ownW'), '40');
    expect('profileOptions' in s.settings).toBe(false);
    expect(s.settings.planSettings).toEqual({ ownW: 40 });
  });

  it('a tap on the tick is saved at once, with a way back', () => {
    const s = settingsTab({ smart: true });
    expect(s.byId('ux3Bar').hidden).toBe(true);
    tick(s, false);
    expect(s.settings.profileOptions).toEqual({ smart: false });
    expect(said(s)).toBe(
      'Slim verbruiksprofiel: uit. ' + nl('settings.change.plan')
    );
    expect(s.page.dirtyTab).toBe(null);
    // The numbers of the plan are left alone.
    expect('planSettings' in s.settings).toBe(false);
    takeBack(s);
    expect(s.byId('psSmart').checked).toBe(true);
    expect('profileOptions' in s.settings).toBe(false);
  });

  it('on again: stored as on', () => {
    const s = settingsTab({ smart: false });
    tick(s, true);
    expect(s.settings.profileOptions).toEqual({ smart: true });
  });

  it('a wrong number on the sheet does not hold up the switch', () => {
    const s = settingsTab({ smart: true });
    typeIn(s.byId('ps-ownW'), '99999');
    expect(said(s)).toContain('Niet opgeslagen.');
    tick(s, false);
    expect(s.settings.profileOptions).toEqual({ smart: false });
    expect('planSettings' in s.settings).toBe(false);
    expect(s.byId('ps-ownW').value).toBe('99999'); // still there to repair
  });

  it('the switch cannot be stored: said in red, the tick is back', () => {
    const s = settingsTab({ smart: true });
    delete s.api['POST /page/change'];
    tick(s, false);
    giveUp(s);
    expect(said(s)).toContain('Niet opgeslagen: Slim verbruiksprofiel.');
    expect(s.byId('ux3BarMsg').className).toBe('bad');
    expect(s.byId('psSmart').checked).toBe(true);
    expect('profileOptions' in s.settings).toBe(false);
  });
});

describe('the texts of the smart profile', () => {
  it('both languages have the same keys and placeholders', () => {
    const a = group('nl', 'proftune');
    const b = group('en', 'proftune');
    expect(Object.keys(a).length).toBeGreaterThan(15);
    expect(Object.keys(b)).toEqual(Object.keys(a));
    const holes = (s: string): string[] => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const k of Object.keys(a)) {
      expect(b[k], k).not.toBe('');
      expect(holes(b[k]!), k).toEqual(holes(a[k]!));
    }
    // The texts of the core this card shows, in both languages too.
    const used = [
      'tune_title',
      'tune_off',
      'tune_cap_on',
      'tune_cap_check',
      'tune_cap_few',
      'tune_cap_nogain',
      'tune_runs_on',
      'tune_runs_none',
      'tune_runs_few',
      'tune_runs_skipped',
      'tune_runs_skipped1',
      'tune_temp_on',
      'tune_temp_day_more',
      'tune_temp_day_less',
      'tune_temp_none',
      'tune_temp_nogain',
      'tune_temp_wait',
      'tune_temp_few',
      'tune_temp_flat',
      'opt_smart',
      'opt_smart_hint',
    ];
    const un = group('nl', 'usage');
    const ue = group('en', 'usage');
    for (const k of used) {
      expect(typeof un[k], k).toBe('string');
      expect(typeof ue[k], k).toBe('string');
      expect(holes(ue[k]!), k).toEqual(holes(un[k]!));
    }
  });

  it('the temperature texts open with the name of the part, in both languages', () => {
    // pfBare takes that name off; a text that stops doing so shows it twice.
    for (const lang of ['nl', 'en']) {
      const name = group(lang, 'proftune').temp!;
      const u = group(lang, 'usage');
      for (const k of [
        'tune_temp_none',
        'tune_temp_nogain',
        'tune_temp_wait',
        'tune_temp_few',
        'tune_temp_flat',
      ]) {
        expect(u[k]!.startsWith(name + ': '), `${lang} ${k}`).toBe(true);
      }
    }
  });

  it('no internal word or English term in the Dutch texts', () => {
    const all = Object.values(group('nl', 'proftune')).join(' ');
    expect(all).not.toMatch(
      /gemeten|loadAdj|few_days|no_relation|gate|slope|fit\b|smart\b|outlier/i
    );
  });
});
