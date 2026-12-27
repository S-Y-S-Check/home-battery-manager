import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Reasons from '../lib/ems/reasons';
import { setTone, toned } from '../lib/ems/text-lang';
import { world } from './set-world';

/**
 * 0.6.10: another tone while the app steers: the plan is explained again in
 * the new tone at once, and nothing else happens: no plan run, no order, no
 * message. The reasons have a playful form here that shares no word, no
 * number and no "€" with the plain one.
 */
vi.mock('../lib/ems/reasons', async original => {
  const real = await original<typeof Reasons>();
  return {
    ...real,
    blockReasons: (...a: Parameters<typeof real.blockReasons>) =>
      real.blockReasons(...a).map(text => toned(text, '🔋')),
  };
});

afterEach(() => void setTone('plain'));

describe('another tone while the app steers', () => {
  it('explains the same plan again, and does nothing else', async () => {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const x = world({ timers });
    x.settings.set('emsMode', 'live');
    x.service.toneChanged(); // before the first plan: nothing to tell
    await x.run(0);
    const before = x.service.status();
    expect(before.lastError).toBeNull();
    expect(before.reasons!.length).toBeGreaterThan(0);
    expect(before.reasons!.join()).not.toContain('🔋');
    const writes = x.w.a.writes.length;
    expect(writes).toBeGreaterThan(0);
    timers.length = 0;

    setTone('fun');
    x.service.toneChanged();
    const fun = x.service.status();
    expect(new Set(fun.reasons)).toEqual(new Set(['🔋']));
    expect(fun.reasons).toHaveLength(before.reasons!.length);
    expect(fun.last).toEqual(before.last);
    expect(fun.lastRunAt).toBe(before.lastRunAt);

    setTone('plain');
    x.service.toneChanged();
    expect(x.service.status().reasons).toEqual(before.reasons);
    expect(timers).toEqual([]);
    expect(x.w.a.writes).toHaveLength(writes);
  });
});
