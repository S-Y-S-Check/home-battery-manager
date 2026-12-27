import { describe, expect, it } from 'vitest';
import { decimalText, euroText } from './amount';

describe('numbers and amounts in the texts of the app', () => {
  it('a point in English, a comma in Dutch', () => {
    expect(decimalText(0.93, 2, 'en')).toBe('0.93');
    expect(decimalText(0.93, 2, 'nl')).toBe('0,93');
  });

  it('the minus in front of the euro, and none before zero', () => {
    expect(euroText(-0.04, 3, 'nl')).toBe('−€ 0,040');
    expect(euroText(-2.33, 2, 'en')).toBe('−€ 2.33');
    expect(euroText(-0.001, 2, 'nl')).toBe('€ 0,00');
    expect(euroText(1.2, 2, 'nl')).toBe('€ 1,20');
  });
});
