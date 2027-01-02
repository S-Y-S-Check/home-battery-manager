import { describe, expect, it } from 'vitest';
import { savingOnDearest } from '../lib/ems/appliances';

// 0.7.7 (M184): the tag of the flow card "A good moment begins" was always 0.
describe('what a run now saves on the dearest moment', () => {
  it('is the difference of the two amounts in whole cents', () => {
    expect(savingOnDearest({ nowCost: 0.341, worstCost: 0.529 })).toBe(0.19);
    expect(savingOnDearest({ nowCost: 0.23, worstCost: 0.37 })).toBe(0.14);
  });
  it('is never below 0', () => {
    expect(savingOnDearest({ nowCost: 0.3, worstCost: 0.3 })).toBe(0);
    expect(savingOnDearest({ nowCost: 0.31, worstCost: 0.3 })).toBe(0);
  });
  it('holds below zero as well: power that pays', () => {
    expect(savingOnDearest({ nowCost: -0.05, worstCost: 0.1 })).toBe(0.15);
  });
});
