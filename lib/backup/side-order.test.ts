import { describe, expect, it } from 'vitest';
import { MIN, NOW, StartWorld } from '../../test/backup/change-world';
import { SideWorld } from '../../test/backup/side-world';

/** 0.7.2 [S]: one message about a battery that nobody steers (`side.ts`, `tellOrder`). */

describe('[S] a battery that was just added goes on with an old order', () => {
  const alone = (): SideWorld => {
    const s = new SideWorld(new StartWorld());
    s.batteries[0]!.added(NOW - MIN);
    s.batteries[0]!.period = '1,0:0,23:59,-2000,0,6,100,10';
    s.up('nothing');
    return s;
  };

  it('is told once, also after a new start', async () => {
    const s = alone();
    await s.minutes(3);
    expect(s.said).toEqual([
      'problem: Je accu laadt met een vaste opdracht van 2.000 W en niemand stuurt hem. Hij gaat dus door tot hij vol is. Kies in Homey bij je accu Zelfconsumptie, dan regelt hij zichzelf.',
    ]);
    await s.again();
    await s.minutes(3);
    expect(s.said).toHaveLength(1);
    expect(s.batteries[0]!.orders).toEqual([]);
  });

  it.each<[string, (s: SideWorld) => void]>([
    ['it has not said anything yet', s => (s.batteries[0]!.period = null)],
    [
      'it runs itself',
      s => (s.batteries[0]!.period = '0,0:0,0:0,0,0,0,100,10'),
    ],
    ['its tile is filled in', s => (s.batteries[0]!.tile = 'homey')],
    [
      'it was added before the app kept that',
      s => delete s.batteries[0]!.store.addedMs,
    ],
    ['the app is on Live', s => s.w.set('emsMode', 'live')],
    ['the app still gives it back', s => (s.holds = true)],
    ['another steering has it', s => (s.other = true)],
  ])('not when %s', async (_, how) => {
    const s = alone();
    how(s);
    await s.minutes(3);
    expect(s.said).toEqual([]);
  });

  it('is told once that other steering is off', async () => {
    const s = alone();
    s.other = true;
    await s.minutes(2);
    s.other = false;
    await s.minutes(2);
    expect(s.said).toHaveLength(1);
  });
});
