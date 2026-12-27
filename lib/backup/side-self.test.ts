import { describe, expect, it } from 'vitest';
import { changed, FakeBattery, kinds } from '../../test/backup/side-world';
import { NOW } from '../../test/backup/change-world';

/** 0.7.2 [S]: the button that puts the battery on its own (`side.ts`, `self`). */

describe('[S] "Zet op zelfconsumptie"', () => {
  it('one order, also with two taps, and nothing when it is on its own', async () => {
    const s = await changed();
    const [b] = s.batteries;
    b!.tile = 'homey';
    b!.watts = 1500;
    const taps = [s.side.self(), s.side.self()];
    expect(await Promise.all(taps)).toEqual([true, true]);
    expect(b!.orders).toEqual([{ kind: 'self', mode: 'self' }]);
    expect(kinds(s)).not.toContain('battery');
    expect(await s.side.self()).toBe(true);
    expect(b!.orders).toHaveLength(1);
  });

  it('in the way of the user (Sunpura AI), also for an empty tile', async () => {
    const s = await changed();
    s.w.set('emsSelfMode', 'device');
    s.batteries[0]!.added(NOW);
    expect(await s.side.self()).toBe(true);
    expect(s.batteries[0]!.orders).toEqual([{ kind: 'self', mode: 'device' }]);
  });

  it('not while the app steers', async () => {
    const s = await changed();
    s.batteries[0]!.tile = 'homey';
    s.w.set('emsMode', 'live');
    expect(await s.side.self()).toBe(false);
    s.w.set('emsMode', 'shadow');
    s.holds = true;
    expect(await s.side.self()).toBe(false);
    expect(s.batteries[0]!.orders).toEqual([]);
  });

  it('not while another steering has the battery: that order is not forgotten', async () => {
    const s = await changed();
    s.batteries[0]!.tile = 'homey';
    s.batteries[0]!.watts = 1500;
    expect(kinds(s)).toContain('battery');
    s.other = true;
    expect(kinds(s)).not.toContain('battery');
    expect(await s.side.self()).toBe(false);
    expect(s.batteries[0]!.orders).toEqual([]);
    s.other = false;
    expect(kinds(s)).toContain('battery');
  });

  it('the battery does not answer: it says so, and a next tap asks again', async () => {
    const s = await changed();
    const [b] = s.batteries;
    b!.tile = 'homey';
    b!.answers = 'no';
    expect(await s.side.self()).toBe(false);
    b!.answers = 'never';
    expect(await s.side.self()).toBe(false);
    expect(s.w.errors).toEqual(['The battery is not on its own: no answer']);
    b!.answers = 'yes';
    expect(await s.side.self()).toBe(true);
    expect(b!.orders).toHaveLength(3);
  });

  it('two batteries: only the one that needs it', async () => {
    const s = await changed();
    s.batteries.push(new FakeBattery('SN2', 'n-two', 'Two'));
    s.batteries[1]!.tile = 'homey';
    s.batteries[0]!.answers = 'no';
    expect(await s.side.self()).toBe(true);
    expect(s.batteries.map(b => b.orders.length)).toEqual([0, 1]);
    // One of them says no: that is what the page hears.
    s.batteries.forEach(b => (b.tile = 'homey'));
    expect(await s.side.self()).toBe(false);
    expect(s.batteries.map(b => b.orders.length)).toEqual([1, 2]);
  });
});
