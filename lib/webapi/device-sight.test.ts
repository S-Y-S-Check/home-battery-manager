import { describe, expect, it, vi } from 'vitest';
import { DeviceSight, SIGHT_AGAIN_MS } from './device-sight';
import { WebApiError } from './homey-web-api';

/** Homey's answers per device: a status, or true when it is there. */
function homey(answers: Record<string, number | true | null>) {
  const w = { now: 1_000_000, answers };
  let busy = 0;
  const most = { atOnce: 0 };
  const ask = vi.fn(async (id: string): Promise<unknown> => {
    most.atOnce = Math.max(most.atOnce, ++busy);
    await Promise.resolve();
    busy--;
    const a = w.answers[id];
    if (a === true) return { id };
    if (a === 0) return null;
    throw new WebApiError(`GET x: HTTP ${a}`, a ?? null);
  });
  return { w, ask, most, sight: new DeviceSight({ ask, now: () => w.now }) };
}

describe('DeviceSight', () => {
  it('tells a device that is not shared from one that is gone', async () => {
    const { sight } = homey({ a: 403, b: 404, c: true, d: 0 });
    expect([...(await sight.look(['a', 'b', 'c', 'd']))]).toEqual([
      ['a', 'hidden'],
      ['b', 'gone'],
      ['d', 'gone'],
    ]);
    expect(['a', 'b', 'c'].map(id => sight.known(id))).toEqual([
      'hidden',
      'gone',
      null,
    ]);
  });

  it('says nothing when Homey does not, and asks again', async () => {
    const x = homey({ a: 503, b: null });
    expect((await x.sight.look(['a', 'b'])).size).toBe(0);
    expect(x.sight.known('a')).toBe(null);
    x.w.answers.a = 403;
    expect((await x.sight.look(['a'])).get('a')).toBe('hidden');
  });

  it('asks once; again after a while, or when it must be sure', async () => {
    const x = homey({ a: 403 });
    await Promise.all([x.sight.look(['a', 'a']), x.sight.look(['a'])]);
    await x.sight.look(['a']);
    expect(x.ask).toHaveBeenCalledTimes(1);
    // Removed meanwhile.
    x.w.answers.a = 404;
    expect((await x.sight.look(['a'], { again: true })).get('a')).toBe('gone');
    x.w.now += SIGHT_AGAIN_MS;
    // Until it is asked again it is what Homey said last.
    expect(x.sight.known('a')).toBe('gone');
    x.w.answers.a = true;
    expect((await x.sight.look(['a'])).size).toBe(0);
    expect(x.sight.known('a')).toBe(null);
    expect(x.ask).toHaveBeenCalledTimes(3);
  });

  it('a houseful: four questions at a time', async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `d${i}`);
    const x = homey(Object.fromEntries(ids.map(id => [id, 403])));
    expect((await x.sight.look(ids)).size).toBe(30);
    expect(x.most.atOnce).toBe(4);
  });
});
