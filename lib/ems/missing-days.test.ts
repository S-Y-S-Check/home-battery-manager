import { describe, expect, it } from 'vitest';
import { quartersOfDay } from './missing-days';

describe('the quarters of a local day (0.4.28)', () => {
  it('96, and 92 or 100 when the clock changes', () => {
    const z = 'Europe/Amsterdam';
    expect(quartersOfDay('2026-12-13', z)).toBe(96);
    expect(quartersOfDay('2027-03-28', z)).toBe(92);
    expect(quartersOfDay('2027-10-31', z)).toBe(100);
    expect(quartersOfDay('2027-03-28', 'UTC')).toBe(96);
  });
});
