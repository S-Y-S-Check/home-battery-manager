import { readFileSync } from 'node:fs';
import { runInContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.0: a sale to the grid (strategy trade, plan rows with
 * `tr`) is no longer labelled "Ontladen" in the blocks of tab Plan and of
 * "Wat het plan gaat doen" on Overzicht, while the sentence says
 * "verkoopt": it has its own label "Verkopen aan het net", purple as a
 * discharge, with its own symbol (a battery beside a pylon). A discharge of
 * the weekly schedule stays "Ontladen". The charts name the sale in their
 * legend only when they draw one; the execution on paper too.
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
/** The drawing of a sale: the pylon (settings/symbols.js, SELL). */
const isSell = (svg: FakeEl): boolean =>
  svg.all().some(x => (x.getAttribute('d') ?? '').startsWith('M16.4 21.5'));
const Q = 900_000;
/** Tue 15-12-2026 at a local time. */
const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(19, 5);

/**
 * 19:00–20:00 a sale of 800 W, 20:00–22:00 a discharge of 1100 W of the
 * weekly schedule, 22:00–24:00 self-consumption. `sale` = which quarters
 * of the first hour sell (all by default).
 */
function statusOf(sale = [true, true, true, true]): Record<string, unknown> {
  const rows = Array.from({ length: 20 }, (_, k) => ({
    t: at(19) + k * Q,
    a: k < 4 ? 'D800' : k < 12 ? 'D1100' : 'SELF',
    soc: 60 - k,
    p: 0.4,
    rw: 0,
    dw: 0,
    ...(k < 4 && sale[k] ? { tr: 1 } : {}),
  }));
  return {
    lastRunAt: NOW - 60_000,
    last: {
      a0: 'D800',
      soc0: 60,
      soc: 60,
      n: 20,
      res: 20,
      min: 10,
      blocks:
        '15-12 19:00-20:00 D800 56% · 15-12 20:00-22:00 D1100 48% · 15-12 22:00-00:00 SELF 40%',
    },
    reasons: ['verkopen loont', 'volgens je weekschema', 'het huis vraagt'],
    plan: { rows },
    steer: { mode: 'shadow' },
  };
}
const shadowOf = (sale?: boolean[]) => ({ status: statusOf(sale) });

/** The labels of the blocks in a box, in order: [word, classes, sell?]. */
function labels(box: FakeEl): Array<[string, string, boolean]> {
  return box
    .querySelectorAll('.ds-blocks .act')
    .map(b => [
      read(b.textContent),
      b.className,
      svgs(b, 'ds-act').some(isSell),
    ]);
}

describe('tab Plan: a sale has its own label', () => {
  it('“Verkopen aan het net” with its symbol; the schedule\'s discharge stays "Ontladen"', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, shadowOf());
    const box = s.byId('shadow');
    // 0.7.0: in Schaduw as what it would do; as a fact while the app steers.
    expect(read(box.querySelector('.td-would')!.textContent)).toBe(
      'Volgens het plan zou hij verkopen aan het net tot 20:00, daarna ontladen tot 22:00.'
    );
    expect(read(s.page.dsSentence(s.homey, statusOf(), NOW))).toBe(
      'De accu verkoopt 800 W aan het net tot 20:00; daarna levert hij 1.100 W tot 22:00.'
    );
    expect(labels(box)).toEqual([
      ['Verkopen aan het net', 'act act-dis act-sell', true],
      ['Ontladen', 'act act-dis', false],
      ['Levert aan het huis', 'act act-self', false],
    ]);
    // The power and the why stay in the fold of the block.
    const fold = box.querySelector('details.ds-block')!;
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      'Verkopen aan het net19:00–20:00 · naar 56 %'
    );
    expect(read(fold.textContent)).toContain('800 W');
    expect(read(fold.textContent)).toContain('Verkopen loont');
  });

  it('one quarter that does not sell: the block is a discharge, as the sentence', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, shadowOf([true, false, true, true]));
    const box = s.byId('shadow');
    expect(labels(box)[0]).toEqual(['Ontladen', 'act act-dis', false]);
    expect(
      read(s.page.dsSentence(s.homey, statusOf([true, false, true, true]), NOW))
    ).toMatch(/^De accu levert 800 W tot 20:00/);
  });

  it('the legend of the day names the sale only when it draws one, in purple', () => {
    const shape = (sale?: boolean[]): string => {
      const s = openSettings({ nowMs: NOW });
      s.page.renderShadow(s.homey, shadowOf(sale));
      const box = s.byId('tdShape');
      expect(
        box.all().filter(x => (x.attrs.class ?? '').includes('td-fix'))
      ).not.toHaveLength(0);
      return read(box.querySelector('.td-legend')!.textContent);
    };
    const [sell, dis] = ['name_sell', 'name_dis'].map(k =>
      nl(`settings.day.${k}`)
    ) as [string, string];
    expect(shape()).toContain(sell + dis);
    expect(shape([false, false, false, false])).not.toContain(sell);
    expect(shape([false, false, false, false])).toContain(dis);
  });
});

describe('tab Vandaag: "Nu" and a sale', () => {
  it('"Nu" and where the plan starts: a sale now says so', () => {
    const now = (sale?: boolean[], safe?: string): string[] => {
      const s = openSettings({ nowMs: NOW });
      const r = shadowOf(sale) as { status: { last: Record<string, unknown> } };
      if (safe) r.status.last.safe = safe;
      s.page.renderOverview(s.homey, r);
      s.page.renderShadow(s.homey, r);
      const nowCard = s.byId('ovNowCard');
      const start = s
        .byId('shadow')
        .querySelectorAll('p')
        .find(p => p.textContent.startsWith(nl('settings.planview.start')))!;
      return [nowCard, start].map(
        x =>
          read(x.querySelector('.act')!.textContent) +
          '|' +
          svgs(x, 'ds-act').some(isSell)
      );
    };
    expect(now()).toEqual([
      'Verkopen aan het net|true',
      'Verkopen aan het net|true',
    ]);
    // The first quarter of the plan does not sell: a discharge.
    expect(now([false, true, true, true])).toEqual([
      'Ontladen|false',
      'Ontladen|false',
    ]);
    // A plan on the safe side: self-consumption, as before.
    expect(now(undefined, 'geen prijzen')).toEqual([
      'Levert aan het huis|false',
      'Levert aan het huis|false',
    ]);
  });
});

describe('Uitleg en hulp: the colours', () => {
  it('the labels of the card Kleuren include the sale, purple', () => {
    const s = openSettings();
    s.api['GET /widgets/examples/light'] = () => ({ theme: 'light', list: [] });
    s.page.showTab(s.homey, 'help');
    const card = s.byId('help-colors');
    const pills = card
      .querySelectorAll('.act')
      .filter(x => /\bact-/.test(x.className))
      .map(x => [read(x.textContent), x.className]);
    expect(pills).toContainEqual([
      'Verkopen aan het net',
      'act act-dis act-sell',
    ]);
    expect(pills).toContainEqual(['Ontladen', 'act act-dis']);
  });
});

describe('the label itself', () => {
  it('only a D<watt> can sell; without the sale every label is as before', () => {
    const s = openSettings();
    const badge = (code: string, sale?: boolean): FakeEl =>
      s.page.actBadge(s.homey, code, 50, 20, 10, undefined, sale)
        .badge as FakeEl;
    expect(read(badge('D800', true).textContent)).toBe('Verkopen aan het net');
    expect(read(badge('D800').textContent)).toBe('Ontladen');
    expect(badge('D800').className).toBe('act act-dis');
    for (const code of ['SELF', 'G2400', 'HOLD']) {
      expect(badge(code, true).className, code).toBe(badge(code).className);
      expect(badge(code, true).textContent, code).toBe(badge(code).textContent);
    }
    // The note keeps the power.
    expect(
      s.page.actBadge(s.homey, 'D1100', 50, 20, 10, undefined, true).note
    ).toBe('1.100 W');
  });

  it('without the set of drawings: the word alone', () => {
    const s = openSettings();
    // Cleared inside the page's own context. A `delete` from outside does
    // not reach a global the page script set itself on every Node version
    // (green on Node 26, red on the NUC).
    runInContext('EmsSymbols = undefined;', s.page);
    const b = s.page.actBadge(s.homey, 'D800', 50, 20, 10, undefined, true)
      .badge as FakeEl;
    expect(read(b.textContent)).toBe('Verkopen aan het net');
    expect(svgs(b, 'ds-act')).toHaveLength(0);
  });

  it('the execution on paper says it in the same word', () => {
    const s = openSettings();
    const rec = (how?: string) =>
      s.page.paperBadge(s.homey, { m: 'H', sp: -800, how }) as FakeEl;
    expect(read(rec('verkopen (handelen)').textContent)).toBe(
      'Verkopen aan het net 800 W'
    );
    expect(rec('verkopen (handelen)').className).toBe('act act-dis act-sell');
    expect(read(rec('ontladen (schema)').textContent)).toBe('Ontladen 800 W');
    expect(read(rec().textContent)).toBe('Ontladen 800 W');
  });
});

describe('the texts', () => {
  const locale = (lang: string) =>
    JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
      settings: { shadow: Record<string, string> };
    };

  it('the label in both languages', () => {
    expect(locale('nl').settings.shadow.act_sell).toBe('Verkopen aan het net');
    expect(locale('en').settings.shadow.act_sell).toBe('Sell to the grid');
  });

  it('the old legend word "Kleuren:" is gone, and nothing asks for it', () => {
    for (const lang of ['nl', 'en']) {
      expect(locale(lang).settings.shadow, lang).not.toHaveProperty('legend');
    }
    const html = readFileSync('settings/index.html', 'utf8');
    expect(html).not.toMatch(/settings\.shadow\.legend|\b(t|sh)\('legend'\)/);
  });
});
