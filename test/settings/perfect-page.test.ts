import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { PerfectDay, PerfectView } from '../../lib/ems/perfect';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.6: the card "Hoe dicht bij perfect?" on tab Prijzen en kosten,
 * above "Wat had elke strategie gekost?". A closed block with its verdict
 * in the line you tap; inside Gisteren and the days together, three rows
 * (perfect knowledge, the app's plan, what really happened) and the table
 * per day in a fold. The page only shows what GET /ems/shadow hands out.
 */

const root = path.join(__dirname, '../..');
const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
type Texts = Record<string, Record<string, string>>;
const locale = (lang: string): Texts =>
  (
    JSON.parse(
      readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
    ) as { settings: Texts }
  ).settings;

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const WJ = String.fromCharCode(8288);
const plain = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-').split(WJ).join('');
const pf = (k: string): string => nl('settings.perfect.' + k);

const day = (date: string, over: Partial<PerfectDay> = {}): PerfectDay => ({
  date,
  best: 0.42,
  app: 0.31,
  real: 0.12,
  appPct: 74,
  realPct: 29,
  counts: true,
  off: false,
  ...over,
});
function view(over: Partial<PerfectView> = {}): PerfectView {
  const days = [
    day('2026-12-16', {
      best: 0.3,
      app: 0.21,
      real: -0.1,
      appPct: 70,
      realPct: -33,
    }),
    day('2026-12-17', {
      counts: false,
      best: 0.2,
      app: 0.1,
      real: 0.4,
      off: true,
    }),
    day('2026-12-18'),
  ];
  return {
    days,
    yesterday: days[2]!,
    sum: { n: 12, best: 4.1, app: 3.02, real: 1.44, appPct: 74, realPct: 35 },
    todo: 0,
    ...over,
  };
}

function open(
  perfect: PerfectView | null | undefined,
  lang?: Texts
): SettingsPage {
  const s = openSettings();
  if (lang) {
    (s.homey as { __: (key: string) => string }).__ = key => {
      const v = key
        .split('.')
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], {
          settings: lang,
        });
      return typeof v === 'string' ? v : nl(key);
    };
  }
  s.page.perfectSeg = null;
  s.page.renderPerfect(s.homey, {
    status: { strategies: { reservePct: 20 } },
    report: { steerOf: { '2026-12-18': 'Sunpura AI' } },
    // An answer of 0.5.5 has no `perfect` at all.
    ...(perfect === undefined ? {} : { perfect }),
  });
  return s;
}
const head = (s: SettingsPage): string =>
  plain(s.byId('pxPerfectSum').textContent);
const tap = (s: SettingsPage, text: string): void => {
  const b = s
    .byId('perfect')
    .querySelectorAll('button')
    .find(x => plain(x.textContent) === text);
  if (!b) throw new Error('no button ' + text);
  b.fire('click');
};
const rows = (s: SettingsPage): string[][] =>
  s
    .byId('perfect')
    .querySelectorAll('.strat-row')
    .map(r => (r.children as FakeEl[]).map(c => plain(c.textContent)));

describe('Inzicht, Kosten: “Hoe dicht bij perfect?”', () => {
  it('a closed block above the strategies', () => {
    const tab = html.slice(html.indexOf('<section id="tab-prices"'));
    const at = tab.indexOf('id="pxPerfectFold"');
    expect(at).toBeGreaterThan(tab.indexOf('id="pxSteeringFold"'));
    expect(at).toBeLessThan(tab.indexOf('id="pxStrategiesFold"'));
    const tag = /<details[^>]*id="pxPerfectFold"[^>]*>/.exec(tab)![0];
    expect(tag).toContain('class="ux2-sec"');
    expect(tag).not.toMatch(/\sopen\b/);
    expect(pf('title')).toBe('Hoe dicht bij perfect?');
  });

  it('with data: the verdict with one number in the line you tap', () => {
    const s = open(view());
    expect(head(s)).toBe(
      'Over de afgelopen 12 dagen: het plan van de app haalde 74 % van wat maximaal kon.'
    );
    expect(s.byId('pxPerfectSum').className).toBe('ux2-sec-sum');
  });

  it('Gisteren first: three rows, also who steered', () => {
    const s = open(view());
    const box = s.byId('perfect');
    expect(box.buttons().map(plain)).toEqual(['Gisteren', 'Laatste 12 dagen']);
    expect(
      box.querySelectorAll('button').map(b => b.classList.contains('active'))
    ).toEqual([true, false]);
    expect(rows(s)).toEqual([
      [
        'Met perfecte voorkennis€ 0,42',
        'het meeste dat de accu had kunnen besparen',
      ],
      ['Plan van de app€ 0,31', '74 % van wat maximaal kon'],
      ['Echt gebeurd (Sunpura AI)€ 0,12', '29 % van wat maximaal kon'],
    ]);
    // The explanation: the first sentence, the rest folded.
    const help = box.children[0] as FakeEl;
    expect(plain((help.children[0] as FakeEl).textContent)).toBe(
      'Hoeveel had de accu op zijn best kunnen besparen, en hoeveel daarvan haalde het plan van de app?'
    );
    expect(help.querySelector('details')!.open).toBe(false);
  });

  it('the days together, after a tap', () => {
    const s = open(view());
    tap(s, 'Laatste 12 dagen');
    expect(s.page.perfectSeg).toBe('n');
    expect(rows(s)).toEqual([
      [
        'Met perfecte voorkennis€ 4,10',
        'het meeste dat de accu had kunnen besparen',
      ],
      ['Plan van de app€ 3,02', '74 % van wat maximaal kon'],
      ['Echt gebeurd€ 1,44', '35 % van wat maximaal kon'],
    ]);
  });

  it('the table per day in a closed fold, newest first, with the note', () => {
    const s = open(view());
    const det = s
      .byId('perfect')
      .querySelectorAll('details')
      .find(d => d.querySelector('summary')!.textContent === 'Per dag')!;
    expect(det.open).toBe(false);
    expect(
      det
        .querySelectorAll('tr')
        .map(r => r.children.map(c => plain((c as FakeEl).textContent)))
    ).toEqual([
      ['Dag', 'Perfect', 'Plan van de app', 'Echt'],
      ['vr 18-12', '€ 0,42', '€ 0,31 (74 %)', '€ 0,12 (29 %)'],
      ['do 17-12 *', '€ 0,20', '€ 0,10 (74 %)', '€ 0,40 (29 %)'],
      ['wo 16-12', '€ 0,30', '€ 0,21 (70 %)', '€ 0,10 duurder'],
    ]);
    expect(plain(det.textContent)).toContain(
      'Perfect stopt met leveren bij dezelfde laadstand, 20 %: je reserve voor stroomuitval (noodstroomreserve)'
    );
  });

  it('dearer than without a battery, no meter, nothing to earn, a day that does not count', () => {
    const dear = open(
      view({ yesterday: day('2026-12-18', { real: -0.1, realPct: -24 }) })
    );
    expect(rows(dear)[2]).toEqual([
      'Echt gebeurd (Sunpura AI)€ 0,10 duurder',
      'duurder dan zonder accu',
    ]);
    const none = open(
      view({ yesterday: day('2026-12-18', { real: null, realPct: null }) })
    );
    expect(rows(none)[2]).toEqual([
      'Echt gebeurd (Sunpura AI)—',
      'niet te zeggen: de laadstand aan het eind ontbreekt',
    ]);
    const flat = open(
      view({
        yesterday: day('2026-12-18', {
          best: 0.01,
          app: 0,
          real: 0,
          appPct: null,
          realPct: null,
        }),
      })
    );
    expect(rows(flat)[1]).toEqual(['Plan van de app€ 0,00']);
    expect(plain(flat.byId('perfect').textContent)).toContain(pf('nothing'));
    const off = open(
      view({ yesterday: day('2026-12-18', { counts: false, off: true }) })
    );
    expect(plain(off.byId('perfect').textContent)).toContain(pf('y_off'));
    const skip = open(
      view({ yesterday: day('2026-12-18', { counts: false }) })
    );
    expect(plain(skip.byId('perfect').textContent)).toContain(pf('y_skip'));
  });

  it('the plan dearer than without a battery: the line you tap says so, no negative share', () => {
    const sum = {
      n: 2,
      best: 0.84,
      app: -0.3,
      real: null,
      appPct: -36,
      realPct: null,
    };
    // 0.6.9: 16 to 18-12 are three days; of the two that count too few to
    // say something.
    const s = open(view({ sum }));
    expect(head(s)).toBe(
      'Nog te vroeg: 2 van de 3 volle dagen geteld. Over 2 van de afgelopen 3 dagen: het plan van de app was duurder dan zonder accu.'
    );
    expect(head(open(view({ sum: { ...sum, n: 1 } })))).toBe(
      'Nog te vroeg: 1 van de 3 volle dagen geteld. Over 1 dag: het plan van de app was duurder dan zonder accu.'
    );
    expect(head(open(view({ sum: { ...sum, n: 3 } })))).toBe(
      'Over de afgelopen 3 dagen: het plan van de app was duurder dan zonder accu.'
    );
    // 0.6.0: English says "expensive", not "dear" (wording changed on purpose).
    expect(head(open(view({ sum: { ...sum, n: 3 } }), locale('en')))).toBe(
      'Over the last 3 days: the app’s plan was more expensive than without a battery.'
    );
    // Just under zero shows as € 0,00: then 0 %, never a minus.
    expect(
      head(open(view({ sum: { ...sum, n: 3, app: -0.004, appPct: -1 } })))
    ).toBe(
      'Over de afgelopen 3 dagen: het plan van de app haalde 0 % van wat maximaal kon.'
    );
  });

  it('a share outside 0 to 100 is never printed as it comes', () => {
    // The plan beat "perfect" (the model allows it): no 119 %.
    const over = {
      n: 1,
      best: 0.42,
      app: 0.5,
      real: -0.004,
      appPct: 119,
      realPct: -1,
    };
    const y = day('2026-12-18', {
      app: 0.5,
      appPct: 119,
      real: -0.004,
      realPct: -1,
    });
    const s = open(view({ days: [y], yesterday: y, sum: over }));
    expect(head(s)).toBe(
      'Nog te vroeg: 1 van de 3 volle dagen geteld. Over 1 dag: het plan van de app haalde meer dan het rekenmodel voor mogelijk hield.'
    );
    expect(head(open(view({ sum: { ...over, n: 3 } })))).toBe(
      'Over de afgelopen 3 dagen: het plan van de app haalde meer dan het rekenmodel voor mogelijk hield.'
    );
    expect(rows(s).slice(1)).toEqual([
      ['Plan van de app€ 0,50', 'meer dan het rekenmodel voor mogelijk hield'],
      // € 0,00 with nothing under it, not "-1 %".
      ['Echt gebeurd (Sunpura AI)€ 0,00'],
    ]);
    const trs = s
      .byId('perfect')
      .querySelectorAll('tr')
      .map(r => r.children.map(c => plain((c as FakeEl).textContent)));
    expect(trs[1]).toEqual([
      'vr 18-12',
      '€ 0,42',
      '€ 0,50 (> 100 %)',
      '€ 0,00',
    ]);
    expect(plain(s.byId('perfect').textContent)).not.toMatch(/119|-1 %|−1 %/);
    const en = open(view({ days: [y], yesterday: y, sum: over }), locale('en'));
    expect(head(en)).toBe(
      'Too early to say: 1 of the 3 full days counted. Over 1 day: the app’s plan achieved more than the model thought possible.'
    );
    expect(rows(en)[1]![1]).toBe('more than the model thought possible');
  });

  it('yesterday not worked out yet: the days together, and the work still to do', () => {
    const s = open(view({ yesterday: null, todo: 2 }));
    expect(s.page.perfectSeg).toBe('n');
    expect(head(s)).toBe(
      'Over de afgelopen 12 dagen: het plan van de app haalde 74 % van wat maximaal kon. De app rekent nog.'
    );
    expect(plain(s.byId('perfect').textContent)).toContain(
      'De app rekent nog 2 dagen uit, één per 5 minuten.'
    );
    s.byId('perfect').press('Gisteren');
    expect(plain(s.byId('perfect').textContent)).toContain(pf('y_none'));
    expect(rows(s)).toEqual([]);
  });

  it('days but none that counts: says so, no empty rows', () => {
    const s = open(
      view({
        days: [day('2026-12-18', { counts: false })],
        yesterday: day('2026-12-18', { counts: false }),
        sum: null,
      })
    );
    expect(head(s)).toBe('Nog geen dag die meetelt.');
    expect(s.byId('pxPerfectSum').className).toBe('ux2-sec-sum muted');
    tap(s, 'Laatste dag');
    expect(plain(s.byId('perfect').textContent)).toContain(pf('n_none'));
    expect(rows(s)).toEqual([]);
  });

  it('no data, off, and an answer of 0.5.5: one calm line, no table, no error', () => {
    const empty: PerfectView = {
      days: [],
      yesterday: null,
      sum: null,
      todo: 0,
    };
    for (const p of [empty, null, undefined]) {
      const s = open(p);
      expect(head(s)).toBe(pf('none_yet'));
      expect(s.byId('pxPerfectSum').className).toBe('ux2-sec-sum muted');
      const box = s.byId('perfect');
      expect(box.querySelectorAll('table')).toHaveLength(0);
      expect(box.querySelectorAll('.strat-row')).toHaveLength(0);
      expect(box.querySelectorAll('.seg')).toHaveLength(0);
      expect(plain(box.textContent)).toContain(pf('none_yet'));
    }
    const busy = open({ ...empty, todo: 1 });
    expect(head(busy)).toBe(pf('none_yet') + ' De app rekent nog.');
    expect(plain(busy.byId('perfect').textContent)).toContain(pf('todo1'));
  });

  it('drawn with the costs of the tab', () => {
    const s = openSettings();
    s.page.perfectSeg = null;
    s.page.renderCosts(s.homey, {
      status: { steer: { mode: 'shadow' }, strategies: null },
      report: { evaluation: [], steerOf: {}, periods: [] },
      perfect: view(),
    });
    expect(head(s)).toContain('74 %');
  });
});

describe('the texts of “Hoe dicht bij perfect?”', () => {
  it('every key in both languages, with the same blanks', () => {
    const a = locale('nl').perfect!;
    const b = locale('en').perfect!;
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    const blanks = (t: string): string[] =>
      [...t.matchAll(/\{(\w+)\}/g)].map(m => m[1]!).sort();
    for (const k of Object.keys(a)) {
      expect(a[k]!.length, k).toBeGreaterThan(0);
      expect(blanks(b[k]!), k).toEqual(blanks(a[k]!));
    }
  });

  it('the card in English, without a blank left open', () => {
    const s = open(view(), locale('en'));
    expect(head(s)).toBe(
      'Over the last 12 days: the app’s plan achieved 74 % of the most that was possible.'
    );
    expect(rows(s)[2]).toEqual([
      'What really happened (Sunpura AI)€ 0,12',
      '29 % of the most that was possible',
    ]);
    expect(plain(s.byId('perfect').textContent)).not.toMatch(
      /\{\w+\}|undefined|NaN/
    );
  });
});
