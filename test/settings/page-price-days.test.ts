import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * Owner, 17-12: how dear a whole day is, next to the step of the
 * price now. The app sends a step per day (`symbols.priceDays`,
 * lib/view/symbols.ts: the day's average against the four weeks up to
 * it); the page shows it with its word under the dates of tab Prijzen en
 * kosten, as a line in the day cells of tab Plan and small under the price
 * now in the row Vandaag, and says it is "vergeleken met de afgelopen 4
 * weken" (the step of now is "binnen de dag"). Without it: as before.
 */

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const WJ = String.fromCharCode(8288);
const read = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-').split(WJ).join('');
const svgs = (box: FakeEl, cls: string): FakeEl[] =>
  [box, ...box.all()].filter(
    x =>
      x.tag === 'svg' &&
      (x.getAttribute('class') ?? '').split(' ').includes(cls)
  );
const Q = 900_000;
/** Tue 15-12-2026 at a local time. */
const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(19, 5);
const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
  settings: Record<string, Record<string, string>>;
};

const prices = {
  intervalMin: 15,
  formula: null,
  exportFormula: null,
  now: { price: 0.349, rank: 76, of: 96 },
  days: [
    {
      date: '2026-12-15',
      n: 96,
      avg: 0.324,
      min: 0.279,
      minAt: '03:00',
      max: 0.371,
      maxAt: '18:00',
      start: at(0),
      q: Array<number>(96).fill(0.33),
    },
    {
      date: '2026-12-16',
      n: 96,
      avg: 0.251,
      min: 0.2,
      minAt: '04:00',
      max: 0.36,
      maxAt: '17:45',
      start: at(0, 0, 16),
      q: Array<number>(96).fill(0.25),
    },
  ],
};
/** As GET /ems/shadow sends them: today dear, tomorrow cheap. */
const priceDays = [
  { date: '2026-12-09', step: 3, flat: false, avg: 0.3, days: 20, spread: 0.2 },
  {
    date: '2026-12-10',
    step: 5,
    flat: false,
    avg: 0.41,
    days: 21,
    spread: 0.2,
  },
  {
    date: '2026-12-15',
    step: 4,
    flat: false,
    avg: 0.324,
    days: 26,
    spread: 0.2,
  },
  {
    date: '2026-12-16',
    step: 2,
    flat: false,
    avg: 0.251,
    days: 27,
    spread: 0.2,
  },
];
const symbols = {
  days: [
    {
      date: '2026-12-15',
      sunKwh: 0.3,
      sun: { step: 1, good: 2.1, pct: 14 },
      code: 3,
      weather: 'cloudy',
    },
    {
      date: '2026-12-16',
      sunKwh: 0.46,
      sun: { step: 1, good: 2.1, pct: 22 },
      code: 61,
      weather: 'rain',
    },
  ],
  // The quarter now: "duur" within its day.
  price: { step: 4, flat: false, avg: 0.324, spread: 0.092 },
  weatherNow: 'night',
  priceDays,
};
const solar = {
  planes: [{ todayKwh: 0.3, tomorrowKwh: 0.46 }],
  weather: {
    days: [
      { date: '2026-12-15', code: 3, tMin: 3.8, tMax: 7.9 },
      { date: '2026-12-16', code: 61, tMin: 3.5, tMax: 7.6 },
    ],
  },
};
const status = {
  lastRunAt: NOW - 60_000,
  last: {
    a0: 'SELF',
    soc0: 27,
    soc: 27,
    n: 8,
    res: 0,
    min: 10,
    cellT: 9.6,
    net: 4.06,
    refNet: 4.06,
    cost: 4.06,
    refCost: 4.06,
    blocks: '15-12 19:00-00:00 SELF 10% · 16-12 00:00-00:00 SELF 10%',
  },
  reasons: ['het huis vraagt ± 3,0 kWh'],
  plan: {
    rows: [0, 1, 2, 3, 4].map(k => ({
      t: at(19) + k * Q,
      a: 'SELF',
      soc: 14 - k,
      p: 0.3,
      rw: 0,
      dw: 0,
    })),
  },
  prices,
  steer: { mode: 'shadow' },
};
/** A day of the costs per day (lib/ems/evaluate.ts). */
const evalDay = (date: string, quarters = 96) => ({
  date,
  quarters,
  planned: quarters,
  prices: 'Homey Energie (bewaard)',
  measured: { net: 3.1 },
  app: { net: 3.4 },
  self: { net: 3.7 },
  none: { cost: 3.6 },
  houseKwh: 12,
  meanPrice: 0.3,
});

describe('Inzicht, Kosten: today and tomorrow', () => {
  const draw = (sym: unknown) => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderPrices(s.homey, { prices }, sym);
    return s.byId('prices');
  };

  it('under each date its step with symbol and word, and what it means', () => {
    const box = draw(symbols);
    const rows = box.querySelector('table')!.querySelectorAll('tr').slice(1);
    const first = rows.map(r => r.children[0] as FakeEl);
    expect(first.map(c => read(c.textContent))).toEqual([
      'di 15-12duur',
      'wo 16-12goedkoop',
    ]);
    expect(first.map(c => svgs(c, 'ds-price').length)).toEqual([1, 1]);
    expect(first[0]!.querySelector('.pd-day')).not.toBeNull();
    // The drawing of the step (4 = duur), as the help card shows it.
    const s = openSettings();
    const four = s.page.dsSymbol('price', 4) as FakeEl;
    const drawn = svgs(first[0]!, 'ds-price')[0]!;
    expect(drawn.all().map(x => x.attrs)).toEqual(four.all().map(x => x.attrs));
    // The other columns as before.
    expect(read((rows[1]!.children[1] as FakeEl).textContent)).toBe('€ 0,2510');
    const text = read(box.textContent);
    expect(text).toContain(read(nl('settings.pricedays.note')));
    expect(nl('settings.pricedays.note')).toContain(
      'vergeleken met de afgelopen 4 weken'
    );
    expect(nl('settings.pricedays.note')).toContain('binnen de dag');
    // The step of now stays the quarter's.
    expect(read(box.querySelector('p')!.textContent)).toContain('Nu: duur');
  });

  it('a day without a step: its date alone; none at all: when it comes', () => {
    const one = draw({ ...symbols, priceDays: [priceDays[3]] });
    const first = one
      .querySelectorAll('tr')
      .slice(1)
      .map(r => r.children[0] as FakeEl);
    expect(first.map(c => read(c.textContent))).toEqual([
      'di 15-12',
      'wo 16-12goedkoop',
    ]);
    const none = draw({ ...symbols, priceDays: [] });
    expect(svgs(none.querySelector('table')!, 'ds-price')).toHaveLength(0);
    expect(read(none.textContent)).toContain(
      read(nl('settings.pricedays.none_yet'))
    );
    expect(read(none.textContent)).not.toContain(
      read(nl('settings.pricedays.note'))
    );
  });

  it('an older app (no steps of days) or garbage: the table of before', () => {
    const before = draw({ ...symbols, priceDays: undefined });
    const text = read(before.textContent);
    for (const sym of [
      null,
      { price: symbols.price },
      { ...symbols, priceDays: 'x' },
      {
        ...symbols,
        priceDays: [
          null,
          { date: '2026-12-15', step: 7, avg: 0.3 },
          { date: '2026-12-15', step: 2.5, avg: 0.3 },
          { date: '2026-12-15', step: '2', avg: 0.3 },
          { date: '2026-12-16', step: 2, avg: null },
        ],
      },
    ]) {
      const box = draw(sym);
      expect(svgs(box.querySelector('table')!, 'ds-price')).toHaveLength(0);
      expect(read(box.querySelector('table')!.textContent)).toBe(
        read(before.querySelector('table')!.textContent)
      );
    }
    expect(text).not.toContain(read(nl('settings.pricedays.note')));
    expect(text).not.toContain(read(nl('settings.pricedays.none_yet')));
  });
});

describe('Inzicht, Kosten: the costs per day', () => {
  const r = {
    status: { steer: { mode: 'shadow' } },
    symbols,
    report: {
      evaluation: [evalDay('2026-12-10'), evalDay('2026-12-09', 70)],
    },
  };

  /** How dear a day was; the coins of "duurder" are another thing (0.7.0). */
  const days = (box: FakeEl): FakeEl[] =>
    svgs(box, 'ds-price').filter(
      x => !/vs-coin/.test(x.getAttribute('class') ?? '')
    );

  it('per kWh: under each date how dear that day was', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.costView = 'kwh';
    s.page.renderCosts(s.homey, r);
    const box = s.byId('costs');
    const table = box.querySelector('table')!;
    const dates = table
      .querySelectorAll('tr')
      .slice(1, 3)
      .map(x => read((x.children[0] as FakeEl).textContent));
    expect(dates).toEqual(['do 10-12heel duur', 'wo 09-12 *gemiddeld']);
    expect(days(table)).toHaveLength(2);
    expect(read(box.textContent)).toContain(
      read(nl('settings.pricedays.cost_note'))
    );
  });

  it('in euros: the same under the date', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.costView = 'eur';
    s.page.renderCosts(s.homey, r);
    const box = s.byId('costs');
    const table = box.querySelector('table')!;
    const first = table.querySelectorAll('tr')[1]!.children[0] as FakeEl;
    expect(read(first.textContent)).toBe('do 10-12heel duur');
    expect(days(table)).toHaveLength(2);
    expect(read(box.textContent)).toContain(
      read(nl('settings.pricedays.cost_note'))
    );
  });

  it('without the steps: the tables and notes of before', () => {
    for (const view of ['kwh', 'eur']) {
      const s = openSettings({ nowMs: NOW });
      s.page.costView = view;
      s.page.renderCosts(s.homey, { ...r, symbols: { price: null } });
      const box = s.byId('costs');
      expect(days(box), view).toHaveLength(0);
      expect(read(box.textContent)).not.toContain(
        read(nl('settings.pricedays.cost_note'))
      );
      expect(
        read(
          (
            box.querySelector('table')!.querySelectorAll('tr')[1]!
              .children[0] as FakeEl
          ).textContent
        )
      ).toBe('do 10-12');
    }
  });
});

describe('tab Plan: a line per day', () => {
  it('the day price with its symbol, word and average', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, { status, solar, symbols });
    const days = s.byId('overviewMore').querySelector('.ds-days')!;
    const cells = days
      .querySelectorAll('.ds-cell')
      .map(c => read(c.textContent));
    expect(cells).toEqual([
      'vandaag di 15-12bewolkt4–8 °Czon: weinig0,30 kWhduurdag gem. € 0,324',
      'morgen wo 16-12lichte regen4–8 °Czon: weinig0,46 kWhgoedkoopdag gem. € 0,251',
    ]);
    expect(svgs(days, 'ds-price')).toHaveLength(2);
  });

  it('a day known only by its price still gets its cell; Zon en weer has none', () => {
    const s = openSettings({ nowMs: NOW });
    const only = s.page.dsDays(
      s.homey,
      { symbols },
      NOW,
      at(0, 0, 17),
      true
    ) as FakeEl;
    expect(
      only.querySelectorAll('.ds-cell').map(c => read(c.textContent))
    ).toEqual([
      'vandaag di 15-12duurdag gem. € 0,324',
      'morgen wo 16-12goedkoopdag gem. € 0,251',
    ]);
    // Tab Zon en weer: the same cells without the price.
    s.page.renderSun(s.homey, { solar, symbols, status: {} });
    const sun = s.byId('solar').querySelector('.ds-days')!;
    expect(svgs(sun, 'ds-price')).toHaveLength(0);
    expect(read(sun.textContent)).not.toContain('dag gem.');
    // Without steps: nothing new.
    expect(
      s.page.dsDays(s.homey, { symbols: { priceDays: [] } }, NOW, null, true)
    ).toBeNull();
  });

  it('before the prices of tomorrow are in, tomorrow still has its cell', () => {
    const s = openSettings({ nowMs: NOW });
    // Only today has a day price; the chart ends at midnight (`end`).
    const today = {
      ...symbols,
      priceDays: symbols.priceDays.filter(d => d.date === '2026-12-15'),
    };
    const box = s.page.dsDays(
      s.homey,
      { solar, symbols: today },
      NOW,
      at(0, 0, 16),
      true
    ) as FakeEl;
    expect(
      box.querySelectorAll('.ds-cell').map(c => read(c.textContent))
    ).toEqual([
      'vandaag di 15-12bewolkt4–8 °Czon: weinig0,30 kWhduurdag gem. € 0,324',
      'morgen wo 16-12lichte regen4–8 °Czon: weinig0,46 kWh' +
        read(nl('settings.pricedays.plan_later')),
    ]);
    expect(svgs(box, 'ds-price')).toHaveLength(1);
    // Tab Zon en weer (no price) keeps the rule of the chart's end.
    const sunOnly = s.page.dsDays(
      s.homey,
      { solar, symbols: today },
      NOW,
      at(0, 0, 16)
    ) as FakeEl;
    expect(sunOnly.querySelectorAll('.ds-cell')).toHaveLength(1);
    expect(read(sunOnly.textContent)).not.toContain(
      read(nl('settings.pricedays.plan_later'))
    );
  });
});

describe('Overzicht, row Vandaag', () => {
  const row = (sym: unknown): FakeEl => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, { status, solar, symbols: sym });
    return s.byId('overviewMore').querySelector('.ds-today')!;
  };

  it('the price now keeps its step; small under it the whole day', () => {
    const box = row(symbols);
    const cell = box
      .querySelectorAll('.ds-cell')
      .find(c =>
        read(c.textContent).startsWith(nl('settings.overview.price_now'))
      )!;
    expect(read(cell.textContent)).toBe(
      // 0.6.0: the place in words (was "plek 76 van 96").
      'Stroomprijs nuduur€ 0,34975 van 96 kwartieren goedkoperdag: duur'
    );
    // The big one is the quarter, the small one the day.
    expect(svgs(cell.querySelector('.ds-main')!, 'ds-price')).toHaveLength(1);
    const sub = cell.querySelector('.pd-sub')!;
    expect(svgs(sub, 'ds-price')).toHaveLength(1);
    expect(svgs(box.querySelector('.ds-row')!, 'ds-sym')).toHaveLength(4);
    // 0.7.0: the steps themselves in the fold: four suns and five coins.
    const steps = box
      .querySelectorAll('.ds-steps')
      .map(x => [svgs(x, 'ds-sym').length, read(x.textContent)]);
    expect(steps).toEqual([
      [4, 'weinigmatiggoedvolop'],
      [5, 'heel goedkoopgoedkoopgemiddeldduurheel duur'],
    ]);
    // "Hoe lees ik dit?" says what each step is measured against.
    const more = read(box.querySelector('.ds-more')!.textContent);
    expect(more).toContain(
      'Hele dag: gemiddeld € 0,324, duur vergeleken met de afgelopen 4 weken (26 dagen met prijzen).'
    );
    expect(more).toContain(
      'De vijf stappen gaan van het goedkoopste vijfde van de dag'
    );
  });

  it('a flat four weeks: every day average, with the spread', () => {
    const flat = {
      ...symbols,
      priceDays: [
        {
          date: '2026-12-15',
          step: 3,
          flat: true,
          avg: 0.3,
          days: 28,
          spread: 0.021,
        },
      ],
    };
    const box = row(flat);
    expect(read(box.querySelector('.pd-sub')!.textContent)).toBe(
      'dag: gemiddeld'
    );
    expect(read(box.querySelector('.ds-more')!.textContent)).toContain(
      'Hele dag: gemiddeld € 0,300. De dagen van de afgelopen 4 weken scheelden hooguit € 0,021 per kWh'
    );
  });

  it('without a step of today: the row of before', () => {
    for (const sym of [
      { ...symbols, priceDays: [priceDays[3]] },
      { ...symbols, priceDays: undefined },
    ]) {
      const box = row(sym);
      expect(box.querySelector('.pd-sub')).toBeNull();
      const cells = box.querySelector('.ds-row')!;
      expect(svgs(cells, 'ds-price')).toHaveLength(1);
      expect(read(box.textContent)).not.toContain('Hele dag');
    }
  });
});

describe('Uitleg en hulp, card Symbolen', () => {
  it('one line on the step of a day, under the price', () => {
    const s = openSettings();
    s.api['GET /widgets/examples/light'] = () => ({ theme: 'light', list: [] });
    s.page.showTab(s.homey, 'help');
    const card = s.byId('help-symbols');
    const note = card.querySelector('.ds-help-note')!;
    expect(read(note.textContent)).toBe(read(nl('settings.pricedays.help')));
    // Right after the five price steps; the symbols themselves unchanged.
    const parts = card
      .all()
      .filter(x => /ds-help-(grid|note)/.test(x.className));
    const k = parts.indexOf(note);
    expect(parts[k - 1]!.querySelectorAll('.ds-help-item')).toHaveLength(5);
    // P20: 24 with the label "Leeg".
    expect(card.querySelectorAll('.ds-help-item')).toHaveLength(25);
    expect(nl('settings.pricedays.help')).toContain(
      'De app vergelijkt elke dag met dezelfde 4 weken'
    );
  });
});

describe('the texts', () => {
  it('in Dutch and English, with the same placeholders', () => {
    const nlKeys = Object.keys(
      JSON.parse(readFileSync('locales/nl.json', 'utf8')).settings
        .pricedays as Record<string, string>
    );
    const enT = en.settings.pricedays!;
    expect(Object.keys(enT)).toEqual(nlKeys);
    for (const k of nlKeys) {
      const ph = (s: string) => (s.match(/\{[a-z]+\}/g) ?? []).sort();
      expect(ph(enT[k]!), k).toEqual(ph(nl(`settings.pricedays.${k}`)));
    }
    expect(enT.note).toContain('compared with the last 4 weeks');
    expect(enT.note).toContain('within the day');
  });
});
