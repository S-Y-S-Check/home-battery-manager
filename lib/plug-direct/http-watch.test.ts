import { describe, expect, it } from 'vitest';
import { parsePlugs } from '../protocol/plugs';
import { HTTP_SAME_MS, HttpWatch } from './http-watch';
import { storedHashes } from './serial';

const plug = (over: Record<string, unknown> = {}) =>
  parsePlugs({
    PlugInfoList: [
      {
        DevAddr: 101,
        PlugStatus: 1,
        PlugActvePower: 0,
        PlugVol: 2446,
        PlugElectricity: 12.3,
        ...over,
      },
    ],
  })[0]!;

describe('HttpWatch', () => {
  it('on http with values that stand still, also at 0 W: old values', () => {
    const watch = new HttpWatch();
    watch.answers = true;
    watch.saw(plug(), 0);
    expect(watch.repeats(HTTP_SAME_MS - 1)).toBe(false);
    watch.saw(plug(), 30_000);
    expect(watch.repeats(HTTP_SAME_MS)).toBe(true);
  });

  it('one missed answer says nothing, a second or a closed port does', () => {
    const watch = new HttpWatch();
    watch.heard('unclear');
    expect(watch.answers).toBe(false);
    watch.heard('yes');
    watch.heard('unclear');
    expect(watch.answers).toBe(true);
    watch.heard('unclear');
    expect(watch.answers).toBe(false);
    watch.heard('yes');
    watch.heard('unclear');
    watch.heard('yes');
    watch.heard('unclear');
    expect(watch.answers).toBe(true);
    watch.heard('no');
    expect(watch.answers).toBe(false);
    watch.heard('unclear');
    expect(watch.answers).toBe(false);
  });

  it('never without the answer of the plug itself', () => {
    const watch = new HttpWatch();
    watch.saw(plug(), 0);
    expect(watch.repeats(3_600_000)).toBe(false);
  });

  it('not while the battery does pass on new values', () => {
    const watch = new HttpWatch();
    watch.answers = true;
    expect(watch.repeats(3_600_000)).toBe(false);
    for (let i = 0; i < 100; i++) {
      watch.saw(plug({ PlugVol: 2440 + (i % 2) }), i * 10_000);
      expect(watch.repeats(i * 10_000)).toBe(false);
    }
  });
});

describe('storedHashes', () => {
  const of = (store: Record<string, unknown>) =>
    storedHashes(key => store[key]);

  it('gives every hash once, the compared one first', () => {
    expect(of({ plugSnHash: 'b', plugSnHashes: ['a', 'b', 'c'] })).toEqual([
      'b',
      'a',
      'c',
    ]);
    expect(of({ plugSnHash: 'b' })).toEqual(['b']);
  });

  it('gives nothing for anything else', () => {
    expect(of({})).toEqual([]);
    expect(of({ plugSnHash: '', plugSnHashes: 'abc' })).toEqual([]);
    expect(of({ plugSnHash: null, plugSnHashes: [1, null, ''] })).toEqual([]);
  });
});
