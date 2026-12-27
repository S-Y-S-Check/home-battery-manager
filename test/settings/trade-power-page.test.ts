import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import { tradeView } from '../../lib/ems/trade';
import {
  openSettings,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * Owner, 17-12: "Vermogen bij handelen" on tab Instellingen, next
 * to the discharge power, with a plain warning above 800 W while the
 * battery shares a group; the same warning with the trade explanation on
 * tab Sturing en schema. A warning, never a block.
 */

const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');

const WARN_1100 =
  'Let op: de accu deelt een groep in de meterkast en verkoopt met 1.100 W, meer dan de veilige 800 W.';

describe('Instellen, Accu: the setting and its warning', () => {
  function open(
    saved: Record<string, unknown> | undefined,
    shared: boolean | null
  ): SettingsPage {
    const s = openSettings();
    if (saved) s.settings.planSettings = saved;
    s.api['GET /plan/settings'] = () => {
      const read = readPlanSettings(s.settings.planSettings);
      return {
        defs: SETTING_DEFS,
        ...read,
        device: null,
        solarAdvice: null,
        cold: null,
        // An app before this setting sends no `trade`.
        ...(shared === null ? {} : { trade: tradeView(read.values, shared) }),
      };
    };
    s.page.showTab(s.homey, 'settings');
    return s;
  }
  const card = (s: SettingsPage): FakeEl =>
    s.byId('ps-tradeW').closest('.device')!;
  const note = (s: SettingsPage): FakeEl => s.byId('psTradeNote');
  const type = (s: SettingsPage, id: string, value: string): void => {
    s.byId(id).value = value;
    (s.byId('psGroups') as unknown as { oninput: () => void }).oninput();
  };

  it('stands in the group for trading, with 800 W and what it does', () => {
    const s = open({ dischargeW: 1100 }, true);
    const text = plain(card(s).textContent);
    expect(text).toContain('Vermogen bij handelen (W)');
    expect(text).toContain('standaard: 800');
    expect(text).toContain('nooit meer dan het Ontlaadvermogen');
    expect(text).toContain('de veilige waarde zolang de accu een groep');
    expect(text).toContain('“On Grid Output”');
    expect(s.byId('ps-tradeW').value).toBe('800');
    const heads = s
      .byId('psGroups')
      .all()
      .filter(x => x.className === 'head')
      .map(x => x.textContent);
    // 0.5.6: the discharge power is checked once, at the top; the
    // power of a sale stands with the other number for trading, in its own
    // closed group.
    expect(heads.indexOf('Vermogen bij handelen (W)')).toBeGreaterThan(
      heads.indexOf('Ontlaadvermogen (W)')
    );
    expect(heads.indexOf('Minimale winst per kWh bij handelen (€/kWh)')).toBe(
      heads.indexOf('Vermogen bij handelen (W)') + 1
    );
    expect(card(s).closest('details')!.id).toBe('psFold-trade');
    // The default on a shared group: nothing to warn about.
    expect(note(s).hidden).toBe(true);
    expect(note(s).textContent).toBe('');
  });

  it('warns while typing above 800 W on a shared group, not on its own', () => {
    const s = open({ dischargeW: 1100 }, true);
    type(s, 'ps-tradeW', '1100');
    expect(note(s).hidden).toBe(false);
    expect(plain(note(s).textContent)).toContain(WARN_1100);
    expect(plain(note(s).textContent)).toContain(
      'Zet het Vermogen bij handelen op 800 W, of geef de accu een eigen groep.'
    );
    type(s, 'ps-tradeW', '800');
    expect(note(s).hidden).toBe(true);
    const own = open({ dischargeW: 1100, tradeW: 1100 }, false);
    expect(own.byId('ps-tradeW').value).toBe('1100');
    expect(note(own).hidden).toBe(true);
  });

  it('says what a value above the discharge power does', () => {
    const s = open({ dischargeW: 1100, tradeW: 1500 }, true);
    const text = plain(note(s).textContent);
    expect(text).toContain(
      'Hoger dan het Ontlaadvermogen (1.100 W): de accu verkoopt met hooguit 1.100 W.'
    );
    // It sells 1 100 W on a shared group: warned for that.
    expect(text).toContain(WARN_1100);
    // A lower discharge power typed: what it sells follows.
    type(s, 'ps-dischargeW', '800');
    expect(plain(note(s).textContent)).toBe(
      'Hoger dan het Ontlaadvermogen (800 W): de accu verkoopt met hooguit 800 W.'
    );
  });

  it('an empty or odd field and an app without the group: no warning, no error', () => {
    const s = open({ dischargeW: 1100 }, null);
    type(s, 'ps-tradeW', '1100');
    expect(note(s).hidden).toBe(true); // the group is not known
    const t = open(undefined, true);
    type(t, 'ps-tradeW', '');
    expect(note(t).hidden).toBe(true);
    type(t, 'ps-tradeW', 'abc');
    expect(note(t).hidden).toBe(true);
  });

  it('review: follows the group saved on tab Sturing, without reopening the page', () => {
    // The page keeps tab Instellingen once drawn; before the review its
    // warning kept the group of when it was drawn (own: no warning).
    const s = open({ dischargeW: 1100, tradeW: 1100 }, false);
    expect(note(s).hidden).toBe(true);
    s.settings.emsGroup = {
      shared: false,
      amps: 16,
      plugs: [],
      intervene: false,
    };
    s.api['GET /group'] = () => ({
      settings: s.settings.emsGroup,
      plugs: [],
      view: null,
    });
    const tick = (v: 'own' | 'shared'): void => {
      s.page.showTab(s.homey, 'schedule');
      const all = s.page.document.querySelectorAll(
        'input[name="grpShared"]'
      ) as FakeEl[];
      for (const r of all) r.checked = r.value === v;
      s.byId('grpCard').fire(
        'change',
        all.find(x => x.value === v)!
      );
      s.timeouts(); // the group saves itself
      expect(s.settings.emsGroup).toMatchObject({ shared: v === 'shared' });
      s.page.showTab(s.homey, 'settings');
    };
    tick('shared');
    expect(note(s).hidden).toBe(false);
    expect(plain(note(s).textContent)).toContain(WARN_1100);
    tick('own');
    expect(note(s).hidden).toBe(true);
  });

  it('saves a changed value, and only then', () => {
    const s = open({ dischargeW: 1100 }, true);
    // Typed in and typed back, then left (a browser tells of no change):
    // nothing goes to the app.
    const field = s.byId('ps-tradeW');
    const was = field.value;
    for (const v of ['900', was]) {
      field.value = v;
      field.fire('input');
    }
    field.fire('blur');
    expect(s.asked).not.toContain('POST /page/change');
    expect(s.settings.planSettings).toEqual({ dischargeW: 1100 });
    typeIn(s.byId('ps-tradeW'), '1100');
    expect(s.settings.planSettings).toEqual({ dischargeW: 1100, tradeW: 1100 });
  });
});

describe('tab Sturing: the trade explanation', () => {
  function open(
    tradeW: number | undefined,
    shared: boolean,
    withTrade = true
  ): SettingsPage {
    const s = openSettings();
    s.settings.emsSchedule = { base: 'trade', blocks: [] };
    s.settings.emsGroup = { shared, amps: 16, plugs: [], intervene: false };
    s.api['GET /group'] = () => ({
      settings: s.settings.emsGroup,
      plugs: [],
      view: null,
      ...(withTrade
        ? {
            trade: tradeView(
              readPlanSettings({
                dischargeW: 1100,
                ...(tradeW === undefined ? {} : { tradeW }),
              }).values,
              (s.settings.emsGroup as { shared: boolean }).shared
            ),
          }
        : {}),
    });
    s.page.showTab(s.homey, 'schedule');
    return s;
  }
  const box = (s: SettingsPage): FakeEl => s.byId('schTrade');
  /** What is in sight with the explanation folded. */
  const inSight = (s: SettingsPage): string =>
    plain(
      box(s)
        .all()
        .filter(x => x.tag === 'p' && x.parent === box(s))
        .map(x => x.textContent)
        .join(' ')
    );
  const radio = (s: SettingsPage, v: 'own' | 'shared'): void => {
    const all = s.page.document.querySelectorAll(
      'input[name="grpShared"]'
    ) as FakeEl[];
    expect(all).toHaveLength(2);
    for (const r of all) r.checked = r.value === v;
    // As in the page, where the radio is inside the card.
    s.byId('grpCard').fire(
      'change',
      all.find(x => x.value === v)!
    );
  };

  it('the default on a shared group: the power named, no warning', () => {
    const s = open(undefined, true);
    expect(box(s).hidden).toBe(false);
    const text = plain(box(s).textContent);
    expect(text).toContain(
      'De accu verkoopt met het Vermogen bij handelen (Instellen, Accu, standaard 800 W), nu 800 W, nooit met meer dan het Ontlaadvermogen.'
    );
    expect(text).toContain(
      '800 W is de veilige waarde zolang de accu een groep'
    );
    expect(text).not.toContain('Hooguit 800 W');
    expect(text).not.toMatch(/\{\w+\}/);
    expect(inSight(s)).toBe('');
    expect(box(s).querySelector('details')!.open).toBe(false);
  });

  it('1,100 W on a shared group: a warning in sight, outside the folded text', () => {
    const s = open(1100, true);
    expect(inSight(s)).toContain(WARN_1100);
    expect(plain(box(s).textContent)).toContain('nu 1.100 W');
    // The group's choice on screen counts at once, saved or not.
    radio(s, 'own');
    expect(inSight(s)).toBe('');
    radio(s, 'shared');
    expect(inSight(s)).toContain(WARN_1100);
  });

  it('a circuit of its own: no warning; an app without the power: no number', () => {
    expect(inSight(open(1100, false))).toBe('');
    const old = open(1100, true, false);
    const text = plain(box(old).textContent);
    expect(text).toContain(
      'De accu verkoopt met het Vermogen bij handelen (Instellen, Accu, standaard 800 W), nooit'
    );
    expect(inSight(old)).toBe('');
  });

  it('another strategy: nothing, whatever the power', () => {
    const s = open(1100, true);
    const base = s.byId('schBase') as FakeEl & { onchange: () => void };
    base.value = 'ems';
    base.onchange();
    expect(box(s).hidden).toBe(true);
    expect(box(s).textContent).toBe('');
  });
});

describe('the texts in nl and en', () => {
  const load = (lang: string) =>
    JSON.parse(
      readFileSync(
        path.join(__dirname, '../../locales', `${lang}.json`),
        'utf8'
      )
    ) as { settings: Record<string, Record<string, string>> };
  const NEW: Array<[string, string]> = [
    ['plan_settings', 'tradeW'],
    ['plan_settings', 'tradeW_help'],
    ['plan_settings', 'sunpura_tradeW'],
    ['strategies', 'd_trade'],
    ['strategies', 'd_trade_warn'],
    ['schedule', 'sd_trade'],
    ['trade', 'cap'],
    ['trade', 'cap_now'],
    ['trade', 'cap_group'],
    ['trade', 'warn'],
    ['trade', 'over'],
  ];
  const holes = (t: string): string[] => (t.match(/\{\w+\}/g) ?? []).sort();

  it('both have every new text, with the same {…} to fill', () => {
    const nl = load('nl').settings;
    const en = load('en').settings;
    for (const [o, k] of NEW) {
      expect(typeof nl[o]![k], `nl ${o}.${k}`).toBe('string');
      expect(typeof en[o]![k], `en ${o}.${k}`).toBe('string');
      expect(holes(en[o]![k]!), `${o}.${k}`).toEqual(holes(nl[o]![k]!));
    }
    expect(holes(nl.trade!.warn!)).toEqual(['{safe}', '{safe}', '{w}']);
    // The reason "because it shares a group" is gone in both.
    for (const t of [nl, en]) {
      expect(t.strategies).not.toHaveProperty('d_trade_shared');
      expect(t.schedule!.sd_trade).not.toMatch(
        /800 W (als|when) the|Hooguit 800|At most 800/
      );
      expect(t.trade!.cap).not.toMatch(/^(Hooguit|At most) 800/);
    }
    expect(en.plan_settings!.tradeW).toBe('Power when trading');
  });
});
