import { describe, expect, it } from 'vitest';
import { priceSummary } from '../ems/price-summary';
import type { ShadowStatus } from '../ems/shadow';
import type { EnergyDay } from '../webapi/homey-energy';
import { planWidget, pricesWidget, type WidgetInput } from './view';

/**
 * 0.7.0: an hour Homey Energie gives no price for. The summary says in `at`
 * which slot of the day each price is (price-summary.ts). The widgets
 * Stroomprijs and Energieplan counted on from the start of the day: every
 * price after such an hour stood an hour too early, and so did the cheapest
 * two hours.
 */
const AMS = 'Europe/Amsterdam';
const Q = 900_000;
const HOUR = 4 * Q;
const hm = (t: number): string =>
  new Intl.DateTimeFormat('nl-NL', {
    timeZone: AMS,
    hour: '2-digit',
    minute: '2-digit',
  }).format(t);
const hour = (t: number): number => Number(hm(t).slice(0, 2));

/** A day from `from` to `to`, less the hours in `gone`. */
function day(
  from: string,
  to: string,
  price: (hour: number) => number,
  gone: readonly number[],
  minutes: 15 | 60 = 15
): EnergyDay {
  const len = minutes * 60_000;
  const a = Date.parse(from);
  const slots = Array.from({ length: (Date.parse(to) - a) / len }, (_, k) => ({
    t: a + k * len,
    lenMs: len,
    spot: price(hour(a + k * len)),
  })).filter(s => !gone.includes(hour(s.t)));
  return { intervalMin: minutes, slots } as unknown as EnergyDay;
}
const DEC22 = ['2026-12-22T00:00+01:00', '2026-12-23T00:00+01:00'] as const;
const DEC23 = ['2026-12-23T00:00+01:00', '2026-12-24T00:00+01:00'] as const;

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

describe('a price day with a missing hour', () => {
  const cheapAt13 = (h: number): number =>
    h === 13 || h === 14 ? 0.1 : 0.3 + h / 1000;

  it.each([15, 60] as const)(
    'Stroomprijs: the cheapest two hours at their own time (%i minutes)',
    minutes => {
      const now = Date.parse(DEC22[0]) + 8 * HOUR;
      const w = pricesWidget(
        input([day(...DEC22, cheapAt13, [4], minutes)], now)
      );
      expect(w.days[0]!.best2h).toEqual({
        from: '13:00',
        to: '15:00',
        avg: 0.1,
      });
    }
  );

  it('Stroomprijs: two hours are two hours, not one on each side of it', () => {
    const price = (h: number): number =>
      h === 11 || h === 13 ? 0.1 : h === 20 || h === 21 ? 0.15 : 0.3;
    const now = Date.parse(DEC22[0]) + 8 * HOUR;
    const w = pricesWidget(input([day(...DEC22, price, [12])], now));
    expect(w.days[0]!.best2h).toEqual({
      from: '20:00',
      to: '22:00',
      avg: 0.15,
    });
  });

  it('Stroomprijs: two hours that still run count, until they are over', () => {
    const at = (h: number) =>
      pricesWidget(
        input([day(...DEC22, cheapAt13, [4])], Date.parse(DEC22[0]) + h * HOUR)
      ).days[0]!.best2h;
    expect(at(14.5)).toMatchObject({ from: '13:00', to: '15:00' });
    expect(at(15)).not.toMatchObject({ from: '13:00' });
  });

  it('Stroomprijs: the page gets the place of every price', () => {
    const now = Date.parse(DEC22[0]) + 8 * HOUR;
    const w = pricesWidget(
      input([day(...DEC22, cheapAt13, [4]), day(...DEC23, cheapAt13, [])], now)
    );
    const [today, tomorrow] = w.days;
    expect(today!.at).toHaveLength(92);
    today!.q.forEach((p, i) =>
      expect(p).toBeCloseTo(
        cheapAt13(hour(today!.start + today!.at![i]! * Q)),
        6
      )
    );
    // A whole day says nothing: the prices follow each other.
    expect(tomorrow).not.toHaveProperty('at');
  });

  it('Stroomprijs: today is today, also in a last hour without a price', () => {
    const now = Date.parse(DEC22[0]) + 23.5 * HOUR;
    const w = pricesWidget(
      input([day(...DEC22, cheapAt13, [23]), day(...DEC23, cheapAt13, [])], now)
    );
    expect(w.now).toBeNull();
    expect(w.days.map(d => d.label)).toEqual([
      'vandaag di 22-12',
      'morgen wo 23-12',
    ]);
    expect(w.days[0]!.best2h).toBeNull();
  });

  it.each([
    ['an ordinary day', ...DEC22, 96],
    [
      'a day of 92 quarters',
      '2027-03-28T00:00+01:00',
      '2027-03-29T00:00+02:00',
      92,
    ],
    [
      'a day of 100 quarters',
      '2026-10-25T00:00+02:00',
      '2026-10-26T00:00+01:00',
      100,
    ],
  ] as const)('Energieplan: %s', (_name, from, to, n) => {
    const a = Date.parse(from);
    const now = Date.parse(to) - 9 * HOUR; // 15:00
    // The plan from now on, at a price of its own for the hour without one.
    const rows = Array.from({ length: 9 * 4 }, (_, k) => ({
      t: now + k * Q,
      a: 'SELF',
      soc: 50,
      p: 0.77,
    }));
    const w = planWidget(
      input([day(from, to, cheapAt13, [5, 18])], now + 60_000, rows)
    );
    const { cells, start } = w.days[0]!;
    expect(start).toBe(a);
    expect(cells).toHaveLength(n);
    cells.forEach((c, i) => {
      const h = hour(a + i * Q);
      const want = h === 5 ? null : h === 18 ? 0.77 : cheapAt13(h);
      if (want === null) expect(c[2], hm(a + i * Q)).toBeNull();
      else expect(c[2], hm(a + i * Q)).toBeCloseTo(want, 6);
    });
  });
});
