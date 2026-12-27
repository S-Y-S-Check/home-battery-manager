import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.1, the owner on 26-12-2026 about "De dag van je accu" on tab Vandaag:
 * "Ik mis de informatie over de (verwachte) zonopbrengst in de grafiek", and
 * the price should have the clear colours it has on Inzicht. So: the sun in a
 * strip of its own between the battery and the prices, measured left of now
 * and expected right of it, on one scale with the use; nothing is drawn or
 * promised without panels or a forecast; and each price bar in the colour the
 * other charts give it. In both levels, today and tomorrow.
 * 0.7.2 (PB135): the numbers of the sun and the use stand in the legend, how
 * strong the sun gets as well: with the part of it that has that strength.
 */

const read = (x: string): string => x.replace(/\u00a0/g, ' ');
const Q = 900_000;
const at = (h: number, m = 0, day = 24): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(12, 40);
const T = (k: string, map: Record<string, string> = {}): string =>
  Object.entries(map).reduce(
    (x, [n, v]) => x.replaceAll(`{${n}}`, v),
    nl(`settings.day.${k}`)
  );
/** Cheap at night, dear in the evening. */
const price = (i: number): number =>
  0.24 + 0.06 * Math.sin(((i - 40) / 96) * 2 * Math.PI);
/** A winter sun from 9 to 16 o'clock, `top` W at half past twelve. */
const shine = (i: number, top: number): number =>
  i < 36 || i >= 64
    ? 0
    : Math.round(top * Math.sin(((i - 35.5) / 28) * Math.PI));

interface Day {
  top?: number;
  measured?: boolean;
  planes?: object[];
  price?: (i: number) => number;
  days?: object[];
  guess?: object;
  g?: number;
  steer?: string;
}
function answer(d: Day = {}): Record<string, unknown> {
  const top = d.top ?? 160;
  const cost = d.price ?? price;
  const first = 50; // 12:30
  return {
    status: {
      last: { a0: 'SELF', soc: 60, soc0: 60, res: 0, min: 10, max: 100 },
      plan: {
        rows: Array.from({ length: 96 * 2 - first }, (_, k) => {
          const i = (first + k) % 96;
          const w = shine(i, top);
          return {
            t: at(0) + (first + k) * Q,
            a: 'SELF',
            soc: Math.max(10, 60 - k * 0.5),
            p: cost(i),
            rw: Math.round(w * 0.6),
            dw: w - Math.round(w * 0.6),
            ...(d.g ? { g: 1 } : {}),
          };
        }),
      },
      prices: {
        intervalMin: 15,
        days:
          d.days ??
          [24, 25].map(x => ({
            date: `2026-12-${x}`,
            start: at(0, 0, x),
            q: Array.from({ length: 96 }, (_, i) => cost(i)),
          })),
      },
      ...(d.guess ? { guess: d.guess } : {}),
      profile: { werkdag: Array(24).fill(400), weekend: Array(24).fill(400) },
      steer: { mode: 'live', live: { active: true } },
    },
    solar: {
      planesSet: 2,
      planes: d.planes ?? [
        { name: 'Dak', todayKwh: 0.41, tomorrowKwh: 0.32 },
        { name: 'Accu', todayKwh: 0.1, tomorrowKwh: 0.07 },
      ],
    },
    today: Array.from({ length: first }, (_, i) => ({
      t: at(0) + i * Q,
      soc: 60,
      w: 0,
    })),
    sun:
      d.measured === false
        ? []
        : Array.from({ length: first }, (_, i) => ({
            t: at(0) + i * Q,
            w: shine(i, top),
          })),
  };
}

function draw(r: unknown, day = 'today'): SettingsPage {
  const s = openSettings({ nowMs: NOW, nested: true });
  s.page.activeTab = 'overview';
  s.page.tdDay = day;
  s.api['GET /ems/shadow'] = () => r;
  s.api['GET /ems/now'] = () => null;
  s.page.load(s.homey);
  return s;
}
const all = (s: SettingsPage): FakeEl[] => s.byId('tdShape').all();
const by = (s: SettingsPage, cls: string): FakeEl[] =>
  all(s).filter(x => x.attrs.class === cls);
/** The legend, a line per colour; what stands together is one. */
const legend = (s: SettingsPage): string[] =>
  (s.byId('tdShape').querySelector('.td-legend')?.children ?? []).map(x =>
    read((x as FakeEl).textContent)
  );
/** What the legend says of the sun: measured, expected, and how much. */
const sunKey = (s: SettingsPage): string[] =>
  legend(s).filter(x => x.startsWith('zon,'));
/** The words in the drawing. */
const words = (s: SettingsPage): string[] =>
  all(s)
    .filter(x => x.tag === 'text')
    .map(x => read(x.textContent));
/** The lane of the sun and the use: its foot, and how high it is. */
const foot = (s: SettingsPage): number =>
  Math.max(...points(by(s, 'td-sol-was')[0]!).map(p => p[1]!));
const LANE = 24;
const story = (s: SettingsPage): string => read(s.byId('tdStory').textContent);
/** The points of a path: [x, y]. */
const points = (x: FakeEl): number[][] =>
  x.attrs
    .d!.replace(/Z$/, '')
    .split(/[ML]/)
    .filter(Boolean)
    .map(p => p.split(' ').map(Number));
const nowX = (s: SettingsPage): number => Number(by(s, 'td-now')[0]!.attrs.x1);

describe('the sun of the day', () => {
  it('left of now as measured, right of it as expected, not the same look', () => {
    const s = draw(answer());
    const [was, will] = [by(s, 'td-sol-was'), by(s, 'td-sol-will')];
    expect([was.length, will.length]).toEqual([1, 1]);
    const x = nowX(s);
    expect(Math.max(...points(was[0]!).map(p => p[0]!))).toBeLessThanOrEqual(x);
    // From the quarter of now on, to the end of the day.
    const from = points(will[0]!).map(p => p[0]!);
    expect(Math.min(...from)).toBeGreaterThan(x - 4);
    expect(Math.max(...from)).toBe(Number(by(s, 'td-zero').at(-1)!.attrs.x2));
    // Not a colour alone: what is expected has a dashed edge.
    expect(by(s, 'td-sol-edge')).toHaveLength(1);
    expect(by(s, 'td-sol-edge td-sol-dash')).toHaveLength(1);
    const css = readFileSync('settings/index.html', 'utf8');
    expect(css).toMatch(/\.td-sol-dash \{[^}]*stroke-dasharray/);
    // Its name on the left.
    expect(words(s)).toContain(T('axis_sun'));
  });

  it('the total in the legend is the number at “Zon, prijs en weer”', () => {
    for (const [day, kwh, said] of [
      [
        'today',
        '0,51 kWh',
        'zon, gemeten (hoogstens 160 W)|zon, verwacht (hele dag 0,51 kWh)',
      ],
      [
        'tomorrow',
        '0,39 kWh',
        'zon, verwacht (hele dag 0,39 kWh, hoogstens 160 W)',
      ],
      [
        'both',
        '0,39 kWh',
        'zon, gemeten|zon, verwacht (morgen 0,39 kWh, hoogstens 160 W)',
      ],
    ] as const) {
      const s = draw(answer(), day);
      expect(sunKey(s).join('|'), day).toBe(said);
      // Not once more in the drawing.
      expect(words(s).join()).not.toContain('kWh');
      expect(read(s.byId('overviewMore').textContent)).toContain(kwh);
      expect(story(s)).toContain(
        T(day === 'both' ? 'sun_day_next' : 'sun_day', { kwh })
      );
    }
  });

  it('how strong it gets is in the legend, with a word: not a loose number', () => {
    // Beside the drawing "1,9 kW" was read as the sun of now (two viewers).
    const s = draw(answer({ top: 1900 }));
    expect(words(s).filter(x => /W$/.test(x))).toEqual([]);
    expect(sunKey(s)[0]).toBe('zon, gemeten (hoogstens 1,9 kW)');
    expect(legend(s)).toContain(T('lg_use', { w: '400 W' }));
    // Tomorrow is weaker than today: from now through tomorrow it says that of
    // tomorrow, beside the total of tomorrow.
    const r = answer({ top: 1900 });
    const st = r.status as { plan: { rows: Array<Record<string, number>> } };
    st.plan.rows.forEach(x => {
      if (x.t! < at(0, 0, 25)) return;
      x.rw = Math.min(x.rw!, 300);
      x.dw = 0;
    });
    expect(sunKey(draw(r, 'both')).at(-1)).toMatch(/hoogstens 300 W\)$/);
    expect(sunKey(draw(r))[0]).toMatch(/hoogstens 1,9 kW\)$/);
  });

  it('how strong stands with the part that has it, not with a total it can not make', () => {
    // On a dark evening it said "zon, verwacht (hele dag 1,48 kWh, hoogstens
    // 95 W)": 95 W is what was measured, and in eight hours no 1,48 kWh.
    const day = (was: number, will: number): string[] => {
      const r = answer({
        top: was,
        planes: [{ todayKwh: 1.48, tomorrowKwh: 1.5 }],
      });
      const st = r.status as { plan: { rows: Array<Record<string, number>> } };
      st.plan.rows.forEach((x, k) => {
        x.rw = k < 14 ? will : 0;
        x.dw = 0;
      });
      return sunKey(draw(r));
    };
    const total = 'zon, verwacht (hele dag 1,48 kWh)';
    expect(day(95, 0)).toEqual(['zon, gemeten (hoogstens 95 W)', total]);
    // More than was measured, and still far too little for that total.
    expect(day(95, 110)).toEqual(['zon, gemeten (hoogstens 95 W)', total]);
    // The strongest is still to come.
    expect(day(95, 320)).toEqual([
      'zon, gemeten',
      'zon, verwacht (hele dag 1,48 kWh, hoogstens 320 W)',
    ]);
  });

  it('tomorrow: only what is expected', () => {
    const s = draw(answer(), 'tomorrow');
    expect(by(s, 'td-sol-was')).toHaveLength(0);
    expect(by(s, 'td-sol-will')).toHaveLength(1);
    expect(story(s)).not.toContain('Tot nu');
  });

  it('on one scale with the use, whichever is the most', () => {
    // 160 W beside 400 W, 3.200 W beside 400 W.
    for (const [top, share] of [
      [160, 0.4],
      [3200, 8],
    ] as const) {
      const s = draw(answer({ top }));
      const high = (cls: string): number =>
        foot(s) - Math.min(...points(by(s, cls)[0]!).map(p => p[1]!));
      expect(high('td-sol-was') / high('td-use')).toBeCloseTo(share, 1);
      expect(Math.max(high('td-sol-was'), high('td-use'))).toBeCloseTo(LANE, 0);
    }
  });

  it('each quarter as high as its number, so above the use is sun to spare', () => {
    // A big sun beside a house that asks little: at dawn 20 W, drawn as a
    // line that can be seen, stood above a use of 100 W.
    const r = answer({ top: 3200 });
    const sun = r.sun as Array<{ w: number }>;
    sun[36]!.w = 20;
    (r.status as { profile: object }).profile = {
      werkdag: Array(24).fill(100),
      weekend: Array(24).fill(100),
    };
    const s = draw(r);
    const floor = by(s, 'td-zero')[0]!.attrs;
    const [from, to] = [floor.x1, floor.x2].map(Number);
    const base = foot(s);
    const line = points(by(s, 'td-sol-was')[0]!);
    const high = (i: number): number => {
      const x = from! + ((to! - from!) * (i + 0.5)) / 96;
      return base! - line.find(p => Math.abs(p[0]! - x) < 0.02)![1]!;
    };
    const most = Math.max(...sun.map(q => q.w));
    sun.forEach((q, i) => {
      expect(high(i), String(i)).toBeCloseTo((q.w / most) * LANE, 1);
    });
    const use = base! - points(by(s, 'td-use')[0]!)[9]![1]!;
    expect(high(36)).toBeLessThan(use);
    expect(high(37)).toBeGreaterThan(use);
  });

  it('a dark day is a low line, not an empty place', () => {
    const s = draw(answer({ top: 20 }));
    const ys = points(by(s, 'td-sol-was')[0]!).map(p => p[1]!);
    // 20 W beside 400 W would be 1 pixel: any sun is at least 2.
    expect(Math.max(...ys) - Math.min(...ys)).toBe(2);
    // A forecast of nothing at all is a line too, and says so.
    const zero = draw(
      answer({ top: 0, planes: [{ todayKwh: 0, tomorrowKwh: 0 }] })
    );
    expect(by(zero, 'td-sol-will')).toHaveLength(1);
    expect(sunKey(zero)).toContain('zon, verwacht (hele dag 0,00 kWh)');
  });

  it('no panels or no forecast: nothing drawn, nothing promised', () => {
    for (const planes of [[], [{ todayKwh: null, tomorrowKwh: null }]]) {
      const s = draw(answer({ top: 0, planes }));
      expect(all(s).filter(x => /td-sol/.test(x.attrs.class ?? ''))).toEqual(
        []
      );
      const how = read(s.byId('tdShape').textContent);
      for (const k of ['how_sun', 'how_use_sun'])
        expect(how, k).not.toContain(T(k));
      expect(how).toContain(T('how_use'));
      // The lane is of the house alone.
      expect(words(s)).not.toContain(T('axis_sun'));
      expect(words(s)).toContain(T('axis_house'));
      expect(sunKey(s)).toEqual([]);
      expect(story(s)).not.toContain('De zon');
      // The use keeps the lane; without that either there is none.
      const high = (x: SettingsPage): number =>
        Number(
          all(x)
            .find(e => e.attrs.class === 'td-svg')!
            .attrs.viewBox!.split(' ')[3]
        );
      expect(by(s, 'td-use')).toHaveLength(1);
      const none = answer({ top: 0, planes });
      (none.status as { profile: unknown }).profile = null;
      expect(high(s) - high(draw(none))).toBe(LANE + 4);
    }
  });

  it('measured without a forecast, and a forecast without a meter', () => {
    const r = answer({ planes: [] });
    const st = r.status as { plan: { rows: Array<Record<string, number>> } };
    st.plan.rows.forEach(x => (x.rw = x.dw = 0));
    const was = draw(r);
    expect(by(was, 'td-sol-was')).toHaveLength(1);
    expect(sunKey(was)).toEqual(['zon, gemeten (hoogstens 160 W)']);
    expect(by(was, 'td-sol-will')).toHaveLength(0);
    // The sun of another source than the roof planes: no total to tell.
    const other = draw(answer({ planes: [] }));
    expect(by(other, 'td-sol-will')).toHaveLength(1);
    expect(sunKey(other)).toEqual([
      'zon, gemeten (hoogstens 160 W)',
      'zon, verwacht',
    ]);
    const will = draw(answer({ measured: false }));
    expect(by(will, 'td-sol-was')).toHaveLength(0);
    expect(by(will, 'td-sol-will')).toHaveLength(1);
    expect(sunKey(will)).toEqual([
      'zon, verwacht (hele dag 0,51 kWh, hoogstens 160 W)',
    ]);
  });

  it('a hole in the measurement is a hole', () => {
    const r = answer();
    r.sun = (r.sun as object[]).filter((_, i) => i < 40 || i > 43);
    expect(by(draw(r), 'td-sol-was')).toHaveLength(2);
  });

  it('is there in Eenvoudig too, drawn and told; so is the use', () => {
    const s = draw(answer());
    for (const cls of ['td-sol-was', 'td-sol-will', 'td-sol-edge', 'td-use'])
      expect(by(s, cls)[0]!.closest('[data-full]'), cls).toBeNull();
    const line = s.byId('tdShape').querySelector('.td-say .td-dim')!;
    const [sun, use] = line.children as FakeEl[];
    expect(read(sun!.textContent)).toBe('Zon 160 W (verwacht).');
    expect(sun!.closest('[data-full]')).toBeNull();
    expect(read(use!.textContent)).toBe('Verwacht verbruik 400 W.');
    expect(use!.closest('[data-full]')).toBeNull();
    // Also for who only hears it.
    const svg = all(s).find(x => x.attrs.class === 'td-svg')!;
    expect(read(svg.attrs['aria-valuetext']!)).toMatch(
      /Zon 160 W \(verwacht\)\. Verwacht verbruik 400 W\.$/
    );
  });

  it('the day in words: when there was most sun, and when it still comes', () => {
    expect(story(draw(answer()))).toContain(
      'Zon over de hele dag: 0,51 kWh verwacht. Tot nu was er de meeste zon om 12:15: 160 W. De meeste zon die nog komt, wordt om 12:30 verwacht: 160 W. Het plan verwacht het meeste verbruik om 00:00: 400 W. Stroom is'
    );
  });

  it('is explained, and told apart from charging with own sun', () => {
    const s = draw(answer());
    const how = read(s.byId('tdShape').querySelector('details')!.textContent);
    expect(how).toContain(T('how_sun'));
    expect(how).toContain(T('how_use_sun'));
    expect(how).not.toContain(T('how_use'));
    expect(T('how_sun')).toContain('blauwe strepen');
    // True in the dark theme as well, where the colours are others.
    expect(T('how_sun')).not.toMatch(/lichtgeel|donkergeel/);
  });
});

describe('the price in the colours of Inzicht', () => {
  /** The bars, those of before now first, in a group of their own. */
  const rects = (s: SettingsPage): FakeEl[] =>
    by(s, 'td-bars')[0]!
      .all()
      .filter(x => x.tag === 'rect');
  /** [the class, the colour] */
  const bars = (s: SettingsPage): string[][] =>
    rects(s).map(x => [x.attrs.class ?? '', x.attrs.fill ?? '']);
  /** The dearest and the cheapest of the day, in the drawing. */
  const amounts = (s: SettingsPage): string[] =>
    words(s).filter(x => /^[−\u2060]*(€ )?\d+,\d\d( tot |$)/.test(x));

  it('each bar has the colour the chart on Inzicht gives that quarter', () => {
    const r = answer();
    const s = draw(r);
    const fills = (x: SettingsPage): string[] => bars(x).map(b => b[1]!);
    expect(fills(s)).toHaveLength(96);
    const theirs = (
      s.page.priceChart(
        s.homey,
        (r.status as { prices: object }).prices
      ) as FakeEl
    )
      .all()
      .filter(x => x.tag === 'rect')
      .map(x => x.attrs.fill!);
    expect(theirs).toHaveLength(192);
    expect(fills(s)).toEqual(theirs.slice(0, 96));
    expect(fills(draw(r, 'tomorrow'))).toEqual(theirs.slice(96));
    // Both days in one drawing: from the hour of now on.
    expect(fills(draw(r, 'both'))).toEqual(theirs.slice(48));
    // All five of them on a day like this.
    expect(new Set(bars(s).map(x => x[0])).size).toBe(5);
    // With what the dearest and the cheapest cost.
    expect(amounts(s)).toEqual(['0,30', '0,18']);
  });

  it('those of before now are paler, as all that was measured', () => {
    const s = draw(answer());
    const was = by(s, 'td-bars-was')[0]!.children;
    // Until 12:30.
    expect(was).toHaveLength(50);
    expect(readFileSync('settings/index.html', 'utf8')).toMatch(
      /\.td-bars-was \{\s*opacity: 0\.[67]/
    );
  });

  it('the bars are called price beside them, clear of the numbers', () => {
    // Green and grey are also what the battery does, right above them.
    const find = (s: SettingsPage, some: (x: string) => boolean): FakeEl[] =>
      all(s).filter(x => x.tag === 'text' && some(read(x.textContent)));
    const word = (s: SettingsPage): FakeEl | undefined =>
      find(s, x => x === T('axis_price'))[0];
    const days: Array<[string, (i: number) => number]> = [
      ['ordinary', price],
      ['flat', i => 0.27 + i / 10_000],
      ['the same all day', () => 0.27],
      ['nearly flat', i => 0.27 + i / 5_000],
      ['below zero for a while', i => (i > 50 && i < 60 ? -0.03 : price(i))],
      ['below zero all day', i => -0.05 + i / 10_000],
    ];
    for (const [name, cost] of days)
      for (const top of [160, 0]) {
        const s = draw(
          answer({ price: cost, top, planes: top ? undefined : [] })
        );
        const at = word(s)!;
        expect(at, name).toBeDefined();
        expect(at.closest('[data-full]'), name).toBeNull();
        const low = Math.max(
          ...rects(s).map(x => Number(x.attrs.y) + Number(x.attrs.height))
        );
        const y = Number(at.attrs.y);
        expect(y - 10, name).toBeGreaterThanOrEqual(low - 62);
        expect(y, name).toBeLessThanOrEqual(low + 3);
        // The amounts stand above and below it.
        const beside = find(s, x =>
          /^[−\u2060]*(€ )?\d+,\d\d( tot |$)/.test(x)
        );
        expect(
          beside.length,
          `${name}: ${words(s).join(' | ')}`
        ).toBeGreaterThan(0);
        for (const n of beside) {
          const off = Math.abs(Number(n.attrs.y) - y);
          expect(off, name).toBeGreaterThan(13);
        }
      }
    // Nothing to name without prices.
    const r = answer({ days: [] });
    const st = r.status as { plan: { rows: Array<Record<string, unknown>> } };
    st.plan.rows.forEach(x => (x.p = null));
    expect(word(draw(r))).toBeUndefined();
  });

  it('higher is still dearer: never the colour alone', () => {
    const s = draw(answer());
    const high = rects(s).map(x => Number(x.attrs.height));
    const dear = high.indexOf(Math.max(...high));
    expect(price(dear)).toBeCloseTo(0.3, 3);
    expect(high.every(h => h >= 1)).toBe(true);
  });

  it('a flat day is grey, and the legend says why', () => {
    const s = draw(answer({ price: i => 0.27 + i / 10_000 }));
    expect(new Set(bars(s).map(String))).toEqual(new Set([',#b9c3cf']));
    expect(amounts(s)).toEqual(['0,28']);
    expect(legend(s)).toContain(nl('settings.overview.lg_price_flat'));
    // Why, in "Hoe lees ik dit?" too.
    expect(read(s.byId('tdShape').textContent)).toContain(
      'dan zijn alle staafjes grijs'
    );
  });

  it('a price below zero is the cheapest colour', () => {
    const s = draw(
      answer({ price: i => (i > 50 && i < 60 ? -0.03 : price(i)) })
    );
    expect(bars(s)[55]).toEqual(['ds-pq ds-pq1', '#17663e']);
  });

  it('a guess is striped, in the colour of its own step', () => {
    const q = Array.from({ length: 96 }, (_, i) => price(i));
    const guess = { date: '2026-12-25', start: at(0, 0, 25), q, days: 7 };
    const today = { date: '2026-12-24', start: at(0), q };
    const s = draw(answer({ days: [today], guess, g: 1 }), 'tomorrow');
    const fills = bars(s).map(x => x[1]!);
    expect(fills).toHaveLength(96);
    expect(new Set(fills)).toEqual(
      new Set([1, 2, 3, 4, 5].map(n => `url(#tdEst${n})`))
    );
    // The dearest quarter in the stripes of the dearest step.
    expect(fills[64]).toBe('url(#tdEst5)');
    const pat = all(s).find(x => x.attrs.id === 'tdEst5')!;
    expect((pat.children[0] as FakeEl).attrs).toMatchObject({
      class: 'ds-pq ds-pq5',
      fill: '#c62828',
    });
    // No class of a step on the bar itself: that would paint over the stripes.
    expect(bars(s).every(x => x[0] === '')).toBe(true);
    // Behind the colours of the price, in one line with them.
    expect(legend(s)).toContain(
      nl('settings.overview.lg_price_steps') + T('lg_est')
    );
  });

  it('prices without a day to compare with: grey, and no word on cheap', () => {
    const s = draw(answer({ days: [] }));
    expect(new Set(bars(s).map(x => x[1]))).toEqual(new Set(['#b9c3cf']));
  });

  it('no orange of its own any more', () => {
    expect(readFileSync('settings/index.html', 'utf8')).not.toContain(
      '--td-pr'
    );
  });

  it('no prices: said beside the line of now, not under it', () => {
    const r = answer({ days: [] });
    const st = r.status as { plan: { rows: Array<Record<string, unknown>> } };
    st.plan.rows.forEach(x => (x.p = null));
    const s = draw(r);
    const word = all(s).find(x => x.textContent === T('draw_no_price'))!;
    const away = Math.abs(Number(word.attrs.x) - nowX(s));
    expect(away).toBeGreaterThan((T('draw_no_price').length * 6) / 2);
  });
});
