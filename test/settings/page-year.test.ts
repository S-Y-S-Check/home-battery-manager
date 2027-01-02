import { describe, expect, it } from 'vitest';
import type { CostDay } from '../../lib/ems/cost-periods';
import {
  FEED_IN_CHECKED,
  FEED_IN_PRESETS,
  readFeedIn,
} from '../../lib/ems/feed-in';
import { energyTaxChange } from '../../lib/ems/energy-tax';
import type { EnergyDay } from '../../lib/ems/year-energy';
import { yearOverview, yearTitle } from '../../lib/ems/year-overview';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/** 0.4.29: the public holidays, the year overview and the tax of 2027. */

const plain = (text: string): string =>
  text
    .replace(/\u00a0/g, ' ')
    .replace(/\u2011/g, '-')
    .replace(/\u2060/g, '');

describe('last year’s energy tax in the purchase formula (0.6.9)', () => {
  const open = (energyTax: unknown) => {
    const s = openSettings();
    const prices = { intervalMin: 15, formula: 'x', now: null, days: [] };
    s.page.renderPrices(s.homey, { prices, energyTax }, null);
    return s.byId('prices');
  };
  const CHANGE = energyTaxChange({
    formula: '(0.1081 + [[price]]) * 1.21',
    date: '2027-01-01',
    timeZone: 'Europe/Amsterdam',
  });

  it('says what the formula has to be, ready to copy', () => {
    const box = open(CHANGE);
    const text = plain(box.textContent);
    expect(text).toContain(
      'Sinds 1 januari 2027 is de energiebelasting € 0,08802 per kWh (was € 0,09161, zonder btw).'
    );
    expect(text).toContain('± 0,44 cent te duur');
    expect(box.querySelectorAll('.ph-code').map(n => n.textContent)).toEqual([
      '{{ (0.1045 + [[price]]) * 1.21 }}',
    ]);
    expect(text).toContain('Nu staat er: {{ (0.1081 + [[price]]) * 1.21 }}.');
    expect(text).not.toMatch(/\{[a-z]+\}/);
  });

  it('is not there without a change to make', () => {
    for (const none of [null, undefined, {}]) {
      expect(open(none).querySelectorAll('.ph-code')).toHaveLength(0);
    }
  });
});

describe('a public holiday', () => {
  const XMAS = {
    date: '2026-12-25',
    nl: 'Eerste kerstdag',
    en: 'Christmas Day',
    inPlan: true,
  };
  const LINE =
    'vr 25-12 is Eerste kerstdag: de app rekent met het verbruik van een weekenddag.';
  const plan = (holidays: object[] | undefined): string => {
    const s = openSettings();
    s.page.renderShadow(s.homey, {
      status: {
        lastRunAt: 1,
        last: {
          a0: 'SELF',
          soc0: 30,
          soc: 30,
          n: 60,
          cellT: null,
          prof: 'w11 e6',
          blocks: '25-12 00:00-00:00 SELF 10%',
        },
        ...(holidays ? { holidays } : {}),
      },
    });
    return plain(s.byId('shadow').textContent);
  };

  it('tab Plan names it when the plan reaches it', () => {
    expect(plan([XMAS])).toContain(LINE);
    expect(plan([{ ...XMAS, inPlan: false }])).not.toContain('kerstdag');
    // An ordinary day, and a status without it (just after an update).
    expect(plan([])).not.toContain('weekenddag.');
    expect(plan(undefined)).not.toContain('weekenddag.');
  });

  it('the chart bij Inzicht, Apparaten too, today or tomorrow', () => {
    const open = (holidays: object[] | undefined): string => {
      const s = openSettings();
      const flat = (w: number) => Array<number>(24).fill(w);
      s.api['GET /appliances'] = () => ({
        ready: false,
        views: [],
        settings: { devices: {} },
        usage: null,
        profile: {
          werkdag: flat(300),
          weekend: flat(400),
          n: { werkdag: 5, weekend: 2 },
          insights: 0,
          kwh: { werkdag: 7.2, weekend: 9.6 },
          last: null,
        },
        holidays,
      });
      s.page.showTab(s.homey, 'appliances');
      return plain(s.byId('usageProfile').textContent);
    };
    expect(open([{ ...XMAS, inPlan: false }])).toContain(LINE);
    expect(open([])).not.toContain('kerstdag');
    expect(open(undefined)).toContain(nl('settings.usage.prof_note'));
  });
});

describe('the card Jaaroverzicht', () => {
  const dates = Array.from(
    { length: 12 },
    (_, i) => `2026-12-${String(20 + i)}`
  );
  const energy = dates.map((date): EnergyDay => ({
    v: 1,
    date,
    quarters: 96,
    houseKwh: 12.5,
    sunKwh: 0.5,
    sunOutKwh: 0.02,
    gridInKwh: 113.25,
    gridOutKwh: 0.06,
    batteryInKwh: 4,
    batteryOutKwh: 3,
    batteryDcKwh: 0.1,
  }));
  const cost = dates.slice(1).map((date, i): CostDay => ({
    date,
    quarters: 96,
    planned: 96,
    measured: { net: 3 + i / 10 },
    app: { net: 3.4 },
    self: { net: 3.7 },
    none: { cost: 3.6 },
    houseKwh: 12,
    meanPrice: 0.28,
  }));
  const show = (year: unknown): SettingsPage => {
    const s = openSettings();
    s.page.renderCosts(s.homey, { report: { evaluation: [], year } });
    return s;
  };

  it('says what the message says', () => {
    const o = yearOverview(2026, energy, cost)!;
    const s = show(o);
    expect(plain(s.byId('yearTitle').textContent)).toBe(yearTitle(o));
    expect(s.byId('year').hidden).toBe(false);
    const text = plain(s.byId('year').textContent);
    for (const part of [
      'Verbruik van het huis150 kWh',
      'Zon6,0 kWh97 % zelf gebruikt',
      'Uit het net1.359 kWh',
      'Teruggeleverd0,7 kWh',
      'Geleverd door de accu36,0 kWh73 % van wat erin ging',
      'Een kWh kostte gemiddeld€ 0,292',
      'Samen voor 132 kWh (gemeten)€ 38,50€ 1,10 goedkoper dan zonder accu (€ 39,60)',
      'Goedkoopste dagma 21-12 · € 3,00',
      'Duurste dagdo 31-12 · € 4,00',
      'Dagen in de kosten: 11; 1 dag telt niet mee',
    ])
      expect(text).toContain(part);
    expect(text).not.toContain('Gemeten op');
    expect(text).not.toContain('{');
  });

  it('is not there in the other months, nor before 0.4.29 answers', () => {
    for (const none of [null, undefined]) {
      const s = show(none);
      expect(s.byId('yearTitle').hidden).toBe(true);
      expect(s.byId('year').hidden).toBe(true);
      expect(s.byId('year').textContent).toBe('');
    }
  });

  it('only what the app has', () => {
    const o = yearOverview(2026, [], cost)!;
    const text = plain(show(o).byId('year').textContent);
    expect(text.startsWith('Een kWh kostte gemiddeld')).toBe(true);
    const p = yearOverview(2026, energy, [])!;
    expect(plain(show(p).byId('year').textContent)).not.toContain('€');
  });
});

describe('the energy tax of 2027', () => {
  /** The years the calculator offers, of the last card. */
  let years: string[] = [];
  const card = (year: string, now = '2027-01-01T23:30:00+01:00'): string => {
    const s = openSettings({ nowMs: Date.parse(now) });
    s.settings.feedIn = { supplier: 'zonneplan', overrides: {} };
    s.api['GET /feedin'] = () => ({
      presets: FEED_IN_PRESETS,
      checked: FEED_IN_CHECKED,
      unclear: [],
      choice: readFeedIn(s.settings.feedIn),
      rule: null,
      end: '2027-01-01',
      status: null,
    });
    s.page.loadFeedIn(s.homey, true);
    const select = s
      .byId('priceHelp')
      .all()
      .filter(x => x.tag === 'select')[1]!;
    years = (select.children as FakeEl[]).map(o => o.textContent);
    select.value = year;
    select.fire('change');
    const inputs = s
      .byId('priceHelp')
      .all()
      .filter(x => x.tag === 'input');
    expect(inputs[0]!.value).toBe(year === '2027' ? '0,08802' : '0,09161');
    return plain(s.byId('priceHelp').textContent);
  };

  it('the formula with Zonneplan stays 0.1045 (€ 0,02 with VAT)', () => {
    const text = card('2027');
    expect(text).toContain('{{ (0.1045 + [[price]]) * 1.21 }}');
    expect(text).toContain('2027: 0,08802');
    // 0.7.7: a year that is over is no choice any more (owner, 01-01-2027).
    expect(years).toEqual(['2027', nl('settings.pricehelp.year_other')]);
    expect(text).not.toContain('0,09161');
    // In 2026 it was as it was.
    expect(card('2026', '2026-12-15T12:00:00+01:00')).toContain(
      '{{ (0.1081 + [[price]]) * 1.21 }}'
    );
    expect(years.slice(0, 2)).toEqual(['2026', '2027']);
  });

  it('says for whom the double energy tax matters', () => {
    expect(card('2027')).toContain(plain(nl('settings.feedin.g_stored')));
  });
});
