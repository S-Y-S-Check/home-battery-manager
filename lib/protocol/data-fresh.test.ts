import { describe, expect, it } from 'vitest';
import { OwnStaleCounter, ownStaleReason } from './data-fresh';

describe('ownStaleReason', () => {
  it.each([
    [{}, null],
    [{ DataStale: false, DataUnavailable: false, DataAgeMs: 0 }, null],
    // Only the flags count: what DataAgeMs does is not known.
    [{ DataStale: false, DataAgeMs: 900_000 }, null],
    [{ DataStale: 'maybe', DataUnavailable: {} }, null],
    [{ DataStale: true }, 'stale'],
    [{ DataStale: 1 }, 'stale'],
    [{ DataStale: 'true' }, 'stale'],
    [{ DataUnavailable: '1' }, 'unavailable'],
    [{ DataStale: true, DataUnavailable: true }, 'unavailable'],
  ])('%j is %s', (raw, reason) => {
    expect(ownStaleReason(raw)).toBe(reason);
  });
});

describe('OwnStaleCounter', () => {
  it('stays empty for a battery that does not send the fields', () => {
    const counter = new OwnStaleCounter();
    expect(counter.look({ SSumInfoList: {} }, 1000)).toBeNull();
    expect(counter.stats).toEqual({
      reported: false,
      streak: 0,
      total: 0,
      lastAtMs: null,
      lastReason: null,
      maxAgeMs: null,
    });
  });

  it('counts a streak, ends it with fresh data and keeps the total', () => {
    const counter = new OwnStaleCounter();
    counter.look({ DataStale: false, DataAgeMs: 200 }, 1000);
    counter.look({ DataStale: true, DataAgeMs: 45_000 }, 2000);
    counter.look({ DataUnavailable: true, DataAgeMs: -1 }, 3000);
    expect(counter.stats).toEqual({
      reported: true,
      streak: 2,
      total: 2,
      lastAtMs: 3000,
      lastReason: 'unavailable',
      maxAgeMs: 45_000,
    });
    counter.look({ DataStale: false, DataAgeMs: 0 }, 4000);
    expect(counter.stats).toMatchObject({
      streak: 0,
      total: 2,
      lastAtMs: 3000,
      maxAgeMs: 45_000,
    });
  });
});
