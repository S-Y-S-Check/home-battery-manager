import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  today,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0: tab Vandaag, the screen the owner looks at every day. His demand
 * (24-12-2026): "Vandaag tot nu" with its meter readings, the drawings of
 * the sun, the coins and the weather, and every explanation stay, folded at
 * the part they belong to, also in Eenvoudig. Here: the day as one shape is
 * operated and told in words, the plan stands there once, and what
 * Eenvoudig leaves out is no more than agreed. (The numbers of the shape:
 * today.test.ts. That no text got lost: tools\pagina-app\niets-kwijt.cjs.)
 */

const read = (x: string): string =>
  x
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const Q = 900_000;
/** Thursday 24-12-2026, at a local time. */
const at = (h: number, m = 0, day = 24): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(17, 40);
const T = (k: string, map: Record<string, string | number> = {}): string =>
  Object.entries(map).reduce(
    (x, [n, v]) => x.replaceAll(`{${n}}`, String(v)),
    nl(`settings.day.${k}`)
  );

const LIVE = {
  mode: 'live',
  selfMode: 'device',
  live: { active: true, interlock: { ok: true, reasons: [] } },
};
const price = (i: number): number =>
  0.24 + 0.06 * Math.sin(((i - 40) / 96) * 2 * Math.PI);
/** The evening of the design: 63 %, it supplies the house until midnight. */
function answer(status: object = {}, over: object = {}) {
  return {
    mode: 'live',
    status: {
      lastRunAt: NOW - 120_000,
      last: {
        a0: 'SELF',
        soc: 63,
        soc0: 63,
        res: 0,
        min: 10,
        max: 100,
        net: 2.48,
        refNet: 2.91,
        blocks:
          '24-12 17:30-00:00 SELF 14% · 25-12 00:00-01:30 HOLD 14% · 25-12 01:30-05:00 G2400 100%',
      },
      reasons: [
        'het huis vraagt ± 4,9 kWh; de accu levert daarvan ± 4,4 kWh',
        'de accu wacht op goedkope stroom',
        'dit zijn de goedkoopste kwartieren',
      ],
      plan: {
        rows: Array.from({ length: 26 + 20 }, (_, i) => ({
          t: at(17, 30) + i * Q,
          a: i < 26 ? 'SELF' : i < 32 ? 'HOLD' : 'G2400',
          soc: i < 26 ? 61.5 - i * 1.9 : i < 32 ? 14 : 14 + (i - 31) * 6,
          p: 0.3,
          rw: 0,
          dw: 0,
        })),
      },
      prices: {
        intervalMin: 15,
        now: { price: 0.299, rank: 90, of: 96 },
        days: [24, 25].map(d => ({
          date: `2026-12-${d}`,
          avg: 0.24,
          start: at(0, 0, d),
          q: Array.from({ length: 96 }, (_, i) => price(i)),
        })),
      },
      profile: { werkdag: Array(24).fill(400), weekend: Array(24).fill(500) },
      steer: LIVE,
      today: {
        quarters: 70,
        selfPct: 42,
        sunUsedPct: 100,
        sunKwh: 0.5,
        importKwh: 11.9,
        exportKwh: 0,
        houseKwh: 8.2,
        batteryOutKwh: 3.1,
        batteryInKwh: 7.1,
      },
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
        { date: '2026-12-24', sun: { step: 1, good: 2.1, pct: 24 } },
        { date: '2026-12-25', sun: { step: 1, good: 2.1, pct: 20 } },
      ],
      price: { step: 5, flat: false, avg: 0.24, spread: 0.12 },
    },
    // Measured: it waited, charged from 02:00 to 05:30, waited, gave.
    today: Array.from({ length: 70 }, (_, i) => ({
      t: at(0) + i * Q,
      soc: i < 8 ? 10 : i < 22 ? 10 + (i - 7) * 6 : i < 33 ? 97 : 97 - i / 3,
      w: i < 8 ? 20 : i < 22 ? 2300 : i < 33 ? 0 : -400,
    })),
    sun: [],
    ...over,
  };
}
const GIVES = {
  at: NOW,
  socPct: 63,
  socketW: -620,
  batteryW: -660,
  p1W: 12,
  houseW: 632,
  pvAcW: 0,
  pvDcW: 0,
};

interface Opts {
  now?: object | null;
  nowMs?: number;
  tab?: number;
  day?: string;
  level?: 'simple' | 'full';
}
/** Tab Vandaag as the app's answer draws it. */
function draw(
  r: unknown,
  { now = GIVES, nowMs = NOW, tab, day, level }: Opts = {}
): SettingsPage {
  const s = openSettings({
    nowMs,
    nested: true,
    ...(tab ? { tab } : {}),
    ...(level
      ? {
          first: run => {
            run.settings.pageLevel = level;
          },
        }
      : {}),
  });
  if (day) s.page.tdDay = day;
  if (tab) {
    s.page.wideState = 'connected';
    s.page.wideBegin(s.homey);
  }
  s.page.activeTab = 'overview';
  s.page.ovNow = now;
  s.api['GET /ems/shadow'] = () => r;
  s.api['GET /ems/now'] = () => now;
  s.page.load(s.homey);
  if (level) s.page.sheetRun();
  return s;
}
const svg = (s: SettingsPage): FakeEl =>
  s
    .byId('tdShape')
    .all()
    .find(x => x.attrs.class === 'td-svg')!;
/** The words under the shape, those that are in sight. */
const say = (s: SettingsPage): string => {
  const box = s.byId('tdShape').querySelector('.td-say')!;
  const words = box.children as FakeEl[];
  const lines = words[0]!.children as FakeEl[];
  return read(
    [...lines, ...words.slice(1).filter(x => !x.hidden)]
      .map(x => x.textContent)
      .join(' ')
  );
};
const mark = (s: SettingsPage): FakeEl =>
  svg(s)
    .all()
    .find(x => x.attrs.class === 'td-mark')!;
type Ev = Record<string, unknown>;
/** Sends an event to the shape as a browser does. */
function send(s: SettingsPage, type: string, ev: Ev = {}): Ev {
  const full: Ev = { prevented: false, ...ev };
  full.preventDefault = () => (full.prevented = true);
  const g = svg(s);
  const w = Number(g.attrs.viewBox!.split(' ')[2]);
  (g as unknown as Ev).getBoundingClientRect = () => ({ left: 0, width: w });
  for (const f of g.listeners[type] ?? []) f(full as never);
  return full;
}
/** Where quarter i stands, on a screen where a unit is a pixel. */
const px = (s: SettingsPage, i: number): number => {
  const at = frame(s);
  const n = Number(svg(s).attrs['aria-valuemax']) + 1;
  return at.x + (at.w * (i + 0.5)) / n;
};
/** The frame around the lanes: where the line of time begins and ends. */
const frame = (s: SettingsPage): { x: number; w: number } => {
  const a = svg(s)
    .all()
    .find(x => x.attrs.class === 'td-frame')!.attrs;
  return { x: Number(a.x), w: Number(a.width) };
};
/** The words in the drawing, and those under it. */
const words = (s: SettingsPage): string[] =>
  svg(s)
    .all()
    .filter(x => x.tag === 'text')
    .map(x => read(x.textContent));
const under = (s: SettingsPage): string[] =>
  (s.byId('tdShape').querySelector('.td-legend')?.children ?? []).map(x =>
    read((x as FakeEl).textContent)
  );
/** The band at the top: [the class, the width], from left to right. */
const band = (s: SettingsPage): Array<[string, number]> =>
  svg(s)
    .all()
    .filter(x => x.tag === 'rect' && /^td-f /.test(x.attrs.class ?? ''))
    .map(x => [x.attrs.class!, Number(x.attrs.width)]);

describe('the day in one drawing', () => {
  it('has a name, the day in words behind it, and tells now', () => {
    const s = draw(answer());
    const g = svg(s);
    expect(g.attrs).toMatchObject({
      role: 'slider',
      tabindex: '0',
      'aria-label': T('aria_today'),
      'aria-valuemin': '0',
      'aria-valuemax': '95',
      'aria-valuenow': '70',
    });
    const now = 'Nu: de accu levert 620 W aan het huis, 63 % vol';
    expect(read(g.attrs['aria-valuetext']!)).toMatch(
      new RegExp(
        `^${now}\\. Stroom kost nu € 0,\\d{3} per kWh: heel duur\\. Verwacht verbruik 400 W\\.$`
      )
    );
    expect(say(s)).toContain(now);
    expect(say(s)).toContain(T('hint'));
    // The words for who does not see it: always there, also behind the fold.
    const story = s.byId(g.attrs['aria-describedby']!);
    expect(read(story.textContent)).toMatch(
      /^De dag in woorden: 00:00–02:00 was leeg \(10 %\); 02:00–05:30 laadde, naar 94 %; 05:30–08:15 stond stil \(97 %\); 08:15–17:30 leverde, naar 74 %; 17:30–24:00 levert aan het huis, naar 14 %\. Zon over de hele dag: 0,50 kWh verwacht\. Het plan verwacht het meeste verbruik om 00:00: 400 W\. Stroom is het goedkoopst om 04:00/
    );
  });

  it('the band: charging blue, waiting grey, giving green, fainter before now', () => {
    const s = draw(answer());
    expect(band(s).map(x => x[0])).toEqual([
      'td-f td-keep td-past',
      'td-f td-in td-past',
      'td-f td-keep td-past',
      'td-f td-out td-past',
      'td-f td-out',
    ]);
    // Named in it where there is room: eleven quarters of waiting have none.
    for (const k of ['short_in', 'short_out', 'short_empty'])
      expect(words(s), k).toContain(T(k));
    expect(words(s)).not.toContain(T('short_keep'));
  });

  // The owner, 26-12-2026 (PB135): "maar dan wel met de legenda erbij".
  it('the legend is complete, and has nothing that is not there', () => {
    const PRICE = nl('settings.overview.lg_price_steps');
    const USE = T('lg_use', { w: '400 W' });
    // Measured it was empty, charged and waited; now it supplies the house.
    expect(under(draw(answer()))).toEqual([
      'laadt',
      'wacht of leeg',
      'levert',
      'zon, verwacht (hele dag 0,50 kWh)',
      PRICE,
      USE,
      'Morgen 01:30–05:00: laadt, naar 98 %',
    ]);
    // Tomorrow it does other things.
    expect(under(draw(answer(), { day: 'tomorrow' }))).toEqual([
      'laadt',
      'wacht',
      'zon, verwacht (hele dag 0,40 kWh)',
      PRICE,
      USE,
    ]);
    // Sun that charges it, the reserve that it holds, a sale: each its own.
    const { plan, last } = answer().status;
    const rows = plan.rows.map((x, i) => ({
      ...x,
      a: i < 6 ? 'SELF' : i < 10 ? 'D2400' : 'HOLD',
      soc: i < 6 ? 61 + i : i < 10 ? 60 - i * 3 : 30,
      dw: i < 6 ? 900 : 0,
      ...(i >= 6 && i < 10 ? { tr: 1 } : {}),
    }));
    const all = under(
      draw(answer({ plan: { rows }, last: { ...last, res: 30 } }))
    );
    expect(all).toContain('laadt met eigen zon');
    expect(all).toContain('verkoopt aan het net');
    expect(all).toContain(T('lg_res', { pct: 30 }));
    // The reserve: the line across, and the stripes of the time it is held.
    const s = draw(answer({ plan: { rows }, last: { ...last, res: 30 } }));
    const res = s
      .byId('tdShape')
      .querySelector('.td-legend')!
      .children.map(x => x as FakeEl)
      .find(x => read(x.textContent) === T('lg_res', { pct: 30 }))!;
    expect(
      res.children.map(x => (x as FakeEl).className).filter(Boolean)
    ).toEqual(['td-sw td-sw-hatch', 'td-sw td-sw-res']);
  });

  // The owner, 26-12-2026: "Nu zie ik het alleen in de tekst terug, voorheen
  // was het toch een gekleurde lijn aan de bovenkant van de grafiek?"
  it('an empty battery: the plan is as well in sight as with a full one', () => {
    const { last, plan } = answer().status;
    const empty = (soc: number) =>
      answer(
        {
          last: { ...last, soc, soc0: soc },
          plan: {
            rows: plan.rows.map((x, i) => ({
              ...x,
              a: i > 36 && i < 53 ? 'G2000' : 'HOLD',
              soc,
            })),
          },
        },
        {
          today: Array.from({ length: 70 }, (_, i) => ({
            t: at(0) + i * Q,
            soc,
            w: 0,
          })),
        }
      );
    const [low, high] = [10, 100].map(x => draw(empty(x), { now: null }));
    expect(band(low!)).toEqual(band(high!));
    const heights = [low!, high!].map(s =>
      Number(
        svg(s)
          .all()
          .find(x => /^td-f /.test(x.attrs.class ?? ''))!.attrs.height
      )
    );
    expect(heights).toEqual([16, 16]);
  });

  // 0.7.2: a sunny day that begins and ends empty was grey from 00:00 to 24:00
  // ("leeg"), with a line that went to 98 % under it: every day of a battery
  // that is empty in the evening and full again at noon. Also in 0.6.11.
  it('a day that begins and ends empty, and the sun fills it: not "leeg" all day', () => {
    const { last, plan } = answer().status;
    // Tomorrow: empty to 08:00, the sun to 15:00, the house to 23:00, empty.
    const soc = (h: number): number =>
      h < 8 || h >= 23
        ? 10
        : h < 15
          ? 10 + ((h - 8 + 0.25) * 88) / 7
          : Math.max(10, 98 - ((h - 15 + 0.25) * 88) / 8);
    const rows = [
      ...plan.rows.slice(0, 26).map((x, i) => ({
        ...x,
        a: 'SELF',
        soc: Math.max(10, 61.5 - i * 2.5),
      })),
      ...Array.from({ length: 96 }, (_, i) => ({
        t: at(0, 0, 25) + i * Q,
        a: 'SELF',
        soc: soc(i / 4),
        p: 0.3,
        rw: i / 4 >= 8 && i / 4 < 15 ? 1500 : 0,
        dw: 0,
      })),
    ];
    const r = answer({
      last: {
        ...last,
        blocks: '24-12 17:30-00:00 SELF 10% · 25-12 00:00-00:00 SELF 10%',
      },
      plan: { rows },
    });
    const s = draw(r, { day: 'tomorrow' });
    expect(band(s).map(x => x[0])).toEqual([
      'td-f td-keep',
      'td-f td-sun',
      'td-f td-out',
      'td-f td-keep',
    ]);
    expect(under(s)).toContain(T('name_sun'));
    expect(under(s)).toContain(T('name_out'));
    expect(read(s.byId('tdStory').textContent)).toContain(
      '00:00–08:00 is leeg (10 %); 08:00–15:00 laadt met eigen zon, naar 98 %; 15:00–23:00 levert aan het huis, naar 10 %; 23:00–24:00 is leeg (10 %)'
    );
    // The line under the drawing of today, and the list of the blocks.
    const day = draw(r);
    expect(under(day)).toContain(
      'Morgen 08:00–15:00: laadt met zon, naar 98 %'
    );
    const blocks = read(day.byId('shadow').textContent);
    expect(blocks).toContain('Levert aan het huis');
    expect(blocks).toContain(
      'naar 10 %, leeg rond 23:00, laadt met eigen zon 08:00–15:00'
    );
    expect(blocks).not.toContain('Leegde hele dag');
    // Without that sun it is empty all day, as before.
    const dark = answer({
      last: (r.status as { last: object }).last,
      plan: {
        rows: rows.map((x, i) => (i < 26 ? x : { ...x, soc: 10, rw: 0 })),
      },
    });
    expect(band(draw(dark, { day: 'tomorrow' })).map(x => x[0])).toEqual([
      'td-f td-keep',
    ]);
    expect(under(draw(dark))).toContain('Morgen 00:00–24:00: leeg (10 %)');
    expect(read(draw(dark).byId('shadow').textContent)).toContain('Leeg');
  });

  // As in 0.6.11: a block of the week schedule is in the plan, also when there
  // is nothing left to give then.
  it('a fixed power asked of an empty battery stands in the band, and why nothing comes', () => {
    const { last, plan } = answer().status;
    const rows = plan.rows.map((x, i) => ({
      ...x,
      a: i >= 8 && i < 16 ? 'D600' : 'SELF',
      soc: 10,
    }));
    const s = draw(
      answer({ last: { ...last, soc: 10, soc0: 10 }, plan: { rows } }),
      { now: null }
    );
    expect(
      band(s)
        .slice(4)
        .map(x => x[0])
        .slice(0, 3)
    ).toEqual(['td-f td-keep', 'td-f td-fix', 'td-f td-keep']);
    expect(under(s)).toContain(T('name_dis'));
    send(s, 'click', { clientX: px(s, 70 + 10) });
    expect(say(s)).toContain('de accu is leeg (10 %)');
    expect(say(s)).toContain(
      'Het plan vraagt dan 600 W van de accu, maar er zit niets meer in.'
    );
  });

  it('where measured becomes the plan is said, and shown', () => {
    const s = draw(answer());
    const place = (k: string): number =>
      Number(
        svg(s)
          .all()
          .find(x => x.tag === 'text' && x.textContent === T(k))!.attrs.x
      );
    const now = Number(
      svg(s)
        .all()
        .find(x => x.attrs.class === 'td-now')!.attrs.x1
    );
    expect(place('row_was')).toBeLessThan(now);
    expect(place('row_plan')).toBeGreaterThan(now);
    // On grey as far as it is measured.
    const back = svg(s)
      .all()
      .find(x => x.attrs.class === 'td-back-0')!.attrs;
    expect(Number(back.x) + Number(back.width)).toBeCloseTo(now, 1);
    // In the grey, or a bit before it, clear of the words about now.
    const right = place('row_was') + T('row_was').length * 7;
    const of = svg(s)
      .all()
      .find(x => x.tag === 'text' && x.textContent.startsWith('nu '))!;
    expect(of.attrs['text-anchor']).toBe('end');
    const left = Number(of.attrs.x) - of.textContent.length * 7;
    expect(right).toBeLessThan(left + 12);
    // What has no room is left out, now itself never.
    const late = words(draw(answer(), { nowMs: at(23, 50) }));
    expect(late).not.toContain(T('row_plan'));
    expect(late).toContain('nu 23:50: 63 %, levert');
    const early = words(draw(answer(), { nowMs: at(0, 5) }));
    expect(early).not.toContain(T('row_was'));
    expect(early).toContain('nu 00:05: 63 %, levert');
    // Tomorrow is all plan.
    s.byId('planDays').press(nl('settings.overview.btn_tomorrow'));
    expect(words(s)).not.toContain(T('row_was'));
    expect(words(s)).not.toContain(T('row_plan'));
  });

  it('what comes after midnight is said in one line under it', () => {
    const s = draw(answer());
    expect(words(s)).not.toContain(T('row_next'));
    expect(under(s).at(-1)).toMatch(/^Morgen \d\d:\d\d–\d\d:\d\d: /);
    // Nothing planned after it: nothing said.
    const { plan } = answer().status;
    const rows = plan.rows.filter(x => x.t < at(0, 0, 25));
    const none = draw(answer({ plan: { rows } }));
    expect(svg(none).attrs['aria-valuemax']).toBe('95');
    expect(under(none).join()).not.toContain('Morgen ');
  });

  // 0.6.11: "Van nu tot morgen 24:00", on one scale for the price.
  it('Beide: from now through tomorrow in one drawing', () => {
    const s = draw(answer());
    const days = s.byId('planDays');
    days.press(nl('settings.overview.btn_both'));
    expect(days.querySelectorAll('button')[2]!.focused).toBe(true);
    expect(svg(s).attrs['aria-label']).toBe(T('aria_both'));
    // From 17:00 to the end of the prices of tomorrow: 31 hours.
    expect(svg(s).attrs['aria-valuemax']).toBe(String(31 * 4 - 1));
    expect(svg(s).attrs['aria-valuenow']).toBe('2');
    expect(words(s)).toContain('nu 17:40: 63 %, levert');
    expect(words(s)).toContain(T('row_next'));
    expect(say(s)).toMatch(/^Nu: de accu levert 620 W/);
    // One scale: the dearest and the cheapest of both.
    const all = Array.from({ length: 96 }, (_, i) => price(i));
    for (const v of [Math.max(...all.slice(68), ...all), Math.min(...all)])
      expect(words(s)).toContain(v.toFixed(2).replace('.', ','));
    // Midnight has a line of its own, and what is after it says which day.
    expect(
      svg(s)
        .all()
        .filter(x => x.attrs.class === 'td-mid')
    ).toHaveLength(1);
    // No line of an hour runs through the words between the band and the charge.
    const row = Number(
      svg(s)
        .all()
        .find(x => x.tag === 'text' && x.textContent.startsWith('nu '))!.attrs.y
    );
    for (const x of svg(s).all())
      if (
        /^td-(mid|grid)$/.test(x.attrs.class ?? '') &&
        x.attrs.x1 === x.attrs.x2
      )
        expect(Number(x.attrs.y1)).toBeGreaterThan(row);
    send(s, 'click', { clientX: px(s, 28 + 12) });
    expect(say(s)).toMatch(/^Morgen 03:00: de accu laadt uit het net/);
    send(s, 'keydown', { key: 'Home' });
    expect(say(s)).toMatch(/^17:00: de accu leverde/);
    // Nothing is said twice: no line about tomorrow under it.
    expect(under(s).join()).not.toContain('Morgen ');
    expect(under(s).find(x => /^zon/.test(x))).toMatch(
      /^zon, verwacht \(morgen 0,40 kWh(, hoogstens \d+ W)?\)$/
    );
    // It is on now, so the sentence of the plan stays.
    s.page.load(s.homey);
    expect(svg(s).attrs['aria-label']).toBe(T('aria_both'));
    send(s, 'keydown', { key: 'Escape' });
    s.api['GET /ems/now'] = () => ({ ...GIVES, socPct: 61 });
    s.page.refreshNow(s.homey);
    expect(words(s)).toContain('nu 17:40: 61 %, levert');
    // Explained, only there.
    expect(read(s.byId('tdShape').textContent)).toContain(T('how_both'));
    days.press(nl('settings.overview.btn_today'));
    expect(read(s.byId('tdShape').textContent)).not.toContain(T('how_both'));
  });

  it('the three buttons are wide enough for a thumb, also "Both"', () => {
    const css = readFileSync('settings/index.html', 'utf8');
    expect(css).toMatch(/\.td-seg-3 button \{[^}]*min-width: 44px;/);
  });

  it('Beide is not offered before anything of tomorrow is known', () => {
    const { prices, plan } = answer().status;
    const alone = answer({
      prices: { ...prices, days: prices.days.slice(0, 1) },
      plan: { rows: plan.rows.slice(0, 26) },
    });
    const names = (s: SettingsPage): string[] =>
      s
        .byId('planDays')
        .querySelectorAll('button')
        .map(b => read(b.textContent));
    expect(names(draw(alone))).toEqual(['Vandaag', 'Morgen']);
    const s = draw(answer(), { day: 'both' });
    expect(names(s)).toEqual(['Vandaag', 'Morgen', 'Beide']);
    // It was chosen, and after midnight there is no tomorrow yet: today.
    s.api['GET /ems/shadow'] = () => alone;
    s.page.load(s.homey);
    expect(names(s)).toEqual(['Vandaag', 'Morgen']);
    expect(svg(s).attrs['aria-label']).toBe(T('aria_today'));
  });

  // Two viewers of the design (26-12-2026): the time at "now", and at the dot
  // how full it is with what it does.
  it('now with its time, how full and what it does, as measured', () => {
    const does = (now: object, nowMs = NOW): string =>
      words(draw(answer(), { nowMs, now: { ...GIVES, ...now } })).find(x =>
        x.startsWith('nu ')
      )!;
    const SUN = { socketW: 900, batteryW: 850, p1W: -30, pvAcW: 1500 };
    expect(does({})).toBe('nu 17:40: 63 %, levert');
    expect(does({ socketW: 5, batteryW: 0 })).toBe('nu 17:40: 63 %, wacht');
    expect(does({ socketW: 900, batteryW: 850, p1W: 1400 })).toBe(
      'nu 17:40: 63 %, laadt'
    );
    expect(does(SUN, at(20))).toBe('nu 20:00: 63 %, laadt met zon');
    // Too long on both sides of the line, within the drawing: a shorter word
    // (every quarter, width and state: now-word.test.ts).
    expect(does(SUN)).toBe('nu 17:40: 63 %, laadt');
    // At noon a narrow phone has half the drawing on each side.
    expect(does(SUN, at(12))).toBe('nu 12:00: 63 %');
    expect(does({ socPct: 10, socketW: 5, batteryW: 0 })).toBe(
      'nu 17:40: 10 %, leeg'
    );
    expect(does({ socPct: 100, socketW: 5, batteryW: 0 })).toBe(
      'nu 17:40: 100 %, vol'
    );
    // It only passes the sun of its own panels on: no word of the band.
    expect(does({ socketW: -200, batteryW: 0, pvDcW: 210 })).toBe(
      'nu 17:40: 63 %'
    );
    // Without a reading: by the plan.
    expect(words(draw(answer(), { now: null })).join('|')).toMatch(
      /\|nu 17:40: \d+ %, levert\|/
    );
  });

  it('without contact no percentage beside now: only how full it will get', () => {
    // The plan goes on from the last charge known: "nu 20:41 | 50 %" stood
    // there, under a head that says "52 % om 19:51".
    const now = {
      ...GIVES,
      batteryAway: { old: false, sinceMs: at(16, 5), chargesW: null },
    };
    const said = (r: object, o: Opts = {}): string[] =>
      words(draw(r, { now, ...o })).filter(x => /^nu |%/.test(x));
    expect(said(answer())).toEqual(['nu 17:40']);
    expect(said(answer(), { day: 'tomorrow' })).toEqual(['98 %']);
    // It would charge late this evening: that is how full it gets.
    const rows = Array.from({ length: 48 }, (_, i) => ({
      t: at(12) + i * Q,
      a: i < 36 ? 'HOLD' : 'G2400',
      soc: i < 36 ? 50 : Math.min(94, 50 + (i - 35) * 5),
      p: 0.3,
      rw: 0,
      dw: 0,
    }));
    const noon = answer({ plan: { rows } }, { today: [] });
    expect(said(noon, { nowMs: at(12) }).sort()).toEqual(['94 %', 'nu 12:00']);
  });

  it('the most expensive moment still to come, with what it costs', () => {
    // 17:40, the price falls from here on: nothing dearer comes today.
    expect(say(draw(answer()))).not.toContain('Het duurst');
    // At noon it is still to come.
    const s = draw(answer(), { nowMs: at(12, 5) });
    const max = Math.max(
      ...Array.from({ length: 96 }, (_, i) => price(i)).slice(49)
    );
    const eur = `€ ${max.toFixed(3).replace('.', ',')}`;
    expect(say(s)).toContain(`Het duurst wordt het om 16:00: ${eur}.`);
    // Above its bar in the drawing as well, clear of the line of the charge
    // and of now.
    const bit = svg(s)
      .all()
      .find(x => x.attrs.class?.includes('td-dear'))!;
    expect(read(bit.textContent)).toBe(eur);
    const line = Number(
      svg(s)
        .all()
        .find(x => x.attrs.class === 'td-now')!.attrs.x1
    );
    expect(Number(bit.attrs.x)).toBeGreaterThan(line + 3);
    // In a line of its own: Eenvoudig leaves the words about now out, and this
    // too when the drawing has the amount, but not when it has not.
    const next = (x: SettingsPage): string =>
      x.byId('tdShape').querySelector('.td-next')!.className;
    expect(next(s)).toBe('td-next td-told');
    // Of another time only what that costs.
    send(s, 'keydown', { key: 'Home' });
    expect(say(s)).not.toContain('Het duurst');
    // From now through tomorrow: tomorrow, by name.
    expect(say(draw(answer(), { day: 'both' }))).toMatch(
      /Het duurst wordt het morgen om 16:00: € 0,300\./
    );
    // Not where the line of a full battery runs.
    const rows = Array.from({ length: 26 + 96 }, (_, i) => ({
      ...answer().status.plan.rows[0]!,
      t: at(17, 30) + i * Q,
      soc: 97,
    }));
    const full = draw(answer({ plan: { rows } }), { day: 'both' });
    expect(
      svg(full)
        .all()
        .filter(x => x.attrs.class?.includes('td-dear'))
    ).toHaveLength(0);
    expect(say(full)).toContain('Het duurst wordt het morgen om 16:00');
    expect(next(full)).toBe('td-next');
  });

  it('how full it is now stands at the line, and follows the reading', () => {
    const s = draw(answer());
    expect(words(s)).toContain('nu 17:40: 63 %, levert');
    const spot = (): FakeEl =>
      svg(s)
        .all()
        .find(x => x.attrs.class === 'td-at')!;
    const before = Number(spot().attrs.cy);
    s.api['GET /ems/now'] = () => ({ ...GIVES, socPct: 41 });
    s.page.refreshNow(s.homey);
    expect(words(s)).toContain('nu 17:40: 41 %, levert');
    expect(spot().attrs.display).toBe('inline');
    expect(Number(spot().attrs.cy)).toBeGreaterThan(before);
  });

  it('the words about now have room for a longer reading', () => {
    // Drawn without contact, the time alone; then a battery of 100 %.
    const away = { old: false, sinceMs: at(8), chargesW: null };
    for (const nowMs of [at(9, 5), NOW, at(23, 40)]) {
      const s = draw(answer(), { nowMs, now: { ...GIVES, batteryAway: away } });
      expect(words(s).some(x => /^nu \d\d:\d\d$/.test(x))).toBe(true);
      s.api['GET /ems/now'] = () => ({ ...GIVES, socPct: 100 });
      s.page.refreshNow(s.homey);
      const row = svg(s)
        .all()
        .filter(x => x.tag === 'text');
      const said = row.find(x => /^nu .*: 100 %/.test(read(x.textContent)))!;
      const box = (x: FakeEl): [number, number] => {
        const w = x.textContent.length * 7;
        const at = Number(x.attrs.x);
        return x.attrs['text-anchor'] === 'end' ? [at - w, at] : [at, at + w];
      };
      const [from, to] = box(said);
      expect(from).toBeGreaterThan(0);
      expect(to).toBeLessThan(343);
      for (const other of row.filter(
        x => x !== said && x.attrs.y === said.attrs.y
      )) {
        const [a, z] = box(other);
        expect(z <= from || a >= to, read(other.textContent)).toBe(true);
      }
    }
  });

  it('left the price, right the charge: both scales have their name', () => {
    const s = draw(answer());
    const find = (k: string): Record<string, string> =>
      svg(s)
        .all()
        .find(x => x.tag === 'text' && x.textContent === T(k))!.attrs as Record<
        string,
        string
      >;
    const { x, w } = frame(s);
    expect(Number(find('axis_price').x)).toBeLessThan(x);
    for (const k of ['axis_full', 'axis_soc', 'axis_empty'])
      expect(Number(find(k).x), k).toBeGreaterThan(x + w);
    const [full, name, empty] = ['axis_full', 'axis_soc', 'axis_empty'].map(k =>
      Number(find(k).y)
    );
    expect(full!).toBeLessThan(name! - 12);
    expect(name!).toBeLessThan(empty! - 12);
  });

  it('the price stands behind the line of the charge, and is calm', () => {
    const s = draw(answer());
    const order = svg(s).children.map(x => (x as FakeEl).attrs.class);
    expect(order.indexOf('td-bars')).toBeLessThan(order.indexOf('td-halo'));
    expect(order.indexOf('td-halo')).toBeLessThan(order.indexOf('td-line'));
    const css = readFileSync('settings/index.html', 'utf8');
    const of = (x: string): number =>
      Number(new RegExp(`\\.${x} \\{\\s*opacity: ([\\d.]+);`).exec(css)![1]);
    expect(of('td-bars')).toBeLessThanOrEqual(0.7);
    // Those of before now paler still, but not so that the most expensive of
    // last night is lost (two viewers, 26-12-2026).
    expect(of('td-bars-was')).toBeLessThan(0.85);
    expect(of('td-bars-was')).toBeGreaterThan(0.65);
  });

  it('the charge has a bit of its line before its name', () => {
    const s = draw(answer());
    const { x, w } = frame(s);
    const bits = svg(s)
      .all()
      .filter(e => e.tag === 'line' && e.attrs.class === 'td-line');
    expect(bits).toHaveLength(1);
    const name = svg(s)
      .all()
      .find(e => e.tag === 'text' && e.textContent === T('axis_soc'))!.attrs;
    const bit = bits[0]!.attrs;
    expect(Number(bit.x1)).toBeGreaterThan(x + w);
    expect(Number(bit.x2)).toBeLessThan(Number(name.x) - 3);
    expect(Number(name.y) - Number(bit.y1)).toBeCloseTo(4.5, 1);
  });

  it('the reserve stands at the end of its line, clear of the other words', () => {
    // On its own the line looked like one of the price (two viewers).
    const right = (res: number): { y: number; text: string }[] => {
      const s = draw(answer({ last: { ...answer().status.last, res } }));
      const { x, w } = frame(s);
      return svg(s)
        .all()
        .filter(t => t.tag === 'text' && Number(t.attrs.x) > x + w)
        .map(t => ({ y: Number(t.attrs.y), text: read(t.textContent) }))
        .filter(t => !/W$/.test(t.text) && t.text !== '24')
        .sort((a, b) => a.y - b.y);
    };
    const names = (res: number): string[] => right(res).map(t => t.text);
    expect(names(0)).toEqual(['vol', 'accu', 'leeg']);
    expect(names(30)).toEqual(['vol', 'accu', 'reserve', 'leeg']);
    expect(names(70)).toEqual(['vol', 'reserve', 'accu', 'leeg']);
    // 20 %, the choice of many: a bit above its line, so there is room.
    expect(names(20)).toEqual(['vol', 'accu', 'reserve', 'leeg']);
    // No room: its line and the legend tell it.
    expect(names(15)).toEqual(['vol', 'accu', 'leeg']);
    for (const res of [0, 15, 20, 25, 30, 40, 50, 60, 70, 80]) {
      const all = right(res);
      for (let i = 1; i < all.length; i++)
        expect(all[i]!.y - all[i - 1]!.y, `${res} %`).toBeGreaterThan(10.9);
    }
    const s = draw(answer({ last: { ...answer().status.last, res: 30 } }));
    const line = svg(s)
      .all()
      .find(x => x.attrs.class === 'td-res')!;
    expect(
      Math.abs(right(30)[2]!.y - 4.5 - Number(line.attrs.y1))
    ).toBeLessThanOrEqual(3);
  });

  it('why the plan does this stands above the band, and in the words', () => {
    const planNotes = {
      trade: {
        charge: { from: at(1, 30, 25), to: at(5, 0, 25), price: 0.1806 },
        use: { from: at(16, 0, 25), to: at(21, 0, 25), price: 0.2904 },
        lossCt: 3.74,
      },
      hold: {
        from: at(17, 30),
        to: at(20),
        socPct: 63,
        dear: { from: at(20, 15), price: 0.281 },
      },
    };
    const s = draw(answer({ planNotes }));
    const row = '63 % bewaren: vanaf 20:15 kost stroom € 0,281';
    expect(words(s)).toContain(row);
    const high = (x: SettingsPage): number =>
      Number(svg(x).attrs.viewBox!.split(' ')[3]);
    expect(high(s) - high(draw(answer()))).toBeLessThanOrEqual(21);
    // The charge is tomorrow: there, and with both days.
    expect(words(s).join()).not.toContain('laden');
    for (const day of ['tomorrow', 'both']) {
      const x = draw(answer({ planNotes }), { day });
      const said = words(x);
      expect(said, day).toContain('€ 0,181 laden');
      expect(said, day).toContain('€ 0,290 gebruiken');
      expect(said, day).toContain(
        '11,0 ct verschil − 3,7 ct verlies = 7,3 ct per kWh'
      );
      expect(said.includes(row), day).toBe(day === 'both');
      expect(
        svg(x)
          .all()
          .filter(e => e.attrs.class === 'td-arrow')
      ).toHaveLength(1);
      expect(read(x.byId('tdStory').textContent)).toContain(
        '€ 0,181 laden, € 0,290 gebruiken: 11,0 ct verschil'
      );
    }
    // Explained, only when it is there.
    expect(read(s.byId('tdShape').textContent)).toContain(T('how_why'));
    expect(read(draw(answer()).byId('tdShape').textContent)).not.toContain(
      T('how_why')
    );
  });

  it('the same drawing in both levels', () => {
    const s = draw(answer());
    for (const x of s.byId('tdShape').all())
      expect(x.closest('[data-full]'), x.attrs.class).toBeNull();
  });

  it('low: less than half of what it was', () => {
    // 0.7.1 at this width: the drawing 318, with its legend 387 to 409.
    const h = Number(svg(draw(answer())).attrs.viewBox!.split(' ')[3]);
    expect(h).toBeLessThanOrEqual(140);
    // The legend in small letters, close together: 17.9 px for a line.
    const css = readFileSync('settings/index.html', 'utf8');
    expect(css).toMatch(
      /\.td-legend \{[^}]*gap: 1px 12px;[^}]*font-size: 13px;\s*line-height: 1\.3;/
    );
  });

  it('how wide a word is, is measured with a canvas where there is one', () => {
    const s = openSettings({ nowMs: NOW, nested: true });
    const fonts: string[] = [];
    // The stand-in page has none: a guess.
    expect((s.page.tdWide as (x: string, n: number) => unknown)('nu', 13)).toBe(
      null
    );
    s.page.tdPen = {
      set font(x: string) {
        fonts.push(x);
      },
      measureText: (x: string) => ({ width: x.length * 6.25 }),
    };
    (s.page as { getComputedStyle?: unknown }).getComputedStyle = () => ({
      fontFamily: 'Roboto',
    });
    (s.page.window as { getComputedStyle?: unknown }).getComputedStyle =
      () => ({
        fontFamily: 'Roboto',
      });
    const wide = s.page.tdWide as (
      x: string,
      n: number,
      bold?: boolean
    ) => number;
    expect(wide('laadt', 13)).toBe(31.25);
    expect(wide('laadt', 12.5, true)).toBe(31.25);
    expect(fonts).toEqual(['400 13px Roboto', '700 12.5px Roboto']);
  });

  it('a price day with a hole: the shape and the other charts say the same', () => {
    const { prices } = answer().status;
    const day = prices.days[0]!;
    // Homey gave no price of 12:00 to 13:00.
    const slots = day.q.map((_, i) => i).filter(i => i < 48 || i > 51);
    const r = answer({
      prices: {
        ...prices,
        days: [
          { ...day, q: slots.map(i => day.q[i]!), at: slots },
          prices.days[1],
        ],
      },
    });
    const s = draw(r);
    // 18:00 is quarter 72 of the day, and the 69th price that is known.
    send(s, 'click', { clientX: px(s, 72) });
    expect(say(s)).toContain(
      `Stroom kost dan € ${price(72).toFixed(3).replace('.', ',')}`
    );
    // The last hour of the day has its word too ("duur").
    const step = s.page.dsStepAt(r.status) as (t: number, p: number) => unknown;
    expect(step(at(23, 45), price(95))).not.toBeNull();
    // The hour without a price says so.
    send(s, 'click', { clientX: px(s, 49) });
    expect(say(s)).toContain(T('price_none'));
    expect(read(s.byId('tdStory').textContent)).toContain(
      'Voor zover de prijzen bekend zijn'
    );
  });

  it('every text stands inside the drawing', () => {
    for (const r of [
      answer(),
      answer({ prices: null }),
      answer({}, { today: [] }),
      answer({ last: { soc: 63, min: 0, res: 40 } }),
    ])
      for (const [nowMs, day] of [
        [at(0, 2), 'today'],
        [NOW, 'today'],
        [at(23, 58), 'today'],
        [NOW, 'both'],
        [at(23, 58), 'both'],
      ] as const) {
        const s = draw(r, { nowMs, day });
        const [, , w, h] = svg(s).attrs.viewBox!.split(' ').map(Number);
        for (const x of svg(s)
          .all()
          .filter(e => e.tag === 'text')) {
          // i, j and l take about half a letter ("prijs").
          const thin = x.textContent.match(/[ijl]/g)?.length ?? 0;
          const wide = x.textContent.length * 7.5 - thin * 3.5;
          const left =
            Number(x.attrs.x) -
            { start: 0, middle: wide / 2, end: wide }[x.attrs['text-anchor']!]!;
          expect(left, x.textContent).toBeGreaterThanOrEqual(-1);
          expect(left + wide, x.textContent).toBeLessThanOrEqual(w! + 8);
          expect(Number(x.attrs.y)).toBeGreaterThan(8);
          expect(Number(x.attrs.y)).toBeLessThan(h!);
        }
      }
  });

  it('a gap, no plan and no prices are said, not drawn over', () => {
    const texts = (r: unknown): string[] =>
      svg(draw(r))
        .all()
        .filter(x => x.tag === 'text')
        .map(x => x.textContent);
    const whole = texts(answer());
    for (const k of ['draw_gap', 'draw_none', 'draw_no_price'])
      expect(whole).not.toContain(T(k));
    const { today: did } = answer();
    const { plan } = answer().status;
    expect(
      texts(answer({}, { today: did.filter((_, i) => i < 8 || i > 40) }))
    ).toContain(T('draw_gap'));
    // In the few hours that are left of the day the short one fits.
    expect(texts(answer({ plan: null, last: null }))).toContain(
      T('draw_none_short')
    );
    const free = plan.rows.map(x => ({ ...x, p: null }));
    expect(texts(answer({ prices: null, plan: { rows: free } }))).toContain(
      T('draw_no_price')
    );
  });

  it('a sale, the reserve, a guess and a price below zero have their word', () => {
    // The words in the drawing and under it, and "Hoe lees ik dit?".
    const shape = (r: unknown): string => {
      const s = draw(r);
      const how = s
        .byId('tdShape')
        .querySelectorAll('details p')
        .slice(5)
        .map(x => read(x.textContent));
      return [...words(s), ...under(s), ...how].join(' ');
    };
    const plain = shape(answer());
    for (const k of ['name_sell', 'name_dis', 'lg_est', 'how_res', 'how_below'])
      expect(plain).not.toContain(T(k));
    const { plan, last, prices } = answer().status;
    const rows = (over: object) => ({
      rows: plan.rows.map(x => ({ ...x, ...over })),
    });
    expect(shape(answer({ plan: rows({ a: 'D2400', tr: 1 }) }))).toContain(
      T('short_sell')
    );
    expect(shape(answer({ plan: rows({ a: 'D800' }) }))).toContain(
      T('short_dis')
    );
    const res = shape(answer({ last: { ...last, res: 30 } }));
    expect(res).toContain(T('lg_res', { pct: 30 }));
    expect(res).toContain(T('how_res'));
    const guess = shape(answer({ plan: rows({ g: 1 }), prices: null }));
    expect(guess).toContain(T('lg_est'));
    const below = shape(
      answer({
        prices: {
          ...prices,
          days: prices.days.map(d => ({ ...d, q: d.q.map(p => p - 0.2) })),
        },
      })
    );
    expect(below).toContain(T('how_below'));
  });

  it('a day of 25 and of 23 hours is as wide as any other', () => {
    for (const [now, n] of [
      [new Date(2026, 9, 25, 14, 5).getTime(), 100],
      [new Date(2027, 2, 28, 14, 5).getTime(), 92],
    ] as const) {
      const d = new Date(now);
      const d0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      const r = answer(
        {
          prices: {
            intervalMin: 15,
            days: [
              { start: d0, q: Array.from({ length: n }, (_, i) => price(i)) },
            ],
          },
          plan: null,
          last: null,
        },
        {
          today: Array.from({ length: Math.floor((now - d0) / Q) }, (_, i) => ({
            t: d0 + i * Q,
            soc: 50,
            w: 0,
          })),
        }
      );
      const s = draw(r, { nowMs: now });
      expect(svg(s).attrs['aria-valuemax']).toBe(String(n - 1));
      expect(
        svg(s)
          .all()
          .find(x => x.attrs.class === 'td-bars')!
          .all()
          .filter(x => x.tag === 'rect')
      ).toHaveLength(n);
      // The hours are where they are: "06" further on, or earlier.
      const six = svg(s)
        .all()
        .find(x => x.textContent === '06')!;
      const { x, w } = frame(s);
      expect(Number(six.attrs.x)).toBeCloseTo(x + (w * (24 + (n - 96))) / n, 0);
      send(s, 'keydown', { key: 'Home' });
      expect(say(s)).toMatch(/^00:00: /);
      send(s, 'keydown', { key: 'End' });
      expect(say(s)).toMatch(/^23:45: /);
    }
  });
});

describe('a moment that is chosen', () => {
  it('with the arrow keys, from now; Escape goes back', () => {
    const s = draw(answer());
    expect(send(s, 'keydown', { key: 'ArrowRight' }).prevented).toBe(true);
    expect(say(s)).toMatch(/^17:45: de accu levert aan het huis, 60 % vol/);
    expect(svg(s).attrs['aria-valuenow']).toBe('71');
    expect(read(svg(s).attrs['aria-valuetext']!)).toMatch(/^17:45: de accu/);
    send(s, 'keydown', { key: 'ArrowLeft' });
    send(s, 'keydown', { key: 'ArrowLeft' });
    expect(say(s)).toMatch(/^17:15: de accu leverde 400 W, 74 % vol/);
    send(s, 'keydown', { key: 'PageDown' });
    expect(say(s)).toMatch(/^16:15: /);
    expect(mark(s).attrs.display).toBe('inline');
    send(s, 'keydown', { key: 'Escape' });
    expect(say(s)).toMatch(/^Nu: /);
    expect(mark(s).attrs.display).toBe('none');
    // Another key is left to the page, and Escape when nothing is chosen.
    expect(send(s, 'keydown', { key: 'Tab' }).prevented).toBe(false);
    expect(send(s, 'keydown', { key: 'Escape' }).prevented).toBe(false);
  });

  it('with a tap; and a button goes back to now', () => {
    const s = draw(answer());
    send(s, 'click', { clientX: px(s, 12) });
    expect(say(s)).toMatch(
      /^03:00: de accu laadde met 2,3 kW, 40 % vol Stroom kostte toen € 0,\d{3} per kWh: heel goedkoop\./
    );
    // Said aloud: a tap gives a screen reader no new value of its own.
    const box = s.byId('tdShape').querySelector('.td-say')!;
    expect(box.attrs['aria-live']).toBe('polite');
    expect(say(s)).not.toContain(T('hint'));
    s.byId('tdShape').press(T('back_now'));
    expect(say(s)).toMatch(/^Nu: /);
    // Beside the drawing: the first and the last quarter.
    send(s, 'click', { clientX: -20 });
    expect(say(s)).toMatch(/^00:00: /);
    send(s, 'click', { clientX: 9999 });
    expect(say(s)).toMatch(/^23:45: /);
  });

  const withPointer = (): SettingsPage => {
    const s = draw(answer());
    // As in a browser: known before the shape is drawn.
    s.page.PointerEvent = function PointerEvent() {};
    s.page.load(s.homey);
    return s;
  };

  it('with a finger: a tap, or a slide sideways; up and down scrolls', () => {
    const s = withPointer();
    expect(svg(s).listeners.click).toBeUndefined();
    const finger = (type: string, i: number, y = 100): Ev =>
      send(s, type, {
        pointerId: 1,
        pointerType: 'touch',
        clientX: px(s, i),
        clientY: y,
      });
    finger('pointerdown', 20);
    finger('pointerup', 20);
    expect(say(s)).toMatch(/^05:00: /);
    // Sideways: it follows the finger.
    finger('pointerdown', 20);
    finger('pointermove', 40, 104);
    expect(say(s)).toMatch(/^10:00: /);
    finger('pointermove', 48, 104);
    finger('pointerup', 48, 104);
    expect(say(s)).toMatch(/^12:00: /);
    // Up: the page scrolls, and the browser takes the finger back.
    finger('pointerdown', 20);
    finger('pointermove', 21, 60);
    finger('pointercancel', 21, 60);
    finger('pointerup', 21, 60);
    expect(say(s)).toMatch(/^12:00: /);
    finger('pointerdown', 20);
    finger('pointerup', 21, 60);
    expect(say(s)).toMatch(/^12:00: /);
  });

  it('with a mouse: what it is over, and back when it leaves', () => {
    const s = withPointer();
    const mouse = (type: string, i: number): Ev =>
      send(s, type, {
        pointerId: 2,
        pointerType: 'mouse',
        clientX: px(s, i),
        clientY: 50,
      });
    mouse('pointermove', 12);
    expect(say(s)).toMatch(/^03:00: /);
    mouse('pointerleave', 12);
    expect(say(s)).toMatch(/^Nu: /);
    // One that was clicked stays, also after a look somewhere else.
    mouse('pointerdown', 30);
    mouse('pointerup', 30);
    mouse('pointermove', 50);
    expect(say(s)).toMatch(/^12:30: /);
    mouse('pointerleave', 50);
    expect(say(s)).toMatch(/^07:30: /);
  });

  it('stays over the next answer; at now it follows the reading', () => {
    const s = draw(answer());
    send(s, 'keydown', { key: 'Home' });
    s.page.load(s.homey);
    expect(say(s)).toMatch(/^00:00: /);
    s.api['GET /ems/now'] = () => ({ ...GIVES, socketW: -900, socPct: 62 });
    s.page.refreshNow(s.homey);
    expect(say(s)).toMatch(/^00:00: /);
    send(s, 'keydown', { key: 'Escape' });
    expect(say(s)).toMatch(/^Nu: de accu levert 900 W aan het huis, 62 % vol/);
    s.api['GET /ems/now'] = () => ({ ...GIVES, socketW: -300, socPct: 61 });
    s.page.refreshNow(s.homey);
    expect(say(s)).toMatch(/^Nu: de accu levert 300 W aan het huis, 61 % vol/);
  });

  it('Morgen: the plan of tomorrow, what power costs then, and any time of it', () => {
    const s = draw(answer());
    const days = s.byId('planDays');
    expect(days.hidden).toBe(false);
    const on = (): Array<string | undefined> =>
      days.querySelectorAll('button').map(b => b.attrs['aria-pressed']);
    expect(on()).toEqual(['true', 'false', 'false']);
    send(s, 'keydown', { key: 'Home' });
    days.press('Morgen');
    expect(on()).toEqual(['false', 'true', 'false']);
    expect(days.querySelectorAll('button')[1]!.focused).toBe(true);
    expect(svg(s).attrs['aria-label']).toBe(T('aria_tomorrow'));
    expect(say(s)).toMatch(/^Stroom is het goedkoopst om 04:00/);
    expect(say(s)).toContain(T('hint_day'));
    expect(
      svg(s)
        .all()
        .some(x => x.attrs.class === 'td-now')
    ).toBe(false);
    send(s, 'click', { clientX: px(s, 12) });
    expect(say(s)).toMatch(/^03:00: de accu laadt uit het net, 56 % vol/);
    // The next answer keeps the day that was chosen.
    s.page.load(s.homey);
    expect(on()).toEqual(['false', 'true', 'false']);
    s.byId('tdShape').press(T('back_day'));
    expect(say(s)).toMatch(/^Stroom is het goedkoopst/);
    days.press('Vandaag');
    expect(say(s)).toMatch(/^Nu: /);
  });

  it('leaving the tab: now of today again, as its folds close', () => {
    const s = draw(answer());
    s.byId('planDays').press('Morgen');
    send(s, 'keydown', { key: 'Home' });
    expect(say(s)).toMatch(/^00:00: /);
    s.page.showTab(s.homey, 'schedule');
    s.page.showTab(s.homey, 'overview');
    expect(svg(s).attrs['aria-label']).toBe(T('aria_today'));
    expect(say(s)).toMatch(/^Nu: /);
  });

  it('a battery that gives no data: not told as if it is measured now', () => {
    const away = { old: false, sinceMs: at(14), chargesW: null };
    const s = draw(answer(), { now: { ...GIVES, batteryAway: away } });
    expect(say(s)).toMatch(
      /^Nu: geen nieuwe gegevens van de accu; hij was 63 % vol Stroom kost nu/
    );
    s.api['GET /ems/now'] = () => ({
      ...GIVES,
      socPct: null,
      batteryAway: away,
    });
    s.page.refreshNow(s.homey);
    expect(say(s)).toMatch(/^Nu: geen nieuwe gegevens van de accu/);
  });

  it('Morgen before its prices are in: that, and when they come', () => {
    const { prices, plan } = answer().status;
    const s = draw(
      answer({
        prices: { ...prices, days: prices.days.slice(0, 1) },
        plan: { rows: plan.rows.slice(0, 26) },
      })
    );
    s.byId('planDays').press('Morgen');
    const box = s.byId('tdShape');
    expect(read(box.textContent)).toBe(
      nl('settings.overview.chart_no_tomorrow')
    );
    s.byId('planDays').press('Vandaag');
    expect(svg(s)).toBeDefined();
  });

  it('in Schaduw it says what the app would do, and what the battery did', () => {
    const s = draw({
      ...answer({ steer: { mode: 'shadow', selfMode: 'device' } }),
      mode: 'shadow',
    });
    send(s, 'keydown', { key: 'ArrowRight' });
    expect(say(s)).toMatch(/^17:45: de accu zou leveren aan het huis/);
    send(s, 'keydown', { key: 'Home' });
    expect(say(s)).toMatch(/^00:00: de accu was leeg \(10 %\)/);
  });
});

describe('the top: what it does, why, and what comes', () => {
  const top = (s: SettingsPage): FakeEl => s.byId('ovNowCard');
  const folds = (x: FakeEl): string[] =>
    x.querySelectorAll('summary').map(y => read(y.textContent));
  const SENTENCE =
    'De accu levert aan het huis tot 24:00; daarna bewaart hij zijn lading tot morgen 01:30.';

  it('it does what the plan says: the sentence here, the why in one fold', () => {
    const s = draw(answer());
    // 0.7.2: beside the battery: what it does, its charge, the price; the plan
    // under both.
    const side = top(s).querySelector('.bt-side')!;
    expect(side.children.map(x => read((x as FakeEl).textContent))).toEqual([
      'Je accu levert 620 W aan het huis',
      '63 % vol bijgewerkt 0 s geleden',
      'Stroom is nu heel duur.',
      '', // "Leeg rond": not known here
      'ondergrens 10 %',
    ]);
    expect(read(top(s).querySelector('.td-sub')!.textContent)).toBe(
      `${SENTENCE} ${T('same')}`
    );
    // Said once on the whole tab.
    expect(s.byId('tdSentence').hidden).toBe(true);
    expect(folds(top(s))).toEqual([T('why_title')]);
    const why = read(top(s).querySelector('details')!.textContent);
    expect(why).toContain('Het huis vraagt ± 4,9 kWh; de accu levert daarvan');
    expect(why).toContain('De app stuurt: zoals gepland tot 24:00');
    expect(why).toContain(nl('settings.overview.mode_why_live'));
  });

  it('the sun charges it, a cloud, the sun again: the sentence goes along', () => {
    const SUN = {
      ...GIVES,
      socketW: 900,
      batteryW: 850,
      p1W: -30,
      pvAcW: 1500,
    };
    const s = draw(answer(), { now: SUN });
    const said = (): string => read(s.byId('tdSentence').textContent);
    const see = (now: object): void => {
      s.api['GET /ems/now'] = () => now;
      s.page.refreshNow(s.homey);
    };
    // The plan holds all the while: at one place, right under the battery, and
    // not again at the day.
    const once = (): string => {
      expect(s.byId('tdSentence').hidden).toBe(true);
      const sub = read(top(s).querySelector('.td-sub')!.textContent);
      expect(sub).toBe(`${said()} ${T('same')}`);
      return said();
    };
    const first = once();
    expect(first).toBe(
      'De accu laadt nu met eigen zon en levert later aan het huis, tot 24:00; daarna bewaart hij zijn lading tot morgen 01:30.'
    );
    see(GIVES);
    expect(once()).toBe(SENTENCE);
    see({ ...SUN, socketW: 5, batteryW: 0 });
    expect(once()).toMatch(/^De accu staat nu stil en levert later aan het/);
    see(SUN);
    expect(once()).toBe(first);
  });

  // The heading right above it says what it does now.
  it('Eenvoudig: only what comes next, with what it waits for', () => {
    const short = (r: unknown, now: object): string => {
      const s = draw(r, { now, level: 'simple' });
      expect(s.byId('tdSentence').hidden).toBe(true);
      return read(top(s).querySelector('.td-sub .sh-short')!.textContent);
    };
    const SUN = {
      ...GIVES,
      socketW: 900,
      batteryW: 850,
      p1W: -30,
      pvAcW: 1500,
    };
    expect(short(answer(), SUN)).toBe('Levert later aan het huis, tot 24:00.');
    expect(short(answer(), GIVES)).toBe(
      'Levert aan het huis tot 24:00; dan bewaart hij zijn lading tot morgen 01:30, daarna laadt hij.'
    );
    // Nothing planned after that: then it ends there.
    const { last } = answer().status as { last: { blocks: string } };
    const blocks = last.blocks.split(' · ');
    const two = { ...last, blocks: blocks.slice(0, 2).join(' · ') };
    expect(short(answer({ last: two }), GIVES)).toBe(
      'Levert aan het huis tot 24:00; dan bewaart hij zijn lading tot morgen 01:30.'
    );
    // Full in the night, and in the evening it supplies the house again.
    const day = {
      ...last,
      blocks: blocks
        .slice(0, 2)
        .concat('16-12 01:30-17:00 SELF 40%')
        .join(' · '),
    };
    expect(short(answer({ last: day }), GIVES)).toMatch(
      /tot morgen 01:30, daarna levert hij\.$/
    );
  });

  // 0.6.11 had it in sight: a green "gelijk".
  it('that it does what the plan says is said in green, and a tap opens why', () => {
    const sign = (s: SettingsPage): FakeEl | null =>
      top(s).querySelector('.td-same');
    const s = draw(answer());
    const b = sign(s)!;
    expect(b.tag).toBe('button');
    // The sign "=" and its words, behind the sentence.
    expect(b.querySelectorAll('svg')).toHaveLength(1);
    expect(read(b.textContent)).toBe(T('same'));
    expect(b.attrs.title).toBe(nl('settings.overview.sign_same_help'));
    const css = readFileSync('settings/index.html', 'utf8');
    expect(css).toMatch(/\.td \.td-same \{[^}]*color: #1d6b40;/);
    // At least 44 px for a thumb: 20 px of text and 13 px on both sides.
    expect(css).toMatch(/\.td \.td-same::after \{[^}]*inset: -13px -8px;/);
    const why = top(s).querySelector('details')!;
    expect(why.open).toBe(false);
    expect(b.attrs['aria-expanded']).toBe('false');
    b.fire('click');
    expect(why.open).toBe(true);
    expect(b.attrs['aria-expanded']).toBe('true');
    // The next reading keeps it open, and a tap closes it.
    s.page.refreshNow(s.homey);
    expect(top(s).querySelector('details')!.open).toBe(true);
    expect(sign(s)!.attrs['aria-expanded']).toBe('true');
    sign(s)!.fire('click');
    expect(top(s).querySelector('details')!.open).toBe(false);
    // In Schaduw the app did not do it: the same as its plan.
    const paper = draw({
      ...answer({ steer: { mode: 'shadow', selfMode: 'device' } }),
      mode: 'shadow',
    });
    expect(read(sign(paper)!.textContent)).toBe(T('same_would'));
    // Something else, no contact, or no plan: no such sign.
    const other = { ...GIVES, socketW: 1094, batteryW: 1050, p1W: 3702 };
    expect(sign(draw(answer(), { now: other }))).toBeNull();
    const away = { old: false, sinceMs: at(14), chargesW: null };
    expect(
      sign(draw(answer(), { now: { ...GIVES, batteryAway: away } }))
    ).toBeNull();
    expect(sign(draw(answer({ last: null, plan: null })))).toBeNull();
  });

  it('it does something else: in sight, and the sentence at the plan', () => {
    const now = { ...GIVES, socketW: 1094, batteryW: 1050, p1W: 3702 };
    const s = draw(answer(), { now });
    expect(read(top(s).querySelector('.bt-price')!.textContent)).toBe(
      'Stroom is nu heel duur.'
    );
    expect(top(s).querySelector('.td-sub')).toBeNull();
    expect(s.byId('tdSentence').hidden).toBe(false);
    expect(read(s.byId('tdSentence').textContent)).toBe(SENTENCE);
    expect(folds(top(s))).toEqual(['Waarom anders?']);
    // Not in the fold: what was planned and that this is something else.
    const part = top(s).querySelector('.nw-cmp')!;
    expect(part.closest('details')).toBeNull();
    expect(read(part.textContent)).toContain('gepland: leveren aan het huis');
    expect(read(part.textContent)).toContain('anders');
  });

  // Before the first reading, or when the app gives none, the top goes by the
  // meters of the last plan run. The shape said the plan instead: 24 % and
  // "levert" under a battery of 27 % that charges.
  it('no reading of now: the shape tells what the top tells', () => {
    const s = draw(
      answer({ meters: { at: NOW - 60_000, p1W: 3702, socketW: 1094 } }),
      { now: null }
    );
    const top = read(s.byId('ovNowCard').textContent);
    expect(top).toContain('laadt 1.094 W uit het net');
    expect(top).toContain('63 %');
    expect(say(s)).toContain('Nu: de accu laadt 1.094 W uit het net, 63 % vol');
    // The first reading changes both.
    s.page.ovNow = GIVES;
    s.page.tdNow(s.homey, s.page.lastShadow);
    expect(read(s.byId('ovNowCard').textContent)).toContain('levert 620 W');
    expect(say(s)).toContain('Nu: de accu levert 620 W aan het huis');
  });

  it('the sentence is on now: not above the shape of tomorrow', () => {
    const now = { ...GIVES, socketW: 1094, batteryW: 1050, p1W: 3702 };
    const s = draw(answer(), { now });
    const said = (): boolean => !s.byId('tdSentence').hidden;
    expect(said()).toBe(true);
    s.byId('planDays').press('Morgen');
    expect(said()).toBe(false);
    s.page.refreshNow(s.homey);
    s.page.load(s.homey);
    expect(said()).toBe(false);
    s.byId('planDays').press('Vandaag');
    expect(said()).toBe(true);
  });

  it('the next reading moves the sentence with it, and the shape', () => {
    const s = draw(answer());
    s.api['GET /ems/now'] = () => ({ ...GIVES, socketW: 1094, p1W: 3702 });
    s.page.refreshNow(s.homey);
    expect(s.byId('tdSentence').hidden).toBe(false);
    expect(read(top(s).textContent)).not.toContain(SENTENCE);
    expect(say(s)).toMatch(/^Nu: de accu laadt 1\.094 W uit het net/);
    s.api['GET /ems/now'] = () => GIVES;
    s.page.refreshNow(s.homey);
    expect(s.byId('tdSentence').hidden).toBe(true);
  });

  it('charged by its own sun while it should supply the house: no two stories', () => {
    const now = {
      ...GIVES,
      socketW: 900,
      batteryW: 900,
      p1W: -10,
      pvAcW: 1500,
    };
    const s = draw(answer(), { now });
    expect(read(top(s).textContent)).toContain('laadt 900 W met eigen zon');
    expect(top(s).querySelector('.nw-same')).not.toBeNull();
    expect(read(top(s).textContent)).not.toContain(SENTENCE);
    // 0.7.2: the sentence begins with that: so it stands at the top as well.
    expect(read(top(s).querySelector('.td-sub')!.textContent)).toMatch(
      /^De accu laadt nu met eigen zon en levert later/
    );
    expect(s.byId('tdSentence').hidden).toBe(true);
  });

  it('nearly full: that it may wait stands in sight, not in the fold', () => {
    const s = draw(
      answer({
        last: { ...answer().status.last, a0: 'G2400', soc: 97 },
      }),
      { now: { ...GIVES, socPct: 97, socketW: 5, batteryW: 0 } }
    );
    const part = top(s).querySelector('.nw-cmp')!;
    expect(part.closest('details')).toBeNull();
    expect(read(part.textContent)).toContain(nl('settings.overview.full_wait'));
  });

  it('Uit: no plan, no sentence as if it goes on, and what the mode means', () => {
    const s = draw({ ...answer({ steer: { mode: 'off' } }), mode: 'off' });
    expect(top(s).querySelector('.nw-sign')).toBeNull();
    expect(read(top(s).textContent)).toContain(
      nl('settings.overview.mode_why_off')
    );
    expect(read(s.byId('planMode').textContent)).toContain(
      'Dit is het laatste plan van voordat de app uit ging'
    );
  });

  // 0.7.2: the battery that stands there (test/settings/tower.test.ts).
  it('the battery with its lines, their words and the charge beside it', () => {
    const s = draw(answer({ last: { ...answer().status.last, res: 30 } }));
    const bat = top(s).querySelector('.bt')!;
    expect(bat.className).toBe('bt bt-self');
    expect(bat.attrs['aria-label']).toBe('Je accu, 63 % vol');
    expect(read(top(s).querySelector('.td-cell strong')!.textContent)).toBe(
      '63 %'
    );
    const words = top(s).querySelectorAll('.bt-word');
    expect(words.map(x => read(x.textContent))).toEqual([
      'ondergrens 10 %',
      'reserve voor stroomuitval (noodstroomreserve) 30 %',
    ]);
    // Through the battery and out to those words, each at its own height.
    expect(bat.querySelectorAll('.bt-min')).toHaveLength(2);
    expect(bat.querySelectorAll('.bt-res')).toHaveLength(2);
    expect(read(top(s).querySelector('.td-cell')!.textContent)).toContain(
      'bijgewerkt 0 s geleden'
    );
  });

  it('a fold with the keyboard on it keeps it over the next reading', () => {
    const s = draw(answer());
    const sum = top(s).querySelector('summary')!;
    s.page.document.activeElement = sum;
    s.page.refreshNow(s.homey);
    const next = top(s).querySelector('summary')!;
    expect(next).not.toBe(sum);
    expect(next.focused).toBe(true);
    // And the shape over the next answer: the arrow keys go on.
    const old = svg(s);
    s.page.document.activeElement = old;
    s.page.load(s.homey);
    expect(svg(s)).not.toBe(old);
    expect(svg(s).focused).toBe(true);
  });
});

describe('the rest of the tab', () => {
  it('“Vandaag tot nu”: what the house runs on, the day, and how it is counted', () => {
    const card = draw(answer()).byId('ovSoFar');
    const text = read(card.textContent);
    expect(
      card.children.map(x => (x as FakeEl).id || (x as FakeEl).tag)
    ).toEqual(['h3', 'ovRuns', 'div', 'div', 'details']);
    expect(text).toContain('Het huis draait nu op:');
    expect(text).toContain('42 %');
    const fold = card.querySelector('details')!;
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      'Meterstanden en hoe dit is berekend'
    );
    expect(read(fold.textContent)).toContain(nl('settings.today.note'));
    // The first minutes of a day: only what it runs on now.
    const early = draw(answer({ today: { quarters: 0 } })).byId('ovSoFar');
    expect(early.querySelector('details')).toBeNull();
    expect(read(early.textContent)).toContain('Het huis draait nu op:');
    // Nothing known of either: hidden, until the first reading is in.
    const s = draw(answer({ today: null, last: null, plan: null }), {
      now: null,
    });
    for (const id of ['ovNowCard', 'ovSoFar', 'ovAllNow'])
      expect(s.byId(id).hidden, id).toBe(true);
    s.api['GET /ems/now'] = () => GIVES;
    s.page.refreshNow(s.homey);
    for (const id of ['ovNowCard', 'ovSoFar', 'ovAllNow'])
      expect(s.byId(id).hidden, id).toBe(false);
    expect(read(s.byId('ovAllNow').textContent)).toContain('632 W');
  });

  // 0.6.11 had it in the tiles Zon and Net, near the top.
  it('how much sun there is now, and what of it goes to the grid', () => {
    const line = (now: object): string | undefined => {
      const x = draw(answer(), {
        now: { ...GIVES, socketW: 0, batteryW: 0, ...now },
      })
        .byId('ovRuns')
        .querySelector('.now-sun');
      expect(x?.closest('[data-full]') ?? null).toBeNull();
      // Not one of the grey notes under the bar: those Eenvoudig folds away.
      expect(x?.classList.contains('muted') ?? false).toBe(false);
      return x ? read(x.textContent) : undefined;
    };
    const sun = { pvAcW: 1562, pvDcW: 0 };
    expect(line({ ...sun, houseW: 284, socketW: 355, p1W: -923 })).toBe(
      'Zon 1.562 W, waarvan 923 W naar het net'
    );
    // Nothing goes out, or no more than the meter breathes.
    for (const p1W of [40, 0, -12, null])
      expect(line({ ...sun, houseW: 1562, p1W })).toBe('Zon 1.562 W');
    // The panels on the battery, that passes it on.
    expect(
      line({ pvAcW: 0, pvDcW: 800, houseW: 300, socketW: -790, p1W: -490 })
    ).toBe('Zon 800 W, waarvan 490 W naar het net');
    // What it sells out of its store is no sun.
    expect(
      line({ pvAcW: 400, pvDcW: 0, houseW: 300, socketW: -800, p1W: -900 })
    ).toBe('Zon 400 W, waarvan 100 W naar het net');
    expect(
      line({ pvAcW: 0, pvDcW: 0, houseW: 300, socketW: -800, p1W: -500 })
    ).toBeUndefined();
    // No meter of the sun: nothing said.
    expect(line({ pvAcW: null, pvDcW: null })).toBeUndefined();
  });

  it('now under the drawing: the sun as it is measured', () => {
    const s = draw(answer(), {
      now: { ...GIVES, pvAcW: 180, pvDcW: 45 },
    });
    expect(say(s)).toContain('Zon 225 W (gemeten).');
  });

  it('“Vandaag tot nu”: not the numbers of yesterday while no plan run gets through', () => {
    // Homey does not answer since 22:00: the last numbers are those of then.
    const mine = answer().status.today;
    const stale = (day: number) =>
      draw(
        answer(
          { today: { ...mine, dayS: at(0, 0, day) / 1000 }, lastError: 'x' },
          { today: [] }
        ),
        { now: null }
      ).byId('ovSoFar');
    const card = stale(23);
    expect(card.hidden).toBe(true);
    expect(read(card.textContent)).not.toContain('8,20 kWh');
    // Of today they stand there, with an error as well.
    expect(stale(24).hidden).toBe(false);
    expect(read(stale(24).textContent)).toContain('8,20 kWh');
  });

  it('the drawings: the row of today, both days, and the steps', () => {
    const card = draw(answer())
      .byId('overviewMore')
      .querySelector('.ds-today')!;
    const kinds = (x: FakeEl): string[] =>
      x
        .all()
        .filter(y => y.tag === 'svg')
        .map(y => (y.attrs.class ?? '').split(' ').at(-1)!);
    expect(kinds(card.querySelector('.ds-row')!)).toEqual([
      'ds-sun',
      'ds-price',
    ]);
    expect(card.querySelectorAll('.ds-daycell')).toHaveLength(2);
    expect(
      card.querySelectorAll('.ds-steps').map(x => kinds(x).length)
    ).toEqual([4, 5]);
  });

  it('what only Uitgebreid shows: the numbers and the lists, no explanation', () => {
    const s = draw(answer());
    const box = today(s);
    const full = box
      .all()
      .filter(x => x.attrs['data-full'])
      .map(x => x.attrs['data-full']!);
    expect(new Set(full)).toEqual(new Set(['now', 'paper']));
    // Named at the end of the sheet, once each.
    s.byId('shLevel').fire('click');
    expect(read(s.byId('shMore').textContent)).toContain(
      'Met Uitgebreid zie je hier ook: '
    );
    for (const k of ['now', 'paper'])
      expect(
        read(s.byId('shMore').textContent).split(nl(`settings.shell.full_${k}`))
      ).toHaveLength(2);
    // Every other fold with an explanation is there for everybody.
    const open = box
      .querySelectorAll('details')
      .filter(x => !x.closest('[data-full]'))
      .map(x => read(x.querySelector('summary')!.textContent));
    for (const want of [
      T('why_title'),
      T('how_title'),
      nl('settings.planview.fold_calc'),
      nl('settings.planview.more_title'),
      nl('settings.today.more'),
    ])
      expect(open, want).toContain(want);
  });

  // 0.6.11 drew the day per quarter as soon as there were prices, also
  // without a plan: no grid meter yet, or the first day of a new user.
  it('no plan yet, but prices and measurements: the day is drawn all the same', () => {
    const none = { last: null, plan: null, reasons: null };
    for (const [why, status] of Object.entries({
      'no grid meter': {
        ...none,
        lastError: 'geen netmeting gekozen',
        errorCode: 'no_grid',
      },
      'the first day': {
        ...none,
        lastError: 'wacht op de eerste volle dag',
        errorCode: 'profile_wait',
        wait: { atMs: at(0, 6, 26), quartersToday: 70, need: 90 },
      },
      'just started': { ...none, lastRunAt: null },
    })) {
      const s = draw(answer(status));
      expect(svg(s), why).toBeDefined();
      expect(
        svg(s)
          .all()
          .find(x => x.attrs.class === 'td-bars')!
          .all()
          .filter(x => x.tag === 'rect'),
        why
      ).toHaveLength(96);
      expect(words(s), why).toContain(T('draw_none_short'));
      expect(under(s), why).toContain('laadt');
      // One drawing, and no second one in a fold (0.7.1).
      expect(
        today(s)
          .all()
          .filter(x => x.attrs.class === 'td-svg'),
        why
      ).toHaveLength(1);
    }
  });

  // It stood under the plan of 0.6.11 for everybody; now it stands with what
  // the battery brings, and a new user has nothing of that yet.
  it('where the euros per day are is said once, also before there are any', () => {
    const where = read(nl('settings.cost.moved'));
    const times = (r: object): number =>
      read(today(draw(r)).textContent).split(where).length - 1;
    expect(times(answer({}, { report: { evaluation: [] } }))).toBe(1);
    expect(times(answer({ last: null, plan: null, lastRunAt: null }))).toBe(1);
    const day = (net: number): object => ({ net, cost: net, socEnd: 30 });
    const evaluation = [
      {
        v: 4,
        date: '2026-12-23',
        quarters: 96,
        planned: 96,
        socStart: 30,
        measured: day(2.1),
        actual: day(2.2),
        app: day(2),
        self: day(2.3),
        none: { cost: 2.5 },
        houseKwh: 9.5,
        meanPrice: 0.3,
      },
    ];
    expect(times(answer({}, { report: { evaluation } }))).toBe(1);
  });

  it('nothing measured and no prices: no empty drawing', () => {
    const s = draw(
      answer(
        { last: null, plan: null, prices: null, lastRunAt: null },
        { today: [] }
      )
    );
    expect(today(s).querySelectorAll('#tdShape')).toHaveLength(0);
    expect(s.byId('planDays').hidden).toBe(true);
  });

  it('the app does not answer: said once, and drawn again after it', () => {
    const s = draw(answer());
    const good = s.api['GET /ems/shadow']!;
    delete s.api['GET /ems/shadow'];
    s.page.load(s.homey);
    expect(read(today(s).textContent)).toBe(
      nl('settings.notice.starting') + T('title')
    );
    expect(s.byId('planDays').hidden).toBe(true);
    s.page.refreshNow(s.homey); // must not trip over what is gone
    s.api['GET /ems/shadow'] = good;
    s.page.load(s.homey);
    expect(svg(s)).toBeDefined();
    expect(read(s.byId('ovNowCard').textContent)).toContain('levert 620 W');
  });

  it('the wide window: two columns, and a shape as wide as the first one', () => {
    const width = (tab?: number): number[] =>
      svg(draw(answer(), tab ? { tab } : {}))
        .attrs.viewBox!.split(' ')
        .slice(2)
        .map(Number);
    // 0.7.2: 318 and 402 high before it.
    expect(width()).toEqual([343, 137]);
    const high = width(1000)[1]!;
    expect(high).toBeLessThan(170);
    expect(width(1000)).toEqual([712, high]);
    expect(width(1300)).toEqual([562, high]);
    expect(width(1920)).toEqual([762, high]);
    const html = readFileSync('settings/index.html', 'utf8');
    expect(html).toMatch(
      /\.hbm-tab \.td \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1\.35fr\) minmax\(0, 1fr\);/
    );
  });

  it('a jump to the plan ends at its heading, inside the same tab', () => {
    const s = draw(answer());
    let seen = 0;
    (s.byId('planTitle') as unknown as Ev).scrollIntoView = () => seen++;
    (s.page.ovGo(s.homey, 'plan') as FakeEl).fire('click');
    s.timeouts();
    expect(s.page.activeTab).toBe('overview');
    expect(seen).toBeGreaterThan(0);
  });
});
