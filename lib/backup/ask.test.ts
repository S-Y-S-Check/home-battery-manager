import { describe, expect, it } from 'vitest';
import { asked } from './ask';

describe('a question of the page', () => {
  it.each(['make', 'look', 'undo', 'stop', 'forget', 'self', 'limits', 'seen'])(
    '%s: nothing more than that',
    what => {
      expect(asked({ do: what, id: 5, old: 'x' })).toEqual({ do: what });
    }
  );
  it.each([
    { do: 'take', head: 'SEJN', size: 28_700_000 },
    { do: 'link', old: 'a', to: 'b' },
    { do: 'link', old: 'a', to: null },
    { do: 'ask', old: 'a' },
    { do: 'merge', settings: 'backup' },
    { do: 'merge', settings: 'now', without: true },
    { do: 'done', k: 'limits' },
    { do: 'done', k: 'sets' },
    { do: 'done', k: 'live' },
  ])('with what belongs to it, and no more: %j', what => {
    expect(asked({ ...what, x: 1 })).toEqual(what);
  });
  it('without a word about what is missing: as if nothing is', () => {
    const merge = { do: 'merge', settings: 'backup' };
    for (const without of [false, 'true', 1, null]) {
      expect(asked({ ...merge, without })).toEqual(merge);
    }
  });
  it.each([
    [undefined],
    [null],
    ['make'],
    [[]],
    [{}],
    [{ do: 'everything' }],
    [{ do: 'toString' }],
    [{ do: 'take', size: 5 }],
    [{ do: 'take', head: 5, size: 5 }],
    [{ do: 'take', head: 'x', size: '5' }],
    [{ do: 'take', head: 'x', size: 5.5 }],
    [{ do: 'take', head: 'x', size: 1e300 }],
    [{ do: 'link', old: 5, to: 'b' }],
    [{ do: 'link', old: 'a' }],
    [{ do: 'link', old: 'a', to: 5 }],
    [{ do: 'ask' }],
    [{ do: 'ask', old: { id: 'a' } }],
    [{ do: 'merge' }],
    [{ do: 'merge', settings: 'both' }],
    [{ do: 'done' }],
    // The app sees these for itself, and this is no line at all.
    [{ do: 'done', k: 'battery' }],
    [{ do: 'done', k: 'counting' }],
    [{ do: 'done', k: 'toString' }],
    [{ do: 'done', k: ['live'] }],
  ])('is none: %j', body => {
    expect(asked(body)).toBeNull();
  });
});
