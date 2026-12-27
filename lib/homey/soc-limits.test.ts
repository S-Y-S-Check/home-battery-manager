import { describe, expect, it } from 'vitest';
import { keptLimits, limitsText } from './soc-limits';

describe('keptLimits', () => {
  it('gives back what was kept', () => {
    expect(keptLimits({ minSoc: 20, maxSoc: 90 })).toEqual({
      minSoc: 20,
      maxSoc: 90,
    });
    expect(keptLimits({ minSoc: null, maxSoc: 90 })).toEqual({
      minSoc: null,
      maxSoc: 90,
    });
  });
  it('nothing, or rubbish: not known', () => {
    const none = { minSoc: null, maxSoc: null };
    for (const raw of [
      null,
      undefined,
      'x',
      5,
      [],
      { minSoc: '20', maxSoc: 101 },
      { minSoc: NaN, maxSoc: -1 },
      { minSoc: 50, maxSoc: 50 },
    ]) {
      expect(keptLimits(raw)).toEqual(none);
    }
  });
});

it('the refusal names both limits', () => {
  expect(limitsText(50, 50).nl).toContain('50 %');
  expect(limitsText(50, 50).en).toContain('50%');
});
