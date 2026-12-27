import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { batteryModelView } from '../../lib/ems/battery-models';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, the last round, part L5: one pattern for the same thing on every
 * sheet, less at once on Vandaag, and letters that can be read.
 */

const html = readFileSync('settings/index.html', 'utf8');
const texts = (lang: string): Record<string, Record<string, string>> =>
  (
    JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
      settings: Record<string, Record<string, string>>;
    }
  ).settings;

/** The styles of the page, and per selector what its rules say. */
const STYLES = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
  .map(m => m[1]!.replace(/\/\*[\s\S]*?\*\//g, ''))
  .join('\n');
const CSS = new Map<string, string>();
for (const part of STYLES.split('}')) {
  const at = part.lastIndexOf('{');
  if (at < 0) continue;
  const names = part.slice(part.lastIndexOf('{', at - 1) + 1, at);
  const body = part.slice(at + 1).replace(/\s+/g, ' ');
  for (const x of names.split(','))
    CSS.set(x.trim(), `${CSS.get(x.trim()) ?? ''}${body}`);
}

describe('taking back is "Terug", breaking off a question “Annuleren”', () => {
  it('no other word for it on any button', () => {
    for (const [lang, back, other] of [
      ['nl', /^Terug/, /ongedaan|^toch niet/i],
      ['en', /^(Undo|Back)/, /never mind|after all$/i],
    ] as const) {
      const t = texts(lang);
      for (const [group, key] of [
        ['savebar', 'undo'],
        ['change', 'back'],
        ['quick', 'ch_undo'],
        ['quick', 'rs_undo'],
        ['appl', 'plan_no'],
        ['peaks', 'ended_undo'],
      ] as const)
        expect(t[group]![key], `${lang} ${group}.${key}`).toMatch(back);
      const all = Object.entries(t).flatMap(([group, keys]) =>
        Object.entries(keys)
          .filter(([, v]) => v.length < 45 && other.test(v))
          .map(([k]) => `${group}.${k}`)
      );
      expect(all).toEqual([]);
    }
  });
  it('the sentence that names such a button names it as it is', () => {
    for (const lang of ['nl', 'en']) {
      const t = texts(lang).peaks!;
      expect(t.q_did).toContain(t.ended_undo);
    }
  });
});

describe('a block of the week schedule: one choice, two buttons', () => {
  /** The page whose browser says what is in sight. */
  function withSight() {
    const seen: Array<{ el: FakeEl; tell: (ratio: number) => void }> = [];
    const s = openSettings({
      nested: true,
      first: page => {
        page.settings.emsSchedule = { base: 'lowest', blocks: [] };
        page.page.ux3Float = () => undefined; // where the bar hangs
        page.page.IntersectionObserver = class {
          constructor(readonly f: (e: unknown[]) => void) {}
          observe(el: FakeEl): void {
            seen.push({
              el,
              tell: r =>
                this.f([
                  {
                    target: el,
                    intersectionRatio: r,
                    isIntersecting: r > 0,
                    intersectionRect: { height: 0, bottom: 0 },
                  },
                ]),
            });
          }
          unobserve(): void {}
          disconnect(): void {}
        };
      },
    });
    const eye = () =>
      seen.filter(x => x.el.classList.contains('own-eye')).at(-1)!;
    return { s, eye };
  }
  const bar = (s: SettingsPage): boolean[] =>
    ['ux3BarSave', 'ux3BarUndo'].map(id => !s.byId(id).hidden);

  it('the bar has none while those of the block are in sight', () => {
    const { s, eye } = withSight();
    s.page.showTab(s.homey, 'schedule');
    s.byId('schAdd').fire('click');
    s.timeouts();
    // Not known yet, or out of sight: there, as before.
    expect(bar(s)).toEqual([true, true]);
    eye().tell(1);
    expect(bar(s)).toEqual([false, false]);
    expect(s.byId('ux3BarMsg').textContent).toBe(nl('settings.schedule.open'));
    eye().tell(0.6); // behind the bar for a part
    expect(bar(s)).toEqual([true, true]);
    eye().tell(1);
    // A second one: the bar is for both.
    s.byId('schAdd').fire('click');
    expect(bar(s)).toEqual([true, true]);
  });
  it('side by side: keep and not; taking away stands under them', () => {
    const { s } = withSight();
    s.settings.emsSchedule = {
      base: 'lowest',
      blocks: [
        {
          days: ['mo'],
          from: '10:00',
          to: '11:00',
          action: { kind: 'strategy', strategy: 'self' },
        },
      ],
    };
    s.page.showTab(s.homey, 'schedule');
    s.byId('schAdd').fire('click');
    const cards = s.byId('schBlocks').querySelectorAll('.steer');
    const rows = cards.map(c =>
      c
        .querySelectorAll('.buttons')
        .filter(r => !r.hidden)
        .map(r => r.querySelectorAll('button').map(b => b.textContent))
    );
    expect(rows).toEqual([
      [[nl('settings.schedule.remove')]],
      [[nl('settings.schedule.put'), 'Niet opslaan']],
    ]);
    // The first one changed: its two, and under them taking away.
    const from = cards[0]!.querySelectorAll('select')[0]!;
    from.value = '09:00';
    from.fire('change');
    expect(
      cards[0]!
        .querySelectorAll('.buttons')
        .filter(r => !r.hidden)
        .map(r => r.querySelectorAll('button').map(b => b.textContent))
    ).toEqual([
      [nl('settings.schedule.put'), 'Terug'],
      [nl('settings.schedule.remove')],
    ]);
  });
});

/** Thursday 24-12-2026, at a local time. */
const at = (h: number, m = 0, day = 24): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(17, 40);
const Q = 900_000;
const read = (x: string): string =>
  x.replace(/\u00a0/g, ' ').replace(/[\u2060]/g, '');
/** The evening of 24-12: it steers, or the mode that is given. */
function answer(steers = true, over: object = {}, status: object = {}) {
  return {
    mode: steers ? 'live' : 'shadow',
    status: {
      lastRunAt: NOW - 120_000,
      last: { a0: 'SELF', soc: 63, soc0: 63, res: 0, min: 10, max: 100 },
      plan: {
        rows: Array.from({ length: 46 }, (_, i) => ({
          t: at(17, 30) + i * Q,
          a: i < 26 ? 'SELF' : i < 32 ? 'HOLD' : 'G2400',
          soc: i < 26 ? 61.5 - i * 1.9 : i < 32 ? 14 : 14 + (i - 31) * 6,
          p: 0.3,
          rw: 0,
          dw: 0,
        })),
      },
      steer: steers
        ? {
            mode: 'live',
            selfMode: 'self',
            live: { active: true, interlock: { ok: true, reasons: [] } },
          }
        : { mode: 'shadow', selfMode: 'self', live: null },
      ...status,
    },
    solar: {
      planes: [{ todayKwh: 0.5, tomorrowKwh: 0.4 }],
      weather: {
        days: [
          { date: '2026-12-24', code: 3, tMin: 4, tMax: 8 },
          { date: '2026-12-25', code: 61, tMin: 4, tMax: 8 },
        ],
      },
    },
    symbols: {
      days: [
        {
          date: '2026-12-24',
          sun: { step: 1, good: 2.1, pct: 24 },
          weather: 'cloudy',
        },
        {
          date: '2026-12-25',
          sun: { step: 2, good: 2.1, pct: 40 },
          weather: 'rain',
        },
      ],
      priceDays: [
        { date: '2026-12-24', step: 5, avg: 0.32, days: 28 },
        { date: '2026-12-25', step: 4, avg: 0.29, days: 28 },
      ],
    },
    today: Array.from({ length: 70 }, (_, i) => ({
      t: at(0) + i * Q,
      soc: 90 - i / 3,
      w: -400,
    })),
    sun: [],
    ...over,
  };
}
function vandaag(r: unknown, level = 'full'): SettingsPage {
  const s = openSettings({
    nowMs: NOW,
    nested: true,
    first: page => {
      page.settings.pageLevel = level;
    },
  });
  s.page.activeTab = 'overview';
  s.api['GET /ems/shadow'] = () => r;
  s.api['GET /ems/now'] = () => null;
  s.page.load(s.homey);
  return s;
}

describe('a plan that is not carried out', () => {
  const classes = (s: SettingsPage): string[] =>
    s
      .byId('tdShape')
      .all()
      .map(x => x.attrs.class ?? '')
      .filter(x => /^td-(f|edge|line)( |$)/.test(x));
  const legend = (s: SettingsPage): string =>
    s.byId('tdShape').querySelector('.td-legend')?.textContent ?? '';

  it('is paler with a dashed edge, also in the legend and in words', () => {
    const s = vandaag(answer(false));
    expect(classes(s)).toEqual([
      'td-f td-out td-past',
      'td-f td-out td-not',
      'td-edge td-e-out',
      // The line of the charge too; and the bit of it before its name.
      'td-line',
      'td-line td-line-not',
      'td-line',
    ]);
    expect(legend(s)).toContain(nl('settings.day.lg_not'));
    expect(s.byId('tdShape').textContent).toContain(nl('settings.day.how_not'));
  });
  it('one that is carried out looks as it did, and so does what was measured', () => {
    const s = vandaag(answer());
    expect(classes(s)).toEqual([
      'td-f td-out td-past',
      'td-f td-out',
      'td-line',
      'td-line',
      'td-line',
    ]);
    expect(legend(s)).not.toContain(nl('settings.day.lg_not'));
  });
  it('without a valid plan, too', () => {
    const s = vandaag(answer(true, {}, { lastError: 'no prices' }));
    expect(classes(s)).toContain('td-f td-out td-not');
  });
  it('each colour has its edge, and the stripes of the own sun that of charging', () => {
    const { TONE } = openSettings().page.HbmToday as {
      TONE: Record<string, string>;
    };
    const tones = new Set(Object.values(TONE));
    tones.delete('keep'); // grey, as the edge itself
    expect([...tones].sort()).toEqual(['fix', 'in', 'out', 'sun']);
    for (const x of tones)
      expect(CSS.get(`.td-e-${x}`), x).toContain(
        `stroke: var(--td-${x === 'sun' ? 'in' : x})`
      );
  });
});

describe('the two days under Zon, prijs en weer', () => {
  it('in Eenvoudig a line each, with their drawings; all of it behind the tap', () => {
    const s = vandaag(answer(), 'simple');
    const folds = s.byId('tdDays').querySelectorAll('details');
    expect(folds.map(x => x.open)).toEqual([false, false]);
    const lines = folds.map(x => x.querySelector('summary')!);
    expect(lines.map(x => read(x.textContent))).toEqual([
      `vandaag bewolkt ${nl('settings.symbols.sun_1')} heel duur`,
      `morgen lichte regen ${nl('settings.symbols.sun_2')} duur`,
    ]);
    for (const x of lines) expect(x.querySelectorAll('svg')).toHaveLength(3);
    expect(lines[0]!.getAttribute('aria-label')).toBe(
      `vandaag: bewolkt, Zon ${nl('settings.symbols.sun_1')}, heel duur`
    );
    // The numbers, as they were.
    expect(read(folds[0]!.textContent)).toContain('0,50 kWh');
    expect(read(folds[1]!.textContent)).toContain('dag gem. € 0,290');
  });
  it('in Uitgebreid in full; the switch changes it at once', () => {
    const s = vandaag(answer(), 'full');
    expect(s.byId('tdDays').querySelectorAll('details')).toHaveLength(0);
    expect(s.byId('tdDays').querySelectorAll('.ds-daycell')).toHaveLength(2);
    s.page.levelChoose(s.homey, 'simple');
    expect(s.byId('tdDays').querySelectorAll('details')).toHaveLength(2);
    s.page.levelChoose(s.homey, 'full');
    expect(s.byId('tdDays').querySelectorAll('details')).toHaveLength(0);
  });
});

describe('what it brought, at the top', () => {
  const eur = (x: number) => ({ net: x, cost: x });
  const DAY = {
    date: '2026-12-23',
    quarters: 96,
    planned: 96,
    houseKwh: 9,
    measured: eur(3.67),
    actual: eur(3.6),
    app: eur(3.3),
    self: eur(3.2),
    none: { cost: 3.15 },
  };
  const span = (n: number, days: number, measured: number) => ({
    span: n,
    days,
    from: '2026-12-17',
    to: '2026-12-23',
    houseKwh: 60,
    avg: 0.3,
    none: 20,
    self: 21,
    app: 20.5,
    measured,
    missing: [],
  });
  const withCosts = (measured: number, days = 6) =>
    answer(true, {
      report: {
        evaluation: [DAY],
        recent: { d7: span(7, days, measured), d14: span(14, 12, 18) },
      },
    });
  const top = (s: SettingsPage): FakeEl =>
    s.byId('tdJumps').querySelectorAll('button')[0]!;

  it('the amount of the card, of the same days, with a coin and its colour', () => {
    const s = vandaag(withCosts(21.86));
    expect(read(top(s).textContent)).toBe(
      'Laatste 7 dagen: € 1,86 duurder dan zonder accu (6 dagen geteld)'
    );
    expect(top(s).querySelector('b')!.className).toBe('bad');
    expect(top(s).querySelectorAll('svg')).toHaveLength(1);
    expect(read(s.byId('ovCostCard').textContent)).toContain('1,86');
    // Another period on the card: that one here as well.
    s.byId('ovCostCard').press('14 dagen');
    expect(read(top(s).textContent)).toBe(
      'Laatste 14 dagen: € 2,00 goedkoper dan zonder accu (12 dagen geteld)'
    );
    expect(top(s).querySelector('b')!.className).toBe('ok');
    s.byId('ovCostCard').press('Gisteren');
    expect(read(top(s).textContent)).toBe(
      'Gisteren € 0,52 duurder dan zonder accu'
    );
  });
  it('a tap goes to the card', () => {
    const s = vandaag(withCosts(21.86));
    const seen: string[] = [];
    Object.assign(s.byId('ovCostCard'), {
      scrollIntoView: () => seen.push('card'),
    });
    top(s).click();
    expect(seen).toEqual(['card']);
    expect(s.byId('ovCostCard').querySelector('h3')!.focused).toBe(true);
  });
  it('too few days for a judgement: the words of before', () => {
    expect(top(vandaag(withCosts(21.86, 2))).textContent).toBe(
      nl('settings.day.earn_title')
    );
  });
  it('no difference is said without a colour', () => {
    const s = vandaag(withCosts(20));
    expect(read(top(s).textContent)).toBe(
      'Laatste 7 dagen: even duur als zonder accu (6 dagen geteld)'
    );
    expect(top(s).querySelectorAll('svg')).toHaveLength(0);
  });
});

describe('one colour per meaning', () => {
  const rule = (selector: string): string => CSS.get(selector) ?? '';

  it('“now” is the same line in every chart, its word in the colour of the text', () => {
    for (const x of ['.td-now', "section svg line[stroke='#d2452f']"])
      expect(rule(x), x).toContain('stroke: var(--brand-hi)');
    expect(
      rule("section svg line[stroke='#d2452f'] ~ text[fill='#d2452f']")
    ).toContain('fill: currentColor');
    // Nothing else is a line in that red, so nothing else turns orange.
    const lines = [
      ...html.matchAll(/sv\('line', \{([^}]*stroke: '#d2452f'[^}]*)\}/g),
    ].map(m => /x1: ([^\n]+),/.exec(m[1]!)![1]);
    expect(lines).toEqual(['b.x(17)', 'xn', 'xn']);
    // Orange was also a tab that is open and a point that was tapped.
    expect(STYLES.match(/stroke: var\(--brand-hi\)/g)).toHaveLength(1);
  });
  it('what is chosen is the blue of the page, also in the charts', () => {
    for (const x of [
      'label.pill.on',
      '.sh-pick.active',
      '.td-seg button.active',
    ])
      expect(rule(x), x).toContain('background: var(--brand-fill)');
    expect(rule('.tabs button.active')).toContain('var(--accent)');
    for (const x of ['.ct-mark', '.ct-strong', '.td-mark line'])
      expect(rule(x), x).toContain('stroke: var(--accent)');
    expect(rule(".sh-switch[aria-checked='true'] i")).toContain(
      'var(--brand-fill)'
    );
  });
  it('what is still to be filled in is orange, on Vandaag and on Instellen', () => {
    expect(rule('.sh-do')).toContain('color: var(--todo)');
    expect(rule('.ux1-do .ux1-tick')).toContain('var(--todo)');
    const s = vandaag({
      ...answer(false),
      start: {
        steps: [
          { id: 'battery', done: true },
          { id: 'sources', done: false },
          { id: 'numbers', done: false },
        ],
        done: 1,
        shadow: { advice: 'wait', days: 0, need: 5 },
        sources: {},
      },
    });
    const steps = s.byId('ovStartCard').querySelectorAll('.ux1-step');
    expect(steps.map(x => x.classList.contains('ux1-do'))).toEqual([
      false,
      true,
      ...steps.slice(2).map(() => false),
    ]);
  });
});

describe('it can be read', () => {
  it('a date in a sentence is not cut after its hyphen', () => {
    const s = openSettings();
    const keep = s.page.keepUnits as (x: string) => string;
    expect(keep('gisteren (do 10-12): 5 kWh')).toBe(
      'gisteren (do 10\u201112): 5\u00a0kWh'
    );
    // No date of its own: a longer one, a range, a type, a number below zero.
    for (const x of ['2026-12-10', '08-12-2026', '10–12', 'S-24-1', '-10-5'])
      expect(keep(x)).toBe(x);
    for (const lang of ['nl', 'en'])
      for (const [group, keys] of Object.entries(texts(lang)))
        for (const [k, v] of Object.entries(keys))
          if (/^(group_2|rte_8)$/.test(k))
            expect(v, `${group}.${k}`).not.toMatch(/\d-\d/);
  });
  it('a long name in the report stands over the whole width on a phone', () => {
    const report = readFileSync('settings/report.js', 'utf8');
    expect(report).toContain('nameCell(q.name, 18)');
    expect(report).toContain('nameCell(name, 11)');
    expect(report).toMatch(/@media screen and \(max-width:599px\)\{/);
    // No small letters on a screen; paper keeps its own.
    expect(report).toMatch(/'@media screen\{',[\s\S]{0,220}font-size:14px/);
  });
  it('a fault and the sentence a sheet is about are 16 px, the rest 14 or 15', () => {
    const sheetCss = html.slice(html.indexOf('<style id="sheetCss">'));
    const lead =
      /What a sheet is about in one sentence[\s\S]*?\*\/([\s\S]*?)\}/.exec(
        sheetCss
      )![1]!;
    expect(lead).toContain('font-size: 16px');
    for (const x of [
      '.ux1-att > span',
      '.es-error .es-why',
      'p.bad',
      '#steerNow',
      '#pxNowLine',
      '.br-verdict',
      '.appl-best',
      '#grpStatus',
    ])
      expect(lead).toContain(x);
    expect(html).toContain("nowLine.id = 'pxNowLine'");
  });
});

describe('the wide window, Inzicht, Kosten', () => {
  it('a conclusion does not leave its chart for the other column', () => {
    // The title held on to the conclusion, and that to nothing: with a long
    // part after it the chart began the right column by itself.
    const wide = html.slice(html.indexOf('<style id="wideCss"'));
    const held = /:is\(([^{}]*)\) \{\s*break-after: avoid;/.exec(
      wide.slice(wide.indexOf('#costs > .br-verdict') - 400)
    )![1]!;
    for (const x of ['#costs > h4', '#costs > .br-verdict', '#devices h4'])
      expect(held).toContain(x);
  });

  it('all figures per day stay in their own column', () => {
    // In half a window of 1.200 to 1.400 px the last column of the table lay
    // over the text beside it: two words of 12 letters and more kept it wide.
    const s = openSettings({ nowMs: NOW, nested: true });
    const el = { cost: 3.4, net: 3.3 };
    const one = {
      date: '2026-12-23',
      quarters: 96,
      planned: 96,
      houseKwh: 9,
      measured: el,
      actual: el,
      app: el,
      self: el,
      none: el,
    };
    s.page.renderCosts(
      s.homey,
      answer(true, { report: { evaluation: [one], recent: {}, periods: [] } })
    );
    const table = s
      .byId('costs')
      .querySelectorAll('.tbl-stack')
      .find(t => t.textContent.includes('App tegen sturing van toen'))!;
    // What does not fit moves sideways in its own box.
    expect(table.parent!.className).toBe('ux4-scroll');
    const long = table
      .querySelectorAll('th')
      .map(x => x.textContent)
      .join(' ')
      .split(/[\s\u00ad()]+/)
      .filter(x => x.length > 11);
    expect(long).toEqual([]);
    expect(html).toMatch(
      /@media \(min-width: 1180px\) and \(max-width: 1409px\) \{\s*\.hbm-tab:not\(\.hbm-simple\) #costs table\.tbl-stack :is\(td, th\) \{\s*padding-right: 2px;/
    );
  });
});

describe('Instellen, Accu: the buttons with the battery on them', () => {
  it('"4 modules" stays clear of the edge of its button on a phone', () => {
    // Four in a row on 360 px: the words had not one pixel left beside them.
    expect(html).toMatch(
      /@media \(max-width: 400px\) \{\s*\.ux3-mods-4 \{\s*gap: 4px;\s*margin-right: -6px;\s*margin-left: -6px;/
    );
  });
});

describe('Sturing, the lines under Uit, Schaduw and Live', () => {
  it('the last decision does not touch the button above it', () => {
    expect(html).toMatch(
      /#steerStatus > button\.ux1-go \+ p \{\s*margin-top: 12px;/
    );
  });
});

describe('Inzicht, Kosten: the words fit what stands under them', () => {
  const day = (date: string) => ({
    date,
    quarters: 96,
    planned: 96,
    houseKwh: 9,
    measured: { net: 3.67, cost: 3.67 },
    actual: { net: 3.6, cost: 3.6 },
    app: { net: 3.3, cost: 3.3 },
    self: { net: 3.2, cost: 3.2 },
    none: { cost: 3.15 },
  });
  const period = (label: string) => ({
    label,
    from: '2026-12-10 00:00',
    to: null,
    dates: ['18', '19', '20', '21', '22', '23'].map(d => `2026-12-${d}`),
    mixed: 0,
    measured: 22,
    actual: 21.6,
    app: 19.8,
    self: 20,
    none: 19,
    betterDays: 6,
    worseDays: [],
    modelGap: 0.01,
    criteria: { c1: true, c2: true, c3: true, c4: true },
  });
  const costs = (label: string, steers = true): SettingsPage => {
    const s = openSettings({ nowMs: NOW, nested: true });
    s.page.renderCosts(
      s.homey,
      answer(steers, {
        report: {
          evaluation: [day('2026-12-23')],
          recent: {},
          periods: [period(label)],
        },
      })
    );
    return s;
  };
  const ans = (s: SettingsPage): FakeEl =>
    s.byId('pxAnswer').querySelectorAll('.ux2-ans').at(-1)!;
  const label = (s: SettingsPage): string =>
    ans(s).querySelector('.ux2-ans-label')!.textContent;

  it('the question asks what is answered, also while the app steers', () => {
    expect(label(costs('Sunpura AI', false))).toBe(
      'Zou de app het beter doen?'
    );
    expect(label(costs('Sunpura AI'))).toBe(
      'Was de app beter dan de sturing van toen?'
    );
    const names = openSettings().page.STEER_LABELS as string[];
    const live = costs(names[4]!);
    expect(label(live)).toBe('Was het plan beter dan wat de accu deed?');
    // It began with "de app (Live): het plan …".
    expect(read(ans(live).querySelector('.ux2-ans-text')!.textContent)).toMatch(
      /^De app \(Live\): het plan was € 1,80 goedkoper/
    );
  });
  it('the colour is of the amount, each its own', () => {
    const line = ans(costs('Sunpura AI')).querySelector('.ux2-ans-text')!;
    const amounts = line.querySelectorAll('b');
    expect(amounts.map(b => read(b.textContent))).toEqual(['€ 1,80', '€ 0,80']);
    expect(line.classList.contains('px-amounts')).toBe(true);
    expect(amounts[0]!.closest('.bad')).toBeNull();
    expect(amounts[0]!.closest('.ok')).toBe(line);
    expect(amounts[1]!.closest('.bad')).not.toBeNull();
    expect(CSS.get('.px-amounts .bad b')).toContain('--sh-bad');
  });
  it('the title says euros above euros, and a kWh above one', () => {
    const s = costs('Sunpura AI');
    expect(s.byId('pxCosts').textContent).toBe('Wat kostte je stroom?');
    s.byId('costs').press(nl('settings.cost.view_kwh'));
    expect(s.byId('pxCosts').textContent).toBe('Wat kostte een kWh?');
    s.byId('costs').press(nl('settings.cost.view_eur'));
    expect(s.byId('pxCosts').textContent).toBe('Wat kostte je stroom?');
  });
});

describe('for the keyboard and who hears the page', () => {
  it('after “Annuleren” the keyboard is back on the button that asked', () => {
    const s = openSettings({ nested: true, askOpen: true });
    const doc = s.page.document as { activeElement: unknown; body: FakeEl };
    const ask = (from: FakeEl): FakeEl => {
      doc.activeElement = from;
      s.page.askInPage(s.homey, 'Zeker weten?', () => undefined, from);
      return doc.body.querySelector('.ask-no')!;
    };
    const card = s.byId('tab-settings');
    const button = (id: string, text: string): FakeEl => {
      const b = new (card.constructor as new (tag: string) => FakeEl)('button');
      b.id = id;
      b.textContent = text;
      card.appendChild(b);
      return b;
    };
    const one = button('tstOne', 'Alles terug');
    ask(one).fire('click');
    expect(one.focused).toBe(true);
    // Drawn again meanwhile: the new one, by its id or by its words.
    const two = button('tstTwo', 'Weghalen');
    let no = ask(two);
    card.removeChild(two);
    const again = button('tstTwo', 'Weghalen');
    no.fire('click');
    expect(again.focused).toBe(true);
    const three = button('', 'Verwijderen');
    no = ask(three);
    card.removeChild(three);
    const other = button('', 'Verwijderen');
    no.fire('click');
    expect(other.focused).toBe(true);
    // "Ja" does what it did: nothing jumps back.
    const four = button('tstFour', 'Ja dan');
    ask(four);
    s.timeouts();
    doc.body.querySelector('.ask-yes')!.fire('click');
    expect(four.focused).toBe(false);
  });
  it('each "Meer uitleg" on Accu says of what', () => {
    const s = openSettings({ nested: true });
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(undefined),
      capStored: false,
      device: { minSocPct: 10, maxSocPct: 100 },
      solarAdvice: null,
      cold: null,
      ...batteryModelView(undefined, readPlanSettings(undefined).values.capKwh),
    });
    s.page.showTab(s.homey, 'settings');
    s.page.sheetRun();
    const folds = s
      .byId('tab-settings')
      .querySelectorAll('summary')
      .filter(x => x.textContent === 'Meer uitleg');
    expect(folds.length).toBeGreaterThan(8);
    const names = folds.map(x => x.getAttribute('aria-label'));
    expect(names.filter(x => !/^Meer uitleg: ./.test(x ?? ''))).toEqual([]);
    expect(names).toContain('Meer uitleg: Bruikbare capaciteit (kWh)');
    // A fold with words of its own keeps those.
    const own = s
      .byId('tab-settings')
      .querySelectorAll('summary')
      .find(x => x.textContent.startsWith('Rendement en stand-by'));
    expect(own?.getAttribute('aria-label') ?? null).toBeNull();
  });
});

describe('Hulp: what is done, and what stands there twice, is a line', () => {
  const help = (done: number, level = 'full'): SettingsPage => {
    const ids = ['battery', 'sources', 'numbers', 'price', 'group', 'shadow'];
    const s = vandaag(
      {
        ...answer(),
        start: {
          steps: ids.map((id, i) => ({ id, done: i < done })),
          done,
          shadow: { advice: 'live', days: 5, need: 5 },
          sources: {},
        },
      },
      level
    );
    s.page.showTab(s.homey, 'help');
    s.page.sheetRun();
    return s;
  };
  const part = (s: SettingsPage, key: string): FakeEl =>
    s.byId('tab-help').querySelector(`[data-part="help:${key}"]`)!;

  it.each(['full', 'simple'])('the first steps fold once done (%s)', level => {
    const s = help(6, level);
    expect(part(s, 'first').open).toBe(false);
    expect(read(part(s, 'first').querySelector('summary')!.textContent)).toBe(
      'Eerste stappen6 van 6 klaar'
    );
    expect(part(s, 'first').querySelectorAll('li')).toHaveLength(6);
    const busy = help(3, level);
    // 0.7.2: in Eenvoudig they stand on Vandaag until they are done.
    expect(part(busy, 'first').open).toBe(level === 'full');
    expect(
      read(part(busy, 'first').querySelector('.sh-sum')!.textContent)
    ).toBe('3 van 6 klaar');
  });
  it('the contents above the same chapters are closed in Uitgebreid too', () => {
    const s = help(6);
    expect(part(s, 'index').open).toBe(false);
    expect(part(s, 'index').querySelectorAll('li').length).toBeGreaterThan(30);
    // On every other sheet the parts begin open there.
    s.page.showTab(s.homey, 'schedule');
    s.page.sheetRun();
    const parts = s
      .byId('tab-schedule')
      .querySelectorAll('.sh-part')
      .filter(x => !x.hidden);
    expect(parts.length).toBeGreaterThan(3);
    expect(parts.filter(x => !x.open)).toEqual([]);
  });
  it('Hulp has one button for all its chapters, not a second one for these two', () => {
    const s = help(6);
    expect(s.byId('shAll').hidden).toBe(true);
    s.page.showTab(s.homey, 'schedule');
    s.page.sheetRun();
    expect(s.byId('shAll').hidden).toBe(false);
  });
});

describe('small', () => {
  it('a line of Instellen points on, and a button is not in a sentence', () => {
    expect(CSS.get('.sh-list > .sh-line::after')).toContain('rotate(45deg)');
    for (const x of ['.ux4-steps .ux1-go', '#srcSwap .ux1-go'])
      expect(CSS.get(x)).toContain('display: block');
  });
  it('the sums of the bridge hide the dashed line behind them, as its words do', () => {
    expect(CSS.get('.br-kwh')).toContain('position: relative; z-index: 1');
    // See-through, the line would run through the numbers after all.
    expect(CSS.get('.br-kwh')).not.toContain('opacity');
    expect(CSS.get('.br-kwh > div')).toMatch(
      /width: fit-content; background: var\(--sh-page\)/
    );
  });
  it('the three fields of a lamp stand on one line, also under a longer name', () => {
    expect(CSS.get('table.lamps tr')).toMatch(
      /grid-template-columns: 1fr 1fr 1\.8fr; align-items: end/
    );
  });
  it('connected is a small line; asleep and gone keep their frame', () => {
    expect(CSS.get('.wide-bar.wide-connected')).toMatch(
      /position: static;.*border: 0; background: none/
    );
    expect(CSS.get('.wide-bar.wide-gone')).toContain('border: 2px solid');
  });
  it('Inzicht, Accu says once when it was read', () => {
    expect(
      CSS.get('body:has(#tab-battery:not([hidden]) .bn-ago) #refreshed')
    ).toContain('display: none');
    const s = openSettings({ nested: true, nowMs: NOW });
    s.api['GET /ems/now'] = () => ({ at: NOW, socPct: 63, socketW: -620 });
    s.page.showTab(s.homey, 'battery');
    expect(s.byId('battNow').querySelectorAll('.bn-ago')).toHaveLength(1);
  });
});
