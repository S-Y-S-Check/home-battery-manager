import { describe, expect, it } from 'vitest';
import { priceSummary } from '../../lib/ems/price-summary';
import type { ShadowStatus } from '../../lib/ems/shadow';
import type { EnergyDay } from '../../lib/webapi/homey-energy';
import {
  planWidget,
  pricesWidget,
  type WidgetInput,
} from '../../lib/widgets/view';
import { FakeNode, pageHtml, runPage } from './page-runner';

/**
 * 0.7.0: an hour Homey Energie gives no price for, in the widgets
 * Stroomprijs and Energieplan as they are drawn: the bars, the hours and the
 * line of now behind it keep their own time, and only what is a guess is
 * drawn as one.
 */
const AMS = 'Europe/Amsterdam';
const Q = 900_000;
const HOUR = 4 * Q;
const hour = (t: number): number =>
  Number(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: AMS,
      hour: '2-digit',
      hourCycle: 'h23',
    }).format(t)
  );
const at = (iso: string): number => Date.parse(iso);

function day(from: number, to: number, gone: readonly number[]): EnergyDay {
  const slots = Array.from({ length: (to - from) / Q }, (_, k) => ({
    t: from + k * Q,
    lenMs: Q,
    spot: 0.2 + k / 1000,
  })).filter(s => !gone.includes(hour(s.t)));
  return { intervalMin: 15, slots } as unknown as EnergyDay;
}
const input = (
  days: EnergyDay[],
  nowMs: number,
  rows: object[] = []
): WidgetInput => ({
  nowMs,
  timeZone: AMS,
  status: {
    lastRunAt: nowMs,
    plan: { rows, blocks: [] },
    prices: priceSummary(days, null, nowMs, AMS),
  } as unknown as ShadowStatus,
  now: null,
  measured: [],
  evaluation: [],
  solar: null,
  solarMeasuredKwh: null,
});

async function draw(
  kind: 'prices' | 'plan',
  data: unknown,
  nowMs: number,
  settings: object
): Promise<FakeNode[]> {
  const run = await runPage(
    pageHtml(kind),
    {
      api: () =>
        Promise.resolve({
          ...JSON.parse(JSON.stringify(data)),
          timeZone: AMS,
        }),
      getSettings: () => settings,
    },
    { nowMs, phoneLanguage: 'nl' }
  );
  const all = (n: FakeNode): FakeNode[] =>
    n.children.flatMap(c => (typeof c === 'string' ? [] : [c, ...all(c)]));
  return all(run.root);
}
const num = (n: FakeNode, k: string): number => Number(n.attrs[k]);

describe('Stroomprijs with an hour without a price', () => {
  // Of today no price from 04:00 to 05:00 and none after 23:00.
  const D22 = at('2026-12-22T00:00+01:00');
  const D23 = at('2026-12-23T00:00+01:00');
  const D24 = at('2026-12-24T00:00+01:00');
  const now = D22 + 8 * HOUR;
  const x = (h: number): number => 4 + (h * 312) / 48;

  it('the bars, the hours, midnight and now at their own time', async () => {
    const w = pricesWidget(
      input([day(D22, D23, [4, 23]), day(D23, D24, [])], now)
    );
    const nodes = await draw('prices', w, now, { day: 'both' });
    const bars = nodes.filter(n => n.tag === 'rect').map(n => num(n, 'x'));
    expect(bars).toHaveLength(88 + 96);
    for (const [a, b] of [
      [4, 5],
      [23, 24],
    ] as const)
      expect(bars.filter(v => v > x(a) - 1e-6 && v < x(b) - 1e-6)).toEqual([]);
    // Every hour of the clock under its own bar.
    const hours = nodes
      .filter(n => n.tag === 'text' && /^\d\d$/.test(n.textContent))
      .map(n => [n.textContent, num(n, 'x')] as const);
    expect(hours.map(([t]) => t)).toEqual([
      '00',
      '06',
      '12',
      '18',
      '00',
      '06',
      '12',
      '18',
    ]);
    hours
      .slice(1)
      .forEach(([, v], i) => expect(v).toBeCloseTo(x((i + 1) * 6), 5));
    const lines = nodes.filter(n => n.tag === 'line').map(n => num(n, 'x1'));
    expect(lines[0]).toBeCloseTo(x(8) + 312 / 192 / 2, 5);
    expect(lines[1]).toBeCloseTo(x(24), 5);
    // What is over is fainter, up to now and no further.
    const faint = nodes.filter(
      n => n.tag === 'rect' && String(n.attrs.opacity) === '0.45'
    );
    expect(faint).toHaveLength(8 * 4 - 4);
  });

  it('the first hours of tomorrow keep their room, and midnight is midnight', async () => {
    const w = pricesWidget(
      input([day(D22, D23, []), day(D23, D24, [0, 1, 2])], now)
    );
    const nodes = await draw('prices', w, now, { day: 'both' });
    const bars = nodes.filter(n => n.tag === 'rect').map(n => num(n, 'x'));
    expect(bars).toHaveLength(96 + 84);
    expect(bars.filter(v => v > x(24) && v < x(27))).toEqual([]);
    const hours = nodes
      .filter(n => n.tag === 'text' && /^\d\d$/.test(n.textContent))
      .map(n => num(n, 'x'));
    hours.slice(1).forEach((v, i) => expect(v).toBeCloseTo(x((i + 1) * 6), 5));
    const lines = nodes.filter(n => n.tag === 'line').map(n => num(n, 'x1'));
    expect(lines).toHaveLength(2);
    expect(lines[1]).toBeCloseTo(x(24), 5);
  });

  it('now inside that hour still shows', async () => {
    const inside = D22 + 4.5 * HOUR;
    const w = pricesWidget(input([day(D22, D23, [4])], inside));
    const nodes = await draw('prices', w, inside, { day: 'today' });
    const [line] = nodes.filter(n => n.tag === 'line');
    expect(num(line!, 'x1')).toBeCloseTo(4 + (18.5 * 312) / 96, 5);
  });

  it.each([
    ['2027-03-28T00:00+01:00', '2027-03-29T00:00+02:00', 92],
    ['2026-10-25T00:00+02:00', '2026-10-26T00:00+01:00', 100],
  ] as const)('a day the clock changes: %s', async (from, to, n) => {
    const a = at(from);
    const t = a + (n - 8) * Q + 60_000; // 22:00
    const w = pricesWidget(input([day(a, at(to), [5])], t));
    const nodes = await draw('prices', w, t, { day: 'today' });
    expect(nodes.filter(v => v.tag === 'rect')).toHaveLength(n - 4);
    const bw = 312 / n;
    for (const v of nodes) {
      if (v.tag !== 'text' || !/^(06|12|18)$/.test(v.textContent)) continue;
      const i = Math.round((num(v, 'x') - 4) / bw);
      expect(hour(a + i * Q)).toBe(Number(v.textContent));
    }
    const line = nodes.find(v => v.tag === 'line')!;
    expect(num(line, 'x1')).toBeCloseTo(4 + (n - 7.5) * bw, 5);
  });
});

describe('Energieplan with an hour without a price', () => {
  it('only that hour is drawn as a guess, the known prices after it are not', async () => {
    const a = at('2026-12-22T00:00+01:00');
    const now = a + 15 * HOUR;
    const rows = Array.from({ length: 36 }, (_, k) => ({
      t: now + k * Q,
      a: 'SELF',
      soc: 50,
      p: 0.25,
      ...(hour(now + k * Q) === 18 ? { g: 1 } : {}),
    }));
    const w = planWidget(input([day(a, a + 24 * HOUR, [18])], now, rows));
    const nodes = await draw('plan', w, now, { day: 'today' });
    const pale = nodes.filter(
      n => n.tag === 'rect' && String(n.attrs.opacity) === '0.38'
    );
    const bw = (316 - 44) / 96;
    expect(pale.map(n => Math.floor((num(n, 'x') - 44) / bw))).toEqual([
      72, 73, 74, 75,
    ]);
    expect(nodes.some(n => /geschatte prijzen/.test(n.textContent))).toBe(true);
    // Tomorrow is not there: nothing to say about an estimate.
    const sure = planWidget(
      input(
        [day(a, a + 24 * HOUR, [])],
        now,
        rows.map(r => ({ ...r, g: undefined }))
      )
    );
    const plain = await draw('plan', sure, now, { day: 'today' });
    expect(plain.some(n => String(n.attrs.opacity) === '0.38')).toBe(false);
    expect(plain.some(n => /geschat/.test(n.textContent))).toBe(false);
  });
});
