import { describe, expect, it } from 'vitest';
import { ranBefore, TRACES } from './ran-before';

const get = (o: Record<string, unknown>) => (key: string) => o[key] ?? null;

describe('did the app run here before', () => {
  it('no: a new installation has no setting at all', () => {
    expect(ranBefore(get({}))).toBe(false);
    // What Homey or a later version may keep there says nothing.
    expect(ranBefore(get({ somethingElse: 1, pageShut: [] }))).toBe(false);
    expect(ranBefore(() => undefined)).toBe(false);
  });

  it('yes: one trace is enough, whatever got lost', () => {
    for (const key of TRACES)
      for (const value of [{ at: 'x' }, 'live', 0, false, ''])
        expect(ranBefore(get({ [key]: value })), key).toBe(true);
  });

  it('what every version wrote at its start is among them', () => {
    expect(TRACES).toEqual(
      expect.arrayContaining(['diagAppStart', 'diagSelfTest', 'dbName'])
    );
    // And what makes the app steer: without it no order goes out anyway.
    expect(TRACES).toContain('emsMode');
  });

  it('a Homey that does not answer: rather yes', () => {
    expect(
      ranBefore(() => {
        throw new Error('no settings');
      })
    ).toBe(true);
  });
});
