import { describe, expect, it } from 'vitest';
import { recentCost, type CostDay } from '../../lib/ems/cost-periods';
import { sumSplitKwh, type SplitKwh } from '../../lib/ems/evaluate';
import { FakeEl, nl, openSettings } from './page-runner';
import {
  find,
  fmt,
  load,
  report,
  said,
  section,
  words,
  type Kid,
} from './report-kit';
import { evalDay, madeUpDay } from '../report-rows';

/**
 * 0.7.0, the last round (PB106): what the battery cost stays red and what it
 * saved green, always with the coin of the prices and the word, never the
 * colour alone; a warning sign is for faults. And the amounts of "Waar komt dat
 * verschil vandaan?" can be checked by hand: the days of the card, and the kWh
 * and the price behind each part.
 */

const read = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const r4 = (x: number): number => Math.round(x * 1e4) / 1e4;
const r2 = (x: number): number => Math.round(x * 100) / 100;

/** Ten days whose parts are the rounded kWh × price, as the app makes them. */
const DAYS: CostDay[] = Array.from({ length: 10 }, (_, i) => {
  const p = 0.3 + ((i * 7) % 5) / 50;
  const eur = {
    standby: 0.888 * p,
    loss: (0.55 + (i % 3) / 10) * p,
    in: 3.1 * 0.043,
    out: (2 + (i % 4)) * 0.091,
    ahead: ((i % 3) - 1) / 100,
  };
  const kwh: SplitKwh = {
    standbyKwh: 0.888,
    standbyEur: r4(eur.standby),
    lossKwh: r4(0.55 + (i % 3) / 10),
    lossEur: r4(eur.loss),
    inKwh: 3.1,
    inEur: r4(eur.in),
    outKwh: 2 + (i % 4),
    outEur: r4(eur.out),
    aheadEur: eur.ahead,
    ...{ sunKwh: 0, sunEur: 0 },
  };
  const split = {
    standby: r2(eur.standby),
    loss: r2(eur.loss),
    shift: r2(eur.in + eur.out + eur.ahead),
    sun: 0,
  };
  const diff = r2(split.standby + split.loss - split.shift);
  return {
    date: `2026-12-${String(14 - i).padStart(2, '0')}`,
    ...{ quarters: 96, planned: 96, prices: 'x' },
    ...{ houseKwh: 10, meanPrice: p },
    measured: { net: r2(3 + diff) },
    actual: { net: r2(3 + diff) },
    app: { net: i % 2 ? 2.7 : 3.2 },
    self: { net: 3.3 },
    none: { cost: 3 },
    split: { ...split, kwh },
    store: { outKwh: 2, costPerKwh: i % 2 ? 0.25 : 0.45, valuePerKwh: 0.35 },
  };
});
const answer = (list = DAYS) => ({
  status: { steer: { mode: 'live' } },
  mode: 'live',
  report: {
    evaluation: list,
    periods: [],
    recent: { d7: recentCost(list, 7), d14: recentCost(list, 14) },
  },
});
const draw = (list = DAYS, set: Record<string, unknown> = {}) => {
  const s = openSettings();
  Object.assign(s.page, set);
  s.page.renderCosts(s.homey, answer(list));
  return s;
};
const NOVEMBER = Array.from({ length: 30 }, (_, i) =>
  madeUpDay(`2026-11-${String(i + 1).padStart(2, '0')}`, i)
);
const svgCls = (x: FakeEl): string => String(x.attrs.class ?? '');
const coins = (x: FakeEl): FakeEl[] =>
  x.all().filter(n => n.tag === 'svg' && /vs-coin/.test(svgCls(n)));

describe('dearer and cheaper: colour, coin and word together', () => {
  const check = (box: FakeEl): number => {
    let n = 0;
    for (const x of [box, ...box.all()]) {
      const cls = String(x.className ?? '').split(' ');
      const text = read(x.textContent);
      if (!cls.some(c => c === 'ok' || c === 'bad') || !/\d,\d/.test(text))
        continue;
      n++;
      expect(coins(x).length, text).toBeGreaterThan(0);
      expect(text).toMatch(/duurder|goedkoper|kost|levert op|^€ \d+,\d\d$/);
      expect(text).not.toContain('⚠');
      // The red coin with red, the green one with green.
      const kind = cls.includes('bad') ? 'ds-c5' : 'ds-c2';
      expect(svgCls(coins(x)[0]!.all()[0]!)).toBe(kind);
    }
    return n;
  };

  it('every amount in colour on Kosten: per day, per kWh, per week', () => {
    let n = 0;
    for (const costView of ['eur', 'kwh'])
      for (const costPeriod of ['day', 'week']) {
        const s = draw(DAYS, { costView, costPeriod });
        for (const id of ['pxAnswer', 'costs', 'store', 'pxStoreSum'])
          n += check(s.byId(id));
      }
    expect(n).toBeGreaterThan(60);
  });

  it('one coin in the line about the stored power: that of its word', () => {
    for (const [costPerKwh, word] of [
      [0.25, 'goedkoper'],
      [0.45, 'duurder'],
    ] as const) {
      const store = { outKwh: 2, costPerKwh, valuePerKwh: 0.35 };
      const list = DAYS.map(d => ({ ...d, store }));
      const line = draw(list).byId('pxStoreSum');
      expect(read(line.textContent)).toMatch(new RegExp(`\\. ${word}$`));
      expect(coins(line)).toHaveLength(1);
    }
  });

  it('the card on Vandaag: the word first, then the amount', () => {
    const s = openSettings();
    const card = s.page.costCard(s.homey, answer()) as FakeEl;
    expect(check(card)).toBeGreaterThan(5);
    const first = card.querySelector('.ux1-verdict')!.querySelector('span')!;
    expect(first.className).toBe('vs-head bad');
    expect(first.textContent).toBe('Duurder dan zonder accu');
    // The same in the closed line and in the first step of the drawing.
    expect(coins(card.querySelector('.br-sum')!)).toHaveLength(1);
  });

  it('too few days: no colour, no coin, no word on its own', () => {
    const two = DAYS.slice(0, 2);
    const s = openSettings();
    const card = s.page.costCard(s.homey, answer(two)) as FakeEl;
    const top = card.querySelector('.ux1-verdict')!;
    expect(coins(top)).toHaveLength(0);
    expect(read(top.textContent)).toMatch(/^Nog te vroeg/);
  });

  it('the report: the same coin, from three days', () => {
    const t = words('nl');
    const hbm = load();
    const about = (n: number, none: number, real: number): Kid => {
      const list = NOVEMBER;
      const evals = list.slice(0, n).map(d => evalDay(d.date, real, none));
      const d = report('2026-11', list, { evals });
      const tree = hbm.tree(d, t, fmt('nl'), { narrow: true }) as Kid;
      return section(tree, t('h_battery'))!;
    };
    const page = openSettings().page.dsSymbol('price', 5) as FakeEl;
    for (const [none, real, cls, text] of [
      [1, 2, 'loss', 'Duurder dan zonder accu.'],
      [2, 1, 'gain', 'Goedkoper dan zonder accu.'],
    ] as const) {
      const box = about(5, none, real);
      const tag = find(box, 'span', cls)[0]!;
      expect(said(tag)).toBe(text);
      const coin = find(tag, 'svg', 'coin')[0]!;
      // The euro in it is the one of the page.
      expect(find(coin, 'path').map(x => x[1].d)).toEqual(
        page
          .all()
          .filter(x => x.tag === 'path')
          .map(x => x.attrs.d)
      );
      expect(find(about(2, none, real), 'span', cls)).toHaveLength(0);
    }
    expect(find(about(5, 1, 1), 'svg', 'coin')).toHaveLength(0);
    // The text to copy has the word as well.
    const list = NOVEMBER;
    const evals = list.map(d => evalDay(d.date, 2, 1));
    const d = report('2026-11', list, { evals });
    expect(
      read(hbm.toText(hbm.tree(d, t, fmt('nl'), { narrow: true })))
    ).toContain('Duurder dan zonder accu. Volgens deze berekening');
  });
});

describe('"Waar komt dat verschil vandaan?" can be checked', () => {
  const why = (s: ReturnType<typeof draw>): FakeEl =>
    s.byId('costs').querySelector('#pxWhy')!;

  it('begins with the days of the amount at the top, also when closed', () => {
    const s = draw();
    const box = why(s);
    const at = read(
      s.byId('pxAnswer').querySelector('.ux2-ans-text')!.textContent
    );
    const line = read(box.getAttribute('data-sum')!);
    expect(at).toMatch(/^Laatste 7 dagen: € \d/);
    expect(line).toBe(at.replace(/\.$/, ', vooral door de stand-by.'));
    expect(
      read(s.byId('costs').querySelectorAll('.br-verdict')[0]!.textContent)
    ).toMatch(/^Laatste 14 dagen: .* \(10 dagen geteld\)/);
    box.press('14 dagen');
    expect(read(why(s).getAttribute('data-sum')!)).toMatch(
      /^Laatste 14 dagen: € .*; 10 dagen geteld\)/
    );
  });

  const num = (x: string): number => Number(x.replace(',', '.'));
  /** The lines under a step, by its name. */
  const under = (box: FakeEl, name: string): string[] =>
    box
      .querySelectorAll('.br-row')
      .filter(r => read(r.textContent).startsWith(nl(name)))
      .flatMap(r => r.querySelectorAll('.br-kwh'))
      .flatMap(x => x.children.map(c => read((c as FakeEl).textContent)));
  const amount = (box: FakeEl, name: string): number =>
    num(
      /€ (\d+,\d\d)/.exec(
        read(
          box
            .querySelectorAll('.br-row')
            .find(r => read(r.textContent).startsWith(nl(name)))!
            .querySelector('.br-val')!.textContent
        )
      )![1]!
    );

  it('kWh × price is the amount, or the line says how it was rounded', () => {
    let exact = 0;
    let rounded = 0;
    for (let n = 3; n <= 10; n++) {
      const box = why(draw(DAYS.slice(0, n), { pxWhySpan: 14 }));
      const k = sumSplitKwh(DAYS.slice(0, n).map(d => d.split))!;
      for (const [name, kwh, eur] of [
        ['split_standby', k.standbyKwh, k.standbyEur],
        ['split_loss', k.lossKwh, k.lossEur],
      ] as const) {
        const lines = under(box, `settings.cost.${name}`);
        expect(lines).toHaveLength(1);
        const m =
          /^(\d+,\d+) kWh × € (\d+,\d+)(?: = € (\d+,\d\d); per dag op de cent afgerond is het € (\d+,\d\d))?$/.exec(
            lines[0]!
          )!;
        expect(m, lines[0]).not.toBeNull();
        const [a, p] = [num(m[1]!), num(m[2]!)];
        const shown = amount(box, `settings.cost.${name}`);
        // Honest roundings of what the app gave.
        const digits = (x: string): number => x.split(',')[1]!.length;
        expect(m[1]).toBe(kwh.toFixed(digits(m[1]!)).replace('.', ','));
        expect(m[2]).toBe((eur / kwh).toFixed(digits(m[2]!)).replace('.', ','));
        if (m[3] === undefined) {
          exact++;
          expect(r2(a * p)).toBeCloseTo(shown, 9);
        } else {
          rounded++;
          expect(r2(a * p)).toBeCloseTo(num(m[3]), 9);
          expect(num(m[3])).toBeCloseTo(r2(eur), 9);
          expect(num(m[4]!)).toBe(shown);
          expect(Math.abs(num(m[3]) - shown)).toBeLessThanOrEqual(
            0.005 * n + 0.005
          );
        }
      }
    }
    expect(exact).toBeGreaterThan(8);
    void rounded;
  });

  it('shifted: charged, supplied and what is left add up to the amount', () => {
    for (let n = 3; n <= 10; n++) {
      const box = why(draw(DAYS.slice(0, n), { pxWhySpan: 14 }));
      const lines = under(box, 'settings.cost.split_shift');
      expect(lines[0]).toMatch(/^Geladen: .* goedkoper dan het daggemiddelde/);
      expect(lines[1]).toMatch(/^Geleverd: .* duurder dan het daggemiddelde/);
      const parts = lines
        .filter(x => !x.startsWith('Samen'))
        .map(x => {
          const m = /(−?)€ (\d+,\d\d)$/.exec(x)!;
          return (m[1] ? -1 : 1) * num(m[2]!);
        });
      const sum = r2(parts.reduce((a, b) => a + b, 0));
      const shown = amount(box, 'settings.cost.split_shift');
      const last = lines.at(-1)!;
      if (Math.abs(sum - shown) < 0.005) expect(last).not.toMatch(/^Samen/);
      else {
        const eur = (v: number): string =>
          `€ ${v.toFixed(2).replace('.', ',')}`;
        expect(last).toBe(
          `Samen ${eur(sum)}; per dag op de cent afgerond is het ${eur(shown)}`
        );
      }
    }
  });

  it('an amount that the numbers do not give is not bent to fit', () => {
    const s = openSettings();
    const t = (kwh: number, eur: number, shown: number): string | null => {
      const x = s.page.kwhTimes(s.homey, kwh, eur, shown) as string | null;
      return x === null ? null : read(x);
    };
    expect(t(5.2, 1.924, 1.92)).toBe('5,2 kWh × € 0,37');
    expect(t(5.2, 1.924, 1.95)).toBe(
      '5,2 kWh × € 0,37 = € 1,92; per dag op de cent afgerond is het € 1,95'
    );
    expect(t(-0.3, -0.105, -0.1)).toMatch(/^-0,3|^−0,3/);
    expect(t(0.04, 0.01, 0.01)).toBeNull();
  });

  it('days without kWh: no lines, and why', () => {
    const bare = DAYS.map(d => {
      const { kwh, ...split } = d.split!;
      void kwh;
      return { ...d, split };
    });
    const box = why(draw(bare));
    expect(box.querySelectorAll('.br-kwh')).toHaveLength(0);
    expect(box.textContent).toContain(nl('settings.money.wait'));
    expect(why(draw()).textContent).not.toContain(nl('settings.money.wait'));
    expect(why(draw()).textContent).toContain(nl('settings.money.note'));
  });
});
