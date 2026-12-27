import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  VERDICT_DAYS,
  VERDICT_DAY_EUR,
  verdictOf,
  type VerdictKind,
} from '../../lib/view/verdict';
import { FakeEl, nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.6.9, tab Prijzen en kosten: one rule for a difference (a plain amount
 * with "duurder" or "goedkoper"; a plus or minus only in the bridge, where
 * plus is more expensive), and no verdict on too few days: the facts in a
 * neutral colour behind "Nog te vroeg", with "duurder dan zonder accu" when
 * that is so, also after enough days. And the period in the sentence.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2011/g, '-')
    .replace(/\u2060/g, '');
const cls = (x: FakeEl): string[] =>
  (x.getAttribute('class') ?? x.className ?? '').split(' ').filter(Boolean);
/** Everything in the colours of a verdict, as it reads. */
const coloured = (x: FakeEl): string[] =>
  [x, ...x.all()]
    .filter(n => cls(n).some(c => c === 'ok' || c === 'bad'))
    // 0.7.0: the word that comes with an amount is read with that amount.
    .filter(n => !cls(n).some(c => c === 'vs-word' || c === 'vs-head'))
    .map(n => (cls(n).includes('ok') ? 'ok ' : 'bad ') + read(n.textContent));

type En = Record<string, Record<string, string>>;
const en = (
  JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
    settings: En;
  }
).settings;
const EN = {
  __: (key: string): string => {
    const [, sec, k] = key.split('.');
    return en[sec!]?.[k!] ?? nl(key);
  },
};

const DATES = Array.from({ length: 10 }, (_, i) =>
  new Date(Date.UTC(2026, 11, 5 + i)).toISOString().slice(0, 10)
);
/** Day `i` (0 = 05-12): the meter 3.5, the app 3.3, no battery 3.1. */
const day = (i: number, over: object = {}) => ({
  v: 6,
  date: DATES[i]!,
  quarters: 96,
  planned: 96,
  prices: 'Homey Energie',
  houseKwh: 10,
  meanPrice: 0.3,
  measured: { net: 3.5, cost: 3.5 },
  actual: { net: 3.6 },
  app: { net: 3.3 },
  self: { net: 3.4 },
  none: { cost: 3.1 },
  split: { standby: 0.3, loss: 0.2, shift: 0.1, sun: 0 },
  store: { outKwh: 2, costPerKwh: 0.25, valuePerKwh: 0.35 },
  ...over,
});
/** The newest `n` days, newest first, as GET /ems/shadow sends them. */
const list = (n: number, over: object = {}) =>
  Array.from({ length: n }, (_, k) => day(9 - k, over));
const recent = (n: number, span: number) => ({
  span,
  days: n,
  from: '2026-12-08',
  to: '2026-12-14',
  missing: [],
  houseKwh: 10 * n,
  avg: 0.3,
  none: 3.1 * n,
  self: 3.4 * n,
  app: 3.3 * n,
  measured: 3.5 * n,
  cheaper: 0,
  dearer: n,
  split: { standby: 0.3 * n, loss: 0.2 * n, shift: 0.1 * n, sun: 0 },
});
const period = (n: number, over: object = {}) => ({
  label: 'Sunpura AI',
  from: '2026-12-01 00:00',
  to: null,
  dates: DATES.slice(10 - n),
  mixed: 0,
  measured: 3.5 * n,
  actual: 3.6 * n,
  app: 3.3 * n,
  self: 3.4 * n,
  none: 3.1 * n,
  worseDays: [],
  betterDays: n,
  modelGap: 0.1,
  criteria: { c1: n >= 5, c2: true, c3: true, c4: true },
  ...over,
});

function costs(
  n: number,
  o: { view?: string; per?: string; periods?: object[]; homey?: object } = {}
): SettingsPage {
  const s = openSettings();
  s.page.costView = o.view ?? 'eur';
  s.page.costPeriod = o.per ?? 'day';
  const total = (k: string, days: number) => ({
    kind: k,
    key: k === 'week' ? '2026-W50' : '2026-12',
    from: '2026-12-07',
    to: '2026-12-13',
    days,
    houseKwh: 10 * days,
    avg: 0.3,
    none: 3.1 * days,
    self: 3.4 * days,
    app: 3.3 * days,
    actual: null,
    measured: 3.5 * days,
  });
  if (o.homey) Object.assign(s.homey, o.homey);
  s.page.renderCosts(s.homey, {
    status: { steer: { mode: 'shadow' } },
    report: {
      evaluation: list(n),
      periods: o.periods ?? [period(n)],
      recent: { d7: recent(Math.min(n, 7), 7), d14: recent(n, 14) },
      costPeriods: { week: [total('week', n), total('week', 5)] },
    },
  });
  return s;
}
const answers = (s: SettingsPage): FakeEl[] =>
  s.byId('pxAnswer').querySelectorAll('.ux2-ans-text');

describe('the page carries an exact copy of verdictOf', () => {
  it('gives what lib/view/verdict.ts gives', () => {
    const page = openSettings().page;
    expect({ ...page.VERDICT_DAYS }).toEqual(VERDICT_DAYS);
    expect(page.VERDICT_DAY_EUR).toBe(VERDICT_DAY_EUR);
    for (const kind of ['steering', 'sum', 'strategy'] as VerdictKind[])
      for (let days = 0; days <= 8; days++)
        for (const diff of [
          -1.2, -0.14, -0.06, -0.05, -0.006, -0.005, 0, 0.004, 0.005, 0.01,
          0.0599, 0.06, 0.1, 0.16, 0.9,
        ])
          expect({ ...page.verdictOf(kind, diff, days) }).toEqual(
            verdictOf(kind, diff, days)
          );
  });
});

describe('one rule for a difference', () => {
  it('a plus or minus before an amount stands in the bridge only', () => {
    for (const view of ['eur', 'kwh']) {
      const s = costs(6, { view });
      for (const id of ['pxAnswer', 'steering', 'store', 'perfect'])
        expect(read(s.byId(id).textContent)).not.toMatch(/[+−]\s?€/);
      const box = s.byId('costs');
      const bridge = box.querySelector('.br')!;
      expect(read(bridge.textContent)).toContain('+€ 1,80 kost');
      expect(read(bridge.textContent)).toContain('−€ 0,60 levert op');
      expect(read(bridge.textContent)).toContain('+€ 2,40 duurder');
      // Without the bridge and its line per day: no sign left.
      const rest = [
        bridge.textContent,
        ...box
          .querySelectorAll('div')
          .filter(x => read(x.textContent).startsWith('per dag: stand-by'))
          .map(x => x.textContent),
      ].reduce((t, x) => t.split(x).join(''), box.textContent);
      expect(read(rest)).not.toMatch(/[+−]\s?€/);
    }
  });

  it('“Alle cijfers”: the last column in words, its title without a minus', () => {
    const fold = (n: number): FakeEl =>
      costs(n)
        .byId('costs')
        .querySelectorAll('details')
        .find(
          d =>
            d.querySelector('summary')!.textContent ===
            nl('settings.eval.all_figures')
        )!;
    const last = (f: FakeEl): FakeEl[] =>
      f.querySelectorAll('tr').map(r => r.children.at(-1) as FakeEl);
    const six = last(fold(6));
    expect(six.map(c => read(c.textContent))).toEqual([
      'App tegen sturing van toen',
      ...Array<string>(6).fill('€ 0,30 goedkoper'),
      '€ 1,80 goedkoper',
    ]);
    expect(coloured(six[7]!)).toEqual(['ok € 1,80 goedkoper']);
    // Four days together: no colour in the sum, a day keeps its own.
    const four = last(fold(4));
    expect(coloured(four[1]!)).toEqual(['ok € 0,30 goedkoper']);
    expect(read(four[5]!.textContent)).toBe('€ 1,20 goedkoper');
    expect(coloured(four[5]!)).toEqual([]);
    expect(nl('settings.eval.note')).not.toContain('negatief');
    expect(en.eval!.note).not.toContain('negative');
    // Both the same: even, and not red (it was, in the sum).
    const s = openSettings();
    const box = new FakeEl('div');
    s.page.renderEvaluation(
      s.homey,
      box,
      list(5, { actual: { net: 3.3 } }),
      {}
    );
    const cells = last(box.querySelector('details')!);
    expect(read(cells[6]!.textContent)).toBe('even duur');
    expect(coloured(cells[6]!)).toEqual([]);
    expect(read(box.textContent)).toContain(
      nl('settings.eval.better') + ': 0 van 5'
    );
  });

  it('the title says what is compared: with no battery', () => {
    expect(nl('settings.eval.title')).toContain('en zonder accu');
    expect(en.eval!.title).toContain('against no battery');
  });

  it('the plan amount: the difference, and with what', () => {
    const s = openSettings();
    const vs = (d: number): string =>
      read(s.page.pxVs(s.homey, d, true).textContent);
    expect(vs(3.78 - 4.68)).toBe('€ 0,90 goedkoper dan');
    for (const k of ['planview.net_line', 'planview.net_line_open']) {
      expect(nl('settings.' + k)).toContain('{net}. Dat is {vs} met alleen');
    }
  });
});

describe('too few days: the facts, no verdict', () => {
  it('the top of the tab after one day, two days and three', () => {
    const one = answers(costs(1));
    expect(one.map(a => read(a.textContent))).toEqual([
      'Nog te vroeg: 1 van de 3 volle dagen geteld. Die dag was € 0,40 duurder dan zonder accu.',
      'Nog te vroeg: 1 van de 5 volle dagen geteld. Die dag was de app € 0,30 goedkoper dan Sunpura AI, maar € 0,20 duurder dan zonder accu.',
    ]);
    expect(one.flatMap(coloured)).toEqual([]);
    const two = answers(costs(2));
    expect(two.map(a => read(a.textContent))).toEqual([
      'Nog te vroeg: 2 van de 3 volle dagen geteld. Laatste 7 dagen: € 0,80 duurder dan zonder accu (€ 0,40 per dag).',
      'Nog te vroeg: 2 van de 5 volle dagen geteld. Samen was de app € 0,60 goedkoper dan Sunpura AI, maar € 0,40 duurder dan zonder accu.',
    ]);
    expect(two.flatMap(coloured)).toEqual([]);
    const three = answers(costs(3));
    expect(read(three[0]!.textContent)).toBe(
      'Laatste 7 dagen: € 1,20 duurder dan zonder accu (€ 0,40 per dag; 3 dagen geteld).'
    );
    expect(cls(three[0]!)).toContain('bad');
    expect(coloured(three[1]!)).toEqual([]);
  });

  it('"duurder dan zonder accu" stays after five days, in its own colour', () => {
    const s = costs(5);
    const text =
      'Sunpura AI: de app was € 1,50 goedkoper (5 volle dagen, nagerekend), maar € 1,00 duurder dan zonder accu';
    for (const x of [answers(s)[1]!, s.byId('pxSteeringSum')]) {
      expect(read(x.textContent)).toBe(text);
      expect(cls(x)).toContain('ok');
      expect(coloured(x).slice(1)).toEqual([
        'bad , maar € 1,00 duurder dan zonder accu',
      ]);
    }
    const sum = s.byId('steering').querySelector('.dr-sum')!;
    expect(read(sum.textContent)).toContain(
      'De app was € 1,00 duurder dan zonder accu.'
    );
    // Not dearer than no battery: no second half.
    const good = costs(5, { periods: [period(5, { none: 17 })] });
    expect(read(answers(good)[1]!.textContent)).toBe(
      'Sunpura AI: de app was € 1,50 goedkoper (5 volle dagen, nagerekend)'
    );
    // Dearer than both; and no clear difference with the steering.
    const both = costs(5, {
      periods: [period(5, { actual: 16, modelGap: 0.05 })],
    });
    expect(read(answers(both)[1]!.textContent)).toBe(
      'Sunpura AI: de app was € 0,50 duurder (5 volle dagen, nagerekend), en € 1,00 duurder dan zonder accu'
    );
    const vague = costs(5, { periods: [period(5, { modelGap: 0.4 })] });
    expect(read(answers(vague)[1]!.textContent)).toMatch(
      /onzekerheid van de berekening\. Wel was de app € 1,00 duurder dan zonder accu$/
    );
  });

  it('while the app is Live: not "goedkoper dan de app (Live)"', () => {
    const s = costs(2, { periods: [period(2, { label: 'de app (Live)' })] });
    expect(read(answers(s)[1]!.textContent)).toContain(
      'Samen was de app € 0,60 goedkoper dan wat de accu echt deed, maar'
    );
  });

  it('a period that has ended gets no more days: "Te weinig", not "te vroeg"', () => {
    const s = costs(2, {
      periods: [
        period(1),
        period(4, { label: 'Homey flows', to: '2026-12-13 14:05' }),
      ],
    });
    const cards = s.byId('steering').querySelectorAll('.steer-period');
    expect(read(cards[0]!.querySelector('.dr-sum')!.textContent)).toMatch(
      /^Nog te vroeg: 1 van de 5 volle dagen geteld\. De app was/
    );
    const old = cards[1]!.querySelector('.dr-sum')!;
    expect(read(old.textContent)).toMatch(
      /^Te weinig dagen: 4 van de 5 volle dagen geteld\. De app was/
    );
    expect(coloured(old)).toEqual([]);
    expect(
      cards.flatMap(c => coloured(c.querySelector('.steer-crit')!))
    ).toEqual([]);
  });

  it('the bridge: "Samen" without a colour, its parts keep theirs', () => {
    const sumRow = (n: number): FakeEl =>
      costs(n).byId('costs').querySelector('.br-sum')!;
    const bar = (r: FakeEl): string => r.querySelector('.br-bar')!.className;
    for (const n of [1, 2]) {
      expect(coloured(sumRow(n))).toEqual([]);
      expect(bar(sumRow(n))).toBe('br-bar cost-none');
      const box = costs(n).byId('costs');
      expect(coloured(box.querySelector('.br')!)).toHaveLength(3);
      // The line above it says "Nog te vroeg" already: once is enough.
      const verdicts = box.querySelectorAll('.br-verdict');
      expect(coloured(verdicts.at(-1)!)).toEqual([]);
      expect(read(verdicts.at(-1)!.textContent)).not.toContain('Nog te vroeg');
    }
    expect(bar(sumRow(3))).toBe('br-bar cost-bad');
    expect(coloured(sumRow(3))).toEqual(['bad +€ 1,20 duurder']);
  });

  it('Overzicht: two days together say so first; "Gisteren" keeps its colour', () => {
    const card = (n: number, pick: number): FakeEl => {
      const s = openSettings();
      s.page.ovCost = pick;
      return s.page.costCard(
        s.homey,
        { report: { evaluation: list(n), recent: { d7: recent(n, 7) } } },
        'shadow'
      ) as FakeEl;
    };
    const verdict = (c: FakeEl): FakeEl => c.querySelector('.ux1-verdict')!;
    expect(read(verdict(card(2, 7)).textContent)).toBe(
      'Nog te vroeg: 2 van de 3 volle dagen geteld. Over 2 getelde dagen kostte de accu je € 0,80 (€ 0,40 per dag), vooral door de stand-by.'
    );
    expect(coloured(verdict(card(2, 7)))).toEqual([]);
    // The rows per kWh of those two days as well.
    expect(card(2, 7).querySelectorAll('.cost-val').flatMap(coloured)).toEqual(
      []
    );
    expect(card(3, 7).querySelectorAll('.cost-val').flatMap(coloured)).toEqual([
      'bad € 0,330 duurder',
      'bad € 0,350 duurder',
    ]);
    expect(coloured(verdict(card(3, 7)))).toEqual(['bad € 1,20']);
    // One day is a measured fact.
    expect(read(verdict(card(2, 1)).textContent)).toBe(
      'Duurder dan zonder accu Deze dag kostte de accu je € 0,40, vooral door de stand-by.'
    );
    expect(coloured(verdict(card(2, 1)))).toEqual(['bad € 0,40']);
  });

  it('per week, month and year: a row of one or two days has no colour', () => {
    const box = costs(2, { per: 'week' }).byId('costs');
    const rows = box.querySelector('table')!.querySelectorAll('tr');
    expect(coloured(rows[1]!)).toEqual([]);
    // 0.7.0: what was measured first, then the app.
    expect(coloured(rows[2]!)).toEqual([
      'bad € 17,50 duurder',
      'bad € 16,50 duurder',
    ]);
    const note = 'Minder dan 3 volle dagen: nog te vroeg, daarom zonder kleur.';
    expect(read(box.textContent)).toContain(note);
    expect(
      read(costs(3, { per: 'week' }).byId('costs').textContent)
    ).not.toContain(note);
  });

  it('per kWh: the sum and its row "Samen"', () => {
    const sum = (n: number): FakeEl =>
      costs(n, { view: 'kwh' })
        .byId('costs')
        .querySelectorAll('p')
        .find(p => read(p.textContent).includes('nagerekend: het plan'))!;
    expect(read(sum(1).textContent)).toBe(
      'Nog te vroeg: 1 van de 3 volle dagen geteld. Over 1 volle dag (10,0 kWh verbruik), nagerekend: het plan van de app was € 0,10 goedkoper dan alleen zelfconsumptie en € 0,20 duurder dan zonder accu.'
    );
    expect(coloured(sum(1))).toEqual([]);
    expect(coloured(sum(3))).toEqual([
      'ok € 0,30 goedkoper dan',
      'bad € 0,60 duurder dan',
    ]);
    const last = (n: number): FakeEl =>
      costs(n, { view: 'kwh' })
        .byId('costs')
        .querySelector('#pxCostDays')!
        .querySelectorAll('tr')
        .at(-1)!;
    expect(coloured(last(2))).toEqual([]);
    expect(coloured(last(3))).toEqual([
      'bad 0,350 duurder',
      'bad 0,330 duurder',
    ]);
  });

  it('the stored power: the days in the sentence, colour from three', () => {
    const line = (n: number): FakeEl => costs(n).byId('pxStoreSum');
    expect(read(line(1).textContent)).toMatch(
      /^Nog te vroeg: 1 van de 3 dagen geteld\. Stroom uit de accu \(2,0 kWh in 1 dag\) kostte/
    );
    expect(cls(line(1))).toEqual(['ux2-sec-sum']);
    expect(read(line(3).textContent)).toMatch(
      /^Stroom uit de accu \(6,0 kWh in 3 dagen\) kostte/
    );
    expect(cls(line(3))).toContain('ok');
    const last = (n: number): FakeEl =>
      costs(n)
        .byId('store')
        .querySelector('#pxStoreDays')!
        .querySelectorAll('tr')
        .at(-1)!;
    expect(coloured(last(2))).toEqual([]);
    expect(coloured(last(3))).toEqual([
      'ok € 0,250 goedkoper',
      'ok € 0,60 goedkoper',
    ]);
  });
});

describe('“Hoe dicht bij perfect?” and the strategies', () => {
  const perfect = (dates: string[], over: object = {}): SettingsPage => {
    const s = openSettings();
    s.page.perfectSeg = 'n';
    const days = dates.map(date => ({
      date,
      best: 0.4,
      app: -0.2,
      real: -0.3,
      appPct: -50,
      realPct: -75,
      counts: true,
      off: false,
    }));
    const n = days.length;
    s.page.renderPerfect(s.homey, {
      perfect: {
        days,
        yesterday: days.at(-1),
        sum: {
          n,
          best: 0.4 * n,
          app: -0.2 * n,
          real: -0.3 * n,
          appPct: -50,
          realPct: -75,
        },
        todo: 0,
        ...over,
      },
    });
    return s;
  };

  it('the period in the sentence, how many days count, words for a loss', () => {
    // 08, 09, 10 and 14-12: four days, of the last seven.
    const s = perfect([DATES[3]!, DATES[4]!, DATES[5]!, DATES[9]!]);
    expect(read(s.byId('pxPerfectSum').textContent)).toBe(
      'Over 4 van de afgelopen 7 dagen: het plan van de app was duurder dan zonder accu.'
    );
    const box = s.byId('perfect');
    expect(box.buttons().map(read)).toEqual(['Gisteren', 'Laatste 7 dagen']);
    const text = read(box.textContent);
    expect(text).toContain('Geteld: 4 volle dagen, di 08-12 t/m ma 14-12.');
    expect(text).toContain('Plan van de app€ 0,80 duurder');
    expect(text).not.toMatch(/−\s?€/);
    expect(coloured(box)).toEqual(Array(2).fill('bad duurder dan zonder accu'));
  });

  it('two days: too early, without a colour; one day of it is a fact', () => {
    const s = perfect([DATES[8]!, DATES[9]!]);
    expect(read(s.byId('pxPerfectSum').textContent)).toMatch(
      /^Nog te vroeg: 2 van de 3 volle dagen geteld\. Over de afgelopen 2 dagen: /
    );
    expect(coloured(s.byId('perfect'))).toEqual([]);
    s.byId('perfect').press('Gisteren');
    expect(coloured(s.byId('perfect'))).toHaveLength(2);
  });

  const strategies = (n: number, diff: number, real = 0.03): SettingsPage => {
    const s = openSettings();
    s.page.renderStrategies(s.homey, {
      status: {
        strategies: {
          dates: DATES.slice(0, n),
          todo: 0,
          missing: [],
          reservePct: 30,
          tradeW: 800,
          own: null,
          ways: [
            { id: 'ems', eur: 9 + diff, diff },
            { id: 'none', eur: 9, diff: 0 },
            { id: 'real', eur: 9 + real, diff: real },
          ],
        },
      },
    });
    return s;
  };

  it('a strategy within two cents a day is as good as the same', () => {
    const s = strategies(3, -0.01);
    const sum = s.byId('pxStrategiesSum');
    expect(read(sum.textContent)).toBe(
      'Goedkoopste strategie: Laagste rekening, vrijwel even duur als zonder accu (laatste 7 dagen; 3 dagen geteld).'
    );
    expect(cls(sum)).toEqual(['ux2-sec-sum']);
    const box = s.byId('strategies');
    expect(read(box.textContent)).toContain(
      'Vrijwel even duur = minder dan 2 cent verschil per dag.'
    );
    // The meter by the rule of the costs above it: a sum of three days.
    expect(coloured(box)).toEqual(['bad € 0,03 duurder dan zonder accu']);
    const clear = strategies(3, -0.3);
    expect(cls(clear.byId('pxStrategiesSum'))).toContain('ok');
    expect(read(clear.byId('strategies').textContent)).not.toContain(
      'Vrijwel even duur ='
    );
  });

  it('two days: "Nog te vroeg" and what was found, no colour', () => {
    const s = strategies(2, -0.3);
    expect(read(s.byId('pxStrategiesSum').textContent)).toBe(
      'Nog te vroeg: 2 van de 3 volle dagen geteld. Goedkoopste strategie: Laagste rekening, € 0,30 goedkoper dan zonder accu (laatste 7 dagen).'
    );
    expect(cls(s.byId('pxStrategiesSum'))).toEqual(['ux2-sec-sum']);
    expect(coloured(s.byId('strategies'))).toEqual([]);
  });
});

describe('in English', () => {
  it('the same sentences', () => {
    expect(
      answers(costs(1, { homey: EN })).map(a => read(a.textContent))
    ).toEqual([
      'Too early to say: 1 of the 3 full days counted. That day was € 0,40 more expensive than without a battery.',
      'Too early to say: 1 of the 5 full days counted. That day the app was € 0,30 cheaper than Sunpura AI, but € 0,20 more expensive than without a battery.',
    ]);
    expect(
      answers(costs(6, { homey: EN })).map(a => read(a.textContent))
    ).toEqual([
      'Last 7 days: € 2,40 more expensive than without a battery (€ 0,40 per day; 6 days counted).',
      'Sunpura AI: the app was € 1,80 cheaper (6 full days, recalculated), but € 1,20 more expensive than without a battery',
    ]);
  });
});
