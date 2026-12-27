import { describe, expect, it } from 'vitest';
import { firstPageLevel, PAGE_LEVEL_KEY } from './page-level';
import { PAGE_SETTINGS_KEYS } from './page-settings';

describe('how much the settings page shows', () => {
  it('a new installation begins with Eenvoudig', () => {
    expect(firstPageLevel(undefined, false)).toBe('simple');
    expect(firstPageLevel(null, false)).toBe('simple');
  });

  it('one that ran before keeps everything in sight', () => {
    expect(firstPageLevel(undefined, true)).toBeNull();
    expect(firstPageLevel(null, true)).toBeNull();
  });

  it('a choice is never written over', () => {
    for (const saved of ['simple', 'full', 'x'])
      for (const before of [false, true])
        expect(firstPageLevel(saved, before)).toBeNull();
  });

  it('is one of the settings the page reads', () => {
    expect(PAGE_SETTINGS_KEYS).toContain(PAGE_LEVEL_KEY);
  });
});
