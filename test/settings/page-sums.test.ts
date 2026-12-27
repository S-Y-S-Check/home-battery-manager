import { describe, expect, it } from 'vitest';
import {
  FEED_IN_CHECKED,
  FEED_IN_PRESETS,
  feedInUse,
  readFeedIn,
} from '../../lib/ems/feed-in';
import { nl, openSettings, type FakeEl } from './page-runner';

/** 0.6.9: small sums of the page that were wrong (night check of 23-12). */

const round = (s: string): number => Math.round(parseFloat(s) * 1e6) / 1e6;
const flat = (s: string): string =>
  s.replace(/[\u00a0\u202f]/g, ' ').replace(/\u2060/g, '');

describe('what a kWh cost, with a day below zero', () => {
  const bars = (c: Record<string, number | null>) => {
    const s = openSettings();
    const box = s.page.costBars(s.homey, c, 'live') as FakeEl;
    return {
      fills: box.querySelectorAll('.cost-fill').map(f => ({
        left: round(f.style.marginLeft ?? '0'),
        width: round(f.style.width!),
      })),
      zero: box.querySelectorAll('.cost-zero').map(z => z.style.left),
    };
  };

  it('the bars go left from a zero line, each as long as its amount', () => {
    const { fills, zero } = bars({
      avg: 0.2,
      none: -0.2,
      self: -0.1,
      app: -0.15,
      measured: -0.2,
    });
    expect(zero).toEqual(Array(5).fill('50%'));
    expect(fills).toEqual([
      { left: 50, width: 50 },
      { left: 0, width: 50 },
      { left: 25, width: 25 },
      { left: 12.5, width: 37.5 },
      { left: 0, width: 50 },
    ]);
  });

  it('without one: as before, no zero line', () => {
    const { fills, zero } = bars({
      avg: 0.4,
      none: 0.2,
      self: 0.1,
      app: 0.004,
      measured: null,
    });
    expect(zero).toEqual([]);
    expect(fills.map(f => f.width)).toEqual([100, 50, 25, 2]);
    expect(fills.map(f => f.left)).toEqual([0, 0, 0, 0]);
  });
});

describe('an amount below zero', () => {
  it('has its sign before the euro, and none when it rounds to zero', () => {
    const { page } = openSettings();
    expect(flat(page.eur2(-1.8))).toBe('−€ 1,80');
    expect(flat(page.eur2(1.8))).toBe('€ 1,80');
    expect(flat(page.eur2(-0.003))).toBe('€ 0,00');
    expect(flat(page.eurNum(-0.0123, 4))).toBe('−€ 0,0123');
    expect(flat(page.eurNum(null, 2))).toBe('€ —');
  });
});

describe('the hours under the prices on the days the clock changes', () => {
  it.each([
    ['2027-03-28', 92, '+01:00'],
    ['2027-10-31', 100, '+02:00'],
    ['2027-06-01', 96, '+02:00'],
  ])('%s: each hour stands at its own time', (date, n, zone) => {
    const s = openSettings();
    const start = Date.parse(`${date}T00:00:00${zone}`);
    const q = Array.from({ length: n }, (_, k) => 0.2 + 0.001 * k);
    const svg = (
      s.page.priceChart(s.homey, {
        intervalMin: 15,
        days: [{ date, start, q }],
      }) as FakeEl
    )
      .all()
      .find(x => x.tag === 'svg')!;
    const width = Number(svg.attrs.viewBox!.split(' ')[2]);
    const bw = (width - 6 - 36) / n;
    const hours = svg
      .all()
      .filter(x => x.tag === 'text' && x.attrs.y === '133')
      .map(x => {
        const at = start + Math.floor((Number(x.attrs.x) - 36) / bw) * 900_000;
        return [x.textContent, new Date(at).getHours()] as const;
      });
    expect(hours.length).toBeGreaterThanOrEqual(4);
    for (const [text, hour] of hours) expect(Number(text)).toBe(hour);
  });
});

describe('the times of a block of the plan', () => {
  const at = (iso: string) => Date.parse(iso);
  const times = (block: string, now: string) =>
    openSettings().page.dsBlockTimes(block, at(now)) as {
      start: number;
      end: number;
    };

  it('31 December, read just after midnight, is last night', () => {
    expect(
      times('31-12 22:00-24:00 SELF', '2027-01-01T00:03:00+01:00')
    ).toEqual({
      start: at('2026-12-31T22:00:00+01:00'),
      end: at('2027-01-01T00:00:00+01:00'),
    });
    // And the other way round, as it was.
    expect(
      times('01-01 03:00-05:00 G2400', '2026-12-31T20:00:00+01:00').start
    ).toBe(at('2027-01-01T03:00:00+01:00'));
  });

  it('a block over the hour that comes twice is no full day', () => {
    const b = times('31-10 02:30-02:15 SELF', '2027-10-31T00:30:00+02:00');
    expect((b.end - b.start) / 60_000).toBe(45);
    // An ordinary block over midnight.
    const n = times('30-10 23:00-01:00 SELF', '2027-10-30T20:00:00+02:00');
    expect((n.end - n.start) / 3_600_000).toBe(2);
  });
});

describe('a supplier that settles per hour', () => {
  const card = (supplier: string, intervalMin: number): string => {
    const s = openSettings();
    s.settings.feedIn = { supplier, overrides: {} };
    s.page.lastShadow = { status: { prices: { intervalMin, days: [] } } };
    s.api['GET /feedin'] = () => ({
      presets: FEED_IN_PRESETS,
      checked: FEED_IN_CHECKED,
      unclear: [],
      choice: readFeedIn(s.settings.feedIn),
      rule: feedInUse(s.settings.feedIn)?.rule ?? null,
      end: '2027-01-01',
      status: null,
    });
    s.page.loadFeedIn(s.homey, true);
    return s.byId('fiCard').textContent;
  };
  const advice = nl('settings.feedin.hourly_60');

  it('is told to choose 60 minutes, unless it is that already', () => {
    for (const p of FEED_IN_PRESETS) {
      expect(card(p.id, 15).includes(advice), p.id).toBe(p.hourly);
      expect(card(p.id, 60), p.id).not.toContain(advice);
    }
  });
});

describe('small slips of the pen', () => {
  it('the shares of the weather models add up to 100', () => {
    const s = openSettings();
    s.page.NUM_EN = true;
    s.page.renderSun(s.homey, {
      status: { last: {} },
      solar: {
        planesSet: 1,
        planes: [
          {
            name: 'A',
            kind: 'ac',
            kwp: 2,
            tilt: 35,
            compass: 180,
            factors: null,
          },
        ],
        // Rounded one by one: 33 + 33 + 33 = 99.
        weights: { x: 1 / 3, y: 1 / 3, z: 1 / 3 },
      },
    });
    const text = flat(s.page.document.body.textContent);
    expect(text).toMatch(/34 % · .*33 % · .*33 %/);
    // The rule of thumb with the sign of the page.
    expect(text).toContain('0.80 (');
  });

  it('the watts Homey knows of a lamp, in English without a loose point', () => {
    const s = openSettings();
    s.page.NUM_EN = true;
    s.page.lampEdit = { devices: {} };
    const row = s.page.lampRow(
      s.homey,
      { id: 'a', name: 'A', homeySet: { w: 16, off: 0.5 } },
      []
    ) as FakeEl;
    expect(flat(row.querySelector('button')!.textContent)).toContain('16 W');
    expect(flat(row.querySelector('button')!.textContent)).toContain('0.5 W');
  });
});
