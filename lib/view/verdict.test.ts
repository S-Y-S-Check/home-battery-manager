import { describe, expect, it } from 'vitest';
import { periodSummaries, readSteering, timedPeriods } from '../ems/steering';
import { START_SHADOW_DAYS } from './start-steps';
import { VERDICT_DAYS, VERDICT_DAY_EUR, verdictOf } from './verdict';

/**
 * 0.6.9: when a sum of days is a verdict with a colour, and when it is only
 * a few facts ("Nog te vroeg").
 */

describe('verdictOf', () => {
  it('the app against the steering: from five full days', () => {
    expect(verdictOf('steering', -0.29, 1)).toEqual({
      early: true,
      word: 'cheaper',
      cls: null,
    });
    expect(verdictOf('steering', 0.6, 4)).toEqual({
      early: true,
      word: 'dearer',
      cls: null,
    });
    expect(verdictOf('steering', -0.6, 5)).toEqual({
      early: false,
      word: 'cheaper',
      cls: 'ok',
    });
  });

  it('every other sum: from three', () => {
    expect(verdictOf('sum', 0.69, 2).cls).toBeNull();
    expect(verdictOf('sum', 0.69, 3)).toEqual({
      early: false,
      word: 'dearer',
      cls: 'bad',
    });
    expect(verdictOf('sum', -0.01, 3).cls).toBe('ok');
  });

  it('a strategy: from three, and from two cents per day', () => {
    // Seen: "€ 0,01 goedkoper" over three days, in green.
    expect(verdictOf('strategy', -0.01, 3)).toEqual({
      early: false,
      word: 'near',
      cls: null,
    });
    expect(verdictOf('strategy', -0.05, 3).word).toBe('near');
    expect(verdictOf('strategy', -0.06, 3)).toEqual({
      early: false,
      word: 'cheaper',
      cls: 'ok',
    });
    expect(verdictOf('strategy', 0.13, 7).word).toBe('near');
    expect(verdictOf('strategy', 0.14, 7).cls).toBe('bad');
    // Too early: the plain word, no "as good as the same" yet.
    expect(verdictOf('strategy', -0.01, 2)).toEqual({
      early: true,
      word: 'cheaper',
      cls: null,
    });
  });

  it('within half a cent, no day, no number: the same, no colour', () => {
    for (const kind of ['steering', 'sum', 'strategy'] as const) {
      expect(verdictOf(kind, 0.005, 9)).toEqual({
        early: false,
        word: 'same',
        cls: null,
      });
      expect(verdictOf(kind, -0.005, 9).word).toBe('same');
      expect(verdictOf(kind, NaN, 9).cls).toBeNull();
      expect(verdictOf(kind, 1, 0).early).toBe(true);
      expect(verdictOf(kind, 1, NaN)).toMatchObject({ early: true, cls: null });
    }
  });
});

describe('the minimums are the same wherever they count', () => {
  it('“Genoeg dagen” and the step on Overzicht: the days of the verdict', () => {
    expect(VERDICT_DAYS).toEqual({ steering: 5, sum: 3, strategy: 3 });
    expect(VERDICT_DAY_EUR).toBe(0.02);
    expect(START_SHADOW_DAYS).toBe(VERDICT_DAYS.steering);
    const periods = timedPeriods(readSteering([]), 'Europe/Amsterdam');
    const c1 = (n: number): boolean =>
      periodSummaries(
        Array.from({ length: n }, (_, i) => ({
          date: `2026-12-0${i + 1}`,
          quarters: 96,
          planned: 96,
          measured: null,
          actual: { net: 3 },
          app: { net: 2.9 },
          self: { net: 3 },
          none: { cost: 3 },
        })) as unknown as Parameters<typeof periodSummaries>[0],
        periods,
        d => {
          const at = Date.parse(`${d}T00:00:00Z`) / 1000;
          return [at, at + 86_400];
        },
        9e9
      )[0]!.criteria.c1;
    expect(c1(VERDICT_DAYS.steering - 1)).toBe(false);
    expect(c1(VERDICT_DAYS.steering)).toBe(true);
  });
});
