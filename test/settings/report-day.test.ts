import { describe, expect, it } from 'vitest';
import { EVAL_KEY, EVAL_SOURCE } from '../../lib/ems/evaluate-day';
import { addDays } from '../../lib/roles/battery-periods';
import type { ReportData, ReportEval } from '../../lib/report/period';
import { asked, recorded, source, type Day } from '../report-day-world';
import { evalDay } from '../report-rows';
import { fixture1, reportWorld, type Quarter } from '../report-world';
import {
  fakeDoc,
  find,
  fmt,
  load,
  said,
  section,
  texts,
  words,
  type Kid,
  type Lang,
  type Tree,
} from './report-kit';

/**
 * 0.7.7 (M178): what settings/report.js makes of one day: an hour where the
 * other reports have a day, the price with what the battery did, its charge,
 * and a plain sentence for whatever is not known.
 */

const hbm = load();
const nl = texts('nl');
const tree = (d: ReportData, lang: Lang = 'nl', used?: Set<string>): Tree =>
  hbm.tree(d, words(lang, used), fmt(lang), { narrow: true });
const part = (d: ReportData, title: string): Tree =>
  section(tree(d), nl[title]!)!;
/** The full texts of the marks of a drawing, as the mouse shows them. */
const tips = (t: Kid): string[] => find(t, 'title').map(said);

const sunny = (k: number): number => (k >= 40 && k < 64 ? 1000 : 0);
const charge = (k: number): Quarter => ({
  ...fixture1(k),
  soc: k < 24 ? 30 + k : k < 64 ? 55 : Math.max(20, 55 - (k - 63)),
});

/** A recorded day with its evaluation, as the app answers it. */
async function day(
  o: Day & { ev?: Partial<ReportEval> | null; wait?: boolean } = {}
): Promise<ReportData> {
  const x = await recorded({ at: charge, sun: sunny, ...o });
  if (o.ev !== null) {
    x.s.writeContext([
      {
        ts: x.endS + 1200,
        source: EVAL_SOURCE,
        key: EVAL_KEY,
        value: JSON.stringify(evalDay(x.date, 1.8, 2.6, o.ev ?? {})),
      },
    ]);
  }
  return asked(x.s, x.nowS, x.date, o.wait ? null : source(x.s));
}

describe('a whole day', () => {
  it('its name, how much was measured, and no word of more days', async () => {
    const d = await day();
    const text = hbm.toText(tree(d));
    expect(text).toContain('\nDonderdag 10 december 2026\n');
    expect(text).toContain(nl.cover_day_whole);
    expect(text).toContain(
      'Op donderdag 10 december 2026 gebruikte het huis 14,3 kWh.'
    );
    expect(text).not.toMatch(/per dag|In deze periode|Nog weinig dagen|week/);
    expect(text).not.toMatch(/undefined|NaN|\{\w+\}/);
    const heads = find(tree(d), 'h2').map(said);
    expect(heads).toEqual([
      `1${nl.h_short}`,
      `2${nl.h_source}`,
      `3${nl.h_sun}`,
      `4${nl.h_cost}`,
      `5${nl.h_battery}`,
      `6${nl.h_devices}`,
      `7${nl.h_special_d}`,
      `8${nl.h_all}`,
      `9${nl.h_how}`,
    ]);
  });

  it('the costs, and the day with and without the battery', async () => {
    const d = await day();
    const cost = said(part(d, 'h_cost'));
    expect(d.tot.netEur).toBe(1.89);
    expect(cost).toContain('Stroomkosten€ 1,89');
    expect(cost).toContain('laagste € 0,200 (om 00:00)');
    expect(cost).toContain('hoogste € 0,400 (om 16:00)');
    const bat = said(part(d, 'h_battery'));
    expect(bat).toContain('deze dag € 0,80 goedkoper dan zonder accu.');
    expect(bat).toContain(nl.bat_one_day);
    expect(bat).toContain('Zonder accu (berekend)€ 2,60');
    // One day is too short for an efficiency, and for a colour of its own.
    expect(bat).not.toMatch(/Van elke 100 kWh/);
    expect(find(part(d, 'h_battery'), 'svg', 'coin')).toHaveLength(0);
  });

  it('a column for every hour, with its parts for the mouse', async () => {
    const d = await day();
    const use = tips(part(d, 'h_source'));
    expect(use).toContain('17:00–18:00: Uit de accu 0,7 kWh (van 0,9 kWh)');
    expect(use).toContain('17:00–18:00: Van het net 0,2 kWh (van 0,9 kWh)');
    expect(tips(part(d, 'h_sun'))).toContain(
      '12:00–13:00: gemeten 1,50 kWh, verwacht 1,00 kWh'
    );
    expect(tips(part(d, 'h_cost'))).toContain('03:00–04:00: € 0,24');
    // What went back was worth more than what was bought.
    expect(tips(part(d, 'h_cost'))).toContain('12:00–13:00: −€ 0,15');
  });

  it('the price of each quarter, in the colour of the battery', async () => {
    const d = await day();
    const bat = part(d, 'h_battery');
    const said1 = tips(bat);
    expect(said1).toContain('01:00–01:15: € 0,200, accu laadde op (800 W)');
    expect(said1).toContain('17:30–17:45: € 0,400, accu gaf stroom (700 W)');
    expect(said1).toContain('23:45–00:00: € 0,300, accu stond stil');
    expect(said1).toContain('05:45–06:00: 53 %');
    const bars = find(bat, 'rect').filter(r =>
      said(find(r, 'title')[0]).includes('€ 0,')
    );
    const colors = new Set(bars.map(r => r[1].fill));
    expect(colors.size).toBe(3);
    // Not twice: the part of the costs has the sentence only.
    expect(find(part(d, 'h_cost'), 'figure')).toHaveLength(1);
  });

  it('the table: every hour, and the same total', async () => {
    const d = await day();
    const rows = find(part(d, 'h_all'), 'tr').map(r =>
      find(r, 'td').concat(find(r, 'th')).map(said)
    );
    expect(rows).toHaveLength(1 + 24 + 1);
    const text = said(part(d, 'h_all'));
    expect(text).toContain(nl.hour);
    expect(text).toContain('Totaal14,309,00');
    expect(rows[4]!.at(-1)).toBe('03:00–04:00');
    expect(rows[4]!.slice(0, 2)).toEqual(['0,40', '0,00']);
  });

  it('when the devices ran', async () => {
    const d = await day();
    const s = part(d, 'h_devices');
    expect(said(s)).toContain(nl.dev_hours);
    expect(tips(s)).toContain('dishwasher, 16:00–17:00: 0,80 kWh');
    expect(tips(s)).toContain('dishwasher, 15:00–16:00: 0,00 kWh');
  });

  it('beside the seven days before', async () => {
    const w = reportWorld();
    const flat = (grid: number) => () => ({ grid, roof: 0, sock: 0 });
    const first = '2026-12-10';
    for (let i = 0; i < 7; i++) {
      await recorded({ storage: w, date: addDays(first, i), at: flat(500) });
    }
    const x = await recorded({
      storage: w,
      date: addDays(first, 7),
      at: flat(750),
    });
    const d = await asked(x.s, x.nowS, x.date);
    const text = said(part(d, 'h_short'));
    expect(text).toContain('6,0 kWh meer dan gemiddeld in de 7 dagen ervoor');
    expect(text).toContain(
      'Dat is 6,0 kWh meer dan gemiddeld in de 7 dagen ervoor.'
    );
  });

  it('the own use of the battery, unless it makes no sense', async () => {
    const d = await day();
    const own = (ownW: number) =>
      said(part({ ...d, bat: { ...d.bat!, ownW } }, 'h_battery'));
    expect(own(36)).toContain(`${nl.fact_own}36 W`);
    expect(own(-3)).not.toContain(nl.fact_own);
  });

  it('a device name that is long or holds HTML stays text', async () => {
    const evil = `<img src=x onerror=alert(1)>"'&`.repeat(3);
    const d = await day();
    d.day!.dev[0]!.name = evil;
    d.dev[0]!.name = evil;
    const html = hbm.doc(d, words('nl'), fmt('nl'), 'nl');
    expect(html).not.toContain('<img');
    const node = hbm.toDom(tree(d), fakeDoc);
    expect(node.querySelectorAll('img')).toHaveLength(0);
  });

  it.each(['nl', 'en'] as const)('the document (%s)', async lang => {
    const d = await day();
    const html = hbm.doc(d, words(lang), fmt(lang), lang);
    expect(html).toContain(
      lang === 'nl'
        ? '<title>HBM rapport 2026-12-10 dag</title>'
        : '<title>HBM report 2026-12-10 day</title>'
    );
    expect(html).not.toMatch(/<script|href=|src=|url\(|\son\w+=|@import/i);
    expect(html).not.toMatch(/undefined|NaN|\{\w+\}[^}]*<\//);
    expect(html.length).toBeLessThan(300_000);
  });
});

describe('what is not there', () => {
  it('measured for a part: said on top, and gaps in the drawings', async () => {
    const d = await day({
      at: k => (k < 40 ? charge(k) : {}),
      ev: { quarters: 40 },
    });
    const text = hbm.toText(tree(d));
    expect(text).toContain(
      'Deze dag is niet volledig gemeten: 40 van de 96 kwartieren.'
    );
    expect(text).toContain(`${nl.bat_no_compare_d} ${nl.bat_why_quarters}`);
    expect(text).toContain('Niet gemeten: 56 van de 96 kwartieren.');
    expect(text).toMatch(/\n12:00–13:00 \| — \| — \| —/);
    expect(tips(part(d, 'h_source'))).toContain('12:00–13:00: niet gemeten');
    expect(tips(part(d, 'h_battery'))).toContain(
      '12:00–12:15: € 0,250, niet gemeten'
    );
    // Expected against measured would be a whole day against a part.
    expect(text).not.toContain('kWh zon verwacht');
  });

  it('a few quarters gone: the day counts, and says how many', async () => {
    const d = await day({ at: k => (k === 50 ? {} : charge(k)) });
    const text = hbm.toText(tree(d));
    expect(text).toContain('Gemeten: 95 van de 96 kwartieren.');
    expect(text).toMatch(/12:00–13:00 \*/);
    expect(text).toContain(nl.star_hour);
  });

  it('the clock: a day of 23 and one of 25 hours', async () => {
    const at = (): Quarter => ({ grid: 100, roof: 0, sock: 0 });
    const short = await day({ date: '2027-03-28', at, ev: null });
    expect(hbm.toText(tree(short))).toContain('De dag had daarom 23 uur.');
    const long = await day({ date: '2026-10-25', at, ev: null });
    const text = hbm.toText(tree(long));
    expect(text).toContain('De dag had daarom 25 uur, en één uur');
    expect(text).toContain('02:00–03:00 (tweede keer) | 0,10');
    // A quarter ends a quarter later, whatever the clock does then.
    const names = (d: unknown): string => JSON.stringify(tree(d as never));
    expect(names(long)).toContain('02:45–03:00');
    expect(names(long)).toContain('02:00–02:15 (tweede keer)');
    expect(names(long)).not.toContain('02:45–02:00');
    expect(names(short)).not.toContain('01:45–03:00');
  });

  it('no sun: no part about it; only expected: one sentence', async () => {
    const at = (k: number): Quarter => ({ ...charge(k), roof: 0, grid: 400 });
    const none = await day({ at, sun: () => 0 });
    expect(section(tree(none), nl.h_sun!)).toBeUndefined();
    const hoped = await day({ at });
    const s = said(part(hoped, 'h_sun'));
    expect(s).toContain(nl.sun_none);
    expect(s).toContain('Vooraf was 6,0 kWh zon verwacht en er is 0,0 kWh');
    // Panels without a meter: nobody knows what they gave, so nothing is said.
    const { sun: _, ...blind } = hoped.day!;
    expect(
      section(tree({ ...hoped, day: blind } as never), nl.h_sun!)
    ).toBeUndefined();
  });

  it('no prices: one sentence, and the charge of the battery', async () => {
    const d = await day({ price: null, ev: null });
    expect(said(part(d, 'h_cost'))).toBe(`4${nl.h_cost}${nl.cost_none_d}`);
    const bat = said(part(d, 'h_battery'));
    expect(bat).toContain('zonder stroomprijzen is niet te zeggen');
    expect(bat).toContain(nl.bat_soc);
    expect(hbm.toText(tree(d))).toContain(nl.miss_price_d);
  });

  it('a price for a part: said, and that hour says so', async () => {
    const d = await day({ price: k => (k < 48 ? 0.3 : null) });
    const s = part(d, 'h_cost');
    expect(said(s)).toContain(nl.priced_part_d);
    expect(tips(s)).toContain('13:00–14:00: prijs niet bekend');
  });

  it('no plugs, no battery', async () => {
    const d = await day({
      at: () => ({ grid: 400, roof: 0, sock: 0 }),
      ev: null,
    });
    expect(said(part(d, 'h_devices'))).toContain(nl.dev_none);
    const none = { ...d, bat: null, day: { ...d.day!, act: null, soc: null } };
    expect(said(part(none, 'h_battery'))).toContain(nl.bat_none_d);
    // Then the prices stand with the costs.
    expect(said(part(none, 'h_cost'))).toContain(nl.price_quarters);
  });

  it('no hours: said once, with the house and the sun of the day', async () => {
    const wait = await day({ wait: true });
    for (const [d, why] of [
      [wait, nl.src_hours_wait!],
      [
        { ...wait, day: { ...wait.day!, hours: 'other' as const } },
        nl.src_hours_other!,
      ],
    ] as const) {
      const text = hbm.toText(tree(d));
      expect(text.split(why)).toHaveLength(2);
      expect(text).toContain(nl.src_hours_day);
      expect(section(tree(d), nl.h_all!)).toBeUndefined();
      expect(text).toContain('14,3 kWh');
      expect(text).toContain('Stroomkosten | € 1,89');
    }
  });

  it('the hours without their euros: the amount of the day stays', async () => {
    const d = await day();
    const gone = {
      ...d,
      cols: d.cols.map(c => ({ ...c, eur: null, p: null })),
      day: { ...d.day!, eur: false, price: null },
    };
    const text = hbm.toText(tree(gone));
    expect(text).toContain(nl.cost_hours);
    expect(text).toContain(nl.price_gone);
    expect(text).toContain('Stroomkosten | € 1,89');
    const heads = find(part(gone, 'h_all'), 'th').map(said);
    expect(heads.some(h => h.startsWith(nl.col_cost!))).toBe(false);
  });

  it.each([
    ['none', null],
    ['quarters', { quarters: 50 }],
    ['plan', { planned: 10 }],
    ['charge', { measured: null }],
  ] as const)('no comparison (%s): why', async (why, ev) => {
    const d = await day({ ev });
    expect(said(part(d, 'h_battery'))).toContain(nl[`bat_why_${why}`]);
  });
});

describe('the texts of one day', () => {
  it('a second version where one is asked for, and none that is not', async () => {
    const used = new Set<string>();
    const list = [
      await day(),
      await day({ ev: null, price: null, sun: () => 0 }),
      await day({
        at: k => (k < 40 ? charge(k) : {}),
        price: k => k % 2 || null,
      }),
      await day({ ev: { measured: { net: 2.6 } } }),
      await day({ ev: { measured: { net: 3 } } }),
      await day({ price: k => k / 100 - 0.1 }),
    ];
    const two = await day();
    list.push({ ...two, bat: { ...two.bat!, count: 2 } });
    for (const d of list)
      for (const l of ['nl', 'en'] as const) tree(d, l, used);
    const second = Object.keys(nl).filter(k => k.endsWith('_d'));
    expect(second.length).toBeGreaterThan(20);
    for (const k of second) {
      expect(nl[k.slice(0, -2)], k).toBeDefined();
      expect(used.has(k.slice(0, -2)), k).toBe(false);
    }
  });
});
