import { describe, expect, it } from 'vitest';
import { limitsFrom } from './battery-limits';

describe('battery limits from Instellen, Accu (0.3.8)', () => {
  it('accepts whole numbers within the slider ranges', () => {
    expect(limitsFrom({ minSocPct: 10, maxSocPct: 100 })).toEqual({
      minSocPct: 10,
      maxSocPct: 100,
    });
    expect(limitsFrom({ minSocPct: '12', maxSocPct: '97' })).toEqual({
      minSocPct: 12,
      maxSocPct: 97,
    });
  });

  it('refuses anything else', () => {
    expect(limitsFrom(null)).toBeNull();
    expect(limitsFrom({ minSocPct: 10 })).toBeNull();
    expect(limitsFrom({ minSocPct: null, maxSocPct: 100 })).toBeNull();
    expect(limitsFrom({ minSocPct: '', maxSocPct: 100 })).toBeNull();
    expect(limitsFrom({ minSocPct: 10.5, maxSocPct: 100 })).toBeNull();
    expect(limitsFrom({ minSocPct: 4, maxSocPct: 100 })).toBeNull();
    expect(limitsFrom({ minSocPct: 51, maxSocPct: 100 })).toBeNull();
    expect(limitsFrom({ minSocPct: 10, maxSocPct: 49 })).toBeNull();
    expect(limitsFrom({ minSocPct: 10, maxSocPct: 101 })).toBeNull();
    expect(limitsFrom({ minSocPct: 50, maxSocPct: 50 })).toBeNull();
  });
});
