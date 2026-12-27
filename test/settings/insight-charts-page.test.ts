import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { batteryBase, type UsageView } from '../../lib/ems/usage';
import { withFlow, type BalanceDay } from '../../lib/roles/battery-balance';
import {
  type FakeEl,
  nl,
  openSettings,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.2: what one could read from a chart in 0.6.11 and no longer in 0.7.1
 * (Kosten, Accu, Apparaten and the report). The price of now under the line of
 * now; power that "came from the grid" on a sunny day; the ruler "does it pay
 * to charge" and the use per night, one line of text in Eenvoudig; and the
 * titles of the report, black instead of navy.
 */

const Q = 900_000;
const NOW = new Date(2026, 11, 15, 19, 5).getTime();
const html = readFileSync('settings/index.html', 'utf8');
const read = (s: string): string =>
  s
    .replace(/[\u00a0\u202f]/g, ' ')
    .replace(/\u2011/g, '-')
    .replace(/\u2060/g, '');
const text = (x: FakeEl | null): string => read(x!.textContent);
const num = (x: FakeEl, k: string): number => Number(x.getAttribute(k));
const locale = (lang: string) =>
  (
    JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
      settings: Record<string, Record<string, string>>;
    }
  ).settings;

/** A page on one sheet, in Eenvoudig or in Uitgebreid. */
function open(level: 'simple' | 'full', sheet: string): SettingsPage {
  const s = openSettings({ nested: true, nowMs: NOW });
  s.settings.pageLevel = level;
  s.page.loadLevel(s.homey);
  s.page.showTab(s.homey, sheet);
  return s;
}
/** Without a tap: not in a line that is closed. */
function inSight(x: FakeEl): boolean {
  for (let y = x; y.parent; y = y.parent)
    if (y.parent.tag === 'details' && !y.parent.open && y.tag !== 'summary')
      return false;
  return true;
}
/** The lines that fold in it: [name, what they say, open]. */
const lines = (box: FakeEl): Array<[string, string, boolean]> =>
  [...box.querySelectorAll('.sh-part'), ...box.querySelectorAll('.sh-why')]
    .filter(x => !x.hidden)
    .map(x => {
      const [name, says] = (x.children[0] as FakeEl).children as FakeEl[];
      return [text(name!), text(says!), x.open === true];
    });

describe('Kosten: the price of now can be seen', () => {
  /** Jumps at the hour, as prices do, and three hours nobody knows. */
  const day = (date: number, gap = false) => ({
    date: `2026-12-${date}`,
    start: new Date(2026, 11, date).getTime(),
    q: Array.from({ length: 96 }, (_, i) =>
      gap && i >= 40 && i < 52
        ? null
        : 0.25 + 0.1 * Math.sin(i / 9) + (Math.floor(i / 4) % 3) * 0.04
    ),
  });
  const s = openSettings({ nowMs: NOW });
  const draw = (at: number, days: unknown[]) => {
    s.page.Date.now = () => at;
    const chart = s.page.priceChart(s.homey, { intervalMin: 15, days });
    const line = (chart as FakeEl)
      .querySelectorAll('line')
      .find(x => x.getAttribute('stroke') === '#d2452f')!;
    return { line, bars: (chart as FakeEl).querySelectorAll('rect') };
  };
  /** Half of the line with its light edge, as the style of the page has it. */
  const HALF = 2.5 / 2 + 2;

  it('the line of now covers no bar, whatever the time', () => {
    const rule = html.slice(html.indexOf("section svg line[stroke='#d2452f']"));
    expect(rule.slice(0, 200)).toMatch(/stroke-width: 2\.5;/);
    expect(rule.slice(0, 400)).toMatch(/drop-shadow\(2px 0 0 /);
    const days = [day(15), day(16)];
    const covered: string[] = [];
    for (let t = days[0]!.start + 60_000; t < days[1]!.start + 96 * Q;) {
      const { line, bars } = draw(t, days);
      const x = num(line, 'x1');
      const end = num(line, 'y2');
      for (const b of bars) {
        const from = num(b, 'x');
        if (from + num(b, 'width') < x - HALF || from > x + HALF) continue;
        if (num(b, 'y') < end) covered.push(new Date(t).toString());
      }
      // It is still a line, also above the highest bar of the two days.
      expect(end - num(line, 'y1')).toBeGreaterThanOrEqual(8);
      t += 47 * 60_000;
    }
    expect(covered).toEqual([]);
  });

  it('it ends right above the bar of now', () => {
    const flat = { ...day(15), q: Array<number>(96).fill(0.3) };
    flat.q[0] = 0.2;
    flat.q[95] = 0.5;
    const { line, bars } = draw(NOW, [flat]);
    const now = bars[Math.floor((NOW - flat.start) / Q)]!;
    expect(num(now, 'y') - num(line, 'y2')).toBeCloseTo(3, 5);
  });

  it('where no price is known it goes down to the floor', () => {
    const { line, bars } = draw(new Date(2026, 11, 15, 11, 30).getTime(), [
      day(15, true),
    ]);
    const floor = num(bars[0]!, 'y') + num(bars[0]!, 'height');
    expect(num(line, 'y2')).toBeCloseTo(floor, 5);
  });
});

describe('Accu: what went in and out', () => {
  const day = (date: string, into: number, out: number): BalanceDay => ({
    date,
    quarters: 96,
    meterInKwh: into,
    meterOutKwh: out,
    batteryInKwh: into,
    batteryOutKwh: out,
    pvDcKwh: 2.1,
    standbyW: 35.6,
    socStart: 40,
    socEnd: 45,
    efficiency: 0.7,
    effWhy: null,
  });
  // A sunny day: 3,06 kWh through the plug, almost all of it from the roof.
  const DAYS = [day('2026-12-14', 3.06, 4.09), day('2026-12-15', 2, 1.5)].map(
    d => withFlow(d, 7.2, 36)
  );
  const s = open('full', 'battery');
  s.page.renderBalance(s.homey, [
    { name: 'S2400', meterName: 'stekker', days: DAYS, periods: [] },
  ]);
  const box = s.byId('balance');

  it('the chart says in and out of the battery, not from where', () => {
    const legend = box.querySelector('.ov-legend')!.children as FakeEl[];
    // "In de accu" alone was less than "erin" in the sentence above it: that
    // has the sun on the battery as well.
    expect(legend.map(text)).toEqual([
      'In de accu via het stopcontact (AC erin)',
      'Uit de accu (AC eruit)',
      'Zon op de accu',
    ]);
    // Pointed at with the keyboard: the same words, with the first day.
    const svg = box.querySelector('svg')!;
    for (const f of svg.listeners.keydown ?? []) f({ key: 'Home' } as never);
    expect(text(box.querySelector('.ct-read'))).toMatch(
      /In de accu via het stopcontact 3,1 kWh.*Uit de accu 4,1 kWh.*Zon op de accu 2,1 kWh/
    );
  });

  it('the bars of a day say "stopcontact", and the explanation what that is', () => {
    const bars = box
      .querySelectorAll('.bal-bar')
      .map(b => b.attrs['aria-label']);
    expect(bars.some(b => read(b!).includes('stopcontact 3,06'))).toBe(true);
    expect(bars.filter(b => /\bnet \d/.test(read(b!)))).toEqual([]);
    const how = text(box);
    expect(how).toContain('Stopcontact = ');
    expect(how).toContain('stroom uit het net of zon van je dak');
    expect(how).toContain('verkocht hij stroom, dan ging een deel daarvan');
  });

  it('nowhere from the grid or only to the house, in both languages', () => {
    for (const lang of ['nl', 'en']) {
      const t = locale(lang).balance!;
      for (const k of ['leg_in', 'leg_out', 'flow_grid'])
        expect(t[k], `${lang} ${k}`).not.toMatch(/\bnet\b|grid|huis|house/i);
      // Whatever names the piece again uses the same word.
      const word = t.flow_grid!.replace(' {kwh}', '');
      expect(word).toBe(lang === 'nl' ? 'stopcontact' : 'socket');
      for (const k of ['flow_how', 'flow_rest_basis'])
        expect(t[k], `${lang} ${k}`).toContain(`${word}`);
    }
  });
});

const RULER = {
  hours: 2,
  rtePct: 83,
  ownW: 36,
  shiftKwh: 4,
  shiftBy: 'measured',
  shiftDays: 4,
  atPrice: 0.27,
  avgPrice: 0.31,
  loss: 0.056,
  back: 0.124,
  rteBy: 'settings',
  ownBy: 'settings',
  axis: { max: 20, step: 5 },
  today: {
    ...{ date: '2026-12-15', lo: 0.28, hi: 0.368, gap: 0.088, zone: 1 },
    ...{ loAt: '02:00', hiAt: '17:00', meter: null },
  },
  tomorrow: {
    ...{ date: '2026-12-16', lo: 0.263, hi: 0.314, gap: 0.051, zone: 0 },
    ...{ loAt: '03:00', hiAt: '16:00', meter: null },
  },
  past: [
    {
      ...{ date: '2026-12-14', lo: 0.25, hi: 0.32, gap: 0.07, zone: 1 },
      ...{ loAt: null, hiAt: null, meter: 'dearer' },
    },
  ],
};
const costDay = (date: string) => ({
  ...{ date, quarters: 96, planned: 96, prices: 'x' },
  ...{ houseKwh: 10, meanPrice: 0.3 },
  ...{ measured: { net: 3.67 }, actual: { net: 3.67 }, app: { net: 3.4 } },
  ...{ self: { net: 3.5 }, none: { cost: 3.15 } },
});

describe('Kosten in Eenvoudig', () => {
  const kosten = (
    level: 'simple' | 'full',
    over: { ruler?: object; steerOf?: object; priceDays?: object[] } = {}
  ): SettingsPage => {
    const s = open(level, 'prices');
    s.page.costView = 'eur';
    const r = {
      status: { steer: { mode: 'live' } },
      mode: 'live',
      symbols: {
        priceDays: over.priceDays ?? [
          ...['2026-12-13', '2026-12-14'].map(date => ({
            ...{ date, step: 2, flat: false },
            ...{ avg: 0.3, days: 20, spread: 0.2 },
          })),
        ],
      },
      report: {
        priceRuler: over.ruler ?? RULER,
        evaluation: ['2026-12-14', '2026-12-13'].map(costDay),
        steerOf: over.steerOf ?? { '2026-12-14': 'Sunpura AI' },
      },
    };
    s.page.lastShadow = r;
    const day = (d: number) => ({
      ...{ date: `2026-12-${d}`, n: 96, avg: 0.3, min: 0.2, max: 0.4 },
      ...{ minAt: '03:00', maxAt: '17:00' },
      start: new Date(2026, 11, d).getTime(),
      q: Array.from({ length: 96 }, (_, i) => 0.2 + (i % 20) / 100),
    });
    const prices = {
      ...{ intervalMin: 15, formula: null, exportFormula: null },
      now: { price: 0.31, rank: 60, of: 96 },
      days: [day(15), day(16)],
    };
    s.page.renderPrices(s.homey, { prices }, r.symbols);
    s.page.renderCosts(s.homey, r);
    s.page.sheetRun();
    return s;
  };
  const more = nl('settings.plan_settings.more');

  it('the ruler stays in sight, its words are one tap away', () => {
    const s = kosten('simple');
    const card = s.byId('prices').querySelector('.pr-ruler')!;
    for (const see of ['h4', '.chart', '.ov-legend'])
      expect(inSight(card.querySelector(see)!), see).toBe(true);
    // What it says in words, how it was worked out, and the days before.
    expect(lines(card)).toEqual([[more, nl('settings.sheet.in_ruler'), false]]);
    const days = card.querySelectorAll('.pr-day');
    expect(days).toHaveLength(2);
    const past = card
      .querySelectorAll('details')
      .find(x => text(x).startsWith(nl('settings.prices.ruler_past')))!;
    const note = card
      .querySelectorAll('p')
      .find(x => text(x).startsWith('Streep 1: '))!;
    for (const x of [...days, past, note]) expect(inSight(x)).toBe(false);
    // Drawn or looked at again: still one line.
    s.page.sheetRun();
    s.page.sheetRun();
    expect(lines(card)).toHaveLength(1);
  });

  it('Uitgebreid has the ruler as it was: one part, open, with its answer', () => {
    const s = kosten('full');
    const card = s.byId('prices').querySelector('.pr-ruler')!;
    const line = [
      nl('settings.prices.ruler_title'),
      'Morgen: te weinig prijsverschil, stilstaan is goedkoper.',
      true,
    ];
    expect(lines(card)).toEqual([line]);
    // To Eenvoudig and back.
    s.page.levelChoose(s.homey, 'simple');
    expect(lines(card).map(x => x[0])).toEqual([more]);
    s.page.levelChoose(s.homey, 'full');
    expect(lines(card)).toEqual([line]);
    expect(card.children.map(x => (x as FakeEl).className)).toEqual([
      'sh-part',
    ]);
  });

  it('no prices of today and tomorrow: only the days before, in one line', () => {
    const s = kosten('simple', {
      ruler: { ...RULER, today: null, tomorrow: null },
    });
    const card = s.byId('prices').querySelector('.pr-ruler')!;
    expect(lines(card).map(x => [x[0], x[2]])).toEqual([
      [nl('settings.prices.ruler_title'), false],
    ]);
  });

  it('"Per dag in euro’s" stays closed, and says what is in it', () => {
    const says = (level: 'simple' | 'full', over = {}): string =>
      lines(kosten(level, over).byId('costs')).find(
        x => x[0] === read(nl('settings.eval.title'))
      )![1];
    expect(says('simple')).toBe('ook wie er stuurde en hoe duur die dag was');
    expect(says('simple', { priceDays: [] })).toBe('ook wie er stuurde');
    expect(says('simple', { steerOf: {} })).toBe('ook hoe duur die dag was');
    // Nothing more is known: then the amount of the newest day.
    const none = { steerOf: {}, priceDays: [] };
    for (const [level, over] of [
      ['simple', none],
      ['full', {}],
    ] as const)
      expect(says(level, over)).toBe('ma 14-12: € 0,52 duurder');
  });
});

describe('Sluipverbruik in Eenvoudig', () => {
  const USAGE: UsageView = {
    ...{ days: 7, baseW: 128, baseKwhYear: 1121, baseEurYear: 405 },
    ...{ priceAvg: 0.361, baseDate: '2026-12-13', baseRestW: 62 },
    basePlugs: [{ name: 'Server', w: 66 }],
    perDay: [
      { date: '2026-12-12', baseW: 204 },
      { date: '2026-12-13', baseW: 128 },
      { date: '2026-12-14', baseW: 123 },
    ].map(d => ({
      ...d,
      plugs: [{ name: 'Server', w: 66 }],
      restW: d.baseW - 66,
    })) as unknown as UsageView['perDay'],
    ...{ yesterday: null, week: null },
    battery: batteryBase(35.6, 36, 0.361, true),
  };
  const draw = (level: 'simple' | 'full', battery = USAGE.battery) => {
    const s = open(level, 'appliances');
    s.page.renderUsage(s.homey, { ...USAGE, battery }, []);
    s.page.sheetRun();
    return s;
  };
  const how = () => [
    nl('settings.plan_settings.more'),
    nl('settings.sheet.in_base'),
    false,
  ];

  it.each([
    ['with the battery as a row', USAGE.battery],
    ['without one', undefined],
  ])('the nights and what is on then stay in sight, %s', (_, battery) => {
    const s = draw('simple', battery);
    const base = s.byId('usageBase');
    expect(inSight(s.byId('usageBaseTitle'))).toBe(true);
    const nights = base.querySelectorAll('.use-night');
    expect(nights.map(x => (x.children as FakeEl[]).map(text)[0])).toEqual([
      '204',
      '128',
      '123',
    ]);
    const rows = base.querySelectorAll('.use-row');
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const x of [base.querySelector('.ov-big')!, ...nights, ...rows])
      expect(inSight(x)).toBe(true);
    // How it is measured: one line, also when it is looked at again.
    expect(lines(base)).toEqual([how()]);
    s.page.sheetRun();
    expect(lines(base)).toEqual([how()]);
    const note = base
      .querySelectorAll('p')
      .find(x => text(x).startsWith('Sluipverbruik = '))!;
    expect(inSight(note)).toBe(false);
    // Another night: the bars are drawn anew, the line stays one.
    nights[0]!.fire('click');
    s.page.sheetRun();
    expect(lines(base)).toEqual([how()]);
    expect(text(base)).toContain('nacht van 12-12): 204 W');
  });

  it('Uitgebreid: one part with its number, open, as it was', () => {
    const s = draw('full');
    const part = s.byId('usageBaseTitle').closest('.sh-part')!;
    expect(lines(part.parent!)).toContainEqual([
      nl('settings.usage.base_title'),
      '128 W',
      true,
    ]);
    expect(lines(s.byId('usageBase'))).toEqual([]);
  });
});

describe('the report on the page', () => {
  it('has its own titles: no rule for the titles of a sheet reaches it', () => {
    const style = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
      .map(m => m[1]!)
      .join('')
      .replace(/\/\*[\s\S]*?\*\//g, '');
    expect(style).toContain('.sheet > :is(h2, h3)');
    const reach: string[] = [];
    for (const m of style.matchAll(/([^{}]+)\{([^{}]*!important[^{}]*)\}/g))
      for (const one of m[1]!.split(/,(?![^(]*\))/)) {
        const at = one.trim().replace(/\s+/g, ' ');
        // Any h2 or h3 somewhere in a sheet; not one right under it.
        const is = /^\.sheet (?::is\(([^()]*)\)|(h[23])\b)/.exec(at);
        const names = (is?.[1] ?? is?.[2] ?? '').split(',');
        if (
          names.some(x => /^h[23]$/.test(x.trim())) &&
          !at.includes(':not(.hbm-r *)')
        )
          reach.push(at);
      }
    expect(reach).toEqual([]);
    // Navy, as on paper.
    expect(html).toMatch(/\.hbm-r h2\{[^}]*color:#1b3f7a/);
  });
});

describe('Instellen: Meterkast while the group of the battery is full', () => {
  /** What the list says of it, with what the guard of the group sees. */
  const fuse = (view: object | null): [string, string] => {
    const s = open('simple', 'overview');
    s.settings.emsGroup = { shared: true };
    s.api['GET /group'] = () => ({
      settings: { shared: true, amps: 16, plugs: ['a'] },
      plugs: [{ id: 'a' }],
      view,
    });
    s.page.showTab(s.homey, 'setup');
    const line = s
      .byId('setList')
      .querySelectorAll('.sh-line')
      .find(x => x.id === 'tabbtn-fuse')!
      .querySelector('.sh-line-v')!;
    return [text(line), line.className];
  };
  const reading = { groupW: 3482, limitW: 3680, over: false };
  const cap = { w: 1100, sinceMs: NOW - 22 * 60_000, failed: false };

  it.each([
    // The app does something about it: nothing to do for the user.
    [
      'the app charges slower',
      { reading, cap },
      'Bijna vol: laden begrensd',
      'calm',
    ],
    [
      'it waits',
      { reading, cap: { ...cap, w: 0 } },
      'Vol: laden wacht',
      'calm',
    ],
    // It tries, or in Schaduw it only says so: that stands out.
    [
      'the battery does not listen yet',
      { reading, cap: { ...cap, failed: true } },
      'Vol: begrenzen lukt nog niet',
      'now',
    ],
    [
      'too much, and the app may not act',
      { reading: { ...reading, groupW: 4735 }, cap: null },
      'Nu te vol',
      'now',
    ],
  ])('not green: %s', (_, view, says, tone) => {
    expect(fuse({ ...view, out: null })).toEqual([
      says,
      `sh-line-v sh-${tone}`,
    ]);
  });

  it('it is no thing to do: the line above the list does not count it', () => {
    const { verdict } = openSettings().page.HbmShell as {
      verdict: (t: (k: string) => string, st: object, steps?: null) => string[];
    };
    const t = (k: string): string => nl(`settings.shell.${k}`);
    for (const tone of ['calm', 'now'])
      expect(verdict(t, { view: ['', 'ok'], fuse: ['x', tone] })).toEqual([
        nl('settings.shell.all_set'),
        'ok',
      ]);
  });

  it('green with room on it, and while nothing is measured', () => {
    const green = ['16 A, gedeeld', 'sh-line-v sh-ok'];
    for (const view of [
      { reading, cap: null },
      { reading: { ...reading, groupW: null }, cap: null },
      { reading: null, cap: null },
      null,
    ])
      expect(fuse(view)).toEqual(green);
  });

  it('its fuse is off: that goes first, and it is something to do', () => {
    const out = { atMs: 1, names: ['A'] };
    expect(fuse({ reading, cap, out })).toEqual([
      nl('settings.shell.st_fuse_out'),
      'sh-line-v sh-do',
    ]);
  });
});
