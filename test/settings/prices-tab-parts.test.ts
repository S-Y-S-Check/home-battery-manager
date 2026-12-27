import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FakeEl, nl, openSettings } from './page-runner';

/**
 * 0.5.6 (overzichtelijkheid): tab Prijzen en kosten in parts. Four
 * chips jump to a part; the two answers stand first; everything after
 * "Wat kostte een kWh?" is a closed block with its verdict in the line you
 * tap; euros come before per kWh; every result says which days it counts;
 * the editor of the periods is behind a button; Tarief and Rekenhulp are
 * one closed block; the four criteria are written in words; and the five
 * things that are compared carry the same names everywhere on the tab.
 */

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const WJ = String.fromCharCode(8288);
const read = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-').split(WJ).join('');
const fill = (key: string, map: Record<string, string | number>): string =>
  Object.keys(map).reduce(
    (acc, k) => acc.split(`{${k}}`).join(String(map[k])),
    nl(key)
  );
const cls = (x: FakeEl): string[] =>
  (x.getAttribute('class') ?? x.className ?? '').split(' ').filter(Boolean);
const html = readFileSync('settings/index.html', 'utf8');
const tab = html.slice(
  html.indexOf('<section id="tab-prices"'),
  html.indexOf('</section>', html.indexOf('<section id="tab-prices"'))
);

function evalDay(
  date: string,
  v: { me: number; app: number; self: number; none: number },
  store: { out: number; cost: number; value: number } | null = null,
  quarters = 96
) {
  return {
    v: 6,
    date,
    quarters,
    planned: quarters,
    prices: 'Homey Energie',
    socStart: 0.5,
    houseKwh: 10,
    meanPrice: 0.3,
    measured: { net: v.me },
    actual: { net: v.me },
    app: { net: v.app },
    self: { net: v.self },
    none: { cost: v.none },
    store: store
      ? { outKwh: store.out, costPerKwh: store.cost, valuePerKwh: store.value }
      : null,
  };
}
// Newest first, as GET /ems/shadow sends them.
const LIST = [
  evalDay(
    '2026-12-16',
    { me: 3.4, app: 3.1, self: 3.3, none: 3.0 },
    { out: 2, cost: 0.4, value: 0.3 }
  ),
  evalDay(
    '2026-12-15',
    { me: 3.2, app: 3.0, self: 3.4, none: 3.1 },
    { out: 4, cost: 0.25, value: 0.35 }
  ),
  evalDay('2026-12-14', { me: 3.0, app: 2.9, self: 3.0, none: 2.8 }, null, 80),
];
const D7 = {
  span: 7,
  days: 2,
  from: '2026-12-10',
  to: '2026-12-16',
  missing: [],
  houseKwh: 20,
  avg: 0.3,
  none: 6.1,
  self: 6.7,
  app: 6.1,
  measured: 6.6,
  cheaper: 0,
  dearer: 2,
  split: null,
};
// 0.6.9: a verdict in colour needs five full days for the app against the
// steering, three for a sum: `D7` and `PERIOD` have two, these enough.
const D7_FULL = { ...D7, days: 6, measured: 7.6, cheaper: 1, dearer: 5 };
const PERIOD = {
  label: 'Sunpura AI',
  from: '2026-12-13 14:05',
  to: null,
  dates: ['2026-12-15', '2026-12-16'],
  mixed: 0,
  measured: 6.6,
  actual: 6.7,
  app: 6.1,
  self: 6.7,
  none: 6.1,
  worseDays: [],
  betterDays: 2,
  modelGap: 0.05,
  criteria: { c1: false, c2: true, c3: true, c4: true },
};
const PERIOD_FULL = {
  ...PERIOD,
  dates: ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16'],
  criteria: { c1: true, c2: true, c3: true, c4: true },
};

function costs(
  view: 'eur' | 'kwh' | null,
  over: { periods?: object[]; recent?: object | null } = {}
) {
  const s = openSettings();
  if (view) s.page.costView = view;
  s.page.renderCosts(s.homey, {
    status: { steer: { mode: 'shadow' } },
    report: {
      evaluation: LIST,
      steerOf: {},
      periods: over.periods ?? [],
      ...(over.recent === null ? {} : { recent: { d7: over.recent ?? D7 } }),
    },
  });
  return s;
}

describe('Inzicht, Kosten: the parts in the page', () => {
  // 0.7.0: the answers before the jumps and the refresh: there were three rows
  // of buttons above the first number.
  it('answers, jumps, prices, costs, then the closed blocks', () => {
    const order = [
      'id="pxAnswer"',
      'id="pxChips"',
      'id="pxRefresh"',
      'id="prices"',
      'id="costs"',
      'id="pxCompare"',
      'id="pxSteeringFold"',
      'id="steering"',
      'id="pxStrategiesFold"',
      'id="strategies"',
      'id="pxStoreFold"',
      'id="store"',
      'id="pxSalderingFold"',
      'id="saldering"',
    ].map(x => tab.indexOf(x));
    expect(order.every(i => i >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    // 0.7.0: the tariff and the calculator have a sheet: Stroomcontract.
    const at = html.indexOf('<section id="tab-contract"');
    const contract = html.slice(at, html.indexOf('</section>', at));
    for (const id of ['pxSetupFold', 'tariff', 'priceHelp']) {
      expect(tab, id).not.toContain(`id="${id}"`);
      expect(contract, id).toContain(`id="${id}"`);
    }
  });

  it('every block after "Wat kostte een kWh?" is closed by default', () => {
    const folds = [...tab.matchAll(/<details[^>]*>/g)].map(m => m[0]);
    // 0.5.6: with "Hoe dicht bij perfect?".
    expect(folds).toHaveLength(5);
    for (const f of folds) {
      expect(f).toContain('class="ux2-sec"');
      expect(f).not.toMatch(/\sopen\b/);
    }
  });

  it('four jumps, each to a part that exists; "Contract" opens its sheet', () => {
    const s = openSettings();
    const chips = s.byId('pxChips').parent!.querySelectorAll('.ux2-chip');
    expect(chips.map(c => c.getAttribute('data-i18n'))).toEqual([
      'settings.prices.chip_now',
      'settings.prices.chip_costs',
      'settings.prices.chip_compare',
      'settings.prices.chip_setup',
    ]);
    expect(
      ['chip_now', 'chip_costs', 'chip_compare', 'chip_setup'].map(k =>
        nl('settings.prices.' + k)
      )
    ).toEqual(['Prijs nu', 'Per dag', 'Vergelijken', 'Contract']);
    for (const c of chips.slice(0, 3)) {
      expect(s.byId(c.getAttribute('data-px-jump')!)).toBeTruthy();
    }
    s.page.showTab(s.homey, 'prices');
    s.page.pxChips(s.homey);
    // A jump to a closed block opens it.
    s.page.pxJump(s.homey, 'pxSteeringFold');
    expect(s.byId('pxSteeringFold').open).toBe(true);
    expect(s.page.activeTab).toBe('prices');
    chips[3]!.fire('click');
    expect(s.page.activeTab).toBe('contract');
  });
});

describe('Inzicht: no word on a jump that a tab or a sheet has too', () => {
  it('"Kosten" and "Instellen" stood there twice, with another meaning', () => {
    for (const [nlOrEn, texts] of (['nl', 'en'] as const).map(
      l =>
        [
          l,
          JSON.parse(readFileSync(`locales/${l}.json`, 'utf8')).settings,
        ] as const
    )) {
      const names = Object.entries(texts.shell as Record<string, string>)
        .filter(([k]) => /^(tab|sheet)_/.test(k))
        .map(([, v]) => v);
      for (const block of ['prices', 'appl']) {
        const jumps = Object.entries(texts[block] as Record<string, string>)
          .filter(([k]) => k.startsWith('chip_'))
          .map(([, v]) => v);
        expect(jumps, block).toHaveLength(4);
        for (const j of jumps) expect(names, `${nlOrEn} ${j}`).not.toContain(j);
      }
    }
  });

  it('the refresh stands under the answers of Kosten, else above the sheet', () => {
    const s = openSettings({ nested: true });
    const at = (): string => s.byId('refreshBar').parentNode!.id;
    s.page.showTab(s.homey, 'prices');
    expect(at()).toBe('pxRefresh');
    expect(s.byId('refreshBar').hidden).toBe(false);
    s.page.showTab(s.homey, 'battery');
    expect(at()).toBe('refreshHome');
    s.page.showTab(s.homey, 'overview');
    expect(s.byId('refreshBar').hidden).toBe(true);
  });
});

describe('Inzicht, Kosten: the answers at the top', () => {
  it('nothing to say: the card stays hidden', () => {
    const s = costs('eur', { recent: null });
    expect(s.byId('pxAnswer').hidden).toBe(true);
    expect(s.byId('pxAnswer').buttons()).toEqual([]);
  });

  it('the battery over the last 7 days, and the app against the steering', () => {
    const s = openSettings();
    const r = {
      status: { steer: { mode: 'shadow' } },
      report: {
        evaluation: LIST,
        periods: [PERIOD_FULL],
        recent: { d7: D7_FULL },
      },
    };
    s.page.renderCosts(s.homey, r);
    const box = s.byId('pxAnswer');
    expect(box.hidden).toBe(false);
    const ans = box.querySelectorAll('.ux2-ans');
    expect(ans).toHaveLength(2);
    expect(read(ans[0]!.textContent)).toBe(
      nl('settings.cost.answer_battery') +
        'Laatste 7 dagen: € 1,50 duurder dan zonder accu ' +
        '(€ 0,25 per dag; 6 dagen geteld).'
    );
    expect(cls(ans[0]!.querySelector('.ux2-ans-text')!)).toContain('bad');
    expect(read(ans[1]!.textContent)).toBe(
      nl('settings.steering.answer_label') +
        fill('settings.steering.head_cheaper', {
          who: 'Sunpura AI',
          eur: '0,60',
          days: fill('settings.steering.days', { n: 5 }),
        })
    );
    expect(cls(ans[1]!.querySelector('.ux2-ans-text')!)).toContain('ok');
    // While the app is Live it is that steering itself: then not "de app
    // was goedkoper" (than what?), but its plan against what happened.
    const live = openSettings();
    live.page.renderCosts(live.homey, {
      ...r,
      report: {
        ...r.report,
        periods: [{ ...PERIOD_FULL, label: 'de app (Live)' }],
      },
    });
    const head = read(
      live.byId('pxAnswer').querySelectorAll('.ux2-ans')[1]!.textContent
    );
    expect(head).toContain(
      'het plan was € 0,60 goedkoper dan wat de accu echt deed'
    );
    expect(read(live.byId('steering').textContent)).toContain(
      'Het plan was € 0,60 goedkoper dan wat de accu echt deed: samen over'
    );
    expect(read(live.byId('steering').textContent)).not.toContain(
      'De app was €'
    );
    // A tap opens the card it is about.
    expect(s.byId('pxSteeringFold').open).toBe(false);
    ans[1]!.fire('click');
    expect(s.byId('pxSteeringFold').open).toBe(true);
  });
});

describe('Inzicht, Kosten: "Wat kostte een kWh?"', () => {
  it('euros first, per kWh second', () => {
    const s = costs(null);
    expect(s.page.costView).toBe('eur');
    const seg = s.byId('costs').querySelector('.seg')!;
    expect(seg.buttons()).toEqual([
      nl('settings.cost.view_eur'),
      nl('settings.cost.view_kwh'),
    ]);
  });

  it('the headline over the last 7 days, with the days it counts', () => {
    const head = costs('eur').byId('costs').querySelector('#pxCostHead')!;
    const text = read(head.textContent);
    expect(text).toContain(
      'Nog te vroeg: 2 van de 3 volle dagen geteld. Laatste 7 dagen: ' +
        '€ 0,50 duurder dan zonder accu (€ 0,25 per dag).'
    );
    expect(text).toContain('Geteld: 2 van de 7 dagen, do 10-12 t/m wo 16-12.');
  });

  it('per kWh: the sum in words above a closed table per day', () => {
    const box = costs('kwh').byId('costs');
    const fold = box.querySelector('#pxCostDays')!;
    expect(fold.tag).toBe('details');
    expect(fold.open).toBe(false);
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      'Tabel per dag'
    );
    expect(fold.querySelectorAll('table')).toHaveLength(1);
    // No table outside the fold; the sum and its days are outside it.
    expect(box.querySelectorAll('table')).toHaveLength(1);
    const text = read(box.textContent);
    const sum =
      'Nog te vroeg: 2 van de 3 volle dagen geteld. ' +
      'Samen over 2 volle dagen (20,0 kWh verbruik), nagerekend: het plan ' +
      'van de app was € 0,60 goedkoper dan alleen zelfconsumptie en even ' +
      'duur als zonder accu.';
    expect(text).toContain(sum);
    expect(text.indexOf(sum)).toBeLessThan(text.indexOf('Tabel per dag'));
    expect(text).toContain('Geteld: 2 volle dagen, di 15-12 t/m wo 16-12.');
    expect(text).not.toContain('(− = goedkoper)');
  });

  it('euros per day: the days that count stand under the dots', () => {
    const text = read(costs('eur').byId('costs').textContent);
    expect(text).toContain('Geteld: 2 volle dagen, di 15-12 t/m wo 16-12.');
  });
});

describe('Inzicht, Kosten: “Wie stuurde de accu?”', () => {
  const steering = (period: object) => {
    const s = openSettings();
    s.page.renderSteering(s.homey, {
      report: { periods: [period], evaluation: LIST },
    });
    return s;
  };

  it('the verdict stands in the line of the closed block', () => {
    const s = steering(PERIOD_FULL);
    const sum = s.byId('pxSteeringSum');
    expect(read(sum.textContent)).toBe(
      'Sunpura AI: de app was € 0,60 goedkoper (5 volle dagen, nagerekend)'
    );
    expect(cls(sum)).toEqual(['ux2-sec-sum', 'ok', 'px-amounts']);
    expect(s.byId('pxSteeringFold').open).toBe(false);
  });

  it('without a day: the line says so', () => {
    const s = openSettings();
    s.page.renderSteering(s.homey, { report: { periods: [] } });
    expect(read(s.byId('pxSteeringSum').textContent)).toBe(
      nl('settings.steering.head_none')
    );
  });

  it('a lead smaller than the error of the sum gets no colour', () => {
    const s = steering({ ...PERIOD_FULL, modelGap: 0.4 });
    const card = s.byId('steering').querySelector('.steer-period')!;
    expect(cls(card.querySelector('.dr-sum')!)).toEqual(['dr-sum']);
    expect(read(card.textContent)).toContain(
      fill('settings.steering.sum_unsure', { gap: '0,40' })
    );
    const sum = s.byId('pxSteeringSum');
    expect(read(sum.textContent)).toContain('geen duidelijk verschil');
    expect(cls(sum)).toEqual(['ux2-sec-sum']);
  });

  it('the four checks in words, with what was found and how many are met', () => {
    const card = steering(PERIOD)
      .byId('steering')
      .querySelector('.steer-period')!;
    const text = read(card.textContent);
    expect(text).toContain('Kan de app het sturen overnemen? Vier toetsen:');
    const lines = card
      .querySelector('.steer-crit')!
      .querySelectorAll('li')
      .map(li => read(li.textContent));
    expect(lines).toEqual([
      'Genoeg dagen: 2 (minstens 5)',
      'Samen niet duurder dan de sturing van toen: € 0,60 goedkoper',
      'Geen dag meer dan € 0,25 duurder',
      'De berekening klopt met de meter: gemiddeld € 0,05 per dag verschil (hooguit € 0,30)',
    ]);
    expect(text).not.toMatch(/\bC[1-4]\b/);
    expect(text).toContain('3 van de 4 gehaald.');
    const all = steering({
      ...PERIOD,
      criteria: { c1: true, c2: true, c3: true, c4: true },
    }).byId('steering');
    expect(read(all.textContent)).toContain(nl('settings.steering.crit_all'));
  });

  it('the word about Live stands only under the period that runs now', () => {
    const ALL = { c1: true, c2: true, c3: true, c4: true };
    const ended = {
      ...PERIOD,
      label: 'Oude scripts',
      from: '2026-11-29 00:00',
      to: '2026-12-13 14:05',
      dates: ['2026-12-01', '2026-12-02'],
      criteria: ALL,
    };
    const s = openSettings();
    s.page.renderSteering(s.homey, {
      report: { periods: [PERIOD, ended], evaluation: LIST },
    });
    const cards = s.byId('steering').querySelectorAll('.steer-period');
    expect(cards).toHaveLength(2);
    const met = (card: FakeEl): string =>
      read(card.querySelector('.ux2-met')!.textContent);
    expect(met(cards[0]!)).toBe('3 van de 4 gehaald.');
    // Ended, about another steerer: the count, no advice to go Live.
    expect(met(cards[1]!)).toBe('4 van de 4 gehaald.');
    expect(read(cards[1]!.textContent)).not.toContain('Live');
    // The running period that meets all four does get the word about Live.
    const s2 = openSettings();
    s2.page.renderSteering(s2.homey, {
      report: {
        periods: [{ ...PERIOD, criteria: ALL }, ended],
        evaluation: LIST,
      },
    });
    const cards2 = s2.byId('steering').querySelectorAll('.steer-period');
    expect(met(cards2[0]!)).toBe(nl('settings.steering.crit_all'));
    expect(met(cards2[1]!)).toBe('4 van de 4 gehaald.');
  });

  it('a running period without a full day: an older period does not answer', () => {
    const old = {
      ...PERIOD,
      label: 'Old',
      from: '2026-12-13 14:05',
      to: '2026-12-17 09:00',
    };
    const fresh = {
      ...PERIOD,
      label: 'Nieuw',
      from: '2026-12-17 09:00',
      to: null,
      dates: [],
      mixed: 1,
    };
    const blank = { ...fresh, mixed: 0, empty: 'none' };
    for (const now of [fresh, blank]) {
      const s = openSettings();
      s.page.renderCosts(s.homey, {
        status: { steer: { mode: 'shadow' } },
        report: { evaluation: LIST, periods: [now, old], recent: { d7: D7 } },
      });
      const sum = s.byId('pxSteeringSum');
      expect(read(sum.textContent)).toBe(
        'Nieuw: nog geen volle dagen om te vergelijken.'
      );
      expect(cls(sum)).toEqual(['ux2-sec-sum', 'muted']);
      // The second answer at the top is left out; the old period is still
      // in the card, with its own verdict.
      const ans = s.byId('pxAnswer').querySelectorAll('.ux2-ans');
      expect(ans).toHaveLength(1);
      expect(read(s.byId('pxAnswer').textContent)).not.toContain('Old');
      expect(read(s.byId('steering').textContent)).toContain('Old');
    }
  });

  it('a period still to begin does not hide the verdict of the running one', () => {
    const s = steering({ ...PERIOD });
    const next = {
      ...PERIOD,
      label: 'Straks',
      from: '2026-12-30 00:00',
      dates: [],
      empty: 'future',
    };
    s.page.renderSteering(s.homey, {
      report: {
        periods: [next, { ...PERIOD_FULL, to: '2026-12-30 00:00' }],
        evaluation: LIST,
      },
    });
    expect(read(s.byId('pxSteeringSum').textContent)).toBe(
      'Sunpura AI: de app was € 0,60 goedkoper (5 volle dagen, nagerekend)'
    );
  });

  it('which days are counted stands under the name of the period', () => {
    const text = read(steering(PERIOD).byId('steering').textContent);
    expect(text).toContain('Geteld: 2 volle dagen, di 15-12 t/m wo 16-12.');
  });

  it('the periods are behind the button “Periodes aanpassen”', () => {
    const s = steering(PERIOD);
    const box = s.byId('steering');
    const edit = box.querySelector('#steerEditBox')!;
    expect(edit.hidden).toBe(true);
    // Everything of the editor is inside it: its title, Save and Add.
    expect(edit.buttons()).toEqual(
      expect.arrayContaining([
        nl('settings.steering.add'),
        nl('settings.steering.save'),
      ])
    );
    expect(
      box.buttons().filter(b => b === nl('settings.steering.save'))
    ).toHaveLength(1);
    box.press('Periodes aanpassen');
    expect(edit.hidden).toBe(false);
    expect(box.buttons()).toContain('Periodes sluiten');
    // Open stays open when the data is drawn again.
    s.page.renderSteering(s.homey, {
      report: { periods: [PERIOD], evaluation: LIST },
    });
    expect(s.byId('steering').querySelector('#steerEditBox')!.hidden).toBe(
      false
    );
  });
});

describe('Inzicht, Kosten: the other closed blocks', () => {
  it('strategies: the cheapest one in the line', () => {
    const s = openSettings();
    s.page.renderStrategies(s.homey, {
      status: {
        strategies: {
          dates: ['2026-12-14', '2026-12-15', '2026-12-16'],
          todo: 0,
          redo: false,
          missing: [],
          reservePct: 30,
          tradeW: 800,
          tradeWarn: false,
          own: null,
          ways: [
            { id: 'none', eur: 9.98, diff: 0 },
            { id: 'trade', eur: 10.48, diff: 0.5 },
            { id: 'ems', eur: 10.54, diff: 0.56 },
            { id: 'self', eur: 10.95, diff: 0.97 },
            { id: 'real', eur: 11.34, diff: 1.36 },
          ],
        },
      },
    });
    const sum = s.byId('pxStrategiesSum');
    expect(read(sum.textContent)).toBe(
      'Goedkoopste strategie: Handelen met het net, € 0,50 duurder dan ' +
        'zonder accu (laatste 7 dagen; 3 dagen geteld).'
    );
    expect(cls(sum)).toContain('bad');
    // The names of the tab: the meter, and self-consumption only.
    const text = read(s.byId('strategies').textContent);
    expect(text).toContain('Gemeten (meter)');
    expect(text).toContain('Nul op de meter (alleen zelfconsumptie)');
  });

  it('strategies: nothing yet', () => {
    const s = openSettings();
    s.page.renderStrategies(s.homey, { status: {} });
    expect(read(s.byId('pxStrategiesSum').textContent)).toBe(
      nl('settings.strategies.none_yet')
    );
  });

  it('cost of the stored power: what it compares first, words, no plus', () => {
    const s = costs('eur');
    const box = s.byId('store');
    const text = read(box.textContent);
    expect(text.startsWith(nl('settings.cost.store_first'))).toBe(true);
    // 2 × 0,40 + 4 × 0,25 = 1,80 over 6 kWh; the grid 0,60 + 1,40 = 2,00.
    const sum =
      'Nog te vroeg: 2 van de 3 dagen geteld. Stroom uit de accu (6,0 kWh ' +
      'in 2 dagen) kostte € 0,300 per kWh; uit het net was dat op die ' +
      'momenten € 0,333.';
    expect(read(s.byId('pxStoreSum').textContent)).toBe(sum);
    expect(cls(s.byId('pxStoreSum'))).toEqual(['ux2-sec-sum']);
    expect(text).toContain(sum);
    expect(text).toContain(
      'Geteld: 2 dagen waarop de accu stroom leverde, di 15-12 t/m wo 16-12.'
    );
    const fold = box.querySelector('#pxStoreDays')!;
    expect(fold.open).toBe(false);
    const cells = fold.querySelectorAll('td').map(c => read(c.textContent));
    expect(cells).toContain('€ 0,20 duurder');
    expect(cells).toContain('€ 0,40 goedkoper');
    expect(cells.some(c => c.includes('+€'))).toBe(false);
    expect(read(fold.textContent)).toContain('Verschil met het net');
    expect(read(fold.textContent)).not.toContain('Opbrengst');
  });

  it('end of net metering: both amounts in the line', () => {
    const s = openSettings();
    s.page.renderSaldering(s.homey, {
      feedIn: null,
      exportRule: null,
      saldering: {
        days: 14,
        from: '2026-12-01',
        to: '2026-12-14',
        exportKwh: 1.44,
        extraEurMonth: 0.89,
        sunStoredKwh: 0.04,
        batteryEurMonth: 0.02,
        exportEur: 0.02,
        endDate: '2027-01-01',
        exportFormula: null,
        formulaDays: 0,
        exportAvg: 0.04,
        ruleAvg: null,
      },
    });
    expect(read(s.byId('pxSalderingSum').textContent)).toBe(
      'Zonder saldering ± € 0,89 per maand extra; opgeslagen zon levert ' +
        'dan ± € 0,02 per maand op (uit 14 dagen).'
    );
    const none = openSettings();
    none.page.renderSaldering(none.homey, {});
    expect(read(none.byId('pxSalderingSum').textContent)).toBe(
      nl('settings.saldering.none')
    );
  });

  it('"Prijzen instellen": the supplier in its line', () => {
    const s = openSettings();
    // Not read yet whether one was chosen (0.7.0, round 2), then: none.
    s.page.pxSetup(s.homey, { feedIn: null });
    expect(read(s.byId('pxSetupSum').textContent)).toBe(
      nl('settings.notice.wait')
    );
    s.page.feedIn = { presets: [], choice: null };
    s.page.pxSetup(s.homey, { feedIn: null });
    expect(read(s.byId('pxSetupSum').textContent)).toBe(
      nl('settings.prices.setup_sum_none')
    );
    const chosen = openSettings();
    chosen.page.pxSetup(chosen.homey, {
      feedIn: { supplier: 'zonneplan', name: 'Zonneplan' },
    });
    expect(read(chosen.byId('pxSetupSum').textContent)).toBe(
      fill('settings.prices.setup_sum_supplier', { name: 'Zonneplan' })
    );
  });
});

describe('Inzicht, Kosten: one name for each thing compared', () => {
  const texts = (lang: string) =>
    (
      JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: Record<string, Record<string, string>>;
      }
    ).settings;

  it('the meter, the steering of that day and the plan, in both languages', () => {
    const t = texts('nl');
    expect([
      t.cost!.col_measured,
      t.cost!.col_measured_live,
      t.eval!.measured,
      t.steering!.measured,
      t.strategies!.w_real,
    ]).toEqual(Array(5).fill('Gemeten (meter)'));
    expect([t.eval!.actual, t.eval!.scripts, t.steering!.actual]).toEqual(
      Array(3).fill('Sturing van toen (nagerekend)')
    );
    expect(t.steering!.app).toBe('Plan van de app (nagerekend)');
    expect([t.cost!.col_none, t.eval!.none_col, t.steering!.none]).toEqual(
      Array(3).fill('Zonder accu')
    );
    expect([t.eval!.self, t.steering!.self]).toEqual(
      Array(2).fill('Alleen zelfconsumptie')
    );
    const e = texts('en');
    expect([
      e.cost!.col_measured,
      e.eval!.measured,
      e.steering!.measured,
      e.strategies!.w_real,
    ]).toEqual(Array(4).fill('Measured (meter)'));
    expect([e.eval!.actual, e.steering!.actual]).toEqual(
      Array(2).fill('Steering of that day (recalculated)')
    );
    expect([
      e.cost!.col_none,
      e.eval!.none_col,
      e.steering!.none,
      e.strategies!.w_none,
    ]).toEqual(Array(4).fill('No battery'));
    expect([e.eval!.self, e.steering!.self]).toEqual(
      Array(2).fill('Self-consumption only')
    );
  });

  it('no "(model)", "werkelijke sturing" or C1 to C4 left on this tab', () => {
    for (const lang of ['nl', 'en']) {
      const t = texts(lang);
      const all = ['cost', 'eval', 'steering', 'strategies']
        .flatMap(g => Object.values(t[g]!))
        .join('\n');
      expect(all).not.toMatch(/\(model\)|werkelijke sturing|real steering/);
      expect(all).not.toMatch(/\bC[1-4]\b/);
    }
  });
});
