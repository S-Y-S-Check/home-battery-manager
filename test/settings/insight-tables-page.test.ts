import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { costPeriods, type CostDay } from '../../lib/ems/cost-periods';
import { FakeEl, nl, openSettings } from './page-runner';

/**
 * 0.7.0, round 2 of the review: the tables of Inzicht, Kosten on a phone. Per
 * week, month and year the last of six columns, the amount that was really
 * paid, fell off the screen without a sign that the table slides; the table
 * of today and tomorrow stood under the closed "Vorige dagen"; and "Drie
 * vergelijkingen" stood above five lines.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2060]/g, '')
    .replace(/\u2011/g, '-');
const cells = (row: FakeEl): string[] =>
  row.children.map(c => read((c as FakeEl).textContent));

/** 0.7.0: an amount against "no battery" has the word under it. */
const beside = (text: string, v: number, none: number, eps = 0.005): string =>
  text + (v > none + eps ? ' duurder' : v < none - eps ? ' goedkoper' : '');

const DAYS: CostDay[] = Array.from({ length: 9 }, (_, i) => ({
  date: `2026-12-${String(14 - i).padStart(2, '0')}`,
  quarters: 96,
  planned: 96,
  prices: 'x',
  houseKwh: 10 + i / 4,
  meanPrice: 0.3 + i / 100,
  measured: { net: 3.51 + i / 10 },
  actual: { net: 3.4 },
  app: { net: 3.3 + i / 20 },
  self: { net: 3.6 },
  none: { cost: 3.2 },
}));

function costs(view: 'eur' | 'kwh', per: 'day' | 'week' | 'month') {
  const s = openSettings();
  s.page.costView = view;
  s.page.costPeriod = per;
  s.page.renderCosts(s.homey, {
    status: { steer: { mode: 'shadow' } },
    report: {
      evaluation: DAYS,
      steerOf: {},
      periods: [],
      costPeriods: {
        week: costPeriods(DAYS, 'week'),
        month: costPeriods(DAYS, 'month'),
        year: costPeriods(DAYS, 'year'),
      },
    },
  });
  return s.byId('costs').querySelector('table')!.querySelectorAll('tr');
}
const eur = (v: number, d = 2): string => `€ ${v.toFixed(d).replace('.', ',')}`;
const t = (k: string): string => nl('settings.cost.' + k);

describe('per week, month and year: the measured amount is in sight', () => {
  it('four columns, what was measured first', () => {
    for (const view of ['eur', 'kwh'] as const) {
      expect(cells(costs(view, 'week')[0]!)).toEqual([
        t('col_period'),
        t('col_measured'),
        t('col_none'),
        t('col_app'),
      ]);
    }
  });

  it('every number the app gives is there, the days and the house too', () => {
    const list = costPeriods(DAYS, 'week');
    expect(list.map(p => p.days)).toEqual([1, 7, 1]);
    const rows = costs('eur', 'week').slice(1);
    list.forEach((p, i) => {
      const [name, ...eurs] = cells(rows[i]!);
      expect(name).toContain(
        `${p.days === 1 ? '1 dag' : `${p.days} dagen`} · huis ` +
          `${p.houseKwh.toFixed(1).replace('.', ',')} kWh`
      );
      const says = (v: number): string =>
        p.days < 3 ? eur(v) : beside(eur(v), v, p.none);
      expect(eurs).toEqual([says(p.measured!), eur(p.none), says(p.app)]);
    });
    const kwh = costs('kwh', 'week').slice(1);
    list.forEach((p, i) => {
      const [name, ...eurs] = cells(kwh[i]!);
      expect(name).toContain(`gem. prijs ${eur(p.avg!, 3)}`);
      expect(eurs).toEqual(
        [p.measured!, p.none, p.app].map(v => {
          const text = eur(v / p.houseKwh, 3);
          return p.days < 3 ? text : beside(text, v, p.none);
        })
      );
    });
  });

  it('per kWh and per day: a block per day on a phone, measured first', () => {
    const rows = costs('kwh', 'day');
    expect(rows[0]!.parentNode!.className).toBe('tbl-stack');
    expect(cells(rows[0]!)).toEqual(
      [
        'date',
        'col_measured',
        'col_app',
        'col_self',
        'col_none',
        'col_avg',
      ].map(t)
    );
    const d = DAYS[0]!;
    expect(cells(rows[1]!).slice(1)).toEqual(
      [d.measured!.net, d.app.net, d.self.net, d.none.cost]
        .map(v => (v / d.houseKwh!).toFixed(3))
        .concat(d.meanPrice!.toFixed(3))
        .map(x => x.replace('.', ','))
        .map((x, i) =>
          i < 2 ? beside(x, i ? d.app.net : d.measured!.net, d.none.cost) : x
        )
    );
    // The name of the column stands with each number there.
    expect((rows[1]!.children[1] as FakeEl).getAttribute('data-label')).toBe(
      t('col_measured')
    );
  });
});

describe('the headings say what stands under them', () => {
  const html = readFileSync(
    path.join(__dirname, '../../settings/index.html'),
    'utf8'
  );

  it('the table of today and tomorrow has a name of its own', () => {
    const s = openSettings();
    const day = (date: string) => ({
      date,
      avg: 0.3,
      min: 0.2,
      minAt: '03:00',
      max: 0.4,
      maxAt: '18:00',
      start: Date.parse(`${date}T00:00:00+01:00`),
      q: Array<number>(96).fill(0.3),
    });
    s.page.renderPrices(s.homey, {
      last: {},
      prices: {
        intervalMin: 15,
        now: { price: 0.3, rank: 1, of: 96 },
        days: [day('2026-12-15'), day('2026-12-16')],
      },
    });
    const kids = s
      .byId('prices')
      .children.filter((c): c is FakeEl => c instanceof FakeEl);
    const at = kids.findIndex(x => x.tag === 'table');
    expect(kids[at - 1]!.tag).toBe('h4');
    expect(kids[at - 1]!.textContent).toBe(nl('settings.insight.price_days'));
  });

  it('no count above the comparisons: two or five lines, it is right', () => {
    for (const lang of ['nl', 'en']) {
      const texts = JSON.parse(
        readFileSync(path.join(__dirname, `../../locales/${lang}.json`), 'utf8')
      ) as { settings: { prices: { part_compare_sub: string } } };
      expect(texts.settings.prices.part_compare_sub).not.toMatch(
        /\b(drie|vijf|three|five|\d)\b/i
      );
    }
    // So it also stands there in Eenvoudig, above the two that are left.
    const p = /<p[^>]*part_compare_sub[^>]*>/.exec(html)![0];
    expect(p).not.toContain('data-full');
  });
});
