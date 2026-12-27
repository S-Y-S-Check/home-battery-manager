import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  dotRowLayout,
  dotScale,
  dotX,
  type DotRowIn,
} from '../../lib/view/dot-row';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.4 (idee 7): tab Prijzen en kosten shows one row per day with
 * dots on a euro axis instead of the wide table "De werkelijke sturing
 * tegen de app" (which goes into the fold "Alle cijfers"); the card "Wie
 * stuurde de accu?" a dumbbell per day from Werkelijk (model) to App, the
 * sum in words with "4 van de 4 dagen", and the criteria as dots.
 */

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const WJ = String.fromCharCode(8288);
const read = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-').split(WJ).join('');
/** What the page made, back from its own realm. */
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const fill = (key: string, map: Record<string, string | number>): string =>
  Object.keys(map).reduce(
    (acc, k) => acc.split(`{${k}}`).join(String(map[k])),
    nl(key)
  );
const cls = (x: FakeEl): string[] =>
  (x.getAttribute('class') ?? x.className ?? '').split(' ').filter(Boolean);

/** A worked-out day (EvalDay), as GET /ems/shadow sends it. */
function evalDay(
  date: string,
  v: {
    me: number | null;
    actual: number;
    app: number;
    self: number;
    none: number;
  },
  quarters = 96
) {
  return {
    v: 6,
    date,
    quarters,
    planned: quarters,
    prices: 'Homey Energie',
    socStart: 0.5,
    measured: v.me === null ? null : { net: v.me },
    actual: { net: v.actual },
    app: { net: v.app },
    self: { net: v.self },
    none: { cost: v.none },
  };
}

// The days of the sketch (the owner, 14 to 17-12), newest first.
const LIST = [
  evalDay('2026-12-17', {
    me: 3.23,
    actual: 3.66,
    app: 3.18,
    self: 3.28,
    none: 3.22,
  }),
  evalDay('2026-12-16', {
    me: 3.16,
    actual: 2.91,
    app: 2.51,
    self: 2.54,
    none: 2.3,
  }),
  evalDay('2026-12-15', {
    me: 3.08,
    actual: 3.16,
    app: 2.95,
    self: 3.06,
    none: 2.91,
  }),
  evalDay(
    '2026-12-14',
    { me: null, actual: 3.62, app: 3.34, self: 3.34, none: 3.03 },
    80
  ),
];
const STEER_OF = {
  '2026-12-17': 'Sunpura AI',
  '2026-12-16': 'Sunpura AI',
  '2026-12-15': 'Sunpura AI',
  '2026-12-14': 'EMS-scripts → Sunpura AI',
};
const SYMBOLS = {
  priceDays: [
    {
      date: '2026-12-17',
      step: 2,
      flat: false,
      avg: 0.25,
      days: 28,
      spread: 0.2,
    },
    {
      date: '2026-12-16',
      step: 1,
      flat: false,
      avg: 0.22,
      days: 28,
      spread: 0.2,
    },
  ],
};

function costs(over: { list?: unknown[]; show?: object } = {}) {
  const s = openSettings();
  s.page.costView = 'eur';
  if (over.show) s.page.evalShow = over.show;
  const r = {
    status: { steer: { mode: 'shadow' } },
    symbols: SYMBOLS,
    report: { evaluation: over.list ?? LIST, steerOf: STEER_OF },
  };
  s.page.renderCosts(s.homey, r);
  return { s, r, box: s.byId('costs') };
}
const rows = (box: FakeEl): FakeEl[] =>
  box.querySelectorAll('.dr-row').filter(x => !cls(x).includes('dr-axis'));
/** The drawing of a row (an SVG: its class is an attribute). */
const svgOf = (row: FakeEl): FakeEl =>
  row.all().find(x => x.tag === 'svg' && cls(x).includes('dr-svg'))!;
/** The dots of a row's drawing: [kind, class]. */
function dots(row: FakeEl): string[] {
  const svg = svgOf(row);
  return svg.children
    .filter((x): x is FakeEl => typeof x !== 'string')
    .flatMap(x => {
      if (x.tag === 'circle' && x.getAttribute('fill') === 'none')
        return [`app ${x.getAttribute('class') ?? ''}`.trim()];
      if (x.tag === 'circle')
        return [`measured ${x.getAttribute('class') ?? ''}`.trim()];
      // The diamond stands in a frame of its own (a place in percent).
      if (x.tag === 'svg') return ['self'];
      return [];
    });
}
const labels = (row: FakeEl): string[] =>
  svgOf(row)
    .querySelectorAll('text')
    .map(x => x.textContent);

describe('the page has the same geometry as lib/view/dot-row.ts', () => {
  const page = openSettings().page;
  it('the axis and the place of an amount', () => {
    const lists: unknown[][] = [
      [2.3, 3.16, 2.51, 2.54, 3.22, 3.23, 3.18, 3.66],
      [3.22, 3.23, 3.18],
      [1],
      [-0.8, 0.4, -0.1],
      [null, 'x', NaN],
      [],
      [0.01, 47.3],
    ];
    for (const l of lists) {
      expect(plain(page.dotScale(l)), JSON.stringify(l)).toEqual(dotScale(l));
    }
    for (const v of [-1, 0, 2.3, 2.999, 3.66, 9]) {
      expect(page.dotX({ lo: 2.3, hi: 3.66 }, 200, 10, v)).toBe(
        dotX({ lo: 2.3, hi: 3.66 }, 200, 10, v)
      );
    }
    expect(page.dotX({ lo: 3, hi: 3 }, 200, 10, 3)).toBe(10);
  });

  it('the rows, over many random days', () => {
    let seed = 11;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const lab = (v: number | null) => (v === null ? null : v.toFixed(2));
    for (let i = 0; i < 300; i++) {
      const v = () =>
        rnd() < 0.08 ? null : Math.round((rnd() * 4 - 0.5) * 100) / 100;
      const [none, me, app, self] = [v(), v(), v(), v()];
      const scale = dotScale([none, me, app, self, 1]) ?? { lo: 0, hi: 1 };
      const input: DotRowIn = {
        scale,
        width: 200,
        pad: 10,
        lanes: [10, 22, 34],
        line: { v: none, label: lab(none) },
        marks: [
          {
            key: 'measured',
            v: me,
            lane: 1,
            r: 5.5,
            label: lab(me),
            join: true,
          },
          ...(i % 2
            ? [{ key: 'app', v: app, lane: 0, r: 5, label: lab(app) }]
            : []),
          ...(i % 3
            ? [{ key: 'self', v: self, lane: 2, r: 5, label: lab(self) }]
            : []),
        ],
        ...(i % 5 === 0 ? { charW: 7 } : {}),
      };
      expect(plain(page.dotRowLayout(plain(input))), String(i)).toEqual(
        dotRowLayout(input)
      );
    }
  });
});

describe('Inzicht, Kosten: a row with dots per day', () => {
  it('one row per day, newest first, the table in “Alle cijfers”', () => {
    const { box } = costs();
    const r = rows(box);
    expect(r).toHaveLength(4);
    expect(
      r.map(x =>
        read(x.querySelector('.dr-day')!.querySelector('b')!.textContent)
      )
    ).toEqual(['do 17-12', 'wo 16-12', 'di 15-12', 'ma 14-12 *']);
    // How dear the day was, with its word, under the date.
    expect(read(r[1]!.querySelector('.dr-day')!.textContent)).toBe(
      'wo 16-12heel goedkoop'
    );
    expect(read(r[2]!.querySelector('.dr-day')!.textContent)).toBe('di 15-12');
    // The table is still there, folded away.
    const fold = box.querySelector('details')!;
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      nl('settings.eval.all_figures')
    );
    expect(fold.open).toBe(false);
    expect(fold.querySelector('table')).not.toBeNull();
    // 0.6.0: seven columns scrolled sideways on a phone: there a block per
    // day, each number under the name of its column (tbl-stack).
    const table = fold.querySelector('table')!;
    expect(table.className).toBe('tbl-stack');
    const trs = table.querySelectorAll('tr');
    const names = (trs[0]!.children as FakeEl[]).map(c => c.textContent);
    expect(names).toHaveLength(7);
    for (const tr of trs.slice(1)) {
      const cells = tr.children as FakeEl[];
      expect(cells[0]!.attrs['data-label']).toBeUndefined();
      expect(cells.slice(1).map(c => c.attrs['data-label'])).toEqual(
        names.slice(1)
      );
    }
    expect(read(fold.textContent)).toContain(nl('settings.eval.note'));
    const text = read(box.textContent);
    expect(text).toContain(nl('settings.eval.dots_legend'));
    expect(text).toContain(nl('settings.eval.dots_axis'));
    expect(text).toContain(read(nl('settings.pricedays.cost_note')));
    // A day not completely measured: marked, and said what * means.
    expect(text).toContain(nl('settings.eval.dots_star'));
    expect(cls(r[3]!)).toContain('dr-part');
  });

  it('the difference from “zonder accu” right of the row, red or green', () => {
    const r = rows(costs().box);
    const diff = (x: FakeEl) => x.querySelector('.dr-diff')!;
    expect(read(diff(r[1]!).textContent)).toBe(
      '€ 0,86' + nl('settings.eval.dots_dearer')
    );
    expect(cls(diff(r[1]!))).toContain('bad');
    expect(read(diff(r[0]!).textContent)).toBe(
      '€ 0,01' + nl('settings.eval.dots_dearer')
    );
    // No meter that day: said so, no colour.
    expect(read(diff(r[3]!).textContent)).toBe(
      nl('settings.eval.dots_no_meter')
    );
    // 0.6.0: those words stuck out of the column on the right (nowrap in a
    // column of 4.4em): they may wrap; an amount still stays on one line.
    expect(cls(diff(r[3]!))).toContain('dr-nometer');
    expect(cls(diff(r[1]!))).not.toContain('dr-nometer');
    const css = readFileSync('settings/index.html', 'utf8');
    expect(css).toMatch(
      /\.dr-diff\.dr-nometer \{\s*min-width: 0;\s*white-space: normal;\s*\}/
    );
    // 0.6.3: "more expensive" (en) too; the column itself stays as wide in
    // every row, or the dots no longer stand above the axis.
    expect(css).toMatch(/\.dr-diff span \{[^}]*\swhite-space: normal;\s*\}/);
    expect(css).toMatch(
      /\.dr-row \{[^}]*grid-template-columns: 6\.2em minmax\(0, 1fr\) 4\.9em;/
    );
    // Cheaper: green.
    const cheap = rows(
      costs({
        list: [
          evalDay('2026-12-16', {
            me: 2.1,
            actual: 2.2,
            app: 2.2,
            self: 2.3,
            none: 2.3,
          }),
        ],
      }).box
    )[0]!;
    expect(read(diff(cheap).textContent)).toBe(
      '€ 0,20' + nl('settings.eval.dots_cheaper')
    );
    expect(cls(diff(cheap))).toContain('ok');
  });

  it('a beginner starts with Gemeten only: a red dot, its line and two labels', () => {
    const { box } = costs();
    const chips = box.querySelector('.dr-chips')!;
    expect(chips.buttons()).toEqual([
      nl('settings.eval.measured'),
      nl('settings.eval.app'),
      nl('settings.eval.dots_self'),
    ]);
    expect(
      chips.querySelectorAll('button').map(b => b.getAttribute('aria-pressed'))
    ).toEqual(['true', 'false', 'false']);
    const r = rows(box);
    // wo 16-12: measured € 3,16 against € 2,30 without the battery.
    expect(dots(r[1]!)).toEqual(['measured bad']);
    expect(labels(r[1]!).sort()).toEqual(['2,30', '3,16']);
    const join = svgOf(r[1]!)
      .querySelectorAll('line')
      .filter(x => cls(x).includes('bad'));
    expect(join).toHaveLength(1);
    // Every value in words for a screen reader.
    expect(read(svgOf(r[1]!).getAttribute('aria-label')!)).toBe(
      'wo 16-12: Zonder accu € 2,30; Gemeten (meter) € 3,16'
    );
    // No meter: only the line "zonder accu".
    expect(dots(r[3]!)).toEqual([]);
  });

  it('App and Zelfconsumptie on: an open circle and a diamond; the choice stays', () => {
    const { s, r, box } = costs();
    box.querySelector('.dr-chips')!.press(nl('settings.eval.app'));
    box.querySelector('.dr-chips')!.press(nl('settings.eval.dots_self'));
    let row = rows(box)[1]!;
    expect(dots(row)).toEqual(['measured bad', 'app bad', 'self']);
    expect(read(svgOf(row).getAttribute('aria-label')!)).toBe(
      'wo 16-12: Zonder accu € 2,30; Gemeten (meter) € 3,16; App € 2,51; Alleen zelfconsumptie € 2,54'
    );
    // do 17-12: the app € 0,04 cheaper than without the battery: green.
    expect(dots(rows(box)[0]!)).toEqual(['measured bad', 'app ok', 'self']);
    // The refresh of the page draws it again: the choice stays.
    s.page.renderCosts(s.homey, r);
    row = rows(s.byId('costs'))[1]!;
    expect(dots(row)).toEqual(['measured bad', 'app bad', 'self']);
    // Gemeten off: the right column follows the App.
    s.byId('costs')
      .querySelector('.dr-chips')!
      .press(nl('settings.eval.measured'));
    row = rows(s.byId('costs'))[1]!;
    expect(dots(row)).toEqual(['app bad', 'self']);
    expect(read(row.querySelector('.dr-diff')!.textContent)).toBe(
      '€ 0,21' + nl('settings.eval.dots_dearer')
    );
  });

  it('one dot stays on: the last one cannot be switched off', () => {
    const { box } = costs({
      show: { measured: true, app: false, self: false },
    });
    box.querySelector('.dr-chips')!.press(nl('settings.eval.measured'));
    expect(dots(rows(box)[1]!)).toEqual(['measured bad']);
  });

  it('who steered stands over the days it steered, once', () => {
    const who = costs()
      .box.querySelectorAll('.dr-who')
      .map(x => read(x.textContent));
    expect(who).toEqual([
      fill('settings.eval.dots_who', { who: 'Sunpura AI' }),
      fill('settings.eval.dots_who', { who: 'EMS-scripts → Sunpura AI' }),
    ]);
  });

  it('one axis for all rows, with round numbers', () => {
    const axis = costs().box.querySelector('.dr-axis')!;
    expect(axis.querySelectorAll('text').map(x => x.textContent)).toEqual([
      '2,50',
      '2,75',
      '3,00',
      '3,25',
    ]);
  });

  it('nothing worked out yet: the sentence of before, no rows', () => {
    const { box } = costs({ list: [] });
    expect(rows(box)).toHaveLength(0);
    expect(read(box.textContent)).toContain(read(nl('settings.eval.none')));
  });
});

/** A period as GET /ems/shadow sends it (lib/ems/steering.ts). */
const PERIOD = {
  label: 'Sunpura AI',
  from: '2026-12-13 14:05',
  to: null,
  dates: ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17'],
  mixed: 0,
  measured: null,
  actual: 13.35,
  app: 11.98,
  self: 12.22,
  none: 11.46,
  worseDays: [],
  betterDays: 4,
  modelGap: null,
  criteria: { c1: false, c2: true, c3: true, c4: null },
};

function steering(period: object, list: unknown[] | null = LIST) {
  const s = openSettings();
  s.page.renderSteering(s.homey, {
    report: { periods: [period], ...(list ? { evaluation: list } : {}) },
  });
  return s.byId('steering').querySelector('.steer-period')!;
}

const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
  settings: Record<string, Record<string, string>>;
};

describe('who steered the battery: a dumbbell per day', () => {
  it('from the steering of that day to the app, with the line “zonder accu”', () => {
    const card = steering(PERIOD);
    const r = rows(card);
    expect(r).toHaveLength(4);
    expect(r.map(x => read(x.querySelector('.dr-day')!.textContent))).toEqual([
      'do 17-12€ 0,48 goedkoper',
      'wo 16-12€ 0,40 goedkoper',
      'di 15-12€ 0,21 goedkoper',
      'ma 14-12€ 0,28 goedkoper',
    ]);
    expect(read(svgOf(r[1]!).getAttribute('aria-label')!)).toBe(
      'wo 16-12: Sturing van toen (nagerekend) € 2,91 → Plan van de app (nagerekend) € 2,51; Zonder accu € 2,30'
    );
    // The open circle of the app: red above "zonder accu", green under.
    const app = (x: FakeEl) =>
      svgOf(x)
        .querySelectorAll('circle')
        .find(c => c.getAttribute('fill') === 'none')!;
    expect(cls(app(r[1]!))).toContain('bad');
    expect(cls(app(r[0]!))).toContain('ok');
  });

  it('the sum in words, "4 van de 4 dagen", and why the line stays', () => {
    const text = read(steering(PERIOD).textContent);
    expect(text).toContain(
      read(
        fill('settings.steering.sum_cheaper', {
          eur: '1,37',
          day: '0,34',
          days: fill('settings.steering.days', { n: 4 }),
        }) +
          ' ' +
          fill('settings.steering.better_days', { k: 4, n: 4 })
      )
    );
    expect(text).toContain(fill('settings.steering.dumb_over', { k: 3, n: 4 }));
    expect(text).not.toContain(
      nl('settings.steering.app_cheaper').slice(0, 20)
    );
  });

  it('the criteria as dots: filled, open, half', () => {
    const crit = steering(PERIOD).querySelector('.steer-crit')!;
    const items = crit.querySelectorAll('li');
    // 0.6.9: four days is not wrong, only early: the dots say what is met,
    // the colours come with the fifth day.
    expect(items.map(x => cls(x)[0])).toEqual(Array(4).fill('muted'));
    expect(items.map(x => x.querySelector('svg')!.children.length)).toEqual([
      1, 1, 1, 2,
    ]);
    const filled = (x: FakeEl): boolean =>
      x.querySelector('circle')!.getAttribute('fill') === 'currentColor';
    expect(items.slice(0, 3).map(filled)).toEqual([false, true, true]);
    const five = steering({
      ...PERIOD,
      dates: ['2026-12-13', ...PERIOD.dates],
      criteria: { c1: true, c2: true, c3: false, c4: null },
    }).querySelector('.steer-crit')!;
    expect(five.querySelectorAll('li').map(x => cls(x)[0])).toEqual([
      'ok',
      'ok',
      'bad',
      'muted',
    ]);
    expect(read(crit.textContent)).not.toMatch(/[✓✗]/);
    expect(read(items[0]!.textContent)).toBe(
      fill('settings.steering.c1', { n: 4, min: 5 })
    );
  });

  it('0.7.2: a long period: the checks are about its last 14 days', () => {
    const dates = Array.from({ length: 40 }, (_, i) =>
      new Date(Date.parse('2026-11-08T12:00:00Z') + i * 86_400_000)
        .toISOString()
        .slice(0, 10)
    );
    const text = read(
      steering({
        ...PERIOD,
        dates,
        actual: 120,
        app: 121.5,
        none: 130,
        worseDays: ['2026-11-20'],
        modelGap: 0.5,
        recent: {
          days: 14,
          actual: 42,
          app: 40.6,
          worseDays: [],
          modelGap: 0.05,
        },
        criteria: { c1: true, c2: true, c3: true, c4: true },
      }).textContent
    );
    expect(text).toContain(fill('settings.steering.crit_head_last', { n: 14 }));
    expect(text).toContain(fill('settings.steering.c1', { n: 40, min: 5 }));
    expect(text).toContain(
      `${nl('settings.steering.c2')}: ${fill('settings.steering.c2_cheaper', { eur: '1,40' })}`
    );
    expect(text).toContain(fill('settings.steering.c4', { gap: '0,05' }));
    expect(text).not.toContain('20-11');
    expect(read(steering(PERIOD).textContent)).toContain(
      nl('settings.steering.crit_head')
    );
  });

  it('the table of the period in “Alle cijfers”', () => {
    const fold = steering(PERIOD).querySelector('details')!;
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      nl('settings.eval.all_figures')
    );
    expect(fold.querySelector('table')!.querySelectorAll('tr')).toHaveLength(6);
  });

  it('0.5.5: the note under the periods points to “Alle cijfers”', () => {
    const s = openSettings();
    s.page.renderSteering(s.homey, {
      report: { periods: [PERIOD], evaluation: LIST },
    });
    const box = s.byId('steering');
    const note = box
      .querySelectorAll('p')
      .find(p => read(p.textContent) === nl('settings.steering.crit_note'));
    expect(note).toBeDefined();
    // The table is no longer above the note: it is in the fold of each
    // period, right under the dots of the criteria.
    for (const [lang, all] of [
      [nl('settings.steering.crit_note'), nl('settings.eval.all_figures')],
      [en.settings.steering!.crit_note!, en.settings.eval!.all_figures!],
    ]) {
      expect(lang).toContain(all);
      expect(lang).not.toMatch(/hierboven|above/);
    }
  });

  it('more days than the page has: the last ones, and said so', () => {
    const card = steering({
      ...PERIOD,
      dates: ['2026-12-01', '2026-12-02', ...PERIOD.dates],
      betterDays: 5,
    });
    expect(rows(card)).toHaveLength(4);
    const text = read(card.textContent);
    expect(text).toContain(fill('settings.steering.dumb_last', { k: 4, n: 6 }));
    expect(text).toContain(
      fill('settings.steering.better_days', { k: 5, n: 6 })
    );
  });

  it('never dearer than “zonder accu”, one day, dearer than the real steering', () => {
    const one = steering(
      {
        ...PERIOD,
        dates: ['2026-12-15'],
        actual: 2.7,
        app: 2.95,
        none: 3.1,
        betterDays: 0,
      },
      [
        evalDay('2026-12-15', {
          me: 2.8,
          actual: 2.7,
          app: 2.95,
          self: 3,
          none: 3.1,
        }),
      ]
    );
    const text = read(one.textContent);
    expect(text).toContain(nl('settings.steering.dumb_never1'));
    expect(text).toContain(
      read(
        fill('settings.steering.sum_dearer', {
          eur: '0,25',
          day: '0,25',
          days: nl('settings.steering.day1'),
        })
      )
    );
    // One day: no "1 van de 1 dagen".
    expect(text).not.toContain(
      fill('settings.steering.better_days', { k: 0, n: 1 })
    );
    // 0.6.9: one day is no verdict: no colour (it was red).
    expect(text).toContain('Nog te vroeg: 1 van de 5 volle dagen geteld.');
    expect(cls(one.querySelector('.dr-sum')!)).toEqual(['dr-sum']);
  });

  it('an older app (no evaluation, no betterDays): the sum without dumbbells', () => {
    const { betterDays: _, ...old } = PERIOD;
    const card = steering(old, null);
    expect(rows(card)).toHaveLength(0);
    const text = read(card.textContent);
    expect(text).toContain(
      read(
        fill('settings.steering.sum_cheaper', {
          eur: '1,37',
          day: '0,34',
          days: fill('settings.steering.days', { n: 4 }),
        })
      )
    );
    expect(text).not.toContain(
      fill('settings.steering.better_days', { k: 4, n: 4 })
    );
  });
});

describe('the new texts', () => {
  const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
    settings: Record<string, Record<string, string>>;
  };
  const keys = {
    eval: [
      'all_figures',
      'dots_legend',
      'dots_axis',
      'dots_dearer',
      'dots_cheaper',
      'dots_same',
      'dots_no_meter',
      'dots_self',
      'dots_who',
      'dots_star',
    ],
    steering: [
      'sum_cheaper',
      'sum_dearer',
      'better_days',
      'dumb_last',
      'dumb_over',
      'dumb_over1',
      'dumb_never',
      'dumb_never1',
    ],
  };
  it('in Dutch and English, with the same {tokens}', () => {
    const tokens = (s: string) => (s.match(/\{[a-z]+\}/g) ?? []).sort();
    for (const [part, list] of Object.entries(keys)) {
      for (const k of list) {
        const nlText = nl(`settings.${part}.${k}`);
        const enText = en.settings[part]![k]!;
        expect(typeof enText, k).toBe('string');
        expect(enText, k).not.toBe('');
        expect(tokens(enText), k).toEqual(tokens(nlText));
      }
    }
  });
});
