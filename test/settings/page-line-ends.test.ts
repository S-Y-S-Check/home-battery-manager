import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  nl,
  openSettings,
  said,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.2: small points of the page. "Leeg" in the legend of the
 * day, the swatch of an empty row in the dark week grid, a number that
 * stays with its unit, formulas that do not end a line on their sign, the
 * feed-in amount with a comma, and the words above the table of tables.
 */

const root = path.join(__dirname, '../..');
const NBSP = String.fromCharCode(160);
const read = (s: string): string => s.split(NBSP).join(' ');

type Texts = { [k: string]: string | Texts };
const TEXTS: Record<string, Texts> = Object.fromEntries(
  ['nl', 'en'].map(l => [
    l,
    JSON.parse(
      readFileSync(path.join(root, `locales/${l}.json`), 'utf8')
    ) as Texts,
  ])
);
const textOf = (lang: string, key: string): string =>
  key
    .split('.')
    .reduce<string | Texts>((o, k) => (o as Texts)[k]!, TEXTS[lang]!) as string;

describe('“Leeg” in the legend of the day', () => {
  const Q = 900_000;
  const at = (h: number, d = 18): number => new Date(2026, 11, d, h).getTime();
  const NOW = at(14) + 60_000;
  /** From 14:00 to 24:00; empty = at the lower limit all the time. */
  const shadow = (empty: boolean) => {
    const soc = empty ? 10 : 60;
    const rows = [];
    for (let t = at(14); t < at(0, 19); t += Q) {
      rows.push({ t, a: 'SELF', soc, p: 0.3 });
    }
    return {
      status: {
        lastRunAt: NOW - 60_000,
        last: {
          a0: 'SELF',
          soc0: soc,
          soc,
          res: 0,
          min: 10,
          blocks: `18-12 14:00-00:00 SELF ${soc}%`,
        },
        plan: { rows },
      },
    };
  };

  it.each([true, false])('empty quarters: %s', empty => {
    const s = openSettings({ nowMs: NOW });
    const box = s.page.document.createElement('div') as FakeEl;
    s.page.tdShape(s.homey, shadow(empty), box, 343);
    const legend = box
      .querySelector('.td-legend')!
      .children.map(x => read((x as FakeEl).textContent));
    expect(legend[0]).toBe(
      nl('settings.day.' + (empty ? 'name_empty' : 'name_keep'))
    );
  });
});

describe('the week grid in the dark theme', () => {
  it('the swatch of an empty row has an outline', () => {
    const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
    const rule = /\.ov-sw\[data-fill='rgba\(128,128,128,0\.12\)'\] \{([^}]*)\}/;
    expect(rule.exec(html)?.[1]).toMatch(/box-shadow: inset 0 0 0 1px #/);
  });
});

describe('a number stays with its unit', () => {
  it.each(['schatting ≤ 40 MB/dag', '70 B/rij', '12 kB', '≥ 3 GB'])(
    '%s',
    text => {
      const out = openSettings().page.keepUnits(text) as string;
      expect(read(out)).toBe(text);
      expect(out).not.toMatch(/[≤≥] \d|\d (B|kB|MB|GB)/);
    }
  );
});

describe('formulas do not end a line on their sign', () => {
  it.each(['nl', 'en'])('the fixed texts on Prijzen (%s)', lang => {
    for (const k of [
      'pricehelp.homey_words',
      'pricehelp.example',
      'feedin.v_fee',
      'feedin.v_bonus',
      'feedin.v_bonus_fee',
      'feedin.v_both',
      'feedin.over_price_fee',
    ]) {
      const t = textOf(lang, 'settings.' + k);
      expect(t, k).toMatch(/[+×]/);
      expect(t, k).not.toMatch(/[+−×=€] /);
    }
  });

  it('a formula of Homey Energie: by style, the text stays as it is', () => {
    const s = openSettings();
    const text = 'Nu: {{ (0.1081 + [[price]]) * 1.21 - 0.01 }}. En 15-12.';
    const p = s.page.formulaInto(s.page.el('p'), text) as FakeEl;
    // Copied from here into Homey: no special spaces.
    expect(p.textContent).toBe(text);
    expect(p.querySelectorAll('.fm-keep').map(x => x.textContent)).toEqual([
      '+ [[price]])',
      '* 1.21',
      '- 0.01',
    ]);
  });
});

describe('the feed-in amount after net metering', () => {
  const open = (lang: string, saved: Record<string, unknown>): SettingsPage => {
    const s = openSettings();
    s.settings.planSettings = saved;
    s.page.NUM_EN = lang === 'en';
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(s.settings.planSettings),
    });
    s.page.renderTariff(s.homey, null);
    return s;
  };

  it.each([
    ['nl', '0,07'],
    ['en', '0.07'],
  ])('%s shows %s', (lang, shown) => {
    const f = open(lang, { exportEur: 0.07 }).byId('tar-exportEur');
    expect(f.value).toBe(shown);
    expect((f as unknown as { type: string }).type).toBe('text');
  });

  it.each(['0,08', '0.08', ' 0,08 '])('%s is saved as the number', typed => {
    const s = open('nl', { exportEur: 0.07, ownW: 33 });
    typeIn(s.byId('tar-exportEur'), typed);
    expect(s.settings.planSettings).toEqual({ exportEur: 0.08, ownW: 33 });
    // Never a word about the battery: this price is only for the sums.
    expect(said(s)).toBe(
      nl('settings.plan_settings.exportEur') +
        ': 0,08 €/kWh (was 0,07 €/kWh). ' +
        nl('settings.change.plan_next')
    );
  });

  it.each(['', 'abc', '1,2,3', '99'])('"%s" is refused', typed => {
    const s = open('nl', { exportEur: 0.07 });
    typeIn(s.byId('tar-exportEur'), typed);
    expect(s.settings.planSettings).toEqual({ exportEur: 0.07 });
    expect(said(s)).toContain('Niet opgeslagen.');
    expect(said(s)).toContain(nl('settings.plan_settings.exportEur'));
    // Left like that: the stored one is back.
    s.page.showTab(s.homey, 'overview');
    expect(s.byId('tar-exportEur').value).toBe('0,07');
  });
});

describe('Hulp, Systeem: the words above the tables', () => {
  it.each([
    ['nl', ['', 'rijen', 'oudste', 'nieuwste']],
    ['en', ['', 'rows', 'oldest', 'newest']],
  ])('%s', (lang, head) => {
    const s = openSettings();
    const homey = { ...s.homey, __: (k: string) => textOf(lang, k) };
    s.page.renderDatabase(homey, {
      storage: {
        layer: 1,
        attempts: [],
        stats: { bytes: 1, walBytes: 1, tables: { raw: { rows: 5 } } },
      },
      recorder: { errors: [] },
      growth: {},
      webApi: {},
      summary: {},
      lastValues: [],
      events: [],
      memory: {},
    });
    const rows = s
      .byId('database')
      .querySelectorAll('tr')
      .map(tr =>
        tr.childNodes.map(c => (typeof c === 'string' ? c : c.textContent))
      );
    expect(rows).toContainEqual(head);
  });
});
