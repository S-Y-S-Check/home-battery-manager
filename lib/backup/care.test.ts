import { describe, expect, it } from 'vitest';
import { careful, metersOf, plugChecks } from './care';
import type { Kept } from './inside';

/** 0.7.2 [S]: settings of an earlier time, beside what the user told since. */

const shared = (plugs: string[], amps = 16, intervene = false): unknown => ({
  shared: true,
  amps,
  plugs,
  intervene,
});
const own = { shared: false, amps: 16, plugs: ['old'], intervene: false };

describe('[S] the fuse box: the answer that asks for more care', () => {
  const group = (then: unknown, now: unknown): unknown =>
    careful({ emsGroup: then }, { emsGroup: now }).emsGroup;
  const mains = (then: unknown, now: unknown): unknown =>
    careful({ emsMains: then }, { emsMains: now }).emsMains;

  it('a group that is shared after all, what came on it, a smaller fuse', () => {
    expect(group(own, shared(['wash'], 20))).toEqual(shared(['wash'], 20));
    // Ticked once, before he chose "own group": that alone guards nothing.
    expect(group(own, shared(['old']))).toEqual(shared(['old']));
    expect(group(shared(['a', 'b']), shared(['b', 'dry'], 20))).toEqual(
      shared(['a', 'b', 'dry'])
    );
    expect(group(shared(['a', 'b'], 20), shared(['a']))).toEqual(
      shared(['a', 'b'])
    );
  });

  it('the plug of the battery itself is no device beside it on that group', () => {
    const roles = {
      current: {
        'battery_meter:b': [{ deviceId: 'sock', capability: 'measure_power' }],
      },
    };
    const beside = (then: unknown, plugs: string[]): Kept =>
      careful({ roles, emsGroup: then }, { emsGroup: shared(plugs) });
    expect(beside(shared(['wash']), ['wash', 'sock'])).toEqual({});
    expect(beside(shared(['wash']), ['sock', 'dry'])).toEqual({
      emsGroup: shared(['wash', 'dry']),
    });
    // Shared, but with what? Live asks for that.
    expect(beside(own, ['sock'])).toEqual({ emsGroup: shared([]) });
  });

  it('“ook ingrijpen” stays as it was there', () => {
    expect(group(shared(['a'], 16, true), shared(['b']))).toEqual(
      shared(['a', 'b'], 16, true)
    );
    expect(group(own, shared(['b'], 16, true))).toEqual(shared(['b']));
  });

  it('else nothing is changed', () => {
    for (const now of [own, undefined, shared(['a']), shared(['b', 'a'], 20)]) {
      expect(
        careful({ emsGroup: shared(['a', 'b']) }, { emsGroup: now })
      ).toEqual({});
    }
    expect(group(own, own)).toBeUndefined();
    // Never answered then: Live asks for it, as for any choice it has not.
    expect(group(undefined, shared(['wash']))).toBeUndefined();
    expect(group({ plugs: ['a'] }, shared(['wash']))).toBeUndefined();
  });

  it('the main fuse: a smaller one, or three phases', () => {
    expect(mains('1x35', '1x25')).toBe('1x25');
    expect(mains('1x35', '3x25')).toBe('3x25');
    expect(mains('1x35', '3x35')).toBe('3x35');
    expect(mains('3x35', '1x25')).toBe('1x25');
    expect(mains('1x35', '1x35')).toBeUndefined();
    expect(mains('1x25', '1x35')).toBeUndefined();
    expect(mains('3x25', '1x35')).toBeUndefined();
    expect(mains('3x25', '3x35')).toBeUndefined();
    // "I do not know" says nothing; and it counts as three phases itself.
    expect(mains('1x35', 'unknown')).toBeUndefined();
    expect(mains('unknown', '3x25')).toBeUndefined();
    expect(mains('1x35', undefined)).toBeUndefined();
    expect(mains(undefined, '1x25')).toBeUndefined();
  });
});

describe('[S] a plug at the battery proves itself first', () => {
  const at = (plugs: Record<string, string[]>): Kept => ({
    roles: {
      current: {
        grid: [{ deviceId: 'p1', capability: 'measure_power' }],
        ...Object.fromEntries(
          Object.entries(plugs).map(([battery, ids]) => [
            `battery_meter:${battery}`,
            ids.map(deviceId => ({ deviceId, capability: 'measure_power' })),
          ])
        ),
      },
    },
  });

  it('when it is another one now, or not there by the latest word', () => {
    const one = { 'plug/measure_power': { battery: 'b1' } };
    const then = at({ b1: ['plug'] });
    expect(plugChecks(then, at({ b1: ['plug'] }))).toEqual({});
    expect(plugChecks(then, at({ b1: ['plug'] }), ['plug'])).toEqual(one);
    expect(plugChecks(then, at({ b1: ['other'] }))).toEqual(one);
    expect(plugChecks(then, at({ b2: ['plug'] }))).toEqual(one);
    expect(plugChecks(then, {})).toEqual(one);
    expect(plugChecks({}, then)).toEqual({});
  });

  it('each battery has its own', () => {
    const then = at({ b1: ['a'], b2: ['b', 'c'] });
    expect(metersOf(then).map(m => [m.battery, m.meter.deviceId])).toEqual([
      ['b1', 'a'],
      ['b2', 'b'],
      ['b2', 'c'],
    ]);
    expect(plugChecks(then, at({ b1: ['a'], b2: ['c'] }))).toEqual({
      'b/measure_power': { battery: 'b2' },
    });
  });
});
