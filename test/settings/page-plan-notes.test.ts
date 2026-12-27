import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.4 (idea 8, Dagkaart met aantekeningen): the plan says at most two things
 * above its drawing, in a strip of their own: the charge with its use
 * (brackets, an arrow, the sum per kWh) and a hold that keeps the charge for
 * dearer hours. The price bars in the five colours of the coin by their place
 * in the day. And the card "Gisteren". 0.7.2: in the drawing of tab Vandaag
 * (how the words find their place: today.test.ts).
 */

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const WJ = String.fromCharCode(8288);
const read = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-').split(WJ).join('');
const Q = 900_000;
/** Friday 18-12-2026 (and the days around it) at a local time. */
const at = (h: number, m = 0, day = 18): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(14, 11);

/** A day of prices: 0,20 at midnight rising to 0,39 (wide) or flat. */
function day(d: number, flat = false) {
  const q = Array.from({ length: 96 }, (_, i) =>
    flat ? 0.3 + (i % 2) / 100 : 0.2 + i * 0.002
  );
  return {
    date: `2026-12-${d}`,
    start: at(0, 0, d),
    q,
    avg: 0.3,
    min: Math.min(...q),
    max: Math.max(...q),
  };
}

/** The plan from 14:00 today to tomorrow 24:00, hold first. */
function rows() {
  const out = [];
  for (let t = at(14); t < at(0, 0, 20); t += Q) {
    out.push({ t, a: t < at(15, 45) ? 'HOLD' : 'SELF', soc: 37, p: 0.3 });
  }
  return out;
}

/** The notes as the app sends them (reasons.ts planNotes). */
const TRADE = {
  charge: { from: at(6, 0, 19), to: at(7, 0, 19), price: 0.235 },
  use: { from: at(17, 0, 19), to: at(21, 0, 19), price: 0.328 },
  lossCt: 4.81,
  cheapest: true,
};
const HOLD = {
  from: at(14),
  to: at(15, 45),
  socPct: 37,
  dear: { from: at(16, 15), to: at(18), price: 0.357 },
};

function shadow(notes: unknown, flat = false) {
  return {
    status: {
      lastRunAt: NOW - 60_000,
      last: { a0: 'HOLD', soc0: 37, soc: 37, res: 0, min: 10 },
      plan: { rows: rows() },
      prices: { intervalMin: 15, days: [day(18, flat), day(19, flat)] },
      planNotes: notes,
    },
  };
}

/** An SVG element has its class as an attribute. */
const byClass = (box: FakeEl, cls: string): FakeEl[] =>
  box
    .all()
    .filter(x => (x.getAttribute('class') ?? '').split(' ').includes(cls));
/** The day as tab Vandaag draws it: 'today', 'tomorrow' or 'both'. */
function drawn(r: unknown, which = 'today', w = 343): FakeEl {
  const s = openSettings({ nowMs: NOW });
  s.page.tdDay = which;
  const box = s.page.document.createElement('div') as FakeEl;
  s.page.tdShape(s.homey, r, box, w);
  return box;
}
const texts = (box: FakeEl): string[] =>
  box.querySelectorAll('text').map(x => read(x.textContent));
const high = (box: FakeEl): number =>
  Number(box.querySelector('svg')!.getAttribute('viewBox')!.split(' ')[3]);

describe('tab Vandaag: the notes above the drawing', () => {
  const BOTH = { trade: TRADE, hold: HOLD };
  const bare = high(drawn(shadow(null), 'both'));

  it('the sketch of 18-12: hold, charge, use, the sum per kWh', () => {
    const box = drawn(shadow(BOTH), 'both');
    const words = texts(box);
    for (const x of [
      '€ 0,235 laden',
      '€ 0,328 gebruiken',
      '9,3 ct verschil − 4,8 ct verlies = 4,5 ct per kWh',
      '37 % bewaren: vanaf 16:15 kost stroom € 0,357',
    ])
      expect(words).toContain(x);
    // A bracket for the hold, the charge and the use, in their colours.
    const hooks = byClass(box, 'td-hook').map(x => x.getAttribute('class'));
    expect(hooks[0]).toBe('td-hook td-e-in');
    expect(hooks).toContain('td-hook td-e-out');
    expect(hooks.at(-1)).toBe('td-hook td-e-keep');
    expect(byClass(box, 'td-arrow')).toHaveLength(1);
    // In a strip of its own: never over the band or the bars.
    const band = Number(byClass(box, 'td-frame')[0]!.getAttribute('y'));
    const strip = byClass(box, 'td-why')[0]!;
    for (const p of strip.querySelectorAll('path'))
      for (const m of p
        .getAttribute('d')!
        .matchAll(/V([\d.]+)|[ML][\d.]+ ([\d.]+)/g))
        expect(Number(m[1] ?? m[2])).toBeLessThan(band);
    expect(high(box) - bare).toBeLessThanOrEqual(48);
    // Read out too.
    expect(read(box.querySelector('#tdStory')!.textContent)).toContain(
      '9,3 ct verschil − 4,8 ct verlies = 4,5 ct per kWh'
    );
  });

  it('only what is in sight: tomorrow the charge and its use, today the hold', () => {
    const tomorrow = texts(drawn(shadow(BOTH), 'tomorrow'));
    expect(tomorrow).toContain('€ 0,235 laden');
    expect(tomorrow.join()).not.toContain('bewaren:');
    const today = drawn(shadow(BOTH));
    expect(texts(today)).toContain(
      '37 % bewaren: vanaf 16:15 kost stroom € 0,357'
    );
    expect(texts(today).join()).not.toContain('laden');
    expect(byClass(today, 'td-arrow')).toHaveLength(0);
    // One row of words and its bracket.
    expect(high(today) - high(drawn(shadow(null)))).toBeLessThanOrEqual(21);
  });

  it('nothing to note: the drawing as without', () => {
    for (const notes of [
      undefined,
      null,
      { trade: null, hold: null },
      // Out of sight: before now and after its end.
      {
        trade: {
          ...TRADE,
          charge: { ...TRADE.charge, from: at(1, 0, 21), to: at(2, 0, 21) },
        },
        hold: { ...HOLD, from: at(8), to: at(9) },
      },
      // Garbage.
      { trade: { charge: {}, use: null }, hold: { from: 'x' } },
      { trade: 'x', hold: 7 },
    ]) {
      const box = drawn(shadow(notes), 'both');
      expect(high(box)).toBe(bare);
      expect(byClass(box, 'td-why')).toHaveLength(0);
    }
  });

  // 0.6.9 (owner, 23-12, on a tablet): the line of a tap ran through the notes
  // and ended above the bars, because only the chart had moved down.
  it('the line of a tap: from the band to the foot, clear of the notes', () => {
    for (const notes of [null, BOTH]) {
      const box = drawn(shadow(notes), 'both');
      const frame = byClass(box, 'td-frame')[0]!;
      const top = Number(frame.getAttribute('y'));
      const foot = top + Number(frame.getAttribute('height'));
      for (const f of box.querySelector('svg')!.listeners.keydown!)
        f({ key: 'ArrowRight', preventDefault() {} } as never);
      const mark = byClass(box, 'td-mark')[0]!;
      expect(mark.getAttribute('display')).toBe('inline');
      const line = mark.querySelector('line')!;
      expect(Number(line.getAttribute('y1'))).toBeGreaterThanOrEqual(top - 2);
      expect(Number(line.getAttribute('y1'))).toBeLessThanOrEqual(top);
      expect(Number(line.getAttribute('y2'))).toBe(foot);
    }
  });
});

describe('the price bars in five colours, within the day', () => {
  const COIN = ['#17663e', '#38a169', '#8c96a5', '#e07b00', '#c62828'];
  const bars = (box: FakeEl): FakeEl[] =>
    byClass(box, 'td-bars')[0]!.querySelectorAll('rect');

  it('from the cheapest fifth of the day to the dearest', () => {
    const box = drawn(shadow(null), 'both');
    const fills = bars(box).map(x => x.getAttribute('fill'));
    expect(new Set(fills)).toEqual(new Set(COIN));
    // Tomorrow 00:00 is the cheapest of its day, 23:45 the dearest; today
    // from 14:00 (place 57 of 96: the middle fifth) the dearer part.
    expect(bars(box)[0]!.getAttribute('class')).toBe('ds-pq ds-pq3');
    expect(fills[40]).toBe('#17663e');
    expect(fills.at(-1)).toBe('#c62828');
  });

  it('the legend: five blocks and "binnen de dag"', () => {
    const lg = drawn(shadow(null)).querySelector('.td-legend')!;
    const blocks = lg
      .all()
      .filter(x => /\bds-pqs\b/.test(x.className))
      .map(x => x.className);
    expect(blocks).toEqual([1, 2, 3, 4, 5].map(k => `ov-sw ds-pqs ds-pq${k}`));
    expect(read(lg.textContent)).toContain(
      'prijs: goedkoop → duur, binnen de dag'
    );
  });

  it('a flat day stays grey, with its own words in the legend', () => {
    const box = drawn(shadow(null, true));
    expect(new Set(bars(box).map(x => x.getAttribute('fill')))).toEqual(
      new Set(['#b9c3cf'])
    );
    const lg = box.querySelector('.td-legend')!;
    expect(lg.all().filter(x => /\bds-pqs\b/.test(x.className))).toEqual([]);
    expect(read(lg.textContent)).toContain(
      nl('settings.overview.lg_price_flat')
    );
  });

  it('dark theme: every coin colour has its own rule', () => {
    const html = readFileSync('settings/index.html', 'utf8');
    for (const k of [1, 2, 3, 4, 5]) {
      expect(html).toMatch(
        new RegExp(`svg rect\\.ds-pq${k},\\s*\\.ds-pqs\\.ds-pq${k} \\{`)
      );
    }
  });
});

describe('tab Plan: the card “Gisteren”', () => {
  const s0 = (h: number, m = 0): number => at(h, m, 17) / 1000;
  const yesterday = (over: Record<string, unknown> = {}) => ({
    report: {
      evaluation: [
        {
          date: '2026-12-17',
          measured: { net: 3.23, cost: 3.35, socEnd: 40 },
          none: { cost: 3.22 },
          moments: [
            {
              kind: 'charge',
              from: s0(2),
              to: s0(4),
              kwh: 3.2,
              price: 0.22,
              eur: 0.7,
            },
            {
              kind: 'give',
              from: s0(17),
              to: s0(20),
              kwh: 3.1,
              price: 0.33,
              eur: -1.02,
            },
          ],
          ...over,
        },
      ],
    },
  });
  const lines = (card: FakeEl): string[] =>
    card.querySelectorAll('.ds-ymom').map(x => read(x.textContent));

  it('the moments, the rest, the value left and the day in bold', () => {
    const s = openSettings({ nowMs: NOW });
    const card = s.page.dsYesterday(s.homey, yesterday()) as FakeEl;
    expect(read(card.querySelector('.ov-head')!.textContent)).toBe(
      'Gisterendo 17-12'
    );
    expect(lines(card)).toEqual([
      '102:00–04:00 laden uit het net (gem. € 0,220) · 3,2 kWh extra afgenomen · kostte € 0,70',
      '217:00–20:00 de accu leverde aan het huis (gem. € 0,330) · 3,1 kWh minder afgenomen · scheelde € 1,02',
      '3De rest van de dag: de stand-by van de accu en kleine stukjes · kostte € 0,45',
    ]);
    // A number in a drawn circle, no character.
    expect(byClass(card, 'ds-num')).toHaveLength(3);
    const text = read(card.textContent);
    expect(text).toContain(
      '◐ Wat er aan het eind in de accu zat, was meer waard dan aan het begin: − € 0,12.'
    );
    expect(read(card.querySelector('.ds-yend')!.textContent)).toBe(
      'do 17-12: € 0,01 duurder dan zonder accu (€ 3,23 tegen € 3,22).'
    );
    // 0,70 − 1,02 + 0,45 − 0,12 = 0,01: the lines add up to the bold one.
    expect(text).toContain(nl('settings.planview.y_note'));
  });

  it('cheaper, the same, a day ending emptier', () => {
    const s = openSettings({ nowMs: NOW });
    const end = (m: Record<string, unknown>) =>
      read(
        (s.page.dsYesterday(s.homey, yesterday(m)) as FakeEl).querySelector(
          '.ds-yend'
        )!.textContent
      );
    expect(end({ measured: { net: 2.97, cost: 2.9 } })).toBe(
      'do 17-12: € 0,25 goedkoper dan zonder accu (€ 2,97 tegen € 3,22).'
    );
    expect(end({ measured: { net: 3.22, cost: 3.22 } })).toBe(
      'do 17-12: even duur als zonder accu (€ 3,22).'
    );
    const card = s.page.dsYesterday(
      s.homey,
      yesterday({ measured: { net: 2.97, cost: 2.9 } })
    ) as FakeEl;
    expect(read(card.textContent)).toContain(
      '◐ Wat er aan het eind in de accu zat, was minder waard dan aan het begin: + € 0,07.'
    );
  });

  it('without moments yet, without any, without the meter', () => {
    const s = openSettings({ nowMs: NOW });
    const card = (over: Record<string, unknown>) =>
      s.page.dsYesterday(s.homey, yesterday(over)) as FakeEl;
    const pending = card({ moments: undefined });
    expect(read(pending.textContent)).toContain(
      nl('settings.planview.y_pending')
    );
    expect(lines(pending)).toEqual([]);
    expect(pending.querySelector('.ds-yend')).not.toBeNull();
    const none = card({ moments: [] });
    expect(read(none.textContent)).toContain(nl('settings.planview.y_none'));
    const noMeter = card({ measured: null });
    expect(read(noMeter.textContent)).toContain(
      nl('settings.planview.y_no_meter')
    );
    expect(noMeter.querySelector('.ds-yend')).toBeNull();
    // The moments still stand; no rest without the meter.
    expect(lines(noMeter)).toHaveLength(2);
  });

  it('only yesterday, folded under the plan', () => {
    const s = openSettings({ nowMs: NOW });
    expect(
      s.page.dsYesterday(s.homey, yesterday({ date: '2026-12-16' }))
    ).toBeNull();
    expect(s.page.dsYesterday(s.homey, { report: null })).toBeNull();
    expect(s.page.dsYesterday(s.homey, {})).toBeNull();
    s.page.renderShadow(s.homey, {
      ...shadow({ trade: TRADE, hold: HOLD }),
      ...yesterday(),
    });
    const box = s.byId('shadow');
    const kids = box.children.filter((x): x is FakeEl => typeof x !== 'string');
    // 0.5.6: yesterday is one closed line with its verdict; the card
    // with the moments is inside it. 0.7.0: after "Hoe de app rekent".
    const card = kids.findIndex(x => x.id === 'ux4Yday');
    const folds = kids.filter(x => x.tag === 'details');
    expect(folds).toHaveLength(2);
    expect(folds[0]!.textContent).toContain(nl('settings.planview.fold_calc'));
    expect(card).toBe(kids.length - 1);
    const yday = kids[card]!;
    expect(yday.open).toBe(false);
    expect(yday.querySelector('#dsYesterday')).not.toBeNull();
    expect(yday.querySelector('summary')!.textContent).toContain(
      yday.querySelector('.ds-yend')!.textContent
    );
  });

  it('skips a broken moment and an unknown kind', () => {
    const s = openSettings({ nowMs: NOW });
    const card = s.page.dsYesterday(
      s.homey,
      yesterday({
        moments: [
          null,
          { kind: 'charge', from: 'x', to: s0(3), eur: 0.1 },
          { kind: 'fly', from: s0(1), to: s0(2), eur: 0.1 },
          {
            kind: 'sun',
            from: s0(11),
            to: s0(23, 59) + 60,
            kwh: 1.8,
            price: 0.26,
            eur: 0.47,
          },
        ],
      })
    ) as FakeEl;
    expect(lines(card)[0]).toBe(
      '111:00–24:00 zon in de accu bewaard (1,8 kWh) · niet meteen gebruikt of teruggeleverd · kostte € 0,47'
    );
  });
});
