import { describe, expect, it } from 'vitest';
import { MIN, StartWorld } from '../../test/backup/change-world';
import { changed, SideWorld } from '../../test/backup/side-world';

/** 0.7.2 [S]: no Live while the change is on trial (`side.ts`, `needs`). */

describe('[S] Live waits for the end of the trial', () => {
  it('without a change there is no need', () => {
    const s = new SideWorld(new StartWorld());
    expect(s.up('nothing').needs()).toEqual([]);
    expect(s.asked).toBe(0);
  });

  it('until then there is a need, with the time', async () => {
    const s = await changed();
    // 14:02 in Amsterdam.
    expect(s.side.needs()).toEqual([
      {
        code: 'trial',
        text: 'De app kijkt nog tot 14:12 of alles goed gaat na het terugzetten van je back-up. Daarna kan Live aan.',
        todo: null,
        go: null,
        soon: true,
      },
    ]);
    await s.minutes(9);
    expect(s.side.needs()).toHaveLength(1);
    // The ten minutes are over: noted first, and only then Live may go on.
    s.w.now += MIN;
    s.runs = { ...s.runs, minuteMs: s.w.now, ranMs: s.w.now, plan: true };
    s.fullDb = true;
    expect(s.side.needs()).toHaveLength(1);
    s.fullDb = false;
    expect(s.side.needs()).toEqual([]);
    expect(s.w.note().use?.step).toBe('done');
  });

  it('no plan: not either, and the way back', async () => {
    const s = await changed();
    s.lang = 'en';
    await s.minutes(31, false);
    expect(s.side.needs()[0]!.text).toBe(
      'The app cannot make a plan with your restored backup. First go back to how it was: Set up, Backup.'
    );
  });

  it('its settings are not in yet: not either', async () => {
    const s = await changed();
    const n = s.w.note();
    s.w.write(s.w.name(), { ...n, use: { ...n.use!, step: 'applying' } });
    s.up('later');
    expect(s.side.needs()).toHaveLength(1);
    await s.minutes(15);
    expect(s.side.needs()).toHaveLength(1);
    expect(s.side.view().result?.trial).toMatchObject({ step: 'busy' });
  });

  it('the database did not open after the change: not either', async () => {
    const s = await changed();
    for (const did of ['changed', 'trial'] as const) {
      s.layer = 3;
      s.up(did);
      expect(s.side.needs()).toHaveLength(1);
      s.open = false;
      s.up(did);
      expect(s.side.needs()).toHaveLength(1);
      s.open = true;
    }
    s.up('nothing');
    expect(s.side.needs()).toEqual([]);
  });
});
