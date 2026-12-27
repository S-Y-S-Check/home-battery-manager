import { describe, expect, it } from 'vitest';
import { MIN, world } from '../../test/set-world';

/**
 * 0.7.2: Live went off because the app stopped three times in a day
 * (`lib/diag/restarts.ts`). The battery still charges on the last order. The
 * plan run that hands it back may be five minutes away, and an app that stops
 * again and again does not live that long.
 */
const CHARGE = {
  base: 'ems',
  blocks: [
    {
      days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
      from: '00:00',
      to: '23:45',
      action: { kind: 'charge', w: 2400 },
    },
  ],
};

async function charging() {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const x = world({ mode: 'live', timers });
  x.settings.set('emsSchedule', CHARGE);
  await x.run();
  await x.run();
  expect(x.w.a).toMatchObject({ mode: 'homey', tp: 2400 });
  return {
    x,
    /** The app is gone, and starts again in this mode. */
    again: (mode: string): number[] => {
      x.settings.set('emsMode', mode);
      x.restart();
      timers.length = 0;
      x.service.start();
      x.service.handBackSoon();
      return timers.map(t => t.ms);
    },
    /** What was planned within so long is done. */
    within: async (ms: number): Promise<void> => {
      for (let left = ms; ;) {
        const next = timers.findIndex(t => t.ms <= left);
        if (next < 0) return;
        const [t] = timers.splice(next, 1);
        left -= t!.ms;
        x.w.now += t!.ms;
        t!.fn();
        await new Promise(r => setTimeout(r, 40));
      }
    },
  };
}

describe('Live is off after stops that nobody asked for', () => {
  it('the battery goes back within twenty seconds, once', async () => {
    const a = await charging();
    a.again('shadow');
    const before = a.x.w.a.writes.length;
    await a.within(20_000);
    expect(a.x.w.a.mode).toBe('self');
    expect(a.x.w.a.writes.slice(before)).toEqual([
      { kind: 'self', mode: 'self' },
    ]);
    // At the next start there is nothing left to do.
    expect(a.again('shadow').filter(ms => ms < MIN / 2)).toEqual([]);
  });

  it('nothing sooner than ever while Live is on', async () => {
    const a = await charging();
    expect(a.again('live').filter(ms => ms < MIN / 2)).toEqual([]);
  });
});
