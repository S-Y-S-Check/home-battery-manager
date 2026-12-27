import { describe, expect, it } from 'vitest';
import type { LiveNeed } from '../lib/ems/live-needs';
import { start } from './backup/app-world';

/** 0.7.2 [S]: app.ts: after a change the first Live is by hand. */

/** Anything that is open. */
const trial = (): LiveNeed[] => [
  { code: 'mains', text: 'x', todo: null, go: null },
];

describe('[S] after a change the first Live is by hand', () => {
  it('a flow may not, the user may, and then the card works again', async () => {
    const x = start({ settings: { liveByPage: true } });
    // Nothing else is open.
    (
      x.app as unknown as { shadowService: { liveNeeds: () => [] } }
    ).shadowService.liveNeeds = () => [];
    await expect(x.flow('live')).rejects.toThrow(
      'Na het terugzetten van een back-up zet je Live de eerste keer zelf aan, in de app bij Sturing.'
    );
    expect(x.saved).toMatchObject({ emsMode: 'shadow', liveByPage: true });
    await x.flow('off');
    await x.flow('shadow');
    expect(x.saved.liveByPage).toBe(true);
    x.set('emsMode', 'live');
    expect(x.saved.emsMode).toBe('live');
    expect(x.saved).not.toHaveProperty('liveByPage');
    x.set('emsMode', 'shadow');
    await x.flow('live');
    expect(x.saved.emsMode).toBe('live');
  });

  it('another setting is no Live by hand', () => {
    const x = start({ settings: { emsMode: 'live', liveByPage: true } });
    x.set('weekStart', 'sun');
    expect(x.saved.liveByPage).toBe(true);
  });

  it('a flow that asks for what is on already hears no story', async () => {
    const x = start({ settings: { emsMode: 'live', liveByPage: true } });
    await x.flow('live');
    expect(x.saved.emsMode).toBe('live');
  });

  it('a Live that was refused is no Live by hand', () => {
    const x = start({ settings: { liveByPage: true }, needs: trial });
    x.set('emsMode', 'live');
    expect(x.saved).toMatchObject({ emsMode: 'shadow', liveByPage: true });
  });
});
