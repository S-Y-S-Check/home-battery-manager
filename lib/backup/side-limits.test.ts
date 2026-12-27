import { describe, expect, it } from 'vitest';
import { StartWorld } from '../../test/backup/change-world';
import {
  BATTERY,
  changed,
  kinds,
  PLUG,
  SideWorld,
} from '../../test/backup/side-world';
import type { Ready } from './inside';

/** 0.7.2 [S]: the button that puts the powers of then in Homey (`side.ts`, `limits`). */

describe('[S] "Zet goed"', () => {
  const own = [BATTERY, PLUG];
  const ids: Ready['ids'] = [['o-bat', 'n-bat']];

  it('the powers of then, and no order', async () => {
    const s = await changed({ own, ids });
    expect(await s.side.limits()).toBe(true);
    expect(s.batteries[0]!.settings).toMatchObject({
      max_charge_power: 2400,
      max_discharge_power: 1100,
    });
    expect(s.batteries[0]!.orders).toEqual([]);
    expect(kinds(s)).not.toContain('limits');
  });

  it('powers that were not in the back-up are left alone', async () => {
    const { powers: _none, ...bare } = BATTERY;
    const s = await changed({ own: [bare], ids });
    expect(await s.side.limits()).toBe(true);
    expect(s.batteries[0]!.settings.max_discharge_power).toBe(800);
  });

  it('a battery that was never away has the number of then', async () => {
    const s = await changed({ own: [{ ...BATTERY, id: 'n-bat' }] });
    expect(await s.side.limits()).toBe(true);
    expect(s.batteries[0]!.settings.max_discharge_power).toBe(1100);
  });

  it('not without a change', async () => {
    const s = new SideWorld(new StartWorld());
    expect(await s.up('nothing').limits()).toBe(false);
  });

  it('not while the app steers', async () => {
    const s = await changed({ own, ids });
    s.w.set('emsMode', 'live');
    expect(await s.side.limits()).toBe(false);
    expect(s.batteries[0]!.settings.max_discharge_power).toBe(800);
  });

  it('it did not take: it says so', async () => {
    const s = await changed({ own, ids });
    s.batteries[0]!.answers = 'no';
    expect(await s.side.limits()).toBe(false);
    s.batteries[0]!.answers = 'never';
    expect(await s.side.limits()).toBe(false);
    expect(s.w.errors.at(-1)).toBe(
      'The powers of the battery are not set: Homey says no'
    );
    s.batteries[0]!.answers = 'yes';
    s.batteries[0]!.most = 1800;
    expect(await s.side.limits()).toBe(false);
    s.batteries = [];
    expect(await s.side.limits()).toBe(true); // nothing to set
  });
});
