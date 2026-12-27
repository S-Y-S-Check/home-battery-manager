import { describe, expect, it } from 'vitest';
import {
  BREATH_MS,
  makeBreath,
  makeTidy,
  shrinkingCollect,
  TIDY_RETRY_MS,
  TIDY_TRIES,
} from './breath';

describe('breath between heavy steps (0.5.6)', () => {
  it('gives back first, then really waits', async () => {
    const seen: string[] = [];
    const breath = makeBreath({
      collect: () => void seen.push('collect'),
      wait: async ms => void seen.push(`wait ${ms}`),
    });
    await breath();
    expect(seen).toEqual(['collect', `wait ${BREATH_MS}`]);
    expect(BREATH_MS).toBe(100);
  });

  it('is only the wait without a collector', async () => {
    let waited = 0;
    await makeBreath({ wait: async ms => void (waited += ms) }, 30)();
    await makeBreath({
      wait: async ms => void (waited += ms),
      collect: null,
    })();
    expect(waited).toBe(30 + BREATH_MS);
  });

  it('never throws, whatever the collector or the timer does', async () => {
    const breath = makeBreath({
      collect: () => {
        throw new Error('no gc');
      },
      wait: () => Promise.reject(new Error('no timer')),
    });
    await expect(breath()).resolves.toBeUndefined();
  });

  it('asks the collector to give back all it can, plainly when that fails', () => {
    const calls: unknown[] = [];
    shrinkingCollect({ gc: (o?: unknown) => void calls.push(o) })?.();
    expect(calls).toEqual([{ type: 'major', flavor: 'last-resort' }]);

    const old: unknown[] = [];
    shrinkingCollect({
      gc: (o?: unknown) => {
        old.push(o);
        if (o !== undefined) throw new TypeError('options not known');
      },
    })?.();
    expect(old).toEqual([{ type: 'major', flavor: 'last-resort' }, undefined]);

    // Both fail: still no error.
    expect(() =>
      shrinkingCollect({
        gc: () => {
          throw new Error('x');
        },
      })?.()
    ).not.toThrow();
  });

  it('has no collector where the runtime gives none', () => {
    expect(shrinkingCollect({})).toBeNull();
    expect(shrinkingCollect({ gc: 'yes' })).toBeNull();
  });
});

describe('the collection of every 2 minutes (0.6.3)', () => {
  function setup(busy: () => boolean) {
    const later: Array<{ fn: () => void; ms: number }> = [];
    let collected = 0;
    const tidy = makeTidy({
      collect: () => void collected++,
      busy,
      later: (fn, ms) => later.push({ fn, ms }),
    });
    return { tidy, later, count: () => collected };
  }

  it('collects at once when nothing plans or steers', () => {
    const t = setup(() => false);
    t.tidy();
    t.tidy();
    expect(t.count()).toBe(2);
    expect(t.later).toHaveLength(0);
  });

  it('waits for the end of a plan run, once however often it is asked', () => {
    let busy = true;
    const t = setup(() => busy);
    t.tidy();
    t.tidy();
    expect(t.count()).toBe(0);
    expect(t.later.map(x => x.ms)).toEqual([TIDY_RETRY_MS]);
    t.later[0]!.fn();
    expect(t.count()).toBe(0);
    busy = false;
    t.later[1]!.fn();
    expect(t.count()).toBe(1);
    expect(t.later).toHaveLength(2);
    // And the next round works again.
    t.tidy();
    expect(t.count()).toBe(2);
  });

  it('a task that hangs does not stop it: after a minute it collects', () => {
    const t = setup(() => true);
    t.tidy();
    for (let i = 0; i < t.later.length; i++) t.later[i]!.fn();
    expect(t.later).toHaveLength(TIDY_TRIES);
    expect(TIDY_TRIES * TIDY_RETRY_MS).toBe(60_000);
    expect(t.count()).toBe(1);
  });

  it('never throws', () => {
    let collected = 0;
    makeTidy({
      collect: () => void collected++,
      busy: () => true,
      later: () => {
        throw new Error('app stopped');
      },
    })();
    expect(collected).toBe(1);
    const tidy = makeTidy({
      collect: () => {
        throw new Error('no gc');
      },
      busy: () => {
        throw new Error('x');
      },
      later: () => undefined,
    });
    expect(tidy).not.toThrow();
  });
});
