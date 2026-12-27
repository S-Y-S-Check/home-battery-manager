import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { dayPriceSteps } from '../../lib/view/symbols';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.4 (idea 5, "Prijsliniaal", and the band of idea 7): can the battery
 * earn anything today? Tab Prijzen en kosten shows, right under the price
 * per quarter, the difference between the cheapest and the dearest block
 * of today and tomorrow against two marks of the user's settings (the app
 * sends `report.priceRuler`, lib/view/price-ruler.ts), the days before in
 * a fold; Overzicht says it in one line; "Wat kostte een kWh?" draws the
 * band of each day behind its bars. The price bars get the five colours of
 * the coin (the step of each quarter within its day).
 */

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const read = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-');
const text = (x: unknown): string => read((x as FakeEl).textContent);
const html = readFileSync('settings/index.html', 'utf8');
const locale = (lang: string) =>
  JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
    settings: Record<string, Record<string, string>>;
  };
const fill = (s: string, map: Record<string, string | number>): string =>
  Object.entries(map).reduce(
    (t, [k, v]) => t.split(`{${k}}`).join(String(v)),
    s
  );

/** Fri 18-12-2026 at a local time. */
const at = (h: number, m = 0, day = 18): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(15, 5);

/** As GET /ems/shadow sends it (report.priceRuler). */
const ruler = {
  hours: 2,
  rtePct: 82.8,
  ownW: 36,
  shiftKwh: 4,
  shiftBy: 'measured',
  shiftDays: 9,
  atPrice: 0.2581,
  avgPrice: 0.3,
  loss: 0.0541,
  back: 0.1183,
  today: {
    date: '2026-12-18',
    lo: 0.2798,
    hi: 0.3566,
    gap: 0.0768,
    loAt: '03:00',
    hiAt: '17:00',
    zone: 1,
    meter: null,
  },
  tomorrow: {
    date: '2026-12-19',
    lo: 0.2351,
    hi: 0.3883,
    gap: 0.1532,
    loAt: '13:00',
    hiAt: '17:30',
    zone: 2,
    meter: null,
  },
  past: [
    ['2026-12-15', 0.04, 0, 'dearer'],
    ['2026-12-16', 0.07, 1, 'dearer'],
    ['2026-12-17', 0.13, 2, 'cheaper'],
  ].map(([date, gap, zone, meter]) => ({
    date,
    lo: 0.25,
    hi: 0.25 + (gap as number),
    gap,
    loAt: null,
    hiAt: null,
    zone,
    meter,
  })),
  // 0.5.5: where the round trip and the stand-by come from; the scale of
  // today and tomorrow (rulerAxis).
  rteBy: 'settings',
  ownBy: 'settings',
  axis: { max: 20, step: 5 },
};

const prices = {
  intervalMin: 15,
  formula: null,
  exportFormula: null,
  now: { price: 0.31, rank: 60, of: 96 },
  days: [
    {
      date: '2026-12-18',
      n: 96,
      avg: 0.3,
      min: 0.27,
      minAt: '03:00',
      max: 0.36,
      maxAt: '17:00',
      start: at(0),
      q: Array.from({ length: 96 }, (_, k) => 0.27 + (k % 10) / 100),
    },
    {
      date: '2026-12-19',
      n: 96,
      avg: 0.3,
      min: 0.3,
      minAt: '00:00',
      max: 0.31,
      maxAt: '00:00',
      start: at(0, 0, 19),
      q: Array.from({ length: 96 }, (_, k) => 0.3 + (k % 2) / 100),
    },
  ],
};

const drawPrices = (r: unknown) => {
  const s = openSettings({ nowMs: NOW });
  s.page.lastShadow = r;
  s.page.renderPrices(s.homey, { prices }, null);
  return { s, box: s.byId('prices') };
};

it('0.6.9: "1 hour" in English, "11 hours" stays', () => {
  const s = openSettings({ nowMs: NOW });
  s.page.NUM_EN = true;
  const say = (h: number): string =>
    s.page.applFill('Cheapest {h} hours, block of {h} hours of the day.', {
      h,
    });
  expect(say(1)).toBe('Cheapest 1 hour, block of 1 hour of the day.');
  expect(say(11)).toBe('Cheapest 11 hours, block of 11 hours of the day.');
  expect(say(2)).toContain('Cheapest 2 hours');
});

describe('the price bars in the five colours of the coin', () => {
  it('the page counts the steps as the app does (dayPriceSteps)', () => {
    const pqSteps = runInNewContext(
      `${html.slice(
        html.indexOf('      var PQ_FLAT'),
        html.indexOf('      function pqFill(')
      )}pqSteps`,
      {}
    ) as (q: unknown) => number[] | null;
    let seed = 7;
    const rnd = (): number => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const days: unknown[] = [null, 'x', [], [0.2, null], [0.3, 0.31, 0.329]];
    for (let i = 0; i < 40; i++) {
      const n = [4, 24, 92, 96, 100][i % 5]!;
      const wide = i % 3 === 0 ? 0.02 : 0.3;
      days.push(
        Array.from(
          { length: n },
          () => Math.round((0.15 + rnd() * wide) * 1e4) / 1e4
        )
      );
    }
    for (const q of days) {
      const page = pqSteps(q);
      expect(page === null ? null : [...page]).toEqual(dayPriceSteps(q));
    }
  });

  it('a flat day stays grey, and the legend says why', () => {
    const s = openSettings({ nowMs: NOW });
    const chart = s.page.priceChart(s.homey, prices) as FakeEl;
    const rects = chart.querySelectorAll('rect');
    const tomorrow = rects.slice(96).map(r => r.getAttribute('fill'));
    expect(new Set(tomorrow)).toEqual(new Set(['#b9c3cf']));
    expect(
      new Set(rects.slice(0, 96).map(r => r.getAttribute('fill')))
    ).toEqual(new Set(['#17663e', '#38a169', '#8c96a5', '#e07b00', '#c62828']));
    const legend = text(chart.querySelector('.ov-legend'));
    expect(legend).toContain(nl('settings.charts.price_steps'));
    expect(legend).toContain(nl('settings.charts.price_flat'));
    expect(nl('settings.charts.price_steps')).toContain('binnen de dag');
  });

  it('every colour gets its own colour in the dark theme, legend too', () => {
    for (const [light, dark] of [
      ['#17663e', '#2f9e63'],
      ['#38a169', '#5cc98a'],
      ['#e07b00', '#f59e0b'],
      ['#e6e8ea', '#3a4049'],
      ['#cfe9d8', '#2b5a41'],
      ['#86c99c', '#3f9a66'],
    ]) {
      const svg = html.indexOf(`svg [fill='${light}'] {`);
      expect(svg, light).toBeGreaterThan(0);
      expect(html.slice(svg, html.indexOf('}', svg))).toContain(dark);
      const sw = html.indexOf(`.ov-sw[data-fill='${light}']`);
      expect(html.slice(sw, html.indexOf('}', sw))).toContain(dark);
    }
  });
});

describe('Inzicht, Kosten: the price ruler', () => {
  it('right under the price per quarter: the ruler, a sentence per day', () => {
    const { box } = drawPrices({ report: { priceRuler: ruler } });
    const kids = box.children.filter((c): c is FakeEl => typeof c !== 'string');
    const chartAt = kids.findIndex(
      k => k.textContent === nl('settings.charts.prices_title')
    );
    const card = kids[chartAt + 2]!;
    expect(card.className).toBe('pr-ruler');
    const all = text(card);
    expect(all).toContain(nl('settings.prices.ruler_title'));
    expect(all).toContain(fill(nl('settings.prices.ruler_sub'), { h: '2' }));
    // Today: 7,7 ct, "laden loont nét"; tomorrow 15,3 ct, it earns back.
    const days = card.querySelectorAll('.pr-day').map(text);
    expect(days).toEqual([
      'vr 18-12 (vandaag): 7,7 ct. Goedkoopste 2 uur vanaf 03:00: € 0,2798; duurste vanaf 17:00: € 0,3566. ' +
        nl('settings.prices.ruler_says1'),
      'za 19-12 (morgen): 15,3 ct. Goedkoopste 2 uur vanaf 13:00: € 0,2351; duurste vanaf 17:30: € 0,3883. ' +
        nl('settings.prices.ruler_says2'),
    ]);
    // The drawing: three zones, two marks with their names, two dots.
    const svg = card.querySelector('svg')!;
    const words = svg.querySelectorAll('text').map(text);
    expect(words).toEqual(
      expect.arrayContaining([
        'laden loont',
        '± 5,4 ct',
        'levert geld op',
        '± 11,8 ct',
        'vandaag 7,7 ct',
        'morgen 15,3 ct',
        '0',
        '20 ct',
      ])
    );
    expect(svg.querySelectorAll('circle')).toHaveLength(2);
    expect(
      svg.querySelectorAll('rect').map(r => r.getAttribute('fill'))
    ).toEqual(['#e6e8ea', '#cfe9d8', '#86c99c']);
    expect(text(card.querySelector('.ov-legend'))).toBe(
      'stilstaan is goedkoperladen loont nétde accu levert geld op'
    );
    // How the marks are made, with ◐ on the kWh a day.
    expect(all).toContain('bij € 0,26 en 83 % rendement (± 5,4 ct)');
    expect(all).toContain('stand-by van 36 W');
    expect(all).toContain('◐ Stand-by verdeeld over ± 4,0 kWh per dag');
    expect(all).toContain('de middelste waarde van 9 dagen');
  });

  it('a dot sits at its difference on the scale, inside the drawing', () => {
    const { box } = drawPrices({ report: { priceRuler: ruler } });
    const svg = box.querySelector('.pr-ruler')!.querySelector('svg')!;
    const [ring, dot] = svg.querySelectorAll('circle');
    // 0–20 ct over x 10–350: 7,68 ct at 140,6; 15,32 ct at 270,4.
    expect(Number(dot!.getAttribute('cx'))).toBeCloseTo(140.6, 1);
    expect(dot!.getAttribute('fill')).toBe('currentColor');
    expect(Number(ring!.getAttribute('cx'))).toBeCloseTo(270.4, 1);
    expect(ring!.getAttribute('fill')).toBe('none');
    for (const t of svg.querySelectorAll('text')) {
      const x = Number(t.getAttribute('x'));
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(360);
    }
  });

  it('the days before folded, by what the meter said, and counted', () => {
    const { s, box } = drawPrices({ report: { priceRuler: ruler } });
    const fold = box.querySelector('.pr-ruler')!.querySelector('details')!;
    expect(text(fold.querySelector('summary'))).toBe('Vorige dagen');
    const svg = fold.querySelector('svg')!;
    expect(
      svg.querySelectorAll('circle').map(c => c.getAttribute('fill'))
    ).toEqual(['#2e9b5f', '#c62828', '#c62828']);
    // Newest on top.
    expect(
      svg
        .querySelectorAll('text')
        .map(text)
        .filter(t => /-12$/.test(t))
    ).toEqual(['do 17-12', 'wo 16-12', 'di 15-12']);
    expect(text(fold)).toContain(
      fill(nl('settings.prices.ruler_past_sum'), {
        low: 2,
        low_me: 2,
        low_bad: 2,
        high: 1,
        high_me: 1,
        high_bad: 0,
      })
    );
    // Open stays open after a refresh.
    fold.open = true;
    fold.fire('toggle');
    s.page.renderPrices(s.homey, { prices }, null);
    expect(
      s.byId('prices').querySelector('.pr-ruler')!.querySelector('details')!
        .open
    ).toBe(true);
  });

  it('only tomorrow, close dots, one label; days before only', () => {
    const near = {
      ...ruler,
      tomorrow: { ...ruler.tomorrow, gap: 0.078, zone: 1 },
    };
    const { box } = drawPrices({ report: { priceRuler: near } });
    const words = box
      .querySelector('.pr-ruler')!
      .querySelector('svg')!
      .querySelectorAll('text')
      .map(text);
    expect(words).toContain('vandaag 7,7 ct · morgen 7,8 ct');
    const old = drawPrices({
      report: { priceRuler: { ...ruler, today: null, tomorrow: null } },
    }).box.querySelector('.pr-ruler')!;
    expect(old.querySelectorAll('.pr-day')).toHaveLength(0);
    expect(old.querySelector('details')).not.toBeNull();
  });

  it('without a ruler (an older app, garbage): the tab as before', () => {
    for (const r of [
      null,
      {},
      { report: { priceRuler: null } },
      { report: { priceRuler: { ...ruler, loss: 'x' } } },
      { report: { priceRuler: { ...ruler, back: 0.01 } } },
      {
        report: {
          priceRuler: { ...ruler, today: null, tomorrow: null, past: [] },
        },
      },
    ]) {
      expect(drawPrices(r).box.querySelector('.pr-ruler')).toBeNull();
    }
    const bad = drawPrices({
      report: { priceRuler: { ...ruler, today: { ...ruler.today, zone: 4 } } },
    }).box;
    expect(bad.querySelectorAll('.pr-day')).toHaveLength(1);
  });
});

describe('0.5.5: the scale and where the numbers come from', () => {
  // The screenshot of 18-12: marks at 5,5 and 11,2 ct, today 6,3 and
  // tomorrow 8,6 ct, a day before with 28 ct.
  const shot = {
    ...ruler,
    loss: 0.055,
    back: 0.112,
    today: { ...ruler.today, gap: 0.063, zone: 1 },
    tomorrow: { ...ruler.tomorrow, gap: 0.086, zone: 1 },
    past: [{ ...ruler.past[0]!, gap: 0.28, zone: 2 }],
    axis: { max: 15, step: 5 },
  };
  const ticks = (svg: FakeEl): string[] =>
    svg
      .querySelectorAll('text')
      .map(text)
      .filter(t => /^\d+( ct)?$/.test(t));

  it('today and tomorrow on a scale of their own: up to 15 ct, not 30', () => {
    const card = drawPrices({ report: { priceRuler: shot } }).box.querySelector(
      '.pr-ruler'
    )!;
    const top = card.querySelector('svg');
    expect(ticks(top!)).toEqual(['0', '5', '10', '15 ct']);
    // 8,6 ct of 15 over x 10–350: at 205.
    const ring = top!
      .querySelectorAll('circle')
      .find(c => c.getAttribute('fill') === 'none')!;
    expect(Number(ring.getAttribute('cx'))).toBeCloseTo(
      10 + (8.6 / 15) * 340,
      1
    );
    // The days before keep a wider one, past their 28 ct.
    const past = card.querySelector('details')!.querySelector('svg')!;
    expect(ticks(past)).toEqual(['0', '10', '20', '30 ct']);
  });

  it('a number of the scale that a mark would cut is left out', () => {
    // 4,8 and 10,3 ct of 20: their lines ran through "5" and "10".
    const near = {
      ...shot,
      loss: 0.048,
      back: 0.103,
      axis: { max: 20, step: 5 },
    };
    const card = drawPrices({ report: { priceRuler: near } }).box.querySelector(
      '.pr-ruler'
    )!;
    const top = card.querySelector('svg')!;
    expect(ticks(top)).toEqual(['0', '15', '20 ct']);
    // The marks say theirs under it, and the stripes of the scale stay.
    const words = top.querySelectorAll('text').map(text);
    expect(words).toEqual(expect.arrayContaining(['± 4,8 ct', '± 10,3 ct']));
    const stripes = top
      .querySelectorAll('line')
      .filter(x => x.getAttribute('opacity') === '0.5');
    expect(stripes).toHaveLength(5);
    // The days before: the lines end above the numbers.
    const past = card.querySelector('details')!.querySelector('svg')!;
    expect(ticks(past)).toContain('10');
  });

  it('an older app without a scale: worked out from today and tomorrow', () => {
    const { axis: _axis, ...old } = shot;
    const top = drawPrices({ report: { priceRuler: old } })
      .box.querySelector('.pr-ruler')!
      .querySelector('svg')!;
    // Mark 2 × 1,25 = 14 ct: 15, the day of 28 ct before does not count.
    expect(ticks(top)).toEqual(['0', '5', '10', '15 ct']);
    for (const axis of [{ max: 'x', step: 5 }, { max: 15, step: 0 }, null]) {
      const t = drawPrices({ report: { priceRuler: { ...shot, axis } } })
        .box.querySelector('.pr-ruler')!
        .querySelector('svg')!;
      expect(ticks(t)).toEqual(['0', '5', '10', '15 ct']);
    }
  });

  it('says whether the efficiency and stand-by were measured or set', () => {
    const note = (over: object): string =>
      text(
        drawPrices({ report: { priceRuler: { ...ruler, ...over } } })
          .box.querySelector('.pr-ruler')!
          .querySelectorAll('p')
          .find(p => text(p).startsWith('Streep 1'))!
      );
    expect(note({})).toContain(nl('settings.prices.ruler_by_set'));
    expect(note({})).not.toContain('◐ Rendement');
    const both = note({
      rteBy: 'measured',
      ownBy: 'measured',
      rtePct: 84.6,
      ownW: 30.4,
    });
    expect(both).toContain('en 85 % rendement');
    expect(both).toContain('stand-by van 30,4 W');
    expect(both).toContain(nl('settings.prices.ruler_by_meas'));
    expect(note({ rteBy: 'measured' })).toContain(
      nl('settings.prices.ruler_by_rte')
    );
    expect(note({ ownBy: 'measured' })).toContain(
      nl('settings.prices.ruler_by_own')
    );
    // The note no longer says "with your settings" when it was measured.
    expect(both).not.toContain('Met jouw instellingen');
  });
});

describe('Overzicht: one line in the row Vandaag', () => {
  const card = (priceRuler: unknown) => {
    const s = openSettings({ nowMs: NOW });
    return s.page.dsTodayCard(
      s.homey,
      {
        mode: 'live', // 0.7.2: in Schaduw it only can (unknown-user-page.test.ts)
        status: { prices },
        solar: {},
        symbols: { days: [] },
        report: { priceRuler },
      },
      NOW
    ) as FakeEl;
  };

  it('about tomorrow once known, else today; more in the fold', () => {
    const c = card(ruler);
    expect(text(c.querySelector('.pr-ov'))).toBe(
      'Morgen levert de accu geld op: genoeg prijsverschil.'
    );
    expect(text(c.querySelector('details'))).toContain(
      'Prijsverschil morgen: 15,3 ct tussen het goedkoopste en duurste blok van 2 uur. Laden loont vanaf ± 5,4 ct, de accu levert geld op vanaf ± 11,8 ct'
    );
    expect(
      text(card({ ...ruler, tomorrow: null }).querySelector('.pr-ov'))
    ).toBe('Vandaag: weinig te verdienen, de stand-by weegt zwaarder.');
    expect(card(null).querySelector('.pr-ov')).toBeNull();
  });
});

describe('Wat kostte een kWh?: the band of each day', () => {
  const evalDay = (date: string, measured: number) => ({
    date,
    quarters: 96,
    planned: 96,
    prices: 'Homey Energie (bewaard)',
    measured: { net: measured * 10 },
    app: { net: 3.1 },
    self: { net: 3.2 },
    none: { cost: 3 },
    houseKwh: 10,
    meanPrice: 0.3,
  });
  const draw = (priceRuler: unknown) => {
    const s = openSettings({ nowMs: NOW });
    s.page.costView = 'kwh';
    s.page.renderCosts(s.homey, {
      status: { steer: { mode: 'shadow' } },
      report: {
        evaluation: [evalDay('2026-12-17', 0.36), evalDay('2026-12-16', 0.31)],
        priceRuler,
      },
    });
    return s.byId('costs');
  };

  it('a grey band behind the bars, named in the legend; above it: why', () => {
    const box = draw(ruler);
    const chart = box.querySelector('.chart')!;
    const bands = chart
      .querySelectorAll('rect')
      .filter(r => r.getAttribute('fill') === 'rgba(128,128,128,0.22)');
    // 16-12 (0,25–0,32) and 17-12 (0,25–0,38); 15-12 has no costs.
    expect(bands).toHaveLength(2);
    expect(text(chart.querySelector('.ov-legend'))).toContain(
      fill(nl('settings.cost.band'), { h: '2' })
    );
    // 17-12: 0,36 per kWh, under 0,38; 16-12: 0,31, under 0,32.
    expect(text(box)).not.toContain('Op 1 van de 2');
    const above = draw({
      ...ruler,
      past: ruler.past.map(d => ({ ...d, hi: 0.3 })),
    });
    expect(text(above)).toContain(
      fill(nl('settings.cost.band_above'), { n: 2, m: 2 })
    );
  });

  it('without a ruler: the chart of before', () => {
    const box = draw(null);
    const fills = box
      .querySelector('.chart')!
      .querySelectorAll('rect')
      .map(r => r.getAttribute('fill'));
    expect(fills).not.toContain('rgba(128,128,128,0.22)');
    expect(text(box)).not.toContain(fill(nl('settings.cost.band'), { h: '2' }));
  });
});

describe('the texts', () => {
  it('every new text in Dutch and English, with the same blanks', () => {
    const [n, e] = [locale('nl').settings, locale('en').settings];
    const keys: Array<[string, string]> = [
      ...Object.keys(n.prices!)
        .filter(k => k.startsWith('ruler_'))
        .map(k => ['prices', k] as [string, string]),
      ['charts', 'price_steps'],
      ['charts', 'price_flat'],
      ['cost', 'band'],
      ['cost', 'band_above'],
    ];
    expect(keys.length).toBeGreaterThan(30);
    const blanks = (s: string): string[] => (s.match(/\{\w+\}/g) ?? []).sort();
    for (const [sec, k] of keys) {
      expect(e[sec]![k], `${sec}.${k}`).toBeTruthy();
      expect(blanks(e[sec]![k]!), `${sec}.${k}`).toEqual(blanks(n[sec]![k]!));
    }
    // Uncertain: ◐, as elsewhere on the page.
    expect(n.prices!.ruler_shift_measured).toMatch(/^◐/);
    expect(e.prices!.ruler_shift_full).toMatch(/^◐/);
    // 0.5.5: measured gets ◐ too; the settings do not.
    for (const loc of [n, e]) {
      for (const k of ['ruler_by_meas', 'ruler_by_rte', 'ruler_by_own']) {
        expect(loc.prices![k], k).toMatch(/^◐/);
      }
      expect(loc.prices!.ruler_by_set).not.toMatch(/◐/);
      expect(loc.prices!.ruler_note).not.toMatch(/instellingen|settings/i);
    }
  });
});
