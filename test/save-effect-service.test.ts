import { describe, expect, it } from 'vitest';
import { BATTERIES_KEY } from '../lib/ems/battery-set-read';
import { AWAY_KEY, awayDo, EMPTY_AWAY } from '../lib/ems/away';
import { SAVE_EFFECT } from '../lib/view/save-effect';
import { AMS, MIN, NOW, USE_A, world } from './set-world';

/**
 * 0.6.9: the table lib/view/save-effect.ts must not lie. Each save of class
 * 'live' is done here in Schaduw and in Uit, with the real plan service on a
 * battery that keeps its writes: nothing may reach it. And the same in Live,
 * where the first of them does, so the test bites.
 */

/** The plan charges at 1 800 W now: with this it may not. */
const OTHER = {
  base: 'self',
  blocks: [],
};

const SAVES: Record<string, Array<[key: string, value: unknown]>> = {
  emsSchedule: [['emsSchedule', OTHER]],
  emsSelfMode: [['emsSelfMode', 'device']],
  emsSunHold: [['emsSunHold', true]],
  emsEmptyCharge: [['emsEmptyCharge', true]],
  emsMains: [['emsMains', '1x16']],
  emsShave: [['emsShave', true]],
  emsShaveW: [
    ['emsShave', true],
    ['emsShaveW', 1500],
  ],
  planSettings: [['planSettings', { reservePct: 90, chargeW: 1000 }]],
  emsPlanned: [
    [
      'emsPlanned',
      [{ id: 'x', startMs: NOW + 60 * MIN, setAtMs: NOW, src: 'page' }],
    ],
  ],
  'POST /away': [
    [AWAY_KEY, awayDo(EMPTY_AWAY, { do: 'on' }, NOW, AMS).settings],
  ],
  'PUT /batteries': [[BATTERIES_KEY, USE_A]],
};

/** Half an hour with a plan run every 5 minutes and the look of each minute. */
async function play(mode: 'off' | 'shadow' | 'live', name: string) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const x = world({ timers });
  x.settings.set('emsMode', mode);
  x.service.start();
  timers.length = 0; // the first run is made here
  await x.run(0);
  const before = x.w.a.writes.length;
  for (const [key, value] of SAVES[name]!) x.settings.set(key, value);
  x.service.kick();
  // The house asks more than a low limit gives.
  x.w.p1W = 2600;
  for (let m = 0; m < 30; m++) {
    if (m % 5 === 0) await x.run(0);
    for (const t of timers.splice(0)) if (t.ms <= MIN) t.fn();
    await new Promise(r => setImmediate(r));
    x.w.now += MIN;
  }
  expect(x.service.status().lastError).toBeNull();
  return { x, writes: x.w.a.writes.slice(before) };
}

describe('a save of class live reaches no battery without Live', () => {
  it('every one of them is played', () => {
    expect(Object.keys(SAVES).sort()).toEqual(
      Object.keys(SAVE_EFFECT)
        // The quick actions have tests of their own (part QUICK).
        .filter(k => SAVE_EFFECT[k] === 'live' && !/quick/.test(k))
        .sort()
    );
  });

  for (const name of Object.keys(SAVES)) {
    it.each(['shadow', 'off'] as const)(`${name}: %s`, async mode => {
      const { x, writes } = await play(mode, name);
      expect(writes).toEqual([]);
      expect(x.w.a.mode).toBe('self');
    });
  }

  it('the same choice in Live is written (the test bites)', async () => {
    const { x, writes } = await play('live', 'emsSchedule');
    expect(writes.length).toBeGreaterThan(0);
    expect(x.w.a.mode).toBe('self');
  });
});
