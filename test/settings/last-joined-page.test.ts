import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  choose,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, the last round, where its parts meet: Vandaag and the faults, the
 * costs, Sturing and Instellen, one pattern, the numbers. Each was right by
 * itself; this is what only shows with all of them in one page.
 */

type Texts = Record<string, Record<string, string>>;
const NL = JSON.parse(readFileSync('locales/nl.json', 'utf8')) as {
  settings: Texts;
};
const textOf = (key: string): string => {
  const [, group, k] = key.split('.');
  return NL.settings[group!]?.[k!] ?? '';
};
/** The page with the fixed texts of its own tags, as Homey puts them in. */
function page(saved: Record<string, unknown> = {}): SettingsPage {
  const s = openSettings({ nested: true });
  Object.assign(s.settings, saved);
  const { body } = s.page.document as { body: FakeEl };
  for (const x of body.all())
    if (x.attrs['data-i18n']) x.textContent = textOf(x.attrs['data-i18n']);
  s.page.loadLevel(s.homey);
  s.page.steerStored(s.homey);
  return s;
}
/** What stands on a sheet, from the top down. */
function read(x: FakeEl): string {
  if (x.hidden || /^(script|style)$/.test(x.tag)) return '';
  return x.children
    .map(c => (typeof c === 'string' ? c : ` ${read(c)} `))
    .join('');
}

describe('"noodstroomreserve": the first time on a sheet with its everyday name', () => {
  const WORD = /noodstroomreserve/i;
  const FULL = /reserve voor stroomuitval \(noodstroomreserve/i;
  const first = (text: string): string => {
    const i = text.search(WORD);
    return i < 0 ? '' : text.slice(Math.max(0, i - 28), i + 18);
  };

  it.each(['full', 'simple'])('Sturing, whatever the strategy (%s)', level => {
    const s = page({ pageLevel: level });
    s.page.showTab(s.homey, 'schedule');
    const pick = s.byId('schBase');
    const all = pick.querySelectorAll('option').map(o => o.value);
    expect(all.length).toBeGreaterThan(5);
    let said = 0;
    for (const base of all) {
      choose(pick, base);
      if (/noodstroomreserve/.test(read(s.byId('schBaseText')))) said++;
      expect(first(read(s.byId('tab-schedule'))), base).toMatch(FULL);
    }
    expect(said).toBeGreaterThan(3);
  });
  it('Hulp', () => {
    const s = page();
    s.page.showTab(s.homey, 'help');
    expect(first(read(s.byId('tab-help')))).toMatch(FULL);
  });
  it('the sentences that can come first on Vandaag, Kosten and Meldingen', () => {
    for (const k of [
      'notify.kind_weather_note',
      'tower.res',
      'shadow.intro',
      'perfect.note',
      'cost.card_note',
      'planview.sent_res',
      'planview.then_res',
    ])
      expect(first(textOf(`settings.${k}`)), k).toMatch(FULL);
  });
});

describe('Hulp: one button opens all chapters, in sight on both levels', () => {
  it.each(['full', 'simple'])(
    'not inside the contents that fold (%s)',
    level => {
      const s = page({ pageLevel: level });
      s.page.showTab(s.homey, 'help');
      s.page.sheetRun();
      // The contents are a line now, on both levels.
      const index = s
        .byId('tab-help')
        .querySelector('[data-part="help:index"]')!;
      expect(index.open).toBe(false);
      const all = s.byId('helpAll');
      expect(index.contains(all)).toBe(false);
      const kids = s
        .byId('helpBody')
        .children.filter((x): x is FakeEl => typeof x !== 'string');
      // Right under it, before the first group of chapters.
      expect(kids.indexOf(all)).toBe(kids.indexOf(index) + 1);
      expect(kids[kids.indexOf(all) + 1]!.className).toContain('help-group');
      all.press(textOf('settings.help.all_open'));
      expect(s.byId('help-plan').open).toBe(true);
      // The button of the other sheets is not there as well.
      expect(s.byId('shAll').hidden).toBe(true);
    }
  );
});

describe('Hulp, Er gaat iets mis: "Bekijk de laatste opdracht" has a place to land', () => {
  it('without a battery that has reported, too', () => {
    const s = page();
    s.page.renderDevices(s.homey, {}, null);
    const says = s.byId('lastCommand');
    expect(s.byId('devices').contains(says)).toBe(true);
    expect(says.textContent).toBe(textOf('settings.data.no_batteries'));
  });
});

describe('Meterkast: chosen here or on another device', () => {
  const NONE = { shared: false, amps: 16, plugs: [], intervene: false };
  /** The sheet, open, on a Homey where nobody chose the group yet. */
  function fuse(first?: (s: SettingsPage) => void) {
    const s = openSettings({ nested: true, first });
    s.api['GET /group'] = () => ({
      settings: s.settings.emsGroup ?? NONE,
      plugs: [],
      view: null,
    });
    s.page.showTab(s.homey, 'fuse');
    const radio = (v: string): FakeEl =>
      (
        s.page.document.querySelectorAll('input[name="grpShared"]') as FakeEl[]
      ).find(x => x.value === v)!;
    const chosen = (): string[] =>
      ['own', 'shared'].filter(v => radio(v).checked);
    return { s, radio, chosen, line: () => s.byId('grpSum').textContent };
  }
  const say = (k: string): string => textOf(`settings.group.${k}`);

  it.each([
    [{ ...NONE, shared: true }, 'shared'],
    [{ ...NONE }, 'own'],
  ])('a page that stood open shows it at its next look (%#)', (there, v) => {
    const { s, chosen, line } = fuse();
    expect(chosen()).toEqual([]);
    expect(line()).toBe(say('sum_unset'));
    // Every half minute, and nobody chose: still nothing looks chosen.
    s.page.refreshGroup(s.homey);
    expect(chosen()).toEqual([]);
    s.settings.emsGroup = there;
    s.page.refreshGroup(s.homey);
    expect(chosen()).toEqual([v]);
    expect(line()).not.toBe(say('sum_unset'));
  });

  it('a tap while the page still asks whether it was ever chosen stays', () => {
    const held: Array<() => void> = [];
    const { s, radio, chosen, line } = fuse(p => {
      const homey = p.homey as {
        get: (k: string, done: (e: unknown, v?: unknown) => void) => void;
      };
      const get = homey.get.bind(homey);
      homey.get = (k, done) =>
        k === 'emsGroup'
          ? void held.push(() => done(null, null))
          : get(k, done);
    });
    expect(held).toHaveLength(1);
    const own = radio('own');
    own.checked = true;
    s.byId('grpCard').fire('change', own);
    held.splice(0).forEach(f => f()); // the answer of before the tap
    s.timeouts();
    expect(chosen()).toEqual(['own']);
    expect(line()).toContain(say('own'));
    expect(s.settings.emsGroup).toMatchObject({ shared: false });
  });
});
