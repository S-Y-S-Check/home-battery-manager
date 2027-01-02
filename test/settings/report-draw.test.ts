import { describe, expect, it } from 'vitest';
import type { ReportDay } from '../../lib/report/day';
import { addDays } from '../../lib/roles/battery-periods';
import { dayRow, evalDay, FIXTURE_2, madeUpDay } from '../report-rows';
import {
  fakeDoc,
  find,
  fmt,
  load,
  report,
  said,
  section,
  texts,
  words,
  type Kid,
  type Lang,
  type Tree,
} from './report-kit';

/**
 * 0.6.2: what settings/report.js makes of the figures of a period: the
 * sentences, circles and charts, and the special cases (days without
 * measurements, no sun, no prices, no plugs, no battery meter).
 */

const hbm = load();
const nl = texts('nl');
const EVALS = [
  evalDay('2026-12-10', 1.8, 2.6),
  evalDay('2026-12-11', 3.4, 3.3),
];
const week = (days: readonly ReportDay[] = FIXTURE_2, evals = EVALS) =>
  report('2026-W50', days, { evals });
const tree = (d: Parameters<typeof hbm.tree>[0], lang: Lang = 'nl') =>
  hbm.tree(d, words(lang), fmt(lang), { narrow: true });
const doc = (d: Parameters<typeof hbm.tree>[0], lang: Lang = 'nl') =>
  hbm.doc(d, words(lang), fmt(lang), lang);

const days = (from: string, n: number, over: Partial<ReportDay> = {}) =>
  Array.from({ length: n }, (_, k) => ({
    ...madeUpDay(addDays(from, k), k),
    ...over,
  }));
const YEAR = report('2026', days('2026-01-01', 365), {
  evals: days('2026-01-01', 300).map(d => evalDay(d.date, 2, 2.5)),
});
const MONTH = report('2026-11', days('2026-11-01', 30), {
  evals: days('2026-11-01', 28).map(d => evalDay(d.date, 2, 1.5)),
});

describe('the figures of the week', () => {
  const t = tree(week());

  it('the total, the costs and the battery as the app worked them out', () => {
    const tiles = find(section(t, nl.h_short!), 'div', 'tile').map(said);
    expect(tiles).toHaveLength(6);
    expect(tiles[0]).toContain('28,3 kWh');
    expect(tiles[4]).toContain('€ 5,99');
    expect(tiles[5]).toContain('€ 0,70');
    const text = said(section(t, nl.h_short!));
    expect(text).toContain('In week 50 van 2026 gebruikte het huis 28,3 kWh.');
    expect(text).toContain(
      'Naar schatting leverden je eigen zonnepanelen 21 % daarvan'
    );
    expect(said(section(t, nl.h_battery!))).toContain(
      'scheelde de accu € 0,70 over 2 dagen'
    );
  });

  it('the parts of a circle and their table show the same percents', () => {
    const rows = find(section(t, nl.h_source!), 'tr').map(said);
    expect(rows.slice(1)).toEqual([
      'Direct van de zon4,616 %',
      'Uit de accu6,222 %',
      'Van het net17,562 %',
      'Samen28,3100 %',
    ]);
  });

  it('English has English numbers and words', () => {
    const text = said(tree(week(), 'en'));
    expect(text).toContain('In week 50 of 2026 the house used 28.3 kWh.');
    expect(text).toContain('€ 5.99');
    expect(text).not.toMatch(/\d,\d\d? kWh/);
  });

  it('no hours and no calendar in a week; no empty words anywhere', () => {
    expect(section(t, nl.h_when!)).toBeUndefined();
    for (const d of [week(), MONTH, YEAR]) {
      for (const lang of ['nl', 'en'] as const) {
        expect(said(tree(d, lang))).not.toMatch(
          /undefined|NaN|\{\w+\}|\[object|Infinity/
        );
      }
    }
    expect(find(section(tree(YEAR), nl.h_special!), 'figure')).toHaveLength(1);
  });
});

describe('circles and columns', () => {
  it('the slices of a circle go round once', () => {
    const s = hbm.slices([
      { key: 'a', v: 1 },
      { key: 'b', v: 2 },
      { key: 'c', v: 0.0001 },
    ]);
    expect(s[0]!.from).toBe(0);
    expect(s.reduce((n, x) => n + x.to - x.from, 0)).toBeCloseTo(360, 9);
    expect(s[1]!.from).toBe(s[0]!.to);
    // And so they are drawn: each begins where the one before ends.
    const drawn = find(tree(MONTH), 'svg', 'donut').map(g =>
      find(g, 'path', 'slice').map(p => {
        const d = String(p[1].d);
        return {
          from: /^M([\d.]+ [\d.]+)/.exec(d)![1],
          to: /^M.*?A96 96 0 [01] 1 ([\d.]+ [\d.]+)/.exec(d)![1],
        };
      })
    );
    expect(drawn).toHaveLength(3);
    for (const ring of drawn) {
      expect(ring[0]!.from).toBe('100 4');
      expect(ring.at(-1)!.to).toBe('100 4');
      ring.slice(1).forEach((x, i) => expect(x.from).toBe(ring[i]!.to));
    }
  });

  it('one source is a sentence, not a circle', () => {
    const only = dayRow('2026-12-10', { fl: [0, 0, 0, 0, 0, 5, 0], gi: 5 });
    const d = week([only], []);
    const s = section(tree(d), nl.h_source!);
    expect(find(s, 'svg', 'donut')).toHaveLength(0);
    expect(said(s)).toContain('kwam uit één bron: het net.');
    // Nothing about a circle that is not there, nor about a battery.
    expect(said(s)).not.toContain(nl.src_about);
    expect(said(s)).not.toContain(nl.src_stored);
    expect(said(section(tree(d, 'en'), texts('en').h_source!))).toContain(
      'came from one source: the grid.'
    );
    const sun = dayRow('2026-12-10', { fl: [2, 0, 0, 1, 0, 5, 0], gi: 5 });
    const w = tree(week([sun], []));
    expect(said(section(w, nl.h_sun!))).toContain('naar één plek: het huis.');
    expect(said(section(w, nl.h_source!))).toContain(nl.src_about);
  });

  it('the sun used is what the circle leaves for the grid', () => {
    const d = report(
      '2026-11',
      days('2026-11-01', 30, {
        fl: [4.03, 2.33, 3.64, 0, 0, 1, 0],
        gi: 1,
        go: 3.64,
      })
    );
    const s = section(tree(d), nl.h_sun!);
    const shares = find(s, 'tr')
      .slice(1, 4)
      .map(r => said(find(r, 'td').at(-1)));
    expect(shares).toEqual(['40 %', '23 %', '37 %']);
    expect(said(s)).toContain('63 % van de zonnestroom is zelf gebruikt');
  });

  it('a day without measurements leaves a gap that says so', () => {
    const gone = dayRow('2026-12-11', { q: 0 });
    const d = week([FIXTURE_2[0]!, gone, FIXTURE_2[2]!], []);
    const chart = find(section(tree(d), nl.h_source!), 'svg').at(-1)!;
    const tips = find(chart, 'title').map(said);
    expect(tips).toContain('vrijdag 11 december: niet gemeten');
    expect(tips.filter(x => x.startsWith('vrijdag 11 december'))).toHaveLength(
      1
    );
    // Nothing with a colour stands there.
    const empty = find(chart, 'rect').find(r =>
      said(r).startsWith('vrijdag 11 december')
    )!;
    expect(empty[1]['fill-opacity']).toBe(0);
    // In the table: a dash, never 0.
    const row = find(section(tree(d), nl.h_all!), 'tr').map(said);
    expect(row.find(x => x.startsWith('vr 11 dec'))).toMatch(
      /^vr 11 dec—————————?$/
    );
  });

  it('every bar and cell has its full value for the mouse', () => {
    for (const cell of [
      ...find(section(tree(YEAR), nl.h_special!), 'rect').filter(
        r => r[1].rx === 1.5
      ),
      ...find(section(tree(MONTH), nl.h_source!), 'path'),
    ]) {
      expect(said(find(cell, 'title')[0])).not.toBe('');
    }
  });

  it('costs below zero hang under the line', () => {
    const d = week(
      [
        dayRow('2026-12-10', {
          fl: [0, 0, 9, 0, 0, 1, 0],
          eur: [0.3, 2],
          eq: 96,
        }),
        dayRow('2026-12-11', {
          fl: [1, 0, 0, 0, 0, 1, 0],
          eur: [0.3, 0],
          eq: 96,
        }),
      ],
      []
    );
    const caps = find(section(tree(d), nl.h_cost!), 'text').map(said);
    expect(caps).toContain('−1,70');
    expect(said(section(tree(d), nl.h_cost!))).toContain('−€ 2,00');
  });
});

describe('what is missing', () => {
  it('few whole days: a first impression', () => {
    expect(said(tree(week()))).toContain(nl.few);
    expect(said(tree(MONTH))).not.toContain(nl.few);
  });

  it('0.6.9: a whole month, but two days to compare: said at the battery', () => {
    const battery = (n: number): string => {
      const evals = days('2026-11-01', n).map(d => evalDay(d.date, 2, 3));
      const d = report('2026-11', days('2026-11-01', 30), { evals });
      return said(section(tree(d), nl.h_battery!));
    };
    expect(battery(2)).toContain('scheelde de accu € 2,00 over 2 dagen');
    expect(battery(2)).toContain(nl.few);
    expect(battery(3)).not.toContain(nl.few);
    // Few days in all: the warning at the top is enough.
    expect(said(section(tree(week()), nl.h_battery!))).not.toContain(nl.few);
  });

  it('no sun: that section is left out and the numbers go on', () => {
    const d = report(
      '2026-11',
      days('2026-11-01', 30, { fl: [0, 0, 0, 2, 0, 8, 3], gi: 11, go: 0 })
    );
    expect(section(tree(d), nl.h_sun!)).toBeUndefined();
    const titles = find(tree(d), 'h2').map(said);
    expect(titles.map(x => parseInt(x, 10))).toEqual(
      titles.map((_, i) => i + 1)
    );
  });

  it('no price at all: costs and battery are one sentence each', () => {
    const d = report(
      '2026-11',
      days('2026-11-01', 30, { eur: null, p: null, eq: 0, ek: 0 })
    );
    expect(d.price).toBeNull();
    for (const title of [nl.h_cost!, nl.h_battery!]) {
      const s = section(tree(d), title)!;
      expect(s).toHaveLength(4);
      expect(s[3]![0]).toBe('p');
    }
    // No euros anywhere but in the words of the device table.
    expect(said(section(tree(d), nl.h_all!))).not.toContain(nl.col_cost);
  });

  it('some days without a price: how many do count', () => {
    const list = days('2026-11-01', 30);
    list[4] = { ...list[4]!, eur: null, p: null, eq: 0, ek: 0 };
    const t = tree(report('2026-11', list));
    expect(said(section(t, nl.h_cost!))).toContain('Van 29 van de 30 dagen');
    expect(said(section(t, nl.h_how!))).toContain(
      'Wel gemeten, geen prijs (1 dag): 5 nov.'
    );
  });

  it('prices of two days: every amount says so', () => {
    const list = days('2026-12-01', 31, { q: 96, eq: 96 }).map((d, k) => ({
      ...d,
      fl: [0, 0, 0, 0, 0, 10, 0] as ReportDay['fl'],
      gi: 10,
      go: 0,
      ek: k < 2 ? 10 : 0,
      ...(k < 2 ? { eur: [2.5, 0] as [number, number] } : { eur: null }),
      ...(k < 2 ? {} : { p: null, eq: 0 }),
    }));
    const t = tree(report('2026-12', list));
    const tile = find(section(t, nl.h_short!), 'div', 'tile').map(said)[4]!;
    expect(tile).toContain('€ 5,00');
    expect(tile).toContain('over 2 van de 31 dagen');
    const s = said(section(t, nl.h_cost!));
    // No 310 kWh beside the euros of 20 kWh.
    expect(s).not.toContain('310');
    expect(s).toContain('over 2 dagen met een bekende prijs');
    expect(s).not.toContain('hele periode');
  });

  it('a price for part of the quarters: said, and no kWh beside it', () => {
    const list = days('2026-12-01', 31, { q: 96, eq: 24, ek: 2.5 });
    const t = tree(report('2026-12', list));
    const s = section(t, nl.h_cost!);
    expect(said(s)).toContain('Op 31 dagen is maar van een deel');
    const heads = (x: Kid) => find(find(x, 'thead')[0], 'th').map(said);
    expect(heads(s)).toEqual([nl.cost_table, 'euro']);
    expect(said(section(t, nl.h_short!))).toContain(nl.tile_priced_part);
    expect(said(section(t, nl.h_how!))).toContain('Op 31 dagen is maar');
    // With every price: the kWh, and the whole period.
    const all = tree(
      report('2026-12', days('2026-12-01', 31, { q: 96, eq: 96 }))
    );
    expect(heads(section(all, nl.h_cost!))).toEqual([
      nl.cost_table,
      'kWh',
      'euro',
    ]);
    expect(said(section(all, nl.h_cost!))).toContain('over de hele periode');
    expect(said(section(all, nl.h_short!))).not.toContain('van de 31');
    // A period that still runs is not whole.
    const runs = report('2026-12', list.slice(0, 5), { last: '2026-12-05' });
    expect(said(section(tree(runs), nl.h_cost!))).not.toContain('hele periode');
  });

  it('net metering is told of only with days of before its end in it', () => {
    const cost = (key: string, from: string, n: number): string =>
      said(section(tree(report(key, days(from, n))), nl.h_cost!));
    const line = 'Tot en met 31 december 2026 telt teruggeleverde stroom';
    expect(cost('2026-12', '2026-12-01', 31)).toContain(line);
    // The week over New Year has days of both.
    expect(cost('2026-W53', '2026-12-28', 7)).toContain(line);
    expect(cost('2027-01', '2027-01-01', 31)).not.toContain('salderen');
  });

  it('an evaluated day without prices in the rows: the comparison stays', () => {
    const bare = { eur: null, p: null, eq: 0, ek: 0 };
    const evals = days('2026-11-01', 3).map(d => evalDay(d.date, 2, 3));
    for (const b of [null, undefined]) {
      const list = days('2026-11-01', 30, {
        ...bare,
        ...(b === null ? { b } : {}),
      });
      const s = said(
        section(tree(report('2026-11', list, { evals })), nl.h_battery!)
      );
      expect(s).toContain('scheelde de accu € 3,00 over 3 dagen');
      expect(s).not.toContain('zonder stroomprijzen');
    }
  });

  it('the three amounts of the comparison are in a table and in the text', () => {
    const t = tree(week());
    const rows = find(section(t, nl.h_battery!), 'tr').map(said);
    expect(rows).toEqual([
      'Stroomkosteneuro',
      `${nl.bar_none}€ 5,90`,
      `${nl.bar_self}€ 5,00`,
      `${nl.bar_real}€ 5,20`,
    ]);
    expect(hbm.toText(t)).toContain(`${nl.bar_real} | € 5,20`);
  });

  it('an efficiency of 100 % or more is not shown', () => {
    const d = week();
    for (const effPct of [100, 104]) {
      const s = said(
        section(tree({ ...d, bat: { ...d.bat!, effPct } }), nl.h_battery!)
      );
      expect(s).toContain(nl.bat_eff_odd);
      expect(s).not.toContain('Rendement1');
      expect(s).not.toContain('Van elke 100 kWh');
    }
    expect(said(section(tree(d), nl.h_battery!))).toContain('Rendement83 %');
  });

  it('partly measured days are not "complete"', () => {
    const list = days('2026-10-19', 7, { q: 96, eq: 96 });
    const evals = list.map(d => evalDay(d.date, 1, 2));
    const how = (l: readonly ReportDay[]) =>
      said(section(tree(report('2026-W43', l, { evals })), nl.h_how!));
    expect(how(list)).toContain(nl.miss_none);
    list[6] = { ...list[6]!, q: 91, of: 100, eq: 91 };
    expect(how(list)).not.toContain(nl.miss_none);
    expect(how(list)).toContain('Voor een deel gemeten: 1 dag.');
  });

  it('a battery without its own meter: no efficiency, no own use', () => {
    const d = report('2026-11', days('2026-11-01', 30, { bm: 0, nb: 2 }));
    const s = said(section(tree(d), nl.h_battery!));
    expect(s).toContain(nl.bat_no_meter);
    expect(s).toContain("Er zijn 2 accu's");
    expect(s).not.toContain(nl.fact_eff);
    expect(s).not.toContain(nl.fact_own);
  });

  it('no battery: one sentence', () => {
    const d = report('2026-11', days('2026-11-01', 30, { b: null }));
    expect(said(section(tree(d), nl.h_battery!))).toContain(nl.bat_none);
  });

  it('no plugs: where to choose them', () => {
    const d = report('2026-11', days('2026-11-01', 30, { u: [] }));
    const s = section(tree(d), nl.h_devices!)!;
    expect(said(s)).toContain(nl.dev_none);
    expect(find(s, 'svg')).toHaveLength(0);
  });

  it('plugs above the house: the table with a warning, no circle', () => {
    const d = report(
      '2026-11',
      days('2026-11-01', 30, { u: [[1, 'Heater', 90, 9]] })
    );
    const s = section(tree(d), nl.h_devices!)!;
    expect(said(s)).toContain(nl.dev_over);
    expect(find(s, 'svg', 'donut')).toHaveLength(0);
    expect(said(s)).toContain('Heater');
    expect(said(s)).not.toMatch(/\d %/);
  });

  it('a running period says up to when', () => {
    const d = report('2026-12', FIXTURE_2, { last: '2026-12-14' });
    expect(said(tree(d))).toContain('tot en met 14 december 2026.');
  });

  it('missing days: in a row together, and how many more', () => {
    const d = report('2026-11', [dayRow('2026-11-07'), dayRow('2026-11-10')]);
    expect(said(section(tree(d), nl.h_how!))).toContain(
      'Niets gemeten (28 dagen): 1 t/m 6 nov, 8 t/m 9 nov, 11 t/m 30 nov.'
    );
    const y = report('2026', [dayRow('2026-12-31')]);
    expect(said(section(tree(y), nl.h_how!))).toContain(
      '1 t/m 31 jan en nog 333.'
    );
  });

  it('the period before: per day, with its name (over the new year too)', () => {
    const prev = { ...MONTH.tot, housePerDay: 1, netPerDay: 1 };
    const m = report('2026-01', days('2026-01-01', 31), {
      prev,
      lastYear: prev,
    });
    const s = said(section(tree(m), nl.h_short!));
    expect(s).toMatch(/per dag [\d,]+ kWh meer dan in december 2025/);
    expect(s).toMatch(/per dag meer dan in januari 2025/);
    const w = report('2026-W01', days('2025-12-29', 7), { prev });
    expect(said(tree(w))).toContain('dan in week 52 van 2025');
    const w1 = report('2027-W01', days('2027-01-04', 7), { prev });
    expect(said(tree(w1))).toContain('dan in week 53 van 2026');
  });
});

describe('0.6.3: weeks from Sunday', () => {
  const NAMES = nl.days!.split(','); // Monday first
  const order = (weekStart: 0 | 1): string[] =>
    weekStart === 0 ? [NAMES[6]!, ...NAMES.slice(0, 6)] : NAMES;
  /** The cells of a drawing: day of the week, x and y (from its title). */
  // The document holds each drawing twice: narrow (a year in two halves), wide.
  const drawing = (t: Kid, name: string): Tree =>
    find(t, 'svg')
      .filter(x => x[1]['aria-label'] === name)
      .at(-1)!;
  const cells = (t: Kid, name: string) =>
    find(drawing(t, name), 'rect').map(x => ({
      day: said(x).split(' ')[0]!,
      said: said(x),
      x: Number(x[1].x),
      y: Number(x[1].y),
    }));
  const rows = (list: Array<{ day: string; y: number }>): string[][] => {
    const at = new Map<number, Set<string>>();
    for (const c of list) {
      const y = Math.round(c.y);
      at.set(y, (at.get(y) ?? new Set()).add(c.day));
    }
    return [...at].sort((a, b) => a[0] - b[0]).map(([, d]) => [...d]);
  };

  it.each([0, 1] as const)('the hours per weekday (%i)', weekStart => {
    const monday = report('2026-11', days('2026-11-01', 30));
    const d = report('2026-11', days('2026-11-01', 30), { weekStart });
    const list = cells(tree(d), nl.hours_heat!);
    expect(list).toHaveLength(7 * 24);
    expect(rows(list)).toEqual(order(weekStart).map(x => [x]));
    // Only the order differs: the same words and numbers.
    const words = (l: typeof list) => l.map(c => c.said).sort();
    expect(words(list)).toEqual(words(cells(tree(monday), nl.hours_heat!)));
  });

  it.each([0, 1] as const)('the calendar of a year (%i)', weekStart => {
    const d = report('2026', days('2026-01-01', 365), { weekStart });
    const wide = hbm.tree(d, words('nl'), fmt('nl'), { narrow: false });
    const list = cells(wide, nl.cal_title!);
    expect(list).toHaveLength(365);
    expect(rows(list)).toEqual(order(weekStart).map(x => [x]));
    // A new column on the first day of each week, never in between.
    list.slice(1).forEach((c, i) => {
      expect(c.x > list[i]!.x + 1e-6).toBe(c.day === order(weekStart)[0]);
    });
    // The names beside it: every second row, from the first.
    const short = nl.days_short!.split(',');
    const names = find(drawing(wide, nl.cal_title!), 'text')
      .map(said)
      .filter(x => short.includes(x));
    expect(names).toEqual(
      [0, 2, 4, 6].map(k => short[NAMES.indexOf(order(weekStart)[k]!)])
    );
  });

  it('a week: its name, the week before, and how weeks are counted', () => {
    const prev = { ...MONTH.tot, housePerDay: 1, netPerDay: 1 };
    const d = report('2026-S51', days('2026-12-13', 7), { prev });
    const s = said(tree(d));
    expect(s).toContain('Week 51 van 2026');
    expect(s).toContain('dan in week 50 van 2026');
    expect(s).toContain('Een week loopt van zondag tot en met zaterdag.');
    expect(said(tree(week()))).toContain(
      'Een week loopt van maandag tot en met zondag.'
    );
    for (const [key, from, before] of [
      ['2027-S01', '2027-01-03', 'week 53 van 2026'],
      ['2026-S01', '2025-12-28', 'week 52 van 2025'],
    ] as const) {
      const w = report(key, days(from, 7), { prev });
      expect(said(tree(w))).toContain(`dan in ${before}`);
    }
    // In the name of the file the days instead of the letter S.
    expect(hbm.title(d, words('nl'))).toBe('HBM rapport 2026-W51 zo-za week');
    expect(hbm.title(d, words('en'))).toBe('HBM report 2026-W51 Sun-Sat week');
    expect(doc(d)).not.toContain('2026-S51');
  });
});

describe('the document', () => {
  const EVIL = `<img src=x onerror=alert(1)>"'&`;

  it.each(['nl', 'en'] as const)('stands on its own (%s)', lang => {
    for (const d of [week(), MONTH, YEAR]) {
      const html = doc(d, lang);
      expect(html.startsWith('<!DOCTYPE html>')).toBe(true);
      expect(html).toContain(`<html lang="${lang}">`);
      expect(html).toContain(
        `content="default-src 'none'; style-src 'unsafe-inline'"`
      );
      expect(html).not.toMatch(/<script|href=|src=|url\(|\son\w+=|@import/i);
      expect(html).not.toMatch(/\{\w+\}[^}]*<\//);
      // Every tag that opens closes.
      const open: string[] = [];
      for (const [, end, tag] of html
        .slice(html.indexOf('<body>'), html.indexOf('</html>'))
        .matchAll(/<(\/?)([a-z][a-z0-9]*)[^>]*>/gi)) {
        if (end) expect(open.pop()).toBe(tag);
        else open.push(tag!);
      }
      expect(open).toEqual([]);
    }
  });

  it('a year is well under 1.5 MB', () => {
    expect(doc(YEAR).length).toBeLessThan(1_500_000);
  });

  it('its title names the file: no dots or slashes', () => {
    expect(hbm.title(MONTH, words('nl'))).toBe('HBM rapport 2026-11 maand');
    expect(hbm.title(week(), words('en'))).toBe('HBM report 2026-W50 week');
    expect(doc(YEAR)).toContain('<title>HBM rapport 2026 jaar</title>');
  });

  it('a device name stays text, in the document and on the page', () => {
    const d = week([
      { ...FIXTURE_2[0]!, u: [[1, EVIL, 2.4, 0.69]] },
      ...FIXTURE_2.slice(1),
    ]);
    // The rows of the other days carry the last name: the same one here.
    d.dev[0]!.name = EVIL;
    const html = doc(d);
    expect(html).not.toContain('<img');
    expect(html).toContain(
      '&lt;img src=x onerror=alert(1)&gt;&quot;&#39;&amp;'
    );
    const node = hbm.toDom(tree(d), fakeDoc);
    expect(node.querySelectorAll('img')).toHaveLength(0);
    expect(node.textContent).toContain(EVIL);
  });

  it('styles: every selector under .hbm-r', () => {
    const plain = hbm.css.replace(/@media[^{]*\{/g, '').replace(/\}\}/g, '}');
    const selectors = plain
      .split('}')
      .map(x => x.split('{')[0]!.trim())
      .filter(Boolean)
      .flatMap(x => x.split(/,(?![^(]*\))/));
    expect(selectors.length).toBeGreaterThan(50);
    for (const s of selectors) expect(s).toMatch(/^\.hbm-r\b/);
  });

  it('nothing but the listed tags and attributes', () => {
    for (const evil of [
      ['a', {}, 'x'],
      ['script', {}, 'x'],
      ['p', { onclick: 'x' }, 'x'],
      ['p', { style: 'x' }, 'x'],
    ] as Kid[]) {
      expect(() => hbm.toHtml(evil)).toThrow('not allowed');
      expect(() => hbm.toDom(evil, fakeDoc)).toThrow('not allowed');
      // On the page: left out, no error.
      const mild = load(false);
      expect(mild.toHtml(evil)).toMatch(/^(<p>x<\/p>)?$/);
      expect(() => mild.toDom(evil, fakeDoc)).not.toThrow();
    }
  });

  it('as plain text: the sentences and tables, no tags', () => {
    const text = hbm.toText(tree(MONTH));
    expect(text).toContain(`1. ${nl.h_short}`);
    expect(text).toMatch(/Direct van de zon \| [\d,]+ \| \d+ %/);
    expect(text).toContain(nl.how_made);
    expect(text).not.toMatch(/<\w|\u00a0|undefined/);
  });
});

describe('no odd words or empty columns', () => {
  it('a period with many days without measurements says so at the top', () => {
    const late = report('2025', days('2025-10-01', 92));
    expect(said(tree(late))).toContain(
      'Van 273 dagen zijn er geen metingen. Alle totalen gaan alleen over de 92 dagen'
    );
    expect(said(tree(MONTH))).not.toContain('zijn er geen metingen');
    const whole = report('2026-11', days('2026-11-01', 30, { q: 96, of: 96 }));
    expect(said(tree(whole))).toContain('Gemeten: alle 30 dagen volledig.');
  });

  it('grid power for the battery explains the higher total', () => {
    // Fixture 2: 25.3 kWh from the grid, 17.5 to the house, 7.8 stored.
    const s = said(section(tree(week()), nl.h_source!));
    expect(s).toContain('Er ging 7,8 kWh van het net in de accu.');
    const own = dayRow('2026-12-10', { fl: [2, 3, 0, 2, 0, 5, 0], gi: 5 });
    expect(said(section(tree(week([own], [])), nl.h_source!))).not.toContain(
      'Er ging '
    );
  });

  it('without solar panels: not a word about them but the 0', () => {
    const list = days('2026-11-01', 30, { fl: [0, 0, 0, 2, 0, 8, 3], gi: 11 });
    const t = tree(report('2026-11', list));
    const s = said(section(t, nl.h_source!));
    expect(s).toContain(nl.src_stored_grid);
    expect(s).toContain(nl.src_charge_grid);
    expect(s).not.toMatch(/zonnestroom|van de zon/);
    expect(find(section(t, nl.h_source!), 'span', 'key')).toHaveLength(2);
    const heads = find(section(t, nl.h_all!), 'th').map(said);
    expect(heads.some(x => x.startsWith(nl.col_sun!))).toBe(false);
  });

  it('no euros of devices without a price', () => {
    const u: ReportDay['u'] = [[1, 'Fridge', 2, null]];
    const d = report('2026-11', days('2026-11-01', 30, { eur: null, u }));
    const s = section(tree(d), nl.h_devices!)!;
    expect(find(s, 'th').map(said)).not.toContain('euro');
    expect(said(s)).not.toContain(nl.dev_eur);
  });

  it('days the battery made no difference are counted too', () => {
    const e = [...EVALS, evalDay('2026-12-12', 2, 2)];
    const s = said(section(tree(week(FIXTURE_2, e)), nl.h_battery!));
    expect(s).toContain('goedkoper, op 1 dag duurder.');
    expect(s).toContain('Op 1 dag maakte het geen verschil.');
  });
});

describe('the texts', () => {
  it('the same keys and the same places to fill in, in both languages', () => {
    const en = texts('en');
    expect(Object.keys(en)).toEqual(Object.keys(nl));
    const holes = (s: string) => [...s.matchAll(/\{\w+\}/g)].map(m => m[0]);
    for (const k of Object.keys(nl)) {
      expect(holes(en[k]!).sort(), k).toEqual(holes(nl[k]!).sort());
    }
    for (const t of [nl, en]) {
      expect(t.months!.split(',')).toHaveLength(12);
      expect(t.months_short!.split(',')).toHaveLength(12);
      expect(t.days!.split(',')).toHaveLength(7);
      expect(t.days_short!.split(',')).toHaveLength(7);
    }
  });
});
