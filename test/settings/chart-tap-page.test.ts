import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.7: a tap on a chart of the settings page shows the
 * values of that quarter or day in a line under the chart, with a marker on
 * the chart (chartTap in settings/index.html). A mouse over the chart and
 * the arrow keys do the same; a finger that moves scrolls the page and
 * shows nothing; a tap on the line closes it. An untouched chart carries no
 * extra elements. The dashboard widgets do not have it. 0.7.2: the day of the
 * battery tells itself (settings/today.js); the shared rules are tested here
 * on the chart of the prices.
 */

const PAGE = readFileSync(
  path.join(__dirname, '../../settings/index.html'),
  'utf8'
);
const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const read = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-');

type Ev = Record<string, unknown>;
/** Sends an event to a chart as the browser does: with its details. */
function send(svg: FakeEl, type: string, ev: Ev = {}): Ev {
  const full: Ev = { prevented: false, ...ev };
  full.preventDefault = () => {
    full.prevented = true;
  };
  for (const f of svg.listeners[type] ?? []) f(full as never);
  return full;
}
/** A chart 360 px wide on screen: one viewBox unit is one pixel. */
function onScreen(svg: FakeEl, box?: FakeEl): FakeEl {
  (svg as unknown as Record<string, unknown>).getBoundingClientRect = () => ({
    left: 0,
    width: 360,
  });
  if (box && svg.parent === null) box.appendChild(svg);
  return svg;
}
const readout = (box: FakeEl): FakeEl | null => box.querySelector('.ct-read');
const marker = (svg: FakeEl): FakeEl | null =>
  svg.all().find(x => /^ct-mark( |$)/.test(x.getAttribute('class') ?? '')) ??
  null;
const shown = (box: FakeEl): string => {
  const r = readout(box);
  return r && !r.hidden ? read(r.textContent) : '';
};

/** A page whose clock stands at 14:00 today. */
function dayPage(): SettingsPage {
  const d = new Date();
  d.setHours(14, 0, 0, 0);
  return openSettings({ nowMs: d.getTime() });
}
/** The prices of today: € 0,200 at 00:00, a tenth of a cent more per quarter. */
function exampleDay(s: SettingsPage): { svg: FakeEl; box: FakeEl } {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  const box = s.page.priceChart(s.homey, {
    intervalMin: 15,
    days: [
      {
        date: s.page.dsIso(d),
        start: d.getTime(),
        q: Array.from({ length: 96 }, (_, k) => 0.2 + k / 1000),
      },
    ],
  }) as FakeEl;
  return { svg: onScreen(box.querySelector('svg')!), box };
}
/** The middle of quarter i of that chart, from 36 to 354 with 96 quarters. */
const xq = (i: number): number => 36 + ((i + 0.5) * (354 - 36)) / 96;

describe('a tap on the chart of a day', () => {
  it('costs nothing until it is used', () => {
    const { svg, box } = exampleDay(dayPage());
    expect(readout(box)).toBeNull();
    expect(marker(svg)).toBeNull();
    expect(svg.getAttribute('tabindex')).toBe('0');
    expect(svg.getAttribute('class')).toContain('ct-svg');
  });

  it('shows the quarter under the tap, in the words of the page', () => {
    const { svg, box } = exampleDay(dayPage());
    send(svg, 'click', { clientX: xq(12) });
    expect(shown(box)).toContain('03:00');
    expect(shown(box)).toContain(nl('settings.overview.lg_price') + ' € 0,212');
    expect(Number(marker(svg)!.getAttribute('x1'))).toBeCloseTo(xq(12), 1);
    send(svg, 'click', { clientX: xq(72) });
    expect(shown(box)).toContain('18:00');
    expect(shown(box)).toContain('€ 0,272');
    expect(Number(marker(svg)!.getAttribute('x1'))).toBeCloseTo(xq(72), 1);
    // One line and one marker, however often it moves.
    expect(box.querySelectorAll('.ct-read')).toHaveLength(1);
    expect(
      svg.all().filter(x => x.getAttribute('class') === 'ct-mark')
    ).toHaveLength(1);
  });

  it('closes with a tap on the line', () => {
    const { svg, box } = exampleDay(dayPage());
    send(svg, 'click', { clientX: xq(40) });
    expect(shown(box)).not.toBe('');
    readout(box)!.click();
    expect(shown(box)).toBe('');
    expect(marker(svg)!.getAttribute('display')).toBe('none');
    send(svg, 'click', { clientX: xq(41) });
    expect(shown(box)).toContain('10:15');
    expect(marker(svg)!.getAttribute('display')).toBe('inline');
  });

  it('moves with the arrow keys, from now', () => {
    const { svg, box } = exampleDay(dayPage());
    const first = send(svg, 'keydown', { key: 'ArrowRight' });
    expect(first.prevented).toBe(true);
    expect(shown(box)).toContain('14:00');
    send(svg, 'keydown', { key: 'ArrowRight' });
    expect(shown(box)).toContain('14:15');
    send(svg, 'keydown', { key: 'ArrowLeft' });
    send(svg, 'keydown', { key: 'ArrowLeft' });
    expect(shown(box)).toContain('13:45');
    send(svg, 'keydown', { key: 'Home' });
    expect(shown(box)).toContain('00:00');
    send(svg, 'keydown', { key: 'ArrowLeft' });
    expect(shown(box)).toContain('00:00');
    send(svg, 'keydown', { key: 'End' });
    expect(shown(box)).toContain('23:45');
    send(svg, 'keydown', { key: 'Escape' });
    expect(shown(box)).toBe('');
    // Another key is left to the page.
    expect(send(svg, 'keydown', { key: 'Tab' }).prevented).toBe(false);
  });
});

describe('the example on the help page', () => {
  it('P20: only shows: no tap, no focus, no line under it', () => {
    const s = dayPage();
    const box = s.page.tdSample(s.homey) as FakeEl;
    const svg = onScreen(box.querySelector('svg')!);
    expect(svg.getAttribute('tabindex')).toBeNull();
    expect(svg.getAttribute('role')).toBe('img');
    expect(svg.getAttribute('aria-label')).toBe(nl('settings.day.title'));
    expect(Object.keys(svg.listeners)).toHaveLength(0);
    send(svg, 'click', { clientX: xq(12) });
    expect(readout(box)).toBeNull();
    for (const x of ['.td-say', 'details', '#tdStory'])
      expect(box.querySelector(x), x).toBeNull();
    // It is still drawn: the band, the price bars, the charge, the legend.
    const cls = svg.all().map(x => x.getAttribute('class') ?? '');
    for (const x of ['td-bars', 'td-line', 'td-hook td-e-in', 'td-arrow'])
      expect(cls, x).toContain(x);
    expect(cls.filter(x => /^td-f /.test(x)).length).toBeGreaterThan(5);
    expect(read(box.querySelector('.td-legend')!.textContent)).toContain(
      nl('settings.overview.lg_price_steps')
    );
  });
});

describe('a finger, a mouse', () => {
  const withPointers = (): { svg: FakeEl; box: FakeEl } => {
    const s = dayPage();
    s.page.PointerEvent = function PointerEvent() {};
    return exampleDay(s);
  };

  it('counts a tap without movement only: a swipe scrolls the page', () => {
    const { svg, box } = withPointers();
    expect(svg.listeners.click).toBeUndefined();
    send(svg, 'pointerdown', { pointerId: 1, clientX: xq(20), clientY: 300 });
    send(svg, 'pointerup', { pointerId: 1, clientX: xq(20), clientY: 340 });
    expect(shown(box)).toBe('');
    send(svg, 'pointerdown', { pointerId: 2, clientX: xq(20), clientY: 300 });
    send(svg, 'pointercancel', { pointerId: 2 });
    send(svg, 'pointerup', { pointerId: 2, clientX: xq(20), clientY: 300 });
    expect(shown(box)).toBe('');
    send(svg, 'pointerdown', { pointerId: 3, clientX: xq(20), clientY: 300 });
    send(svg, 'pointerup', { pointerId: 3, clientX: xq(20) + 1, clientY: 303 });
    expect(shown(box)).toContain('05:00');
  });

  it('follows a mouse, not a finger that moves', () => {
    const { svg, box } = withPointers();
    send(svg, 'pointermove', { pointerType: 'touch', clientX: xq(30) });
    expect(shown(box)).toBe('');
    send(svg, 'pointermove', { pointerType: 'mouse', clientX: xq(30) });
    expect(shown(box)).toContain('07:30');
    send(svg, 'pointermove', { pointerType: 'mouse', clientX: xq(31) });
    expect(shown(box)).toContain('07:45');
  });

  it('a mouse that only passed over leaves no line; a clicked point stays', () => {
    const { svg, box } = withPointers();
    send(svg, 'pointermove', { pointerType: 'mouse', clientX: xq(30) });
    expect(shown(box)).toContain('07:30');
    send(svg, 'pointerleave', { pointerType: 'mouse' });
    expect(shown(box)).toBe('');
    expect(marker(svg)!.getAttribute('display')).toBe('none');
    // Clicked: it stays when the mouse goes.
    send(svg, 'pointerdown', { pointerId: 4, clientX: xq(20), clientY: 300 });
    send(svg, 'pointerup', { pointerId: 4, clientX: xq(20), clientY: 300 });
    send(svg, 'pointerleave', { pointerType: 'mouse' });
    expect(shown(box)).toContain('05:00');
    // A finger that leaves changes nothing either.
    send(svg, 'pointerleave', { pointerType: 'touch' });
    expect(shown(box)).toContain('05:00');
  });
});

describe('the other charts', () => {
  it('the price chart: the price of that quarter', () => {
    const s = openSettings();
    const d0 = new Date();
    d0.setHours(0, 0, 0, 0);
    const q = Array.from({ length: 96 }, (_, k) => 0.2 + k / 1000);
    const chart = s.page.priceChart(s.homey, {
      intervalMin: 15,
      days: [{ date: '2026-12-19', start: d0.getTime(), q }],
    }) as FakeEl;
    const svg = onScreen(chart.querySelector('svg')!);
    // 96 quarters from 36 to 354: quarter 40 is 10:00, € 0,240.
    send(svg, 'click', { clientX: 36 + (40.5 * (354 - 36)) / 96 });
    expect(shown(chart)).toContain('10:00');
    expect(shown(chart)).toContain(
      nl('settings.overview.lg_price') + ' € 0,240'
    );
  });

  it('0.7.0: the price chart keeps its times when an hour has no price', () => {
    // Two days. Of today Homey gave no price from 03:00 to 04:00 (`at`, as
    // lib/ems/price-summary.ts sends it) and none after 23:00.
    const at = (h: number, day = 19): number =>
      new Date(2026, 11, day, h).getTime();
    const price = (slot: number): number => 0.2 + slot / 1000;
    const slots = Array.from({ length: 92 }, (_, k) => k).filter(
      k => k < 12 || k >= 16
    );
    const s = openSettings({ nowMs: at(12) });
    const chart = s.page.priceChart(s.homey, {
      intervalMin: 15,
      days: [
        { date: '2026-12-19', start: at(0), q: slots.map(price), at: slots },
        {
          date: '2026-12-20',
          start: at(0, 20),
          q: Array.from({ length: 96 }, (_, k) => price(k)),
        },
      ],
    }) as FakeEl;
    const svg = onScreen(chart.querySelector('svg')!);
    const x = (hour: number): number => 36 + (hour * (354 - 36)) / 48;
    const num = (el: FakeEl, k: string): number => Number(el.getAttribute(k));
    const words = (t: string): number[] =>
      svg
        .querySelectorAll('text')
        .filter(el => el.textContent === t)
        .map(el => num(el, 'x'));
    // The hours of both days, the dashed line of midnight and "now".
    for (const [t, hours] of [
      ['06', [6, 30]],
      ['12', [12, 36]],
      ['18', [18, 42]],
    ] as const)
      words(t).forEach((got, i) => expect(got, t).toBeCloseTo(x(hours[i]!), 5));
    const [midnight, now] = svg
      .querySelectorAll('line')
      .map(el => num(el, 'x1'));
    expect(midnight).toBeCloseTo(x(24), 5);
    expect(now).toBeCloseTo(x(12), 5);
    // A bar per known price, and none where there is no price.
    const bars = svg.querySelectorAll('rect').map(el => num(el, 'x'));
    expect(bars).toHaveLength(88 + 96);
    expect(bars.filter(b => b > x(3) && b < x(4))).toEqual([]);
    expect(bars.filter(b => b > x(23) && b < x(24))).toEqual([]);
    // Each time tells its own price, and a time without one says so.
    const tap = (hour: number): string => {
      send(svg, 'click', { clientX: x(hour) + 0.5 });
      return shown(chart);
    };
    const eur = (slot: number): string =>
      `€ ${price(slot).toFixed(3).replace('.', ',')}`;
    expect(tap(2)).toContain(`02:00`);
    expect(tap(2)).toContain(eur(8));
    expect(tap(17)).toContain('17:00');
    expect(tap(17)).toContain(eur(68));
    expect(tap(24 + 17)).toContain(eur(68));
    for (const hour of [3, 23]) {
      expect(tap(hour)).toContain(`${hour < 10 ? '0' : ''}${hour}:00`);
      expect(tap(hour)).toContain(read(nl('settings.day.price_none')));
      expect(tap(hour)).not.toContain('€');
    }
  });

  it('0.7.0: the price chart when tomorrow has no price for its first hours', () => {
    const at = (h: number, day = 19): number =>
      new Date(2026, 11, day, h).getTime();
    const s = openSettings({ nowMs: at(12) });
    const chart = s.page.priceChart(s.homey, {
      intervalMin: 15,
      days: [
        {
          date: '2026-12-19',
          start: at(0),
          q: Array.from({ length: 96 }, (_, k) => 0.2 + k / 1000),
        },
        // From 03:00: the three hours before it keep their room.
        {
          date: '2026-12-20',
          start: at(3, 20),
          q: Array.from({ length: 84 }, (_, k) => 0.3 + k / 1000),
        },
      ],
    }) as FakeEl;
    const svg = onScreen(chart.querySelector('svg')!);
    const x = (hour: number): number => 36 + (hour * (354 - 36)) / 48;
    const num = (el: FakeEl, k: string): number => Number(el.getAttribute(k));
    const [midnight, now] = svg
      .querySelectorAll('line')
      .map(el => num(el, 'x1'));
    expect(midnight).toBeCloseTo(x(24), 5);
    expect(now).toBeCloseTo(x(12), 5);
    const bars = svg.querySelectorAll('rect').map(el => num(el, 'x'));
    expect(bars).toHaveLength(96 + 84);
    expect(bars.filter(b => b > x(24) && b < x(27))).toEqual([]);
    send(svg, 'click', { clientX: x(24 + 17) + 0.5 });
    expect(shown(chart)).toContain('17:00');
    expect(shown(chart)).toContain('€ 0,356');
    send(svg, 'click', { clientX: x(25) + 0.5 });
    expect(shown(chart)).toContain('01:00');
    expect(shown(chart)).toContain(read(nl('settings.day.price_none')));
  });

  it('0.7.0: the price chart on the days the clock changes: 92 and 100 quarters', () => {
    for (const [y, m, day, n] of [
      [2027, 2, 28, 92],
      [2026, 9, 25, 100],
    ] as const) {
      const start = new Date(y, m, day).getTime();
      const next = new Date(y, m, day + 1).getTime();
      expect((next - start) / 900_000).toBe(n);
      const s = openSettings({ nowMs: start + 60_000 });
      const chart = s.page.priceChart(s.homey, {
        intervalMin: 15,
        days: [start, next].map((from, i) => ({
          date: s.page.dsIso(new Date(from)),
          start: from,
          q: Array.from({ length: i ? 96 : n }, (_, k) => 0.2 + k / 1000),
        })),
      }) as FakeEl;
      const svg = onScreen(chart.querySelector('svg')!);
      expect(svg.querySelectorAll('rect')).toHaveLength(n + 96);
      // The last quarter of the first day is 23:45, whatever its number is.
      const bw = (354 - 36) / (n + 96);
      send(svg, 'click', { clientX: 36 + (n - 0.5) * bw });
      expect(shown(chart)).toContain('23:45');
    }
  });

  it('bars per day: the amounts of that day with their unit', () => {
    const s = openSettings();
    const chart = s.page.barChart({
      homey: s.homey,
      key: 'test-bars',
      unit: 'kWh',
      days: ['2026-12-17', '2026-12-18'],
      series: [
        { label: 'AC erin', color: '#2f6fdb', values: [1.5, 4.25] },
        { label: 'AC eruit (net)', color: '#2e9b5f', values: [null, 3] },
      ],
      decimals: 1,
      floor: 0,
    }) as FakeEl;
    const svg = onScreen(chart.querySelector('svg')!);
    // Two days from 36 to 354: the right half is 18-12.
    send(svg, 'click', { clientX: 300 });
    expect(shown(chart)).toBe('vr 18-12AC erin 4,3 kWhAC eruit 3,0 kWh×');
    send(svg, 'click', { clientX: 60 });
    expect(shown(chart)).toBe('do 17-12AC erin 1,5 kWh×');
    expect(readout(chart)!.getAttribute('title')).toBe(
      nl('settings.charts.tap_close')
    );
  });

  it('a bar in the colour of an extra legend word gets that word', () => {
    const s = openSettings();
    const vals = [-0.08, 0.12];
    const chart = s.page.barChart({
      homey: s.homey,
      unit: '€',
      days: ['2026-12-17', '2026-12-18'],
      series: [
        {
          label: nl('settings.cost.diff_cheaper'),
          color: '#2e9b5f',
          values: vals,
          colors: vals.map(v => (v > 0 ? '#c62828' : '#2e9b5f')),
          more: [['#c62828', nl('settings.cost.diff_dearer')]],
        },
      ],
      decimals: 2,
    }) as FakeEl;
    const svg = onScreen(chart.querySelector('svg')!);
    send(svg, 'click', { clientX: 60 });
    expect(shown(chart)).toBe('do 17-12goedkoper € 0,08×');
    send(svg, 'click', { clientX: 300 });
    expect(shown(chart)).toBe('vr 18-12duurder € 0,12×');
  });

  it('0.6.9: an amount below zero has its minus in front of the euro', () => {
    const s = openSettings();
    const chart = s.page.barChart({
      homey: s.homey,
      unit: '€',
      days: ['2026-12-17', '2026-12-18'],
      series: [{ label: 'Gemeten', color: '#2e9b5f', values: [-2.33, 1] }],
      decimals: 2,
    }) as FakeEl;
    send(onScreen(chart.querySelector('svg')!), 'click', { clientX: 60 });
    expect(shown(chart)).toBe('do 17-12Gemeten −€ 2,33×');
  });

  it('keeps the chosen day when the chart is drawn again', () => {
    const s = openSettings();
    const draw = (): FakeEl => {
      const chart = s.page.barChart({
        homey: s.homey,
        key: 'test-keep',
        unit: 'kWh',
        days: ['2026-12-17', '2026-12-18'],
        series: [{ label: 'zon', color: '#d99a00', values: [1, 2] }],
        decimals: 1,
      }) as FakeEl;
      onScreen(chart.querySelector('svg')!);
      return chart;
    };
    const one = draw();
    s.timeouts();
    expect(shown(one)).toBe('');
    send(one.querySelector('svg')!, 'click', { clientX: 300 });
    const two = draw();
    s.timeouts();
    expect(shown(two)).toBe('vr 18-12zon 2,0 kWh×');
    // Closed: the next drawing starts clean again.
    readout(two)!.click();
    const three = draw();
    s.timeouts();
    expect(readout(three)).toBeNull();
  });
});

// 0.5.8: the same tap on the usage profile and on the price ruler; the
// past days of the ruler lie under each other and are picked by height.
describe('the consumption profile', () => {
  const hours = (v: number | null): (number | null)[] =>
    Array.from({ length: 24 }, () => v);
  const profile = {
    werkdag: hours(300),
    weekend: hours(400),
    n: { werkdag: 5, weekend: 2 },
    kwh: { werkdag: 7.2, weekend: 9.6 },
    insights: 0,
    last: { date: '2026-12-17', load: hours(250) },
  };
  /** The middle of hour h: 24 hours from 44 to 354. */
  const xh = (h: number): number => 44 + ((h + 0.5) * (354 - 44)) / 24;

  it('costs nothing until it is used', () => {
    const s = openSettings();
    const chart = s.page.profileChart(s.homey, profile) as FakeEl;
    const svg = onScreen(chart.querySelector('svg')!);
    expect(readout(chart)).toBeNull();
    expect(marker(svg)).toBeNull();
    expect(svg.getAttribute('tabindex')).toBe('0');
  });

  it('shows the hour with both lines and the measured bar', () => {
    const s = openSettings();
    const chart = s.page.profileChart(s.homey, profile) as FakeEl;
    const svg = onScreen(chart.querySelector('svg')!);
    send(svg, 'click', { clientX: xh(10) });
    const text = shown(chart);
    expect(text).toContain('10:00–11:00');
    expect(text).toContain('werkdag 300 W');
    expect(text).toContain('weekend 400 W');
    expect(text).toContain('gemeten op do 17-12 250 W');
    // The legend's "(dagen: 5, ± 7,2 kWh)" stays in the legend.
    expect(text).not.toContain('(dagen');
    expect(Number(marker(svg)!.getAttribute('x1'))).toBeCloseTo(xh(10), 1);
    expect(marker(svg)!.getAttribute('y1')).toBe('8');
    expect(marker(svg)!.getAttribute('y2')).toBe('126');
  });

  it('starts the arrow keys at the hour of now', () => {
    const s = openSettings({ nowMs: new Date(2026, 11, 18, 15, 5).getTime() });
    const chart = s.page.profileChart(s.homey, profile) as FakeEl;
    const svg = onScreen(chart.querySelector('svg')!);
    send(svg, 'keydown', { key: 'ArrowRight' });
    expect(shown(chart)).toContain('15:00–16:00');
    // Up and down are left to the page: this chart runs from left to right.
    expect(send(svg, 'keydown', { key: 'ArrowDown' }).prevented).toBe(false);
    expect(shown(chart)).toContain('15:00–16:00');
  });

  it('names only what has a value; an empty hour shows nothing', () => {
    const s = openSettings();
    const wd = hours(300);
    wd[3] = null;
    const chart = s.page.profileChart(s.homey, {
      ...profile,
      werkdag: wd,
      weekend: null,
      last: null,
    }) as FakeEl;
    const svg = onScreen(chart.querySelector('svg')!);
    send(svg, 'click', { clientX: xh(10) });
    expect(shown(chart)).toBe('10:00–11:00werkdag 300 W×');
    send(svg, 'click', { clientX: xh(3) });
    // Hour 3 has no value: the line stays on the hour it showed.
    expect(shown(chart)).toBe('10:00–11:00werkdag 300 W×');
    readout(chart)!.click();
    send(svg, 'click', { clientX: xh(3) });
    expect(shown(chart)).toBe('');
  });
});

describe('the price ruler', () => {
  /** Fri 18-12-2026 15:05, as test/settings/price-ruler-page.test.ts. */
  const at = (h: number, m = 0, day = 18): number =>
    new Date(2026, 11, day, h, m).getTime();
  const day = (
    date: string,
    gap: number,
    zone: number,
    meter: string | null
  ) => ({
    date,
    lo: 0.25,
    hi: 0.25 + gap,
    gap,
    loAt: null,
    hiAt: null,
    zone,
    meter,
  });
  const ruler = {
    hours: 2,
    rtePct: 82.8,
    ownW: 36,
    shiftKwh: 4,
    shiftBy: 'measured',
    shiftDays: 9,
    atPrice: 0.2581,
    avgPrice: 0.3,
    loss: 0.0541,
    back: 0.1183,
    today: { ...day('2026-12-18', 0.0768, 1, null), lo: 0.2798, hi: 0.3566 },
    tomorrow: { ...day('2026-12-19', 0.1532, 2, null), lo: 0.2351, hi: 0.3883 },
    past: [
      day('2026-12-15', 0.04, 0, 'dearer'),
      day('2026-12-16', 0.07, 1, null),
      day('2026-12-17', 0.13, 2, 'cheaper'),
    ],
    rteBy: 'settings',
    ownBy: 'settings',
    axis: { max: 20, step: 5 },
  };
  const prices = {
    intervalMin: 15,
    formula: null,
    exportFormula: null,
    now: { price: 0.31, rank: 60, of: 96 },
    days: [
      {
        date: '2026-12-18',
        n: 96,
        avg: 0.3,
        min: 0.27,
        minAt: '03:00',
        max: 0.36,
        maxAt: '17:00',
        start: at(0),
        q: Array.from({ length: 96 }, (_, k) => 0.27 + (k % 10) / 100),
      },
    ],
  };
  const card = (): FakeEl => {
    const s = openSettings({ nowMs: at(15, 5) });
    s.page.lastShadow = { report: { priceRuler: ruler } };
    s.page.renderPrices(s.homey, { prices }, null);
    return s.byId('prices').querySelector('.pr-ruler')!;
  };
  /** The scale of the top ruler: 0 to 20 ct from 10 to 350. */
  const xc = (ct: number): number => 10 + (ct / 20) * 340;

  it('the top ruler: the marks and the days from left to right', () => {
    const c = card();
    const svg = onScreen(c.querySelector('svg')!);
    const box = svg.parent!;
    expect(readout(box)).toBeNull();
    send(svg, 'keydown', { key: 'ArrowRight' });
    expect(shown(box)).toBe(nl('settings.prices.ruler_mark1') + '± 5,4 ct×');
    expect(Number(marker(svg)!.getAttribute('x1'))).toBeCloseTo(xc(5.41), 1);
    send(svg, 'keydown', { key: 'ArrowRight' });
    const today = shown(box);
    expect(today).toContain('vr 18-12 (vandaag)');
    expect(today).toContain('7,7 ct');
    expect(today).toContain(nl('settings.prices.ruler_zone1'));
    send(svg, 'keydown', { key: 'ArrowRight' });
    expect(shown(box)).toBe(nl('settings.prices.ruler_mark2') + '± 11,8 ct×');
    send(svg, 'keydown', { key: 'ArrowRight' });
    const tomorrow = shown(box);
    expect(tomorrow).toContain('za 19-12 (morgen)');
    expect(tomorrow).toContain('15,3 ct');
    expect(tomorrow).toContain(nl('settings.prices.ruler_zone2'));
    // The last one: a step further changes nothing.
    send(svg, 'keydown', { key: 'ArrowRight' });
    expect(shown(box)).toBe(tomorrow);
  });

  it('the top ruler: a tap takes the nearest, whatever its height', () => {
    const c = card();
    const svg = onScreen(c.querySelector('svg')!);
    const box = svg.parent!;
    send(svg, 'click', { clientX: xc(7.68) + 3, clientY: 5 });
    expect(shown(box)).toContain('vr 18-12 (vandaag)');
    send(svg, 'click', { clientX: xc(7.68) + 3, clientY: 900 });
    expect(shown(box)).toContain('vr 18-12 (vandaag)');
    // 0.6.9: from the label of a day down to the name of a mark, and in a
    // colour of its own: a thin line in the colour of the text lay unseen
    // on the mark that was there already (owner, 23-12).
    expect(marker(svg)!.getAttribute('y1')).toBe('18');
    expect(marker(svg)!.getAttribute('y2')).toBe('92');
    expect(marker(svg)!.getAttribute('class')).toBe('ct-mark ct-strong');
    expect(PAGE).toMatch(
      /\.ct-strong \{\s*stroke: var\(--accent\);\s*stroke-width: 3\.5;/
    );
  });

  /** The past days on screen: 3 rows of 20 and 24 for the scale. */
  const pastDays = (): { svg: FakeEl; box: FakeEl } => {
    const svg = card().querySelector('details')!.querySelector('svg')!;
    (svg as unknown as Record<string, unknown>).getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 360,
      height: 84,
    });
    return { svg, box: svg.parent! };
  };

  it('the past days: the row under the tap, with what the meter said', () => {
    const { svg, box } = pastDays();
    expect(readout(box)).toBeNull();
    // The newest day on top; the place from left to right does not count.
    send(svg, 'click', { clientX: 5, clientY: 10 });
    const newest = shown(box);
    expect(newest).toContain('do 17-12');
    expect(newest).toContain('13,0 ct');
    expect(newest).toContain('€ 0,2500');
    expect(newest).toContain('€ 0,3800');
    expect(newest).toContain(nl('settings.prices.ruler_past_good'));
    const m = marker(svg)!;
    expect(m.getAttribute('y1')).toBe('10');
    expect(m.getAttribute('y2')).toBe('10');
    expect(m.getAttribute('x1')).toBe('64');
    expect(m.getAttribute('x2')).toBe('350');
    send(svg, 'click', { clientX: 300, clientY: 50 });
    const oldest = shown(box);
    expect(oldest).toContain('di 15-12');
    expect(oldest).toContain('4,0 ct');
    expect(oldest).toContain(nl('settings.prices.ruler_past_bad'));
    expect(marker(svg)!.getAttribute('y1')).toBe('50');
    // A day the meter did not judge.
    send(svg, 'click', { clientX: 300, clientY: 31 });
    expect(shown(box)).toContain('wo 16-12');
    expect(shown(box)).toContain(nl('settings.prices.ruler_past_none'));
  });

  it('the past days: the arrow keys go down and up the rows', () => {
    const { svg, box } = pastDays();
    expect(send(svg, 'keydown', { key: 'ArrowDown' }).prevented).toBe(true);
    expect(shown(box)).toContain('do 17-12');
    send(svg, 'keydown', { key: 'ArrowDown' });
    expect(shown(box)).toContain('wo 16-12');
    expect(marker(svg)!.getAttribute('y1')).toBe('30');
    send(svg, 'keydown', { key: 'ArrowRight' });
    expect(shown(box)).toContain('di 15-12');
    send(svg, 'keydown', { key: 'ArrowUp' });
    expect(shown(box)).toContain('wo 16-12');
    send(svg, 'keydown', { key: 'Escape' });
    expect(shown(box)).toBe('');
  });

  it('the past days: not on screen yet (a closed fold), nothing happens', () => {
    const { svg, box } = pastDays();
    (svg as unknown as Record<string, unknown>).getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      width: 360,
      height: 0,
    });
    send(svg, 'click', { clientX: 5, clientY: 10 });
    expect(readout(box)).toBeNull();
  });
});

describe('a chart from left to right ignores the height of a tap', () => {
  it('the chart of a day: the same quarter at any height', () => {
    const { svg, box } = exampleDay(dayPage());
    send(svg, 'click', { clientX: xq(40), clientY: 0 });
    expect(shown(box)).toContain('10:00');
    send(svg, 'click', { clientX: xq(40), clientY: 5000 });
    expect(shown(box)).toContain('10:00');
    // Up and down are not its keys.
    expect(send(svg, 'keydown', { key: 'ArrowDown' }).prevented).toBe(false);
    expect(send(svg, 'keydown', { key: 'ArrowUp' }).prevented).toBe(false);
    expect(shown(box)).toContain('10:00');
  });
});

describe('texts and widgets', () => {
  const root = path.join(__dirname, '../..');
  const texts = (lang: string) =>
    JSON.parse(readFileSync(path.join(root, `locales/${lang}.json`), 'utf8'))
      .settings as Record<string, Record<string, string>>;

  it('has every text in both languages, the help says how', () => {
    for (const lang of ['nl', 'en']) {
      const t = texts(lang);
      expect(t.charts!.tap_close, lang).toBeTruthy();
      expect(t.help!.colors_4).toMatch(/widgets/);
    }
    expect(texts('nl').help!.colors_4).toContain(
      'Tik op een grafiek voor de waarde van dat moment'
    );
  });

  it('0.5.8: the help names the profile and the price ruler too', () => {
    expect(texts('nl').help!.colors_4).toContain('verbruiksprofiel');
    expect(texts('nl').help!.colors_4).toContain('prijsliniaal');
    expect(texts('en').help!.colors_4).toContain('consumption profile');
    expect(texts('en').help!.colors_4).toContain('price ruler');
  });

  it('shows the help sentence under "Kleuren en de grafiek"', () => {
    const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
    expect(html).toContain("['colors', 4]");
  });

  it('is not in the dashboard widgets', () => {
    const dir = path.join(root, 'widgets');
    for (const w of readdirSync(dir)) {
      const html = readFileSync(path.join(dir, w, 'public/index.html'), 'utf8');
      expect(html, w).not.toMatch(/chartTap|ct-read/);
    }
  });
});
