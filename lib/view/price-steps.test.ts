import { describe, expect, it } from 'vitest';
import { dayPriceSteps, priceStep, PRICE_FLAT_EUR } from './symbols';

/**
 * 0.5.4: the price bars in the five colours of the coin: every quarter its
 * step within its own day, by the rule of the step of the price now.
 */
describe('the step of every quarter within its day', () => {
  it('fifths of the day by rank, cheapest first', () => {
    const q = Array.from({ length: 10 }, (_, i) => 0.2 + i * 0.01);
    expect(dayPriceSteps(q)).toEqual([1, 1, 2, 2, 3, 3, 4, 4, 5, 5]);
    // Whatever the order of the day.
    expect(dayPriceSteps([...q].reverse())).toEqual([
      5, 5, 4, 4, 3, 3, 2, 2, 1, 1,
    ]);
  });

  it('the same as the step of the price now for that quarter', () => {
    const q = Array.from(
      { length: 96 },
      (_, k) =>
        Math.round((0.3 + 0.08 * Math.sin(k / 9) + (k % 5) / 500) * 1e4) / 1e4
    );
    const steps = dayPriceSteps(q)!;
    q.forEach((p, k) => {
      const now = { rank: 1 + q.filter(x => x < p).length, of: q.length };
      const day = { min: Math.min(...q), max: Math.max(...q) };
      expect(steps[k]).toBe(priceStep(now, day)!.step);
    });
  });

  it('an equal price shares its step', () => {
    expect(dayPriceSteps([0.3, 0.2, 0.2, 0.2, 0.25, 0.3])).toEqual([
      4, 1, 1, 1, 3, 4,
    ]);
  });

  it('a flat day (less than 3 cents): null, every quarter grey', () => {
    expect(PRICE_FLAT_EUR).toBe(0.03);
    expect(dayPriceSteps([0.3, 0.31, 0.329])).toBeNull();
    expect(dayPriceSteps([0.3, 0.31, 0.33])).toEqual([1, 2, 4]);
  });

  it('garbage gives null', () => {
    for (const x of [null, 'x', [], [0.2, null, 0.4], [0.2, Number.NaN]]) {
      expect(dayPriceSteps(x)).toBeNull();
    }
  });
});
